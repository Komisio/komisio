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
create function pg_temp.ctx() returns jsonb language sql as $$select shopify_media_state(pg_temp.t(),pg_temp.i())->'context'$$;
create function pg_temp.link(p text) returns jsonb language sql as $$
 select jsonb_build_object('photoId',p,'derivative',jsonb_build_object('format','jpeg-v1','sha256',repeat('a',64),'bytes',512))
$$;
create function pg_temp.connect_shop() returns void language sql as $$
 select store_shopify_connection(pg_temp.t(),'fixture.myshopify.com','Synthetic','SEK','{"iv":"a","tag":"b","data":"c"}'::jsonb,'read_products',null);
$$;
select publish_store_policy(pg_temp.t(),gen_random_uuid(),null,(current_store_policy(pg_temp.t())->'policy')||'{"vatModeConsignmentPrivate":"consignment_margin","vatModeStoreOwned":"store_full"}');
select set_config('test.item',gen_random_uuid()::text,true);
select accept_item(pg_temp.t(),pg_temp.i(),'purchase',register_purchase(pg_temp.t(),gen_random_uuid(),'Synthetic',15000,'Fixture',true),null,25000);
select pg_temp.connect_shop();

select set_config('test.other',create_tenant('Synthetic','isolated-'||gen_random_uuid(),gen_random_uuid())::text,true);
create function pg_temp.other() returns uuid language sql as $$select current_setting('test.other')::uuid$$;
select store_shopify_connection(pg_temp.other(),'neutral.myshopify.com','Synthetic','SEK','{"iv":"a","tag":"b","data":"c"}'::jsonb,'read_products',null);
select is(read_shopify_connection(pg_temp.t())->>'control','0','no active controls at installation');
select is(read_shopify_connection(pg_temp.t())->>'reviewed','false','legacy remains available');
select throws_like($$select komisio_private.control_shopify(pg_temp.t(),0,'pause')$$,'%permission denied%','operators only');
reset role;
select throws_like($$select komisio_private.control_shopify(pg_temp.t(),0,'enable')$$,'%SHOPIFY_APPROVAL_DISABLED%','no write permission from preview');
insert into komisio_private.shopify_media_pilots(tenant_id) values(pg_temp.t());
select is(read_shopify_connection(pg_temp.t())->>'reviewed','false','approval alone cannot publish');
create function pg_temp.act(p text) returns bigint language sql as $$
 select komisio_private.control_shopify(pg_temp.t(),coalesce((select max(seq) from komisio_private.shopify_controls where tenant_id=pg_temp.t()),0),p)
$$;
select pg_temp.act('enable');
select is(read_shopify_connection(pg_temp.t())->>'reviewed','true','separate write grant');
select set_config('test.pending',read_shopify_connection(pg_temp.t())->>'control',true);
select pg_temp.act('pause');
select throws_like($$select komisio_private.control_shopify(pg_temp.t(),current_setting('test.pending')::bigint,'reconcile')$$,'%SHOPIFY_CONTROL_CHANGED%','stale operator cannot acknowledge a new pause');
set local role authenticated;
select throws_like($$select read_shopify_connection(pg_temp.t())$$,'%SHOPIFY_PAUSED%','worker cannot claim credentials');
select throws_like($$select prepare_shopify_product(pg_temp.t(),pg_temp.i())$$,'%SHOPIFY_PAUSED%','paused export');
select throws_like($$select record_shopify_order_page(pg_temp.t(),gen_random_uuid(),shopify_order_cursor(pg_temp.t()),shopify_order_cursor(pg_temp.t()),'[]')$$,'%SHOPIFY_PAUSED%','a pending order page cannot commit');
select is(read_shopify_connection(pg_temp.other())->>'control','0','second store unaffected');
select lives_ok($$select accept_item(pg_temp.t(),gen_random_uuid(),'purchase',register_purchase(pg_temp.t(),gen_random_uuid(),'Synthetic',15000,'Fixture',true),null,25000)$$,'local intake remains available');
reset role;
select throws_like($$select pg_temp.act('resume')$$,'%SHOPIFY_RECONCILE_FIRST%','pending work requires reconciliation');
select throws_like($$select pg_temp.act('disable')$$,'%SHOPIFY_PAUSED%','cannot bypass pause by rollback');
select pg_temp.act('reconcile');
select throws_like($$select read_shopify_connection(pg_temp.t())$$,'%SHOPIFY_PAUSED%','reconciliation does not resume');
select pg_temp.act('resume');
select set_config('test.rev',read_shopify_connection(pg_temp.t())->>'revision',true);
select throws_like($$select record_shopify_order_page(pg_temp.t(),gen_random_uuid(),null,null,'[]',false,current_setting('test.pending'),current_setting('test.rev'))$$,'%SHOPIFY_CONNECTION_CHANGED%','stale page refused even after resume');
select throws_like($$select commit_pos_import(pg_temp.t(),gen_random_uuid(),'shopify',null,null,null,null,null,null,false,current_setting('test.pending'),current_setting('test.rev'))$$,'%SHOPIFY_CONNECTION_CHANGED%','stale POS commit refused');
select throws_like($$select prepare_shopify_sync_image(pg_temp.t(),gen_random_uuid(),pg_temp.i(),current_setting('test.pending'),current_setting('test.rev'))$$,'%SHOPIFY_CONNECTION_CHANGED%','stale image cannot consume an intent');
select throws_like($$select prepare_shopify_sync_image(pg_temp.t(),gen_random_uuid(),pg_temp.i(),read_shopify_connection(pg_temp.t())->>'control','0')$$,'%SHOPIFY_CONNECTION_CHANGED%','old credentials refused');
select isnt(read_shopify_connection(pg_temp.t())->>'control',current_setting('test.pending'),'previous jobs remain fenced after resume');
select is((select count(*)::int from komisio_private.shopify_controls where tenant_id=pg_temp.t()),4,'one immutable event per transition');
select throws_like($$delete from komisio_private.shopify_controls where tenant_id=pg_temp.t()$$,'%','audit protected');
select pg_temp.act('disable');
select is(read_shopify_connection(pg_temp.t())->>'reviewed','false','explicit rollback');
select pg_temp.act('enable');
set local role authenticated;
select disconnect_shopify(pg_temp.t());
select pg_temp.connect_shop();
select throws_like($$select read_shopify_connection(pg_temp.t())$$,'%SHOPIFY_CONNECTION_CHANGED%','a replacement cannot inherit a grant');
select * from finish();
rollback;
