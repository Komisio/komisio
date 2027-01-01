-- #655. Neither the address, PDF, email text nor provider response is stored.
create table komisio_private.sale_summary_attempts (
 id uuid primary key default gen_random_uuid(),
 tenant_id uuid not null,
 sale_id uuid not null,
 request_id uuid not null,
 actor_id uuid not null references auth.users(id),
 requested_at timestamptz not null default clock_timestamp(),
 unique (tenant_id,request_id),
 foreign key (tenant_id,sale_id) references public.sales(tenant_id,id)
);
create index sale_summary_capacity on komisio_private.sale_summary_attempts(tenant_id,requested_at desc);
create index sale_summary_history on komisio_private.sale_summary_attempts(tenant_id,sale_id,requested_at desc);

-- A report from the initiating staff session, never proof of delivery.
create table komisio_private.sale_summary_reports (
 attempt_id uuid primary key references komisio_private.sale_summary_attempts(id),
 status text not null check(status in ('sent','failed','unconfirmed')),
 reported_at timestamptz not null default clock_timestamp()
);
do $$ declare t text;
begin
 foreach t in array array['sale_summary_attempts','sale_summary_reports'] loop
  execute format('alter table komisio_private.%I enable row level security',t);
  execute format('revoke all on komisio_private.%I from public,anon,authenticated,service_role',t);
  execute format('create trigger support_read_only_guard before insert or update or delete or truncate on komisio_private.%I
   for each statement execute function komisio_private.guard_support_write()',t);
  execute format('create trigger immutable before update or delete or truncate on komisio_private.%I
   for each statement execute function komisio_private.preserve_agreement_record()',t);
 end loop;
end $$;

create function public.claim_sale_summary_mail(p_tenant uuid,p_sale uuid,p_request uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare actor uuid:=komisio_private.require_identity(); dispatch uuid; capacity integer;
begin
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin','staff') then
  raise exception 'FORBIDDEN' using errcode='42501';
 end if;
 perform 1 from public.tenants where id=p_tenant for update;
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin','staff') then
  raise exception 'FORBIDDEN' using errcode='42501';
 end if;
 if not exists(select 1 from public.sales where tenant_id=p_tenant and id=p_sale and status='completed') then
  raise exception 'SALE_UNAVAILABLE';
 end if;
 if exists(select 1 from komisio_private.sale_summary_attempts where tenant_id=p_tenant and request_id=p_request)
 then return null; end if;
 -- Use the host's age-based email limits for this channel. Count failed attempts too.
 select case when t.created_at>now()-make_interval(days=>s.email_trust_days)
  then s.email_new_cap else s.email_daily_cap end into capacity
 from public.platform_settings s cross join public.tenants t where t.id=p_tenant;
 if (select count(*) from komisio_private.sale_summary_attempts
     where tenant_id=p_tenant and requested_at>now()-interval '1 day')>=coalesce(capacity,0)
 then raise exception 'EMAIL_DAILY_CAP'; end if;
 insert into komisio_private.sale_summary_attempts(tenant_id,sale_id,request_id,actor_id)
 values(p_tenant,p_sale,p_request,actor) returning id into dispatch;
 return dispatch;
end $$;

create function public.report_sale_summary_mail(p_tenant uuid,p_dispatch uuid,p_status text) returns void
language plpgsql security definer set search_path='' as $$
declare actor uuid:=komisio_private.require_identity();
begin
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin','staff')
  or not exists(select 1 from komisio_private.sale_summary_attempts
    where tenant_id=p_tenant and id=p_dispatch and actor_id=actor)
 then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if p_status is null or p_status not in ('sent','failed','unconfirmed') then raise exception 'INVALID_INPUT'; end if;
 insert into komisio_private.sale_summary_reports(attempt_id,status)
 values(p_dispatch,p_status) on conflict do nothing;
 if not found then raise exception 'ALREADY_REPORTED'; end if;
end $$;

create function public.sale_summary_mail_history(p_tenant uuid,p_sale uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare history jsonb;
begin
 perform komisio_private.require_identity();
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin','staff') then
  raise exception 'FORBIDDEN' using errcode='42501';
 end if;
 select jsonb_agg(jsonb_build_object(
   'actor',coalesce(nullif(btrim(u.display_name),''),left(a.actor_id::text,8)),
   'at',a.requested_at,'status',coalesce(r.status,'unconfirmed'))
   order by a.requested_at desc,a.id)
 into history
 from komisio_private.sale_summary_attempts a
 left join komisio_private.sale_summary_reports r on r.attempt_id=a.id
 left join public.user_profiles u on u.user_id=a.actor_id
 where a.tenant_id=p_tenant and a.sale_id=p_sale;
 return coalesce(history,'[]'::jsonb);
end $$;

revoke all on function public.claim_sale_summary_mail(uuid,uuid,uuid),
 public.report_sale_summary_mail(uuid,uuid,text), public.sale_summary_mail_history(uuid,uuid)
 from public,anon,service_role;
grant execute on function public.claim_sale_summary_mail(uuid,uuid,uuid),
 public.report_sale_summary_mail(uuid,uuid,text), public.sale_summary_mail_history(uuid,uuid)
 to authenticated;
