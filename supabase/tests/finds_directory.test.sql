begin;
create extension if not exists pgtap with schema extensions;
select plan(14);
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8000-00000000ffd1','finds-one@test.example',now()),
 ('00000000-0000-4000-8000-00000000ffd2','finds-two@test.example',now());
insert into komisio_private.finds_pilots values
 ('00000000-0000-4000-8000-00000000ffd1',sha256(convert_to('fixture','UTF8')));
insert into komisio_private.directory_stores
 (id,country,slug,name,city,address,currency,content_language,time_zone,source,source_key,source_url,listed,scan_enabled) values
 ('00000000-0000-4000-8000-00000000ffd3','SE','fixture-shop','Fixture Shop','Malmö','Fixture 1','SEK','sv-SE','Europe/Stockholm','fixture','1','https://example.test/1',true,true),
 ('00000000-0000-4000-8000-00000000ffd4','JP','fixture-shop','Fixture Shop','東京','Fixture 2','JPY','ja-JP','Asia/Tokyo','fixture','2','https://example.test/2',true,false),
 ('00000000-0000-4000-8000-00000000ffd5','CA','fixture-shop','Fixture Shop','Toronto','Fixture 3','CAD','fr-CA','America/Toronto','fixture','3','https://example.test/3',false,false);
set local role anon;
select is((select count(*) from public.directory_stores(null,'fixture-shop')),2::bigint,'hide unpublished stores');
select is((select currency from public.directory_stores('JP','東京','fixture-shop')),'JPY','same slug works in another market');
select is((select count(*) from public.directory_stores(null,'fixture-shop',null,0,true)),1::bigint,'scan requires opt-in');
reset role;
select ok(not has_table_privilege('anon','komisio_private.finds','select'),'anonymous cannot read the index');
select ok(not has_function_privilege('anon','public.recent_finds(uuid,text,uuid)','execute'),'anonymous cannot access previews');
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-00000000ffd1';
set local request.headers='{}';
select throws_ok($$ select * from public.finds_store('00000000-0000-4000-8000-00000000ffd3') $$,'42501','FORBIDDEN','no server credential');
set local request.headers='{"x-komisio-finds":"fixture"}';
select is((select count(*) from public.finds_store('00000000-0000-4000-8000-00000000ffd4')),0::bigint,'disabled store is not eligible');
select throws_ok($$ select public.record_find('00000000-0000-4000-8000-00000000ffd3','00000000-0000-4000-8000-00000000ffd6',now(),'SEK','sv-SE','{}','AA==') $$,'23514',null,'invalid image rolls back');
select lives_ok($$ select public.record_find('00000000-0000-4000-8000-00000000ffd3','00000000-0000-4000-8000-00000000ffd6',now(),'SEK','sv-SE','{"category":"Jacka","price":null}','UklGRgAAAABXRUJQ') $$,'record image and item atomically');
select is((select count(*) from public.recent_finds('00000000-0000-4000-8000-00000000ffd3','jacka') where preview is null),1::bigint,'search returns no photo bytes');
select is((select preview from public.recent_finds('00000000-0000-4000-8000-00000000ffd3','','00000000-0000-4000-8000-00000000ffd6')),'UklGRgAAAABXRUJQ','owner can open the preview');
set local request.jwt.claim.sub='00000000-0000-4000-8000-00000000ffd2';
select throws_ok($$select * from public.recent_finds('00000000-0000-4000-8000-00000000ffd3')$$,'42501','FORBIDDEN','another verified user is denied');
reset role;
update komisio_private.finds set observed_at=now()-interval '169 hours' where id='00000000-0000-4000-8000-00000000ffd6';
set local request.jwt.claim.sub='00000000-0000-4000-8000-00000000ffd1';
select is((select count(*) from public.recent_finds('00000000-0000-4000-8000-00000000ffd3')),0::bigint,'expired before purge');
delete from komisio_private.finds where observed_at<=now()-interval '168 hours';
select is((select count(*) from komisio_private.find_previews where id='00000000-0000-4000-8000-00000000ffd6'),0::bigint,'preview removed');
select * from finish();
rollback;
