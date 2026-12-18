-- Closing the submission channel leaves the historical recipient in place.
alter table public.platform_settings
  add column central_app_submissions_closed boolean not null default false;

create function komisio_private.close_central_app_submissions() returns void
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('central-app-intake', 0));
  update public.platform_settings set central_app_submissions_closed = true
    where only_row and not central_app_submissions_closed;
  if not exists (select 1 from public.platform_settings where only_row and central_app_submissions_closed) then
    raise exception 'CENTRAL_INTAKE_CLOSURE_FAILED';
  end if;
end $$;
revoke all on function komisio_private.close_central_app_submissions() from public, anon, authenticated, service_role;

create or replace function public.host_central_app_intake() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_platform_host() then raise exception 'FORBIDDEN' using errcode='42501'; end if;
  return (select jsonb_build_object('tenantId',central_app_tenant_id,'revision',central_app_revision,
    'submissionsClosed',central_app_submissions_closed) from public.platform_settings where only_row);
end $$;

alter function public.public_central_app_recipient() set schema komisio_private;
alter function komisio_private.public_central_app_recipient() rename to central_app_fulfillment_recipient;
revoke all on function komisio_private.central_app_fulfillment_recipient() from public, anon, authenticated, service_role;

create function public.public_central_app_recipient() returns jsonb
language sql stable security definer set search_path = '' as $$
  select komisio_private.central_app_fulfillment_recipient() from public.platform_settings
   where only_row and not central_app_submissions_closed;
$$;
revoke all on function public.public_central_app_recipient() from public;
grant execute on function public.public_central_app_recipient() to anon, authenticated;

-- A paused recipient may have pending work. A retired channel has no queue.
create function public.central_app_queue_context() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('closed', central_app_submissions_closed,
    'recipient', public.public_central_app_recipient()->>'id')
  from public.platform_settings where only_row;
$$;
revoke all on function public.central_app_queue_context() from public, anon;
grant execute on function public.central_app_queue_context() to authenticated;

-- The submission check follows the owner-bound exact-replay check and shared
-- intake lock. Shorter signatures call these two canonical implementations.
do $migration$
declare
  fn regprocedure;
  definition text;
  previous text := 'select central_app_tenant_id from public.platform_settings where only_row';
begin
  foreach fn in array array[
    'public.submit_external_item_request(uuid,uuid,text,text,text,text,numeric,text,uuid[],text,text)'::regprocedure,
    'public.submit_central_item_request(uuid,uuid,text,text,text,text,numeric,text,uuid[],text,text,uuid,text)'::regprocedure
  ] loop
    definition := pg_get_functiondef(fn);
    if length(definition) - length(replace(definition, previous, '')) <> length(previous) then
      raise exception 'Unexpected submission gate in %', fn;
    end if;
    execute replace(definition, previous, previous || ' and not central_app_submissions_closed');
  end loop;

  -- Optional guest evidence is normally skipped when expired. Once intake
  -- closes, skip it too and let the submission RPC reconcile any exact retry.
  fn := 'public.adopt_guest_photo_analysis(uuid,text,uuid,uuid[])'::regprocedure;
  definition := pg_get_functiondef(fn);
  previous := 'perform komisio_private.lock_external_owner(uid);';
  if position(previous in definition) = 0 then raise exception 'Unexpected guest evidence gate'; end if;
  execute replace(definition, previous, previous || $skip$
 if exists(select 1 from public.platform_settings where only_row and central_app_submissions_closed) then return null; end if;$skip$);

  fn := 'public.reserve_external_item_photo(uuid,text,integer)'::regprocedure;
  definition := pg_get_functiondef(fn);
  previous := 'if (select count(*) from public.external_item_photos';
  if position(previous in definition) = 0 then raise exception 'Unexpected photo reservation gate'; end if;
  execute replace(definition, previous, $closed$
 perform pg_advisory_xact_lock_shared(hashtextextended('central-app-intake', 0));
 if exists(select 1 from public.platform_settings where only_row and central_app_submissions_closed) then raise exception 'STORE_UNAVAILABLE'; end if;
 $closed$ || previous);

  previous := 'public.public_central_app_recipient()';
  foreach fn in array array[
    'public.request_central_payout(uuid,uuid,uuid,bigint,jsonb)'::regprocedure,
    'public.save_central_payout_preference(uuid,uuid,uuid,uuid,jsonb)'::regprocedure,
    'public.my_seller_payouts_page(uuid,uuid,integer)'::regprocedure
  ] loop
    definition := pg_get_functiondef(fn);
    if position(previous in definition) = 0 then raise exception 'Unexpected payout gate in %', fn; end if;
    execute replace(definition, previous, 'komisio_private.central_app_fulfillment_recipient()');
  end loop;
end
$migration$;
