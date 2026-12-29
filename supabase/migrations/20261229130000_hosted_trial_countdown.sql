-- Use one calendar for hosted trial dates, including DST and midnight cutoffs.
-- Timestamps still govern access. The countdown never changes an entitlement.
create function komisio_private.hosted_days_left(deadline timestamptz, as_of timestamptz)
returns integer language sql stable strict set search_path='' as $$
 select greatest(0,(deadline at time zone 'Europe/Stockholm')::date -
                   (as_of at time zone 'Europe/Stockholm')::date);
$$;
revoke all on function komisio_private.hosted_days_left(timestamptz,timestamptz)
 from public,anon,authenticated;

create or replace function public.plan_status(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare p public.tenant_plans; hosted boolean; paused boolean; deadline timestamptz;
begin
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin','staff','readonly','automation')
  and not public.is_platform_host() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if not komisio_private.billing_enabled() then return jsonb_build_object('billing',false,'state','active','writable',true); end if;
 select * into p from public.tenant_plans where tenant_id=p_tenant;
 if not found then return jsonb_build_object('billing',true,'state','active','writable',true,'provider','none'); end if;
 hosted:=komisio_private.hosted_subscriptions();
 paused:=komisio_private.hosted_intake_blocked(p_tenant);
 deadline:=case when p.state='trial' then p.trial_ends_at when p.state='past_due' then p.grace_ends_at end;
 return jsonb_build_object('billing',true,'state',case when paused then 'free' else p.state end,
  'writable',p.state not in ('read_only','closed'),'provider',p.provider,'trialEndsAt',p.trial_ends_at,
  'graceEndsAt',p.grace_ends_at,'activeUntil',p.active_until,'hosted',hosted,'intakeBlocked',paused,
  'country',case when hosted then case when p.provider='stripe' and not paused then p.hosted_plan_country
     else komisio_private.hosted_country(p_tenant) end end,
  'firstPaymentAt',case when p.state='active' and p.provider='stripe' and p.hosted_period_start>now() then p.hosted_period_start end,
  'trialRefreshAt',case when hosted and p.state='trial' and deadline>now() then
    least(deadline,(((now() at time zone 'Europe/Stockholm')::date+1)::timestamp at time zone 'Europe/Stockholm')) end,
  'daysLeft',case when hosted and p.state='trial' then komisio_private.hosted_days_left(deadline,now())
    when deadline is not null then greatest(0,ceil(extract(epoch from deadline-now())/86400))::int end);
end $$;

alter table public.plan_notices drop constraint plan_notices_kind_check;
alter table public.plan_notices add constraint plan_notices_kind_check
 check(kind in ('first_charge','trial_start','trial_month','trial_week','trial_tomorrow','trial_ended','grace_week'));
create or replace function public.record_plan_notice(p_tenant uuid,p_kind text,p_recipients integer,p_delivery text) returns boolean
language plpgsql security definer set search_path='' as $$
declare uid uuid:=komisio_private.require_identity();
begin
 if not komisio_private.is_billing_actor() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if p_kind not in ('first_charge','trial_start','trial_month','trial_week','trial_tomorrow','trial_ended','grace_week') or p_recipients is null or p_recipients<0 or p_delivery not in ('sent','manual','restricted','unconfirmed','failed','none') then raise exception 'INVALID_INPUT'; end if;
 if not exists(select 1 from public.tenants where id=p_tenant) then raise exception 'TENANT_NOT_FOUND'; end if;
 insert into public.plan_notices(tenant_id,kind,recipients,delivery,actor) values(p_tenant,p_kind,p_recipients,p_delivery,uid) on conflict(tenant_id,kind) do nothing;
 return found;
end $$;

-- Include the actual count in a catch-up run. Choose only the most relevant
-- reminder, including when a store first enters billing close to expiry.
drop function public.due_plan_notices();
create function public.due_plan_notices() returns table(tenant_id uuid,store_name text,kind text,deadline timestamptz,locale text,emails text[],hosted boolean,country text,days_left integer)
language plpgsql stable security definer set search_path='' as $$
declare enabled boolean:=komisio_private.hosted_subscriptions();
begin
 perform komisio_private.require_identity();
 if not komisio_private.is_billing_actor() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if not komisio_private.billing_enabled() then return; end if;
 return query
 with due as (
  select p.tenant_id,case
    when p.trial_ends_at<=now() then 'trial_ended'
    when komisio_private.hosted_days_left(p.trial_ends_at,now())<=1 then 'trial_tomorrow'
    when komisio_private.hosted_days_left(p.trial_ends_at,now())<=7 then 'trial_week'
    when enabled and komisio_private.hosted_days_left(p.trial_ends_at,now())<=30 then 'trial_month'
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
   when enabled then komisio_private.hosted_country(d.tenant_id) end,
   case when enabled then komisio_private.hosted_days_left(d.deadline,now()) end
 from due d join public.tenants t on t.id=d.tenant_id
 where d.kind is not null and not exists(select 1 from public.plan_notices n where n.tenant_id=d.tenant_id and n.kind=d.kind)
 order by d.deadline,d.tenant_id limit 200;
end $$;
revoke all on function public.due_plan_notices() from public,anon;
grant execute on function public.due_plan_notices() to authenticated;
