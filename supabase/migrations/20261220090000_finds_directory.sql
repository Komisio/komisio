-- No FK from a directory store to a tenant. A listing conveys no permissions.
create extension if not exists pg_trgm with schema extensions;

create table komisio_private.directory_stores (
  id uuid primary key default gen_random_uuid(),
  country text not null check (country ~ '^[A-Z]{2}$'),
  slug text not null check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug)<=120),
  name text not null check (length(btrim(name)) between 1 and 150),
  city text not null check (length(btrim(city)) between 1 and 120),
  address text not null check (length(btrim(address)) between 1 and 240),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  content_language text not null check (content_language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
  time_zone text not null check (length(time_zone) between 1 and 80),
  latitude numeric(9,6) check (latitude between -90 and 90),
  longitude numeric(9,6) check (longitude between -180 and 180),
  source text not null,
  source_key text not null,
  source_url text not null check (source_url ~ '^https://[^[:space:]]+$'),
  checked_at timestamptz not null default now(),
  listed boolean not null default false,
  scan_enabled boolean not null default false,
  search_text text generated always as (lower(name || ' ' || city || ' ' || address || ' ' || slug)) stored,
  check ((latitude is null)=(longitude is null)),
  unique(country,slug), unique(source,source_key)
);
create index directory_search on komisio_private.directory_stores using gin(search_text extensions.gin_trgm_ops) where listed;
create index directory_order on komisio_private.directory_stores(country,city,name,id) where listed;

-- Only the digest of a separate server capability is provisioned out of band.
create table komisio_private.finds_pilots (
  owner_id uuid primary key references auth.users on delete cascade,
  key_digest bytea not null check(octet_length(key_digest)=32)
);
create table komisio_private.finds (
  owner_id uuid not null references auth.users on delete cascade,
  id uuid not null,
  store_id uuid not null references komisio_private.directory_stores,
  observed_at timestamptz not null,
  received_at timestamptz not null default now(),
  currency text not null,
  content_language text not null,
  item jsonb not null check(jsonb_typeof(item)='object' and octet_length(item::text)<8192),
  search_text tsvector generated always as (jsonb_to_tsvector('simple'::regconfig,item,'["string"]'::jsonb)) stored,
  primary key(owner_id,id)
);
create index finds_store_time on komisio_private.finds(owner_id,store_id,observed_at desc);
create index finds_expiry on komisio_private.finds(observed_at);
create index finds_search on komisio_private.finds using gin(search_text);
-- One bounded, re-encoded preview. Keep bytes out of search and list queries.
create table komisio_private.find_previews (
  owner_id uuid not null,
  id uuid not null,
  photo bytea not null check(octet_length(photo) between 12 and 98304 and
    substring(photo from 1 for 4)=decode('52494646','hex') and substring(photo from 9 for 4)=decode('57454250','hex')),
  primary key(owner_id,id),
  foreign key(owner_id,id) references komisio_private.finds on delete cascade
);
alter table komisio_private.directory_stores enable row level security;
alter table komisio_private.finds_pilots enable row level security;
alter table komisio_private.finds enable row level security;
alter table komisio_private.find_previews enable row level security;
revoke all on komisio_private.directory_stores, komisio_private.finds_pilots,
  komisio_private.finds, komisio_private.find_previews from public, anon, authenticated, service_role;

create function public.directory_stores(p_country text default null,p_query text default '',p_slug text default null,p_offset integer default 0,p_scan_only boolean default false)
returns table(id uuid,country text,slug text,name text,city text,address text,currency text,content_language text,time_zone text,source_url text,scan_enabled boolean)
language sql stable security definer set search_path='' as $$
 select s.id,s.country,s.slug,s.name,s.city,s.address,s.currency,s.content_language,s.time_zone,s.source_url,s.scan_enabled
 from komisio_private.directory_stores s
 where s.listed and (p_country is null or s.country=p_country)
 and (not p_scan_only or s.scan_enabled)
 and (p_slug is null or s.slug=p_slug)
 and (p_query='' or s.search_text like '%'||replace(replace(replace(lower(left(p_query,80)),'!','!!'),'%','!%'),'_','!_')||'%' escape '!')
 order by s.country,s.city,s.name,s.id limit 25 offset least(greatest(p_offset,0),100000)
$$;
revoke all on function public.directory_stores(text,text,text,integer,boolean) from public;
grant execute on function public.directory_stores(text,text,text,integer,boolean) to anon,authenticated;

create function komisio_private.finds_owner() returns uuid
language plpgsql stable security definer set search_path='' as $$
declare uid uuid:=auth.uid();
  k text:=current_setting('request.headers',true)::jsonb->>'x-komisio-finds';
begin
 if uid is null or not public.external_identity_verified() or not exists(
   select 1 from komisio_private.finds_pilots p where p.owner_id=uid and p.key_digest=sha256(convert_to(k,'UTF8'))
 ) then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 return uid;
end $$;
revoke all on function komisio_private.finds_owner() from public,anon,authenticated;

create function public.finds_store(p_store uuid) returns table(currency text,content_language text)
language plpgsql stable security definer set search_path='' as $$
begin
 perform komisio_private.finds_owner();
 return query select s.currency,s.content_language from komisio_private.directory_stores s
 where s.id=p_store and s.listed and s.scan_enabled;
end $$;

create function public.record_find(p_store uuid,p_id uuid,p_at timestamptz,p_currency text,p_language text,p_item jsonb,p_preview text)
returns uuid language plpgsql security definer set search_path='' as $$
declare uid uuid:=komisio_private.finds_owner();
begin
 if p_at is null or p_at<now()-interval '24 hours' or p_at>now()+interval '2 minutes'
    or length(p_preview)>131072 then raise exception 'INVALID_FIND'; end if;
 perform 1 from komisio_private.directory_stores where id=p_store and listed and scan_enabled
   and currency=p_currency and content_language=p_language for share;
 if not found then raise exception 'STORE_UNAVAILABLE'; end if;
 insert into komisio_private.finds(owner_id,id,store_id,observed_at,currency,content_language,item)
 values(uid,p_id,p_store,p_at,p_currency,p_language,p_item);
 insert into komisio_private.find_previews(owner_id,id,photo) values(uid,p_id,decode(p_preview,'base64'));
 return p_id;
end $$;

create function public.recent_finds(p_store uuid,p_query text default '',p_id uuid default null)
returns table(id uuid,observed_at timestamptz,currency text,content_language text,item jsonb,preview text)
language plpgsql stable security definer set search_path='' as $$
declare uid uuid:=komisio_private.finds_owner();
begin
 return query select f.id,f.observed_at,f.currency,f.content_language,f.item,
 case when p_id is not null then (select replace(encode(pic.photo,'base64'),chr(10),'')
    from komisio_private.find_previews pic where pic.owner_id=uid and pic.id=f.id) end
 from komisio_private.finds f join komisio_private.directory_stores s on s.id=f.store_id
 where f.owner_id=uid and f.store_id=p_store and s.listed and s.scan_enabled
 and f.observed_at>now()-interval '168 hours' and (p_id is null or f.id=p_id)
 and (p_query='' or f.search_text @@ plainto_tsquery('simple',left(p_query,80)))
 order by f.observed_at desc,f.id limit 24;
end $$;

revoke all on function public.finds_store(uuid),public.record_find(uuid,uuid,timestamptz,text,text,jsonb,text),
 public.recent_finds(uuid,text,uuid) from public,anon;
grant execute on function public.finds_store(uuid),public.record_find(uuid,uuid,timestamptz,text,text,jsonb,text),
 public.recent_finds(uuid,text,uuid) to authenticated;
create trigger support_read_only_guard before insert or update or delete or truncate
 on komisio_private.directory_stores for each statement execute function komisio_private.guard_support_write();
create trigger support_read_only_guard before insert or update or delete or truncate
 on komisio_private.finds_pilots for each statement execute function komisio_private.guard_support_write();
create trigger support_read_only_guard before insert or update or delete or truncate
 on komisio_private.finds for each statement execute function komisio_private.guard_support_write();
create trigger support_read_only_guard before insert or update or delete or truncate
 on komisio_private.find_previews for each statement execute function komisio_private.guard_support_write();
