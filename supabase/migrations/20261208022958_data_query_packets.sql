create function public.data_published_ref() returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('dashboard_version_id',v.dashboard_version_id,'generated_at',v.generated_at,'payload',jsonb_build_object('assets',
 (select coalesce(jsonb_agg(jsonb_build_object('security_id',a->'security_id','symbol',a->'symbol','data_detail_hashes',a->'data_detail_hashes')),'[]') from jsonb_array_elements(v.payload->'assets') a)))
 from public.dashboard_publication_state s join public.dashboard_publication_checks c on c.check_id=s.current_check_id
 join public.dashboard_versions v on v.dashboard_version_id=c.dashboard_version_id where s.singleton and v.is_complete
$$;
create function public.data_read_page(p_tab text,p_filters jsonb,p_page integer default 0) returns jsonb language sql stable set search_path='' as $$
 with source_rows as materialized (
 select jsonb_build_object('id',id,'security_id',security_id,'symbol',symbol,'name',name,'category',category,'period',period,'source',source,'title',title,'document_type',document_type,'announcement_date',announcement_date,'fetched_at',fetched_at) item,
 fetched_at,id,category from public.data_source_records where p_tab='sources' and p_filters->>'view'='records'
 and (nullif(p_filters->>'stock','') is null or security_id=(p_filters->>'stock')::uuid)
 and (nullif(p_filters->>'category','') is null or category=p_filters->>'category')
 and (nullif(p_filters->>'source','') is null or source=p_filters->>'source')
 and (nullif(p_filters->>'start','') is null or fetched_at>=(p_filters->>'start')::date::timestamp at time zone 'Asia/Shanghai')
 and (nullif(p_filters->>'end','') is null or fetched_at<((p_filters->>'end')::date+1)::timestamp at time zone 'Asia/Shanghai')
 ), overview_rows as materialized (
 select o.* from public.data_source_overview o where p_tab='sources' and p_filters->>'view'='overview'
 and (nullif(p_filters->>'stock','') is null or security_id=(p_filters->>'stock')::uuid)
 and (nullif(p_filters->>'category','') is null or category=p_filters->>'category')
 and (nullif(p_filters->>'status','') is null or case when p_filters->>'status'='attention' then error is not null or consecutive_failures>0 or state in ('failed','backoff','ready','paused') else state=p_filters->>'status' end)
 ), dividend_rows as materialized (
 select d.* from public.data_dividend_records d where p_tab='dividend' and p_filters->>'view'='plans' and is_current
 and (nullif(p_filters->>'stock','') is null or security_id=(p_filters->>'stock')::uuid)
 and (nullif(p_filters->>'year','') is null or fiscal_year=(p_filters->>'year')::integer)
 and (nullif(p_filters->>'stage','') is null or event_stage=p_filters->>'stage')
 and (nullif(p_filters->>'status','') is null or (case when amount_status='verified' and total_status='verified' then 'verified' else 'candidate' end)=p_filters->>'status')
 ), base as materialized (
 select case when p_tab='financial' then public.data_financial_page(p_filters,p_page,false)
 when p_tab='dividend' and p_filters->>'view'='years' then public.data_annual_page(p_filters,p_page)
 when p_tab='dividend' then jsonb_build_object('items',(select coalesce(jsonb_agg(to_jsonb(d)),'[]') from (select * from dividend_rows order by report_period desc,symbol,id limit 50 offset p_page*50) d),'total',(select count(*) from dividend_rows),'page',p_page,'page_size',50)
 when p_filters->>'view'='overview' then jsonb_build_object('items',(select coalesce(jsonb_agg(to_jsonb(o)),'[]') from (select * from overview_rows order by symbol,category,security_id limit 50 offset p_page*50) o),'total',(select count(*) from overview_rows),'page',p_page,'page_size',50)
 else jsonb_build_object('items',(select coalesce(jsonb_agg(item),'[]') from (select * from source_rows order by fetched_at desc,id,category limit 50 offset p_page*50) x),'total',(select count(*) from source_rows),'page',p_page,'page_size',50) end b
 ), keys as (select coalesce(jsonb_agg(k),'[]') k from (select distinct jsonb_build_object('security_id',r->'security_id','period',coalesce(r->>'report_period',(r->>'fiscal_year')||'-12-31')) k from base,jsonb_array_elements(b->'items') r) q),
 model as (select case when (p_tab='financial' and p_filters->>'view'='quarter') or (p_tab='dividend' and p_filters->>'view'='years') then public.data_page_models_v2(k) else null end m from keys),
 slim as (select case when p_tab<>'financial' then b->'items'
 when p_filters->>'view'='quarter' then (select coalesce(jsonb_agg(x order by x->>'report_period' desc,x->>'symbol'),'[]') from (select distinct jsonb_build_object('security_id',f->'security_id','symbol',f->'symbol','name',f->'name','report_period',f->'report_period','report_year',f->'report_year','is_current',true) x from jsonb_array_elements(b->'items') f) q)
 else (select coalesce(jsonb_agg((select jsonb_object_agg(key,value) from jsonb_each(f) where key in ('id','security_id','symbol','name','report_period','report_year','metric_code','metric_name','metric_order','value','unit','period_type','version','is_current','verification_status'))),'[]') from jsonb_array_elements(b->'items') f) end items from base)
 select (b-'items')||jsonb_build_object('items',slim.items,'model_packet',m,'read_schema_version',2,'revisions',public.data_revisions(),'published',public.data_published_ref()) from base,slim,model
$$;
create function public.data_read_page_packet(p_tab text,p_filters jsonb,p_page integer default 0) returns jsonb language plpgsql set search_path='' as $$
begin
 if p_tab='sources' and p_filters->>'view'='overview' then perform public.data_reap();end if;
 return public.data_read_page(p_tab,p_filters,p_page);
end $$;
create function public.data_read_detail(p_kind text,p_id uuid default null,p_security uuid default null,p_period date default null,p_navigation jsonb default null)
returns jsonb language sql stable set search_path='' as $$
 with record as (
 select case when p_kind='financial' then (select to_jsonb(f) from public.financial_data_records f where id=p_id)
 when p_kind='dividend' then (select to_jsonb(d) from public.data_dividend_records d where id=p_id)
 when p_kind='annual' then (public.data_annual_page(jsonb_build_object('stock',p_security,'year',extract(year from p_period)::integer),0)->'items'->0)
 else jsonb_build_object('security_id',p_security,'report_period',p_period) end r
 ), identity as (select coalesce((r->>'security_id')::uuid,p_security) sid,coalesce((r->>'report_period')::date,make_date((r->>'fiscal_year')::integer,12,31),p_period) period,r from record)
 select case when r is null then null else jsonb_build_object('item',r,
 'history',case when p_kind='financial' then (select coalesce(jsonb_agg(to_jsonb(f) order by version desc,id),'[]') from public.financial_data_records f where f.security_id=sid and f.report_period=period and metric_code=r->>'metric_code' and period_type=r->>'period_type')
 when p_kind='dividend' then (select coalesce(jsonb_agg(to_jsonb(d) order by version desc,id),'[]') from public.data_dividend_records d where d.security_id=sid and plan_key=r->>'plan_key') else '[]'::jsonb end,
 'sources',(select coalesce(jsonb_agg(to_jsonb(d) order by fetched_at desc,source_document_id),'[]') from (select source_document_id,title,source,document_type,report_period,document_url,content_hash,fetched_at,normalized_facts,evidence_scope from public.source_documents where security_id=sid and report_period=period) d),
 'financial',case when p_kind='annual' then (select coalesce(jsonb_agg(to_jsonb(f)),'[]') from public.financial_data_records f where f.security_id=sid and f.report_period=period and metric_code='net_profit' and period_type='annual' and is_current) else '[]'::jsonb end,
 'dividends',case when p_kind='annual' then (select coalesce(jsonb_agg(to_jsonb(d)),'[]') from public.data_dividend_records d where d.security_id=sid and fiscal_year=extract(year from period)::integer and is_current) else '[]'::jsonb end,
 'model_packet',public.data_page_models_v2(jsonb_build_array(jsonb_build_object('security_id',sid,'period',period))),
 'navigation',case when p_navigation is not null then public.data_financial_page(p_navigation,0,true)->'items' else null end,
 'published',public.data_published_ref(),'revisions',public.data_revisions(),'read_schema_version',2) end from identity
$$;
do $$ declare f regprocedure;begin
 for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname in ('data_published_ref','data_read_page','data_read_page_packet','data_read_detail') loop
 execute format('revoke all on function %s from public,anon,authenticated',f);execute format('grant execute on function %s to service_role',f);end loop;
end $$;

create or replace view public.data_source_overview with (security_invoker=true) as
select s.security_id,s.symbol,s.name,c.category,o.last_attempt_at,o.last_success_at,o.consecutive_failures,o.error,
 case when j.state='running' and j.operation='fetch' then 'running'
  when j.state='queued' and j.operation='fetch' and j.trigger_type='retry' then 'backoff'
  when j.state='queued' and j.operation='fetch' then 'pending'
  else coalesce(o.state,'pending') end state,
 case when j.state='queued' and j.operation='fetch' and j.trigger_type='retry' then j.scheduled_at end next_retry_at,
 j.job_id as active_job_id,j.operation as active_operation,
 case c.category when 'financial' then (select max(report_period) from public.financial_facts f where f.security_id=s.security_id and is_current)
 when 'dividend' then (select max(report_period) from public.dividend_events d where d.security_id=s.security_id and is_current and superseded_by_plan_key is null)
 else coalesce(coalesce((select max(m.trade_date) from public.data_market_rows m join public.data_detail_results r on r.security_id=m.security_id and r.read_generation=m.generation where m.security_id=s.security_id),(select max((m->>'trade_date')::date) from public.data_detail_results r,jsonb_array_elements(r.payload->'market') m where r.security_id=s.security_id and r.read_generation is null)),
               (select max(trade_date) from public.market_daily where security_id=s.security_id)) end database_latest_date,
 case c.category when 'financial' then (select sd.source from public.financial_facts f join public.source_documents sd using(source_document_id) where f.security_id=s.security_id and f.is_current order by f.report_period desc,f.version desc limit 1)
 when 'dividend' then (select sd.source from public.dividend_events d join public.source_documents sd using(source_document_id) where d.security_id=s.security_id and d.is_current order by d.report_period desc,d.version desc limit 1)
 else coalesce((select m.source from public.data_market_rows m join public.data_detail_results r on r.security_id=m.security_id and r.read_generation=m.generation where m.security_id=s.security_id order by m.trade_date desc limit 1),(select m->>'source' from public.data_detail_results r,jsonb_array_elements(r.payload->'market') m where r.security_id=s.security_id and r.read_generation is null order by m->>'trade_date' desc limit 1)) end adopted_source
from public.securities s cross join (values('financial'),('dividend'),('market')) c(category)
left join public.data_source_objects o on o.security_id=s.security_id and o.category=c.category
left join public.data_jobs j on j.job_id=o.active_job_id and j.state in ('queued','running')
where s.is_active and s.asset_type='股票';
