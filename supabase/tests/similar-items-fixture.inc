insert into auth.users(id,email,email_confirmed_at) values ('f0000000-0000-4000-8000-000000000391','evidence-owner@example.test',now());
set local role authenticated;
set local "request.jwt.claims"='{"sub":"f0000000-0000-4000-8000-000000000391","role":"authenticated"}';
select set_config('test.tenant',create_tenant('Evidence test','evidence-test',gen_random_uuid())::text,true);
select set_config('test.seller',register_seller(current_setting('test.tenant')::uuid,gen_random_uuid(),'Seller','s@evidence.test','')::text,true);
select set_config('test.agreement',publish_seller_agreement(current_setting('test.tenant')::uuid,gen_random_uuid(),null,'Synthetic terms','Only a test','en',false)::text,true);
select record_agreement_evidence(current_setting('test.tenant')::uuid,gen_random_uuid(),current_setting('test.seller')::uuid,current_setting('test.agreement')::uuid,'Signed paper');
select publish_store_policy(current_setting('test.tenant')::uuid,gen_random_uuid(),null,(current_store_policy(current_setting('test.tenant')::uuid)->'policy') || '{"vatModeConsignmentPrivate":"consignment_margin","vatModeStoreOwned":"store_full"}');
select set_config('test.bag',receive_bag_with_agreement(current_setting('test.tenant')::uuid,gen_random_uuid(),current_setting('test.seller')::uuid,'',current_setting('test.agreement')::uuid)::text,true);
-- Four accepted items. Individual tests supply sales, returns and corrections.
create temp table fx(id uuid, draft uuid, title text, category text, price bigint);
insert into fx values (gen_random_uuid(),gen_random_uuid(),'Blue wool jacket','Jackets',50000),(gen_random_uuid(),gen_random_uuid(),'Red jacket','Jackets',30000),(gen_random_uuid(),gen_random_uuid(),'Green jacket','Jackets',40000),(gen_random_uuid(),gen_random_uuid(),'Long coat','Coats',80000);
select pg_temp.prepare_bag_reception(current_setting('test.tenant')::uuid,gen_random_uuid(),current_setting('test.bag')::uuid,draft,0,title,category,'Good') from fx;
select accept_item(current_setting('test.tenant')::uuid,id,'reception_review',draft,1,price) from fx;
