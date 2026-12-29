-- Watch Stripe's EU VAT checks without touching plan or credit transitions.
-- A check can arrive before Checkout, so resolve ownership at read time.
-- Only the restricted review function may expose these otherwise unlinked rows.
create policy billing_events_vat_private on public.billing_events as restrictive
 for select to authenticated using (type not like 'customer.tax_id.%');
create index billing_events_vat_refs on public.billing_events
 ((detail->>'customerRef'),(detail->>'taxRef')) where type like 'customer.tax_id.%';
create index ai_credit_events_stripe_customer on public.ai_credit_events
 ((detail->>'stripeCustomerRef')) where kind='purchased' and detail ? 'stripeCustomerRef';

create function public.record_stripe_vat(p_event_id text,p_change text,p_created bigint,
 p_live boolean,p_customer_ref text,p_tax_ref text,p_status text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 perform komisio_private.require_identity();
 if komisio_private.is_billing_actor() is not true then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if (p_event_id ~ '^evt_[A-Za-z0-9_]{1,96}$' and p_created between 1 and 9999999999 and p_live is not null
     and p_customer_ref ~ '^[0-9a-f]{64}$' and p_tax_ref ~ '^[0-9a-f]{64}$'
     and ((p_change='deleted' and p_status='deleted')
       or (p_change in ('created','updated') and p_status in ('pending','verified','unverified','unavailable'))))
   is not true then raise exception 'INVALID_INPUT'; end if;
 insert into public.billing_events(id,type,outcome,detail)
 values(p_event_id,'customer.tax_id.'||p_change,'none',jsonb_build_object(
   'customerRef',p_customer_ref,'taxRef',p_tax_ref,'created',p_created,'live',p_live,'status',p_status))
 on conflict(id) do nothing;
 return jsonb_build_object('replayed',not found);
end $$;

create function public.host_vat_reviews() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if public.is_platform_host() is not true or exists(select 1 from komisio_private.current_support_visit())
 then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 return (
   with links as (
     select tenant_id,encode(sha256(convert_to(provider_customer_id,'UTF8')),'hex') as ref
     from public.tenant_plans where provider_customer_id like 'cus_%'
     union
     select tenant_id,detail->>'stripeCustomerRef' from public.ai_credit_events
     where kind='purchased' and reference like 'stripe:%' and detail ? 'stripeCustomerRef'
   ), customers as (
     -- Fail closed on an ambiguous customer shared by several stores.
     select ref,(array_agg(tenant_id))[1] as tenant_id from links group by ref having count(*)=1
   ), checks as (
     select c.tenant_id,b.id,b.type,b.detail->>'status' as status,b.detail->'live' as live,
       (b.detail->>'created')::bigint as created,b.detail->>'taxRef' as tax_ref
     from public.billing_events b join customers c on c.ref=b.detail->>'customerRef'
     where b.type like 'customer.tax_id.%' and b.detail ? 'taxRef'
   ), latest as (
     -- Stripe timestamps have second precision. Deletion is terminal for this
     -- object, updates supersede creation, and ties err on the side of review.
     select distinct on (live,tax_ref) * from checks
     order by live,tax_ref,(status='deleted') desc,created desc,
       (type='customer.tax_id.updated') desc,
       case status when 'unverified' then 0 when 'verified' then 1 when 'unavailable' then 2 else 3 end,id
   )
   select coalesce(jsonb_agg(jsonb_build_object(
     'name',t.name,'slug',t.slug,'status',v.status,'eventId',v.id,'live',v.live,'created',v.created
   ) order by case v.status when 'unverified' then 0 when 'unavailable' then 1 else 2 end,
     v.created,v.id),'[]'::jsonb)
   from latest v join public.tenants t on t.id=v.tenant_id
   where v.status in ('unverified','unavailable','pending')
 );
end $$;
revoke all on function public.record_stripe_vat(text,text,bigint,boolean,text,text,text),
 public.host_vat_reviews() from public,anon,authenticated,service_role;
grant execute on function public.record_stripe_vat(text,text,bigint,boolean,text,text,text),
 public.host_vat_reviews() to authenticated;
