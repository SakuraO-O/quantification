create or replace function public.review_annual_records() returns jsonb language sql stable set search_path='' as $$
 with scope as (
  select s.security_id,s.symbol,s.name,coalesce(extract(year from max(f.report_period))::int,extract(year from current_date)::int) last_year
   from public.securities s left join public.financial_facts f using(security_id)
   where s.is_active and s.asset_type='股票' group by s.security_id
 ), years as (
  select s.*,y fiscal_year from scope s cross join lateral generate_series(s.last_year-9,s.last_year) y
 ), rows as (
  select y.*,coalesce(r.status,'pending') status,coalesce(r.version,0) version,r.source_document_id,
   r.reviewed_at,r.review_note,r.zero_confirmed,r.evidence_scope,
   exists(select 1 from public.source_documents d where d.security_id=y.security_id
    and d.report_period=make_date(y.fiscal_year,12,31)
    and d.document_type in ('annual_report','financial_report','structured_financial_snapshot','structured_cashflow_snapshot')
    and make_date(y.fiscal_year,12,31)<current_date) ready,
   (select count(*) from public.dividend_events d where d.security_id=y.security_id and d.fiscal_year=y.fiscal_year
    and d.is_current and d.superseded_by_plan_key is null and (coalesce(d.review_data->>'amount_status',d.verification_status)<>'verified' or d.event_stage='proposal')) unresolved,
   (select count(*) from public.dividend_events d where d.security_id=y.security_id and d.fiscal_year=y.fiscal_year
    and d.is_current and d.superseded_by_plan_key is null
    and d.cash_dividend_per_share>0) positive_plans
  from years y left join public.dividend_year_reviews r using(security_id,fiscal_year)
 ) select coalesce(jsonb_agg(to_jsonb(rows) order by case when ready and status<>'complete' then 0 when status='complete' then 1 else 2 end,fiscal_year desc,name),'[]') from rows
$$;
-- Do not carry a legacy annual-zero declaration into the new evidence contract.
do $$ declare r record;begin
 for r in select y.*,d.evidence_scope as source_scope from public.dividend_year_reviews y
  left join public.source_documents d using(source_document_id)
  where y.status='complete' and not exists(select 1 from public.dividend_events v
    where v.security_id=y.security_id and v.fiscal_year=y.fiscal_year and v.is_current
    and v.superseded_by_plan_key is null and v.cash_dividend_per_share>0) loop
  if not coalesce((r.source_scope->>'full_year')::boolean,false) or r.source_scope->>'cash_dividend_conclusion' is distinct from 'zero' then
   perform public.review_event('annual_evidence_invalidated','annual:'||r.security_id||':'||r.fiscal_year,r.security_id,'migration',to_jsonb(r));
   update public.dividend_year_reviews set status='pending',version=version+1,review_note='待关联覆盖全年的明确零分红依据'
    where security_id=r.security_id and fiscal_year=r.fiscal_year;
   perform public.review_event('change','annual:'||r.security_id||':'||r.fiscal_year,r.security_id,'migration',
    jsonb_build_object('kind','annual','fiscal_year',r.fiscal_year,'invalidate',true,'reason','全年零分红依据待核实'));
  else
   update public.dividend_year_reviews set zero_confirmed=true,evidence_scope=evidence_scope||r.source_scope
    where security_id=r.security_id and fiscal_year=r.fiscal_year;
  end if;
 end loop;
end $$;
