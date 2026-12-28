begin;
create extension if not exists pgtap with schema extensions;
select plan(6);
insert into komisio_private.directory_stores
 (id,country,slug,name,city,address,currency,content_language,time_zone,source,source_key,source_url,
  listed,scan_enabled,publish_enabled,latitude,longitude)
 select md5('nearby-'||n)::uuid,'ZZ','nearby-'||n,'Store '||n,'Test','Same entrance','SEK','sv-SE','Europe/Stockholm',
 'fixture-nearby',n::text,'https://example.test/shop',n<>502,n<>503,n<>504,
 case when n<>505 then 59.383409 end,case when n<>505 then 13.468635 end
 from generate_series(1,505) n;
set local role anon;
select is((select count(*) from public.directory_scan_locations('zz')),500::bigint,'bounded first page includes co-located shops');
select is((select count(*) from public.directory_scan_locations('ZZ',
 (select id from public.directory_scan_locations('ZZ') order by id desc limit 1))),1::bigint,'cursor is exclusive and reaches the last shop');
select is((select count(*) from public.directory_scan_locations(null)),0::bigint,'no cross-market wildcard');
select is((select count(*) from public.directory_scan_locations('SE') where name='Store 1' and city='Test'),0::bigint,'market isolation');
select is((select count(*) from public.directory_scan_locations('ZZ') d
 where d.name in ('Store 502','Store 503','Store 504','Store 505')),0::bigint,'unlisted, disabled, private and unmapped rows omitted');
reset role;
select ok(not has_table_privilege('anon','komisio_private.directory_stores','select'),'no private directory access');
select * from finish();
rollback;
