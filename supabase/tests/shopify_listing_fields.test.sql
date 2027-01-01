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
create function pg_temp.step(n int default null,box jsonb default null) returns jsonb language sql as $$
 select shopify_listing_step(pg_temp.t(),pg_temp.i(),case when n is not null then current_setting('test.listing')::jsonb end,n,box)
$$;
select set_config('test.other',create_tenant('Synthetic','other-'||gen_random_uuid(),gen_random_uuid())::text,true);
select throws_like($$select pg_temp.step()$$,'%SHOPIFY_LISTING_DISABLED%','no implicit activation');
reset role;
insert into komisio_private.storefront_pilots(tenant_id) values(pg_temp.t());
set local role authenticated;
select save_storefront_draft(pg_temp.t(),pg_temp.i(),gen_random_uuid(),0,2,'{"de":{"title":"Mantel"}}',(storefront_draft(pg_temp.t(),pg_temp.i())->>'activation')::uuid);
select throws_like($$select pg_temp.step()$$,'%SHOPIFY_LISTING_DISABLED%','manual editing does not enable writes');
reset role;
update komisio_private.storefront_pilots set listing_language='de' where tenant_id=pg_temp.t();
set local role authenticated;
select is(storefront_draft(pg_temp.t(),pg_temp.i())->>'listingLanguage','de','primary listing language visible');
select is(pg_temp.step()->>'step','0','starts without acknowledged fields');
select is(pg_temp.step()#>>'{binding,product}','gid://shopify/Product/1','successful listing only');
select is(pg_temp.step()#>>'{proof,step}','1','proof supplied to engine');
savepoint queue_dispatch;
reset role;
update komisio_private.storefront_pilots set queue_enabled=true where tenant_id=pg_temp.t();
insert into komisio_private.shopify_published_pilots(tenant_id) values(pg_temp.t());
set local role authenticated;
select save_storefront_draft(pg_temp.t(),pg_temp.i(),gen_random_uuid(),1,2,'{"de":{"description":"Blau"}}',(storefront_draft(pg_temp.t(),pg_temp.i())->>'activation')::uuid);
select set_config('test.binding',pg_temp.ctx()::text,true);
select set_config('test.request',gen_random_uuid()::text,true);
select pg_temp.approve();
select set_config('test.box','{"iv":"a","tag":"b","data":"c"}',true);
select shopify_queue_step(pg_temp.t(),pg_temp.i(),0,'approved',jsonb_build_object(
 'activation',storefront_draft(pg_temp.t(),pg_temp.i())->'activation','version',2,'gallery',2,'language','de',
 'mediaStep',0,'approvalId',current_setting('test.request')),current_setting('test.box')::jsonb,null);
select shopify_queue_step(pg_temp.t(),pg_temp.i(),1,'running',null,current_setting('test.box')::jsonb,null);
create function pg_temp.dispatch(n int) returns jsonb language sql as $$
 select shopify_queue_intent(pg_temp.t(),pg_temp.i(),pg_temp.step()->'binding',0,current_setting('test.box')::jsonb,n)
$$;
select throws_like($$select pg_temp.dispatch(1)$$,'%SHOPIFY_QUEUE_CHANGED%','queue claim must match at dispatch');
select throws_like($$select shopify_queue_step(pg_temp.t(),pg_temp.i(),2,'done',null,null,null)$$,'%INVALID_INPUT%','completion needs evidence');
savepoint before_media;
select set_config('test.binding',pg_temp.ctx()::text,true);
select set_config('test.request',gen_random_uuid()::text,true);
select pg_temp.approve();
select throws_like($$select pg_temp.dispatch(2)$$,'%SHOPIFY_MEDIA_CHANGED%','replaced image approval stops listing intent');
select is(pg_temp.step()->>'step','0','no unsubmitted intent after media replacement');
rollback to before_media;
select shopify_published_step(pg_temp.t(),pg_temp.i(),'gid://shopify/Product/1',current_setting('test.control'),current_setting('test.rev'),
 current_setting('test.request')::uuid,0,current_setting('test.box')::jsonb);
select throws_like($$select pg_temp.dispatch(2)$$,'%SHOPIFY_MEDIA_BUSY%','concurrent media job stops listing intent');
rollback to before_media;
select is(pg_temp.dispatch(2)->>'step','1','matched approval and queue record one intent');
select throws_like($$select pg_temp.dispatch(2)$$,'%SHOPIFY_LISTING_CHANGED%','the same intent cannot be repeated');
rollback to queue_dispatch;
savepoint ambiguous;
reset role;
insert into public.shopify_product_outcomes(tenant_id,export_id,status,product_gid,variant_gid,created_by)
 select pg_temp.t(),current_setting('test.export')::uuid,'synced',p,v,current_setting('test.actor')::uuid from (values
 ('gid://shopify/Product/7','gid://shopify/ProductVariant/8'),
 ('gid://shopify/Product/1','gid://shopify/ProductVariant/2')) links(p,v);
set local role authenticated;
select throws_like($$select pg_temp.step()$$,'%SHOPIFY_LISTING_UNVERIFIED%','an intervening contradictory export cannot be hidden by repeating the original');
rollback to ambiguous;
savepoint other_variant;
reset role;
insert into public.shopify_product_outcomes(tenant_id,export_id,status,product_gid,variant_gid,created_by)
 values(pg_temp.t(),current_setting('test.export')::uuid,'synced','gid://shopify/Product/1','gid://shopify/ProductVariant/9',current_setting('test.actor')::uuid);
set local role authenticated;
select throws_like($$select pg_temp.step()$$,'%SHOPIFY_LISTING_UNVERIFIED%','one product with contradictory variants');
rollback to other_variant;
savepoint staff;
reset role;
select set_config('test.staff',gen_random_uuid()::text,true);
insert into auth.users(id,email_confirmed_at) values(current_setting('test.staff')::uuid,now());
insert into public.tenant_members(tenant_id,user_id,role) values(pg_temp.t(),current_setting('test.staff')::uuid,'staff');
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.staff'),'role','authenticated')::text,true);
set local role authenticated;
select throws_like($$select pg_temp.step()$$,'%FORBIDDEN%','staff cannot review or dispatch');
rollback to staff;
select set_config('test.listing',(pg_temp.step()->'binding')::text,true);
select set_config('test.receipt','{"iv":"a","tag":"b","data":"c"}',true);
select throws_like($$select * from komisio_private.shopify_listing_events$$,'%permission denied%','private receipts');
select throws_like($$select shopify_listing_step(current_setting('test.other')::uuid,pg_temp.i(),null,null,null)$$,'%SHOPIFY_LISTING_DISABLED%','other store cannot use same item');
select throws_like($$select pg_temp.step(0,'{}')$$,'%INVALID_INPUT%','receipt must be sealed');
select throws_like($$select shopify_listing_step(pg_temp.t(),pg_temp.i(),current_setting('test.listing')::jsonb||'{"product":"other"}',0,null)$$,'%SHOPIFY_LISTING_CHANGED%','no arbitrary product');
select throws_like($$select pg_temp.step(null,current_setting('test.receipt')::jsonb)$$,'%SHOPIFY_LISTING_CHANGED%','no unbound append');
select is(pg_temp.step(0,current_setting('test.receipt')::jsonb)->>'step','1','intent appended');
select throws_like($$select pg_temp.step(0,current_setting('test.receipt')::jsonb)$$,'%SHOPIFY_LISTING_CHANGED%','second writer cannot claim same step');
select is(pg_temp.step(1)->>'step','1','dispatch check read only');
select save_storefront_draft(pg_temp.t(),pg_temp.i(),gen_random_uuid(),1,2,'{"de":{"title":"Blauer Mantel"}}',(storefront_draft(pg_temp.t(),pg_temp.i())->>'activation')::uuid);
select throws_like($$select pg_temp.step(1)$$,'%SHOPIFY_LISTING_CHANGED%','changed draft stops dispatch');
select set_config('test.listing',(pg_temp.step()->'binding')::text,true);
reset role;
select throws_like($$delete from komisio_private.shopify_listing_events$$,'%IMMUTABLE%','immutable intent');
update komisio_private.storefront_pilots set listing_language=null where tenant_id=pg_temp.t();
set local role authenticated;
select throws_like($$select pg_temp.step(1)$$,'%SHOPIFY_LISTING_DISABLED%','pause listing');
select is(storefront_draft(pg_temp.t(),pg_temp.i())#>>'{documents,de,title}','Blauer Mantel','manual text untouched');
reset role;
update komisio_private.storefront_pilots set listing_language='de' where tenant_id=pg_temp.t();
set local role authenticated;
select throws_like($$select pg_temp.step(1)$$,'%SHOPIFY_LISTING_CHANGED%','restart invalidates old review');
select set_config('test.listing',(pg_temp.step()->'binding')::text,true);
reset role;
select komisio_private.control_shopify(pg_temp.t(),current_setting('test.control')::bigint,'pause');
set local role authenticated;
select throws_like($$select pg_temp.step(1)$$,'%SHOPIFY_PAUSED%','connection pause stops dispatch');
select * from finish();
rollback;
