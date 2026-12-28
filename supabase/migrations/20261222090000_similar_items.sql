-- Optional, reproducible search data. No trigger on operational item writes.
create extension if not exists vector with schema extensions;

create table komisio_private.similar_stores (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  worker name not null,
  daily_inputs integer not null default 0 check (daily_inputs between 0 and 100000),
  budget_day date,
  used integer not null default 0
);
create table komisio_private.similar_items (
  tenant_id uuid not null references komisio_private.similar_stores on delete cascade,
  item_id uuid not null,
  document text not null check (length(document)<=512),
  embedding extensions.vector(512),
  primary key (tenant_id,item_id),
  foreign key (tenant_id,item_id) references public.items(tenant_id,id) on delete cascade
);
alter table komisio_private.similar_stores enable row level security;
alter table komisio_private.similar_items enable row level security;
revoke all on komisio_private.similar_stores, komisio_private.similar_items from public,anon,authenticated,service_role;
create trigger support_read_only_guard before insert or update or delete or truncate
 on komisio_private.similar_stores for each statement execute function komisio_private.guard_support_write();
create trigger support_read_only_guard before insert or update or delete or truncate
 on komisio_private.similar_items for each statement execute function komisio_private.guard_support_write();

-- Purchase descriptions can be supplier notes. Do not copy them or correction metadata.
create function komisio_private.similar_document(t uuid,i uuid) returns text
language sql stable security definer set search_path='' as $$
 select left(coalesce(string_agg(clean,' ' order by priority,clean),''),512)
 from (
   select array_position(array['brand','category','description','size','color','material','condition'],a->>'slug') priority,
     left(trim(regexp_replace(a->>'value','[[:space:]]+',' ','g')),240) clean
   from public.items x
   cross join lateral jsonb_array_elements(komisio_private.item_attributes(x.tenant_id,x.id)) a
   where x.tenant_id=t and x.id=i
   and (a->>'slug' in ('brand','category','size','color','material','condition')
     or (a->>'slug'='description' and x.origin_kind='reception_review'))
   union all
   select 0,left(coalesce(k.labels->>'en',k.slug),80) from public.item_types k
    where k.tenant_id=t and k.slug=(komisio_private.item_classification(t,i)->>'itemType')
 ) f where clean<>'' and clean !~* '(@|https?://|www[.]|([0-9][ .()+-]*){7})'
$$;

-- One reservation per string, deducted before transmission. Never refund uncertain calls.
create function komisio_private.similar_reserve(t uuid,n integer) returns boolean
language plpgsql security definer set search_path='' as $$
declare today date:=(now() at time zone 'UTC')::date;
begin
 if n is null or n not between 1 and 24 or
    (komisio_private.current_store_policy_core(t)#>>'{policy,assistanceEnabled}') is distinct from 'true'
 then return false; end if;
 update komisio_private.similar_stores
 set budget_day=today,used=(case when budget_day=today then used else 0 end)+n
 where tenant_id=t and (case when budget_day=today then used else 0 end)+n<=daily_inputs;
 return found;
end $$;

-- A dedicated worker login can process only assigned tenants. Each page is
-- committed before the provider call. NULL embedding means retry next sweep.
create function komisio_private.similar_page(t uuid,cursor_id uuid,embed boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare rec record; doc text; last_id uuid; pending jsonb:='[]'; n int:=0; ready boolean; available integer;
begin
 if not exists(select 1 from komisio_private.similar_stores where tenant_id=t and worker=session_user)
 then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 for rec in select id from public.items where tenant_id=t and (cursor_id is null or id>cursor_id) order by id limit 24 loop
   last_id:=rec.id; n:=n+1;
   doc:=komisio_private.similar_document(t,last_id);
   if length(doc)<2 then
     delete from komisio_private.similar_items where tenant_id=t and item_id=last_id;
     continue;
   end if;
   insert into komisio_private.similar_items as d(tenant_id,item_id,document) values(t,last_id,doc)
     on conflict (tenant_id,item_id) do update set document=excluded.document,embedding=null
       where d.document is distinct from excluded.document;
   if embed and exists(select from komisio_private.similar_items where tenant_id=t and item_id=last_id and embedding is null) then
     pending:=pending||jsonb_build_array(jsonb_build_object('id',last_id,'text',doc));
   end if;
 end loop;
 select greatest(0,daily_inputs-case when budget_day=(now() at time zone 'UTC')::date then used else 0 end)
 into available from komisio_private.similar_stores where tenant_id=t;
 available:=least(available,jsonb_array_length(pending));
 ready:=available>0 and komisio_private.similar_reserve(t,available);
 return jsonb_build_object('cursor',last_id,'scanned',n,'pending',jsonb_array_length(pending),
   'jobs',case when ready then (select jsonb_agg(value order by ord)
    from jsonb_array_elements(pending) with ordinality as j(value,ord) where ord<=available) else '[]'::jsonb end);
end $$;

create function komisio_private.similar_finish(t uuid,i uuid,doc text,v text)
returns boolean language plpgsql security definer set search_path='' as $$
declare vec extensions.vector(512);
begin
 if not exists(select 1 from komisio_private.similar_stores where tenant_id=t and worker=session_user)
 then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 vec:=v::extensions.vector(512);
 if vec is null or extensions.vector_norm(vec)<=0 then raise exception 'INVALID_VECTOR'; end if;
 update komisio_private.similar_items set embedding=vec
 where tenant_id=t and item_id=i and embedding is null and document=doc
   and doc=komisio_private.similar_document(t,i);
 return found;
end $$;

revoke all on function komisio_private.similar_document(uuid,uuid),
 komisio_private.similar_reserve(uuid,integer),
 komisio_private.similar_page(uuid,uuid,boolean),
 komisio_private.similar_finish(uuid,uuid,text,text)
 from public,anon,authenticated,service_role;

create function public.reserve_similar_query(p_tenant uuid) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin','staff')
 then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if not exists(select from komisio_private.similar_items where tenant_id=p_tenant and embedding is not null)
 then return false; end if;
 return komisio_private.similar_reserve(p_tenant,1);
end $$;

-- Exact store-local cosine and keyword retrieval. Rank before joining the live
-- commercial facts. Never interpret similarity as a probability or a price.
create function public.similar_reception_items(p_tenant uuid,p_query text,p_vector text default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare q text:=lower(trim(p_query)); vec extensions.vector(512); rows jsonb; store_code text;
begin
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin','staff')
 then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 if q is null or length(q) not between 2 and 512 or length(p_vector)>20000
 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 if not exists(select from komisio_private.similar_stores where tenant_id=p_tenant)
 then return null; end if;
 if p_vector is not null then
   vec:=p_vector::extensions.vector(512);
   if extensions.vector_norm(vec)<=0 then raise exception 'INVALID_VECTOR'; end if;
 end if;
 store_code:=komisio_private.store_currency(p_tenant);
 with scored as materialized (
   select item_id,document,
    case when strpos(lower(document),q)>0 then 1.0 else extensions.similarity(lower(document),q) end lexical,
    1-(embedding operator(extensions.<=>) vec) semantic
   from komisio_private.similar_items where tenant_id=p_tenant
 ), candidates as materialized (
   select *,greatest(lexical*0.85,coalesce(semantic,0)*0.75+lexical*0.25) score
   from scored where lexical>=0.18 or semantic>=0.45
   order by score desc,item_id limit 40
 ), facts as (
   select c.*,i.accepted_at,priced.price_ore,sale.sold_at,sale.sold_ore,
    komisio_private.item_period_state(p_tenant,c.item_id) period
   from candidates c join public.items i on i.tenant_id=p_tenant and i.id=c.item_id
   left join lateral (
     select p.price_ore from public.item_prices p where p.tenant_id=p_tenant and p.item_id=c.item_id
     order by p.set_at,p.seq limit 1
   ) priced on true
   left join lateral (
     select s.occurred_at sold_at,l.price_ore sold_ore
     from public.sale_lines l join public.sales s on s.tenant_id=l.tenant_id and s.id=l.sale_id
     where l.tenant_id=p_tenant and l.item_id=c.item_id and s.status='completed' and s.currency=store_code
     and not exists(select from public.sale_returns r where r.tenant_id=p_tenant and r.sale_line_id=l.id)
     order by s.occurred_at desc,l.id limit 1
   ) sale on true
   where c.document=komisio_private.similar_document(p_tenant,c.item_id)
   order by c.score desc,i.accepted_at desc,c.item_id limit 6
 )
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',item_id,'title',document,'acceptedOre',price_ore,'soldOre',sold_ore,
   'state',case when sold_at is not null then 'sold'
      when period->>'kind' in ('period_ended','period_end_corrected') then 'ended' else 'stock' end,
   'days',greatest(0,floor(extract(epoch from (coalesce(sold_at,
      case when period->>'kind' in ('period_ended','period_end_corrected') then (period->>'occurredAt')::timestamptz end,now())
      -accepted_at))/86400))::integer
 ) order by score desc,accepted_at desc,item_id),'[]'::jsonb) into rows from facts;
 return jsonb_build_object('currency',store_code,'matches',rows);
end $$;
revoke all on function public.reserve_similar_query(uuid),public.similar_reception_items(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.reserve_similar_query(uuid),public.similar_reception_items(uuid,text,text) to authenticated;
