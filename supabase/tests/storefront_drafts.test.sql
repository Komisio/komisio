begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select set_config('test.actor',gen_random_uuid()::text,true);
select set_config('test.other',gen_random_uuid()::text,true);
insert into auth.users(id,email_confirmed_at) values(current_setting('test.actor')::uuid,now()),(current_setting('test.other')::uuid,now());
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.actor'),'role','authenticated')::text,true);
set local role authenticated;
select set_config('test.tenant',create_tenant('Synthetic','draft-'||gen_random_uuid(),gen_random_uuid())::text,true);
select set_config('test.second',create_tenant('Synthetic','draft-'||gen_random_uuid(),gen_random_uuid())::text,true);
select set_config('test.item',gen_random_uuid()::text,true);
select set_config('test.request',gen_random_uuid()::text,true);
select set_config('test.photo',gen_random_uuid()::text,true);
create function pg_temp.t() returns uuid language sql as $$select current_setting('test.tenant')::uuid$$;
create function pg_temp.i() returns uuid language sql as $$select current_setting('test.item')::uuid$$;
create function pg_temp.read_draft() returns jsonb language sql as $$select storefront_draft(pg_temp.t(),pg_temp.i())$$;
create function pg_temp.save(uuid,uuid,uuid,integer,integer,jsonb) returns integer language sql as $$
 select public.save_storefront_draft($1,$2,$3,$4,$5,$6,(public.storefront_draft($1,$2)->>'activation')::uuid)
$$;
create function pg_temp.write_draft(n int,changes jsonb) returns integer language sql as $$
 select pg_temp.save(pg_temp.t(),pg_temp.i(),gen_random_uuid(),n,0,changes)
$$;
select publish_store_policy(pg_temp.t(),gen_random_uuid(),null,(current_store_policy(pg_temp.t())->'policy')||'{"vatModeConsignmentPrivate":"consignment_margin","vatModeStoreOwned":"store_full"}');
select accept_item(pg_temp.t(),pg_temp.i(),'purchase',register_purchase(pg_temp.t(),gen_random_uuid(),'Synthetic',15000,'Fixture',true),null,25000);
select save_item_internal_note(pg_temp.t(),gen_random_uuid(),'item',pg_temp.i(),null,'Private fixture');
select set_config('test.label',item_label_facts(pg_temp.t(),pg_temp.i())::text,true);
select set_config('test.internal',item_internal_note(pg_temp.t(),'item',pg_temp.i())::text,true);
select is(pg_temp.read_draft(),null::jsonb,'disabled by default');
select throws_like($$select pg_temp.write_draft(0,'{"de":{"title":"A"}}')$$,'%FORBIDDEN%','disabled write');
select throws_like($$select * from komisio_private.storefront_versions$$,'%permission denied%','no direct access');
select throws_like($$select * from komisio_private.storefront_pilots$$,'%permission denied%','operator activation only');
reset role;
insert into komisio_private.storefront_pilots(tenant_id) values(pg_temp.t()),(current_setting('test.second')::uuid);
create temporary table original as select to_jsonb(i) as row_data from public.items i where tenant_id=pg_temp.t() and id=pg_temp.i();
create function pg_temp.reference_data() returns jsonb language sql as $$
 select jsonb_build_object(
   'prices',(select jsonb_agg(to_jsonb(p) order by p.id) from public.item_prices p where p.tenant_id=pg_temp.t() and p.item_id=pg_temp.i()),
   'pos',(select jsonb_agg(to_jsonb(p) order by p.item_id) from public.pos_product_links p where p.tenant_id=pg_temp.t()),
   'agreements',(select jsonb_agg(to_jsonb(a) order by a.id) from public.seller_agreement_versions a where a.tenant_id=pg_temp.t()),
   'exports',(select jsonb_agg(to_jsonb(e) order by e.id) from public.shopify_product_exports e where e.tenant_id=pg_temp.t())
 )
$$;
select set_config('test.evidence',pg_temp.reference_data()::text,true);
insert into storage.objects(bucket_id,name) values('item-photos',pg_temp.t()||'/'||pg_temp.i()||'/'||current_setting('test.photo')||'.jpg');
insert into tenant_members(tenant_id,user_id,role) values(pg_temp.t(),current_setting('test.other')::uuid,'staff');
set local role authenticated;
select is(pg_temp.read_draft()->>'version','0','no implicit copy of internal content');
select is(pg_temp.read_draft()->'documents','{}'::jsonb,'empty public document');
select is(storefront_draft(current_setting('test.second')::uuid,pg_temp.i()),null::jsonb,'same owner cannot read across stores');
select throws_like($$select pg_temp.save(current_setting('test.second')::uuid,pg_temp.i(),gen_random_uuid(),0,0,'{"sv":{"title":"A"}}')$$,'%FORBIDDEN%','same owner cannot write across stores');
select is(pg_temp.save(pg_temp.t(),pg_temp.i(),current_setting('test.request')::uuid,0,0,'{"sv":{"title":"A","tags":["B"]}}'),1,'first version');
select is(pg_temp.save(pg_temp.t(),pg_temp.i(),current_setting('test.request')::uuid,0,0,'{"sv":{"title":"A","tags":["B"]}}'),1,'same request is idempotent');
select throws_like($$select pg_temp.save(pg_temp.t(),pg_temp.i(),current_setting('test.request')::uuid,0,0,'{"sv":{"title":"C"}}')$$,'%REQUEST_CONFLICT%','request cannot change');
select throws_like($$select pg_temp.write_draft(0,'{"de":{"title":"A"}}')$$,'%STOREFRONT_CHANGED%','stale writer rejected');
select is(pg_temp.write_draft(1,'{"de":{"title":null,"description":"Mehrzeilig\nText"},"sv":{"brand":"B"}}'),2,'atomic multilingual update');
select is(pg_temp.read_draft()#>'{documents,de,title}','null'::jsonb,'cleared is explicit');
select is(pg_temp.read_draft()#>>'{documents,sv,title}','A','omission unchanged');
select is(pg_temp.write_draft(2,'{"de":{"title":{"inherit":true}}}'),3,'restore inheritance');
select ok(not ((pg_temp.read_draft()#>'{documents,de}')?'title'),'inherited title is missing');
select throws_like(format('select pg_temp.write_draft(3,%L)',v),'%INVALID_INPUT%','reject invalid content')
from (values ('{}'),('{"unknown":{"title":"A"}}'),('{"de":{"price":9}}'),('{"de":{"title":"<b>X</b>"}}'),
 ('{"de":{"title":"a\nb"}}'),('{"de":{"title":"   "}}'),('{"de":{"tags":["a","a"]}}'),('{"de":{"tags":[2]}}'),
 ('{"de":{"tags":true}}'),('{"de":{"description":"\u202e"}}'),('{"de":{"title":{"inherit":false}}}'),
 ('{"de":{"seoTitle":"'||repeat('x',71)||'"}}'),('{"de":{"alt:'||gen_random_uuid()||'":"Invalid"}}')) inputs(v);
savepoint reactivated;
select is(pg_temp.write_draft(3,jsonb_build_object('de',jsonb_build_object('seoTitle',repeat(chr(128512),70)))),4,'code points count once');
select set_config('test.previous',pg_temp.read_draft()->>'activation',true);
reset role;
update komisio_private.storefront_pilots set fallback='en' where tenant_id=pg_temp.t();
set local role authenticated;
select throws_like($$select save_storefront_draft(pg_temp.t(),pg_temp.i(),gen_random_uuid(),4,0,'{"de":{"title":"A"}}',current_setting('test.previous')::uuid)$$,'%STOREFRONT_CHANGED%','changed fallback invalidates client');
reset role;
delete from komisio_private.storefront_pilots where tenant_id=pg_temp.t();
insert into komisio_private.storefront_pilots(tenant_id) values(pg_temp.t());
set local role authenticated;
select throws_like($$select save_storefront_draft(pg_temp.t(),pg_temp.i(),gen_random_uuid(),4,0,'{"de":{"title":"A"}}',current_setting('test.previous')::uuid)$$,'%STOREFRONT_CHANGED%','restart invalidates client even with same fallback');
select throws_like($$select komisio_private.save_storefront_draft(pg_temp.t(),pg_temp.i(),gen_random_uuid(),4,0,'{}')$$,'%permission denied%','previous writer private');
rollback to reactivated;
select change_item_photo(pg_temp.t(),gen_random_uuid(),pg_temp.i(),0,'add',current_setting('test.photo')::uuid);
select throws_like($$select pg_temp.write_draft(3,'{"sv":{"title":"C"}}')$$,'%STOREFRONT_CHANGED%','stale photo set');
select is(pg_temp.save(pg_temp.t(),pg_temp.i(),gen_random_uuid(),3,1,jsonb_build_object('de',jsonb_build_object('alt:'||current_setting('test.photo'),'Foto'))),4,'current photo accepts localized alt');
select is(pg_temp.read_draft()#>>array['documents','de','alt:'||current_setting('test.photo')],'Foto','alt round trip');
select change_item_photo(pg_temp.t(),gen_random_uuid(),pg_temp.i(),1,'remove',current_setting('test.photo')::uuid);
select ok(not ((pg_temp.read_draft()#>'{documents,de}')?('alt:'||current_setting('test.photo'))),'removed image is no longer in working draft');
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.other'),'role','authenticated')::text,true);
select is(pg_temp.read_draft(),null::jsonb,'staff cannot read');
select throws_like($$select pg_temp.write_draft(4,'{"de":{"title":"A"}}')$$,'%FORBIDDEN%','staff cannot save');
reset role;
update public.tenant_members set role='admin' where tenant_id=pg_temp.t() and user_id=current_setting('test.other')::uuid;
set local role authenticated;
select is(pg_temp.save(pg_temp.t(),pg_temp.i(),gen_random_uuid(),4,2,'{"de":{"title":"Mantel"}}'),5,'admin may save');
reset role;
select is((select to_jsonb(i) from public.items i where tenant_id=pg_temp.t() and id=pg_temp.i()),(select row_data from original),'original item and terms remain unchanged');
select is(pg_temp.reference_data(),current_setting('test.evidence')::jsonb,'no changes to prices, agreements, POS or exports');
set local role authenticated;
select is(item_label_facts(pg_temp.t(),pg_temp.i()),current_setting('test.label')::jsonb,'label facts unchanged');
select is(item_internal_note(pg_temp.t(),'item',pg_temp.i()),current_setting('test.internal')::jsonb,'private note unchanged');
reset role;
select throws_like($$delete from komisio_private.storefront_versions$$,'%IMMUTABLE%','immutable history');
delete from komisio_private.storefront_pilots where tenant_id=pg_temp.t();
set local role authenticated;
select is(pg_temp.read_draft(),null::jsonb,'pause hides editor');
select throws_like($$select pg_temp.write_draft(5,'{"de":{"title":"A"}}')$$,'%FORBIDDEN%','pause stops stale clients');
reset role;
select is((select count(*) from komisio_private.storefront_versions where tenant_id=pg_temp.t()),5::bigint,'history retained during pause');
select * from finish();
rollback;
