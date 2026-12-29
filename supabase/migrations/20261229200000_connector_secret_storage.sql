-- Connector codes and tokens are stored as a hash of the digest SQL accepts,
-- and exchange_connector_code takes the PKCE verifier and computes the S256
-- challenge itself. See docs/HOSTED-MCP.md, "Replay and leaks".
--
-- Existing rows are converted in place, so connected assistants keep working.
-- exchange_connector_code renames a parameter: until the application and this
-- migration are both deployed a new connection fails and can be retried;
-- existing connections are unaffected.
-- No code or token may be written between the conversion and the new functions.
do $$ begin lock table public.connector_codes,public.connector_tokens in access exclusive mode; end $$;

create function komisio_private.connector_stored_hash(p_digest text) returns text language sql immutable set search_path='' as $$
 select encode(sha256(convert_to(p_digest,'UTF8')),'hex')
$$;
-- RFC 7636 S256: base64url(sha256(verifier)) without padding.
create function komisio_private.connector_pkce_challenge(p_verifier text) returns text language sql immutable set search_path='' as $$
 select translate(encode(sha256(convert_to(p_verifier,'UTF8')),'base64'),'+/=','-_')
$$;
revoke all on function komisio_private.connector_stored_hash(text),komisio_private.connector_pkce_challenge(text) from public,anon,authenticated;

update public.connector_codes set code_hash=komisio_private.connector_stored_hash(code_hash);
update public.connector_tokens set token_hash=komisio_private.connector_stored_hash(token_hash);
comment on column public.connector_codes.code_hash is 'SHA-256 of the digest the caller presents; not itself accepted as a credential.';
comment on column public.connector_tokens.token_hash is 'SHA-256 of the digest the caller presents; not itself accepted as a credential.';

create or replace function public.authorize_connector(p_id uuid,p_tenant uuid,p_client uuid,p_redirect_uri text,p_scopes text[],p_code_challenge text,p_code_hash text,p_aal text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare uid uuid:=komisio_private.require_identity(); c public.connector_clients; g public.connector_grants;
begin
 if coalesce(public.tenant_role(p_tenant),'') not in ('owner','admin','staff','readonly') then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 select * into c from public.connector_clients where id=p_client;
 if not found or p_redirect_uri is null or not (p_redirect_uri=any(c.redirect_uris)) then raise exception 'INVALID_INPUT'; end if;
 if p_id is null or p_scopes is null or cardinality(p_scopes) not between 1 and 20 or (select count(distinct s) from unnest(p_scopes) s)<>cardinality(p_scopes)
  or exists(select 1 from unnest(p_scopes) s where not (s=any(komisio_private.connector_scopes())))
  or p_code_challenge !~ '^[A-Za-z0-9_-]{43,128}$' or p_code_hash !~ '^[0-9a-f]{64}$' or p_aal not in ('aal1','aal2') then raise exception 'INVALID_INPUT'; end if;
 if exists(select 1 from public.connector_grants where id=p_id) then raise exception 'REQUEST_CONFLICT'; end if;
 insert into public.connector_grants(id,tenant_id,user_id,client_id,scopes,aal) values(p_id,p_tenant,uid,p_client,p_scopes,p_aal) returning * into g;
 insert into public.connector_codes(code_hash,grant_id,redirect_uri,code_challenge,expires_at) values(komisio_private.connector_stored_hash(p_code_hash),p_id,p_redirect_uri,p_code_challenge,now()+interval '10 minutes');
 perform komisio_private.record_access(p_tenant,'connector.authorized',p_id,jsonb_build_object('client',c.name,'scopes',to_jsonb(p_scopes)));
 return komisio_private.connector_grant_state(g);
end $$;

-- Same argument types as before, another meaning for the fourth: replaced, not overloaded.
drop function public.exchange_connector_code(text,uuid,text,text,text,text);
create function public.exchange_connector_code(p_code_hash text,p_client uuid,p_redirect_uri text,p_code_verifier text,p_access_hash text,p_refresh_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare k public.connector_codes; g public.connector_grants; expires timestamptz:=now()+interval '1 hour';
begin
 if p_code_verifier is null or p_code_verifier !~ '^[A-Za-z0-9._~-]{43,128}$'
  or p_access_hash !~ '^[0-9a-f]{64}$' or p_refresh_hash !~ '^[0-9a-f]{64}$' or p_access_hash=p_refresh_hash then raise exception 'INVALID_INPUT'; end if;
 select * into k from public.connector_codes where code_hash=komisio_private.connector_stored_hash(p_code_hash) for update;
 if not found then raise exception 'CONNECTOR_CODE_INVALID' using errcode='42501'; end if;
 select * into g from public.connector_grants where id=k.grant_id for update;
 if k.used_at is not null then raise exception 'CONNECTOR_CODE_REUSED' using errcode='42501'; end if;
 if k.expires_at<=now() or g.revoked_at is not null or g.client_id is distinct from p_client or k.redirect_uri is distinct from p_redirect_uri
  or k.code_challenge is distinct from komisio_private.connector_pkce_challenge(p_code_verifier) then
  raise exception 'CONNECTOR_CODE_INVALID' using errcode='42501';
 end if;
 update public.connector_codes set used_at=now() where code_hash=k.code_hash;
 insert into public.connector_tokens(token_hash,grant_id,kind,expires_at) values
  (komisio_private.connector_stored_hash(p_access_hash),g.id,'access',expires),
  (komisio_private.connector_stored_hash(p_refresh_hash),g.id,'refresh',now()+interval '30 days');
 return komisio_private.connector_token_state(g,expires);
end $$;
revoke all on function public.exchange_connector_code(text,uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.exchange_connector_code(text,uuid,text,text,text,text) to anon,authenticated;

create or replace function public.refresh_connector_token(p_refresh_hash text,p_client uuid,p_access_hash text,p_new_refresh_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare t public.connector_tokens; g public.connector_grants; expires timestamptz:=now()+interval '1 hour';
begin
 if p_access_hash !~ '^[0-9a-f]{64}$' or p_new_refresh_hash !~ '^[0-9a-f]{64}$' or p_access_hash=p_new_refresh_hash then raise exception 'INVALID_INPUT'; end if;
 select * into t from public.connector_tokens where token_hash=komisio_private.connector_stored_hash(p_refresh_hash) and kind='refresh' for update;
 if not found then raise exception 'CONNECTOR_TOKEN_INVALID' using errcode='42501'; end if;
 select * into g from public.connector_grants where id=t.grant_id for update;
 if t.used_at is not null then raise exception 'CONNECTOR_TOKEN_REUSED' using errcode='42501'; end if;
 if g.revoked_at is not null then raise exception 'CONNECTOR_REVOKED' using errcode='42501'; end if;
 if t.expires_at<=now() or g.client_id is distinct from p_client then raise exception 'CONNECTOR_TOKEN_INVALID' using errcode='42501'; end if;
 update public.connector_tokens set used_at=now() where token_hash=t.token_hash;
 insert into public.connector_tokens(token_hash,grant_id,kind,expires_at) values
  (komisio_private.connector_stored_hash(p_access_hash),g.id,'access',expires),
  (komisio_private.connector_stored_hash(p_new_refresh_hash),g.id,'refresh',now()+interval '30 days');
 return komisio_private.connector_token_state(g,expires);
end $$;

create or replace function public.void_connector_secret(p_hash text) returns void
language plpgsql security definer set search_path='' as $$
declare gid uuid; stored text;
begin
 if p_hash !~ '^[0-9a-f]{64}$' then raise exception 'INVALID_INPUT'; end if;
 stored:=komisio_private.connector_stored_hash(p_hash);
 select grant_id into gid from public.connector_codes where code_hash=stored;
 if gid is null then select grant_id into gid from public.connector_tokens where token_hash=stored; end if;
 if gid is not null then update public.connector_grants set revoked_at=coalesce(revoked_at,now()) where id=gid; end if;
end $$;

-- connector_call reaches the grant through this function and needs no change.
create or replace function komisio_private.connector_grant_for(p_access_hash text) returns public.connector_grants
language plpgsql stable set search_path='' as $$
declare t public.connector_tokens; g public.connector_grants;
begin
 if p_access_hash !~ '^[0-9a-f]{64}$' then raise exception 'CONNECTOR_TOKEN_INVALID' using errcode='42501'; end if;
 select * into t from public.connector_tokens where token_hash=komisio_private.connector_stored_hash(p_access_hash) and kind='access';
 if not found or t.expires_at<=now() then raise exception 'CONNECTOR_TOKEN_INVALID' using errcode='42501'; end if;
 select * into g from public.connector_grants where id=t.grant_id;
 if g.revoked_at is not null then raise exception 'CONNECTOR_REVOKED' using errcode='42501'; end if;
 return g;
end $$;
create or replace function public.connector_token_info(p_access_hash text) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare g public.connector_grants:=komisio_private.connector_grant_for(p_access_hash);
begin
 return komisio_private.connector_token_state(g,(select t.expires_at from public.connector_tokens t where t.token_hash=komisio_private.connector_stored_hash(p_access_hash)));
end $$;
