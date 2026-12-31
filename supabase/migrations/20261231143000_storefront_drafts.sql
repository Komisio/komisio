-- Local editorial data. Never populate this from private intake notes or
-- feed the draft into a product export, agreement, label or POS operation.
create table komisio_private.storefront_pilots (
 tenant_id uuid primary key references public.tenants(id),
 fallback text not null default 'sv' check(fallback in ('sv','de','en','dk','no','fi','es','it'))
);
create table komisio_private.storefront_versions (
 tenant_id uuid not null,
 item_id uuid not null,
 version integer not null check(version>0),
 gallery_revision integer not null,
 request_id uuid not null,
 actor_id uuid not null,
 changes jsonb not null,
 documents jsonb not null,
 recorded_at timestamptz not null default clock_timestamp(),
 primary key(tenant_id,item_id,version),
 unique(tenant_id,request_id),
 foreign key(tenant_id,item_id) references public.items(tenant_id,id)
);
do $$
declare t text;
begin
 foreach t in array array['storefront_pilots','storefront_versions'] loop
  execute format('alter table komisio_private.%I enable row level security',t);
  execute format('revoke all on komisio_private.%I from public,anon,authenticated',t);
  execute format('create trigger support_read_only_guard before insert or update or delete or truncate on komisio_private.%I for each statement execute function komisio_private.guard_support_write()',t);
 end loop;
end $$;
create function komisio_private.preserve_storefront() returns trigger language plpgsql set search_path='' as $$
begin raise exception 'IMMUTABLE_STOREFRONT'; end $$;
revoke all on function komisio_private.preserve_storefront() from public,anon,authenticated;
create trigger immutable before update or delete or truncate on komisio_private.storefront_versions
 for each statement execute function komisio_private.preserve_storefront();

create function public.storefront_draft(p_tenant uuid,p_item uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare fallback text; latest komisio_private.storefront_versions; gallery jsonb; ids jsonb; docs jsonb;
begin
 perform komisio_private.require_identity();
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then return null; end if;
 select p.fallback into fallback from komisio_private.storefront_pilots p
  join public.items i using(tenant_id) where p.tenant_id=p_tenant and i.id=p_item;
 if not found then return null; end if;
 select * into latest from komisio_private.storefront_versions where tenant_id=p_tenant and item_id=p_item
  order by version desc limit 1;
 gallery:=komisio_private.item_photo_snapshot(p_tenant,p_item);
 select coalesce(jsonb_agg(x->>'id' order by (x->>'id' is distinct from gallery->>'defaultPhotoId'),ord),'[]')
  into ids from jsonb_array_elements(gallery->'photos') with ordinality as images(x,ord);
 -- Retired photo text stays in history, never in the current preview.
 select coalesce(jsonb_object_agg(l.key,coalesce((
   select jsonb_object_agg(f.key,f.value) from jsonb_each(l.value) f
    where left(f.key,4)<>'alt:' or ids ? substr(f.key,5)
 ),'{}'::jsonb)),'{}'::jsonb) into docs from jsonb_each(latest.documents) l;
 return jsonb_build_object('version',coalesce(latest.version,0),'documents',docs,'fallback',fallback,
   'galleryRevision',gallery->'revision','photoIds',ids);
end $$;

create function komisio_private.storefront_text(v jsonb,maximum integer,lines boolean) returns boolean
language sql immutable set search_path='' as $$
 select jsonb_typeof(v)='string' and char_length(v#>>'{}')<=maximum
   and (v#>>'{}') ~ '[^[:space:]]'
   and (v#>>'{}') !~ U&'[<>\202A-\202E\2066-\2069]'
   and (case when lines then replace(v#>>'{}',chr(10),'') else v#>>'{}' end) !~ '[[:cntrl:]]'
$$;
revoke all on function komisio_private.storefront_text(jsonb,integer,boolean) from public,anon,authenticated;

create function public.save_storefront_draft(p_tenant uuid,p_item uuid,p_request uuid,p_expected integer,
 p_gallery integer,p_changes jsonb) returns integer
language plpgsql security definer set search_path='' as $$
declare
 actor uuid:=komisio_private.require_identity();
 prior komisio_private.storefront_versions;
 state jsonb; docs jsonb; fields jsonb; lang record; f record; maximum int;
begin
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 perform 1 from public.tenants where id=p_tenant for update;
 perform 1 from komisio_private.storefront_pilots where tenant_id=p_tenant for share;
 state:=public.storefront_draft(p_tenant,p_item);
 if state is null then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if p_request is null or p_expected is null or p_expected<0 or p_gallery is null
   or jsonb_typeof(p_changes) is distinct from 'object' or p_changes='{}' or octet_length(p_changes::text)>524288
   then raise exception 'INVALID_INPUT'; end if;
 select * into prior from komisio_private.storefront_versions where tenant_id=p_tenant and request_id=p_request;
 if found then
   if prior.actor_id<>actor or prior.item_id<>p_item or prior.version-1<>p_expected
      or prior.gallery_revision<>p_gallery or prior.changes<>p_changes then raise exception 'REQUEST_CONFLICT'; end if;
   return prior.version;
 end if;
 if (state->>'version')::integer<>p_expected or (state->>'galleryRevision')::integer<>p_gallery
   then raise exception 'STOREFRONT_CHANGED'; end if;
 docs:=state->'documents';
 for lang in select * from jsonb_each(p_changes) loop
   if lang.key not in ('sv','de','en','dk','no','fi','es','it') or jsonb_typeof(lang.value)<>'object' or lang.value='{}'
     then raise exception 'INVALID_INPUT'; end if;
   fields:=coalesce(docs->lang.key,'{}');
   for f in select * from jsonb_each(lang.value) loop
     maximum:=case f.key when 'title' then 255 when 'description' then 5000 when 'brand' then 120
       when 'size' then 80 when 'condition' then 120 when 'material' then 250 when 'tags' then 60
       when 'seoTitle' then 70 when 'seoDescription' then 160
       else case when left(f.key,4)='alt:' and (state->'photoIds') ? substr(f.key,5) then 250 end end;
     if maximum is null then raise exception 'INVALID_INPUT'; end if;
     if f.value='{"inherit":true}' then
       fields:=fields-f.key;
       continue;
     end if;
     if f.value<>'null' then
       if f.key='tags' then
         if jsonb_typeof(f.value)<>'array' then raise exception 'INVALID_INPUT'; end if;
         if jsonb_array_length(f.value) not between 1 and 20 or exists(
           select from jsonb_array_elements(f.value) t where not komisio_private.storefront_text(t,60,false)
             or strpos(t#>>'{}',',')>0)
           or (select count(distinct lower(btrim(tag))) from jsonb_array_elements_text(f.value) tag)<>jsonb_array_length(f.value)
         then raise exception 'INVALID_INPUT'; end if;
       elsif not komisio_private.storefront_text(f.value,maximum,f.key='description') then raise exception 'INVALID_INPUT'; end if;
     end if;
     fields:=jsonb_set(fields,array[f.key],f.value);
   end loop;
   docs:=jsonb_set(docs,array[lang.key],fields);
 end loop;
 insert into komisio_private.storefront_versions(tenant_id,item_id,version,gallery_revision,request_id,actor_id,changes,documents)
  values(p_tenant,p_item,p_expected+1,p_gallery,p_request,actor,p_changes,docs);
 return p_expected+1;
end $$;
revoke all on function public.storefront_draft(uuid,uuid),public.save_storefront_draft(uuid,uuid,uuid,integer,integer,jsonb) from public,anon;
grant execute on function public.storefront_draft(uuid,uuid),public.save_storefront_draft(uuid,uuid,uuid,integer,integer,jsonb) to authenticated;
