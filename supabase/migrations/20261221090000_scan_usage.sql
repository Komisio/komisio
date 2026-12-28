-- Provider telemetry only. No item identifiers, content or coordinates.
create table komisio_private.scan_usage_daily (
  day date not null,
  owner_id uuid not null references auth.users on delete cascade,
  purpose text not null check (purpose in ('wardrobe','private','public')),
  model text not null check (model ~ '^[a-z0-9.-]{1,64}$'),
  calls bigint not null,
  completed bigint not null,
  images bigint not null,
  input_tokens bigint not null,
  cached_tokens bigint not null,
  unknown_cache bigint not null,
  output_tokens bigint not null,
  list_nano bigint not null,
  saved_nano bigint not null,
  primary key(day,owner_id,purpose,model)
);
alter table komisio_private.scan_usage_daily enable row level security;
revoke all on komisio_private.scan_usage_daily from public,anon,authenticated,service_role;
create trigger support_read_only_guard before insert or update or delete or truncate
 on komisio_private.scan_usage_daily for each statement execute function komisio_private.guard_support_write();

create function public.record_scan_usage(
 p_purpose text,p_model text,p_images integer,p_input integer,p_cached integer,
 p_output integer,p_list bigint,p_saved bigint,p_completed boolean
) returns void language plpgsql security definer set search_path='' as $$
declare uid uuid:=komisio_private.finds_owner();
begin
 if (p_images between 1 and 3 and p_input between 0 and 1000000
     and coalesce(p_cached,0) between 0 and p_input and p_output between 0 and 1000000
     and p_list between 0 and 10000000000 and p_saved between 0 and p_list
     and (coalesce(p_cached,0)>0 or p_saved=0) and p_completed is not null) is not true
 then raise exception 'INVALID_INPUT' using errcode='22023'; end if;
 insert into komisio_private.scan_usage_daily as d
  (day,owner_id,purpose,model,calls,completed,images,input_tokens,cached_tokens,unknown_cache,output_tokens,list_nano,saved_nano)
 values ((now() at time zone 'UTC')::date,uid,p_purpose,p_model,1,p_completed::integer,p_images,p_input,
   coalesce(p_cached,0),(p_cached is null)::integer,p_output,p_list,p_saved)
 on conflict (day,owner_id,purpose,model) do update set
   calls=d.calls+1, completed=d.completed+excluded.completed, images=d.images+excluded.images,
   input_tokens=d.input_tokens+excluded.input_tokens, cached_tokens=d.cached_tokens+excluded.cached_tokens,
   unknown_cache=d.unknown_cache+excluded.unknown_cache, output_tokens=d.output_tokens+excluded.output_tokens,
   list_nano=d.list_nano+excluded.list_nano, saved_nano=d.saved_nano+excluded.saved_nano;
end $$;

create function public.host_scan_usage() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare today date:=(now() at time zone 'UTC')::date;
begin
 if public.is_platform_host() is not true or exists(select 1 from komisio_private.current_support_visit())
 then raise exception 'FORBIDDEN' using errcode='42501'; end if;
 return (select coalesce(jsonb_agg(jsonb_build_object(
   'day',day,'account',left(encode(sha256(convert_to('scan:'||owner_id::text,'UTF8')),'hex'),12),
   'purpose',purpose,'model',model,'calls',calls,'completed',completed,'images',images,
   'input',input_tokens,'cached',cached_tokens,'unknown',unknown_cache,'output',output_tokens,
   'list',list_nano,'saved',saved_nano
 ) order by day desc,owner_id,purpose,model),'[]'::jsonb)
 from komisio_private.scan_usage_daily where day between today-29 and today);
end $$;
revoke all on function public.record_scan_usage(text,text,integer,integer,integer,integer,bigint,bigint,boolean),
 public.host_scan_usage() from public,anon,authenticated,service_role;
grant execute on function public.record_scan_usage(text,text,integer,integer,integer,integer,bigint,bigint,boolean),
 public.host_scan_usage() to authenticated;
