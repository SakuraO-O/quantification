-- Immutable version contents are projected before crossing the database/Edge boundary.
create function public.dashboard_read_packet(p_version uuid default null,p_symbol text default null,p_quarterly boolean default false,p_allocation boolean default false)
returns jsonb language plpgsql stable set search_path='' as $$
declare runtime jsonb; wanted uuid; v public.dashboard_versions; projected jsonb; summaries jsonb;
begin
 begin runtime:=public.dashboard_runtime_status();exception when others then runtime:=null;end;
 wanted:=coalesce(p_version,(runtime->>'current_version_id')::uuid);
 if wanted is null then select dashboard_version_id into wanted from public.dashboard_publication_checks where status='succeeded' order by finished_at desc limit 1;end if;
 select * into v from public.dashboard_versions where dashboard_version_id=wanted and is_complete;
 if not found then return null;end if;
 select coalesce(jsonb_agg(a-'quarterly' order by ord),'[]') into summaries from jsonb_array_elements(v.payload->'assets') with ordinality x(a,ord);
 select coalesce(jsonb_agg(case when p_quarterly then a else a-'quarterly' end order by ord),'[]') into projected
 from jsonb_array_elements(v.payload->'assets') with ordinality x(a,ord) where p_symbol is null or a->>'symbol'=p_symbol;
 return jsonb_build_object('version',jsonb_build_object('dashboard_version_id',v.dashboard_version_id,'generated_at',v.generated_at,'latest_market_date',v.latest_market_date,'completeness',v.completeness,
 'payload',(v.payload-'assets')||jsonb_build_object('assets',projected)),
 'summary_assets',case when p_symbol is null then null else summaries end,'runtime',runtime,
 'review',public.review_overview(v.dashboard_version_id),
 'allocation',case when p_allocation then public.compute_portfolio_allocation() else null end);
end $$;
create table public.data_catalog_state(singleton boolean primary key default true check(singleton),revision bigint not null default 0);
insert into public.data_catalog_state(singleton) values(true);
create function public.data_catalog_changed() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='INSERT' then if not exists(select 1 from new_rows) then return null;end if;
 elsif tg_op='DELETE' then if not exists(select 1 from old_rows) then return null;end if;
 elsif tg_op='UPDATE' then if not exists(select to_jsonb(n) from new_rows n except select to_jsonb(o) from old_rows o) then return null;end if;
 end if;
 update public.data_catalog_state set revision=revision+1 where singleton;return null;
end $$;
do $$ declare t text;begin
 foreach t in array array['securities','financial_facts','dividend_events','source_documents','ingestion_source_records'] loop
 execute format('create trigger data_catalog_insert after insert on public.%I referencing new table as new_rows for each statement execute function public.data_catalog_changed()',t);
 execute format('create trigger data_catalog_update after update on public.%I referencing old table as old_rows new table as new_rows for each statement execute function public.data_catalog_changed()',t);
 execute format('create trigger data_catalog_delete after delete on public.%I referencing old table as old_rows for each statement execute function public.data_catalog_changed()',t);
 execute format('create trigger data_catalog_truncate after truncate on public.%I for each statement execute function public.data_catalog_changed()',t);
 end loop;end $$;
create or replace function public.data_detail_options() returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object(
 'catalog_rev',(select revision::text||':'||current_date::text from public.data_catalog_state where singleton),'stocks',(select coalesce(jsonb_agg(jsonb_build_object('security_id',security_id,'symbol',symbol,'name',name) order by symbol),'[]') from public.securities where is_active and asset_type='股票'),
 'financial_years',(select coalesce(jsonb_agg(y order by y desc),'[]') from (select distinct extract(year from f.report_period)::int y from public.financial_facts f join public.securities s using(security_id) where s.is_active and s.asset_type='股票') q),
 'dividend_years',(select coalesce(jsonb_agg(y order by y desc),'[]') from (select distinct generate_series(coalesce(extract(year from max(f.report_period))::int,extract(year from current_date)::int)-9,coalesce(extract(year from max(f.report_period))::int,extract(year from current_date)::int)) y from public.securities s left join public.financial_facts f using(security_id) where s.is_active and s.asset_type='股票' group by s.security_id union select distinct fiscal_year from public.dividend_events) q),
 'providers',(select coalesce(jsonb_agg(source order by source),'[]') from (select distinct source from public.source_documents union select distinct source from public.ingestion_source_records) q where source is not null),
 'market_providers',(select coalesce(jsonb_agg(source order by source),'[]') from (select distinct source from public.ingestion_source_records where dataset_key like 'market_daily:%') q where source is not null),
 'published',(select jsonb_build_object('dashboard_version_id',dashboard_version_id,'generated_at',generated_at,'payload',jsonb_build_object('assets',
 (select coalesce(jsonb_agg(jsonb_build_object('security_id',a->'security_id','symbol',a->'symbol','data_detail_hashes',a->'data_detail_hashes')),'[]') from jsonb_array_elements(v.payload->'assets') a)))
 from public.dashboard_versions v where v.dashboard_version_id=(public.dashboard_runtime_status()->>'current_version_id')::uuid and is_complete)
 )
$$;

create or replace function public.review_annual_records() returns jsonb language sql stable set search_path='' as $$
 with scope as (
  select s.security_id,s.symbol,s.name,coalesce(extract(year from max(f.report_period))::int,extract(year from current_date)::int) last_year
   from public.securities s left join public.financial_facts f using(security_id)
   where s.is_active and s.asset_type='股票' group by s.security_id
 ), plan_counts as (
 select security_id,fiscal_year,count(*) filter(where coalesce(review_data->>'amount_status',verification_status)<>'verified' or event_stage='proposal') unresolved,
 count(*) filter(where cash_dividend_per_share>0) positive_plans
 from public.dividend_events where is_current and superseded_by_plan_key is null group by security_id,fiscal_year
 ), evidence as (
 select distinct security_id,report_period from public.source_documents
 where document_type in ('annual_report','financial_report','structured_financial_snapshot','structured_cashflow_snapshot') and report_period<current_date
 ), years as (
  select s.*,y fiscal_year from scope s cross join lateral generate_series(s.last_year-9,s.last_year) y
 ), rows as (
  select y.*,coalesce(r.status,'pending') status,coalesce(r.version,0) version,r.source_document_id,
   r.reviewed_at,r.review_note,r.zero_confirmed,r.evidence_scope,
   (d.security_id is not null) ready,coalesce(c.unresolved,0) unresolved,coalesce(c.positive_plans,0) positive_plans
  from years y left join public.dividend_year_reviews r using(security_id,fiscal_year) left join plan_counts c using(security_id,fiscal_year) left join evidence d on d.security_id=y.security_id and d.report_period=make_date(y.fiscal_year,12,31)
 ) select coalesce(jsonb_agg(to_jsonb(rows) order by case when ready and status<>'complete' then 0 when status='complete' then 1 else 2 end,fiscal_year desc,name),'[]') from rows
$$;
alter table public.data_catalog_state enable row level security;
revoke all on public.data_catalog_state from public,anon,authenticated;
grant select,update on public.data_catalog_state to service_role;
revoke all on function public.dashboard_read_packet(uuid,text,boolean,boolean),public.data_catalog_changed() from public,anon,authenticated;
grant execute on function public.dashboard_read_packet(uuid,text,boolean,boolean),public.data_catalog_changed() to service_role;
