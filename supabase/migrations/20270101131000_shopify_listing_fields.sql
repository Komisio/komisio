-- One explicitly chosen language targets the shop's primary listing.
alter table komisio_private.storefront_pilots add column listing_language text
 check(listing_language in ('sv','de','en','dk','no','fi','es','it'));
create or replace function public.storefront_draft(p_tenant uuid,p_item uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select komisio_private.storefront_draft(p_tenant,p_item) || jsonb_build_object('activation',p.activation)
   || case when p.suggestions then '{"suggestions":true}'::jsonb else '{}'::jsonb end
   || case when p.listing_language is not null then jsonb_build_object('listingLanguage',p.listing_language) else '{}'::jsonb end
 from komisio_private.storefront_pilots p where p.tenant_id=p_tenant
$$;

create table komisio_private.shopify_listing_events (
 tenant_id uuid not null,
 item_id uuid not null,
 step integer not null check(step>0),
 product_gid text not null,
 actor_id uuid not null,
 receipt jsonb not null,
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,item_id,step),
 foreign key(tenant_id,item_id) references public.items(tenant_id,id)
);
alter table komisio_private.shopify_listing_events enable row level security;
revoke all on komisio_private.shopify_listing_events from public,anon,authenticated,service_role;
create trigger support_read_only_guard before insert or update or delete or truncate on komisio_private.shopify_listing_events
 for each statement execute function komisio_private.guard_support_write();
create trigger immutable before update or delete or truncate on komisio_private.shopify_listing_events
 for each statement execute function komisio_private.preserve_shopify();

-- Never take product identity, permissions, language or a connection from a browser.
create function public.shopify_listing_step(p_tenant uuid,p_item uuid,p_binding jsonb,p_expected int,p_receipt jsonb)
 returns jsonb language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=komisio_private.require_identity();
 c jsonb; draft jsonb; link record; binding jsonb;
 prev komisio_private.shopify_listing_events; n integer; reconciled boolean;
begin
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then raise exception 'FORBIDDEN'; end if;
 perform 1 from public.tenants where id=p_tenant for update;
 perform 1 from komisio_private.storefront_pilots where tenant_id=p_tenant for share;
 draft:=public.storefront_draft(p_tenant,p_item);
 if draft->>'listingLanguage' is null or draft->>'version'='0' then raise exception 'SHOPIFY_LISTING_DISABLED'; end if;
 c:=public.read_shopify_connection(p_tenant);
 if c->>'reviewed' is distinct from 'true' then raise exception 'SHOPIFY_LISTING_DISABLED'; end if;
 select e.id,e.sku,o.product_gid,o.variant_gid,d.step,d.receipt into link
 from public.shopify_product_exports e join public.shopify_product_outcomes o on e.tenant_id=o.tenant_id and e.id=o.export_id
 left join lateral (select step,receipt from komisio_private.shopify_draft_events
    where tenant_id=e.tenant_id and item_id=e.item_id and export_id=e.id order by step desc limit 1) d on true
 where e.tenant_id=p_tenant and e.item_id=p_item and e.shop_domain=c->>'shopDomain' and o.status='synced'
 order by o.seq desc limit 1;
 if not found or link.step is null then raise exception 'SHOPIFY_LISTING_UNVERIFIED'; end if;
 binding:=jsonb_build_object('actor',actor,'activation',draft->'activation','version',draft->'version','language',draft->'listingLanguage',
  'gallery',draft->'galleryRevision','revision',c->'revision','control',c->'control','shop',c->'shopDomain','exportId',link.id,
  'product',link.product_gid,'variant',link.variant_gid,'sku',link.sku);
 select * into prev from komisio_private.shopify_listing_events where tenant_id=p_tenant and item_id=p_item order by step desc limit 1;
 n:=coalesce(prev.step,0);
 if n>0 and prev.product_gid<>link.product_gid then raise exception 'SHOPIFY_LISTING_UNVERIFIED'; end if;
 if (p_binding is not null or p_expected is not null or p_receipt is not null)
    and (p_binding is distinct from binding or p_expected is distinct from n) then raise exception 'SHOPIFY_LISTING_CHANGED'; end if;
 if p_receipt is not null then
  if jsonb_typeof(p_receipt)<>'object' or not(p_receipt ?& array['iv','tag','data'])
     or p_receipt-array['iv','tag','data']<>'{}'::jsonb or octet_length(p_receipt::text)>65536
     or exists(select from jsonb_each(p_receipt) j where jsonb_typeof(j.value)<>'string')
     then raise exception 'INVALID_INPUT'; end if;
  n:=n+1;
  insert into komisio_private.shopify_listing_events(tenant_id,item_id,step,product_gid,actor_id,receipt)
   values(p_tenant,p_item,n,link.product_gid,actor,p_receipt) returning * into prev;
 end if;
 select exists(select 1 from komisio_private.shopify_controls where tenant_id=p_tenant
   and seq=(c->>'control')::bigint and action='resume' and recorded_at>prev.recorded_at) into reconciled;
 return jsonb_build_object('binding',binding,'step',n,'receipt',prev.receipt,'reconciled',reconciled,
  'proof',jsonb_build_object('step',link.step,'receipt',link.receipt));
end $$;
revoke all on function public.shopify_listing_step(uuid,uuid,jsonb,integer,jsonb) from public,anon;
grant execute on function public.shopify_listing_step(uuid,uuid,jsonb,integer,jsonb) to authenticated;
notify pgrst,'reload schema';
