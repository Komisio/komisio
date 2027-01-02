begin;
create extension if not exists pgtap with schema extensions;
select no_plan();
select set_config('test.op',gen_random_uuid()::text,true);
select set_config('test.peer',gen_random_uuid()::text,true);
select set_config('test.worker',gen_random_uuid()::text,true);
select set_config('test.site',gen_random_uuid()::text,true);
select set_config('test.second',gen_random_uuid()::text,true);
select set_config('test.primary',gen_random_uuid()::text,true);
select set_config('test.backup',gen_random_uuid()::text,true);
select set_config('test.session',gen_random_uuid()::text,true);
insert into auth.users(id,email_confirmed_at) select current_setting(k)::uuid,now()
  from unnest(array['test.op','test.peer','test.worker']) k;
insert into public.tenants(id,name,slug,created_by) values
 (current_setting('test.site')::uuid,'Fixture A',gen_random_uuid()::text,current_setting('test.peer')::uuid),
 (current_setting('test.second')::uuid,'Fixture B',gen_random_uuid()::text,current_setting('test.peer')::uuid);
insert into public.tenant_members(tenant_id,user_id,role) values
 (current_setting('test.site')::uuid,current_setting('test.op')::uuid,'admin'),
 (current_setting('test.second')::uuid,current_setting('test.op')::uuid,'staff');
select set_config('komisio.automation_transition','engine',true);
insert into public.tenant_members(tenant_id,user_id,role) values
 (current_setting('test.site')::uuid,current_setting('test.worker')::uuid,'automation');
select set_config('komisio.automation_transition','',true);
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.op'),
  'session_id',current_setting('test.session'),'aal','aal1','role','authenticated')::text,true);
set local role authenticated;
select is(public.operator_assurance_blocked(),false,'disabled by default');
select is(public.tenant_role(current_setting('test.site')::uuid),'admin','role unchanged');
select throws_ok($$select * from komisio_private.operator_assurance$$,'42501',null,'policy is private');
select throws_ok($$delete from komisio_private.operator_assurance$$,'42501',null,'client cannot relax policy');
reset role;
select ok(not has_function_privilege('anon','public.operator_assurance_blocked()','EXECUTE'),'no anonymous access');
prepare enroll(uuid,uuid) as insert into komisio_private.operator_assurance
 (tenant_id,user_id,notified_at,recovery_checked_at) values ($1,$2,now()-interval '2 days',now()-interval '1 day');
select throws_ok($$execute enroll(current_setting('test.site')::uuid,current_setting('test.op')::uuid)$$,
 '42501','ASSURANCE_NOT_READY','cannot select an unprepared person');
insert into auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at)
 select current_setting(k)::uuid,current_setting('test.op')::uuid,'totp','verified',now(),now()
 from unnest(array['test.primary','test.backup']) k;
select throws_ok($$execute enroll(current_setting('test.second')::uuid,current_setting('test.op')::uuid)$$,
 '42501','ASSURANCE_NOT_READY','ordinary staff membership is ineligible');
select throws_ok($$execute enroll(current_setting('test.site')::uuid,current_setting('test.worker')::uuid)$$,
 '42501','ASSURANCE_NOT_READY','automation ineligible');
insert into auth.sessions(id,user_id,aal,factor_id) values
 (current_setting('test.session')::uuid,current_setting('test.op')::uuid,'aal1',current_setting('test.primary')::uuid);
-- Prepare a valid synthetic connector and direct key before selection.
do $$
declare client uuid:=gen_random_uuid(); grant_id uuid:=gen_random_uuid();
  digest text:=encode(extensions.gen_random_bytes(32),'hex');
begin
  insert into public.connector_clients(id,name,redirect_uris) values (client,'Fixture',array['fixture']);
  insert into public.connector_grants(id,tenant_id,user_id,client_id,scopes,aal)
    values (grant_id,current_setting('test.site')::uuid,auth.uid(),client,array['reception:read'],'aal2');
  insert into public.connector_tokens(token_hash,grant_id,kind,expires_at)
    values (komisio_private.connector_stored_hash(digest),grant_id,'access',now()+interval '1 hour');
  perform set_config('test.digest',digest,true);
  perform set_config('test.claims',auth.jwt()::text,true);
  perform set_config('request.jwt.claims',(auth.jwt() || jsonb_build_object('aal','aal2'))::text,true);
  perform set_config('test.command',public.issue_store_inventory_key(current_setting('test.site')::uuid,
    'Fixture command',array['sellers:write']),true);
  perform set_config('request.jwt.claims',current_setting('test.claims'),true);
end $$;
execute enroll(current_setting('test.site')::uuid,current_setting('test.op')::uuid);
set local role anon;
set local "request.jwt.claims"='{}';
select is(public.write_store_api_record(current_setting('test.command'),gen_random_uuid(),'createSeller',null,
  jsonb_build_object('name','Fixture','email',gen_random_uuid()::text || chr(64) || 'example.test'))->>'status',
  'executed','a valid delegated command retains its limited scope');
select is(public.connector_call(current_setting('test.digest'),'reception_queue',
  jsonb_build_object('p_tenant',current_setting('test.site'),'p_stage',null,'p_before',null,'p_before_id',null)),
  '[]'::jsonb,'an authorized connector retains read access');
set local role authenticated;
select is(public.verified_session(),false,'delegated claims cannot stand in for an interactive session');
reset role;
select set_config('request.jwt.claims',current_setting('test.claims'),true);
set local role authenticated;
select is(public.operator_assurance_blocked(),true,'active policy rejects low assurance');
select is(public.verified_session(),false,'interactive boundary closed');
select is((select count(*) from tenants),0::bigint,'cannot switch memberships to avoid verification');
select throws_like($$select save_profile('Fixture','en')$$,'%AUTH_REQUIRED%','command denied');
select set_config('request.jwt.claims',(auth.jwt() || jsonb_build_object('aal','aal2'))::text,true);
select is(public.operator_assurance_blocked(),true,'live session level is also required');
reset role;
update auth.sessions set aal='aal2' where id=current_setting('test.session')::uuid;
set local role authenticated;
select is(public.operator_assurance_blocked(),false,'primary accepted');
select is(public.verified_session(),true,'existing verified session works');
select is((select count(*) from tenants),2::bigint,'membership restored');
select is(public.tenant_role(current_setting('test.second')::uuid),'staff','no role expansion');
reset role;
update auth.sessions set factor_id=current_setting('test.backup')::uuid where id=current_setting('test.session')::uuid;
select is(public.operator_assurance_blocked(),false,'verified backup accepted');
select set_config('test.strong',auth.jwt()::text,true);
select set_config('request.jwt.claims',(auth.jwt()-'session_id')::text,true);
select is(public.operator_assurance_blocked(),true,'missing session denied');
select set_config('request.jwt.claims',current_setting('test.strong'),true);
select set_config('test.replacement',gen_random_uuid()::text,true);
insert into auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at)
 values(current_setting('test.replacement')::uuid,auth.uid(),'totp','verified',now(),now());
update auth.sessions set factor_id=current_setting('test.replacement')::uuid where id=current_setting('test.session')::uuid;
select is(public.operator_assurance_blocked(),true,'unreviewed replacement denied');
update public.tenant_members set role='admin' where user_id=auth.uid() and tenant_id=current_setting('test.second')::uuid;
execute enroll(current_setting('test.second')::uuid,current_setting('test.op')::uuid);
deallocate enroll;
select is(public.operator_assurance_blocked(),true,'all selected memberships must accept the device');
delete from public.tenant_members where user_id=auth.uid() and tenant_id=current_setting('test.second')::uuid;
select is((select count(*) from komisio_private.operator_assurance where user_id=auth.uid()),1::bigint,'only removed membership cleared');
select is(public.operator_assurance_blocked(),true,'first selection remains active');
update auth.sessions set factor_id=current_setting('test.backup')::uuid where id=current_setting('test.session')::uuid;
update auth.sessions set not_after=now()-interval '1 minute' where id=current_setting('test.session')::uuid;
select is(public.operator_assurance_blocked(),true,'expired session denied');
update auth.sessions set not_after=null where id=current_setting('test.session')::uuid;
select set_config('request.jwt.claims',(auth.jwt()-'aal')::text,true);
select is(public.operator_assurance_blocked(),true,'missing assurance denied');
update public.tenant_members set role='staff' where user_id=auth.uid() and tenant_id=current_setting('test.site')::uuid;
select is(public.operator_assurance_blocked(),false,'current role controls applicability');
select is(public.verified_session(),false,'existing stronger requirement preserved');
update public.tenant_members set role='owner' where user_id=auth.uid() and tenant_id=current_setting('test.site')::uuid;
select is(public.operator_assurance_blocked(),true,'promotion on a selected membership rechecks policy');
delete from auth.mfa_factors where user_id=auth.uid();
select is(public.verified_session(),false,'total device loss requires recovery');
select is(public.account_deletion_session_valid(),false,'no fallback to ordinary account operations');
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.worker'),'aal','aal1')::text,true);
select is(public.tenant_role(current_setting('test.site')::uuid),'automation','worker unchanged');
select set_config('request.jwt.claims',jsonb_build_object('sub',current_setting('test.peer'),'aal','aal1')::text,true);
select is(public.tenant_role(current_setting('test.site')::uuid),'owner','other owner remains available');
select * from finish();
rollback;
