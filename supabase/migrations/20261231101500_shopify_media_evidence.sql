-- Single-image receipts contain caller-provided identifiers. Preserve them as
-- candidates, with a separate immutable attestation by a trusted operator.
drop function komisio_private.import_shopify_media();
create table komisio_private.shopify_media_attestations (
  intent_id uuid primary key references komisio_private.shopify_media_origins(intent_id),
  connection_revision bigint not null,
  confirmed_at timestamptz not null default now(),
  confirmed_by name not null default session_user
);
alter table komisio_private.shopify_media_attestations enable row level security;
revoke all on komisio_private.shopify_media_attestations from public,anon,authenticated;
create trigger immutable before update or delete on komisio_private.shopify_media_attestations
  for each row execute function komisio_private.preserve_shopify();
create trigger support_read_only_guard before insert or update or delete or truncate on komisio_private.shopify_media_attestations
  for each statement execute function komisio_private.guard_support_write();

create function komisio_private.confirm_shopify_media_origin(
  p_tenant uuid,p_intent uuid,p_revision bigint,p_shop text,p_product text,p_media text,p_photo uuid
) returns void language plpgsql security invoker set search_path='' as $$
declare src public.shopify_product_images;
begin
  perform 1 from public.tenants where id=p_tenant for update;
  select i.* into src from public.shopify_product_images i join public.shopify_connections c on c.tenant_id=i.tenant_id
  where i.tenant_id=p_tenant and i.id=p_intent and c.shop_domain=p_shop and c.revision=p_revision
    and i.media_gid=p_media and p_media ~ '^gid://shopify/MediaImage/[1-9][0-9]*$'
    and i.product_gid=p_product and p_product ~ '^gid://shopify/Product/[1-9][0-9]*$'
    and i.error_code is null and split_part(i.source_reference,'/',1)=p_tenant::text;
  if not found or p_photo is null
    or exists(select 1 from public.pos_product_links where tenant_id=p_tenant and item_id=src.item_id and provider='shopify')
    or exists(select 1 from public.shopify_product_images where tenant_id=p_tenant and media_gid=p_media and id<>p_intent)
    or (select bool_and(e.shop_domain=p_shop and o.product_gid=p_product)
        from public.shopify_product_exports e join public.shopify_product_outcomes o
          on o.tenant_id=e.tenant_id and o.export_id=e.id
        where e.tenant_id=p_tenant and e.item_id=src.item_id and o.status='synced') is not true
    or (select count(*)=1 and bool_and(x->>'id'=p_photo::text)
        from jsonb_array_elements(komisio_private.item_photo_snapshot(p_tenant,src.item_id)->'photos') x
        where x->>'bucket'=src.source_bucket and x->>'path'=src.source_reference) is not true
    then raise exception 'SHOPIFY_MEDIA_REVIEW'; end if;
  insert into komisio_private.shopify_media_origins(intent_id,tenant_id,item_id,shop_domain,product_gid,media_gid,photo_id)
  values(p_intent,p_tenant,src.item_id,p_shop,p_product,p_media,p_photo) on conflict do nothing;
  if not exists(select 1 from komisio_private.shopify_media_origins
    where intent_id=p_intent and tenant_id=p_tenant and item_id=src.item_id and shop_domain=p_shop
      and product_gid=p_product and media_gid=p_media and photo_id=p_photo)
    then raise exception 'SHOPIFY_MEDIA_REVIEW'; end if;
  insert into komisio_private.shopify_media_attestations(intent_id,connection_revision)
  values(p_intent,p_revision) on conflict do nothing;
end $$;
revoke all on function komisio_private.confirm_shopify_media_origin(uuid,uuid,bigint,text,text,text,uuid) from public,anon,authenticated;

create or replace function public.shopify_media_state(p_tenant uuid,p_item uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  c public.shopify_connections;
  v komisio_private.shopify_media_versions;
  origin komisio_private.shopify_media_origins;
  source public.shopify_product_images;
  snapshot jsonb;
  product text;
  legacy jsonb := '{"status":"none"}';
  binding jsonb;
  approved jsonb;
begin
  perform komisio_private.require_identity();
  if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin')
    or not exists(select 1 from komisio_private.shopify_media_pilots where tenant_id=p_tenant)
    then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  if not exists(select 1 from public.items where tenant_id=p_tenant and id=p_item)
    then raise exception 'ITEM_NOT_FOUND'; end if;
  select * into c from public.shopify_connections where tenant_id=p_tenant;
  if not found then raise exception 'SHOPIFY_NOT_CONNECTED'; end if;
  if exists(select 1 from public.pos_product_links where tenant_id=p_tenant and item_id=p_item and provider='shopify')
    then raise exception 'POS_SOURCE_MANAGED'; end if;
  snapshot:=komisio_private.item_photo_snapshot(p_tenant,p_item);
  select o.product_gid into product
    from public.shopify_product_exports e join public.shopify_product_outcomes o
      on o.tenant_id=e.tenant_id and o.export_id=e.id
    where e.tenant_id=p_tenant and e.item_id=p_item and e.shop_domain=c.shop_domain and o.status='synced'
    order by o.seq desc limit 1;
  if exists(select 1 from public.shopify_product_exports e join public.shopify_product_outcomes o
    on o.tenant_id=e.tenant_id and o.export_id=e.id where e.tenant_id=p_tenant and e.item_id=p_item
    and o.status='synced' and (e.shop_domain<>c.shop_domain or o.product_gid is distinct from product))
    then raise exception 'SHOPIFY_MEDIA_REVIEW'; end if;
  if product is not null and product !~ '^gid://shopify/Product/[1-9][0-9]*$'
    then raise exception 'SHOPIFY_MEDIA_REVIEW'; end if;

  select * into source from public.shopify_product_images where tenant_id=p_tenant and item_id=p_item;
  if found then
    legacy:='{"status":"review"}';
    select * into origin from komisio_private.shopify_media_origins
      where intent_id=source.id and tenant_id=p_tenant and item_id=p_item and shop_domain=c.shop_domain
        and product_gid=product and media_gid=source.media_gid
        and exists(select 1 from komisio_private.shopify_media_attestations a where a.intent_id=source.id);
    if found and exists(select 1 from jsonb_array_elements(snapshot->'photos') x
        where x->>'id'=origin.photo_id::text and x->>'bucket'=source.source_bucket and x->>'path'=source.source_reference)
      and not exists(select 1 from public.shopify_product_images i where i.tenant_id=p_tenant
        and i.media_gid=origin.media_gid and i.id<>source.id) then
      legacy:=jsonb_build_object('status','managed','photoId',origin.photo_id,'mediaGid',origin.media_gid);
    end if;
  end if;
  select * into v from komisio_private.shopify_media_versions
    where tenant_id=p_tenant and item_id=p_item and shop_domain=c.shop_domain order by version desc limit 1;
  binding:=jsonb_build_object('tenantId',p_tenant,'itemId',p_item,'version',coalesce(v.version,0),
    'connectionRevision',c.revision::text,'galleryRevision',snapshot->'revision','productGid',product,'legacy',legacy);
  if (v.binding-'version')=(binding-'version') then
    approved:=jsonb_build_object('version',v.version,'requestId',v.request_id,'images',v.images);
  end if;
  return jsonb_build_object('context',binding,'approved',approved);
end $$;
revoke all on function public.shopify_media_state(uuid,uuid) from public,anon;
grant execute on function public.shopify_media_state(uuid,uuid) to authenticated;
