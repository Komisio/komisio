begin;
create extension if not exists pgtap with schema extensions;
select plan(16);
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8000-00000000efd1','finds-public@test.example',now());
insert into komisio_private.finds_pilots values
 ('00000000-0000-4000-8000-00000000efd1',sha256(convert_to('fixture','UTF8')));
insert into komisio_private.directory_stores
 (id,country,slug,name,city,address,currency,content_language,time_zone,source,source_key,source_url,listed,scan_enabled,latitude,longitude) values
 ('00000000-0000-4000-8000-00000000efd3','SE','fixture-public','Fixture Public','Test','Fixture 1','SEK','sv-SE','Europe/Stockholm','fixture','1','https://example.test/1',true,true,59.32,18.05);
set local role authenticated;
set local request.jwt.claim.sub='00000000-0000-4000-8000-00000000efd1';
set local request.headers='{"x-komisio-finds":"fixture"}';
select is((select count(*) from public.finds_public_store('00000000-0000-4000-8000-00000000efd3')),0::bigint,'private by default');
select public.record_find('00000000-0000-4000-8000-00000000efd3','00000000-0000-4000-8000-00000000efd4',now(),'SEK','sv-SE','{"category":"Private"}','UklGRgAAAABXRUJQ');
reset role;
update komisio_private.directory_stores set publish_enabled=true where slug='fixture-public';
set local role authenticated;
select is((select count(*) from public.public_finds('fixture-public')),0::bigint,'older finds remain private');
select throws_ok($$ select public.publish_new_find('00000000-0000-4000-8000-00000000efd3','00000000-0000-4000-8000-00000000efd5',now(),'SEK','sv-SE','{}','UklGRgAAAABXRUJQ',58,18.05) $$,'P0001','INVALID_VISIT','shop location must still match');
select lives_ok($$ select public.publish_new_find('00000000-0000-4000-8000-00000000efd3','00000000-0000-4000-8000-00000000efd5',now(),'SEK','sv-SE','{"category":"Väska","internal":"secret"}','UklGRgAAAABXRUJQ',59.32,18.05) $$,'new authorized share');
set local role anon;
select is((select count(*) from public.public_finds('fixture-public','SE','väska') where preview is null and not (item ? 'internal')),1::bigint,'allowlisted output, no batch images');
select is((select count(*) from public.public_finds('fixture-public','SE','','00000000-0000-4000-8000-00000000efd5',true)),0::bigint,'scan id cannot fetch image');
select is((select preview from public.public_finds('fixture-public','SE','',(select id from public.public_finds('fixture-public')),true)),'UklGRgAAAABXRUJQ','public handle can fetch image');
select ok(not has_function_privilege('anon','public.publish_new_find(uuid,uuid,timestamptz,text,text,jsonb,text,numeric,numeric)','execute'),'anonymous cannot publish');
reset role;
update komisio_private.directory_stores set publish_enabled=false where slug='fixture-public';
update komisio_private.directory_stores set publish_enabled=true where slug='fixture-public';
select is((select count(*) from public.public_finds('fixture-public')),0::bigint,'re-enabling cannot revive old links');
select is((select count(*) from public.recent_finds('00000000-0000-4000-8000-00000000efd3')),2::bigint,'withdrawn remains private');
set local role authenticated;
select public.publish_new_find('00000000-0000-4000-8000-00000000efd3','00000000-0000-4000-8000-00000000efd6',now(),'SEK','sv-SE','{"category":"Hat"}','UklGRgAAAABXRUJQ',59.32,18.05);
select is((select count(*) from public.my_shared_finds('00000000-0000-4000-8000-00000000efd3')),1::bigint,'only current shares in owner view');
select ok(not has_function_privilege('anon','public.withdraw_my_find(uuid,uuid)','execute'),'anonymous cannot withdraw');
select public.withdraw_my_find('00000000-0000-4000-8000-00000000efd2','00000000-0000-4000-8000-00000000efd6');
select is((select count(*) from public.public_finds('fixture-public')),1::bigint,'wrong store cannot withdraw');
select public.withdraw_my_find('00000000-0000-4000-8000-00000000efd3','00000000-0000-4000-8000-00000000efd6');
select is((select count(*) from public.public_finds('fixture-public')),0::bigint,'owner can revoke the public handle');
select is((select count(*) from public.my_shared_finds('00000000-0000-4000-8000-00000000efd3')),0::bigint,'removed from shared list');
select is((select count(*) from public.recent_finds('00000000-0000-4000-8000-00000000efd3')),3::bigint,'private copy remains until expiry');
select * from finish();
rollback;
