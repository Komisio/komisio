-- Anonymous, market-scoped directory for on-device distance ranking.
-- Never receive a visitor position, or expose private shops and Find metadata.
create function public.directory_scan_locations(p_country text, p_after uuid default null)
returns table(id uuid,name text,address text,city text,country text,currency text,content_language text,
              latitude numeric,longitude numeric)
language sql stable security definer set search_path='' as $$
 select s.id,s.name,s.address,s.city,s.country,s.currency,s.content_language,s.latitude,s.longitude
 from komisio_private.directory_stores s
 where s.listed and s.scan_enabled and s.publish_enabled
   and s.country=upper(p_country) and s.latitude is not null and s.longitude is not null
   and (p_after is null or s.id>p_after)
 order by s.id limit 500
$$;
revoke all on function public.directory_scan_locations(text,uuid) from public;
grant execute on function public.directory_scan_locations(text,uuid) to anon,authenticated;
