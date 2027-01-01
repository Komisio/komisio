-- Separate opt-in. Changing this flag also rotates the existing activation.
alter table komisio_private.storefront_pilots add column suggestions boolean not null default false;
create or replace function public.storefront_draft(p_tenant uuid,p_item uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select komisio_private.storefront_draft(p_tenant,p_item) || jsonb_build_object('activation',p.activation)
   || case when p.suggestions then '{"suggestions":true}'::jsonb else '{}'::jsonb end
 from komisio_private.storefront_pilots p where p.tenant_id=p_tenant
$$;

-- Never retain photos, notes, fact values, model responses or credentials here.
create table komisio_private.storefront_ai_attempts (
 id uuid primary key,
 tenant_id uuid not null,
 item_id uuid not null,
 actor_id uuid not null,
 selection jsonb not null,
 model text not null,
 own_key boolean not null,
 policy_id uuid not null,
 created_at timestamptz not null default clock_timestamp(),
 foreign key(tenant_id,item_id) references public.items(tenant_id,id)
);
create index storefront_ai_recent on komisio_private.storefront_ai_attempts(tenant_id,created_at);
create table komisio_private.storefront_ai_receipts (
 id uuid primary key references komisio_private.storefront_ai_attempts(id),
 success boolean not null,
 created_at timestamptz not null default clock_timestamp()
);
do $$
declare t text;
begin
 foreach t in array array['storefront_ai_attempts','storefront_ai_receipts'] loop
  execute format('alter table komisio_private.%I enable row level security',t);
  execute format('revoke all on komisio_private.%I from public,anon,authenticated,service_role',t);
  execute format('create trigger support_read_only_guard before insert or update or delete or truncate on komisio_private.%I for each statement execute function komisio_private.guard_support_write()',t);
  execute format('create trigger immutable before update or delete or truncate on komisio_private.%I for each statement execute function komisio_private.preserve_storefront()',t);
 end loop;
end $$;

-- Authenticate both the human and the server. Check mode never reserves.
create function public.storefront_suggestion_request(p_tenant uuid,p_item uuid,p_request uuid,p_selection jsonb,
 p_model text,p_own boolean,p_check boolean) returns boolean language plpgsql security definer set search_path='' as $$
declare actor uuid:=komisio_private.require_identity(); draft jsonb; pol jsonb;
 prior komisio_private.storefront_ai_attempts; s public.platform_settings;
 period_key text; est bigint; inc bigint; pur bigint; fund text;
begin
 perform komisio_private.require_seller_ai_server();
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then raise exception 'FORBIDDEN'; end if;
 perform 1 from public.tenants where id=p_tenant for update;
 perform 1 from komisio_private.storefront_pilots where tenant_id=p_tenant for share;
 draft:=public.storefront_draft(p_tenant,p_item);
 if draft is null then raise exception 'FORBIDDEN'; end if;
 pol:=public.current_store_policy(p_tenant);
 if draft->>'suggestions' is distinct from 'true' or pol#>>'{policy,assistanceEnabled}' is distinct from 'true'
   or p_own is distinct from exists(select 1 from public.ai_connections where tenant_id=p_tenant)
   then raise exception 'ASSISTANCE_DISABLED'; end if;
 if (p_request is not null and p_check is not null and p_model ~ '^[a-zA-Z0-9._:-]{1,100}$'
   and jsonb_typeof(p_selection)='object'
   and p_selection-array['activation','expected','gallery','language','photoIds','facts']='{}'::jsonb
   and p_selection->>'language' in ('en','sv','de','dk','no','es','it','fi')
   and jsonb_typeof(p_selection->'facts')='array'
   and p_selection->'facts' <@ '["size","brand","condition","material"]'::jsonb
   and jsonb_typeof(p_selection->'photoIds')='array'
   and jsonb_array_length(p_selection->'photoIds') between 1 and 3) is not true then raise exception 'INVALID_INPUT'; end if;
 if draft->'activation' is distinct from p_selection->'activation' or draft->'version' is distinct from p_selection->'expected'
    or draft->'galleryRevision' is distinct from p_selection->'gallery'
    or not (draft->'photoIds' @> (p_selection->'photoIds')) then raise exception 'STOREFRONT_CHANGED'; end if;
 select * into prior from komisio_private.storefront_ai_attempts where id=p_request;
 if found then
  if prior.tenant_id<>p_tenant or prior.item_id<>p_item or prior.actor_id<>actor or prior.model<>p_model or prior.own_key<>p_own
     or prior.selection<>p_selection or prior.policy_id is distinct from (pol->>'id')::uuid then raise exception 'REQUEST_CONFLICT'; end if;
  if not p_check then return false; end if;
  if not exists(select 1 from komisio_private.storefront_ai_receipts where id=p_request and success)
    then raise exception 'STOREFRONT_CHANGED'; end if;
  return true;
 end if;
 if p_check then raise exception 'STOREFRONT_CHANGED'; end if;

 -- Same balance, included allowance, cap and single-item hold as reception.
 perform 1 from public.platform_settings for update;
 s:=komisio_private.ai_settings();
 if s.ai_credits_enabled and not p_own then
  period_key:=komisio_private.usage_period(clock_timestamp());
  est:=s.ai_reserve_ore;
  perform komisio_private.ai_grant_included(p_tenant);
  select included_left,purchased_left into inc,pur from komisio_private.ai_balances(p_tenant,period_key);
  if inc>=est and komisio_private.ai_cap_used(period_key)+est<=s.ai_monthly_cap_ore then fund:='included';
  elsif pur>=est then fund:='purchased';
  elsif inc>=est then raise exception 'AI_CAP_REACHED';
  else raise exception 'AI_CREDITS_EXHAUSTED'; end if;
  insert into public.ai_credit_events(tenant_id,kind,amount_ore,funded_by,period,reference,model,recorded_by)
    values(p_tenant,'reserved',-est,fund,period_key,'storefront:'||p_request,p_model,actor);
 end if;
 if exists(select 1 from komisio_private.storefront_ai_attempts where tenant_id=p_tenant and created_at>clock_timestamp()-interval '20 seconds')
    or (select count(*) from komisio_private.storefront_ai_attempts where tenant_id=p_tenant and created_at>clock_timestamp()-interval '24 hours')>=10
    then raise exception 'ASSISTANCE_LIMIT'; end if;
 insert into komisio_private.storefront_ai_attempts(id,tenant_id,item_id,actor_id,selection,model,own_key,policy_id)
   values(p_request,p_tenant,p_item,actor,p_selection,p_model,p_own,(pol->>'id')::uuid);
 return true;
end $$;

-- A pause must not strand the cost of a call that already left the server.
create function public.storefront_suggestion_finish(p_tenant uuid,p_request uuid,p_success boolean,p_input integer,p_output integer)
 returns boolean language plpgsql security definer set search_path='' as $$
declare actor uuid:=komisio_private.require_identity(); hold public.ai_credit_events;
begin
 perform komisio_private.require_seller_ai_server();
 perform 1 from public.tenants where id=p_tenant for update;
 if not exists(select 1 from komisio_private.storefront_ai_attempts where tenant_id=p_tenant and id=p_request and actor_id=actor)
   then raise exception 'FORBIDDEN'; end if;
 if (p_success is not null and p_input between 0 and 10000000 and p_output between 0 and 10000000
     and (not p_success or p_input>0)) is not true then raise exception 'INVALID_INPUT'; end if;
 insert into komisio_private.storefront_ai_receipts(id,success) values(p_request,p_success) on conflict do nothing;
 if not found then return false; end if;
 select * into hold from public.ai_credit_events where tenant_id=p_tenant and reference='storefront:'||p_request and kind='reserved';
 if found then
  insert into public.ai_credit_events(tenant_id,kind,amount_ore,funded_by,period,reference,model,input_tokens,output_tokens,recorded_by)
    values(p_tenant,'settled',-hold.amount_ore-komisio_private.ai_cost_ore(p_input,p_output),
      hold.funded_by,hold.period,hold.reference,hold.model,p_input,p_output,actor);
 end if;
 return true;
end $$;
revoke all on function public.storefront_suggestion_request(uuid,uuid,uuid,jsonb,text,boolean,boolean),
 public.storefront_suggestion_finish(uuid,uuid,boolean,integer,integer) from public,anon;
grant execute on function public.storefront_suggestion_request(uuid,uuid,uuid,jsonb,text,boolean,boolean),
 public.storefront_suggestion_finish(uuid,uuid,boolean,integer,integer) to authenticated;
notify pgrst,'reload schema';
