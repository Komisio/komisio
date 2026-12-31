-- A caller-supplied success outcome cannot release a reviewed product
-- to the legacy writer. The application validates final sealed receipts.
create or replace function public.prepare_shopify_product(p_tenant uuid,p_item uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare prepared uuid;
begin
 prepared:=komisio_private.prepare_shopify_product(p_tenant,p_item);
 if (komisio_private.shopify_gate(p_tenant)->>'reviewed')='false'
   and exists(select from komisio_private.shopify_draft_events where tenant_id=p_tenant and item_id=p_item)
 then raise exception 'SHOPIFY_DRAFT_HELD'; end if;
 return prepared;
end $$;

create function public.shopify_draft_proof(p_tenant uuid,p_export uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 perform komisio_private.require_identity();
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 return (select jsonb_build_object('step',step,'receipt',receipt)
   from komisio_private.shopify_draft_events where tenant_id=p_tenant and export_id=p_export order by step desc limit 1);
end $$;

-- Only an explicit operator recovery more recent than the last intent
-- can release a missing ID that was not previously observed as FAILED.
create function public.shopify_draft_reconciled(p_tenant uuid,p_export uuid,p_step integer) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 perform komisio_private.require_identity();
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 return exists(select from komisio_private.shopify_draft_events d
   join lateral (select * from komisio_private.shopify_controls where tenant_id=d.tenant_id order by seq desc limit 1) c on true
   where d.tenant_id=p_tenant and d.export_id=p_export and d.step=p_step
     and c.action='resume' and c.recorded_at>d.recorded_at);
end $$;
revoke all on function public.shopify_draft_proof(uuid,uuid),public.shopify_draft_reconciled(uuid,uuid,integer) from public,anon;
grant execute on function public.shopify_draft_proof(uuid,uuid),public.shopify_draft_reconciled(uuid,uuid,integer) to authenticated;

create or replace function public.shopify_product_status(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin','staff','readonly') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 return (with latest as (
   select distinct on (item_id) * from public.shopify_product_exports where tenant_id=p_tenant order by item_id,seq desc
 ), bounded as (
   select e.*,o.status,o.error_code,o.created_at decided_at,o.product_gid remote_gid,
     d.step, d.receipt, d.step is not null and o.status is distinct from 'synced' as incomplete
   from latest e
   left join lateral (select * from public.shopify_product_outcomes where tenant_id=p_tenant and export_id=e.id order by seq desc limit 1) o on true
   left join lateral (select step,receipt from komisio_private.shopify_draft_events where tenant_id=p_tenant and item_id=e.item_id and export_id=e.id order by step desc limit 1) d on true
   order by incomplete desc,e.seq desc limit 50
 )
 select coalesce(jsonb_agg(jsonb_build_object('itemId',e.item_id,'reference',e.payload->>'reference','title',e.payload->>'title',
   'price',e.payload->>'price','exportId',e.id,'createdAt',e.created_at,'status',coalesce(e.status,'pending'),'errorCode',e.error_code,
   'productGid',coalesce(e.remote_gid,e.product_gid),'decidedAt',e.decided_at,
   'proof',case when e.step is not null and e.status='synced' then jsonb_build_object('step',e.step,'receipt',e.receipt) end,
   'imageStatus',case when e.step is not null then case when e.status='synced' then 'synced' else 'pending' end
     when img.media_gid is not null then 'synced' when img.error_code is not null then 'failed' when img.id is not null then 'pending' end)
   order by e.incomplete desc,e.seq desc),'[]'::jsonb)
 from bounded e left join public.shopify_product_images img on img.tenant_id=p_tenant and img.item_id=e.item_id);
end $$;
