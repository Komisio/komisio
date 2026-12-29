begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select is(komisio_private.hosted_trial_end('2026-08-12 15:00:00+02'),'2027-02-01 00:00:00+01'::timestamptz,'old store never before February in Sweden');
select is(komisio_private.hosted_trial_end('2026-11-30 15:15:00+01'),'2027-02-28 15:15:00+01'::timestamptz,'month ends clamp instead of using 90 days');
select is(komisio_private.hosted_trial_end('2027-01-08 10:30:00+01'),'2027-04-08 10:30:00+02'::timestamptz,'calendar months keep the Stockholm clock across DST');
select is(komisio_private.hosted_trial_end('2027-11-30 12:00:00+01'),'2028-02-29 12:00:00+01'::timestamptz,'leap year');
insert into auth.users(id,email,email_confirmed_at) values
 ('f0000000-0000-4000-8000-000000008951','hosted-owner@example.test',now()),
 ('f0000000-0000-4000-8000-000000008952','hosted-host@example.test',now()),
 ('f0000000-0000-4000-8000-000000008953','hosted-actor@example.test',now());
-- Keep other synthetic stores out of the notice batch on a reused local database.
select komisio_private.enable_billing('f0000000-0000-4000-8000-000000008952');
update platform_settings set billing_enabled=false;
set local role authenticated;
set local "request.jwt.claims"='{"sub":"f0000000-0000-4000-8000-000000008951","role":"authenticated"}';
select set_config('test.store',create_tenant('Hosted example','hosted-example',gen_random_uuid())::text,true);
select is(plan_status(current_setting('test.store')::uuid)->>'billing','false','migration does not enable billing');
select throws_ok($$select komisio_private.enable_hosted_subscriptions('f0000000-0000-4000-8000-000000008952')$$,'42501',null,'members cannot launch subscriptions');
reset role;
select komisio_private.register_billing_actor('f0000000-0000-4000-8000-000000008953');
-- Prior runs of the browser fixtures can leave hundreds of trial rows.
-- Suppress their welcome notices only inside this rolled-back fixture.
set local role authenticated;
set local "request.jwt.claims"='{"sub":"f0000000-0000-4000-8000-000000008953","role":"authenticated"}';
reset role;
select count(record_plan_notice(tenant_id,'trial_start',0,'none')) from tenant_plans where state='trial';
set local "request.jwt.claims"='{"sub":"f0000000-0000-4000-8000-000000008951","role":"authenticated"}';
select komisio_private.enable_hosted_subscriptions('f0000000-0000-4000-8000-000000008952');
select komisio_private.enable_hosted_subscriptions('f0000000-0000-4000-8000-000000008952');
select is((select count(*) from tenant_plan_events where tenant_id=current_setting('test.store')::uuid),1::bigint,'enrol once');
select is((select trial_ends_at from tenant_plans where tenant_id=current_setting('test.store')::uuid),(select komisio_private.hosted_trial_end(created_at) from tenants where id=current_setting('test.store')::uuid),'existing store uses registration');
set local role authenticated;
select is(plan_status(current_setting('test.store')::uuid)->>'state','trial','not manually activated');
select set_config('test.new',create_tenant('New hosted example','new-hosted-example',gen_random_uuid())::text,true);
select ok((plan_status(current_setting('test.new')::uuid)->>'daysLeft')::int >= 88,'new store has at least three calendar months');
select is(plan_status(current_setting('test.new')::uuid)->>'hosted','true','hosted plan');
set local "request.jwt.claims"='{"sub":"f0000000-0000-4000-8000-000000008953","role":"authenticated"}';
select is((select array_agg(kind) from due_plan_notices() where tenant_id=current_setting('test.store')::uuid),array['trial_start'],'owner receives advance warning');
select record_plan_notice(current_setting('test.store')::uuid,'trial_start',1,'sent');
select is((select count(*) from due_plan_notices() where tenant_id=current_setting('test.store')::uuid),0::bigint,'no duplicate notice');
reset role;
select set_config('komisio.plan_transition','engine',true);
update tenant_plans set trial_ends_at=now()-interval '1 minute' where tenant_id=current_setting('test.store')::uuid;
select set_config('komisio.plan_transition','',true);
select is(komisio_private.hosted_intake_blocked(current_setting('test.store')::uuid),true,'gate works even before daily expiry');
select throws_like($$insert into public.items(tenant_id) values(current_setting('test.store')::uuid)$$,'%PLAN_INTAKE_PAUSED%','new item stopped');
select throws_like($$insert into public.bag_receipts(tenant_id) values(current_setting('test.store')::uuid)$$,'%PLAN_INTAKE_PAUSED%','new drop-off stopped');
select komisio_private.expire_plans();
set local role authenticated;
set local "request.jwt.claims"='{"sub":"f0000000-0000-4000-8000-000000008951","role":"authenticated"}';
select is(plan_status(current_setting('test.store')::uuid)->>'state','free','free after expiry');
select is(plan_status(current_setting('test.store')::uuid)->>'writable','true','not global read-only');
select is(plan_status(current_setting('test.store')::uuid)->>'intakeBlocked','true','member sees exact restriction');
select lives_ok($$select register_seller(current_setting('test.store')::uuid,gen_random_uuid(),'Existing seller','buyer@example.test','')$$,'other work stays available');
select throws_like($$select reserve_hosted_checkout(current_setting('test.new')::uuid)$$,'%BILLING_COUNTRY_REQUIRED%','no price without a store country');
select publish_store_profile(current_setting('test.new')::uuid,gen_random_uuid(),null,
 '{"address":{"country":"DK","street":"","postalCode":"","city":""},"contact":{"email":"","phone":"","website":""},"openingHours":[],"accepts":"","concept":"","language":"sv"}'::jsonb);
select set_config('test.order',reserve_hosted_checkout(current_setting('test.new')::uuid)::text,true);
select is(reserve_hosted_checkout(current_setting('test.new')::uuid),current_setting('test.order')::jsonb,'same checkout reservation for retries');
select is(current_setting('test.order')::jsonb->>'country','DK','price uses profile country');
select ok(to_timestamp((current_setting('test.order')::jsonb->>'trialEnd')::bigint)>=(plan_status(current_setting('test.new')::uuid)->>'trialEndsAt')::timestamptz,'Checkout cannot shorten trial');
set local "request.jwt.claims"='{"sub":"f0000000-0000-4000-8000-000000008953","role":"authenticated"}';
select throws_ok($$select reserve_hosted_checkout(current_setting('test.new')::uuid)$$,'42501',null,'not even a billing actor may subscribe');
select is(record_billing_event('evt_h_bad','customer.subscription.created',current_setting('test.new')::uuid,'cus_hosted','sub_mismatch','active',null,'{"created":10,"status":"active"}')->>'matched','false','unbound subscription cannot activate');
select is(record_billing_event('evt_h_start','customer.subscription.created',current_setting('test.new')::uuid,'cus_hosted','sub_hosted','active',null,
 jsonb_build_object('created',11,'status','trialing','checkoutNonce',current_setting('test.order')::jsonb->>'nonce'))->>'state','active','confirmed subscription linked');
set local "request.jwt.claims"='{"sub":"f0000000-0000-4000-8000-000000008951","role":"authenticated"}';
select throws_like($$select reserve_hosted_checkout(current_setting('test.new')::uuid)$$,'%SUBSCRIPTION_EXISTS%','no duplicate checkout');
select ok(plan_status(current_setting('test.new')::uuid)->>'firstPaymentAt' is not null,'owner still sees first charge date');
set local "request.jwt.claims"='{"sub":"f0000000-0000-4000-8000-000000008953","role":"authenticated"}';
reset role;
select set_config('komisio.plan_transition','engine',true);
update tenant_plans set hosted_period_start=now()+interval '6 days' where tenant_id=current_setting('test.new')::uuid;
select set_config('komisio.plan_transition','',true);
set local role authenticated;
select is((select array_agg(kind) from due_plan_notices() where tenant_id=current_setting('test.new')::uuid),array['first_charge'],'subscribed owners receive a distinct payment reminder');
select is((select country from due_plan_notices() where tenant_id=current_setting('test.new')::uuid),'DK','remind at the booked price');
select record_plan_notice(current_setting('test.new')::uuid,'first_charge',1,'sent');
select is((select count(*) from due_plan_notices() where tenant_id=current_setting('test.new')::uuid),0::bigint,'no second charge reminder');
select is(record_billing_event('evt_h_stop','customer.subscription.deleted',null,'cus_hosted','sub_hosted','read_only',null,'{"created":12}')->>'state','trial','cancelling never consumes remaining trial');
select is(record_billing_event('evt_h_late','invoice.paid',null,'cus_hosted','sub_hosted','active',null,'{"created":11}')->>'matched','false','late invoice cannot reactivate');
select * from finish();
rollback;
