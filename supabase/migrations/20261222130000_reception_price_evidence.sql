-- Guide queries rank actual sales before applying any result limit. An influx
-- of unsold items must not crowd prior sales out of the evidence.
create function public.similar_reception_sales(p_tenant uuid,p_query text,p_vector text default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
 q text:=lower(trim(p_query));
 vec extensions.vector(512);
 rows jsonb:='[]';
 m record;
 store_code text;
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
 -- insight_sales filters out returns, future and incomplete sales, and
 -- selects at most one completed sale per item in the store currency.
 for m in
 with scored as materialized (
   select x.item_id,x.document,s.sold_at,s.price_ore sold_ore,i.accepted_at,
    case when strpos(lower(x.document),q)>0 then 1.0 else extensions.similarity(lower(x.document),q) end lexical,
    1-(x.embedding operator(extensions.<=>) vec) semantic
   from komisio_private.insight_sales(p_tenant,store_code) s
   join komisio_private.similar_items x on x.tenant_id=p_tenant and x.item_id=s.item_id
   join public.items i on i.tenant_id=p_tenant and i.id=s.item_id
   where s.sold_at>=now()-interval '8760 hours' and s.price_ore>0
     and length(trim(x.document))>=2
 )
 select *,greatest(lexical*0.85,coalesce(semantic,0)*0.75+lexical*0.25) score
 from scored where lexical>=0.18 or semantic>=0.45
 order by score desc,sold_at desc,item_id
 loop
   -- Check live text only until the six best current documents are found.
   continue when m.document is distinct from komisio_private.similar_document(p_tenant,m.item_id);
   rows:=rows||jsonb_build_object(
   'id',m.item_id,'title',m.document,'soldOre',m.sold_ore,'state','sold',
   'soldDate',(m.sold_at at time zone 'UTC')::date,
   'acceptedOre',(select p.price_ore from public.item_prices p
     where p.tenant_id=p_tenant and p.item_id=m.item_id order by p.set_at,p.seq limit 1),
   'days',greatest(0,floor(extract(epoch from (m.sold_at-m.accepted_at))/86400))::integer
   );
   exit when jsonb_array_length(rows)=6;
 end loop;
 return jsonb_build_object('currency',store_code,'matches',rows);
end $$;

revoke all on function public.similar_reception_sales(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.similar_reception_sales(uuid,text,text) to authenticated;
