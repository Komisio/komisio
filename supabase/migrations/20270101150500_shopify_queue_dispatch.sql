-- The application must verify sealed evidence before displaying claims of
-- approval or completion. Never infer verification from a client-supplied state.
-- Stable item cursor even when approvals move between filters while a page is open.
create or replace function public.shopify_queue_page(p_tenant uuid,p_after uuid,p_filter text)
 returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=komisio_private.require_identity(); pilot komisio_private.storefront_pilots; result jsonb;
begin
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then raise exception 'FORBIDDEN'; end if;
 select * into pilot from komisio_private.storefront_pilots where tenant_id=p_tenant and queue_enabled and listing_language is not null;
 if not found then return null; end if;
 with latest as (
   select distinct on (v.item_id) v.item_id,v.version,v.documents->pilot.listing_language doc
    from komisio_private.storefront_versions v where v.tenant_id=p_tenant and (p_after is null or v.item_id>p_after)
    order by v.item_id,v.version desc
 ), rows as (
   select v.*,e.state,e.actor_id,e.step,e.receipt,
     case when e.state='running' then case when e.recorded_at < now()-interval '10 minutes' then 'uncertain' end
       when v.doc->>'title' is null or v.doc->>'description' is null then 'incomplete'
       when e.state is not null and (e.stamp->>'activation' is distinct from pilot.activation::text
          or e.stamp->>'version' is distinct from v.version::text
          or e.stamp->>'gallery' is distinct from (komisio_private.item_photo_snapshot(p_tenant,v.item_id)->>'revision')) then 'changed'
       else e.reason end as issue
   from latest v left join lateral (select * from komisio_private.shopify_queue_events
     where tenant_id=p_tenant and item_id=v.item_id order by step desc limit 1) e on true
 ), items as (
   select *,case when issue is not null then 'held' else coalesce(state,'waiting') end as status from rows
 ), page as (
   select * from items where p_filter='all' or status=p_filter order by item_id limit 21
 )
 select coalesce(jsonb_agg(jsonb_build_object('itemId',item_id,'step',coalesce(step,0),'version',version,
   'title',doc->>'title','state',status,'reason',issue,'mine',actor_id is not distinct from actor)
   || case when status in ('approved','retry','done') then jsonb_build_object('evidence',receipt,'author',actor_id)
     else '{}'::jsonb end order by item_id),'[]') into result from page;
 return result;
end $$;

-- CAS per item. No network request or batch holds a tenant lock. A lost
-- worker may only be replaced by a new comparison, never a blind replay.
create or replace function public.shopify_queue_step(p_tenant uuid,p_item uuid,p_expected integer,p_action text,
 p_stamp jsonb,p_receipt jsonb,p_reason text) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=komisio_private.require_identity(); prev komisio_private.shopify_queue_events;
 n int; stamp jsonb; draft jsonb; doc jsonb; binding jsonb; busy boolean;
begin
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then raise exception 'FORBIDDEN'; end if;
 perform 1 from public.tenants where id=p_tenant for update;
 if not exists(select from komisio_private.storefront_pilots where tenant_id=p_tenant and queue_enabled
    and listing_language is not null for share) then raise exception 'SHOPIFY_QUEUE_DISABLED'; end if;
 draft:=public.storefront_draft(p_tenant,p_item);
 if coalesce((draft->>'version')::integer,0)=0 then raise exception 'SHOPIFY_QUEUE_CHANGED'; end if;
 select * into prev from komisio_private.shopify_queue_events where tenant_id=p_tenant and item_id=p_item order by step desc limit 1;
 n:=coalesce(prev.step,0);
 if p_expected is distinct from n or p_action is null then raise exception 'SHOPIFY_QUEUE_CHANGED'; end if;
 busy:=coalesce(prev.state='running' and prev.recorded_at >= clock_timestamp()-interval '10 minutes',false);
 stamp:=case when p_action='approved' then p_stamp else prev.stamp end;
 if p_action='read' then
   return jsonb_build_object('step',n,'actor',actor,'state',prev.state,'receipt',prev.receipt,'busy',busy);
 elsif p_action='approved' then
   if busy then raise exception 'SHOPIFY_QUEUE_CHANGED'; end if;
 elsif p_action='cancelled' then
   if n=0 or prev.state not in ('approved','retry') then raise exception 'SHOPIFY_QUEUE_CHANGED'; end if;
 elsif p_action='running' then
   if prev.actor_id is distinct from actor or prev.state not in ('approved','retry') then raise exception 'SHOPIFY_QUEUE_CHANGED'; end if;
 elsif p_action not in ('check','done','retry','held') or prev.actor_id is distinct from actor or not busy then
   raise exception 'SHOPIFY_QUEUE_CHANGED';
 end if;
 if p_action in ('approved','check','done') then
   doc:=draft->'documents'->(draft->>'listingLanguage');
   if doc->>'title' is null or doc->>'description' is null or stamp->'activation' is distinct from draft->'activation'
     or stamp->'version' is distinct from draft->'version' or stamp->'language' is distinct from draft->'listingLanguage'
     or stamp->'gallery' is distinct from draft->'galleryRevision' or stamp->>'mediaStep' is null
     or stamp-array['activation','version','language','gallery','mediaStep','approvalId']<>'{}'::jsonb
     or octet_length(stamp::text)>512 then raise exception 'SHOPIFY_QUEUE_CHANGED'; end if;
   binding:=public.shopify_listing_step(p_tenant,p_item,null,null,null)->'binding';
   perform public.shopify_published_step(p_tenant,p_item,binding->>'product',binding->>'control',binding->>'revision',
     (stamp->>'approvalId')::uuid,(stamp->>'mediaStep')::int,null);
 end if;
 if p_action<>'check' then
   if p_action in ('approved','running','retry','done') then
     if p_receipt is null or jsonb_typeof(p_receipt)<>'object' or not(p_receipt ?& array['iv','tag','data'])
       or p_receipt-array['iv','tag','data']<>'{}'::jsonb or octet_length(p_receipt::text)>8192
       or exists(select from jsonb_each(p_receipt) j where jsonb_typeof(j.value)<>'string')
       then raise exception 'INVALID_INPUT'; end if;
   elsif p_receipt is not null then raise exception 'INVALID_INPUT'; end if;
   if (p_action='held')<>(p_reason is not null) then raise exception 'INVALID_INPUT'; end if;
   n:=n+1;
   insert into komisio_private.shopify_queue_events(tenant_id,item_id,step,actor_id,state,reason,stamp,receipt)
    values(p_tenant,p_item,n,actor,p_action,p_reason,stamp,p_receipt);
 end if;
 return jsonb_build_object('step',n);
end $$;

-- Keep the queue claim and image selection locked through the listing CAS.
create function public.shopify_queue_intent(p_tenant uuid,p_item uuid,p_binding jsonb,p_expected int,p_receipt jsonb,p_queue int)
 returns jsonb language plpgsql security definer set search_path='' as $$
begin
 if p_receipt is null or p_expected is null or p_binding is null then raise exception 'INVALID_INPUT'; end if;
 perform public.shopify_queue_step(p_tenant,p_item,p_queue,'check',null,null,null);
 return public.shopify_listing_step(p_tenant,p_item,p_binding,p_expected,p_receipt);
end $$;
revoke all on function public.shopify_queue_intent(uuid,uuid,jsonb,int,jsonb,int) from public,anon;
grant execute on function public.shopify_queue_intent(uuid,uuid,jsonb,int,jsonb,int) to authenticated;
notify pgrst,'reload schema';
