-- Service-owned A-share identity cache and observation lifecycle.
set local lock_timeout = '3s';

create table public.stock_observation_release (
 singleton boolean primary key default true check (singleton),
 enabled boolean not null default false
);
insert into public.stock_observation_release(singleton) values(true);
alter table public.stock_observation_release enable row level security;
revoke all on public.stock_observation_release from public, anon, authenticated;
grant select on public.stock_observation_release to service_role;

create function public.stock_observation_is_open()
returns boolean language sql stable set search_path='' as $$
 select coalesce((select enabled from public.stock_observation_release where singleton), false)
$$;
revoke all on function public.stock_observation_is_open() from public, anon, authenticated;
grant execute on function public.stock_observation_is_open() to service_role;

create table public.stock_directory (
 symbol text primary key check (symbol ~ '^(sh|sz)[0-9]{6}$'),
 security_id uuid not null unique,
 board text not null check (board in ('主板A股','科创板','深圳A股')),
 name text not null check (length(btrim(name)) > 0),
 listing_date date,
 industry text,
 fetched_at timestamptz not null default now()
);

create table public.stock_observations (
 security_id uuid primary key references public.securities,
 enabled text[] not null check (enabled <@ array['market','valuation','financial','dividend'] and 'market'=any(enabled)),
 publish_ready boolean not null default false,
 registered_at timestamptz not null default now()
);

create table public.stock_observation_tasks (
 task_id uuid primary key default gen_random_uuid(),
 security_id uuid not null references public.securities,
 request_id uuid not null unique,
 kind text not null check (kind in ('add','supplement')),
 actor text not null,
 ranges jsonb not null,
 steps jsonb not null default '{}',
 as_of date,
 job_id uuid references public.data_jobs,
 version_id uuid references public.dashboard_versions,
 created_at timestamptz not null default now()
);
create index stock_observation_tasks_security on public.stock_observation_tasks(security_id, created_at desc);

alter table public.data_jobs drop constraint data_jobs_category_check;
alter table public.data_jobs add constraint data_jobs_category_check
 check(category in ('financial','dividend','market','calculation','observation'));

alter table public.stock_directory enable row level security;
alter table public.stock_observations enable row level security;
alter table public.stock_observation_tasks enable row level security;
revoke all on public.stock_directory, public.stock_observations, public.stock_observation_tasks from public, anon, authenticated;
grant select on public.stock_directory, public.stock_observations, public.stock_observation_tasks to service_role;
create trigger dashboard_input_changed after insert or update or delete on public.stock_observations
 for each statement execute function public.bump_dashboard_input_revision();

create function public.stock_directory_replace(p_board text, p_items jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare count_rows integer;
begin
 if p_board not in ('主板A股','科创板','深圳A股') or jsonb_typeof(p_items) is distinct from 'array' then
  raise exception 'stock_directory_invalid';
 end if;
 count_rows := jsonb_array_length(p_items);
 if count_rows=0 or exists (
  select 1 from jsonb_to_recordset(p_items) as x(symbol text)
  where left(x.symbol,2) is distinct from case when p_board='深圳A股' then 'sz' else 'sh' end
 ) then raise exception 'stock_directory_invalid'; end if;
 perform pg_advisory_xact_lock(hashtext('stock_directory'), hashtext(p_board));
 insert into public.stock_directory(symbol,security_id,board,name,listing_date,industry)
 select x.symbol,x.security_id,p_board,x.name,x.listing_date,x.industry
 from jsonb_to_recordset(p_items) as x(symbol text,security_id uuid,name text,listing_date date,industry text)
 on conflict(symbol) do update set name=excluded.name, listing_date=excluded.listing_date,
  board=excluded.board,industry=excluded.industry,fetched_at=now();
 delete from public.stock_directory d where board=p_board and not exists
  (select 1 from jsonb_array_elements(p_items) x where x->>'symbol'=d.symbol);
 return count_rows;
end $$;

create function public.stock_observation_enqueue(p_symbol text,p_kind text,p_ranges jsonb,
 p_template text,p_request uuid,p_actor text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.securities; d public.stock_directory; t public.stock_observation_tasks;
 coordinator uuid; cats text[];
begin
 perform 1 from public.stock_observation_release where singleton and enabled for share;
 if not found then raise exception 'stock_observation_closed'; end if;
 if p_request is null or p_actor is null or p_kind is null or p_kind not in ('add','supplement')
   or p_symbol is null or p_symbol !~ '^(sh|sz)[0-9]{6}$'
   or jsonb_typeof(p_ranges) is distinct from 'object' or p_ranges='{}' then
  raise exception 'stock_invalid_request';
 end if;
 if (p_kind='add' and not p_ranges?'market')
  or (p_template is not null and p_template not in ('resource_cycle','utility_concession','bank',
    'durable_manufacturing','telecom','insurance'))
  or exists(select 1 from jsonb_each(p_ranges) r where not case r.key
    when 'market' then r.value in ('1'::jsonb,'3'::jsonb,'5'::jsonb)
    when 'valuation' then r.value in ('0'::jsonb,'1'::jsonb)
    when 'financial' then r.value in ('3'::jsonb,'5'::jsonb,'10'::jsonb,'null'::jsonb)
    when 'dividend' then r.value in ('3'::jsonb,'5'::jsonb,'10'::jsonb,'null'::jsonb)
    else false end) then
  raise exception 'stock_invalid_range';
 end if;
 perform pg_advisory_xact_lock(hashtext('stock_observation_enqueue'),hashtext(p_symbol));
 select * into t from public.stock_observation_tasks where request_id=p_request;
 if found then
  if t.actor is distinct from p_actor or t.kind<>p_kind or t.ranges<>p_ranges or not exists(
    select 1 from public.securities where security_id=t.security_id and symbol=p_symbol
  ) then raise exception 'stock_invalid_request'; end if;
  return to_jsonb(t);
 end if;
 select * into s from public.securities where symbol=p_symbol and market='CN' for update;
 if p_kind='add' then
  if s.security_id is not null then
   select * into t from public.stock_observation_tasks where security_id=s.security_id and kind='add';
   if found then return to_jsonb(t); end if;
   raise exception 'stock_already_observed';
  end if;
  select * into d from public.stock_directory where symbol=p_symbol;
  if not found then raise exception 'stock_identity_unavailable'; end if;
  insert into public.securities(security_id,symbol,market,name,asset_type,currency,listing_date,industry_template)
    values(d.security_id,d.symbol,'CN',d.name,'股票','CNY',d.listing_date,p_template) returning * into s;
  insert into public.provider_symbol_map(security_id,provider,provider_symbol)
    values(s.security_id,'tencent',s.symbol);
 elsif s.security_id is null or not s.is_active or s.asset_type<>'股票'
  or not exists(select 1 from public.dashboard_publication_state state
    join public.dashboard_publication_checks c on c.check_id=state.current_check_id
    join public.dashboard_versions v on v.dashboard_version_id=c.dashboard_version_id
    where exists(select 1 from jsonb_array_elements(v.payload->'assets') a
      where a->>'security_id'=s.security_id::text)) then
  raise exception 'stock_not_published';
 end if;
 select t0.* into t from public.stock_observation_tasks t0 join public.data_jobs j on j.job_id=t0.job_id
  where t0.security_id=s.security_id and j.state in ('queued','running');
 if found then return to_jsonb(t); end if;
 select array_agg(key order by key) into cats from jsonb_object_keys(p_ranges) key;
 insert into public.stock_observations(security_id,enabled,publish_ready)
 values(s.security_id,case when p_kind='add' then cats else array['market','valuation','financial','dividend'] end,
        p_kind='supplement')
 on conflict(security_id) do update set enabled=array(
   select distinct x from unnest(public.stock_observations.enabled || cats) x order by x);
 -- A calculation job serves as the durable coordinator. Individual source
 -- writes use their native source job and category guard.
 insert into public.data_jobs(security_id,category,operation,trigger_type)
 values(s.security_id,'observation','calculate','manual') returning job_id into coordinator;
 insert into public.stock_observation_tasks(security_id,request_id,kind,actor,ranges,job_id)
 values(s.security_id,p_request,p_kind,p_actor,p_ranges,coordinator) returning * into t;
 return to_jsonb(t);
end $$;

revoke all on function public.stock_directory_replace(text,jsonb),
 public.stock_observation_enqueue(text,text,jsonb,text,uuid,text) from public, anon, authenticated;
grant execute on function public.stock_directory_replace(text,jsonb),
 public.stock_observation_enqueue(text,text,jsonb,text,uuid,text) to service_role;

create function public.stock_task_begin_step(p_job uuid,p_lease uuid,p_step text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare parent public.data_jobs; t public.stock_observation_tasks; child public.data_jobs; category_name text;
begin
 select * into parent from public.data_jobs where job_id=p_job for update;
 if parent.category is distinct from 'observation' or parent.state<>'running'
   or parent.lease_token is distinct from p_lease or parent.lease_until<=now() then raise exception 'data_stale_worker'; end if;
 select * into strict t from public.stock_observation_tasks where job_id=p_job;
 if not t.ranges?p_step then raise exception 'stock_invalid_step'; end if;
 category_name:=case when p_step='valuation' then 'market' else p_step end;
 perform public.data_reap();
 insert into public.data_jobs(security_id,category,operation,state,trigger_type,started_at,lease_token,lease_until,parent_job_id)
 values(t.security_id,category_name,'fetch','running','manual',now(),gen_random_uuid(),parent.lease_until,p_job)
 returning * into child;
 if p_step<>'valuation' then
  insert into public.data_source_objects(security_id,category,active_job_id,last_attempt_at)
   values(t.security_id,category_name,child.job_id,now())
  on conflict(security_id,category) do update set active_job_id=excluded.active_job_id,last_attempt_at=excluded.last_attempt_at;
 end if;
 return to_jsonb(child);
end $$;

create function public.stock_task_finish_source(p_job uuid,p_lease uuid,p_result jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare child public.data_jobs; outcome text; receipt jsonb;
begin
 select * into child from public.data_jobs where job_id=p_job for update;
 if not exists(select 1 from public.data_jobs j where j.job_id=child.parent_job_id and j.category='observation')
  then raise exception 'stock_invalid_step'; end if;
 if child.state='running' and child.lease_token=p_lease and child.lease_until>now()
  and exists(select 1 from public.data_source_objects where active_job_id=p_job) then
  -- A scoped failure is retried through its parent task, with the original
  -- scope. The generic drainer must not create an unscoped source retry.
  update public.data_source_objects set active_job_id=null where active_job_id=p_job;
  receipt:=public.data_finish(p_job,p_lease,p_result);
  if receipt->>'stale'='false' then
   outcome:=p_result->>'status';
   update public.data_source_objects
    set state=case when outcome in ('succeeded','skipped') then 'normal' else 'failed' end,
      last_success_at=case when outcome in ('succeeded','skipped') then now() else last_success_at end,
      consecutive_failures=case when outcome in ('succeeded','skipped') then 0 else consecutive_failures+1 end,
      error=case when outcome in ('succeeded','skipped') then null else coalesce(p_result->>'error',p_result->>'message') end
   where security_id=child.security_id and category=child.category;
  end if;
  return receipt;
 end if;
 return public.data_finish(p_job,p_lease,p_result);
end $$;

create function public.stock_task_checkpoint(p_job uuid,p_lease uuid,p_step text,p_result jsonb)
returns void language plpgsql security definer set search_path='' as $$
declare parent public.data_jobs; t public.stock_observation_tasks;
begin
 select * into parent from public.data_jobs where job_id=p_job for update;
 if parent.category is distinct from 'observation' or parent.state<>'running'
  or parent.lease_token is distinct from p_lease or parent.lease_until<=now() then raise exception 'data_stale_worker'; end if;
 select * into strict t from public.stock_observation_tasks where job_id=p_job for update;
 if p_step='anchor' then
  update public.stock_observation_tasks set as_of=(p_result->>'day')::date where task_id=t.task_id and as_of is null;
 elsif p_step='ready' then
  if not exists(select 1 from public.market_daily m join public.asset_daily_signals a
      using(security_id,trade_date) where m.security_id=t.security_id and m.close>0 and a.close>0 and m.adjustment_method='qfq'
      and m.close<'Infinity'::numeric and m.trade_date<=t.as_of)
    then raise exception 'stock_market_not_ready'; end if;
  update public.stock_observations set publish_ready=true where security_id=t.security_id and not publish_ready;
 elsif p_step='publish' or t.ranges?p_step then
  update public.stock_observation_tasks
  set steps=jsonb_set(steps,array[p_step],p_result),
      version_id=coalesce((p_result->>'version_id')::uuid,version_id)
  where task_id=t.task_id;
 else raise exception 'stock_invalid_step'; end if;
end $$;

create function public.stock_task_retry(p_task uuid,p_step text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare t public.stock_observation_tasks; j public.data_jobs; next_job uuid;
begin
 perform 1 from public.stock_observation_release where singleton and enabled for share;
 if not found then raise exception 'stock_observation_closed'; end if;
 perform public.data_reap();
 select * into strict t from public.stock_observation_tasks where task_id=p_task;
 perform 1 from public.securities where security_id=t.security_id for update;
 select * into strict t from public.stock_observation_tasks where task_id=p_task;
 select * into strict j from public.data_jobs where job_id=t.job_id for update;
 perform 1 from public.stock_observation_tasks where task_id=p_task for update;
 if j.state in ('running','queued') then return to_jsonb(t); end if;
 if p_step is null or (p_step<>'publish' and not t.ranges?p_step)
  or (t.steps->p_step->>'status' in ('succeeded','skipped') and j.state<>'expired')
  or (p_step='publish' and t.steps->p_step is null and j.state<>'expired') then raise exception 'stock_invalid_retry'; end if;
 insert into public.data_jobs(security_id,category,operation,trigger_type,parent_job_id)
 values(t.security_id,'observation','calculate','retry',t.job_id) returning job_id into next_job;
 update public.stock_observation_tasks set job_id=next_job,
 steps=case when p_step='publish' then steps-'publish' when p_step='market' and steps->'valuation'->>'status'='blocked'
            then steps-'market'-'valuation'-'publish' else steps-p_step-'publish' end
 where task_id=p_task returning * into t;
 return to_jsonb(t);
end $$;

revoke all on function public.stock_task_begin_step(uuid,uuid,text),
 public.stock_task_checkpoint(uuid,uuid,text,jsonb),public.stock_task_retry(uuid,text),
 public.stock_task_finish_source(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.stock_task_begin_step(uuid,uuid,text),
 public.stock_task_checkpoint(uuid,uuid,text,jsonb),public.stock_task_retry(uuid,text),
 public.stock_task_finish_source(uuid,uuid,jsonb) to service_role;

create function public.stock_task_list(p_symbol text default null)
returns jsonb language sql stable security definer set search_path='' as $$
 with current_snapshot as materialized (
  select v.payload->'assets' assets,v.dashboard_version_id,v.generated_at
  from public.dashboard_publication_state state
  join public.dashboard_publication_checks c on c.check_id=state.current_check_id
  join public.dashboard_versions v on v.dashboard_version_id=c.dashboard_version_id
  where v.is_complete
 ), published as materialized (
  select a, dashboard_version_id,generated_at from current_snapshot cross join lateral jsonb_array_elements(assets) a
 ), jobs as (
  select t.task_id,t.security_id,t.kind,t.created_at,t.ranges,t.steps,t.version_id,s.symbol,s.name,
   j.state,j.error, p.a is not null as published, p.dashboard_version_id as current_version,p.generated_at,
   p.a->'dividend_yield' dividend_yield,p.a->>'dividend_yield_issue' dividend_yield_issue,
   p.a->'total_return_3y' total_return_3y,p.a->>'total_return_3y_issue' total_return_3y_issue,
   (select count(*) from public.financial_data_records f where f.security_id=s.security_id and f.is_current
     and f.verification_status<>'verified' and t.steps->'financial'->'coverage'->'periods' ? f.report_period::text) pending_financial,
   (select count(*) from public.data_dividend_records d where d.security_id=s.security_id and d.is_current
     and (d.amount_status<>'verified' or d.total_status<>'verified')
     and t.steps->'dividend'->'coverage'->'periods' ? d.report_period::text) pending_dividend
  from public.stock_observation_tasks t
  join public.securities s using(security_id)
  join public.data_jobs j on j.job_id=t.job_id
  left join published p on p.a->>'security_id'=s.security_id::text
  where p_symbol is null or p_symbol=s.symbol
 )
 select coalesce(jsonb_agg(to_jsonb(jobs) order by created_at desc),'[]') from jobs
$$;
revoke all on function public.stock_task_list(text) from public,anon,authenticated;
grant execute on function public.stock_task_list(text) to service_role;

create function public.stock_effective_coverage(p_security uuid)
returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object(
  'market',(select jsonb_build_object('from',min(trade_date),'to',max(trade_date)) from public.market_daily
      where security_id=p_security and close>0 and raw_close>0 and adjustment_method='qfq'),
  'valuation',(select jsonb_build_object('from',min(trade_date),'to',max(trade_date)) from public.valuation_daily
      where security_id=p_security and value is not null),
  'financial',(select jsonb_build_object('from',min(report_period),'to',max(report_period)) from public.financial_facts
      where security_id=p_security and is_current and verification_status='verified'),
  'dividend',(select jsonb_build_object('from',min(report_period),'to',max(report_period)) from public.dividend_events
      where security_id=p_security and is_current and verification_status='verified'))
$$;
revoke all on function public.stock_effective_coverage(uuid) from public,anon,authenticated;
grant execute on function public.stock_effective_coverage(uuid) to service_role;

create function public.stock_task_recover() returns void
language plpgsql security definer set search_path='' as $$
declare entry record; next_job uuid;
begin
 perform public.data_reap();
 for entry in select t.task_id,t.security_id,j.job_id
   from public.stock_observation_tasks t join public.data_jobs j on j.job_id=t.job_id
   where j.state='expired' and j.trigger_type<>'retry'
   for update of t skip locked loop
  insert into public.data_jobs(security_id,category,operation,trigger_type,parent_job_id)
   values(entry.security_id,'observation','calculate','retry',entry.job_id)
   on conflict (security_id,category) where state in ('queued','running') do nothing returning job_id into next_job;
  if next_job is not null then
   update public.stock_observation_tasks set job_id=next_job where task_id=entry.task_id;
  end if;
 end loop;
end $$;
revoke all on function public.stock_task_recover() from public,anon,authenticated;
grant execute on function public.stock_task_recover() to service_role;

create or replace function public.data_has_due() returns boolean language plpgsql set search_path='' as $$
begin perform public.stock_task_recover();
 return exists(select 1 from public.data_jobs where state='queued' and scheduled_at<=now());
end $$;

create function public.stock_task_publication_guard() returns trigger
language plpgsql set search_path='' as $$
declare headers jsonb; worker public.data_jobs;
begin
 if old.current_check_id is distinct from new.current_check_id then
  headers:=coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
  if headers?'x-data-job' then
   select * into worker from public.data_jobs where job_id=(headers->>'x-data-job')::uuid;
   if worker.category is distinct from 'observation' or worker.state<>'running'
    or worker.lease_token::text is distinct from headers->>'x-data-lease' or worker.lease_until<=now() then
    raise exception 'data_stale_worker';
   end if;
  end if;
 end if;
 return new;
end $$;
create trigger stock_task_publication_guard before update of current_check_id on public.dashboard_publication_state
 for each row execute function public.stock_task_publication_guard();
