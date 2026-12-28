-- Server-funded model calls share one UTC monthly ceiling. Never store
-- prompts, subject identifiers, secrets or responses in the spend ledger.
create table komisio_private.host_ai_spend (
  id uuid primary key default gen_random_uuid(),
  month_utc date not null,
  kind text not null check (kind in ('responses','embeddings','opening')),
  reserved_nano bigint not null check(reserved_nano>0),
  charged_nano bigint check(charged_nano>=0),
  created_at timestamptz not null default now()
);
create index host_ai_spend_month on komisio_private.host_ai_spend(month_utc);
alter table komisio_private.host_ai_spend enable row level security;
create trigger support_read_only_guard before insert or update or delete or truncate
 on komisio_private.host_ai_spend for each statement execute function komisio_private.guard_support_write();
revoke all on komisio_private.host_ai_spend from public,anon,authenticated,service_role;

create function public.host_ai_reserve(p_kind text,p_nano bigint,p_limit_usd integer)
returns uuid language plpgsql security definer set search_path='' as $$
declare m date:=date_trunc('month',clock_timestamp() at time zone 'UTC')::date;
 current_nano numeric; ticket uuid;
begin
 perform komisio_private.require_seller_ai_server();
 if (p_kind in ('responses','embeddings') and p_nano between 1 and 2000000000
    and p_limit_usd between 1 and 100000) is not true then raise exception 'INVALID_INPUT';end if;
 perform pg_advisory_xact_lock(hashtextextended('komisio:host-ai-spend',0));
 select coalesce(sum(coalesce(charged_nano,reserved_nano)),0) into current_nano
   from komisio_private.host_ai_spend where month_utc=m;
 if current_nano+p_nano>p_limit_usd::bigint*1000000000 then return null;end if;
 insert into komisio_private.host_ai_spend(month_utc,kind,reserved_nano)
 values(m,p_kind,p_nano) returning id into ticket;
 return ticket;
end $$;

create function public.host_ai_settle(p_ticket uuid,p_nano bigint)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 perform komisio_private.require_seller_ai_server();
 if (p_nano between 0 and 2000000000) is not true then raise exception 'INVALID_INPUT';end if;
 update komisio_private.host_ai_spend set charged_nano=p_nano
 where id=p_ticket and charged_nano is null and p_nano<=reserved_nano;
 return found;
end $$;

-- Distinct opt-in from text-only search and the dedicated self-hosted indexer.
alter table komisio_private.similar_stores add column hosted_vectors boolean not null default false;
alter table komisio_private.similar_items add column vector_attempt_at timestamptz;

create function public.host_ai_vector_batch(p_tenant uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare available integer; jobs jsonb;
begin
 perform komisio_private.require_seller_ai_server();
 select least(24,daily_inputs-case when budget_day=(now() at time zone 'UTC')::date then used else 0 end)
 into available from komisio_private.similar_stores where tenant_id=p_tenant and hosted_vectors for update;
 if coalesce(available,0)<=0 then return '[]';end if;
 -- Retry a failed batch at most once per hour. This also leases each row
 -- across overlapping jobs. Count the input before sending it.
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'text',doc)),'[]') into jobs from (
  select item_id id,document doc from komisio_private.similar_items
  where tenant_id=p_tenant and embedding is null and length(document) between 2 and 512
   and document !~* '(@|https?://|www[.]|([0-9][ .()+-]*){7})'
   and (vector_attempt_at is null or vector_attempt_at<now()-interval '1 hour')
   and document=komisio_private.similar_document(p_tenant,item_id)
  order by vector_attempt_at nulls first,item_id limit available
 ) pending;
 if jsonb_array_length(jobs)=0 or not komisio_private.similar_reserve(p_tenant,jsonb_array_length(jobs))
 then return '[]';end if;
 update komisio_private.similar_items set vector_attempt_at=now() where tenant_id=p_tenant and item_id in
  (select (j->>'id')::uuid from jsonb_array_elements(jobs) j);
 return jobs;
end $$;

create function public.host_ai_save_vectors(p_tenant uuid,p_rows jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare n integer;
begin
 perform komisio_private.require_seller_ai_server();
 if not exists(select 1 from komisio_private.similar_stores where tenant_id=p_tenant and hosted_vectors)
 then raise exception 'FORBIDDEN' using errcode='42501';end if;
 if (jsonb_array_length(p_rows) between 1 and 24 and pg_column_size(p_rows)<600000) is not true
 then raise exception 'INVALID_INPUT';end if;
 update komisio_private.similar_items d set embedding=r.vec::extensions.vector(512),vector_attempt_at=null
 from jsonb_to_recordset(p_rows) as r(id uuid,doc text,vec text)
 where d.tenant_id=p_tenant and d.item_id=r.id and d.document=r.doc and d.embedding is null
   and d.vector_attempt_at is not null and length(r.vec)<=20000
   and extensions.vector_norm(r.vec::extensions.vector(512))>0
   and d.document=komisio_private.similar_document(p_tenant,d.item_id);
 get diagnostics n=row_count;
 return n;
end $$;

revoke all on function public.host_ai_reserve(text,bigint,integer),public.host_ai_settle(uuid,bigint),
 public.host_ai_vector_batch(uuid),public.host_ai_save_vectors(uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.host_ai_reserve(text,bigint,integer),public.host_ai_settle(uuid,bigint),
 public.host_ai_vector_batch(uuid),public.host_ai_save_vectors(uuid,jsonb) to anon;
