-- Published media is a separate operator opt-in, independent of draft publication.
create table komisio_private.shopify_published_pilots (
  tenant_id uuid primary key references public.tenants(id)
);
create table komisio_private.shopify_published_events (
  tenant_id uuid not null,
  item_id uuid not null,
  product_gid text not null,
  step integer not null check (step>0),
  approval_id uuid not null,
  receipt jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key (tenant_id,item_id,step),
  foreign key (tenant_id,item_id) references public.items(tenant_id,id)
);
do $$
declare t text;
begin
  foreach t in array array['shopify_published_pilots','shopify_published_events'] loop
    execute format('alter table komisio_private.%I enable row level security',t);
    execute format('revoke all on komisio_private.%I from public,anon,authenticated',t);
    execute format('create trigger support_read_only_guard before insert or update or delete or truncate on komisio_private.%I for each statement execute function komisio_private.guard_support_write()',t);
  end loop;
end $$;
create trigger immutable before update or delete or truncate on komisio_private.shopify_published_events
 for each statement execute function komisio_private.preserve_shopify();

-- An initial read returns the current control for a subsequent token reservation.
-- Every dispatch checks this exact control, approval and step under the tenant lock.
create function public.shopify_published_step(p_tenant uuid,p_item uuid,p_product text,p_control text,
 p_revision text,p_approval uuid,p_expected integer,p_receipt jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 prev komisio_private.shopify_published_events;
 media jsonb;
 draft jsonb;
 n integer;
begin
 perform komisio_private.require_identity();
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if not exists(select from komisio_private.shopify_published_pilots where tenant_id=p_tenant for share)
   then raise exception 'SHOPIFY_MEDIA_DISABLED'; end if;
 if p_control is null and p_expected is null and p_receipt is null then
   p_control:=public.read_shopify_connection(p_tenant)->>'control';
 end if;
 perform komisio_private.require_shopify_dispatch(p_tenant,p_control,p_revision);
 if komisio_private.shopify_gate(p_tenant)->>'reviewed' is distinct from 'true'
   or komisio_private.sync_preference(p_tenant,'shopify')->>'images' is distinct from 'true'
   then raise exception 'SHOPIFY_MEDIA_DISABLED'; end if;
 media:=public.shopify_media_state(p_tenant,p_item);
 if p_product is null or p_approval is null or media#>>'{context,productGid}' is distinct from p_product
    or media#>>'{approved,requestId}' is distinct from p_approval::text
    or media#>>'{context,legacy,status}'='review' then raise exception 'SHOPIFY_MEDIA_CHANGED'; end if;

 select * into prev from komisio_private.shopify_published_events
  where tenant_id=p_tenant and item_id=p_item order by step desc limit 1;
 if found and prev.product_gid<>p_product then raise exception 'SHOPIFY_MEDIA_CHANGED'; end if;
 n:=coalesce(prev.step,0);
 if p_expected is distinct from n and (p_receipt is not null or p_expected is not null)
   then raise exception 'SHOPIFY_MEDIA_BUSY'; end if;
 if p_receipt is not null then
   if jsonb_typeof(p_receipt)<>'object' or not (p_receipt ?& array['iv','tag','data'])
      or p_receipt-array['iv','tag','data']<>'{}'::jsonb or octet_length(p_receipt::text)>65536
      or exists(select from jsonb_each(p_receipt) j where jsonb_typeof(j.value)<>'string')
     then raise exception 'INVALID_INPUT'; end if;
   n:=n+1;
   insert into komisio_private.shopify_published_events(tenant_id,item_id,product_gid,step,approval_id,receipt)
     values(p_tenant,p_item,p_product,n,p_approval,p_receipt) returning * into prev;
 elsif n=0 and p_expected is null then
   select jsonb_build_object('exportId',d.export_id,'proof',jsonb_build_object('step',d.step,'receipt',d.receipt))
     into draft from komisio_private.shopify_draft_events d
     where d.tenant_id=p_tenant and d.item_id=p_item order by d.step desc limit 1;
 end if;
 return jsonb_build_object('step',n,'receipt',prev.receipt,'draft',draft,'control',p_control);
end $$;
revoke all on function public.shopify_published_step(uuid,uuid,text,text,text,uuid,integer,jsonb) from public,anon;
grant execute on function public.shopify_published_step(uuid,uuid,text,text,text,uuid,integer,jsonb) to authenticated;
