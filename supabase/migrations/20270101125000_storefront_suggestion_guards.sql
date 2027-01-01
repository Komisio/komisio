create trigger meter_storefront_suggestions after insert on komisio_private.storefront_ai_attempts
 for each row execute function komisio_private.meter_usage('reception_assistance');

-- Only a fingerprint of an encrypted credential. The model is checked separately.
create function komisio_private.storefront_connection_version(box jsonb) returns text
language sql immutable strict set search_path='' as $$
 select encode(sha256(convert_to((box->>'iv')||':'||(box->>'tag')||':'||(box->>'data'),'UTF8')),'hex')
$$;
revoke all on function komisio_private.storefront_connection_version(jsonb) from public,anon,authenticated;
alter table komisio_private.storefront_ai_attempts add column own_revision text;
create function komisio_private.storefront_pin_connection() returns trigger
language plpgsql set search_path='' as $$
begin
 if new.own_key then
  select komisio_private.storefront_connection_version(cipher) into strict new.own_revision
    from public.ai_connections where tenant_id=new.tenant_id;
 end if;
 return new;
end $$;
revoke all on function komisio_private.storefront_pin_connection() from public,anon,authenticated;
create trigger pin_connection before insert on komisio_private.storefront_ai_attempts
 for each row execute function komisio_private.storefront_pin_connection();

alter function public.storefront_suggestion_request(uuid,uuid,uuid,jsonb,text,boolean,boolean) set schema komisio_private;
revoke all on function komisio_private.storefront_suggestion_request(uuid,uuid,uuid,jsonb,text,boolean,boolean) from public,anon,authenticated;
create function public.storefront_suggestion_request(p_tenant uuid,p_item uuid,p_request uuid,p_selection jsonb,
 p_model text,p_own boolean,p_check boolean,p_revision text default null)
 returns boolean language plpgsql security definer set search_path='' as $$
declare revision text;
begin
 perform komisio_private.require_identity();
 perform komisio_private.require_seller_ai_server();
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin') then raise exception 'FORBIDDEN'; end if;
 perform 1 from public.tenants where id=p_tenant for update;
 if public.storefront_draft(p_tenant,p_item) is null then raise exception 'FORBIDDEN'; end if;
 -- No effective default from earlier policies for this separate opt-in.
 if (select policy->'assistanceEnabled' from public.store_policy_versions where tenant_id=p_tenant
      order by version desc limit 1) is distinct from 'true'::jsonb then raise exception 'ASSISTANCE_DISABLED'; end if;
 if p_own then
  select komisio_private.storefront_connection_version(cipher) into revision from public.ai_connections
    where tenant_id=p_tenant and model=p_model and provider='openai' for share;
  if revision is null or revision is distinct from p_revision then raise exception 'ASSISTANCE_DISABLED'; end if;
  if exists(select 1 from komisio_private.storefront_ai_attempts
     where tenant_id=p_tenant and id=p_request and own_revision is distinct from revision)
     then raise exception 'STOREFRONT_CHANGED'; end if;
 end if;
 return komisio_private.storefront_suggestion_request(p_tenant,p_item,p_request,p_selection,p_model,p_own,p_check);
end $$;
revoke all on function public.storefront_suggestion_request(uuid,uuid,uuid,jsonb,text,boolean,boolean,text) from public,anon;
grant execute on function public.storefront_suggestion_request(uuid,uuid,uuid,jsonb,text,boolean,boolean,text) to authenticated;
notify pgrst,'reload schema';
