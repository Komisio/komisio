begin;
\ir bag-reception-fixture.inc
create extension if not exists pgtap with schema extensions;
select no_plan();
\ir similar-items-fixture.inc
select record_sale(current_setting('test.tenant')::uuid,gen_random_uuid(),'manual','E-1','2026-09-10T10:00:00Z','SEK',jsonb_build_array(jsonb_build_object('itemId',(select id from fx where title='Blue wool jacket'),'priceOre',45000)));
select record_sale(current_setting('test.tenant')::uuid,gen_random_uuid(),'manual','E-2','2026-09-11T10:00:00Z','SEK',jsonb_build_array(jsonb_build_object('itemId',(select id from fx where title='Red jacket'),'priceOre',30000)));
select set_config('test.s3',record_sale(current_setting('test.tenant')::uuid,gen_random_uuid(),'manual','E-3','2026-09-12T10:00:00Z','SEK',jsonb_build_array(jsonb_build_object('itemId',(select id from fx where title='Green jacket'),'priceOre',40000)))::text,true);
select record_return(current_setting('test.tenant')::uuid,gen_random_uuid(),(select id from sale_lines where sale_id=current_setting('test.s3')::uuid),40000,'Did not fit','2026-09-13T10:00:00Z');
select record_sale(current_setting('test.tenant')::uuid,gen_random_uuid(),'manual','E-4','2026-09-12T12:00:00Z','SEK',jsonb_build_array(jsonb_build_object('itemId',(select id from fx where title='Long coat'),'priceOre',80000)));
reset role;
select ok(not has_table_privilege('authenticated','komisio_private.similar_items','select'),'no direct read');
select ok(not has_function_privilege('authenticated','komisio_private.similar_page(uuid,uuid,boolean)','execute'),'browser cannot run worker');
select ok(not has_function_privilege('anon','public.similar_reception_items(uuid,text,text)','execute'),'no anonymous search');
select current_setting('test.tenant') as tenant \gset
insert into komisio_private.similar_stores(tenant_id,worker,daily_inputs) values(:'tenant','nobody',5);
select throws_ok($$select komisio_private.similar_page(current_setting('test.tenant')::uuid,null,true)$$,'42501','FORBIDDEN','wrong worker');
update komisio_private.similar_stores set worker=session_user where tenant_id=:'tenant';
select is((komisio_private.similar_page(:'tenant',null,false)->>'scanned')::integer,4,'backfill without inference');
select is((select used from komisio_private.similar_stores where tenant_id=:'tenant'),0,'no reservation for offline indexing');
select is(jsonb_array_length(komisio_private.similar_page(:'tenant',null,true)->'jobs'),4,'reserve for four new items');
select ('['||'1'||repeat(',0',511)||']') v \gset
select ('['||'0,1'||repeat(',0',510)||']') other_v \gset
select ok(not komisio_private.similar_finish(:'tenant',item_id,'old version',:'v'),'reject stale writer') from komisio_private.similar_items limit 1;
select ok(komisio_private.similar_finish(:'tenant',item_id,document,case when document like '%Long coat%' then :'v' else :'other_v' end),'save vector')
from komisio_private.similar_items where tenant_id=:'tenant';
select is((komisio_private.similar_page(:'tenant',null,true)->>'pending')::integer,0,'no recurring embedding on unchanged text');
set local role authenticated;
select is(public.reserve_similar_query(:'tenant'),true,'last input allowed');
select is(public.reserve_similar_query(:'tenant'),false,'daily ceiling enforced');
select is(jsonb_array_length(public.similar_reception_items(:'tenant','jacket')->'matches'),3,'lexical search without provider');
select is(public.similar_reception_items(:'tenant','mantel',:'v')->'matches'->0->>'title','Coats Long coat Good','semantic search retrieves alternative term');
select is((public.similar_reception_items(:'tenant','Blue wool jacket')->'matches'->0->>'soldOre')::integer,45000,'completed sale');
select is((public.similar_reception_items(:'tenant','Blue wool jacket')->'matches'->0->>'acceptedOre')::integer,50000,'original price');
select is(public.similar_reception_items(:'tenant','Green jacket')->'matches'->0->>'state','stock','return no longer sold');
select is(public.similar_reception_items(:'tenant','Green jacket')->'matches'->0->>'soldOre',null,'returned price excluded');
select throws_ok($$select public.similar_reception_items(gen_random_uuid(),'jacket')$$,'42501','FORBIDDEN','cannot search other store');
select throws_ok($$select public.reserve_similar_query(gen_random_uuid())$$,'42501','FORBIDDEN','cannot spend for other store');
select id as green from fx where title='Green jacket' \gset
select gen_random_uuid() purchase,gen_random_uuid() lamp \gset
select register_purchase(:'tenant',:'purchase','Supplier private note',10000,'Auction receipt 7',false);
select accept_item(:'tenant',:'lamp','purchase',:'purchase',null,25000);
reset role;
select ok(komisio_private.similar_document(:'tenant',:'lamp') not ilike '%supplier%','exclude supplier notes');
insert into public.item_events(tenant_id,item_id,kind,detail,actor) values(:'tenant',:'green','period_ended','{}','f0000000-0000-4000-8000-000000000391');
set local role authenticated;
select is(public.similar_reception_items(:'tenant','Green jacket')->'matches'->0->>'state','ended','closed without sale distinct from active stock');
select correct_item_attribute(:'tenant',gen_random_uuid(),(select id from fx where title='Red jacket'),'description','Revised blazer','Correct title');
select is(jsonb_array_length(public.similar_reception_items(:'tenant','jacket')->'matches'),2,'stale document excluded before refresh');
reset role;
select is((komisio_private.similar_page(:'tenant',null,true)->>'pending')::integer,1,'only changed description needs re-embedding');
select is((select count(*) from komisio_private.similar_items where tenant_id=:'tenant' and embedding is null and document like '%Revised blazer%'),1::bigint,'updated text usable while budget exhausted');
delete from komisio_private.similar_stores where tenant_id=:'tenant';
select is((select count(*) from komisio_private.similar_items where tenant_id=:'tenant'),0::bigint,'disable drops index');
select * from finish();
rollback;
