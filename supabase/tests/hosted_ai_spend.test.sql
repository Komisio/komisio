begin;
\ir bag-reception-fixture.inc
create extension if not exists pgtap with schema extensions;
select no_plan();
\ir similar-items-fixture.inc
select current_setting('test.tenant') t \gset
reset role;
select ok(not has_table_privilege('anon','komisio_private.host_ai_spend','select'),'no direct ledger access');
select ok(not has_function_privilege('authenticated','public.host_ai_reserve(text,bigint,integer)','execute'),'browser session cannot change budget');
insert into komisio_private.seller_ai_runtime values(true,encode(sha256(convert_to(repeat('a',64),'UTF8')),'hex'))
 on conflict(singleton) do update set key_hash=excluded.key_hash;
insert into komisio_private.similar_stores(tenant_id,worker,daily_inputs,hosted_vectors) values(:'t',session_user,3,true);
select komisio_private.similar_page(:'t',null,false);
set local role anon;
select set_config('request.headers','{}',true);
select throws_ok($$ select host_ai_reserve('responses',100,1) $$,'42501','FORBIDDEN','no unauthenticated reservations');
select throws_ok($$ select host_ai_vector_batch(gen_random_uuid()) $$,'42501','FORBIDDEN','no unauthenticated descriptions');
select set_config('request.headers',jsonb_build_object('x-komisio-seller-ai',repeat('a',64))::text,true);
select host_ai_reserve('responses',990000000,1) ticket \gset
select is(host_ai_reserve('embeddings',10000001,1),null,'different endpoint has same cap');
select is(host_ai_settle(:'ticket',1000000000),false,'cannot exceed hold');
select is(host_ai_settle(:'ticket',1000000),true,'measured amount replaces reservation');
select is(host_ai_settle(:'ticket',0),false,'cannot undo a completed charge');
select ok(host_ai_reserve('embeddings',999000000,1) is not null,'can reserve up to the exact limit');
select is(host_ai_reserve('responses',1,1),null,'refuses one nanodollar over cap');
select is(host_ai_vector_batch(gen_random_uuid()),'[]'::jsonb,'requires hosted opt-in');
select host_ai_vector_batch(:'t') jobs \gset
select is(jsonb_array_length(:'jobs'::jsonb),3,'daily input budget limits lease');
select is(host_ai_vector_batch(:'t'),'[]'::jsonb,'overlapping job cannot claim same inputs');
select ('['||'1'||repeat(',0',511)||']') v \gset
select is(host_ai_save_vectors(:'t',jsonb_build_array(jsonb_build_object('id',:'jobs'::jsonb->0->>'id','doc','incorrect','vec',:'v'))),0,'skip changed document');
select is(host_ai_save_vectors(:'t',(select jsonb_agg(jsonb_build_object('id',j->>'id','doc',j->>'text','vec',:'v')) from jsonb_array_elements(:'jobs'::jsonb) j)),3,'commit matching vectors');
reset role;
select is((select count(embedding) from komisio_private.similar_items where tenant_id=:'t'),3::bigint,'embeddings searchable');
select * from finish();
rollback;
