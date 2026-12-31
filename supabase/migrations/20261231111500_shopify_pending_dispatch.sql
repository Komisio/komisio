-- Carry the original reservation fence to the first token read.
create or replace function public.prepare_shopify_automatic_pull(p_tenant uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare actor uuid:=komisio_private.require_identity(); run_id uuid; mark text; gate jsonb; rev text;
begin
 perform 1 from public.tenants where id=p_tenant for update;
 if not coalesce(komisio_private.automation_allowed(p_tenant,'shopify_pull'),false) then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if not exists(select 1 from public.shopify_connections where tenant_id=p_tenant) then raise exception 'SHOPIFY_NOT_CONNECTED'; end if;
 if (select action from komisio_private.shopify_controls where tenant_id=p_tenant order by seq desc limit 1) in ('pause','reconcile') then return null; end if;
 gate:=komisio_private.shopify_gate(p_tenant);
 select revision::text into strict rev from public.shopify_connections where tenant_id=p_tenant;
 run_id:=md5('shopify-cron:'||p_tenant::text||':'||floor(extract(epoch from clock_timestamp())/900)::text)::uuid;
 if exists(select 1 from public.access_events where tenant_id=p_tenant and action='shopify.automatic_started' and target_id=run_id) then return null; end if;
 mark:=komisio_private.shopify_watermark(p_tenant);
 perform komisio_private.record_access(p_tenant,'shopify.automatic_started',run_id,jsonb_build_object('cursor',mark));
 return jsonb_build_object('id',run_id,'cursor',mark,'control',gate->>'control','revision',rev);
end $$;

create trigger shopify_running before insert on public.shopify_product_images
 for each row execute function komisio_private.require_shopify_running();

-- Check a delayed commit under the same tenant lock as the command. Keep
-- existing signatures for callers with no queued provider response.
create function komisio_private.require_shopify_dispatch(p_tenant uuid,p_control text,p_revision text)
returns void language plpgsql set search_path='' as $$
declare current_connection jsonb;
begin
 perform 1 from public.tenants where id=p_tenant for update;
 current_connection:=public.read_shopify_connection(p_tenant);
 if current_connection is null or current_connection->>'control' is distinct from p_control
   or current_connection->>'revision' is distinct from p_revision then raise exception 'SHOPIFY_CONNECTION_CHANGED'; end if;
end $$;
revoke all on function komisio_private.require_shopify_dispatch(uuid,text,text) from public,anon,authenticated;

create function public.record_shopify_order_page(p_tenant uuid,p_id uuid,p_before text,p_after text,p_orders jsonb,p_accept_test boolean,p_control text,p_revision text)
returns uuid language plpgsql security definer set search_path='' as $$
begin
 perform komisio_private.require_shopify_dispatch(p_tenant,p_control,p_revision);
 return public.record_shopify_order_page(p_tenant,p_id,p_before,p_after,p_orders,p_accept_test);
end $$;

create function public.commit_pos_import(p_tenant uuid,p_request uuid,p_provider text,p_account text,p_product jsonb,p_mode text,p_item uuid,p_seller uuid,p_context text,p_received boolean,p_control text,p_revision text)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if p_provider is distinct from 'shopify' then raise exception 'INVALID_INPUT'; end if;
 perform komisio_private.require_shopify_dispatch(p_tenant,p_control,p_revision);
 return public.commit_pos_import(p_tenant,p_request,p_provider,p_account,p_product,p_mode,p_item,p_seller,p_context,p_received);
end $$;

create function public.prepare_shopify_sync_image(p_tenant uuid,p_id uuid,p_item uuid,p_control text,p_revision text)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
 perform komisio_private.require_shopify_dispatch(p_tenant,p_control,p_revision);
 return public.prepare_shopify_sync_image(p_tenant,p_id,p_item);
end $$;
revoke all on function public.record_shopify_order_page(uuid,uuid,text,text,jsonb,boolean,text,text),
 public.commit_pos_import(uuid,uuid,text,text,jsonb,text,uuid,uuid,text,boolean,text,text),
 public.prepare_shopify_sync_image(uuid,uuid,uuid,text,text) from public,anon;
grant execute on function public.record_shopify_order_page(uuid,uuid,text,text,jsonb,boolean,text,text),
 public.commit_pos_import(uuid,uuid,text,text,jsonb,text,uuid,uuid,text,boolean,text,text),
 public.prepare_shopify_sync_image(uuid,uuid,uuid,text,text) to authenticated;
