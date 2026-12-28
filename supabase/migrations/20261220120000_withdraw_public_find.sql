-- Authors can withdraw an item even if the device's index has been cleared.
create function public.my_shared_finds(p_store uuid,p_offset integer default 0)
returns table(id uuid,public_id uuid,observed_at timestamptz,currency text,item jsonb)
language plpgsql stable security definer set search_path='' as $$
declare uid uuid:=komisio_private.finds_owner();
begin
 return query select f.id,f.public_id,f.observed_at,f.currency,f.item
 from komisio_private.finds f
 where f.owner_id=uid and f.store_id=p_store and f.public_id is not null
 and f.observed_at>now()-interval '168 hours'
 order by f.observed_at desc,f.id limit 25 offset greatest(p_offset,0);
end $$;

create function public.withdraw_my_find(p_store uuid,p_id uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare uid uuid:=komisio_private.finds_owner();
begin
 update komisio_private.finds set public_id=null
 where owner_id=uid and store_id=p_store and id=p_id and public_id is not null;
 -- Missing or previously withdrawn IDs reveal nothing about another account.
 return true;
end $$;
revoke all on function public.my_shared_finds(uuid,integer),public.withdraw_my_find(uuid,uuid) from public,anon;
grant execute on function public.my_shared_finds(uuid,integer),public.withdraw_my_find(uuid,uuid) to authenticated;
