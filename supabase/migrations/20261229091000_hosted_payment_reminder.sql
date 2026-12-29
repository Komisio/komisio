-- A paid commitment has a different reminder from an unconverted trial.
alter table public.plan_notices drop constraint plan_notices_kind_check;
alter table public.plan_notices add constraint plan_notices_kind_check
 check(kind in ('first_charge','trial_start','trial_week','trial_tomorrow','trial_ended','grace_week'));
create or replace function public.record_plan_notice(p_tenant uuid,p_kind text,p_recipients integer,p_delivery text) returns boolean
language plpgsql security definer set search_path='' as $$
declare uid uuid:=komisio_private.require_identity();
begin
 if not komisio_private.is_billing_actor() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if p_kind not in ('first_charge','trial_start','trial_week','trial_tomorrow','trial_ended','grace_week') or p_recipients is null or p_recipients<0 or p_delivery not in ('sent','manual','restricted','unconfirmed','failed','none') then raise exception 'INVALID_INPUT'; end if;
 if not exists(select 1 from public.tenants where id=p_tenant) then raise exception 'TENANT_NOT_FOUND'; end if;
 insert into public.plan_notices(tenant_id,kind,recipients,delivery,actor) values(p_tenant,p_kind,p_recipients,p_delivery,uid) on conflict(tenant_id,kind) do nothing;
 return found;
end $$;

create or replace function public.due_plan_notices() returns table(tenant_id uuid,store_name text,kind text,deadline timestamptz,locale text,emails text[],hosted boolean,country text)
language plpgsql stable security definer set search_path='' as $$
declare today date:=(now() at time zone 'Europe/Stockholm')::date; enabled boolean:=komisio_private.hosted_subscriptions();
begin
 perform komisio_private.require_identity();
 if not komisio_private.is_billing_actor() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if not komisio_private.billing_enabled() then return; end if;
 return query
 with due as (
  select p.tenant_id,case
    when p.trial_ends_at<=now() then 'trial_ended'
    when (p.trial_ends_at at time zone 'Europe/Stockholm')::date<=today+1 then 'trial_tomorrow'
    when (p.trial_ends_at at time zone 'Europe/Stockholm')::date<=today+7 then 'trial_week'
    when enabled then 'trial_start' end as kind,p.trial_ends_at as deadline
   from public.tenant_plans p where p.state='trial' and p.trial_ends_at is not null
  union all
  select p.tenant_id,'trial_ended',p.trial_ends_at from public.tenant_plans p
   where p.state in ('free','read_only') and p.provider='none' and p.trial_ends_at>now()-interval '3 days'
  union all
  select p.tenant_id,'first_charge',p.hosted_period_start from public.tenant_plans p
   where enabled and p.state='active' and p.provider='stripe' and p.active_until is null
    and p.hosted_period_start>now() and p.hosted_period_start<=now()+interval '7 days'
  union all
  select p.tenant_id,'grace_week',p.grace_ends_at from public.tenant_plans p
   where p.state='past_due' and p.grace_ends_at>now() and p.grace_ends_at<=now()+interval '7 days'
 )
 select d.tenant_id,t.name,d.kind,d.deadline,
  coalesce((select nullif(pr.locale,'') from public.user_profiles pr join public.tenant_members m on m.user_id=pr.user_id where m.tenant_id=d.tenant_id and m.role='owner' order by m.created_at limit 1),'sv'),
  coalesce((select array_agg(lower(u.email) order by m.created_at) from public.tenant_members m join auth.users u on u.id=m.user_id where m.tenant_id=d.tenant_id and m.role='owner' and u.email is not null),'{}'::text[])
, enabled, case when d.kind='first_charge' then (select b.hosted_plan_country from public.tenant_plans b where b.tenant_id=d.tenant_id)
   when enabled then komisio_private.hosted_country(d.tenant_id) end
 from due d join public.tenants t on t.id=d.tenant_id
 where d.kind is not null and not exists(select 1 from public.plan_notices n where n.tenant_id=d.tenant_id and n.kind=d.kind)
 order by d.deadline,d.tenant_id limit 200;
end $$;
revoke all on function public.due_plan_notices() from public,anon;
grant execute on function public.due_plan_notices() to authenticated;
