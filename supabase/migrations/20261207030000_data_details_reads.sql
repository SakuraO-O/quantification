create function public.data_hashes(p_security uuid) returns jsonb language sql stable set search_path='' as $$
 with inputs as (select
  md5(jsonb_build_array(
   (select coalesce(jsonb_agg(to_jsonb(f) order by financial_fact_id),'[]') from public.financial_facts f where security_id=p_security and is_current),
   (select coalesce(jsonb_agg(jsonb_build_array(source_document_id,content_hash,normalized_facts) order by source_document_id),'[]') from public.source_documents where security_id=p_security)
  )::text) financial,
  (select md5(coalesce(jsonb_agg(to_jsonb(f) order by financial_fact_id),'[]')::text) from public.financial_facts f where security_id=p_security and is_current and metric_code='net_profit' and period_type='annual') profit,
  (select coalesce(jsonb_agg(to_jsonb(d) order by dividend_event_id),'[]') from public.dividend_events d where security_id=p_security and is_current) dividends,
  (select coalesce(jsonb_agg(to_jsonb(y) order by fiscal_year),'[]') from public.dividend_year_reviews y where security_id=p_security) reviews,
  (select coalesce(jsonb_agg(jsonb_build_array(trade_date,raw_close) order by trade_date),'[]') from public.market_daily where security_id=p_security) quotes,
  (select coalesce(jsonb_agg(to_jsonb(m) order by trade_date),'[]') from public.market_daily m where security_id=p_security) prices,
  (select coalesce(jsonb_agg(to_jsonb(a) order by trade_date),'[]') from public.asset_daily_signals a where security_id=p_security) signals
 ) select jsonb_build_object('financial',financial,'amount',md5(jsonb_build_array(dividends,reviews,quotes)::text),
 'payout',md5(jsonb_build_array(dividends,reviews,quotes,profit)::text),'market',md5(jsonb_build_array(prices,signals)::text)) from inputs
$$;
alter table public.data_detail_results add column input_hashes jsonb not null default '{}'::jsonb;
create or replace function public.data_store_result(p_security uuid,p_hash text,p_payload jsonb,p_version text)
returns boolean language plpgsql set search_path='' as $$
declare headers jsonb;job public.data_jobs;
begin
 headers:=coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
 if headers->>'x-data-job' is not null then
  select * into job from public.data_jobs where job_id=(headers->>'x-data-job')::uuid;
  if job.state is distinct from 'running' or job.lease_token::text is distinct from headers->>'x-data-lease' or job.lease_until<now() then raise exception 'data_stale_worker';end if;
  if job.security_id is distinct from p_security or job.operation not in ('fetch','calculate') then raise exception 'data_wrong_object';end if;
 end if;
 perform 1 from public.securities where security_id=p_security for update;
 if public.data_input_hash(p_security)<>p_hash then return false;end if;
 insert into public.data_detail_results(security_id,input_hash,payload,calculation_version,input_hashes)
 values(p_security,p_hash,p_payload,p_version,public.data_hashes(p_security)) on conflict(security_id) do update set
 input_hash=excluded.input_hash,payload=excluded.payload,calculation_version=excluded.calculation_version,
 calculated_at=now(),input_hashes=excluded.input_hashes;
 return true;
end $$;
create function public.data_result_status() returns jsonb language sql stable set search_path='' as $$
 select coalesce(jsonb_object_agg(s.security_id,public.data_hashes(s.security_id)),'{}')
 from public.securities s where is_active and asset_type='股票'
$$;

create view public.data_source_overview with (security_invoker=true) as
select s.security_id,s.symbol,s.name,c.category,o.last_attempt_at,o.last_success_at,o.consecutive_failures,o.error,
 case when j.state='running' and j.operation='fetch' then 'running'
  when j.state='queued' and j.operation='fetch' and j.trigger_type='retry' then 'backoff'
  when j.state='queued' and j.operation='fetch' then 'pending'
  else coalesce(o.state,'pending') end state,
 case when j.state='queued' and j.operation='fetch' and j.trigger_type='retry' then j.scheduled_at end next_retry_at,
 j.job_id as active_job_id,j.operation as active_operation,
 case c.category when 'financial' then (select max(report_period) from public.financial_facts f where f.security_id=s.security_id and is_current)
 when 'dividend' then (select max(report_period) from public.dividend_events d where d.security_id=s.security_id and is_current and superseded_by_plan_key is null)
 else coalesce((select max((m->>'trade_date')::date) from public.data_detail_results r,jsonb_array_elements(r.payload->'market') m where r.security_id=s.security_id),
               (select max(trade_date) from public.market_daily where security_id=s.security_id)) end database_latest_date,
 case c.category when 'financial' then (select sd.source from public.financial_facts f join public.source_documents sd using(source_document_id) where f.security_id=s.security_id and f.is_current order by f.report_period desc,f.version desc limit 1)
 when 'dividend' then (select sd.source from public.dividend_events d join public.source_documents sd using(source_document_id) where d.security_id=s.security_id and d.is_current order by d.report_period desc,d.version desc limit 1)
 else (select m->>'source' from public.data_detail_results r,jsonb_array_elements(r.payload->'market') m where r.security_id=s.security_id order by m->>'trade_date' desc limit 1) end adopted_source
from public.securities s cross join (values('financial'),('dividend'),('market')) c(category)
left join public.data_source_objects o on o.security_id=s.security_id and o.category=c.category
left join public.data_jobs j on j.job_id=o.active_job_id and j.state in ('queued','running')
where s.is_active and s.asset_type='股票';

create view public.data_source_records with (security_invoker=true) as
with links as (
 select distinct security_id,'financial'::text category,source_document_id from public.financial_facts
 union select distinct f.security_id,'financial',d.source_document_id from public.financial_facts f join public.source_documents d
  on d.source_document_id::text=f.review_data->>'evidence_id' and d.security_id=f.security_id
 union select distinct security_id,'dividend',source_document_id from public.dividend_events
 union select distinct e.security_id,'dividend',d.source_document_id from public.dividend_events e join public.source_documents d
  on d.source_document_id::text=e.review_data->>'evidence_id' and d.security_id=e.security_id
 union select distinct security_id,'dividend',source_document_id from public.dividend_year_reviews
 union select distinct d.security_id,'dividend',e.source_document_id from public.dividend_event_sources e join public.dividend_events d using(dividend_event_id)
)
select d.source_document_id::text as id,l.security_id,s.symbol,s.name,l.category,d.report_period as period,d.source,
 d.title,d.document_type,d.document_url,d.announcement_date,d.content_hash,d.fetched_at,
 d.normalized_facts as associated_data,d.evidence_scope,
 jsonb_build_object('report_period',d.report_period,'security_id',d.security_id) as request_params
from links l join public.source_documents d using(source_document_id) join public.securities s on s.security_id=l.security_id
where s.is_active
union all
select r.ingestion_source_record_id::text,s.security_id,s.symbol,s.name,'market',r.source_date,r.source,
 coalesce(r.metadata->>'title',r.data_type),r.data_type,r.metadata->>'source_url',null::date,r.content_hash,r.fetched_at,
 coalesce(r.metadata->'values','[]'), '{}'::jsonb,r.request_params
from public.ingestion_source_records r join public.securities s on r.dataset_key like 'market_daily:'||s.market||':'||s.symbol||':%'
where s.is_active and s.asset_type='股票';

create function public.data_market_records(p_security uuid default null,p_start date default null,p_end date default null,p_page int default 0,p_source text default null)
returns jsonb language sql stable set search_path='' as $$
 with cache as materialized (select r.*,s.symbol,s.name,
  r.input_hashes->>'market'=public.data_hashes(s.security_id)->>'market' as current
 from public.data_detail_results r join public.securities s using(security_id)
 where s.is_active and (p_security is null or s.security_id=p_security)),
 rows as (select r.security_id,r.symbol,r.name,m,r.calculated_at,r.calculation_version,r.current
 from cache r,jsonb_array_elements(r.payload->'market') m where (p_source is null or m->>'source'=p_source)
 and (p_start is null or (m->>'trade_date')::date>=p_start) and (p_end is null or (m->>'trade_date')::date<=p_end)),
 page as (select * from rows order by m->>'trade_date' desc,symbol limit 50 offset p_page*50)
 select jsonb_build_object('items',coalesce((select jsonb_agg(to_jsonb(page)) from page),'[]'),
 'total',(select count(*) from rows),'page',p_page,'page_size',50)
$$;
revoke all on public.data_source_overview,public.data_source_records from public,anon,authenticated;
grant select on public.data_source_overview,public.data_source_records to service_role;
do $$ declare f regprocedure;begin
 for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname in
 ('data_hashes','data_result_status','data_market_records') loop
 execute format('revoke all on function %s from public,anon,authenticated',f);
 execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;

grant select on public.dividend_event_sources,public.ingestion_source_records,public.market_daily,public.asset_daily_signals to service_role;

-- Existing combined failures remain visible, without assigning category success times.
insert into public.data_source_objects(security_id,category,state,error)
select s.security_id,c.category,case when w.status='paused' then 'paused' else 'failed' end,
 coalesce(w.last_error,'历史来源任务失败，需重新获取')
from public.securities s cross join (values('financial'),('dividend'),('market')) c(category)
join lateral (select * from public.ingestion_watermarks where
  (c.category in ('financial','dividend') and dataset_key='fundamentals:CN:'||s.symbol||':eastmoney')
  or (c.category='market' and dataset_key like 'market_daily:'||s.market||':'||s.symbol||':%')
  order by last_attempt_at desc nulls last limit 1) w on true
where s.is_active and s.asset_type='股票' and w.status in ('failed','backoff','paused')
on conflict do nothing;

create function public.data_detail_inputs(p_security uuid) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('input_hash',public.data_input_hash(p_security),
 'facts',(select coalesce(jsonb_agg(to_jsonb(f)||jsonb_build_object('value',f.value::text) order by f.report_period,f.version),'[]') from public.financial_facts f where security_id=p_security),
 'events',(select coalesce(jsonb_agg(to_jsonb(d)||jsonb_build_object('cash_dividend_per_share',d.cash_dividend_per_share::text,'cash_dividend_total',d.cash_dividend_total::text) order by version),'[]') from public.dividend_events d where security_id=p_security),
 'documents',(select coalesce(jsonb_agg(to_jsonb(d)),'[]') from public.source_documents d where security_id=p_security),
 'reviews',(select coalesce(jsonb_agg(to_jsonb(y)),'[]') from public.dividend_year_reviews y where security_id=p_security),
 'prices',(select coalesce(jsonb_agg(to_jsonb(m) order by trade_date),'[]') from public.market_daily m where security_id=p_security),
 'signals',(select coalesce(jsonb_agg(to_jsonb(a) order by trade_date),'[]') from public.asset_daily_signals a where security_id=p_security))
$$;
revoke all on function public.data_detail_inputs(uuid) from public,anon,authenticated;
grant execute on function public.data_detail_inputs(uuid) to service_role;

create function public.data_has_due() returns boolean language plpgsql set search_path='' as $$
begin perform public.data_reap();return exists(select 1 from public.data_jobs where state='queued' and scheduled_at<=now());end $$;
revoke all on function public.data_has_due() from public,anon,authenticated;
grant execute on function public.data_has_due() to service_role;
