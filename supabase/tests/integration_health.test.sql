begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select set_config('test.actor',gen_random_uuid()::text,true);
create function pg_temp.actor() returns uuid language sql as $$select current_setting('test.actor')::uuid$$;
create function pg_temp.t() returns uuid language sql as $$select current_setting('test.tenant')::uuid$$;
create function pg_temp.other() returns uuid language sql as $$select current_setting('test.other')::uuid$$;
create function pg_temp.item() returns uuid language sql as $$select current_setting('test.item')::uuid$$;
insert into auth.users(id,email_confirmed_at) values(pg_temp.actor(),now());
select set_config('request.jwt.claims',jsonb_build_object('sub',pg_temp.actor(),'role','authenticated')::text,true);
set local role authenticated;
select set_config('test.tenant',create_tenant('Synthetic','health-'||gen_random_uuid(),gen_random_uuid())::text,true);
select set_config('test.other',create_tenant('Synthetic','other-'||gen_random_uuid(),gen_random_uuid())::text,true);
select publish_store_policy(pg_temp.t(),gen_random_uuid(),null,(current_store_policy(pg_temp.t())->'policy')
 ||'{"vatModeConsignmentPrivate":"consignment_margin","vatModeStoreOwned":"store_full"}');
select set_config('test.item',gen_random_uuid()::text,true);
select accept_item(pg_temp.t(),pg_temp.item(),'purchase',register_purchase(pg_temp.t(),gen_random_uuid(),'Synthetic',15000,'Fixture',true),null,25000);
select throws_ok($$select * from komisio_private.integration_health(pg_temp.t())$$,'42501',null,'even the owner cannot read operator signals');
set local role anon;
select throws_ok($$select * from komisio_private.integration_health(null)$$,'42501',null,'anonymous call denied');
set local role service_role;
select throws_ok($$select * from komisio_private.integration_health(null)$$,'42501',null,'service role denied');
reset role;

select ok(not has_function_privilege(r,'komisio_private.integration_health(uuid,text[])','execute'),r||' has no execute grant')
from unnest(array['anon','authenticated','service_role']) r;
select throws_ok($$select * from komisio_private.integration_health(null)$$,'22023','INVALID_SCOPE','no all-store mode');
select throws_ok($$select * from komisio_private.integration_health(gen_random_uuid())$$,'22023','INVALID_SCOPE','unknown store is never healthy');
select throws_ok($$select * from komisio_private.integration_health(pg_temp.t(),array['private-marker'])$$,
 '22023','INVALID_SAMPLE','never echo invalid sample values');
select throws_ok($$select * from komisio_private.integration_health(pg_temp.t(),array_fill('gid://shopify/Order/1'::text,array[51]))$$,
 '22023','INVALID_SAMPLE','one bounded order page per sample');
select throws_ok($$select * from komisio_private.integration_health(pg_temp.t(),array[null]::text[])$$,
 '22023','INVALID_SAMPLE','no null entries');

select throws_ok($$select * from komisio_private.integration_health(pg_temp.t(),'{}')$$,
 '22023','INVALID_SAMPLE','empty sample cannot be mistaken for verified completeness');
select throws_ok($$select * from komisio_private.integration_health(pg_temp.t(),array[['gid://shopify/Order/1']])$$,
 '22023','INVALID_SAMPLE','only a single page accepted');
create temp view health as select * from komisio_private.integration_health(pg_temp.t());
select results_eq($$select integration,stream from health order by 1,2$$,
 $$values ('economic','vouchers'),('fortnox','vouchers'),('shopify','listings'),('shopify','orders'),
          ('shopify','refunds'),('zettle','receipts')$$,'only fixed integration and stream names');
select ok(bool_and(last_pull_at is null and last_success_at is null and oldest_pending_at is null
 and pending_count=0 and retry_count=0 and unresolved_count=0 and missing_count is null),
 'no history is distinct from a successful empty pull') from health;

-- Old evidence plus a fresh, empty page. A different store already has the expected order.
insert into public.shopify_orders(tenant_id,order_gid,name,occurred_at,updated_at,currency,amount_ore,
 financial_status,is_test,cancelled,lines,created_by,created_at)
values(pg_temp.other(),'gid://shopify/Order/1','private-marker',now(),now(),'SEK',25000,'PAID',false,false,
 '[]',pg_temp.actor(),now()-interval '2 days');
insert into public.shopify_order_pulls(id,tenant_id,page,order_count,created_by,created_at)
values(gen_random_uuid(),pg_temp.t(),'[]',0,pg_temp.actor(),now());
select ok(last_pull_at=now() and last_success_at is null and pending_count=0 and unresolved_count=0
 and oldest_pending_at is null and missing_count is null,'empty page is fresh without a fabricated sale')
from health where stream='orders';
create temp view sampled as
 select * from komisio_private.integration_health(pg_temp.t(),array['gid://shopify/Order/1','gid://shopify/Order/1']);
select is(missing_count,1::bigint,'omitted order seen once despite duplicates and other store match') from sampled where stream='orders';
select is(count(missing_count),1::bigint,'sample never applied to other streams') from sampled;

-- Simulate delivery without an outcome, then an interrupted reconciliation and an engine replay.
insert into public.shopify_orders(tenant_id,order_gid,name,occurred_at,updated_at,currency,amount_ore,
 financial_status,is_test,cancelled,lines,created_by,created_at)
values(pg_temp.t(),'gid://shopify/Order/1','private-marker',now(),now(),'SEK',25000,'PAID',false,false,
 jsonb_build_array(jsonb_build_object('itemId',pg_temp.item(),'lineNo',1,'priceOre',25000)),pg_temp.actor(),now()-interval '1 hour');
select ok(missing_count=0 and last_pull_at=now() and pending_count=1 and oldest_pending_at=now()-interval '1 hour'
 and unresolved_count=0,'successful pull cannot hide a stalled worker') from sampled where stream='orders';
select set_config('test.order',(select id from public.shopify_orders where tenant_id=pg_temp.t())::text,true);
insert into public.shopify_order_outcomes(tenant_id,order_id,error_code,created_by)
values(pg_temp.t(),current_setting('test.order')::uuid,'SHOPIFY_RECORD_FAILED',pg_temp.actor());
select ok(unresolved_count=1 and retry_count=0 and pending_count=1,'initial failure counted once') from health where stream='orders';
set local role authenticated;
select reconcile_shopify_order(pg_temp.t(),current_setting('test.order')::uuid);
select reconcile_shopify_order(pg_temp.t(),current_setting('test.order')::uuid);
reset role;
select ok(pending_count=0 and oldest_pending_at is null and unresolved_count=0 and last_success_at is not null
 and retry_count=1 and missing_count=0,'recovery clears the exception and duplicate replay adds no attempt')
from sampled where stream='orders';
select is((select count(*) from public.sales where tenant_id=pg_temp.t()),1::bigint,'exactly one sale after replay');
insert into public.shopify_order_outcomes(tenant_id,order_id,error_code,created_by)
values(pg_temp.t(),current_setting('test.order')::uuid,'SHOPIFY_ORDER_CHANGED',pg_temp.actor());
select ok(unresolved_count=1 and retry_count=1 and last_success_at is not null and oldest_pending_at=now(),
 'a later change starts its own wait without adding an attempt') from health where stream='orders';

set local role authenticated;
select reconcile_shopify_order(pg_temp.t(),current_setting('test.order')::uuid);
reset role;
select is(unresolved_count,1::bigint,'replaying old facts does not resolve a provider change') from health where stream='orders';

-- Separate return lines must not collapse into the latest outcome for the entire refund.
insert into public.shopify_refunds(tenant_id,order_id,refund_gid,occurred_at,amount_ore,lines,created_by)
values(pg_temp.t(),current_setting('test.order')::uuid,'gid://shopify/Refund/1',now(),25000,
 '[{"lineNo":1},{"lineNo":2}]',pg_temp.actor());
insert into public.shopify_refund_outcomes(tenant_id,refund_id,line_no,error_code,created_by)
select tenant_id,id,1,'SHOPIFY_REFUND_HELD',pg_temp.actor() from public.shopify_refunds where tenant_id=pg_temp.t();
select ok(pending_count=2 and unresolved_count=1 and last_success_at is null,
 'held and unprocessed refund lines remain visible') from health where stream='refunds';
insert into public.shopify_refund_outcomes(tenant_id,refund_id,line_no,return_id,created_by)
select tenant_id,id,n,gen_random_uuid(),pg_temp.actor() from public.shopify_refunds cross join generate_series(1,2) n where tenant_id=pg_temp.t();
select ok(pending_count=0 and unresolved_count=0 and retry_count=1 and last_success_at is not null,
 'latest outcome per refund line wins') from health where stream='refunds';
insert into public.shopify_refunds(tenant_id,order_id,refund_gid,occurred_at,amount_ore,lines,created_by)
values(pg_temp.t(),current_setting('test.order')::uuid,'gid://shopify/Refund/2',now(),1200,'[]',pg_temp.actor());
select is(unresolved_count,1::bigint,'empty refund cannot silently disappear') from health where stream='refunds';

insert into komisio_private.shopify_queue_events(tenant_id,item_id,step,actor_id,state,stamp,receipt,recorded_at)
select pg_temp.t(),pg_temp.item(),n,pg_temp.actor(),s,'{"opaque":"private-marker"}','{"sealed":"private-marker"}',now()-age
from (values (1,'approved',interval '2 hours'),(2,'running',interval '90 minutes'),(3,'retry',interval '1 hour')) as states(n,s,age);
select ok(retry_count=1 and unverified_count=1 and pending_count=1 and oldest_pending_at=now()-interval '2 hours' and unresolved_count=0,
 'throttling preserves original queue age') from health where stream='listings';
insert into komisio_private.shopify_queue_events(tenant_id,item_id,step,actor_id,state,stamp,recorded_at)
values(pg_temp.t(),pg_temp.item(),4,pg_temp.actor(),'running','{}',now()-interval '11 minutes');
select ok(pending_count=1 and unresolved_count=1,'abandoned listing claim needs review') from health where stream='listings';
insert into komisio_private.shopify_queue_events(tenant_id,item_id,step,actor_id,state,stamp,recorded_at)
select pg_temp.t(),pg_temp.item(),n,pg_temp.actor(),s,'{}',now()
from (values (5,'held'),(6,'approved'),(7,'running'),(8,'done')) as states(n,s);
select ok(last_success_at is null and unverified_count=1,
 'raw completion is not proof even if the journal says done') from health where stream='listings';
insert into komisio_private.shopify_queue_events(tenant_id,item_id,step,actor_id,state,stamp,recorded_at)
values(pg_temp.t(),pg_temp.item(),9,pg_temp.actor(),'approved','{}',now());
select ok(last_success_at is null and unverified_count=1 and pending_count=1 and unresolved_count=0 and oldest_pending_at=now() and retry_count=1,
 'new approval starts a new wait and still needs verification') from health where stream='listings';

insert into public.zettle_imports(tenant_id,external_id,occurred_at,currency,amount_ore,lines,created_by)
values(pg_temp.t(),gen_random_uuid(),now(),'SEK',-500,'[]',pg_temp.actor());
insert into public.zettle_receipt_outcomes(tenant_id,import_id,mapping_revision,error_code,created_by,created_at)
select tenant_id,id,0,'ZETTLE_REFUND_HELD',pg_temp.actor(),now()-interval '1 minute'
from public.zettle_imports where tenant_id=pg_temp.t();
select ok(pending_count=1 and unresolved_count=1,'receipt exception is store-local') from health where integration='zettle';
insert into public.zettle_receipt_outcomes(tenant_id,import_id,mapping_revision,return_ids,created_by,created_at)
select tenant_id,id,0,array[gen_random_uuid()],pg_temp.actor(),now() from public.zettle_imports where tenant_id=pg_temp.t();
select ok(pending_count=0 and retry_count=1 and unresolved_count=0 and last_success_at=now(),
 'completed returns also resolve receipt exceptions') from health where integration='zettle';

select ok(bool_and(last_success_at is null and last_pull_at is null and retry_count=0 and unresolved_count=0)
 and sum(unverified_count)=0 and sum(pending_count)=1 and min(oldest_pending_at)=now()-interval '2 days',
 'second store has only its own original order') from komisio_private.integration_health(pg_temp.other());
select is((select array_agg(attname::text order by attnum) from pg_attribute where attrelid='health'::regclass and attnum>0),
 array['integration','stream','last_pull_at','last_success_at','oldest_pending_at','pending_count','retry_count','unresolved_count','missing_count','unverified_count'],
 'strict output allowlist');
select ok(jsonb_agg(to_jsonb(s))::text !~ 'private-marker|gid://|[0-9a-f]{8}-[0-9a-f]{4}-',
 'no identifiers, receipt or payload content in output') from sampled s;
select * from finish();
rollback;
