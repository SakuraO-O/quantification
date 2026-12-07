-- Data detail calculations are generated only by Python and fenced by their exact inputs.
alter table public.source_documents add column evidence_scope jsonb not null default '{}'::jsonb;
alter table public.market_daily add column volume_unit text;
alter table public.market_daily add column raw_close_source_record_id uuid references public.ingestion_source_records;

create function public.data_input_hash(p_security uuid) returns text language sql stable set search_path='' as $$
 select md5(jsonb_build_array(
   (select coalesce(jsonb_agg(to_jsonb(f) order by financial_fact_id),'[]') from public.financial_facts f where security_id=p_security and is_current),
   (select coalesce(jsonb_agg(to_jsonb(d) order by dividend_event_id),'[]') from public.dividend_events d where security_id=p_security and is_current),
   (select coalesce(jsonb_agg(to_jsonb(y) order by fiscal_year),'[]') from public.dividend_year_reviews y where security_id=p_security),
   (select coalesce(jsonb_agg(to_jsonb(m) order by trade_date),'[]') from public.market_daily m where security_id=p_security),
   (select coalesce(jsonb_agg(to_jsonb(s) order by trade_date),'[]') from public.asset_daily_signals s where security_id=p_security),
   (select coalesce(jsonb_agg(jsonb_build_array(source_document_id,content_hash,normalized_facts,evidence_scope) order by source_document_id),'[]') from public.source_documents where security_id=p_security)
 )::text)
$$;
create table public.data_detail_results (
 security_id uuid primary key references public.securities,
 input_hash text not null, payload jsonb not null, calculation_version text not null,
 calculated_at timestamptz not null default now()
);
create table public.data_source_objects (
 security_id uuid references public.securities, category text check(category in ('financial','dividend','market')),
 state text not null default 'pending' check(state in ('normal','pending','failed','paused','ready')),
 last_attempt_at timestamptz,last_success_at timestamptz,consecutive_failures integer not null default 0,
 error text,active_job_id uuid, primary key(security_id,category)
);
create table public.data_jobs (
 job_id uuid primary key default gen_random_uuid(),security_id uuid not null references public.securities,
 category text not null check(category in ('financial','dividend','market','calculation')),
 operation text not null check(operation in ('fetch','check','calculate')),
 state text not null default 'queued' check(state in ('queued','running','succeeded','failed','partial','skipped','expired')),
 trigger_type text not null check(trigger_type in ('schedule','manual','retry')),
 parent_job_id uuid references public.data_jobs, requested_at timestamptz not null default now(),
 scheduled_at timestamptz not null default now(),started_at timestamptz,finished_at timestamptz,
 lease_token uuid,lease_until timestamptz,dispatch_claimed boolean not null default false,
 error text,result jsonb not null default '{}'::jsonb
);
create unique index data_job_active_object on public.data_jobs(security_id,category)
 where state in ('queued','running');
create index data_job_history on public.data_jobs(security_id,category,requested_at desc);

create function public.data_reap() returns void language plpgsql set search_path='' as $$
declare j public.data_jobs;
begin
 for j in select * from public.data_jobs where (state='running' and lease_until<now())
   or (state='queued' and greatest(scheduled_at,requested_at)<now()-interval '20 minutes') for update loop
  update public.data_jobs set state='expired',finished_at=now(),error='任务未按时完成，请手动重试' where job_id=j.job_id;
  if j.operation='fetch' then
   update public.data_source_objects set state='failed',error='任务未按时完成，请手动重试',
     active_job_id=null,consecutive_failures=consecutive_failures+1
    where security_id=j.security_id and category=j.category and active_job_id=j.job_id;
  end if;
 end loop;
end $$;

create function public.data_enqueue(p_security uuid,p_category text,p_operation text,p_trigger text default 'manual')
returns jsonb language plpgsql set search_path='' as $$
declare j public.data_jobs;o public.data_source_objects;
begin
 if p_category not in ('financial','dividend','market','calculation') or p_operation not in ('fetch','check','calculate')
   or (p_category='calculation') is distinct from (p_operation='calculate') then raise exception 'data_invalid_operation';end if;
 perform 1 from public.securities where security_id=p_security and is_active and asset_type='股票' for update;
 if not found then raise exception 'data_stock_missing';end if;
 perform public.data_reap();
 select * into j from public.data_jobs where security_id=p_security and category=p_category and state in ('queued','running');
 if found then
  if p_trigger='retry' and j.state='queued' and j.scheduled_at>now() then
   update public.data_jobs set scheduled_at=now(),dispatch_claimed=false where job_id=j.job_id returning * into j;
  end if;
  return to_jsonb(j)-'lease_token';
 end if;
 if p_category<>'calculation' then
  insert into public.data_source_objects(security_id,category) values(p_security,p_category) on conflict do nothing;
  select * into o from public.data_source_objects where security_id=p_security and category=p_category;
  if p_operation='check' and o.state<>'paused' then raise exception 'data_check_not_required';end if;
  if p_operation='fetch' and o.state='paused' then raise exception 'data_account_paused';end if;
 end if;
 insert into public.data_jobs(security_id,category,operation,trigger_type)
  values(p_security,p_category,p_operation,p_trigger) returning * into j;
 if p_category<>'calculation' then
  update public.data_source_objects set active_job_id=j.job_id where security_id=p_security and category=p_category;
 end if;
 return to_jsonb(j)-'lease_token';
end $$;
create function public.data_dispatch_claim(p_job uuid) returns boolean language plpgsql set search_path='' as $$
begin
 update public.data_jobs set dispatch_claimed=true where job_id=p_job and state='queued'
   and scheduled_at<=now() and not dispatch_claimed;
 return found;
end $$;
create function public.data_dispatch_failed(p_job uuid,p_error text) returns void language plpgsql set search_path='' as $$
begin
 -- An ambiguous dispatch remains queued. The scheduled drainer can claim it once.
 update public.data_jobs set error=left(p_error,1500) where job_id=p_job and state='queued';
end $$;
create function public.data_claim(p_job uuid default null) returns jsonb language plpgsql set search_path='' as $$
declare j public.data_jobs;
begin
 perform public.data_reap();
 select * into j from public.data_jobs where state='queued' and scheduled_at<=now()
  and (p_job is null or job_id=p_job) order by scheduled_at for update skip locked limit 1;
 if not found then return null;end if;
 update public.data_jobs set state='running',started_at=now(),lease_token=gen_random_uuid(),lease_until=now()+interval '15 minutes'
  where job_id=j.job_id returning * into j;
 if j.operation='fetch' then update public.data_source_objects set last_attempt_at=j.started_at
  where security_id=j.security_id and category=j.category and active_job_id=j.job_id;end if;
 return to_jsonb(j);
end $$;
create function public.data_finish(p_job uuid,p_lease uuid,p_result jsonb) returns jsonb language plpgsql set search_path='' as $$
declare j public.data_jobs;next_job uuid;failures integer;outcome text;
begin
 select * into j from public.data_jobs where job_id=p_job for update;
 if j.state<>'running' or j.lease_token is distinct from p_lease or j.lease_until<now() then
  update public.data_jobs set result=jsonb_set(result,'{late_receipts}',coalesce(result->'late_receipts','[]')||jsonb_build_array(jsonb_build_object('received_at',now(),'result',p_result))) where job_id=p_job;
  return jsonb_build_object('stale',true);
 end if;
 outcome:=p_result->>'status';
 if outcome not in ('succeeded','failed','partial','skipped') then raise exception 'data_invalid_result';end if;
 update public.data_jobs set state=outcome,finished_at=now(),result=p_result,error=p_result->>'error' where job_id=p_job;
 if j.operation='check' then
  update public.data_source_objects set state=case when outcome='succeeded' then 'ready' else 'paused' end,
   error=case when outcome='succeeded' then '连接恢复，尚未重新获取数据' else p_result->>'error' end,active_job_id=null
   where security_id=j.security_id and category=j.category and active_job_id=j.job_id;
 elsif j.operation='fetch' then
  if outcome in ('succeeded','skipped') then
   update public.data_source_objects set state='normal',last_success_at=now(),consecutive_failures=0,error=null,active_job_id=null
    where security_id=j.security_id and category=j.category and active_job_id=j.job_id;
  else
   update public.data_source_objects set state=case when coalesce((p_result->>'account_error')::boolean,false) then 'paused' else 'failed' end,
    consecutive_failures=consecutive_failures+1,error=p_result->>'error',active_job_id=null
    where security_id=j.security_id and category=j.category and active_job_id=j.job_id returning consecutive_failures into failures;
   if failures<3 and not coalesce((p_result->>'configuration_error')::boolean,false) and not coalesce((p_result->>'account_error')::boolean,false) then
    insert into public.data_jobs(security_id,category,operation,trigger_type,parent_job_id,scheduled_at)
     values(j.security_id,j.category,'fetch','retry',j.job_id,now()+interval '5 minutes') returning job_id into next_job;
    update public.data_source_objects set active_job_id=next_job where security_id=j.security_id and category=j.category;
   end if;
  end if;
 end if;
 return jsonb_build_object('stale',false);
end $$;
create function public.data_store_result(p_security uuid,p_hash text,p_payload jsonb,p_version text)
returns boolean language plpgsql set search_path='' as $$
begin
 perform 1 from public.securities where security_id=p_security for update;
 if public.data_input_hash(p_security)<>p_hash then return false;end if;
 insert into public.data_detail_results(security_id,input_hash,payload,calculation_version)
 values(p_security,p_hash,p_payload,p_version) on conflict(security_id) do update set
  input_hash=excluded.input_hash,payload=excluded.payload,calculation_version=excluded.calculation_version,calculated_at=now();
 return true;
end $$;

-- Late source workers cannot mutate facts after another attempt or a manual edit.
create function public.data_write_guard() returns trigger language plpgsql set search_path='' as $$
declare headers jsonb;job public.data_jobs;sid uuid;target_category text;record jsonb;
begin
 headers:=coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
 record:=case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end;
 if headers->>'x-data-job' is not null then
  select * into job from public.data_jobs where job_id=(headers->>'x-data-job')::uuid;
  if job.state is distinct from 'running' or job.lease_token::text is distinct from headers->>'x-data-lease'
     or job.lease_until<now() then raise exception 'data_stale_worker';end if;
  if job.operation<>'fetch' then raise exception 'data_wrong_operation';end if;
  if (tg_table_name in ('financial_facts','fundamental_assessments') and job.category<>'financial')
     or (tg_table_name='dividend_events' and job.category<>'dividend')
     or (tg_table_name in ('market_daily','asset_daily_signals') and job.category<>'market') then raise exception 'data_wrong_category';end if;
  if record->>'security_id' is not null and record->>'security_id'<>job.security_id::text then raise exception 'data_wrong_object';end if;
 else
  if tg_table_name in ('source_documents','ingestion_source_records') then return new;end if;
  sid:=(record->>'security_id')::uuid;
  target_category:=case tg_table_name when 'fundamental_assessments' then 'financial' when 'financial_facts' then 'financial' when 'dividend_events' then 'dividend' else 'market' end;
  if exists(select 1 from public.data_jobs where security_id=sid and data_jobs.category=target_category
    and operation='fetch' and state='running' and lease_until>now()) then raise exception 'data_object_busy';end if;
 end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
create trigger data_source_guard before insert or update or delete on public.financial_facts for each row execute function public.data_write_guard();
create trigger data_source_guard before insert or update or delete on public.dividend_events for each row execute function public.data_write_guard();
create trigger data_source_guard before insert or update or delete on public.market_daily for each row execute function public.data_write_guard();
create trigger data_source_guard before insert or update or delete on public.asset_daily_signals for each row execute function public.data_write_guard();

alter table public.data_jobs enable row level security;
alter table public.data_source_objects enable row level security;
alter table public.data_detail_results enable row level security;
revoke all on public.data_jobs,public.data_source_objects,public.data_detail_results from public,anon,authenticated;
grant all on public.data_jobs,public.data_source_objects,public.data_detail_results to service_role;
do $$ declare f regprocedure;begin
 for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname in
  ('data_input_hash','data_reap','data_enqueue','data_claim','data_finish','data_dispatch_claim','data_dispatch_failed','data_store_result','data_write_guard') loop
  execute format('revoke all on function %s from public, anon, authenticated',f);
  execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;

create trigger data_source_guard before insert or update on public.fundamental_assessments for each row execute function public.data_write_guard();
create trigger data_source_guard before insert or update on public.source_documents for each row execute function public.data_write_guard();
create trigger data_source_guard before insert or update on public.ingestion_source_records for each row execute function public.data_write_guard();
