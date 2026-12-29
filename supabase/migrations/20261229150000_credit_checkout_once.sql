-- Stripe can report one paid Checkout session through different event IDs.
-- Preserve event references for historical retries, and enforce global
-- settlement uniqueness on the fingerprint from new signed receipts.
create unique index ai_credit_events_checkout_once on public.ai_credit_events
 ((detail->>'stripeCheckoutRef'))
 where kind='purchased' and detail ? 'stripeCheckoutRef';

create or replace function public.record_ai_credit_purchase(
 p_event_id text,p_tenant uuid,p_amount_ore bigint,p_detail jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform komisio_private.require_identity();
 if komisio_private.is_billing_actor() is not true then
  raise exception 'FORBIDDEN' using errcode='42501';
 end if;
 if p_event_id is null or length(p_event_id) not between 1 and 200 or p_tenant is null
  or p_amount_ore is null or p_amount_ore<=0 or p_amount_ore>10000000 then
  raise exception 'INVALID_INPUT';
 end if;
 -- Keep the previous actor contract during a migration-first rollout.
 if (p_detail ? 'stripeCheckoutRef' or p_detail ? 'paymentStatus') and
  (p_detail->>'paymentStatus'='paid' and p_detail->>'stripeCheckoutRef' ~ '^[0-9a-f]{64}$'
    and p_amount_ore=10000) is not true then
  raise exception 'INVALID_INPUT';
 end if;
 if not exists(select 1 from public.tenants where id=p_tenant) then
  return jsonb_build_object('replayed',false,'matched',false);
 end if;
 insert into public.ai_credit_events(tenant_id,kind,amount_ore,funded_by,period,reference,detail)
 values(p_tenant,'purchased',p_amount_ore,'purchased',komisio_private.usage_period(clock_timestamp()),
   'stripe:'||p_event_id,coalesce(p_detail,'{}'))
 on conflict do nothing;
 if not found then return jsonb_build_object('replayed',true); end if;
 perform komisio_private.record_access(p_tenant,'ai.credits_purchased',null,jsonb_build_object('amountOre',p_amount_ore));
 return jsonb_build_object('replayed',false,'matched',true);
end $$;
