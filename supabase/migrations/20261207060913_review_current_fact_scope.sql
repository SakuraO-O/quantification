-- Source observation reads every supported current fact. The legacy Wind
-- queue remains limited to its existing metrics and reporting window.
create view public.review_current_records with (security_invoker=true) as
with facts as (
 select 'financial'::text kind,f.financial_fact_id id,f.security_id,f.report_period,
   extract(year from f.report_period)::int fiscal_year,f.metric_code,
   f.value::text value,f.unit,f.period_type,f.version,f.verification_status,
   f.verified_by,f.verified_at,f.source_document_id,f.review_data,f.created_at,
   jsonb_build_object('period_type',f.period_type) fields
 from public.financial_facts f where f.is_current and f.metric_code in
   ('net_profit','deducted_net_profit','revenue','operating_cashflow','roe','asset_liability_ratio','earnings_per_share','free_cashflow','interest_debt_ratio','operating_cashflow_per_share','capital_ratio','net_interest_margin','non_performing_loan_ratio','provision_coverage')
 union all
 select 'dividend',d.dividend_event_id,d.security_id,d.report_period,d.fiscal_year,'cash_dividend_per_share',
   d.cash_dividend_per_share::text,'CNY/share','event',d.version,d.verification_status,
   d.verified_by,d.verified_at,d.source_document_id,d.review_data,d.created_at,
   jsonb_build_object('announcement_id',d.announcement_id,'plan_key',d.plan_key,'event_stage',d.event_stage,'approval_basis',d.approval_basis,
    'cash_dividend_total',d.cash_dividend_total::text,'ex_date',d.ex_date,
    'bonus_shares_per_share',d.bonus_shares_per_share::text,
    'transfer_shares_per_share',d.transfer_shares_per_share::text,'announcement_date',d.announcement_date)
 from public.dividend_events d where d.is_current and d.superseded_by_plan_key is null
), scoped as (
 select f.*,s.symbol,s.name,s.market,sd.source,sd.document_url,sd.content_hash,sd.announcement_date,
  sd.document_type,coalesce(m.name,'每股现金分红') metric_name,
  case when f.kind='financial' then public.financial_review_key(f.security_id,f.report_period,f.metric_code,f.period_type)
   else 'dividend:'||f.security_id||':'||coalesce(f.fields->>'plan_key',f.fields->>'announcement_id',f.id::text) end object_key
 from facts f join public.securities s using(security_id)
 left join public.source_documents sd using(source_document_id)
 left join public.metric_definitions m using(metric_code)
 where s.is_active and s.asset_type='股票'
)
select x.*,
 case when verification_status='verified' then coalesce(review_data->>'method','legacy')
   else coalesce(review_data->>'status','pending') end status,
 case coalesce(review_data->>'status','pending') when 'changed' then 1 when 'diff' then 2 when 'basis' then 3 when 'failed' then 4 else 5 end status_order,
 coalesce(verified_at,(review_data->>'checked_at')::timestamptz,created_at) review_updated_at,
 md5(jsonb_build_array(id,report_period,metric_code,value,unit,period_type,version,source_document_id,fields)::text) fact_hash,
 coalesce((value is not null and report_period is not null and source_document_id is not null and
  case when kind='financial' then
    metric_code in ('net_profit','deducted_net_profit','revenue','operating_cashflow','roe','asset_liability_ratio') and unit=case when metric_code in ('roe','asset_liability_ratio') then 'percent' else 'CNY' end
    and (period_type=case when to_char(report_period,'MM-DD')='12-31' then 'annual' else 'year_to_date' end
      or (metric_code='asset_liability_ratio' and period_type='quarter_end'))
    and to_char(report_period,'MM-DD') in ('03-31','06-30','09-30','12-31')
  else fiscal_year=extract(year from report_period)::int and fields->>'plan_key' is not null and fields->>'plan_key' not like 'review:%'
    and fields->>'cash_dividend_total' is not null
    and ((fields->>'event_stage'='implemented' and fields->>'ex_date' is not null)
      or (fields->>'event_stage'='approved' and fields->>'approval_basis' is not null)
      or fields->>'event_stage'='proposal') end),false) metadata_complete
from scoped x;

revoke all on public.review_current_records from public,anon,authenticated;
grant select on public.review_current_records to service_role;

create or replace view public.quarterly_review_records with (security_invoker=true) as
select r.* from public.review_current_records r
where (r.kind='dividend' or r.metric_code in ('net_profit','deducted_net_profit','revenue','operating_cashflow','roe','asset_liability_ratio'))
 and coalesce(r.fiscal_year,9999)>=coalesce(
  (select extract(year from max(f.report_period))::int-10 from public.financial_facts f where f.security_id=r.security_id),
  extract(year from current_date)::int-10);

create or replace function public.review_item(p_kind text,p_id uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare item jsonb;
begin
 select to_jsonb(r) into item from public.review_current_records r where kind=p_kind and id=p_id;
 if item is null then raise exception 'review_item_not_current';end if;
 if not exists(select 1 from public.quarterly_review_records where kind=p_kind and id=p_id) then
  item:=jsonb_set(item,'{metadata_complete}','false');
 end if;
 return item;
end $$;
revoke all on function public.review_item(text,uuid) from public,anon,authenticated;
grant execute on function public.review_item(text,uuid) to service_role;
