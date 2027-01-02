-- Opt-in only. This migration adds no participants and changes no credentials.
create table komisio_private.operator_assurance (
  tenant_id uuid not null,
  user_id uuid not null,
  verified_factors uuid[] not null,
  notified_at timestamptz not null,
  recovery_checked_at timestamptz not null,
  activated_at timestamptz not null default statement_timestamp(),
  primary key (tenant_id, user_id),
  foreign key (tenant_id, user_id) references public.tenant_members(tenant_id, user_id) on delete cascade,
  check (notified_at < activated_at and recovery_checked_at between notified_at and activated_at)
);
alter table komisio_private.operator_assurance enable row level security;
revoke all on komisio_private.operator_assurance from public, anon, authenticated, service_role;
create trigger support_read_only_guard before insert or update or delete or truncate
on komisio_private.operator_assurance for each statement execute function komisio_private.guard_support_write();
create index operator_assurance_by_user on komisio_private.operator_assurance(user_id);

-- Only an operator may record readiness after notice and independent recovery rehearsal.
create function komisio_private.check_operator_assurance() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'ASSURANCE_REVIEW_REQUIRED' using errcode = '42501';
  end if;
  new.activated_at := statement_timestamp();
  perform 1 from public.tenant_members m
    where m.tenant_id=new.tenant_id and m.user_id=new.user_id and m.role in ('owner','admin')
    for update;
  if not found then
    raise exception 'ASSURANCE_NOT_READY' using errcode = '42501';
  end if;
  new.verified_factors := array(select f.id from auth.mfa_factors f
    where f.user_id=new.user_id and f.status='verified' and f.factor_type='totp' for share);
  if cardinality(new.verified_factors) < 2 then
    raise exception 'ASSURANCE_NOT_READY' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function komisio_private.check_operator_assurance() from public, anon, authenticated, service_role;
create trigger check_operator_assurance before insert or update on komisio_private.operator_assurance
for each row execute function komisio_private.check_operator_assurance();

-- These two existing anonymous command handlers validate credentials and scopes
-- before substituting the issuer's recorded claims. They have no human session.
-- Preserve only their validated, higher-assurance delegation. A missing session
-- on a normal authenticated request is never sufficient.
create function komisio_private.assurance_delegation() returns boolean
language sql stable set search_path = '' as $$
 select coalesce(current_setting('role',true)='anon'
   and auth.jwt()->>'aal'='aal2' and not (auth.jwt() ? 'session_id')
   and (
     (auth.jwt()->'amr'='[{"method":"connector"}]'::jsonb
       and auth.jwt()->>'connector'=current_setting('komisio.connector',true)
       and exists (select 1 from public.connector_grants g
         where g.id::text=auth.jwt()->>'connector' and g.user_id=auth.uid()
         and g.aal='aal2' and g.revoked_at is null))
     or (auth.jwt()->'amr'='[{"method":"store_api"}]'::jsonb
       and exists (select 1 from komisio_private.store_inventory_keys k
         where k.id::text=auth.jwt()->>'store_api_key' and k.issued_by=auth.uid()
         and k.issued_aal='aal2' and k.revoked_at is null and k.expires_at>statement_timestamp()))
   ),false);
$$;
revoke all on function komisio_private.assurance_delegation() from public, anon, authenticated, service_role;

-- The user has one session across memberships. Re-evaluate the live role and the
-- exact provider session. Stale tokens and unverified replacements cannot clear a hold.
create function public.operator_assurance_blocked() returns boolean
language sql stable security definer set search_path = '' as $$
 select exists (
   select 1 from komisio_private.operator_assurance p
   join public.tenant_members m using (tenant_id,user_id)
   where p.user_id=auth.uid() and m.role in ('owner','admin')
   and not exists (
     select 1 from auth.sessions s
     join auth.mfa_factors f on f.user_id=s.user_id and f.id=s.factor_id
     where s.user_id=p.user_id and s.id::text=auth.jwt()->>'session_id'
       and auth.jwt()->>'aal'='aal2' and s.aal='aal2'
       and (s.not_after is null or s.not_after>statement_timestamp())
       and f.status='verified' and f.factor_type='totp' and f.id=any(p.verified_factors)
   )
 );
$$;
revoke all on function public.operator_assurance_blocked() from public,anon,service_role;
grant execute on function public.operator_assurance_blocked() to authenticated;

-- Preserve existing identity, support and factor checks in every interactive path.
create or replace function public.verified_session() returns boolean
language sql stable security definer set search_path='' as $$
 select (exists(select 1 from auth.users where id=auth.uid() and email_confirmed_at is not null)
   or exists(select 1 from public.print_devices d where d.user_id=auth.uid() and d.revoked_at is null))
 and (not exists(select 1 from auth.mfa_factors where user_id=auth.uid() and status='verified')
      or coalesce(auth.jwt()->>'aal','')='aal2')
 and (not public.operator_assurance_blocked() or komisio_private.assurance_delegation());
$$;

create or replace function public.external_identity_verified() returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from auth.users u where u.id=auth.uid()
  and komisio_private.central_identity_email(u.id) is not null
  and u.deleted_at is null and not coalesce(u.is_anonymous,false)
  and coalesce(u.raw_app_meta_data->>'komisio_password_recovery_pending','false')<>'true')
 and (not exists(select 1 from auth.mfa_factors where user_id=auth.uid() and status='verified')
  or coalesce(auth.jwt()->>'aal','')='aal2')
 and not public.operator_assurance_blocked();
$$;

create or replace function public.account_deletion_session_valid() returns boolean
language sql stable security definer set search_path='' as $$
 select exists(select 1 from auth.users u join auth.sessions s on s.user_id=u.id
  where u.id=auth.uid() and u.deleted_at is null
  and s.id=nullif(auth.jwt()->>'session_id','')::uuid
  and (s.not_after is null or s.not_after>now())
  and coalesce(u.raw_app_meta_data->>'komisio_password_recovery_pending','false')<>'true'
  and (not exists(select 1 from auth.mfa_factors f where f.user_id=u.id and f.status='verified')
    or (auth.jwt()->>'aal'='aal2' and s.aal='aal2')))
 and not exists(select 1 from komisio_private.current_support_visit())
 and not public.operator_assurance_blocked();
$$;
