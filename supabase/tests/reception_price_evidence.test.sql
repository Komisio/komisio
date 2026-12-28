begin;
\ir bag-reception-fixture.inc
create extension if not exists pgtap with schema extensions;
select no_plan();
\ir similar-items-fixture.inc
select current_setting('test.tenant') t \gset
select is(public.similar_reception_sales(:'t','denim'),null,'inactive store gets no evidence');
select throws_ok($$ select public.similar_reception_sales(gen_random_uuid(),'denim') $$,'42501','FORBIDDEN','no cross-store sales');
select throws_ok($$ select public.similar_reception_sales(current_setting('test.tenant')::uuid,' ') $$,'22023','INVALID_INPUT','reject empty query');
create temp table denim as
 select n,gen_random_uuid() id,gen_random_uuid() draft from generate_series(1,11) n;
select pg_temp.prepare_bag_reception(:'t',gen_random_uuid(),current_setting('test.bag')::uuid,draft,0,
 case when n<=6 then 'Indigo denim' else 'Indigo washed denim' end,'Jeans','Good') from denim;
select accept_item(:'t',id,'reception_review',draft,1,35000) from denim;
select record_sale(:'t',gen_random_uuid(),'manual','guide-'||n,now()-make_interval(days=>case when n=10 then 366 else n end),
 'SEK',jsonb_build_array(jsonb_build_object('itemId',id,'priceOre',n*2000))) from denim where n>=7;
select record_return(:'t',gen_random_uuid(),(select id from sale_lines where item_id=(select id from denim where n=11)),22000,'Fixture return',now());
reset role;
select ok(not has_function_privilege('anon','public.similar_reception_sales(uuid,text,text)','execute'),'no anonymous lookup');
insert into komisio_private.similar_stores(tenant_id,worker) values(:'t',session_user);
select komisio_private.similar_page(:'t',null,false);
select ('['||'1'||repeat(',0',511)||']') v \gset
update komisio_private.similar_items set embedding=:'v'::extensions.vector where tenant_id=:'t' and item_id in (select id from denim where n>=7);
set local role authenticated;
select is((select count(*) from jsonb_array_elements(similar_reception_items(:'t','Indigo denim')->'matches') m where m->>'state'='stock'),6::bigint,'mixed search fills six slots with stock');
select set_config('test.evidence',similar_reception_sales(:'t','Indigo denim')::text,true);
select is(current_setting('test.evidence')::jsonb->>'currency','SEK','one store currency');
select is(jsonb_array_length(current_setting('test.evidence')::jsonb->'matches'),3,'guide recovers three sales behind stock, excludes old and returned items');
select is((select array_agg((m->>'soldOre')::int order by ord)
 from jsonb_array_elements(current_setting('test.evidence')::jsonb->'matches') with ordinality x(m,ord)),
 array[14000,16000,18000],'recent first on equal relevance, real final amounts');
select is(current_setting('test.evidence')::jsonb#>>'{matches,0,acceptedOre}','35000','original price separate from final amount');
select is(current_setting('test.evidence')::jsonb#>>'{matches,0,soldDate}',((now()-interval '7 days') at time zone 'UTC')::date::text,'sale date uses UTC');
select is(jsonb_array_length(similar_reception_sales(:'t','byxor')->'matches'),0,'no text overlap');
select is(jsonb_array_length(similar_reception_sales(:'t','byxor',:'v')->'matches'),3,'semantic lookup also restricted to eligible sales');
select correct_item_attribute(:'t',gen_random_uuid(),(select id from denim where n=7),'description','New title','Correction');
select is(jsonb_array_length(similar_reception_sales(:'t','Indigo denim')->'matches'),2,'stale title excluded before index refresh');
select * from finish();
rollback;
