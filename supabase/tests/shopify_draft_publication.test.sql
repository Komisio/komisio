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
select set_config('test.a',gen_random_uuid()::text,true);
select set_config('test.b',gen_random_uuid()::text,true);
reset role;
insert into komisio_private.shopify_media_pilots(tenant_id) values(pg_temp.t());
insert into storage.objects(bucket_id,name)
select 'item-photos',pg_temp.t()||'/'||pg_temp.i()||'/'||id||'.jpg'
from unnest(array[current_setting('test.a'),current_setting('test.b')]) id;
set local role authenticated;
select change_item_photo(pg_temp.t(),gen_random_uuid(),pg_temp.i(),0,'add',current_setting('test.a')::uuid);
select change_item_photo(pg_temp.t(),gen_random_uuid(),pg_temp.i(),1,'add',current_setting('test.b')::uuid);
select set_config('test.binding',pg_temp.ctx()::text,true);
select set_config('test.request',gen_random_uuid()::text,true);
create function pg_temp.links() returns jsonb language sql as $$
 select jsonb_build_array(pg_temp.link(current_setting('test.b')),pg_temp.link(current_setting('test.a')))
$$;
create function pg_temp.approve() returns jsonb language sql as $$
 select approve_shopify_media(pg_temp.t(),pg_temp.i(),current_setting('test.request')::uuid,current_setting('test.binding')::jsonb,pg_temp.links())
$$;

select pg_temp.approve();
select set_config('test.export',prepare_shopify_product(pg_temp.t(),pg_temp.i())::text,true);
select set_config('test.rev',pg_temp.ctx()->>'connectionRevision',true);
select set_config('test.control','0',true);
create function pg_temp.step(n int,box jsonb default null) returns jsonb language sql as $$
 select shopify_draft_step(pg_temp.t(),current_setting('test.export')::uuid,current_setting('test.control'),current_setting('test.rev'),current_setting('test.request')::uuid,n,box)
$$;
select throws_like($$select pg_temp.step(null)$$,'%SHOPIFY_DRAFT_DISABLED%','approval alone does not grant writes');
select throws_like($$select * from komisio_private.shopify_draft_events$$,'%permission denied%','journal stays private');
reset role;
select set_config('test.control',komisio_private.control_shopify(pg_temp.t(),0,'enable')::text,true);
set local role authenticated;
select throws_like($$select pg_temp.step(null)$$,'%SHOPIFY_DRAFT_DISABLED%','image preference required');
select save_integration_sync_preference(pg_temp.t(),gen_random_uuid(),'shopify','fixture.myshopify.com',null,true);
select is(pg_temp.step(null)->>'step','0','new draft');
select throws_like($$select pg_temp.step(0,'{}')$$,'%INVALID_INPUT%','reject malformed receipt');
select is(pg_temp.step(0,'{"iv":"a","tag":"b","data":"c"}')->>'step','1','intent persisted before dispatch');
select throws_like($$select pg_temp.step(0,'{"iv":"a","tag":"b","data":"c"}')$$,'%SHOPIFY_DRAFT_BUSY%','concurrent writer loses');
select is(pg_temp.step(null)#>>'{receipt,data}','c','a retry reads the interrupted step');
select throws_like($$select pg_temp.step(0)$$,'%SHOPIFY_DRAFT_BUSY%','a stale worker cannot dispatch');
select throws_like($$select shopify_draft_step(gen_random_uuid(),current_setting('test.export')::uuid,'0','1',gen_random_uuid(),null,null)$$,'%FORBIDDEN%','foreign store denied');
select is(shopify_draft_result(pg_temp.t(),current_setting('test.export')::uuid,'SHOPIFY_DRAFT_PENDING'),null::text,'pending has no active product');
select is(shopify_product_status(pg_temp.t())#>>'{0,errorCode}','SHOPIFY_DRAFT_PENDING','visible retry from product history');
select is(shopify_product_status(pg_temp.t())#>>'{0,imageStatus}','pending','reviewed gallery is pending rather than absent');
savepoint scale;
do $$
declare item uuid;
begin
 for i in 1..51 loop
   item:=gen_random_uuid();
   perform accept_item(pg_temp.t(),item,'purchase',register_purchase(pg_temp.t(),gen_random_uuid(),'Synthetic',15000,'Fixture',true),null,25000);
   perform prepare_shopify_product(pg_temp.t(),item);
 end loop;
end $$;
select is(jsonb_array_length(shopify_product_status(pg_temp.t())),50,'history is bounded before aggregation');
select is(shopify_product_status(pg_temp.t())#>>'{0,itemId}',pg_temp.i()::text,'older incomplete draft prioritized');
rollback to scale;
select ok(not shopify_draft_reconciled(pg_temp.t(),current_setting('test.export')::uuid,1),'no recovery before operator review');
savepoint before_activation;
select finish_shopify_product(pg_temp.t(),current_setting('test.export')::uuid,'synced',null,'gid://shopify/Product/1','gid://shopify/ProductVariant/2','gid://shopify/InventoryItem/3');
select is(shopify_product_status(pg_temp.t())#>>'{0,proof,step}','1','the application receives the sealed receipt to verify first');
select is(shopify_draft_proof(pg_temp.t(),current_setting('test.export')::uuid)->>'step','1','replay also requires verification');
reset role;
select komisio_private.control_shopify(pg_temp.t(),current_setting('test.control')::bigint,'disable');
set local role authenticated;
select throws_like($$select prepare_shopify_product(pg_temp.t(),pg_temp.i())$$,'%SHOPIFY_DRAFT_HELD%','a legacy success claim cannot lift the fence');
select is(shopify_draft_result(pg_temp.t(),current_setting('test.export')::uuid,'SHOPIFY_DRAFT_PENDING'),'gid://shopify/Product/1','late failure cannot undo completion');
rollback to before_activation;
reset role;
select set_config('test.control',komisio_private.control_shopify(pg_temp.t(),current_setting('test.control')::bigint,'pause')::text,true);
select set_config('test.control',komisio_private.control_shopify(pg_temp.t(),current_setting('test.control')::bigint,'reconcile')::text,true);
select set_config('test.control',komisio_private.control_shopify(pg_temp.t(),current_setting('test.control')::bigint,'resume')::text,true);
set local role authenticated;
select ok(shopify_draft_reconciled(pg_temp.t(),current_setting('test.export')::uuid,1),'recovery only after explicit reconciliation and resume');
select approve_shopify_media(pg_temp.t(),pg_temp.i(),gen_random_uuid(),pg_temp.ctx(),pg_temp.links());
select throws_like($$select pg_temp.step(1)$$,'%SHOPIFY_MEDIA_CHANGED%','changed approval cancels stale work');
reset role;
select komisio_private.control_shopify(pg_temp.t(),current_setting('test.control')::bigint,'disable');
set local role authenticated;
select throws_like($$select prepare_shopify_product(pg_temp.t(),pg_temp.i())$$,'%SHOPIFY_DRAFT_HELD%','rollback cannot activate a partial draft via the old writer');
select * from finish();
rollback;
