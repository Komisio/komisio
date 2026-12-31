-- Shopify integration provenance only. No change to the live single-image adapter.
-- Only operators opt in. A preview or an existing connection grants no approval.
create table komisio_private.shopify_media_pilots (
  tenant_id uuid primary key references public.tenants(id)
);
create table komisio_private.shopify_media_origins (
  intent_id uuid primary key references public.shopify_product_images(id),
  tenant_id uuid not null,
  item_id uuid not null,
  shop_domain text not null,
  product_gid text not null,
  media_gid text not null,
  photo_id uuid not null,
  unique (tenant_id,shop_domain,media_gid),
  foreign key (tenant_id,item_id) references public.items(tenant_id,id)
);
create table komisio_private.shopify_media_versions (
  tenant_id uuid not null,
  item_id uuid not null,
  shop_domain text not null,
  version integer not null check(version>0),
  request_id uuid not null,
  binding jsonb not null,
  images jsonb not null check(jsonb_typeof(images)='array' and jsonb_array_length(images) between 1 and 20),
  approved_by uuid not null references auth.users(id),
  approved_at timestamptz not null default now(),
  primary key (tenant_id,item_id,shop_domain,version),
  unique (tenant_id,request_id),
  foreign key (tenant_id,item_id) references public.items(tenant_id,id)
);
do $$
declare t text;
begin
  foreach t in array array['shopify_media_pilots','shopify_media_origins','shopify_media_versions'] loop
    execute format('alter table komisio_private.%I enable row level security',t);
    execute format('revoke all on komisio_private.%I from public,anon,authenticated',t);
    execute format('create trigger support_read_only_guard before insert or update or delete or truncate on komisio_private.%I for each statement execute function komisio_private.guard_support_write()',t);
    if t <> 'shopify_media_pilots' then
      execute format('create trigger immutable before update or delete on komisio_private.%I for each row execute function komisio_private.preserve_shopify()',t);
    end if;
  end loop;
end $$;

-- Historical evidence must identify one source, shop, product and media ID.
-- Missing, duplicate or contradictory evidence remains unclaimed for review.
create function komisio_private.import_shopify_media() returns void
language sql security definer set search_path='' as $$
  insert into komisio_private.shopify_media_origins(intent_id,tenant_id,item_id,shop_domain,product_gid,media_gid,photo_id)
  select i.id,i.tenant_id,i.item_id,c.shop_domain,i.product_gid,i.media_gid,source.id::uuid
  from public.shopify_product_images i
  join public.shopify_connections c on c.tenant_id=i.tenant_id
  cross join lateral (
    select min(x->>'id') as id
    from jsonb_array_elements(komisio_private.item_photo_snapshot(i.tenant_id,i.item_id)->'photos') x
    where x->>'bucket'=i.source_bucket and x->>'path'=i.source_reference
    having count(*)=1
  ) source
  where source.id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    and i.media_gid ~ '^gid://shopify/MediaImage/[1-9][0-9]*$'
    and i.product_gid ~ '^gid://shopify/Product/[1-9][0-9]*$'
    and i.error_code is null and split_part(i.source_reference,'/',1)=i.tenant_id::text
    and not exists(select 1 from public.shopify_product_images other
      where other.tenant_id=i.tenant_id and other.media_gid=i.media_gid and other.id<>i.id)
    and (select bool_and(e.shop_domain=c.shop_domain and o.product_gid=i.product_gid)
      from public.shopify_product_exports e join public.shopify_product_outcomes o
        on o.tenant_id=e.tenant_id and o.export_id=e.id
      where e.tenant_id=i.tenant_id and e.item_id=i.item_id and o.status='synced')
  on conflict do nothing
$$;
revoke all on function komisio_private.import_shopify_media() from public,anon,authenticated;
select komisio_private.import_shopify_media();

-- Compare this entire context again under the tenant lock when approving.
-- Revision tokens are decimal strings so a bigint never loses precision.
create function public.shopify_media_state(p_tenant uuid,p_item uuid) returns jsonb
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
  snapshot:=komisio_private.item_photo_snapshot(p_tenant,p_item);
  select o.product_gid into product
    from public.shopify_product_exports e join public.shopify_product_outcomes o
      on o.tenant_id=e.tenant_id and o.export_id=e.id
    where e.tenant_id=p_tenant and e.item_id=p_item and e.shop_domain=c.shop_domain and o.status='synced'
    order by o.seq desc limit 1;
  if product is not null and product !~ '^gid://shopify/Product/[1-9][0-9]*$'
    then raise exception 'SHOPIFY_MEDIA_REVIEW'; end if;

  select * into source from public.shopify_product_images where tenant_id=p_tenant and item_id=p_item;
  if found then
    legacy:='{"status":"review"}';
    select * into origin from komisio_private.shopify_media_origins
      where intent_id=source.id and tenant_id=p_tenant and item_id=p_item and shop_domain=c.shop_domain
        and product_gid=product and media_gid=source.media_gid;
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

-- Callers can supply only ordered source IDs and bounded derivative fingerprints.
-- Never accept a path, remote ID, unreviewed content or role from a caller.
create function public.approve_shopify_media(
  p_tenant uuid,p_item uuid,p_request uuid,p_expected jsonb,p_images jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=komisio_private.require_identity();
  state jsonb;
  binding jsonb;
  snapshot jsonb;
  entry jsonb;
  derivative jsonb;
  links jsonb:='[]';
  seen text[]:='{}';
  photo text;
  media text;
  shop text;
  prior komisio_private.shopify_media_versions;
begin
  if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin')
    then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  perform 1 from public.tenants where id=p_tenant for update;
  state:=public.shopify_media_state(p_tenant,p_item);
  binding:=state->'context';
  if binding#>>'{legacy,status}'='review' then raise exception 'SHOPIFY_MEDIA_REVIEW'; end if;
  if p_request is null or jsonb_typeof(p_images) is distinct from 'array'
    or jsonb_typeof(p_expected) is distinct from 'object' then raise exception 'INVALID_INPUT'; end if;
  if jsonb_array_length(p_images) not between 1 and 20 or octet_length(p_images::text)>8192
    then raise exception 'INVALID_INPUT'; end if;
  select * into prior from komisio_private.shopify_media_versions where tenant_id=p_tenant and request_id=p_request;
  if found then
    if prior.item_id<>p_item or prior.approved_by<>actor or prior.binding<>p_expected
      or (select jsonb_agg(x-'mediaGid' order by n) from jsonb_array_elements(prior.images) with ordinality as a(x,n))<>p_images
      then raise exception 'REQUEST_CONFLICT'; end if;
    if state#>>'{approved,requestId}' is distinct from p_request::text then raise exception 'SHOPIFY_MEDIA_CHANGED'; end if;
    return state;
  end if;
  if p_expected is distinct from binding then raise exception 'SHOPIFY_MEDIA_CHANGED'; end if;
  snapshot:=komisio_private.item_photo_snapshot(p_tenant,p_item);
  for entry in select value from jsonb_array_elements(p_images) loop
    derivative:=entry->'derivative';
    photo:=entry->>'photoId';
    if jsonb_typeof(entry) is distinct from 'object' or jsonb_typeof(derivative) is distinct from 'object'
      then raise exception 'INVALID_INPUT'; end if;
    if entry-array['photoId','derivative']<>'{}'::jsonb or derivative-array['format','bytes','sha256']<>'{}'::jsonb
      or jsonb_typeof(entry->'photoId') is distinct from 'string' or photo=any(seen)
      or derivative->>'format' is distinct from 'jpeg-v1'
      or jsonb_typeof(derivative->'bytes') is distinct from 'number'
      or (derivative->>'bytes')!~'^[1-9][0-9]{0,6}$'
      or jsonb_typeof(derivative->'sha256') is distinct from 'string'
      or (derivative->>'sha256')!~'^[0-9a-f]{64}$' then raise exception 'INVALID_INPUT'; end if;
    if (derivative->>'bytes')::integer not between 12 and 1048576 then raise exception 'INVALID_INPUT'; end if;
    if (select count(*) from jsonb_array_elements(snapshot->'photos') x
        join storage.objects o on o.bucket_id=x->>'bucket' and o.name=x->>'path'
        where x->>'id'=photo and x->>'bucket' in ('item-photos','reception-photos')
          and split_part(x->>'path','/',1)=p_tenant::text)<>1 then raise exception 'PHOTO_NOT_FOUND'; end if;
    seen:=array_append(seen,photo);
    media:=case when binding#>>'{legacy,photoId}'=photo then binding#>>'{legacy,mediaGid}' end;
    links:=links||jsonb_build_array(entry||jsonb_build_object('mediaGid',media));
  end loop;
  select shop_domain into strict shop from public.shopify_connections where tenant_id=p_tenant;
  insert into komisio_private.shopify_media_versions(tenant_id,item_id,shop_domain,version,request_id,binding,images,approved_by)
  values(p_tenant,p_item,shop,(binding->>'version')::integer+1,p_request,binding,links,actor);
  return public.shopify_media_state(p_tenant,p_item);
end $$;
revoke all on function public.approve_shopify_media(uuid,uuid,uuid,jsonb,jsonb) from public,anon;
grant execute on function public.approve_shopify_media(uuid,uuid,uuid,jsonb,jsonb) to authenticated;
