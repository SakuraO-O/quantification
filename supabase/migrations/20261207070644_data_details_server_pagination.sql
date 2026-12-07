-- Page logical report rows in PostgreSQL before transporting facts to Edge/browser.
create function public.data_financial_page(p_filters jsonb default '{}',p_page integer default 0,p_navigation boolean default false)
returns jsonb language sql stable set search_path='' as $$
 with filtered as materialized (
 select f.* from public.financial_data_records f
 where (nullif(p_filters->>'stock','') is null or f.security_id=(p_filters->>'stock')::uuid)
 and (nullif(p_filters->>'year','') is null or f.report_year=(p_filters->>'year')::integer)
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
 ), page_groups as (
 select * from grouped order by report_period desc,symbol,security_id limit 50 offset greatest(p_page,0)*50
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
 jsonb_build_object('kind','calculation','id',g.security_id||':'||g.report_period||':'||m.metric,
 'security_id',g.security_id,'period',g.report_period,'metric',m.metric)
 from grouped g cross join unnest(array['revenue','net_profit','deducted_net_profit','operating_cashflow','roe','asset_liability_ratio']) with ordinality m(metric,ordinality)
 where p_filters->>'view'='quarter'
 ) select case when p_navigation then jsonb_build_object('items',(select coalesce(jsonb_agg(item order by report_period desc,symbol,metric_order,version desc,sort_id),'[]') from navigation))
 else jsonb_build_object('items',(select coalesce(jsonb_agg(to_jsonb(s) order by report_period desc,symbol,metric_order,version desc,id),'[]') from selected s),
 'total',case when p_filters->>'view'='metric' then (select count(*) from filtered) else (select count(*) from grouped) end,'page',p_page,'page_size',50) end
$$;

create function public.data_detail_options() returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object(
 'stocks',(select coalesce(jsonb_agg(jsonb_build_object('security_id',security_id,'symbol',symbol,'name',name) order by symbol),'[]') from public.securities where is_active and asset_type='股票'),
 'financial_years',(select coalesce(jsonb_agg(y order by y desc),'[]') from (select distinct extract(year from f.report_period)::int y from public.financial_facts f join public.securities s using(security_id) where s.is_active and s.asset_type='股票') q),
 'dividend_years',(select coalesce(jsonb_agg(y order by y desc),'[]') from (select distinct (a->>'fiscal_year')::integer y from jsonb_array_elements(public.review_annual_records()) a union select distinct fiscal_year from public.dividend_events) q),
 'providers',(select coalesce(jsonb_agg(source order by source),'[]') from (select distinct source from public.source_documents union select distinct source from public.ingestion_source_records) q where source is not null),
 'market_providers',(select coalesce(jsonb_agg(source order by source),'[]') from (select distinct source from public.ingestion_source_records where dataset_key like 'market_daily:%') q where source is not null),
 'published',(select jsonb_build_object('dashboard_version_id',dashboard_version_id,'generated_at',generated_at,'payload',jsonb_build_object('assets',
 (select coalesce(jsonb_agg(jsonb_build_object('security_id',a->'security_id','symbol',a->'symbol','data_detail_hashes',a->'data_detail_hashes')),'[]') from jsonb_array_elements(v.payload->'assets') a)))
 from public.dashboard_versions v where v.dashboard_version_id=(public.dashboard_runtime_status()->>'current_version_id')::uuid and is_complete)
 )
$$;

-- Send only model periods and their current/prior inputs requested by the page.
create function public.data_page_models(p_keys jsonb) returns jsonb language sql stable set search_path='' as $$
 with keys as (select (k->>'security_id')::uuid security_id,(k->>'period')::date period from jsonb_array_elements(p_keys) k),
 models as (select r.security_id,r.input_hashes,r.calculation_version,r.calculated_at,
 (select coalesce(jsonb_agg(s),'[]') from jsonb_array_elements(r.payload->'single_rows') s where exists(select 1 from keys k where k.security_id=r.security_id and k.period=(s->>'period')::date)) single_rows,
 (select coalesce(jsonb_agg(a),'[]') from jsonb_array_elements(r.payload->'annual_rows') a where exists(select 1 from keys k where k.security_id=r.security_id and extract(year from k.period)::int=(a->>'year')::int)) annual_rows
 from public.data_detail_results r where exists(select 1 from keys k where k.security_id=r.security_id)),
 inputs as (select f.* from public.financial_data_records f where is_current and exists(select 1 from keys k where k.security_id=f.security_id and
 (k.period=f.report_period or (date_trunc('quarter',k.period)::date-1)=f.report_period)))
 select jsonb_build_object('models',(select coalesce(jsonb_agg(to_jsonb(m)),'[]') from models m),
 'financial',(select coalesce(jsonb_agg(to_jsonb(f)),'[]') from inputs f),
 'sources',(select coalesce(jsonb_agg(jsonb_build_object('id',d.source_document_id,'category','financial','associated_data',d.normalized_facts)),'[]') from public.source_documents d where exists(select 1 from inputs f where f.source_document_id=d.source_document_id)))
$$;

create function public.data_annual_page(p_filters jsonb default '{}',p_page integer default 0) returns jsonb language sql stable set search_path='' as $$
 with filtered as materialized (select a from jsonb_array_elements(public.review_annual_records()) a
 where (nullif(p_filters->>'stock','') is null or a->>'security_id'=p_filters->>'stock')
 and (nullif(p_filters->>'year','') is null or a->>'fiscal_year'=p_filters->>'year')
 and (nullif(p_filters->>'complete','') is null or case when a->>'status'='complete' then 'complete' else 'pending' end=p_filters->>'complete')),
 page as (select a from filtered order by (a->>'fiscal_year')::integer desc,a->>'symbol',a->>'security_id' limit 50 offset greatest(p_page,0)*50)
 select jsonb_build_object('items',(select coalesce(jsonb_agg(a),'[]') from page),'total',(select count(*) from filtered),'page',p_page,'page_size',50)
$$;
revoke all on function public.data_financial_page(jsonb,integer,boolean),public.data_detail_options(),public.data_page_models(jsonb),public.data_annual_page(jsonb,integer) from public,anon,authenticated;
grant execute on function public.data_financial_page(jsonb,integer,boolean),public.data_detail_options(),public.data_page_models(jsonb),public.data_annual_page(jsonb,integer) to service_role;
