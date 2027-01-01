begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select set_config('test.actor',gen_random_uuid()::text,true);
insert into auth.users(id,email_confirmed_at) values(current_setting('test.actor')::uuid,now());
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.actor'),'role','authenticated')::text,true);
set local role authenticated;
select set_config('test.tenant',create_tenant('Synthetic', 'media-'||gen_random_uuid(),gen_random_uuid())::text,true);
create function pg_temp.t() returns uuid language sql as $$select current_setting('test.tenant')::uuid$$;
create function pg_temp.i() returns uuid language sql as $$select current_setting('test.item')::uuid$$;
select publish_store_policy(pg_temp.t(),gen_random_uuid(),null,(current_store_policy(pg_temp.t())->'policy')||'{"vatModeConsignmentPrivate":"consignment_margin","vatModeStoreOwned":"store_full"}');
select set_config('test.item',gen_random_uuid()::text,true);
select accept_item(pg_temp.t(),pg_temp.i(),'purchase',register_purchase(pg_temp.t(),gen_random_uuid(),'Synthetic',15000,'Fixture',true),null,25000);


select set_config('test.other',create_tenant('Synthetic','other-'||gen_random_uuid(),gen_random_uuid())::text,true);
reset role;
insert into komisio_private.storefront_pilots(tenant_id,listing_language) values(pg_temp.t(),'de');
set local role authenticated;
select save_storefront_draft(pg_temp.t(),pg_temp.i(),gen_random_uuid(),0,0,'{"de":{"title":"Mantel"}}',(storefront_draft(pg_temp.t(),pg_temp.i())->>'activation')::uuid);
create function pg_temp.page(f text default 'all') returns jsonb language sql as $$
 select shopify_queue_page(pg_temp.t(),null,f)
$$;
create function pg_temp.move(a text,n int) returns jsonb language sql as $$
 select shopify_queue_step(pg_temp.t(),pg_temp.i(),n,a,case when a='approved' then jsonb_build_object(
 'activation',storefront_draft(pg_temp.t(),pg_temp.i())->'activation','version',2,'gallery',0,'language','de',
 'mediaStep',0,'approvalId',gen_random_uuid()) end,
 case when a in ('approved','running','done','retry') then '{"iv":"i","tag":"t","data":"d"}'::jsonb end,null)
$$;
select is(pg_temp.page(),null,'off by default');
select throws_like($$select pg_temp.move('read',0)$$,'%DISABLED%','cannot start outside pilot');
reset role;
update komisio_private.storefront_pilots set queue_enabled=true where tenant_id=pg_temp.t();
set local role authenticated;
select is(pg_temp.page()#>>'{0,reason}','incomplete','title alone is incomplete');
select is(pg_temp.page('held')#>>'{0,state}','held','filter finds incomplete drafts');
select is(pg_temp.page('approved'),'[]'::jsonb,'not eligible for publication');
select is(shopify_queue_page(current_setting('test.other')::uuid,null,'all'),null,'independent store remains disabled');
select is(pg_temp.move('read',0)->>'step','0','no implicit approval');
select throws_like($$select pg_temp.move('running',0)$$,'%CHANGED%','cannot skip approval');
select throws_like($$select pg_temp.move('approved',0)$$,'%CHANGED%','incomplete or stale version');
select save_storefront_draft(pg_temp.t(),pg_temp.i(),gen_random_uuid(),1,0,'{"de":{"description":"Blau"}}',(storefront_draft(pg_temp.t(),pg_temp.i())->>'activation')::uuid);
select throws_like($$select pg_temp.move('approved',0)$$,'%SHOPIFY_%','no approved media or verified link');
select throws_like($$select pg_temp.move('read',2)$$,'%CHANGED%','reject stale step');
select throws_like($$select shopify_queue_step(pg_temp.t(),gen_random_uuid(),0,'read',null,null,null)$$,'%CHANGED%','reject unrelated item');
reset role;
select ok(not has_table_privilege('authenticated','komisio_private.shopify_queue_events','insert'),'no direct inserts');
select ok(not has_function_privilege('anon','public.shopify_queue_page(uuid,uuid,text)','execute'),'no anonymous reads');
-- Model an existing approval and exercise claim, retry, release and cancellation.
insert into komisio_private.shopify_queue_events(tenant_id,item_id,step,actor_id,state,stamp,receipt)
select tenant_id,pg_temp.i(),1,current_setting('test.actor')::uuid,'approved',
 jsonb_build_object('activation',activation,'version',2,'gallery',0,'language','de'),'{"iv":"i","tag":"t","data":"d"}'
 from komisio_private.storefront_pilots where tenant_id=pg_temp.t();
set local role authenticated;
select is(pg_temp.move('running',1)->>'step','2','first claim');
select throws_like($$select pg_temp.move('running',1)$$,'%CHANGED%','concurrent claim refused');
select throws_like($$select pg_temp.move('cancelled',2)$$,'%CHANGED%','in-flight work cannot be revoked');
select is(pg_temp.move('retry',2)->>'step','3','record throttle');
select is(pg_temp.move('running',3)->>'step','4','explicit retry');
select is(pg_temp.move('retry',4)->>'step','5','second throttle');
select is(pg_temp.move('cancelled',5)->>'step','6','cancel before dispatch');
select throws_like($$select pg_temp.move('running',6)$$,'%CHANGED%','cancelled work cannot run');
select ok(not (pg_temp.page()->0 ? 'receipt'),'no private proof on queue page');
reset role;
select set_config('test.outsider',gen_random_uuid()::text,true);
insert into auth.users(id,email_confirmed_at) values(current_setting('test.outsider')::uuid,now());
set local role authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.outsider'),'role','authenticated')::text,true);
select throws_like($$select pg_temp.page()$$,'%FORBIDDEN%','cross-store read denied');
select throws_like($$select pg_temp.move('read',6)$$,'%FORBIDDEN%','cross-store dispatch denied');
select * from finish();
rollback;
