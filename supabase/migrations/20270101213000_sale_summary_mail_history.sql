-- Former members keep a reference without exposing subsequent profile changes.
create or replace function public.sale_summary_mail_history(p_tenant uuid,p_sale uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare history jsonb;
begin
 perform komisio_private.require_identity();
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin','staff') then
  raise exception 'FORBIDDEN' using errcode='42501';
 end if;
 select jsonb_agg(jsonb_build_object(
   'actor',case when nullif(btrim(u.display_name),'') is not null and position('@' in u.display_name)=0
     then btrim(u.display_name)||' ('||left(a.actor_id::text,8)||')'
     else left(a.actor_id::text,8) end,
   'at',a.requested_at,'status',coalesce(r.status,'unconfirmed'))
   order by a.requested_at desc,a.id)
 into history
 from komisio_private.sale_summary_attempts a
 left join komisio_private.sale_summary_reports r on r.attempt_id=a.id
 left join public.tenant_members m on m.tenant_id=a.tenant_id and m.user_id=a.actor_id
 left join public.user_profiles u on u.user_id=m.user_id
 where a.tenant_id=p_tenant and a.sale_id=p_sale;
 return coalesce(history,'[]'::jsonb);
end $$;
