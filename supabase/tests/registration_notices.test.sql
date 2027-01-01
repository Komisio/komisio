begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select gen_random_uuid() as owner,gen_random_uuid() as worker,gen_random_uuid() as staff,
 gen_random_uuid() as applicant,gen_random_uuid() as off_id,gen_random_uuid() as on_id \gset
insert into auth.users(id,email,email_confirmed_at)
select u,u::text||chr(64)||'example.test',now() from unnest(array[:'owner',:'worker',:'staff',:'applicant']::uuid[]) u;
create function pg_temp.login(u uuid) returns void language sql as $$
 select set_config('request.jwt.claims',jsonb_build_object('sub',u,'role','authenticated')::text,true);
$$;
set local role authenticated;
select pg_temp.login(:'owner');
select create_tenant('Synthetic','notice-'||gen_random_uuid(),gen_random_uuid()) as tenant \gset
select create_tenant('Other','other-'||gen_random_uuid(),gen_random_uuid()) as other \gset
select publish_seller_agreement(:'tenant',gen_random_uuid(),null,'Test terms','Synthetic terms','en',true) as agreement \gset
select publish_seller_agreement(:'other',gen_random_uuid(),null,'Test terms','Synthetic terms','en',true) as other_agreement \gset
select set_seller_registration(:'tenant',gen_random_uuid(),null,'enable');
select set_seller_registration(:'other',gen_random_uuid(),null,'enable');
select seller_registration_settings(:'tenant')->>'token' as token \gset
select seller_registration_settings(:'other')->>'token' as other_token \gset
select is(registration_notice_settings(:'tenant'),'{"id":null,"enabled":true}'::jsonb,'store preference defaults on');
select throws_ok('select claim_registration_notice(null)','42501',null,'owner is not the worker');
select throws_ok(format('select komisio_private.configure_registration_notices(%L,true)',:'owner'),'42501',null,'no self enrollment');
reset role;
insert into tenant_members(tenant_id,user_id,role) values(:'tenant',:'staff','staff');
select komisio_private.configure_registration_notices(:'worker',true);
set local role authenticated;
select pg_temp.login(:'staff');
select is(registration_notice_settings(:'tenant')->>'enabled','true','staff can read preference');
select throws_ok(format('select registration_notice_settings(%L)',:'other'),'42501',null,'other store denied');
select throws_ok(format('select set_registration_notices(%L,gen_random_uuid(),null,false)',:'tenant'),'42501',null,'staff cannot change settings');
select pg_temp.login(:'applicant');
select gen_random_uuid() as first_id \gset
select is(submit_seller_registration_with_result(:'token',:'first_id','Private marker','000',:'agreement',null,true,null,'sv'),
 '{"state":"submitted","created":true}'::jsonb,'new application starts one immediate check');
select is(submit_seller_registration_with_result(:'token',:'first_id','Private marker','000',:'agreement',null,true,null,'sv'),
 '{"state":"submitted","created":false}'::jsonb,'exact retry does not wake the worker');
select is(submit_seller_registration_with_result(:'token',gen_random_uuid(),'Private marker','000',:'agreement',null,true,null,'sv'),
 '{"state":"submitted","created":false}'::jsonb,'different request for a pending application does not wake the worker');
select throws_ok('select claim_registration_notice(null)','42501',null,'applicant cannot obtain the store address or count');
select pg_temp.login(:'worker');
select is(claim_registration_notice(:'first_id'),null::jsonb,'missing store contact never falls back to another address');
select pg_temp.login(:'owner');
create function pg_temp.profile(t uuid) returns jsonb language sql as $$
 select jsonb_build_object('address',jsonb_build_object('street','','postalCode','','city',''),
 'contact',jsonb_build_object('email',t::text||chr(64)||'example.test','phone','','website',''),
 'openingHours','[]'::jsonb,'accepts','','concept','','language','de');
$$;
select publish_store_profile(:'tenant',gen_random_uuid(),null,pg_temp.profile(:'tenant'));
select publish_store_profile(:'other',gen_random_uuid(),null,pg_temp.profile(:'other'));
select review_seller_registration(:'tenant',gen_random_uuid(),:'first_id',false);
select pg_temp.login(:'worker');
select is(claim_registration_notice(null),null::jsonb,'nothing pending after review');
select pg_temp.login(:'owner');
select set_registration_notices(:'tenant',:'off_id',null,false);
select is(set_registration_notices(:'tenant',:'off_id',null,false),:'off_id'::uuid,'setting retries are idempotent');
select throws_like(format('select set_registration_notices(%L,gen_random_uuid(),null,true)',:'tenant'),'%REGISTRATION_CHANGED%','stale setting refused');
select pg_temp.login(:'applicant');
select gen_random_uuid() as suppressed \gset
select submit_seller_registration(:'token',:'suppressed','Private marker','000',:'agreement',null,true,null);
select pg_temp.login(:'worker');
select is(claim_registration_notice(:'suppressed'),null::jsonb,'disabled store suppressed');
select pg_temp.login(:'owner');
select set_registration_notices(:'tenant',:'on_id',:'off_id',true);
select pg_temp.login(:'worker');
select is(claim_registration_notice(null),null::jsonb,'reenabling does not replay old applications');

-- Use distinct authenticated applicants. Never return their names, identifiers or contact details.
reset role;
create function pg_temp.apply(token text,agreement uuid) returns uuid language plpgsql as $$
declare u uuid:=gen_random_uuid(); r uuid:=gen_random_uuid();
begin
 insert into auth.users(id,email,email_confirmed_at) values(u,u::text||chr(64)||'example.test',now());
 perform pg_temp.login(u);
 perform public.submit_seller_registration(token,r,'Private marker','000',agreement,null,true,null);
 return r;
end $$;
select pg_temp.apply(:'token',:'agreement') as request_id \gset
set local role authenticated;
select pg_temp.login(:'worker');
select claim_registration_notice(:'request_id') as notice \gset
select is(:'notice'::jsonb-'messageId',jsonb_build_object('to',:'tenant'||chr(64)||'example.test',
 'storeName','Synthetic','pending',2,'locale','de'),'only the current store contact, language, name and pending total');
select isnt((:'notice'::jsonb->>'messageId')::uuid,:'request_id'::uuid,'delivery key independent of applicant');
select is(claim_registration_notice(:'request_id'),null::jsonb,'duplicate immediate call cannot send');
select is(claim_registration_notice(null),null::jsonb,'cron cannot repeat the same notice');
reset role;
create function pg_temp.more(token text,a uuid,w uuid) returns jsonb language plpgsql as $$
declare r uuid:=pg_temp.apply(token,a);
begin perform pg_temp.login(w); return public.claim_registration_notice(r); end $$;
select isnt(pg_temp.more(:'token',:'agreement',:'worker'),null::jsonb,'allowed attempt '||n) from generate_series(2,5) n;
select is(pg_temp.more(:'token',:'agreement',:'worker'),null::jsonb,'sixth notice waits');
select is(pg_temp.more(:'token',:'agreement',:'worker'),null::jsonb,'seventh also waits');
select is(claim_registration_notice(null),null::jsonb,'scheduled catch-up honors the same rolling limit');
select is(pg_temp.more(:'other_token',:'other_agreement',:'worker')->>'pending','1','another store has independent allowance');
select is((select count(*) from komisio_private.registration_notice_claims where tenant_id=:'tenant'),5::bigint,'five claims in first hour');
-- The private clock is never exposed to application callers.
select is(komisio_private.claim_registration_notice(null,clock_timestamp()+interval '59 minutes'),null::jsonb,'still limited just before the hour');
select is(komisio_private.claim_registration_notice(null,clock_timestamp()+interval '61 minutes')->>'pending','8','scheduled delivery coalesces overflow without another submission');
select is(claim_registration_notice(null),null::jsonb,'one catch-up only');
select komisio_private.configure_registration_notices(:'worker',false);
select throws_ok('select claim_registration_notice(null)','42501',null,'revocation stops dispatch');
set local role anon;
select throws_ok('select claim_registration_notice(null)','42501',null,'anonymous calls refused');
select * from finish();
rollback;
