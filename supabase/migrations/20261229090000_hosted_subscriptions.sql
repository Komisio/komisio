-- The migration is inert until the operator explicitly opts this installation in.
-- Keep self-hosted, manual and closed plans independent of the hosted catalogue.
alter table public.platform_settings add column hosted_subscriptions boolean not null default false;
create function komisio_private.hosted_subscriptions() returns boolean
language sql stable security definer set search_path='' as $$
 select billing_enabled and hosted_subscriptions from public.platform_settings;
$$;

create function komisio_private.hosted_trial_end(registered timestamptz) returns timestamptz
language sql stable strict set search_path='' as $$
 select greatest(timestamp '2027-02-01 00:00:00',
    (registered at time zone 'Europe/Stockholm') + interval '3 months') at time zone 'Europe/Stockholm';
$$;
revoke all on function komisio_private.hosted_subscriptions(), komisio_private.hosted_trial_end(timestamptz) from public,anon,authenticated;

create or replace function komisio_private.start_trial() returns trigger
language plpgsql security definer set search_path='' as $$
declare deadline timestamptz;
begin
 if komisio_private.billing_enabled() then
  deadline:=case when komisio_private.hosted_subscriptions()
    then komisio_private.hosted_trial_end(new.created_at) else now()+interval '30 days' end;
  perform set_config('komisio.plan_transition','engine',true);
  insert into public.tenant_plans(tenant_id,state,trial_ends_at,deadline_set_by)
  values(new.id,'trial',deadline,new.created_by);
  perform set_config('komisio.plan_transition','',true);
  perform komisio_private.plan_event(new.id,'trial_started',null,'trial',jsonb_build_object('trialEndsAt',deadline),new.created_by);
 end if;
 return new;
end $$;

-- Run instead of the legacy manual-plan bootstrap. Never contact Stripe here.
create function komisio_private.enable_hosted_subscriptions(p_host uuid) returns integer
language plpgsql security definer set search_path='' as $$
declare t record; deadline timestamptz; n int:=0;
begin
 if p_host is null or not exists(select 1 from auth.users where id=p_host)
    or exists(select 1 from public.platform_hosts where user_id=p_host and kind<>'person')
    then raise exception 'INVALID_INPUT'; end if;
 lock table public.tenants in share row exclusive mode;
 insert into public.platform_hosts(user_id) values(p_host) on conflict do nothing;
 update public.platform_settings set billing_enabled=true,hosted_subscriptions=true,updated_at=now();
 for t in select a.id,a.created_at,p.state,p.trial_ends_at from public.tenants a
  left join public.tenant_plans p on p.tenant_id=a.id
  where p.tenant_id is null or (p.provider='none' and p.state='trial'
     and (p.trial_ends_at is null or p.trial_ends_at<komisio_private.hosted_trial_end(a.created_at)))
  order by a.id for update of a
 loop
  deadline:=komisio_private.hosted_trial_end(t.created_at);
  perform set_config('komisio.plan_transition','engine',true);
  insert into public.tenant_plans(tenant_id,state,trial_ends_at,deadline_set_by)
   values(t.id,'trial',deadline,p_host)
   on conflict(tenant_id) do update set trial_ends_at=excluded.trial_ends_at,updated_at=now(),deadline_set_by=p_host
   where tenant_plans.provider='none' and tenant_plans.state='trial';
  perform set_config('komisio.plan_transition','',true);
  perform komisio_private.plan_event(t.id,'trial_started',t.state,'trial',jsonb_build_object('trialEndsAt',deadline),p_host);
  n:=n+1;
 end loop;
 return n;
end $$;
revoke all on function komisio_private.enable_hosted_subscriptions(uuid) from public,anon,authenticated;

-- Deadlines apply even if the daily materialization has not run yet.
create function komisio_private.hosted_intake_blocked(p_tenant uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select komisio_private.hosted_subscriptions() and exists(
  select 1 from public.tenant_plans p where p.tenant_id=p_tenant and (
   p.state='free' or (p.state='trial' and p.trial_ends_at<=now())
   or (p.state='past_due' and p.grace_ends_at<=now())
   or (p.state='active' and p.active_until<=now())));
$$;
revoke all on function komisio_private.hosted_intake_blocked(uuid) from public,anon,authenticated;
-- All entry points converge on these facts, including import and automation.
-- Do not block inventory adjustments, item pricing, sales, returns or payouts.
create function komisio_private.require_hosted_intake() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if komisio_private.hosted_intake_blocked(new.tenant_id) then
  raise exception 'PLAN_INTAKE_PAUSED' using errcode='55000';
 end if;
 return new;
end $$;
revoke all on function komisio_private.require_hosted_intake() from public,anon,authenticated;
do $$ declare t text;
begin
 foreach t in array array['items','bag_receipts','garment_receipts','reception_sessions',
  'purchase_receipts','seller_handovers','seller_submissions','submission_receptions','external_item_requests'] loop
  execute format('create trigger check_hosted_intake before insert on public.%I for each row execute function komisio_private.require_hosted_intake()',t);
 end loop;
end $$;

-- Price selection uses the published store country. No browser locale fallback.
create function komisio_private.hosted_country(p_tenant uuid) returns text
language sql stable security definer set search_path='' as $$
 select nullif(v.profile#>>'{address,country}','') from public.store_profile_versions v
 where v.tenant_id=p_tenant order by v.version desc limit 1;
$$;
revoke all on function komisio_private.hosted_country(uuid) from public,anon,authenticated;

-- One attempt per store across tabs, users, servers and retries. The hosted
-- checkout expires before another attempt can be issued. Keep the original
-- entitlement when an early subscription is cancelled.
alter table public.tenant_plans
 add column checkout_nonce uuid,
 add column checkout_expires timestamptz,
 add column checkout_trial_end timestamptz,
 add column checkout_country text,
 add column hosted_period_start timestamptz,
 add column hosted_event_created bigint,
 add column hosted_plan_country text;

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
  'daysLeft',case when deadline is not null then greatest(0,ceil(extract(epoch from deadline-now())/86400))::int end);
end $$;

create function public.reserve_hosted_checkout(p_tenant uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare p public.tenant_plans; country text; deadline timestamptz;
begin
 perform komisio_private.require_identity();
 if coalesce(public.tenant_role(p_tenant),'')<>'owner' then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if not komisio_private.hosted_subscriptions() then raise exception 'BILLING_DISABLED'; end if;
 select * into strict p from public.tenant_plans where tenant_id=p_tenant for update;
 if p.state not in ('free','trial') or (p.provider='stripe' and p.state<>'free') then raise exception 'SUBSCRIPTION_EXISTS'; end if;
 country:=komisio_private.hosted_country(p_tenant);
 if country is null then raise exception 'BILLING_COUNTRY_REQUIRED'; end if;
 if p.checkout_expires is null or p.checkout_expires<=now()-interval '5 minutes' then
  select greatest(komisio_private.hosted_trial_end(created_at),p.trial_ends_at) into deadline from public.tenants where id=p_tenant;
  perform set_config('komisio.plan_transition','engine',true);
  update public.tenant_plans set checkout_nonce=gen_random_uuid(),
   checkout_expires=date_trunc('second',now()+interval '1 hour'), checkout_country=country,
   checkout_trial_end=case when deadline>now() then date_trunc('second',greatest(deadline,now()+interval '49 hours'))+interval '1 second' end
   where tenant_id=p_tenant returning * into p;
  perform set_config('komisio.plan_transition','',true);
 elsif p.checkout_country is distinct from country or p.checkout_expires<=now() then raise exception 'CHECKOUT_PENDING';
 end if;
 return jsonb_build_object('nonce',p.checkout_nonce,'country',p.checkout_country,
  'customerId',nullif(p.provider_customer_id,''),'expires',extract(epoch from p.checkout_expires)::bigint,
  'trialEnd',extract(epoch from p.checkout_trial_end)::bigint);
end $$;
revoke all on function public.reserve_hosted_checkout(uuid) from public,anon;
grant execute on function public.reserve_hosted_checkout(uuid) to authenticated;

-- Only one relevant trial notice per run, including a catch-up run. Local
-- calendar dates prevent a midnight deadline from skipping tomorrow's notice.
alter table public.plan_notices drop constraint plan_notices_kind_check;
alter table public.plan_notices add constraint plan_notices_kind_check
 check(kind in ('trial_start','trial_week','trial_tomorrow','trial_ended','grace_week'));
create or replace function public.record_plan_notice(p_tenant uuid,p_kind text,p_recipients integer,p_delivery text) returns boolean
language plpgsql security definer set search_path='' as $$
declare uid uuid:=komisio_private.require_identity();
begin
 if not komisio_private.is_billing_actor() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if p_kind not in ('trial_start','trial_week','trial_tomorrow','trial_ended','grace_week') or p_recipients is null or p_recipients<0 or p_delivery not in ('sent','manual','restricted','unconfirmed','failed','none') then raise exception 'INVALID_INPUT'; end if;
 if not exists(select 1 from public.tenants where id=p_tenant) then raise exception 'TENANT_NOT_FOUND'; end if;
 insert into public.plan_notices(tenant_id,kind,recipients,delivery,actor) values(p_tenant,p_kind,p_recipients,p_delivery,uid) on conflict(tenant_id,kind) do nothing;
 return found;
end $$;

drop function public.due_plan_notices();
create function public.due_plan_notices() returns table(tenant_id uuid,store_name text,kind text,deadline timestamptz,locale text,emails text[],hosted boolean,country text)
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
  select p.tenant_id,'grace_week',p.grace_ends_at from public.tenant_plans p
   where p.state='past_due' and p.grace_ends_at>now() and p.grace_ends_at<=now()+interval '7 days'
 )
 select d.tenant_id,t.name,d.kind,d.deadline,
  coalesce((select nullif(pr.locale,'') from public.user_profiles pr join public.tenant_members m on m.user_id=pr.user_id where m.tenant_id=d.tenant_id and m.role='owner' order by m.created_at limit 1),'sv'),
  coalesce((select array_agg(lower(u.email) order by m.created_at) from public.tenant_members m join auth.users u on u.id=m.user_id where m.tenant_id=d.tenant_id and m.role='owner' and u.email is not null),'{}'::text[])
, enabled, case when enabled then komisio_private.hosted_country(d.tenant_id) end
 from due d join public.tenants t on t.id=d.tenant_id
 where d.kind is not null and not exists(select 1 from public.plan_notices n where n.tenant_id=d.tenant_id and n.kind=d.kind)
 order by d.deadline,d.tenant_id limit 200;
end $$;
revoke all on function public.due_plan_notices() from public,anon;
grant execute on function public.due_plan_notices() to authenticated;

-- Preserve the existing audited transition command and keep its entry point
-- private. Hosted installations additionally require an owner checkout binding
-- or the exact previously linked subscription, never a customer-only match.
alter function public.record_billing_event(text,text,uuid,text,text,text,timestamptz,jsonb)
 set schema komisio_private;
revoke all on function komisio_private.record_billing_event(text,text,uuid,text,text,text,timestamptz,jsonb)
 from public,anon,authenticated;

create function public.record_billing_event(p_event_id text,p_type text,p_tenant uuid,p_customer text,
 p_subscription text,p_outcome text,p_period_end timestamptz,p_detail jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare p public.tenant_plans; tenant uuid:=p_tenant; result jsonb; first_link boolean;
 created bigint:=(p_detail->>'created')::bigint; deadline timestamptz;
begin
 perform komisio_private.require_identity();
 if not komisio_private.is_billing_actor() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if not komisio_private.hosted_subscriptions() then
  return komisio_private.record_billing_event(p_event_id,p_type,p_tenant,p_customer,p_subscription,p_outcome,p_period_end,p_detail);
 end if;
 perform pg_advisory_xact_lock(hashtextextended(p_event_id,1173));
 if exists(select 1 from public.billing_events where id=p_event_id) then return jsonb_build_object('replayed',true); end if;
 if tenant is null and nullif(p_subscription,'') is not null then
  select tenant_id into tenant from public.tenant_plans where provider='stripe' and provider_subscription_id=p_subscription;
 end if;
 perform 1 from public.tenants where id=tenant for update;
 select * into p from public.tenant_plans where tenant_id=tenant for update;
 first_link:=coalesce(p.state in ('trial','free') and p.checkout_nonce is not null
   and p_detail->>'checkoutNonce'=p.checkout_nonce::text
   and p_type in ('checkout.session.completed','customer.subscription.created','customer.subscription.updated')
   and p_outcome in ('active','cancel_at_period_end')
   and (case when p_type='checkout.session.completed' then p_detail->>'paymentStatus' in ('paid','no_payment_required')
     else p_detail->>'status' in ('active','trialing') end),false);
 if p.tenant_id is null or nullif(p_subscription,'') is null or nullif(p_customer,'') is null
  or created is null or p.state in ('closed','read_only') or p.provider='manual'
  or (p.provider_customer_id<>'' and p_customer<>p.provider_customer_id)
  or (not first_link and (p.provider<>'stripe' or p.provider_subscription_id<>p_subscription
     or p.hosted_event_created>created or p_type='checkout.session.completed'
     or (p.state='free' and p_detail->>'status' is distinct from 'active')))
  or p_outcome='none' then
  insert into public.billing_events(id,type,tenant_id,outcome,detail) values(p_event_id,p_type,null,'unmatched',p_detail);
  return jsonb_build_object('replayed',false,'matched',false);
 end if;
 -- An invoice does not undo a scheduled cancellation.
 if p_type='invoice.paid' and p.active_until is not null then
  p_outcome:='cancel_at_period_end'; p_period_end:=p.active_until;
 end if;
 result:=komisio_private.record_billing_event(p_event_id,p_type,tenant,p_customer,p_subscription,p_outcome,p_period_end,p_detail);
 perform set_config('komisio.plan_transition','engine',true);
 update public.tenant_plans set hosted_event_created=created,
  hosted_period_start=case when first_link then p.checkout_trial_end else p.hosted_period_start end,
  hosted_plan_country=case when first_link then p.checkout_country else p.hosted_plan_country end,
  checkout_nonce=null,checkout_expires=null,checkout_trial_end=null,checkout_country=null
  where tenant_id=tenant;
 if p_outcome='read_only' and p.hosted_period_start>now() then
  deadline:=p.hosted_period_start;
  update public.tenant_plans set state='trial',provider='none',trial_ends_at=deadline,
    hosted_period_start=null,provider_subscription_id='' where tenant_id=tenant;
  perform komisio_private.plan_event(tenant,'trial_started','free','trial',jsonb_build_object('trialEndsAt',deadline),auth.uid());
  result:=result||jsonb_build_object('state','trial');
 end if;
 perform set_config('komisio.plan_transition','',true);
 return result;
end $$;
revoke all on function public.record_billing_event(text,text,uuid,text,text,text,timestamptz,jsonb) from public,anon;
grant execute on function public.record_billing_event(text,text,uuid,text,text,text,timestamptz,jsonb) to authenticated;
