-- Store-specific pilot switches. Provider spending and data sharing default to zero.
alter table komisio_private.similar_stores
 add column daily_guides integer not null default 0 check (daily_guides between 0 and 1000),
 add column guide_day date, add column guide_used integer not null default 0,
 add column image_search boolean not null default false;

create function public.reserve_price_guide(p_tenant uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare today date:=(now() at time zone 'UTC')::date;
begin
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin','staff')
 then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if (komisio_private.current_store_policy_core(p_tenant)#>>'{policy,assistanceEnabled}') is distinct from 'true'
 then return false; end if;
 update komisio_private.similar_stores
 set guide_day=today,guide_used=case when guide_day=today then guide_used+1 else 1 end
 where tenant_id=p_tenant and daily_guides>case when guide_day=today then guide_used else 0 end;
 return found;
end $$;

-- Snapshot the photo id, not its storage location. No image bytes in the search index.
create table komisio_private.item_image_vectors(
 tenant_id uuid not null references komisio_private.similar_stores on delete cascade,
 item_id uuid not null,
 photo_id uuid not null,
 embedding extensions.vector(512) not null,
 primary key(tenant_id,item_id),
 foreign key(tenant_id,item_id) references public.items(tenant_id,id) on delete cascade
);
alter table komisio_private.item_image_vectors enable row level security;
revoke all on komisio_private.item_image_vectors from public,anon,authenticated,service_role;
create trigger support_read_only_guard before insert or update or delete or truncate
 on komisio_private.item_image_vectors for each statement execute function komisio_private.guard_support_write();

create function komisio_private.image_allowed(t uuid,manage boolean) returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce(public.tenant_role(t) in ('owner','admin') or (not manage and public.tenant_role(t)='staff'),false)
 and exists(select from komisio_private.similar_stores where tenant_id=t and image_search)
$$;
create function komisio_private.image_available(t uuid,i uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select not komisio_private.item_is_ended(t,i) and not exists(
   select from public.sale_lines l join public.sales s on s.tenant_id=l.tenant_id and s.id=l.sale_id
   where l.tenant_id=t and l.item_id=i and s.status='completed'
   and not exists(select from public.sale_returns r where r.tenant_id=t and r.sale_line_id=l.id))
$$;

create function public.can_find_item_image(p_tenant uuid) returns boolean
language sql stable security definer set search_path='' as $$
 select komisio_private.image_allowed(p_tenant,false)
$$;
revoke all on function public.can_find_item_image(uuid) from public,anon,authenticated,service_role;
grant execute on function public.can_find_item_image(uuid) to authenticated;

-- Keyset pages also allow a missing or unreadable image to be skipped for this pass.
create function public.pending_item_images(p_tenant uuid,p_after uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not komisio_private.image_allowed(p_tenant,true) then raise exception 'FORBIDDEN' using errcode='42501';end if;
 return (with candidates as materialized (
    select i.id,(komisio_private.item_photo_snapshot(i.tenant_id,i.id)->>'defaultPhotoId')::uuid photo
    from public.items i where i.tenant_id=p_tenant and (p_after is null or i.id>p_after)
    order by i.id limit 100
 ), pending as (
    select c.id,c.photo from candidates c where c.photo is not null
      and not exists(select from komisio_private.item_image_vectors v where v.tenant_id=p_tenant and v.item_id=c.id and v.photo_id=c.photo)
      and komisio_private.image_available(p_tenant,c.id)
    order by c.id limit 6
 )
 select jsonb_build_object('jobs',coalesce((select jsonb_agg(jsonb_build_object('id',id,'photo',photo) order by id) from pending),'[]'),
   'cursor',case when (select count(*) from pending)=6 then (select id from pending order by id desc limit 1)
    when (select count(*) from candidates)=100 then (select id from candidates order by id desc limit 1) end));
end $$;

create function public.save_item_image_vector(p_tenant uuid,p_item uuid,p_photo uuid,p_vector text)
returns boolean language plpgsql security definer set search_path='' as $$
declare vec extensions.vector(512);
begin
 if not komisio_private.image_allowed(p_tenant,true) then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if p_photo is null or (komisio_private.item_photo_snapshot(p_tenant,p_item)->>'defaultPhotoId')::uuid is distinct from p_photo
  or not komisio_private.image_available(p_tenant,p_item) then return false;end if;
 if length(p_vector)>20000 then raise exception 'INVALID_INPUT';end if;
 vec:=p_vector::extensions.vector(512);
 if vec is null or extensions.vector_norm(vec)<=0 then raise exception 'INVALID_INPUT';end if;
 insert into komisio_private.item_image_vectors values(p_tenant,p_item,p_photo,vec)
 on conflict (tenant_id,item_id) do update set photo_id=excluded.photo_id,embedding=excluded.embedding;
 return true;
end $$;

create function public.find_item_image(p_tenant uuid,p_vector text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare vec extensions.vector(512);
begin
 if not komisio_private.image_allowed(p_tenant,false) then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if length(p_vector)>20000 then raise exception 'INVALID_INPUT';end if;
 vec:=p_vector::extensions.vector(512);
 if vec is null or extensions.vector_norm(vec)<=0 then raise exception 'INVALID_INPUT';end if;
 return (select coalesce(jsonb_agg(jsonb_build_object('id',m.item_id,'photo',m.photo_id,
     'title',komisio_private.similar_document(p_tenant,m.item_id)) order by m.distance,m.item_id),'[]')
 from (select item_id,photo_id,embedding operator(extensions.<=>) vec as distance
       from komisio_private.item_image_vectors v
       where tenant_id=p_tenant and komisio_private.image_available(p_tenant,item_id)
       and (komisio_private.item_photo_snapshot(p_tenant,item_id)->>'defaultPhotoId')::uuid=photo_id
       order by distance,item_id limit 5) m);
end $$;
revoke all on function komisio_private.image_allowed(uuid,boolean),komisio_private.image_available(uuid,uuid) from public,anon,authenticated,service_role;

-- A store contributes a single, time-limited aggregate only after an owner
-- chooses to participate. Membership in the text pilot alone shares nothing.
create table komisio_private.market_contributions (
 tenant_id uuid primary key references komisio_private.similar_stores on delete cascade,
 month_utc date not null, country text not null check(country ~ '^[A-Z]{2}$'),
 currency text not null, rate int not null check(rate between 0 and 100), median_ore bigint not null check(median_ore>=0),
 opted_at timestamptz not null default now(), opted_by uuid not null
);
alter table komisio_private.market_contributions enable row level security;
revoke all on komisio_private.market_contributions from public,anon,authenticated,service_role;
create trigger support_read_only_guard before insert or update or delete or truncate
 on komisio_private.market_contributions for each statement execute function komisio_private.guard_support_write();

create function komisio_private.insight_country(t uuid) returns text
language sql stable security definer set search_path='' as $$
 select profile->'address'->>'country' from public.store_profile_versions where tenant_id=t order by version desc limit 1
$$;
create function komisio_private.insight_sales(t uuid,cc text)
returns table(item_id uuid,sold_at timestamptz,price_ore bigint)
language sql stable security definer set search_path='' as $$
 select distinct on (l.item_id) l.item_id,s.occurred_at,l.price_ore
 from public.sale_lines l join public.sales s on s.tenant_id=l.tenant_id and s.id=l.sale_id
 where l.tenant_id=t and s.status='completed' and s.currency=cc and s.occurred_at<=now()
 and not exists(select from public.sale_returns r where r.tenant_id=t and r.sale_line_id=l.id)
 order by l.item_id,s.occurred_at desc,l.id
$$;

-- Three complete acceptance months. Leave one full month plus 30 days
-- between the newest eligible acceptance and an incomplete follow-up.
create function komisio_private.market_sample(t uuid,cc text,m date) returns jsonb
language sql stable security definer set search_path='' as $$
 with cohort as (
   select case when s.sold_at>=i.accepted_at and s.sold_at<i.accepted_at+interval '720 hours' then s.price_ore end price
   from public.items i left join komisio_private.insight_sales(t,cc) s on s.item_id=i.id
   where i.tenant_id=t and i.accepted_at>=(m-interval '5 months') at time zone 'UTC'
    and i.accepted_at<(m-interval '2 months') at time zone 'UTC'
 )
 select case when count(*)>=20 and count(price)>=5 then
  jsonb_build_object('rate',5*round(20.0*count(price)/count(*)),
    'medianOre',1000*round((percentile_disc(0.5) within group (order by price))::numeric/1000))
 end from cohort
$$;

create function public.share_store_market(p_tenant uuid,p_share boolean,p_month date)
returns boolean language plpgsql security definer set search_path='' as $$
declare m date:=date_trunc('month',now() at time zone 'UTC')::date;
 c text; cc text; sample jsonb;
begin
 if public.tenant_role(p_tenant) is distinct from 'owner'
 then raise exception 'FORBIDDEN' using errcode='42501';end if;
 if p_share is false then
  delete from komisio_private.market_contributions where tenant_id=p_tenant;
  return false;
 end if;
 if p_share is not true or p_month is distinct from m or not exists(select from komisio_private.similar_stores where tenant_id=p_tenant)
 then raise exception 'INVALID_INPUT';end if;
 c:=komisio_private.insight_country(p_tenant);cc:=komisio_private.store_currency(p_tenant);
 sample:=komisio_private.market_sample(p_tenant,cc,m);
 if c is null or sample is null then raise exception 'INSUFFICIENT_SAMPLE'; end if;
 insert into komisio_private.market_contributions as d(tenant_id,month_utc,country,currency,rate,median_ore,opted_by)
 values(p_tenant,m,c,cc,(sample->>'rate')::int,(sample->>'medianOre')::bigint,auth.uid())
 on conflict(tenant_id) do update set month_utc=m,country=c,currency=cc,rate=excluded.rate,
 median_ore=excluded.median_ore,opted_at=now(),opted_by=auth.uid() where d.month_utc<m;
 return true;
end $$;

create function komisio_private.market_peers(t uuid,m date,market text,cc text) returns jsonb
language sql stable security definer set search_path='' as $$
 with eligible as (
  select a.tenant_id,a.rate,a.median_ore,coalesce(x.chain_id,x.id) network,x.created_by,a.opted_by
  from komisio_private.market_contributions a join public.tenants x on x.id=a.tenant_id
  join komisio_private.market_contributions own on own.tenant_id=t
    and own.country=a.country and own.currency=a.currency and own.month_utc=a.month_utc
  join public.tenants me on me.id=t
  where a.month_utc=m and a.country=market and a.currency=cc and a.tenant_id<>t
  and a.opted_by<>own.opted_by and x.created_by<>me.created_by
  and (me.chain_id is null or x.chain_id is distinct from me.chain_id)
 ), ranked as (
  select *,row_number() over(partition by network order by tenant_id) net_rank,
   row_number() over(partition by created_by order by tenant_id) creator_rank,
   row_number() over(partition by opted_by order by tenant_id) owner_rank
  from eligible
 ), peers as (
  select * from ranked where net_rank=1 and creator_rank=1 and owner_rank=1
 )
 select case when count(*)>=5 then
 jsonb_build_object('rate',percentile_disc(0.5) within group(order by rate),
 'medianOre',percentile_disc(0.5) within group(order by median_ore)) end from peers
$$;

create function public.store_insights(p_tenant uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare cc text; market text; m date:=date_trunc('month',now() at time zone 'UTC')::date;
 groups_json jsonb; owner_access boolean; images boolean;
begin
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin','staff')
 then raise exception 'FORBIDDEN' using errcode='42501';end if;
 select image_search into images from komisio_private.similar_stores where tenant_id=p_tenant;
 if not found then return null;end if;
 cc:=komisio_private.store_currency(p_tenant);market:=komisio_private.insight_country(p_tenant);
 owner_access:=public.tenant_role(p_tenant)='owner';
 with facts as (
  select coalesce((select trim(a->>'value') from jsonb_array_elements(komisio_private.item_attributes(p_tenant,i.id)) a
      where a->>'slug'='category' limit 1),'') category,
   s.sold_at, i.accepted_at,
   s.sold_at is null and not komisio_private.item_is_ended(p_tenant,i.id) active
  from public.items i left join komisio_private.insight_sales(p_tenant,cc) s on s.item_id=i.id
  where i.tenant_id=p_tenant and i.accepted_at<=now()
 ), by_category as (
  select category,count(*) filter(where active) stock,
   count(*) filter(where sold_at>=now()-interval '2160 hours') sales,
   count(*) filter(where accepted_at>=now()-interval '2880 hours' and accepted_at<=now()-interval '720 hours') observed,
   count(*) filter(where accepted_at>=now()-interval '2880 hours' and accepted_at<=now()-interval '720 hours'
     and sold_at>=accepted_at and sold_at<accepted_at+interval '720 hours') fast,
   min(accepted_at) first_seen
  from facts group by category
 )
 select coalesce(jsonb_agg(jsonb_build_object('category',category,'stock',stock,'sales',sales,'observed',observed,'fast',fast,
    'forecast',case when first_seen<=now()-interval '2160 hours' and observed>=10 then round(sales::numeric/3) end)
    order by sales desc,stock desc,category),'[]') into groups_json from by_category where stock+sales+observed>0;
 return jsonb_build_object('currency',cc,'images',images,'categories',groups_json,'month',m,
  'country',market,'from',(m-interval '5 months')::date,'through',(m-interval '2 months')::date-1,
  'shared',owner_access and exists(select from komisio_private.market_contributions where tenant_id=p_tenant and month_utc=m),
  'sample',case when owner_access and market is not null then coalesce(
   (select jsonb_build_object('rate',rate,'medianOre',median_ore) from komisio_private.market_contributions
    where tenant_id=p_tenant and month_utc=m and currency=cc and country=market),
   komisio_private.market_sample(p_tenant,cc,m)) end,
  'peers',case when owner_access then komisio_private.market_peers(p_tenant,m,market,cc) end);
end $$;

revoke all on function komisio_private.market_sample(uuid,text,date),komisio_private.market_peers(uuid,date,text,text),
 komisio_private.insight_country(uuid),komisio_private.insight_sales(uuid,text) from public,anon,authenticated,service_role;
revoke all on function public.reserve_price_guide(uuid),public.pending_item_images(uuid,uuid),
 public.save_item_image_vector(uuid,uuid,uuid,text),public.find_item_image(uuid,text),
 public.share_store_market(uuid,boolean,date),public.store_insights(uuid) from public,anon,authenticated,service_role;
grant execute on function public.reserve_price_guide(uuid),public.pending_item_images(uuid,uuid),
 public.save_item_image_vector(uuid,uuid,uuid,text),public.find_item_image(uuid,text),
 public.share_store_market(uuid,boolean,date),public.store_insights(uuid) to authenticated;

select cron.schedule('komisio-derived-expiry','35 2 * * *',$job$
 delete from komisio_private.market_contributions where month_utc<date_trunc('month',now() at time zone 'UTC')::date;
 delete from komisio_private.item_image_vectors v where
 (komisio_private.item_photo_snapshot(v.tenant_id,v.item_id)->>'defaultPhotoId')::uuid is distinct from v.photo_id;
$job$);
