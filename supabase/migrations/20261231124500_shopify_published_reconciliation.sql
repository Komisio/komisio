-- A fresh review can retry an unchanged gallery only once an operator
-- has drained and reconciled the ambiguous request for this tenant.
create function public.shopify_published_reconciled(p_tenant uuid,p_item uuid,p_step integer) returns boolean
language plpgsql stable security definer set search_path='' as $$
begin
 perform komisio_private.require_identity();
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 return exists(select from komisio_private.shopify_published_events e
   join lateral (select * from komisio_private.shopify_controls where tenant_id=e.tenant_id order by seq desc limit 1) c on true
   where e.tenant_id=p_tenant and e.item_id=p_item and e.step=p_step
     and c.action='resume' and c.recorded_at>e.recorded_at);
end $$;
revoke all on function public.shopify_published_reconciled(uuid,uuid,integer) from public,anon;
grant execute on function public.shopify_published_reconciled(uuid,uuid,integer) to authenticated;
