-- No migration of previous private observations. The new public ID is assigned
-- only in the same transaction as the first upload of an opted-in item.
alter table komisio_private.directory_stores add column publish_enabled boolean not null default false;
alter table komisio_private.finds add column public_id uuid unique;
create index public_find_order on komisio_private.finds(observed_at desc) where public_id is not null;

create function public.finds_public_store(p_store uuid)
returns table(currency text,content_language text,latitude numeric,longitude numeric)
language plpgsql stable security definer set search_path='' as $$
begin
 perform komisio_private.finds_owner();
 return query select s.currency,s.content_language,s.latitude,s.longitude
 from komisio_private.directory_stores s where s.id=p_store and s.listed and s.scan_enabled
 and s.publish_enabled and s.latitude is not null;
end $$;

-- The server validates proximity. Only the known shop coordinates are supplied
-- to the database to prevent stale checks after the store has moved.
create function public.publish_new_find(p_store uuid,p_id uuid,p_at timestamptz,p_currency text,p_language text,
 p_item jsonb,p_preview text,p_shop_lat numeric,p_shop_lon numeric)
returns uuid language plpgsql security definer set search_path='' as $$
declare uid uuid:=komisio_private.finds_owner(); result uuid;
begin
 perform 1 from komisio_private.directory_stores where id=p_store and listed and scan_enabled and publish_enabled
   and latitude=p_shop_lat and longitude=p_shop_lon for share;
 if not found or p_at<now()-interval '4 minutes' or p_at>now()+interval '30 seconds' then raise exception 'INVALID_VISIT'; end if;
 perform public.record_find(p_store,p_id,p_at,p_currency,p_language,p_item,p_preview);
 update komisio_private.finds set public_id=gen_random_uuid()
 where owner_id=uid and id=p_id returning public_id into result;
 return result;
end $$;
revoke all on function public.finds_public_store(uuid),public.publish_new_find(uuid,uuid,timestamptz,text,text,jsonb,text,numeric,numeric) from public,anon;
grant execute on function public.finds_public_store(uuid),public.publish_new_find(uuid,uuid,timestamptz,text,text,jsonb,text,numeric,numeric) to authenticated;

-- Only an item's public handle is a supported lookup. A scan id and an
-- uploader id must never appear in the listing or be usable to load a photo.
create function public.public_finds(p_slug text default null,p_country text default null,p_query text default '',
 p_id uuid default null,p_image boolean default false)
returns table(id uuid,observed_at timestamptz,currency text,content_language text,item jsonb,
 country text,slug text,store_name text,city text,preview text)
language sql stable security definer set search_path='' as $$
 select f.public_id, date_trunc('minute',f.observed_at), f.currency,f.content_language,
 jsonb_build_object('brand',f.item->>'brand','category',f.item->>'category','color',f.item->>'color',
  'size',f.item->>'size','material',f.item->>'material','price',f.item->>'price','pattern',f.item->>'pattern','details',f.item->>'details'),
 s.country,s.slug,s.name,s.city,
 case when p_id is not null and p_image then (select replace(encode(pic.photo,'base64'),chr(10),'')
  from komisio_private.find_previews pic where pic.owner_id=f.owner_id and pic.id=f.id) end
 from komisio_private.finds f join komisio_private.directory_stores s on s.id=f.store_id
 where f.public_id is not null and s.listed and s.scan_enabled and s.publish_enabled
 and f.observed_at>now()-interval '168 hours'
 and (p_country is null or s.country=p_country) and (p_slug is null or s.slug=p_slug)
 and (p_query='' or f.search_text @@ plainto_tsquery('simple',left(p_query,80)))
 and (p_id is null or f.public_id=p_id) and (not p_image or p_id is not null)
 order by f.observed_at desc,f.public_id limit 24
$$;
revoke all on function public.public_finds(text,text,text,uuid,boolean) from public;
grant execute on function public.public_finds(text,text,text,uuid,boolean) to anon,authenticated;

-- Stop sharing permanently when participation ends or the location changes.
create function komisio_private.withdraw_store_finds() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 update komisio_private.finds set public_id=null where store_id=old.id and public_id is not null;
 return new;
end $$;
revoke all on function komisio_private.withdraw_store_finds() from public,anon,authenticated;
create trigger withdraw_store_finds after update on komisio_private.directory_stores for each row
when (not new.listed or not new.publish_enabled or not new.scan_enabled or new.latitude is distinct from old.latitude or new.longitude is distinct from old.longitude)
execute function komisio_private.withdraw_store_finds();
