-- Compute the annual identity once, before reading its independent detail sections.
create or replace function public.data_read_detail(p_kind text,p_id uuid default null,p_security uuid default null,p_period date default null,p_navigation jsonb default null)
returns jsonb language sql stable set search_path='' as $$
 with record as materialized (
 select case when p_kind='financial' then (select to_jsonb(f) from public.financial_data_records f where id=p_id)
 when p_kind='dividend' then (select to_jsonb(d) from public.data_dividend_records d where id=p_id)
 when p_kind='annual' then (public.data_annual_page(jsonb_build_object('stock',p_security,'year',extract(year from p_period)::integer),0)->'items'->0)
 else jsonb_build_object('security_id',p_security,'report_period',p_period) end r
 ), identity as materialized (select coalesce((r->>'security_id')::uuid,p_security) sid,coalesce((r->>'report_period')::date,make_date((r->>'fiscal_year')::integer,12,31),p_period) period,r from record)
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
