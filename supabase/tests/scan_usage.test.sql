begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8000-00000000ffa1','usage-one@test.example',now()),
 ('00000000-0000-4000-8000-00000000ffa2','usage-two@test.example',now());
insert into komisio_private.finds_pilots values
 ('00000000-0000-4000-8000-00000000ffa1',sha256(convert_to('fixture','UTF8')));
insert into public.platform_hosts(user_id,kind) values ('00000000-0000-4000-8000-00000000ffa2','person');
select ok(not has_table_privilege('authenticated','komisio_private.scan_usage_daily','select'),'no direct reads');
select ok(not has_function_privilege('anon','public.host_scan_usage()','execute'),'no anonymous access');
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-00000000ffa1';
set local request.headers='{}';
select throws_ok($$ select record_scan_usage('wardrobe','gpt-5.4-mini',3,4000,1024,200,3900000,691200,true) $$,'42501','FORBIDDEN','requires server capability');
set local request.headers='{"x-komisio-finds":"fixture"}';
select throws_ok($$ select record_scan_usage('wardrobe','gpt-5.4-mini',3,4000,4096,200,3900000,691200,true) $$,'22023','INVALID_INPUT','reject excessive hits');
select record_scan_usage('wardrobe','gpt-5.4-mini',3,4000,1024,200,3900000,691200,true);
select record_scan_usage('wardrobe','gpt-5.4-mini',1,4000,null,200,3900000,0,false);
select record_scan_usage('public','gpt-5.4-mini',1,4000,0,200,3900000,0,true);
select throws_ok($$select host_scan_usage()$$,'42501','FORBIDDEN','pilot cannot read host counters');
set local request.jwt.claim.sub='00000000-0000-4000-8000-00000000ffa2';
select throws_ok($$ select record_scan_usage('wardrobe','gpt-5.4-mini',3,4000,1024,200,3900000,691200,true) $$,'42501','FORBIDDEN','host cannot record as pilot');
select is(jsonb_array_length(host_scan_usage()),2,'separate purposes');
select ok((select x @> '{"calls":2,"images":4,"input":8000,"cached":1024,"output":400,"list":7800000,"saved":691200,"completed":1,"unknown":1}'::jsonb
 from jsonb_array_elements(host_scan_usage()) x where x->>'purpose'='wardrobe'),'aggregate without rounding');
select ok(host_scan_usage()::text not like '%00000000-0000-%','no raw id');
reset role;
update komisio_private.scan_usage_daily set day=day-30 where purpose='public';
set local role authenticated;
select is(jsonb_array_length(host_scan_usage()),1,'exclude earlier dates');
reset role;
delete from auth.users where id='00000000-0000-4000-8000-00000000ffa1';
select is((select count(*) from komisio_private.scan_usage_daily),0::bigint,'cascade on account deletion');
select * from finish();
rollback;
