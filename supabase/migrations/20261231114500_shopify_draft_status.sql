-- Report reviewed galleries through the existing product history, without
-- claiming that the legacy single-image adapter owns these files.
create or replace function public.shopify_product_status(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin','staff','readonly') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 return coalesce((select jsonb_agg(jsonb_build_object('itemId',e.item_id,'reference',e.payload->>'reference','title',e.payload->>'title','price',e.payload->>'price','exportId',e.id,'createdAt',e.created_at,
   'status',coalesce(o.status,'pending'),'errorCode',o.error_code,'productGid',coalesce(o.product_gid,e.product_gid),'decidedAt',o.created_at,
   'imageStatus',case
       when exists(select 1 from komisio_private.shopify_draft_events d
         where d.tenant_id=e.tenant_id and d.item_id=e.item_id and d.export_id=e.id)
       then case when o.status='synced' then 'synced' else 'pending' end
       when img.media_gid is not null then 'synced' when img.error_code is not null then 'failed' when img.id is not null then 'pending' end) order by e.seq desc)
  from (select distinct on (item_id) * from public.shopify_product_exports where tenant_id=p_tenant order by item_id,seq desc) e
  left join lateral (select * from public.shopify_product_outcomes o where o.tenant_id=p_tenant and o.export_id=e.id order by o.seq desc limit 1) o on true
  left join public.shopify_product_images img on img.tenant_id=p_tenant and img.item_id=e.item_id
  limit 50),'[]'::jsonb);
end $$;
