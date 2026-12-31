-- A tenant has one Shopify connection. The latest operator event is its fence.
-- Reconnecting cannot silently lift a pause or move a write grant to a new shop.
alter table public.shopify_connections add column installation_id uuid not null default gen_random_uuid();
create table komisio_private.shopify_controls (
 seq bigint generated always as identity primary key,
 tenant_id uuid not null references public.tenants(id),
 action text not null check(action in ('pause','reconcile','resume','enable','disable')),
 write_connection uuid,
 recorded_at timestamptz not null default clock_timestamp()
);
create index shopify_control_by_store on komisio_private.shopify_controls(tenant_id,seq desc);
alter table komisio_private.shopify_controls enable row level security;
revoke all on komisio_private.shopify_controls from public,anon,authenticated;
create trigger support_read_only_guard before insert or update or delete or truncate on komisio_private.shopify_controls
 for each statement execute function komisio_private.guard_support_write();
create trigger immutable before update or delete or truncate on komisio_private.shopify_controls
 for each statement execute function komisio_private.preserve_shopify();

-- SECURITY INVOKER. Only a trusted database operator can attest reconciliation.
create function komisio_private.control_shopify(p_tenant uuid,p_expected bigint,p_action text)
returns bigint language plpgsql set search_path='' as $$
declare prev komisio_private.shopify_controls; stamp uuid; result bigint;
begin
 perform 1 from public.tenants where id=p_tenant for update;
 if not found then raise exception 'TENANT_NOT_FOUND'; end if;
 select * into prev from komisio_private.shopify_controls where tenant_id=p_tenant order by seq desc limit 1;
 if coalesce(prev.seq,0) is distinct from p_expected then raise exception 'SHOPIFY_CONTROL_CHANGED'; end if;
 stamp:=prev.write_connection;
 if p_action='pause' then
   null; -- A repeated pause also invalidates a previous reconciliation.
 elsif p_action='reconcile' then
   if prev.action is distinct from 'pause' then raise exception 'SHOPIFY_NOT_PAUSED'; end if;
 elsif p_action='resume' then
   if prev.action is distinct from 'reconcile' then raise exception 'SHOPIFY_RECONCILE_FIRST'; end if;
 elsif prev.action in ('pause','reconcile') then raise exception 'SHOPIFY_PAUSED';
 elsif p_action='enable' then
   if not exists(select 1 from komisio_private.shopify_media_pilots where tenant_id=p_tenant)
     then raise exception 'SHOPIFY_APPROVAL_DISABLED'; end if;
   select installation_id into strict stamp from public.shopify_connections where tenant_id=p_tenant;
 elsif p_action='disable' then stamp:=null;
 else raise exception 'INVALID_INPUT';
 end if;
 insert into komisio_private.shopify_controls(tenant_id,action,write_connection)
 values(p_tenant,p_action,stamp) returning seq into result;
 return result;
end $$;
revoke all on function komisio_private.control_shopify(uuid,bigint,text) from public,anon,authenticated;

create function komisio_private.shopify_gate(p_tenant uuid) returns jsonb
language plpgsql stable set search_path='' as $$
declare last_event komisio_private.shopify_controls;
begin
 select * into last_event from komisio_private.shopify_controls where tenant_id=p_tenant order by seq desc limit 1;
 if last_event.action in ('pause','reconcile') then raise exception 'SHOPIFY_PAUSED'; end if;
 if last_event.write_connection is not null and not exists(
   select 1 from public.shopify_connections c join komisio_private.shopify_media_pilots p using(tenant_id)
    where c.tenant_id=p_tenant and c.installation_id=last_event.write_connection)
 then raise exception 'SHOPIFY_CONNECTION_CHANGED'; end if;
 return jsonb_build_object('control',coalesce(last_event.seq,0)::text,'reviewed',last_event.write_connection is not null);
end $$;
revoke all on function komisio_private.shopify_gate(uuid) from public,anon,authenticated;

-- Keep the earlier authorization and encrypted credential response intact.
alter function public.read_shopify_connection(uuid) set schema komisio_private;
revoke all on function komisio_private.read_shopify_connection(uuid) from public,anon,authenticated;
create function public.read_shopify_connection(p_tenant uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare credentials jsonb;
begin
 credentials:=komisio_private.read_shopify_connection(p_tenant);
 return credentials || komisio_private.shopify_gate(p_tenant);
end $$;
revoke all on function public.read_shopify_connection(uuid) from public,anon;
grant execute on function public.read_shopify_connection(uuid) to authenticated;

-- An in-flight pull or POS import may have left before the pause. Serialize its
-- local insert with the operator command. Keep recording outcomes and history.
create function komisio_private.require_shopify_running() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 perform 1 from public.tenants where id=new.tenant_id for update;
 perform komisio_private.shopify_gate(new.tenant_id);
 return new;
end $$;
revoke all on function komisio_private.require_shopify_running() from public,anon,authenticated;
create trigger shopify_running before insert on public.shopify_product_exports
 for each row execute function komisio_private.require_shopify_running();
create trigger shopify_running before insert on public.shopify_order_pulls
 for each row execute function komisio_private.require_shopify_running();
create trigger shopify_running before insert on public.pos_product_links
 for each row when (new.provider='shopify') execute function komisio_private.require_shopify_running();
