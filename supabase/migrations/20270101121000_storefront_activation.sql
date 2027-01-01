-- Preserve existing draft history and invalidate editors across operator changes.
alter table komisio_private.storefront_pilots add column activation uuid not null default gen_random_uuid();
create function komisio_private.rotate_storefront_activation() returns trigger
language plpgsql set search_path='' as $$
begin new.activation:=gen_random_uuid(); return new; end $$;
revoke all on function komisio_private.rotate_storefront_activation() from public,anon,authenticated;
create trigger rotate_activation before update on komisio_private.storefront_pilots
 for each row execute function komisio_private.rotate_storefront_activation();

alter function public.storefront_draft(uuid,uuid) set schema komisio_private;
revoke all on function komisio_private.storefront_draft(uuid,uuid) from public,anon,authenticated;
create function public.storefront_draft(p_tenant uuid,p_item uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select komisio_private.storefront_draft(p_tenant,p_item) || jsonb_build_object('activation',p.activation)
 from komisio_private.storefront_pilots p where p.tenant_id=p_tenant
$$;
revoke all on function public.storefront_draft(uuid,uuid) from public,anon;
grant execute on function public.storefront_draft(uuid,uuid) to authenticated;

alter function public.save_storefront_draft(uuid,uuid,uuid,integer,integer,jsonb) set schema komisio_private;
revoke all on function komisio_private.save_storefront_draft(uuid,uuid,uuid,integer,integer,jsonb) from public,anon,authenticated;
create function public.save_storefront_draft(p_tenant uuid,p_item uuid,p_request uuid,p_expected integer,
 p_gallery integer,p_changes jsonb,p_activation uuid) returns integer
language plpgsql security definer set search_path='' as $$
declare active uuid;
begin
 perform komisio_private.require_identity();
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 perform 1 from public.tenants where id=p_tenant for update;
 select activation into active from komisio_private.storefront_pilots where tenant_id=p_tenant for share;
 if not found or public.storefront_draft(p_tenant,p_item) is null then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if p_activation is distinct from active then raise exception 'STOREFRONT_CHANGED'; end if;
 return komisio_private.save_storefront_draft(p_tenant,p_item,p_request,p_expected,p_gallery,p_changes);
end $$;
revoke all on function public.save_storefront_draft(uuid,uuid,uuid,integer,integer,jsonb,uuid) from public,anon;
grant execute on function public.save_storefront_draft(uuid,uuid,uuid,integer,integer,jsonb,uuid) to authenticated;
notify pgrst,'reload schema';
