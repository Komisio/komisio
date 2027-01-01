-- Inspect every successful association while holding the same tenant lock
-- as the original command. Reject a return to a previously used link too.
alter function public.shopify_listing_step(uuid,uuid,jsonb,integer,jsonb) set schema komisio_private;
revoke all on function komisio_private.shopify_listing_step(uuid,uuid,jsonb,integer,jsonb) from public,anon,authenticated;
create function public.shopify_listing_step(p_tenant uuid,p_item uuid,p_binding jsonb,p_expected int,p_receipt jsonb)
 returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 result:=komisio_private.shopify_listing_step(p_tenant,p_item,p_binding,p_expected,p_receipt);
 if exists(select from public.shopify_product_exports e join public.shopify_product_outcomes o
    on o.tenant_id=e.tenant_id and o.export_id=e.id
    where e.tenant_id=p_tenant and e.item_id=p_item and o.status='synced'
      and (e.shop_domain is distinct from result#>>'{binding,shop}'
        or o.product_gid is distinct from result#>>'{binding,product}'
        or o.variant_gid is distinct from result#>>'{binding,variant}'))
  then raise exception 'SHOPIFY_LISTING_UNVERIFIED'; end if;
 return result;
end $$;
revoke all on function public.shopify_listing_step(uuid,uuid,jsonb,integer,jsonb) from public,anon;
grant execute on function public.shopify_listing_step(uuid,uuid,jsonb,integer,jsonb) to authenticated;
notify pgrst,'reload schema';
