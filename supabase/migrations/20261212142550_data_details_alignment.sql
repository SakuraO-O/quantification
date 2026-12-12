create or replace function public.review_annual_records() returns jsonb language sql stable set search_path='' as $$
 with scope as (
  select s.security_id,s.symbol,s.name,coalesce(extract(year from max(f.report_period))::int,extract(year from current_date)::int) last_year
   from public.securities s left join public.financial_facts f using(security_id)
   where s.is_active and s.asset_type='股票' group by s.security_id
 ), plan_counts as (
 select security_id,fiscal_year,count(*) filter(where coalesce(review_data->>'amount_status',verification_status)<>'verified' or coalesce(review_data->>'total_status',verification_status)<>'verified' or cash_dividend_total is null or event_stage='proposal') unresolved,
 count(*) filter(where cash_dividend_per_share>0) positive_plans
 from public.dividend_events where is_current and superseded_by_plan_key is null group by security_id,fiscal_year
 ), evidence as (
 select distinct security_id,report_period from public.source_documents
 where document_type in ('annual_report','financial_report','structured_financial_snapshot','structured_cashflow_snapshot') and report_period<current_date
 ), years as (
  select s.*,y fiscal_year from scope s cross join lateral generate_series(s.last_year-9,s.last_year) y
  union select s.*,extract(year from f.report_period)::int from scope s join public.financial_facts f using(security_id)
  union select s.*,d.fiscal_year from scope s join public.dividend_events d using(security_id)
  union select s.*,r.fiscal_year from scope s join public.dividend_year_reviews r using(security_id)
 ), rows as (
  select y.*,coalesce(r.status,'pending') status,coalesce(r.version,0) version,r.source_document_id,
   r.reviewed_at,r.review_note,r.zero_confirmed,r.evidence_scope,
   (d.security_id is not null) ready,coalesce(c.unresolved,0) unresolved,coalesce(c.positive_plans,0) positive_plans
  from years y left join public.dividend_year_reviews r using(security_id,fiscal_year) left join plan_counts c using(security_id,fiscal_year) left join evidence d on d.security_id=y.security_id and d.report_period=make_date(y.fiscal_year,12,31)
 ) select coalesce(jsonb_agg(to_jsonb(rows) order by case when ready and status<>'complete' then 0 when status='complete' then 1 else 2 end,fiscal_year desc,name),'[]') from rows
$$;
-- Incremental data maintenance queries; published financial gates remain unchanged.
-- Page logical report rows in PostgreSQL before transporting facts to Edge/browser.
create or replace function public.data_financial_page(p_filters jsonb default '{}',p_page integer default 0,p_navigation boolean default false)
returns jsonb language sql stable set search_path='' as $$
 with filtered as materialized (
 select f.* from public.financial_data_records f
 where (nullif(p_filters->>'stock','') is null or f.security_id=(p_filters->>'stock')::uuid)
 and (nullif(p_filters->>'year','') is null or f.report_year=(p_filters->>'year')::integer)
 and (nullif(p_filters->>'year_from','') is null or f.report_year>=(p_filters->>'year_from')::integer)
 and (nullif(p_filters->>'year_to','') is null or f.report_year<=(p_filters->>'year_to')::integer)
 and case when p_filters->>'view'='metric' then
  (coalesce((p_filters->>'history')::boolean,false) or f.is_current)
  and (nullif(p_filters->>'metric','') is null or f.metric_code=p_filters->>'metric')
  and (nullif(p_filters->>'basis','') is null or f.period_type=p_filters->>'basis')
  and (nullif(p_filters->>'status','') is null or f.verification_status=p_filters->>'status')
 else f.is_current
  and (p_filters->>'view'='quarter' or
   (f.metric_order<=6 and (f.period_type='quarter_end' or f.period_type=case when to_char(f.report_period,'MM-DD')='12-31' then 'annual' else 'year_to_date' end)))
  and (p_filters->>'view'<>'year' or to_char(f.report_period,'MM-DD')='12-31')
  and (p_filters->>'view'<>'period' or nullif(p_filters->>'period','') is null or to_char(f.report_period,'MM-DD')=p_filters->>'period')
  and (p_filters->>'view'<>'quarter' or nullif(p_filters->>'quarter','') is null or extract(quarter from f.report_period)::text=p_filters->>'quarter') end
 ), grouped as (
 select security_id,symbol,report_period from filtered group by security_id,symbol,report_period
 ), valued as (
 select g.*,case when p_filters->>'view'='quarter' then
 (select (q.payload->'cells'->(p_filters->>'sort_by')->>'value')::numeric from public.data_quarter_rows q
 join public.data_detail_results r on r.security_id=q.security_id and r.read_generation=q.generation
 join public.data_object_revisions v on v.security_id=r.security_id
 where q.security_id=g.security_id and q.period=g.report_period and r.input_revisions->'financial'=to_jsonb(v.financial))
 else (select f.value::numeric from filtered f where f.security_id=g.security_id and f.report_period=g.report_period
 and f.metric_code=p_filters->>'sort_by' order by (f.period_type='quarter_end') desc,f.version desc,f.id limit 1) end sort_value from grouped g
 ), ranked as (
 select *,row_number() over(order by
 case when p_filters->>'sort_dir'='asc' then sort_value end asc nulls last,
 case when p_filters->>'sort_dir'='desc' then sort_value end desc nulls last,
 report_period desc,symbol,security_id) row_order from valued
 ), page_groups as (
 select * from ranked order by row_order limit 50 offset greatest(p_page,0)*50
 ), records as (
 select f.* from filtered f order by report_period desc,symbol,metric_order,version desc,id limit 50 offset greatest(p_page,0)*50
 ), selected as (
 select f.* from filtered f join page_groups g using(security_id,symbol,report_period) where p_filters->>'view'<>'metric'
 union all select * from records where p_filters->>'view'='metric'
 ), nav_facts as (
 select distinct on (security_id,report_period,metric_code) * from filtered
 order by security_id,report_period,metric_code,(period_type='quarter_end') desc,version desc,id
 ), navigation as (
 select report_period,symbol,metric_order,version,id::text sort_id,
 jsonb_build_object('kind','financial','id',id,'current',is_current) item from filtered where p_filters->>'view'='metric'
 union all
 select report_period,symbol,metric_order,version,id::text,
 jsonb_build_object('kind','financial','id',id,'current',is_current) from nav_facts where p_filters->>'view' not in ('metric','quarter')
 union all
 select g.report_period,g.symbol,m.ordinality::integer,0,g.security_id::text,
 case when original.id is not null then jsonb_build_object('kind','financial','id',original.id,'current',true)
 else jsonb_build_object('kind','calculation','id',g.security_id||':'||g.report_period||':'||m.metric,
 'security_id',g.security_id,'period',g.report_period,'metric',m.metric) end
 from grouped g cross join unnest(array['revenue','net_profit','deducted_net_profit','operating_cashflow','roe','asset_liability_ratio']) with ordinality m(metric,ordinality)
 left join lateral (select f.id from filtered f where f.security_id=g.security_id and f.report_period=g.report_period and f.metric_code=m.metric
 and (to_char(g.report_period,'MM-DD')='03-31' or f.period_type='quarter_end' or (m.metric='roe' and f.period_type='single_quarter')) order by f.version desc,f.id limit 1) original on true
 where p_filters->>'view'='quarter'
 ) select case when p_navigation then jsonb_build_object('items',(select coalesce(jsonb_agg(item order by coalesce(g.row_order,0),n.report_period desc,n.symbol,n.metric_order,n.version desc,n.sort_id),'[]') from navigation n left join ranked g on g.symbol=n.symbol and g.report_period=n.report_period))
 else jsonb_build_object('items',(select coalesce(jsonb_agg(to_jsonb(s) order by coalesce(g.row_order,0),s.report_period desc,s.symbol,s.metric_order,s.version desc,s.id),'[]') from selected s left join ranked g using(security_id,symbol,report_period)),
 'total',case when p_filters->>'view'='metric' then (select count(*) from filtered) else (select count(*) from grouped) end,'page',p_page,'page_size',50) end
$$;

create or replace function public.data_annual_page(p_filters jsonb default '{}',p_page integer default 0) returns jsonb language sql stable set search_path='' as $$
 with filtered as materialized (select a from jsonb_array_elements(public.review_annual_records()) a
 where (nullif(p_filters->>'stock','') is null or a->>'security_id'=p_filters->>'stock')
 and (nullif(p_filters->>'year','') is null or a->>'fiscal_year'=p_filters->>'year')
 and (nullif(p_filters->>'year_from','') is null or (a->>'fiscal_year')::int>=(p_filters->>'year_from')::int)
 and (nullif(p_filters->>'year_to','') is null or (a->>'fiscal_year')::int<=(p_filters->>'year_to')::int)
 and (nullif(p_filters->>'complete','') is null or case when a->>'status'='complete' then 'complete' else 'pending' end=p_filters->>'complete')),
 page as (select a from filtered order by (a->>'fiscal_year')::integer desc,a->>'symbol',a->>'security_id' limit 50 offset greatest(p_page,0)*50)
 select jsonb_build_object('items',(select coalesce(jsonb_agg(a),'[]') from page),'total',(select count(*) from filtered),'page',p_page,'page_size',50)
$$;
create or replace function public.data_page_models_v2(p_keys jsonb) returns jsonb language sql stable set search_path='' as $$
 with keys as (select distinct (k->>'security_id')::uuid security_id,(k->>'period')::date period from jsonb_array_elements(p_keys) k),
 models as (select r.security_id,r.input_hashes,r.input_revisions,r.read_generation,r.calculation_version,r.calculated_at,
 jsonb_build_object('financial',r.input_revisions->'financial'=to_jsonb(v.financial),'amount',r.calculation_version='data-details-v2' and r.input_revisions->'amount'=to_jsonb(v.amount),'payout',r.calculation_version='data-details-v2' and r.input_revisions->'payout'=to_jsonb(v.payout),'market',r.input_revisions->'market'=to_jsonb(v.market)) valid,
 (select coalesce(jsonb_agg(q.payload order by q.period desc),'[]') from public.data_quarter_rows q where q.generation=r.read_generation and q.security_id=r.security_id and exists(select 1 from keys k where k.security_id=q.security_id and k.period=q.period)) single_rows,
 (select coalesce(jsonb_agg(a.payload order by a.year desc),'[]') from public.data_annual_rows a where a.generation=r.read_generation and a.security_id=r.security_id and exists(select 1 from keys k where k.security_id=a.security_id and extract(year from k.period)::integer=a.year)) annual_rows
 from public.data_detail_results r join public.data_object_revisions v using(security_id)
 where r.read_schema_version=2 and exists(select 1 from keys k where k.security_id=r.security_id)),
 inputs as (select f.* from public.financial_data_records f where is_current and exists(select 1 from keys k where k.security_id=f.security_id and (k.period=f.report_period or (date_trunc('quarter',k.period)::date-1)=f.report_period)))
 select jsonb_build_object('models',(select coalesce(jsonb_agg(to_jsonb(m)),'[]') from models m),
 'financial',(select coalesce(jsonb_agg(to_jsonb(f)),'[]') from inputs f),
 'sources',(select coalesce(jsonb_agg(jsonb_build_object('id',d.source_document_id,'category','financial','associated_data',d.normalized_facts)),'[]') from public.source_documents d where exists(select 1 from inputs f where f.source_document_id=d.source_document_id)),
 'revisions',public.data_revisions(array(select distinct security_id from keys)))
$$;
create or replace function public.data_read_page(p_tab text,p_filters jsonb,p_page integer default 0) returns jsonb language sql stable set search_path='' as $$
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
 and (nullif(p_filters->>'year_from','') is null or fiscal_year>=(p_filters->>'year_from')::int)
 and (nullif(p_filters->>'year_to','') is null or fiscal_year<=(p_filters->>'year_to')::int)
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
 when p_filters->>'view'='quarter' then (select coalesce(jsonb_agg(x order by first_ord),'[]') from (select jsonb_build_object('security_id',f->'security_id','symbol',f->'symbol','name',f->'name','report_period',f->'report_period','report_year',f->'report_year','is_current',true,'raw_ids',coalesce(jsonb_object_agg(f->>'metric_code',f->'id') filter(where
 (f->>'metric_order')::int<=6 and (right(f->>'report_period',5)='03-31' or f->>'period_type'='quarter_end' or (f->>'metric_code'='roe' and f->>'period_type'='single_quarter'))),'{}')) x,min(ord) first_ord from jsonb_array_elements(b->'items') with ordinality z(f,ord) group by f->'security_id',f->'symbol',f->'name',f->'report_period',f->'report_year') q)
 else (select coalesce(jsonb_agg((select jsonb_object_agg(key,value) from jsonb_each(f) where key in ('id','security_id','symbol','name','report_period','report_year','metric_code','metric_name','metric_order','value','unit','period_type','version','is_current','verification_status','verified_at','created_at','announcement_date'))),'[]') from jsonb_array_elements(b->'items') f) end items from base)
 select (b-'items')||jsonb_build_object('items',slim.items,'model_packet',m,'read_schema_version',2,'revisions',public.data_revisions(),'published',public.data_published_ref()) from base,slim,model
$$;
-- Materialize only identities in the same stable read snapshot as the filter order.
create function public.data_navigation(p_tab text,p_filters jsonb) returns jsonb language plpgsql stable set search_path='' as $$
declare entries jsonb:='[]';
begin
 if p_tab='financial' then return public.data_financial_page(p_filters,0,true);end if;
 if p_tab<>'market' then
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
 and (nullif(p_filters->>'year_from','') is null or fiscal_year>=(p_filters->>'year_from')::int)
 and (nullif(p_filters->>'year_to','') is null or fiscal_year<=(p_filters->>'year_to')::int)
 and (nullif(p_filters->>'stage','') is null or event_stage=p_filters->>'stage')
 and (nullif(p_filters->>'status','') is null or (case when amount_status='verified' and total_status='verified' then 'verified' else 'candidate' end)=p_filters->>'status')
)
 select case when p_tab='dividend' and p_filters->>'view'='years' then
 (select coalesce(jsonb_agg(jsonb_build_object('kind','annual','id',(a->>'security_id')||':'||(a->>'fiscal_year')) order by (a->>'fiscal_year')::int desc,a->>'symbol',a->>'security_id'),'[]') from jsonb_array_elements(public.review_annual_records()) a
 where (nullif(p_filters->>'stock','') is null or a->>'security_id'=p_filters->>'stock')
 and (nullif(p_filters->>'year','') is null or a->>'fiscal_year'=p_filters->>'year')
 and (nullif(p_filters->>'year_from','') is null or (a->>'fiscal_year')::int>=(p_filters->>'year_from')::int)
 and (nullif(p_filters->>'year_to','') is null or (a->>'fiscal_year')::int<=(p_filters->>'year_to')::int)
 and (nullif(p_filters->>'complete','') is null or case when a->>'status'='complete' then 'complete' else 'pending' end=p_filters->>'complete'))
 when p_tab='dividend' then (select coalesce(jsonb_agg(jsonb_build_object('kind','dividend','id',id) order by report_period desc,symbol,id),'[]') from dividend_rows)
 when p_filters->>'view'='overview' then (select coalesce(jsonb_agg(jsonb_build_object('kind','overview','id',security_id||':'||category) order by symbol,category,security_id),'[]') from overview_rows)
 else (select coalesce(jsonb_agg(jsonb_build_object('kind','source','id',id||':'||category) order by fetched_at desc,id,category),'[]') from source_rows) end into entries;

 return jsonb_build_object('items',entries,'revisions',public.data_revisions());
 end if;

 with rows as (
 select m.security_id,s.symbol,m.trade_date from public.data_market_rows m
 join public.data_detail_results r on r.security_id=m.security_id and r.read_generation=m.generation
 join public.securities s on s.security_id=m.security_id where s.is_active
 and (nullif(p_filters->>'stock','') is null or m.security_id=(p_filters->>'stock')::uuid)
 and (nullif(p_filters->>'start','') is null or m.trade_date>=(p_filters->>'start')::date)
 and (nullif(p_filters->>'end','') is null or m.trade_date<=(p_filters->>'end')::date)
 and (p_filters->>'view'<>'daily' or nullif(p_filters->>'source','') is null or m.source=p_filters->>'source')
 union all
 select r.security_id,s.symbol,(m->>'trade_date')::date from public.data_detail_results r join public.securities s using(security_id),jsonb_array_elements(r.payload->'market') m
 where r.read_generation is null and s.is_active
 and (nullif(p_filters->>'stock','') is null or r.security_id=(p_filters->>'stock')::uuid)
 and (nullif(p_filters->>'start','') is null or (m->>'trade_date')::date>=(p_filters->>'start')::date)
 and (nullif(p_filters->>'end','') is null or (m->>'trade_date')::date<=(p_filters->>'end')::date)
 and (p_filters->>'view'<>'daily' or nullif(p_filters->>'source','') is null or m->>'source'=p_filters->>'source')
 ) select coalesce(jsonb_agg(jsonb_build_object('kind','market','id',security_id||':'||trade_date) order by trade_date desc,symbol,security_id),'[]') into entries from rows;
 return jsonb_build_object('items',entries,'revisions',public.data_revisions());
end $$;
revoke all on function public.data_navigation(text,jsonb) from public,anon,authenticated;
grant execute on function public.data_navigation(text,jsonb) to service_role;
create or replace function public.dividend_save(p_payload jsonb,p_actor text) returns jsonb language plpgsql set search_path='' as $$
declare item public.dividend_events;doc public.source_documents;amount numeric;total numeric;
 rid uuid;request_id uuid;prior jsonb;fingerprint text;ver integer;changed boolean;
begin
 if coalesce(p_actor,'')='' then raise exception 'dividend_actor_required';end if;
 request_id:=(p_payload->>'request_id')::uuid;fingerprint:=md5(p_payload::text);
 if request_id is null or coalesce(p_payload->>'mode','') not in ('confirm','edit') then raise exception 'dividend_invalid_request';end if;
 select * into item from public.dividend_events where dividend_event_id=(p_payload->>'id')::uuid;
 if not found then raise exception 'dividend_record_missing';end if;
 perform 1 from public.securities where security_id=item.security_id and is_active for update;
 select data into prior from public.review_events where event_type='dividend_save' and actor=p_actor and data->>'request_id'=request_id::text;
 if found then
  if prior->>'fingerprint'<>fingerprint then raise exception 'dividend_request_reused';end if;
  return jsonb_build_object('id',prior->>'result_id','replayed',true);
 end if;
 perform public.review_reap();
 select * into item from public.dividend_events where dividend_event_id=item.dividend_event_id for update;
 if not item.is_current or item.superseded_by_plan_key is not null or item.version is distinct from (p_payload->>'version')::int then raise exception 'dividend_version_changed';end if;
 if exists(select 1 from public.review_jobs where fact_id=item.dividend_event_id and (state='queued' or (state='running' and lease_until>now()))) then raise exception 'dividend_task_active';end if;
 if coalesce(item.plan_key,'')='' or item.report_period is null
  or (item.event_stage='implemented' and item.ex_date is null)
  or (item.event_stage='approved' and item.approval_basis is null) then raise exception 'dividend_basis_incomplete';end if;
 amount:=public.review_number(case when p_payload->>'mode'='confirm' then item.cash_dividend_per_share::text else p_payload->>'amount' end,6,true);
 total:=public.review_number(case when p_payload->>'mode'='confirm' then item.cash_dividend_total::text else p_payload->>'total' end,6,true);
 select * into doc from public.source_documents where source_document_id=(p_payload->>'evidence_id')::uuid and security_id=item.security_id and report_period=item.report_period;
 if not found or coalesce(doc.document_url,'')='' or coalesce(doc.content_hash,'')='' then raise exception 'dividend_evidence_required';end if;
 if doc.document_type like 'structured_%' then
  if not exists(select 1 from jsonb_array_elements(doc.normalized_facts) f where f->>'plan_key'=item.plan_key
    and f->>'event_stage'=item.event_stage and f->>'unit'='CNY/share' and f->>'total_unit'='CNY'
    and public.review_number(f->>'cash_dividend_per_share',6,true)=amount
    and public.review_number(f->>'cash_dividend_total',6,true)=total) then raise exception 'dividend_evidence_incomplete';end if;
 elsif doc.document_type not in ('dividend_announcement','annual_report','semi_annual_report','quarterly_report','financial_report') then
  raise exception 'dividend_evidence_required';
 end if;
 changed:=item.cash_dividend_per_share is distinct from amount or item.cash_dividend_total is distinct from total
  or (item.verification_status='verified' and item.review_data->>'evidence_id' is not null
      and item.review_data->>'evidence_id' is distinct from doc.source_document_id::text);
 if p_payload->>'mode'='edit' and not changed and item.verification_status='verified'
  and coalesce(item.review_data->>'amount_status','verified')='verified' and coalesce(item.review_data->>'total_status','verified')='verified' then return jsonb_build_object('id',item.dividend_event_id,'unchanged',true);end if;
 if p_payload->>'mode'='confirm' and not changed and item.verification_status='verified' and item.review_data->>'amount_status'='verified'
  and item.review_data->>'total_status'='verified' then return jsonb_build_object('id',item.dividend_event_id,'unchanged',true);end if;
 rid:=item.dividend_event_id;
 if changed then
  select coalesce(max(version),0)+1 into ver from public.dividend_events where security_id=item.security_id and plan_key=item.plan_key;
  update public.dividend_events set is_current=false where dividend_event_id=item.dividend_event_id;
  rid:=gen_random_uuid();
  insert into public.dividend_events select (jsonb_populate_record(null::public.dividend_events,to_jsonb(item)||jsonb_build_object(
   'dividend_event_id',rid,'cash_dividend_per_share',amount,'cash_dividend_total',total,'version',ver,
   'source_document_id',doc.source_document_id,'created_at',now(),'is_current',true))).*;
  insert into public.dividend_event_sources(dividend_event_id,source_document_id,evidence_role)
   select rid,source_document_id,evidence_role from public.dividend_event_sources where dividend_event_id=item.dividend_event_id on conflict do nothing;
 end if;
 update public.dividend_events set verification_status='verified',verified_by=p_actor,verified_at=now(),review_data=
  (review_data-'ready'-'reference')||jsonb_build_object('method','manual','amount_status','verified','total_status','verified',
    'amount_verified_at',now(),'total_verified_at',now(),
    'evidence_id',doc.source_document_id,'evidence_title',doc.title,'evidence_hash',doc.content_hash)
  where dividend_event_id=rid;
 perform public.review_touch_year(item.security_id,item.fiscal_year,p_actor,'分红金额核实或修改，需重新查全');
 perform public.review_event('change','dividend:'||item.security_id||':'||item.plan_key,item.security_id,p_actor,
  jsonb_build_object('kind','dividend','fiscal_year',item.fiscal_year,'invalidate',true,'old_id',item.dividend_event_id,'new_id',rid));
 perform public.review_event('dividend_save','dividend:'||item.security_id||':'||item.plan_key,item.security_id,p_actor,
  jsonb_build_object('request_id',request_id,'fingerprint',fingerprint,'result_id',rid,'original',to_jsonb(item),'evidence_id',doc.source_document_id,'evidence_title',doc.title));
 return jsonb_build_object('id',rid,'replayed',false);
end $$;
