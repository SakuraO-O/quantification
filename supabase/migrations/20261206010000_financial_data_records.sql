-- Read all supported facts, including history, without the legacy review tab scope.
-- Numeric values cross the JSON boundary as decimal text to preserve source precision.
create view public.financial_data_records with (security_invoker=true) as
select f.financial_fact_id as id, f.security_id, s.symbol, s.name,
  f.report_period, extract(year from f.report_period)::integer as report_year,
  f.metric_code, array_position(array['revenue','net_profit','deducted_net_profit',
    'operating_cashflow','roe','asset_liability_ratio','earnings_per_share','free_cashflow',
    'interest_debt_ratio','operating_cashflow_per_share','capital_ratio','net_interest_margin',
    'non_performing_loan_ratio','provision_coverage'], f.metric_code) as metric_order,
  m.name as metric_name, f.value::text as value, f.unit,
  f.period_type, f.version, f.is_current, f.verification_status,
  f.verified_at, f.created_at, f.announcement_date, f.source_document_id,
  f.review_data->>'revision_basis' as revision_basis,
  d.title as source_title, d.source, d.document_type, d.document_url,
  d.content_hash, d.fetched_at,
  f.review_data->>'evidence_id' as evidence_id,
  f.review_data->>'evidence_title' as evidence_title,
  f.review_data->>'evidence_hash' as evidence_hash,
  f.review_data->'reference' as reference,
  f.review_data->>'weighted_average_shares' as weighted_average_shares
from public.financial_facts f
join public.securities s using (security_id)
join public.metric_definitions m using (metric_code)
left join public.source_documents d using (source_document_id)
where s.is_active and s.asset_type='股票'
  and f.metric_code in ('revenue','net_profit','deducted_net_profit','operating_cashflow',
    'roe','asset_liability_ratio','earnings_per_share','free_cashflow','interest_debt_ratio',
    'operating_cashflow_per_share','capital_ratio','net_interest_margin',
    'non_performing_loan_ratio','provision_coverage');
revoke all on public.financial_data_records from public, anon, authenticated;
grant select on public.financial_data_records to service_role;

-- Invoker views require explicit privileges on the referenced tables as well.
grant select on public.financial_facts, public.securities, public.metric_definitions,
  public.source_documents to service_role;
