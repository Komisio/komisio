-- Keep old clients on the original contract. The registration command may
-- return submitted for a replay or a pending application under a different id.
create function public.submit_seller_registration_with_result(
 p_token text,p_id uuid,p_name text,p_phone text,p_agreement uuid,p_translation uuid,
 p_accepted boolean,p_mail_setting uuid,p_locale text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=komisio_private.require_identity(); store uuid; existed boolean; result jsonb;
begin
 -- Serialize the observation with the existing command and its tenant lock.
 select t.id into store from public.tenants t join public.seller_registration_links l on l.tenant_id=t.id
 where l.token=p_token for update of t;
 if not found then raise exception 'REGISTRATION_DISABLED'; end if;
 select exists(select 1 from public.seller_registrations where tenant_id=store and id=p_id and user_id=actor) into existed;
 result:=public.submit_seller_registration_in_language(p_token,p_id,p_name,p_phone,p_agreement,p_translation,
  p_accepted,p_mail_setting,p_locale);
 if result->>'state'<>'submitted' then return result; end if;
 return result||jsonb_build_object('created',not existed and exists(
  select 1 from public.seller_registrations where tenant_id=store and id=p_id and user_id=actor));
end $$;
revoke all on function public.submit_seller_registration_with_result(text,uuid,text,text,uuid,uuid,boolean,uuid,text)
 from public,anon,service_role;
grant execute on function public.submit_seller_registration_with_result(text,uuid,text,text,uuid,uuid,boolean,uuid,text) to authenticated;
notify pgrst,'reload schema';
