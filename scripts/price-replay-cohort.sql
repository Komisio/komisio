-- Read one approved local database snapshot. Bind tenant UUID, inclusive
-- start and exclusive end (both absolute timestamps). Never read from the
-- current catalogue or use later corrections in an intake description.
with params as (
 select $1::uuid t,$2::timestamptz first_at,$3::timestamptz end_at,
   statement_timestamp() cutoff,komisio_private.store_currency($1::uuid) cc
), cohort as (
 select i.id,i.tenant_id,i.accepted_at,p.cc,p.cutoff,
   komisio_private.stored_review_attributes(r.suggestions) attrs
 from params p join public.items i on i.tenant_id=p.t
 left join public.reception_reviews r on r.tenant_id=i.tenant_id and r.session_id=i.origin_id
   and r.version=i.origin_revision and r.created_at<=i.accepted_at
 where i.origin_kind='reception_review' and i.accepted_at<p.end_at and
  (i.accepted_at>=p.first_at or exists (
    select from public.sale_lines l join public.sales s on s.tenant_id=l.tenant_id and s.id=l.sale_id
    where l.tenant_id=i.tenant_id and l.item_id=i.id and s.currency=p.cc and s.status='completed'
      and s.occurred_at>=p.first_at-interval '8760 hours' and s.occurred_at<p.end_at
  ))
 order by i.accepted_at,i.id limit 5001
), entries as (
 select i.id,i.accepted_at,jsonb_build_object(
   'id',i.id,'acceptedAt',i.accepted_at,
   'title',(select case when length(doc)>=2 then left(doc,512) end from (
      select string_agg(v,' ' order by pos,v) doc from (
       select array_position(array['brand','category','description','size','color','material','condition'],a->>'slug') pos,
         left(trim(regexp_replace(a->>'value','[[:space:]]+',' ','g')),240) v
       from jsonb_array_elements(i.attrs) a
      ) tokens where pos is not null and v<>'' and v !~* '(@|https?://|www[.]|([0-9][ .()+-]*){7})'
    ) document),
   'acceptedOre',(select price_ore from public.item_prices
      where tenant_id=i.tenant_id and item_id=i.id and reason='accepted' order by set_at,seq limit 1),
   'sales',coalesce((select jsonb_agg(jsonb_build_object(
      'ore',l.price_ore,'soldAt',s.occurred_at,'recordedAt',s.recorded_at,
      'returnedAt',r.recorded_at) order by s.occurred_at desc,l.id)
     from public.sale_lines l join public.sales s on s.tenant_id=l.tenant_id and s.id=l.sale_id
     left join public.sale_returns r on r.tenant_id=l.tenant_id and r.sale_line_id=l.id
     where l.tenant_id=i.tenant_id and l.item_id=i.id and s.status='completed' and s.currency=i.cc
       and s.occurred_at>=i.accepted_at and l.price_ore>0),'[]'::jsonb)
 ) entry from cohort i
)
select jsonb_build_object('version',1,'storeId',t,'currency',cc,'from',first_at,'to',end_at,
 'asOf',cutoff,'items',(select jsonb_agg(entry order by accepted_at,id) from entries)) as cohort
from params
