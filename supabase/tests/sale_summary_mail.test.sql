begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select gen_random_uuid() as owner_id, gen_random_uuid() as staff_id, gen_random_uuid() as reader_id,
 gen_random_uuid() as sale, gen_random_uuid() as reversed, gen_random_uuid() as attempt \gset
insert into auth.users(id,email_confirmed_at) values (:'owner_id',now()),(:'staff_id',now()),(:'reader_id',now());
set local role authenticated;
select set_config('request.jwt.claims',json_build_object('sub',:'owner_id','role','authenticated')::text,true);
select create_tenant('Synthetic test','summary-send-test',gen_random_uuid()) as store \gset
select create_tenant('Other test','summary-other-test',gen_random_uuid()) as other \gset
reset role;
insert into public.tenant_members(tenant_id,user_id,role) values
 (:'store',:'staff_id','staff'),(:'store',:'reader_id','readonly');
insert into public.sales(id,tenant_id,provider,external_id,currency,occurred_at,total_ore,recorded_by,status)
values (:'sale',:'store','manual','example','SEK',now(),100,:'owner_id','completed'),
 (:'reversed',:'store','manual','example-2','SEK',now(),100,:'owner_id','reversed');
update public.platform_settings set email_new_cap=1,email_trust_days=1;
select ok(not has_table_privilege('authenticated','komisio_private.sale_summary_attempts','insert'),'no direct writes');
select ok(not has_function_privilege('anon','public.claim_sale_summary_mail(uuid,uuid,uuid)','execute'),'no anonymous claims');
set local role authenticated;
select throws_like(format('select claim_sale_summary_mail(%L,%L,gen_random_uuid())',:'other',:'sale'),'%SALE_UNAVAILABLE%','cannot pair another store with the sale');
select throws_like(format('select claim_sale_summary_mail(%L,%L,gen_random_uuid())',:'store',:'reversed'),'%SALE_UNAVAILABLE%','no reversed sales');
select set_config('request.jwt.claims',json_build_object('sub',:'reader_id','role','authenticated')::text,true);
select throws_like(format('select claim_sale_summary_mail(%L,%L,gen_random_uuid())',:'store',:'sale'),'%FORBIDDEN%','read access cannot send');
select set_config('request.jwt.claims',json_build_object('sub',:'staff_id','role','authenticated')::text,true);
select throws_like(format('select sale_summary_mail_history(%L,%L)',:'other',:'sale'),'%FORBIDDEN%','no other tenant history');
select claim_sale_summary_mail(:'store',:'sale',:'attempt') as dispatch \gset
select ok(:'dispatch'::uuid<>:'attempt'::uuid,'server issues a fresh transport key');
select is(claim_sale_summary_mail(:'store',:'sale',:'attempt'),null::uuid,'retry has no second grant');
select throws_like(format('select claim_sale_summary_mail(%L,%L,gen_random_uuid())',:'store',:'sale'),'%EMAIL_DAILY_CAP%','store limit counts interrupted attempts');
select is(sale_summary_mail_history(:'store',:'sale')->0->>'status','unconfirmed','interrupted sends remain uncertain');
select throws_like(format('select report_sale_summary_mail(%L,%L,%L)',:'store',:'dispatch','invalid'),'%INVALID_INPUT%','only fixed statuses');
select set_config('request.jwt.claims',json_build_object('sub',:'owner_id','role','authenticated')::text,true);
select throws_like(format('select report_sale_summary_mail(%L,%L,%L)',:'store',:'dispatch','sent'),'%FORBIDDEN%','no report on another staff request');
select set_config('request.jwt.claims',json_build_object('sub',:'staff_id','role','authenticated')::text,true);
select report_sale_summary_mail(:'store',:'dispatch','sent');
select throws_like(format('select report_sale_summary_mail(%L,%L,%L)',:'store',:'dispatch','failed'),'%ALREADY_REPORTED%','cannot replace a result');
select is(sale_summary_mail_history(:'store',:'sale')->0->>'status','sent','reported status on sale');
select ok(sale_summary_mail_history(:'store',:'sale')->0->>'at' is not null,'timestamp on sale');
select is(sale_summary_mail_history(:'store',:'sale')->0->>'actor',left(:'staff_id',8),'stable actor fallback without email');
select is(sale_summary_mail_history(:'store',:'reversed')::text,'[]','isolated history per sale');
select save_profile('Synthetic role','en');
select is(sale_summary_mail_history(:'store',:'sale')->0->>'actor','Synthetic role ('||left(:'staff_id',8)||')','current members have both a label and a stable reference');
reset role;
delete from public.tenant_members where tenant_id=:'store' and user_id=:'staff_id';
insert into public.tenant_members(tenant_id,user_id,role) values (:'other',:'staff_id','staff');
set local role authenticated;
select save_profile('Changed elsewhere','en');
select throws_like(format('select sale_summary_mail_history(%L,%L)',:'store',:'sale'),'%FORBIDDEN%','former staff cannot read sale history');
select set_config('request.jwt.claims',json_build_object('sub',:'owner_id','role','authenticated')::text,true);
select is(sale_summary_mail_history(:'store',:'sale')->0->>'actor',left(:'staff_id',8),'later profile changes in another store stay private');
reset role;
select is((select count(*)::int from komisio_private.sale_summary_attempts where tenant_id=:'store'),1,'no extra attempt');
select is((select total_ore from public.sales where id=:'sale'),100::bigint,'amount unchanged');
select * from finish();
rollback;
