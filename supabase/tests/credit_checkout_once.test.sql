begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id,email,email_confirmed_at) values
 ('f0000000-0000-4000-8000-000000009141','pack-owner@example.test',now()),
 ('f0000000-0000-4000-8000-000000009142','pack-actor@example.test',now());
select komisio_private.register_billing_actor('f0000000-0000-4000-8000-000000009142');
set local role authenticated;
set local request.jwt.claims='{"sub":"f0000000-0000-4000-8000-000000009141","role":"authenticated"}';
select set_config('test.pack',create_tenant('Pack test','pack-test',gen_random_uuid())::text,true);
select set_config('test.pack2',create_tenant('Pack two','pack-two',gen_random_uuid())::text,true);
select set_config('test.receipt',jsonb_build_object('stripeCheckoutRef',repeat('a',64),'paymentStatus','paid')::text,true);
select throws_ok($$select record_ai_credit_purchase('evt_ok',current_setting('test.pack')::uuid,10000,current_setting('test.receipt')::jsonb)$$,'42501',null,'owner cannot grant credits');
set local request.jwt.claims='{"sub":"f0000000-0000-4000-8000-000000009142","role":"authenticated"}';
select throws_ok($$select record_ai_credit_purchase('evt_empty',current_setting('test.pack')::uuid,10000,'{}')$$,'23514',null,'an old receiver cannot grant a pack without settlement evidence');
select throws_ok($$select record_ai_credit_purchase('evt_unpaid',current_setting('test.pack')::uuid,10000,current_setting('test.receipt')::jsonb||'{"paymentStatus":"unpaid"}')$$,'P0001','INVALID_INPUT','pending payment rejected');
select throws_ok($$select record_ai_credit_purchase('evt_bad',current_setting('test.pack')::uuid,10000,'{"paymentStatus":"paid","stripeCheckoutRef":"cs_private"}')$$,'P0001','INVALID_INPUT','raw session id rejected');
select throws_ok($$select record_ai_credit_purchase('evt_invalid',current_setting('test.pack')::uuid,10000,current_setting('test.receipt')::jsonb-'paymentStatus')$$,'P0001','INVALID_INPUT','missing payment status rejected');
select is(record_ai_credit_purchase('evt_ok',current_setting('test.pack')::uuid,10000,current_setting('test.receipt')::jsonb)->>'matched','true','first paid event grants one pack');
select is(record_ai_credit_purchase('evt_ok',current_setting('test.pack')::uuid,10000,current_setting('test.receipt')::jsonb)->>'replayed','true','same event replayed');
select is(record_ai_credit_purchase('evt_async',current_setting('test.pack')::uuid,10000,current_setting('test.receipt')::jsonb)->>'replayed','true','a different event cannot settle the same checkout');
select is(record_ai_credit_purchase('evt_cross',current_setting('test.pack2')::uuid,10000,current_setting('test.receipt')::jsonb)->>'replayed','true','same checkout cannot move between stores');
select is(record_ai_credit_purchase('evt_pack2',current_setting('test.pack2')::uuid,10000,jsonb_build_object('stripeCheckoutRef',repeat('b',64),'paymentStatus','paid'))->>'matched','true','different paid checkout settles normally');
reset role;
select is((select sum(amount_ore) from ai_credit_events where tenant_id=current_setting('test.pack')::uuid and kind='purchased'),10000::numeric,'exactly 100 credits');
select is((select count(*) from ai_credit_events where tenant_id=current_setting('test.pack2')::uuid and kind='purchased'),1::bigint,'only the separate checkout');
select * from finish();
rollback;
