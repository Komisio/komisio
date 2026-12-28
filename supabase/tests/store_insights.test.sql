begin;
\ir bag-reception-fixture.inc
create extension if not exists pgtap with schema extensions;
select no_plan();
\ir similar-items-fixture.inc
select current_setting('test.tenant') t,gen_random_uuid() photo,date_trunc('month',now() at time zone 'UTC')::date m \gset
select id item from fx where title='Red jacket' \gset
select publish_store_profile(:'t',gen_random_uuid(),null,'{"address":{"street":"","postalCode":"","city":"","country":"SE"},"contact":{"email":"","phone":"","website":""},"openingHours":[],"accepts":"","concept":"","language":"sv"}');
select is(public.store_insights(:'t'),null,'disabled store gets no report');
reset role;
select ok(not has_table_privilege('authenticated','komisio_private.item_image_vectors','select'),'vectors private');
select ok(not has_table_privilege('authenticated','komisio_private.market_contributions','select'),'market data private');
select ok(not has_function_privilege('anon','public.store_insights(uuid)','execute'),'no anonymous reporting');
insert into komisio_private.similar_stores(tenant_id,worker) values(:'t',session_user);
set local role authenticated;
select is(public.can_find_item_image(:'t'),false,'image disabled');
select is(public.reserve_price_guide(:'t'),false,'guide disabled');
select is(public.store_insights(:'t')->>'shared','false','no automatic sharing');
select is(public.store_insights(:'t')->>'country','SE','market from profile');
select is(public.store_insights(:'t')->'categories'->0->>'forecast',null,'new store does not forecast');
select throws_like($$select share_store_market(current_setting('test.tenant')::uuid,true,date_trunc('month',now() at time zone 'UTC')::date)$$,'%INSUFFICIENT_SAMPLE%','small cohort blocked');
select throws_ok($$ select store_insights(gen_random_uuid()) $$,'42501',null,'foreign tenant blocked');
select set_config('test.path',:'t'||'/'||:'item'||'/'||:'photo'||'.jpg',true);
reset role;
update komisio_private.similar_stores set daily_guides=1,image_search=true where tenant_id=:'t';
insert into storage.objects(bucket_id,name) values('item-photos',current_setting('test.path'));
set local role authenticated;
select is(public.reserve_price_guide(:'t'),true,'first guide');
select is(public.reserve_price_guide(:'t'),false,'daily allowance enforced');
select change_item_photo(:'t',gen_random_uuid(),:'item',0,'add',:'photo');
select ('['||'1'||repeat(',0',511)||']') v \gset
select is(public.pending_item_images(:'t',null)->'jobs'->0->>'photo',:'photo','photo discovered');
select is(public.save_item_image_vector(:'t',:'item',gen_random_uuid(),:'v'),false,'stale image blocked');
select is(public.save_item_image_vector(:'t',:'item',:'photo',:'v'),true,'current image indexed');
select is(jsonb_array_length(public.pending_item_images(:'t',null)->'jobs'),0,'unchanged image skipped');
select is(public.find_item_image(:'t',:'v')->0->>'id',:'item','photo returned');
select record_sale(:'t',gen_random_uuid(),'manual','test-sale',now(),'SEK',jsonb_build_array(jsonb_build_object('itemId',:'item','priceOre',30000))) sale \gset
select is(jsonb_array_length(public.find_item_image(:'t',:'v')),0,'sold items hidden');
select record_return(:'t',gen_random_uuid(),(select id from sale_lines where sale_id=:'sale'),30000,'test',now());
select is(jsonb_array_length(public.find_item_image(:'t',:'v')),1,'returned stock visible');
select change_item_photo(:'t',gen_random_uuid(),:'item',1,'remove',:'photo');
select is(jsonb_array_length(public.find_item_image(:'t',:'v')),0,'detached photo immediately excluded');
-- Backdate only synthetic fixtures in this rolled-back transaction.
create temp table cohort as select n,gen_random_uuid() id,gen_random_uuid() draft from generate_series(1,21) n;
select pg_temp.prepare_bag_reception(:'t',gen_random_uuid(),current_setting('test.bag')::uuid,draft,0,'Denim','Jeans','Good') from cohort;
select accept_item(:'t',id,'reception_review',draft,1,12300) from cohort;
reset role;
set constraints all immediate;
alter table public.items disable trigger items_immutable;
update public.items i set accepted_at=case when n=21 then now()-interval '200 days'
 else (date_trunc('month',now() at time zone 'UTC')-interval '3 months'+interval '12 days') at time zone 'UTC' end
 from cohort f where i.tenant_id=:'t' and f.id=i.id;
alter table public.items enable trigger items_immutable;
set constraints all deferred;
set local role authenticated;
select record_sale(:'t',gen_random_uuid(),'manual','sale-'||n,(date_trunc('month',now() at time zone 'UTC')-interval '3 months'+interval '39 days') at time zone 'UTC',
 'SEK',jsonb_build_array(jsonb_build_object('itemId',id,'priceOre',12300))) from cohort where n<=6;
select is((select g->>'forecast' from jsonb_array_elements(store_insights(:'t')->'categories') g where g->>'category'='Jeans'),'2','90 day sales produce a 30 day forecast');
select is(store_insights(:'t')->'sample','{"rate":30,"medianOre":12000}'::jsonb,'market sample is rounded');
select is(share_store_market(:'t',true,:'m'),true,'owner opts in with enough evidence');
select is(store_insights(:'t')->>'shared','true','opt-in visible');
reset role;
select is(komisio_private.market_peers(:'t',:'m','SE','SEK'),null,'no peers disclosed for small markets');
create temp table peers as select n,gen_random_uuid() id,gen_random_uuid() actor from generate_series(1,6) n;
insert into auth.users(id,email,email_confirmed_at) select actor,'fixture-'||n||'@example.test',now() from peers;
insert into public.tenants(id,slug,name,created_by,creation_request_id) select id,'fixture-insight-'||n,'Test shop',actor,gen_random_uuid() from peers;
insert into komisio_private.similar_stores(tenant_id,worker) select id,session_user from peers;
insert into komisio_private.market_contributions(tenant_id,month_utc,country,currency,rate,median_ore,opted_by)
select id,:'m',case when n=5 then 'US' else 'SE' end,case when n=6 then 'EUR' else 'SEK' end,10*n,1000*n,actor from peers;
select is(komisio_private.market_peers(:'t',:'m','SE','SEK'),null,'four matching and two in other markets suppressed');
update komisio_private.market_contributions set country='SE' where tenant_id=(select id from peers where n=5);
select is(komisio_private.market_peers(:'t',:'m','SE','SEK'),'{"rate":30,"medianOre":3000}'::jsonb,'only rounded peer medians across five others');
set local role authenticated;
select is(share_store_market(:'t',false,:'m'),false,'owner can revoke');
select is(store_insights(:'t')->>'shared','false','revocation effective');
select * from finish();
rollback;
