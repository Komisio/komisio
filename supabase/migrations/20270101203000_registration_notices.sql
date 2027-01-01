-- #638. A dedicated identity gets at most one store delivery envelope per claim.
-- Keep it separate from seller marketing consent and seller approval mail.
create table komisio_private.registration_notice_worker (
 singleton boolean primary key default true check(singleton),
 user_id uuid not null references auth.users(id),
 enabled boolean not null, enabled_since timestamptz not null
);
create table komisio_private.registration_notice_settings (
 id uuid primary key, tenant_id uuid not null references public.tenants(id),
 seq bigint generated always as identity, enabled boolean not null,
 previous_id uuid, created_by uuid not null references auth.users(id),
 created_at timestamptz not null default clock_timestamp(),
 unique(tenant_id,id), foreign key(tenant_id,previous_id) references komisio_private.registration_notice_settings(tenant_id,id)
);
create index registration_notice_latest on komisio_private.registration_notice_settings(tenant_id,seq desc);
create table komisio_private.registration_notice_claims (
 id uuid primary key,tenant_id uuid not null references public.tenants(id),
 claimed_at timestamptz not null, unique(tenant_id,id)
);
create index registration_notice_limit on komisio_private.registration_notice_claims(tenant_id,claimed_at desc);
create table komisio_private.registration_notice_coverage (
 tenant_id uuid not null, registration_id uuid primary key, claim_id uuid not null,
 foreign key(tenant_id,registration_id) references public.seller_registrations(tenant_id,id),
 foreign key(tenant_id,claim_id) references komisio_private.registration_notice_claims(tenant_id,id)
);
do $$ declare t text;
begin
 foreach t in array array['registration_notice_worker','registration_notice_settings','registration_notice_claims','registration_notice_coverage'] loop
  execute format('alter table komisio_private.%I enable row level security',t);
  execute format('revoke all on komisio_private.%I from public,anon,authenticated,service_role',t);
  execute format('create trigger support_read_only_guard before insert or update or delete or truncate on komisio_private.%I
   for each statement execute function komisio_private.guard_support_write()',t);
  if t<>'registration_notice_worker' then
   execute format('create trigger immutable before update or delete or truncate on komisio_private.%I
    for each statement execute function komisio_private.preserve_agreement_record()',t);
  end if;
 end loop;
end $$;

create function komisio_private.configure_registration_notices(p_user uuid,p_enabled boolean) returns void
language plpgsql security invoker set search_path='' as $$
begin
 if p_enabled is null or (p_enabled and (
   not exists(select 1 from auth.users where id=p_user and email_confirmed_at is not null and deleted_at is null)
   or exists(select 1 from public.tenant_members where user_id=p_user)))
 then raise exception 'INVALID_WORKER'; end if;
 insert into komisio_private.registration_notice_worker(user_id,enabled,enabled_since)
 values(p_user,p_enabled,clock_timestamp())
 on conflict(singleton) do update set user_id=excluded.user_id,enabled=excluded.enabled,
  enabled_since=case when registration_notice_worker.enabled and registration_notice_worker.user_id=p_user
   then registration_notice_worker.enabled_since else clock_timestamp() end;
end $$;

create function public.registration_notice_settings(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare s komisio_private.registration_notice_settings;
begin
 perform komisio_private.require_identity();
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin','staff') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 select * into s from komisio_private.registration_notice_settings where tenant_id=p_tenant order by seq desc limit 1;
 return jsonb_build_object('id',s.id,'enabled',coalesce(s.enabled,true));
end $$;

create function public.set_registration_notices(p_tenant uuid,p_id uuid,p_expected uuid,p_enabled boolean) returns uuid
language plpgsql security definer set search_path='' as $$
declare uid uuid:=komisio_private.require_identity(); prior komisio_private.registration_notice_settings; latest uuid;
begin
 perform 1 from public.tenants where id=p_tenant for update;
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if p_id is null or p_enabled is null then raise exception 'INVALID_INPUT'; end if;
 select * into prior from komisio_private.registration_notice_settings where id=p_id;
 if found then
  if prior.tenant_id<>p_tenant or prior.created_by<>uid or prior.previous_id is distinct from p_expected or prior.enabled<>p_enabled
   then raise exception 'REQUEST_CONFLICT'; end if;
  return p_id;
 end if;
 select id into latest from komisio_private.registration_notice_settings where tenant_id=p_tenant order by seq desc limit 1;
 if latest is distinct from p_expected then raise exception 'REGISTRATION_CHANGED'; end if;
 insert into komisio_private.registration_notice_settings(id,tenant_id,enabled,previous_id,created_by)
 values(p_id,p_tenant,p_enabled,p_expected,uid);
 return p_id;
end $$;

-- Pending registrations are the durable work source. New notices only cover work
-- since activation and the last switch back on. Ignore already reviewed applications.
create function komisio_private.registration_notice_due(p_store uuid,p_registration uuid,p_since timestamptz,p_now timestamptz)
 returns table(store_id uuid,recipient text,locale text,first_pending timestamptz)
language sql stable security invoker set search_path='' as $$
 select a.tenant_id,v.profile#>>'{contact,email}',v.profile->>'language',min(a.created_at)
 from public.seller_registrations a
 left join lateral (select enabled,created_at from komisio_private.registration_notice_settings
  where tenant_id=a.tenant_id order by seq desc limit 1) s on true
 cross join lateral (select profile from public.store_profile_versions
  where tenant_id=a.tenant_id order by version desc limit 1) v
 where (p_store is null or a.tenant_id=p_store) and (p_registration is null or a.id=p_registration)
  and coalesce(s.enabled,true) and a.created_at>=greatest(p_since,s.created_at)
  and coalesce(v.profile#>>'{contact,email}','')<>''
  and not exists(select 1 from public.seller_registration_reviews r where r.registration_id=a.id)
  and not exists(select 1 from komisio_private.registration_notice_coverage c where c.registration_id=a.id)
  and (select count(*) from komisio_private.registration_notice_claims h
   where h.tenant_id=a.tenant_id and h.claimed_at>p_now-interval '1 hour')<5
 group by a.tenant_id,v.profile#>>'{contact,email}',v.profile->>'language'
$$;

create function komisio_private.claim_registration_notice(p_registration uuid,p_now timestamptz) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare actor uuid:=komisio_private.require_identity(); since_at timestamptz; store uuid; store_name text;
 recipient text; locale text; message_id uuid:=gen_random_uuid(); pending bigint;
begin
 select enabled_since into since_at from komisio_private.registration_notice_worker
 where user_id=actor and enabled for share;
 if not found or exists(select 1 from public.tenant_members where user_id=actor) then
  raise exception 'FORBIDDEN' using errcode='42501';
 end if;
 -- Use the same lock as submission, review and settings. A busy store waits
 -- for a later tick. Recheck under the lock in a fresh statement snapshot.
 select t.id,t.name into store,store_name
 from komisio_private.registration_notice_due(null,p_registration,since_at,p_now) d
 join public.tenants t on t.id=d.store_id
 order by d.first_pending,t.id limit 1 for update of t skip locked;
 if not found then return null; end if;
 select d.recipient,d.locale into recipient,locale
 from komisio_private.registration_notice_due(store,p_registration,since_at,p_now) d;
 if not found then return null; end if;

 select count(*) into pending from public.seller_registrations a where a.tenant_id=store
  and not exists(select 1 from public.seller_registration_reviews r where r.registration_id=a.id);
 if pending=0 then return null; end if;
 insert into komisio_private.registration_notice_claims(id,tenant_id,claimed_at) values(message_id,store,p_now);
 insert into komisio_private.registration_notice_coverage(tenant_id,registration_id,claim_id)
 select store,a.id,message_id from public.seller_registrations a where a.tenant_id=store
  and not exists(select 1 from public.seller_registration_reviews r where r.registration_id=a.id)
  and not exists(select 1 from komisio_private.registration_notice_coverage c where c.registration_id=a.id);
 return jsonb_build_object('messageId',message_id,'to',recipient,'storeName',store_name,'pending',pending,'locale',locale);
end $$;

create function public.claim_registration_notice(p_registration uuid) returns jsonb
language sql security definer set search_path='' as $$
 select komisio_private.claim_registration_notice(p_registration,clock_timestamp())
$$;
revoke all on function komisio_private.configure_registration_notices(uuid,boolean),
 komisio_private.registration_notice_due(uuid,uuid,timestamptz,timestamptz),
 komisio_private.claim_registration_notice(uuid,timestamptz) from public,anon,authenticated,service_role;
revoke all on function public.registration_notice_settings(uuid),public.set_registration_notices(uuid,uuid,uuid,boolean),
 public.claim_registration_notice(uuid) from public,anon,service_role;
grant execute on function public.registration_notice_settings(uuid),public.set_registration_notices(uuid,uuid,uuid,boolean),
 public.claim_registration_notice(uuid) to authenticated;
notify pgrst,'reload schema';
