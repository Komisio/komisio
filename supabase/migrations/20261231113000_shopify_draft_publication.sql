-- A journal for the reviewed writer, never an inventory or financial record.
-- Only the engine can interpret a receipt, sealed for this export and step.
create table komisio_private.shopify_draft_events(
 tenant_id uuid not null,
 item_id uuid not null,
 export_id uuid not null,
 approval_id uuid not null,
 step integer not null check(step>0),
 receipt jsonb not null,
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,item_id,step),
 foreign key(tenant_id,item_id) references public.items(tenant_id,id),
 foreign key(tenant_id,export_id) references public.shopify_product_exports(tenant_id,id)
);
alter table komisio_private.shopify_draft_events enable row level security;
revoke all on komisio_private.shopify_draft_events from public,anon,authenticated;
create trigger support_read_only_guard before insert or update or delete or truncate on komisio_private.shopify_draft_events
 for each statement execute function komisio_private.guard_support_write();
create trigger immutable before update or delete or truncate on komisio_private.shopify_draft_events
 for each statement execute function komisio_private.preserve_shopify();

-- Turning the pilot off must never route an unfinished draft to productSet ACTIVE.
alter function public.prepare_shopify_product(uuid,uuid) set schema komisio_private;
revoke all on function komisio_private.prepare_shopify_product(uuid,uuid) from public,anon,authenticated;
create function public.prepare_shopify_product(p_tenant uuid,p_item uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare prepared uuid;
begin
 prepared:=komisio_private.prepare_shopify_product(p_tenant,p_item);
 if (komisio_private.shopify_gate(p_tenant)->>'reviewed')='false'
   and exists(select 1 from komisio_private.shopify_draft_events d where d.tenant_id=p_tenant and d.item_id=p_item
     and not exists(select 1 from public.shopify_product_outcomes o where o.tenant_id=d.tenant_id and o.export_id=d.export_id and o.status='synced'))
 then raise exception 'SHOPIFY_DRAFT_HELD'; end if;
 return prepared;
end $$;
revoke all on function public.prepare_shopify_product(uuid,uuid) from public,anon;
grant execute on function public.prepare_shopify_product(uuid,uuid) to authenticated;

-- An initial read omits the expected step. Dispatch reads and append operations
-- compare it under the same lock as gallery, connection and approval changes.
create function public.shopify_draft_step(p_tenant uuid,p_export uuid,p_control text,p_revision text,
 p_approval uuid,p_expected integer,p_receipt jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare job public.shopify_product_exports; prev komisio_private.shopify_draft_events; media jsonb; n integer;
begin
 perform komisio_private.require_identity();
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 perform komisio_private.require_shopify_dispatch(p_tenant,p_control,p_revision);
 if komisio_private.shopify_gate(p_tenant)->>'reviewed' is distinct from 'true' then raise exception 'SHOPIFY_DRAFT_DISABLED'; end if;
 select e.* into job from public.shopify_product_exports e join public.shopify_connections c using(tenant_id,shop_domain)
   where e.tenant_id=p_tenant and e.id=p_export;
 if not found or job.product_gid is not null then raise exception 'SHOPIFY_DRAFT_HELD'; end if;
 if komisio_private.prepare_shopify_product(p_tenant,job.item_id)<>p_export
   or (job.payload->'syncSettings') is distinct from (public.shopify_sync_settings(p_tenant)->'settings')
   then raise exception 'SHOPIFY_DRAFT_HELD'; end if;
 if komisio_private.sync_preference(p_tenant,'shopify')->>'images' is distinct from 'true'
   then raise exception 'SHOPIFY_DRAFT_DISABLED'; end if;
 media:=public.shopify_media_state(p_tenant,job.item_id);
 if p_approval is null or media#>>'{approved,requestId}' is distinct from p_approval::text
    or media#>>'{context,legacy,status}' is distinct from 'none'
    or media#>>'{context,productGid}' is not null then raise exception 'SHOPIFY_MEDIA_CHANGED'; end if;
 select * into prev from komisio_private.shopify_draft_events where tenant_id=p_tenant and item_id=job.item_id order by step desc limit 1;
 if found and prev.export_id<>p_export then raise exception 'SHOPIFY_DRAFT_HELD'; end if;
 n:=coalesce(prev.step,0);
 if p_expected is distinct from n and (p_receipt is not null or p_expected is not null) then raise exception 'SHOPIFY_DRAFT_BUSY'; end if;
 if p_receipt is not null then
   if jsonb_typeof(p_receipt)<>'object' or not (p_receipt ?& array['iv','tag','data'])
      or p_receipt-array['iv','tag','data']<>'{}'::jsonb or octet_length(p_receipt::text)>16384
      or exists(select from jsonb_each(p_receipt) j where jsonb_typeof(j.value)<>'string')
     then raise exception 'INVALID_INPUT'; end if;
   n:=n+1;
   insert into komisio_private.shopify_draft_events(tenant_id,item_id,export_id,approval_id,step,receipt)
   values(p_tenant,job.item_id,p_export,p_approval,n,p_receipt) returning * into prev;
 end if;
 return jsonb_build_object('step',n,'receipt',prev.receipt);
end $$;
revoke all on function public.shopify_draft_step(uuid,uuid,text,text,uuid,integer,jsonb) from public,anon;
grant execute on function public.shopify_draft_step(uuid,uuid,text,text,uuid,integer,jsonb) to authenticated;

-- Do not downgrade a completed publication on a concurrent retry. A caller
-- can check for completion without starting another provider request.
create function public.shopify_draft_result(p_tenant uuid,p_export uuid,p_error text)
returns text language plpgsql security definer set search_path='' as $$
declare gid text;
begin
 perform komisio_private.require_identity();
 perform 1 from public.tenants where id=p_tenant for update;
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 select o.product_gid into gid from public.shopify_product_outcomes o
 where o.tenant_id=p_tenant and o.export_id=p_export and o.status='synced'
 order by o.seq desc limit 1;
 if found then
   if not exists(select 1 from komisio_private.shopify_draft_events where tenant_id=p_tenant and export_id=p_export)
     then raise exception 'SHOPIFY_DRAFT_HELD'; end if;
   return gid;
 end if;
 if p_error in ('SHOPIFY_DRAFT_HELD','SHOPIFY_DRAFT_PENDING','SHOPIFY_MEDIA_CHANGED') then
   perform public.finish_shopify_product(p_tenant,p_export,'unknown',p_error,null,null,null);
 end if;
 return null;
end $$;
revoke all on function public.shopify_draft_result(uuid,uuid,text) from public,anon;
grant execute on function public.shopify_draft_result(uuid,uuid,text) to authenticated;
