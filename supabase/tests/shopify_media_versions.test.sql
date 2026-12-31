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
select throws_like($$select pg_temp.ctx()$$,'%FORBIDDEN%','disabled by default');
select throws_like($$select * from komisio_private.shopify_media_versions$$,'%permission denied%','no direct access');
select ok(not has_function_privilege('anon','public.approve_shopify_media(uuid,uuid,uuid,jsonb,jsonb)','execute'),'anonymous callers excluded');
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
select is(pg_temp.ctx()->>'version','0','starts empty');
select throws_like($$select approve_shopify_media(pg_temp.t(),pg_temp.i(),gen_random_uuid(),pg_temp.ctx(),'[]')$$,'%INVALID_INPUT%','empty publication refused');
select throws_like($$select approve_shopify_media(pg_temp.t(),pg_temp.i(),gen_random_uuid(),pg_temp.ctx(),pg_temp.links()||pg_temp.links())$$,'%INVALID_INPUT%','duplicate refused');
select throws_like($$select approve_shopify_media(pg_temp.t(),pg_temp.i(),gen_random_uuid(),pg_temp.ctx(),jsonb_set(pg_temp.links(),'{0,derivative,bytes}','1048577'))$$,'%INVALID_INPUT%','oversize refused');
select throws_like($$select approve_shopify_media(pg_temp.t(),pg_temp.i(),gen_random_uuid(),pg_temp.ctx(),jsonb_set(pg_temp.links(),'{0,mediaGid}','"gid://shopify/MediaImage/6"'))$$,'%INVALID_INPUT%','manual image cannot be claimed');
select throws_like($$select approve_shopify_media(pg_temp.t(),pg_temp.i(),gen_random_uuid(),pg_temp.ctx(),jsonb_set(pg_temp.links(),'{1,photoId}',to_jsonb(gen_random_uuid())))$$,'%PHOTO_NOT_FOUND%','foreign photo refused');
savepoint interrupted;
select pg_temp.approve();
rollback to interrupted;
select is(pg_temp.ctx()->>'version','0','an interrupted save leaves no partial version');
select is(pg_temp.approve()#>>'{approved,images,0,photoId}',current_setting('test.b'),'first chosen photo is the cover');
select is(pg_temp.approve()#>>'{context,version}','1','replay returns the original version');
select throws_like($$select approve_shopify_media(pg_temp.t(),pg_temp.i(),current_setting('test.request')::uuid,current_setting('test.binding')::jsonb,pg_temp.links()-1)$$,'%REQUEST_CONFLICT%','different replay refused');
select throws_like($$select approve_shopify_media(pg_temp.t(),pg_temp.i(),gen_random_uuid(),current_setting('test.binding')::jsonb,pg_temp.links())$$,'%SHOPIFY_MEDIA_CHANGED%','stale version refused');
select ok(shopify_media_state(pg_temp.t(),pg_temp.i())::text not like '%item-photos%','no original bucket');
select ok(shopify_media_state(pg_temp.t(),pg_temp.i())::text not like '%.jpg%','no original path');
select set_config('test.binding',pg_temp.ctx()::text,true);
select disconnect_shopify(pg_temp.t());
select throws_like($$select pg_temp.approve()$$,'%SHOPIFY_NOT_CONNECTED%','disconnected approvals denied');
select pg_temp.connect_shop();
select is(shopify_media_state(pg_temp.t(),pg_temp.i())->'approved','null'::jsonb,'reauthorization invalidates prior approval');
select throws_like($$select approve_shopify_media(pg_temp.t(),pg_temp.i(),gen_random_uuid(),current_setting('test.binding')::jsonb,pg_temp.links())$$,'%SHOPIFY_MEDIA_CHANGED%','pre-refresh confirmation refused');
select set_config('test.binding',pg_temp.ctx()::text,true);
select change_item_photo(pg_temp.t(),gen_random_uuid(),pg_temp.i(),2,'remove',current_setting('test.b')::uuid);
select throws_like($$select approve_shopify_media(pg_temp.t(),pg_temp.i(),gen_random_uuid(),current_setting('test.binding')::jsonb,pg_temp.links())$$,'%SHOPIFY_MEDIA_CHANGED%','stale gallery refused');
select throws_like($$select approve_shopify_media(pg_temp.t(),pg_temp.i(),gen_random_uuid(),pg_temp.ctx(),pg_temp.links())$$,'%PHOTO_NOT_FOUND%','removed photo refused');
select finish_shopify_product(pg_temp.t(),prepare_shopify_product(pg_temp.t(),pg_temp.i()),'synced',null,'gid://shopify/Product/3','gid://shopify/ProductVariant/3',null);
select record_shopify_image_result(pg_temp.t(),(prepare_shopify_image(pg_temp.t(),gen_random_uuid(),pg_temp.i())->>'id')::uuid,'gid://shopify/MediaImage/7',null);
select is(pg_temp.ctx()#>>'{legacy,status}','review','unclassified history needs review');
select throws_like($$select approve_shopify_media(pg_temp.t(),pg_temp.i(),gen_random_uuid(),pg_temp.ctx(),pg_temp.links()-0 )$$,'%SHOPIFY_MEDIA_REVIEW%','ambiguous history is held');
reset role;
select komisio_private.import_shopify_media();
select komisio_private.import_shopify_media();
set local role authenticated;
select is(pg_temp.ctx()#>>'{legacy,status}','managed','known single image migrated once');
select is(approve_shopify_media(pg_temp.t(),pg_temp.i(),gen_random_uuid(),pg_temp.ctx(),pg_temp.links()-0)#>>'{approved,images,0,mediaGid}','gid://shopify/MediaImage/7','exact legacy link retained');
select change_item_photo(pg_temp.t(),gen_random_uuid(),pg_temp.i(),3,'remove',current_setting('test.a')::uuid);
select is(pg_temp.ctx()#>>'{legacy,status}','review','lost source cannot be inferred');
select is(shopify_media_state(pg_temp.t(),pg_temp.i())->'approved','null'::jsonb,'stale web copy held');
reset role;
select set_config('test.other',gen_random_uuid()::text,true);
insert into auth.users(id,email_confirmed_at) values(current_setting('test.other')::uuid,now());
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.other'),'role','authenticated')::text,true);
set local role authenticated;
select create_tenant('Synthetic','other-'||gen_random_uuid(),gen_random_uuid());
select throws_like($$select pg_temp.ctx()$$,'%FORBIDDEN%','other store owner cannot inspect versions');
select throws_like($$select pg_temp.approve()$$,'%FORBIDDEN%','other store owner cannot approve');
reset role;
insert into public.tenant_members(tenant_id,user_id,role) values(pg_temp.t(),current_setting('test.other')::uuid,'staff');
set local role authenticated;
select throws_like($$select pg_temp.ctx()$$,'%FORBIDDEN%','store staff cannot inspect approvals');
select throws_like($$select pg_temp.approve()$$,'%FORBIDDEN%','store staff cannot write approvals');
select * from finish();
rollback;
