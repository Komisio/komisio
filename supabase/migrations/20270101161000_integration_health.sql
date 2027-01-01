-- On-demand operator read. No public RPC, worker, persisted sample or new grants.
create function komisio_private.integration_health(
 p_tenant uuid, p_expected_shopify_orders text[] default null
) returns table (
 integration text, stream text, last_pull_at timestamptz, last_success_at timestamptz,
 oldest_pending_at timestamptz, pending_count bigint, retry_count bigint,
 unresolved_count bigint, missing_count bigint
)
language plpgsql stable security invoker set search_path='' as $$
begin
 if not exists (select 1 from public.tenants t where t.id=p_tenant) then
  raise exception 'INVALID_SCOPE' using errcode='22023';
 end if;
 if p_expected_shopify_orders is not null then
  if cardinality(p_expected_shopify_orders) not between 1 and 50
     or array_ndims(p_expected_shopify_orders)<>1 then
   raise exception 'INVALID_SAMPLE' using errcode='22023';
  end if;
  if exists (select 1 from unnest(p_expected_shopify_orders) g
             where g is null or g !~ '^gid://shopify/Order/[0-9]{1,30}$') then
   raise exception 'INVALID_SAMPLE' using errcode='22023';
  end if;
 end if;

 return query
 with streams(provider,kind) as (
  values ('shopify','orders'),('shopify','refunds'),('shopify','listings'),
         ('zettle','receipts'),('fortnox','vouchers'),('economic','vouchers')
 ), pulls as (
  select (select max(p.created_at) from public.shopify_order_pulls p where p.tenant_id=p_tenant) shopify,
         (select max(r.created_at) from public.zettle_sync_runs r
          join public.zettle_pull_pages p on p.tenant_id=r.tenant_id and p.id=r.id
          where r.tenant_id=p_tenant) zettle
 ), orders as (
  -- Latest evidence sets the state, but a later change must not erase the last sale.
  select distinct on (o.order_id) o.order_id,o.error_code,
   max(o.created_at) filter (where o.sale_id is not null) over history succeeded,
   greatest(count(*) filter (where o.error_code is distinct from 'SHOPIFY_ORDER_CHANGED') over history-1,0) retries
  from public.shopify_order_outcomes o where o.tenant_id=p_tenant
  window history as (partition by o.order_id)
  order by o.order_id,o.seq desc
 ), refunds as (
  select distinct on (o.refund_id,o.line_no) o.refund_id,o.line_no,o.error_code,
   max(o.created_at) filter (where o.return_id is not null) over history succeeded,
   count(*) over history-1 retries
  from public.shopify_refund_outcomes o where o.tenant_id=p_tenant
  window history as (partition by o.refund_id,o.line_no)
  order by o.refund_id,o.line_no,o.seq desc
 ), listings as (
  select distinct on (e.item_id) e.state,e.recorded_at,
   max(e.recorded_at) filter (where e.state='approved') over history approved,
   max(e.recorded_at) filter (where e.state='done') over history succeeded,
   count(*) filter (where e.state='retry') over history retries
  from komisio_private.shopify_queue_events e where e.tenant_id=p_tenant
  window history as (partition by e.item_id)
  order by e.item_id,e.step desc
 ), receipts as (
  select distinct on (o.import_id) o.import_id,o.error_code,
   max(o.created_at) filter (where o.sale_id is not null or o.return_ids is not null) over history succeeded,
   count(*) over history-1 retries
  from public.zettle_receipt_outcomes o where o.tenant_id=p_tenant
  window history as (partition by o.import_id)
  order by o.import_id,o.created_at desc,o.id desc
 ), sends as (
  -- One economic effect per export. Confirmations can resolve a failed send.
  select 'fortnox' provider,s.export_id,s.created_at,s.status,
   case when s.status='sent' then coalesce(s.reconciled_at,s.completed_at) end succeeded
  from public.fortnox_voucher_sends s where s.tenant_id=p_tenant
  union all
  select 'economic',s.export_id,s.created_at,s.status,
   coalesce(e.occurred_at,case when s.status='sent' then s.completed_at end)
  from public.economic_sends s left join public.economic_send_events e
   on e.tenant_id=s.tenant_id and e.send_id=s.id
  where s.tenant_id=p_tenant
 ), work(provider,kind,succeeded,pending_since,retries,unresolved) as (
  select 'shopify','orders',o.succeeded,
   case when r.hold_reason is not null or o.order_id is null or o.error_code is not null then r.created_at end,
   o.retries,r.hold_reason is not null or o.error_code is not null
  from public.shopify_orders r left join orders o on o.order_id=r.id
  where r.tenant_id=p_tenant
  union all
  -- Refunds are journalled per line. Preserve one exception for a refund without lines.
  select 'shopify','refunds',o.succeeded,
   case when o.refund_id is null or o.error_code is not null then r.created_at end,
   o.retries,n is null or o.error_code is not null
  from public.shopify_refunds r
  left join lateral generate_series(1,jsonb_array_length(r.lines)) n on true
  left join refunds o on o.refund_id=r.id and o.line_no=n
  where r.tenant_id=p_tenant
  union all
  select 'shopify','listings',l.succeeded,
   case when l.state not in ('done','cancelled') then coalesce(l.approved,l.recorded_at) end,
   l.retries,l.state='held' or (l.state='running' and l.recorded_at<now()-interval '10 minutes')
  from listings l
  union all
  select 'zettle','receipts',o.succeeded,
   case when o.import_id is null or o.error_code is not null then r.created_at end,
   o.retries,o.error_code is not null or (o.import_id is null and r.blocked_reason is not null)
  from public.zettle_imports r left join receipts o on o.import_id=r.id
  where r.tenant_id=p_tenant
  union all
  select s.provider,'vouchers',max(s.succeeded),
   case when max(s.succeeded) is null then min(s.created_at) end,
   count(*)-1,max(s.succeeded) is null and bool_and(s.status='failed')
  from sends s group by s.provider,s.export_id
 )
 select s.provider,s.kind,
  case when s.kind in ('orders','refunds') then p.shopify when s.kind='receipts' then p.zettle end,
  max(w.succeeded),min(w.pending_since),count(w.pending_since),
  coalesce(sum(w.retries),0)::bigint,count(*) filter (where w.unresolved),
  case when s.kind='orders' and p_expected_shopify_orders is not null then (
   select count(distinct g) from unnest(p_expected_shopify_orders) g
   where not exists (select 1 from public.shopify_orders r where r.tenant_id=p_tenant and r.order_gid=g)
  ) end
 from streams s cross join pulls p
 left join work w on w.provider=s.provider and w.kind=s.kind
 group by s.provider,s.kind,p.shopify,p.zettle
 order by s.provider,s.kind;
end $$;

revoke all on function komisio_private.integration_health(uuid,text[]) from public,anon,authenticated,service_role;
