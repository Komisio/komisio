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

select set_config('test.export',prepare_shopify_product(pg_temp.t(),pg_temp.i())::text,true);
select set_config('test.rev',pg_temp.ctx()->>'connectionRevision',true);
reset role;
select set_config('test.control',komisio_private.control_shopify(pg_temp.t(),0,'enable')::text,true);
set local role authenticated;
select save_integration_sync_preference(pg_temp.t(),gen_random_uuid(),'shopify','fixture.myshopify.com',null,true);
select pg_temp.approve();
select shopify_draft_step(pg_temp.t(),current_setting('test.export')::uuid,current_setting('test.control'),current_setting('test.rev'),
 current_setting('test.request')::uuid,0,'{"iv":"a","tag":"b","data":"c"}');
select finish_shopify_product(pg_temp.t(),current_setting('test.export')::uuid,'synced',null,'gid://shopify/Product/1','gid://shopify/ProductVariant/2','gid://shopify/InventoryItem/3');
create function pg_temp.step(n int,box jsonb default null) returns jsonb language sql as $$
 select shopify_published_step(pg_temp.t(),pg_temp.i(),'gid://shopify/Product/1',current_setting('test.control'),current_setting('test.rev'),current_setting('test.request')::uuid,n,box)
$$;
select throws_like($$select pg_temp.step(null)$$,'%SHOPIFY_MEDIA_DISABLED%','draft grant is insufficient');
select throws_like($$select * from komisio_private.shopify_published_events$$,'%permission denied%','private receipts');
select throws_like($$select * from komisio_private.shopify_published_pilots$$,'%permission denied%','private activation');
reset role;
insert into komisio_private.shopify_published_pilots values(pg_temp.t());
set local role authenticated;
select throws_like($$select pg_temp.step(null)$$,'%SHOPIFY_MEDIA_CHANGED%','pre-publication approval invalid');
select set_config('test.binding',pg_temp.ctx()::text,true);
select set_config('test.request',gen_random_uuid()::text,true);
select pg_temp.approve();
select is(shopify_published_step(pg_temp.t(),pg_temp.i(),'gid://shopify/Product/1',null,current_setting('test.rev'),current_setting('test.request')::uuid,null,null)->>'control',current_setting('test.control'),'initial reservation bound to current control');
select is(pg_temp.step(null)#>>'{draft,exportId}',current_setting('test.export'),'identifies original draft');
select is(pg_temp.step(null)#>>'{draft,proof,step}','1','passes draft receipt to engine');
select throws_like($$select shopify_published_step(pg_temp.t(),pg_temp.i(),'gid://shopify/Product/2',current_setting('test.control'),current_setting('test.rev'),current_setting('test.request')::uuid,0,null)$$,'%SHOPIFY_MEDIA_CHANGED%','product mismatch');
select throws_like($$select pg_temp.step(null,'{"iv":"a","tag":"b","data":"c"}')$$,'%SHOPIFY_MEDIA_BUSY%','expected step required');
select throws_like($$select pg_temp.step(0,'{}')$$,'%INVALID_INPUT%','malformed receipt');
select is(pg_temp.step(0,'{"iv":"a","tag":"b","data":"c"}')->>'step','1','intent accepted');
select throws_like($$select pg_temp.step(0,'{"iv":"a","tag":"b","data":"c"}')$$,'%SHOPIFY_MEDIA_BUSY%','second writer refused');
select is(pg_temp.step(1)#>>'{receipt,data}','c','resume previous checkpoint');
select ok(not shopify_published_reconciled(pg_temp.t(),pg_temp.i(),1),'no automatic recovery of ambiguous dispatch');
savepoint other;
select set_config('test.tenant',create_tenant('Synthetic', 'media-'||gen_random_uuid(),gen_random_uuid())::text,true);
select pg_temp.connect_shop();
select throws_like($$select pg_temp.step(null)$$,'%SHOPIFY_MEDIA_DISABLED%','same owner cannot use grant in second tenant');
rollback to other;
savepoint foreign_actor;
reset role;
select set_config('test.other',gen_random_uuid()::text,true);
insert into auth.users(id,email_confirmed_at) values(current_setting('test.other')::uuid,now());
set local role authenticated;
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.other'),'role','authenticated')::text,true);
select throws_like($$select pg_temp.step(null)$$,'%FORBIDDEN%','unrelated actor denied');
rollback to foreign_actor;
savepoint reapprove;
select approve_shopify_media(pg_temp.t(),pg_temp.i(),gen_random_uuid(),pg_temp.ctx(),pg_temp.links());
select throws_like($$select pg_temp.step(1)$$,'%SHOPIFY_MEDIA_CHANGED%','new approval fences queued work');
rollback to reapprove;
savepoint reconnect;
select pg_temp.connect_shop();
select throws_like($$select pg_temp.step(1)$$,'%SHOPIFY_CONNECTION_CHANGED%','reconnect fences old calls');
select set_config('test.rev',pg_temp.ctx()->>'connectionRevision',true);
select set_config('test.binding',pg_temp.ctx()::text,true);
select set_config('test.request',gen_random_uuid()::text,true);
select pg_temp.approve();
select is(pg_temp.step(null)->>'step','1','same shop reconnect retains journal');
rollback to reconnect;
savepoint paused;
reset role;
select komisio_private.control_shopify(pg_temp.t(),current_setting('test.control')::bigint,'pause');
set local role authenticated;
select throws_like($$select pg_temp.step(1)$$,'%SHOPIFY_PAUSED%','pause prevents dispatch');
reset role;
select komisio_private.control_shopify(pg_temp.t(),(select max(seq) from komisio_private.shopify_controls where tenant_id=pg_temp.t()),'reconcile');
select komisio_private.control_shopify(pg_temp.t(),(select max(seq) from komisio_private.shopify_controls where tenant_id=pg_temp.t()),'resume');
set local role authenticated;
select ok(shopify_published_reconciled(pg_temp.t(),pg_temp.i(),1),'explicit reconciliation authorizes readback and retry');
select ok(not shopify_published_reconciled(pg_temp.t(),gen_random_uuid(),1),'no recovery for an unrelated item');
rollback to paused;
reset role;
delete from komisio_private.shopify_published_pilots where tenant_id=pg_temp.t();
set local role authenticated;
select throws_like($$select pg_temp.step(1)$$,'%SHOPIFY_MEDIA_DISABLED%','rollback fences in-flight work');
reset role;
select is((select count(*) from komisio_private.shopify_published_events where tenant_id=pg_temp.t()),1::bigint,'receipt retained on rollback');
select throws_like($$delete from komisio_private.shopify_published_events$$,'%IMMUTABLE_SHOPIFY%','history immutable');
select * from finish();
rollback;
