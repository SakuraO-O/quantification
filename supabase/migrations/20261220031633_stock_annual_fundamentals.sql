insert into public.metric_definitions (metric_code,name,unit,definition,requires_confirmation)
values
 ('capital_expenditure','长期资产购建支出','CNY','全年合并现金流量表购建固定资产、无形资产和其他长期资产支付的现金。',true),
 ('monetary_funds','货币资金','CNY','合并资产负债表年末货币资金。',true),
 ('gross_margin','年报披露毛利率','percent','年报披露的合并全口径毛利率。',true),
 ('operating_cost','营业成本','CNY','合并利润表全年营业成本。',true),
 ('statement_revenue','合并利润表营业收入','CNY','与营业成本同一合并利润表的营业收入，用于毛利率。',true),
 ('total_assets','资产总计','CNY','合并资产负债表年末资产总计。',true),
 ('total_liabilities','负债合计','CNY','合并资产负债表年末负债合计。',true),
 ('core_tier1_capital_ratio','核心一级资本充足率','percent','银行年报集团年末核心一级资本充足率，保留计量方法。',true)
on conflict (metric_code) do nothing;

-- Immutable version contents are projected before crossing the database/Edge boundary.
create or replace function public.dashboard_read_packet(p_version uuid default null,p_symbol text default null,p_quarterly boolean default false,p_allocation boolean default false)
returns jsonb language plpgsql stable set search_path='' as $$
declare runtime jsonb; wanted uuid; v public.dashboard_versions; projected jsonb; summaries jsonb;
begin
 begin runtime:=public.dashboard_runtime_status();exception when others then runtime:=null;end;
 wanted:=coalesce(p_version,(runtime->>'current_version_id')::uuid);
 if wanted is null then select dashboard_version_id into wanted from public.dashboard_publication_checks where status='succeeded' order by finished_at desc limit 1;end if;
 select * into v from public.dashboard_versions where dashboard_version_id=wanted and is_complete;
 if not found then return null;end if;
 select coalesce(jsonb_agg(a-'quarterly'-'annual' order by ord),'[]') into summaries from jsonb_array_elements(v.payload->'assets') with ordinality x(a,ord);
 select coalesce(jsonb_agg(case when p_quarterly then a else a-'quarterly'-'annual' end order by ord),'[]') into projected
 from jsonb_array_elements(v.payload->'assets') with ordinality x(a,ord) where p_symbol is null or a->>'symbol'=p_symbol;
 return jsonb_build_object('version',jsonb_build_object('dashboard_version_id',v.dashboard_version_id,'generated_at',v.generated_at,'latest_market_date',v.latest_market_date,'completeness',v.completeness,
 'payload',(v.payload-'assets')||jsonb_build_object('assets',projected)),
 'summary_assets',case when p_symbol is null then null else summaries end,'runtime',runtime,
 'review',public.review_overview(v.dashboard_version_id),
 'allocation',case when p_allocation then public.compute_portfolio_allocation() else null end);
end $$;

create or replace function public.financial_save(p_payload jsonb,p_actor text) returns jsonb
language plpgsql set search_path='' as $$
declare item public.financial_facts; evidence public.source_documents;
 request_id uuid; prior_request jsonb; fingerprint text; target_value numeric;
 result_id uuid; next_version integer; result jsonb; metadata jsonb; expected_unit text; annual_metric boolean; normalized jsonb;
begin
 if coalesce(p_actor,'')='' then raise exception 'financial_actor_required'; end if;
 request_id:=(p_payload->>'request_id')::uuid;
 if request_id is null or p_payload->>'mode' not in ('confirm','edit') or p_payload->>'mode' is null then
  raise exception 'financial_invalid_request';
 end if;
 fingerprint:=md5(p_payload::text);
 select * into item from public.financial_facts where financial_fact_id=(p_payload->>'id')::uuid;
 if not found then raise exception 'financial_record_missing'; end if;
 perform 1 from public.securities where security_id=item.security_id and is_active and asset_type='股票' for update;
 if not found then raise exception 'financial_record_missing'; end if;
 select data into prior_request from public.review_events where event_type='financial_save'
  and actor=p_actor and data->>'request_id'=request_id::text;
 if found then
  if prior_request->>'fingerprint' is distinct from fingerprint then raise exception 'financial_request_reused'; end if;
  select to_jsonb(r) into result from public.financial_data_records r where id=(prior_request->>'result_id')::uuid;
  if result is null then
   select to_jsonb(f)||jsonb_build_object('id',f.financial_fact_id) into result from public.financial_facts f
    where f.financial_fact_id=(prior_request->>'result_id')::uuid;
  end if;
  return jsonb_build_object('item',result,'replayed',true);
 end if;
 perform public.review_reap();
 select * into item from public.financial_facts where financial_fact_id=item.financial_fact_id for update;
 if not item.is_current or (p_payload->>'version')::integer is distinct from item.version then
  raise exception 'financial_version_changed';
 end if;
 if exists(select 1 from public.review_jobs where fact_id=item.financial_fact_id
    and (state='queued' or (state='running' and lease_until>now()))) then
  raise exception 'financial_task_active';
 end if;
 select unit into expected_unit from public.metric_definitions where metric_code=item.metric_code;
 annual_metric:=item.metric_code in ('capital_expenditure','monetary_funds','gross_margin','operating_cost',
   'statement_revenue','total_assets','total_liabilities','core_tier1_capital_ratio');
 if (not annual_metric and item.metric_code not in ('revenue','net_profit','deducted_net_profit','operating_cashflow',
   'roe','asset_liability_ratio','earnings_per_share','free_cashflow','interest_debt_ratio',
   'operating_cashflow_per_share','capital_ratio','net_interest_margin','non_performing_loan_ratio','provision_coverage'))
   or item.unit is distinct from expected_unit or item.period_type not in ('annual','year_to_date','quarter_end','single_quarter')
   or (item.period_type='single_quarter' and item.metric_code<>'roe')
   or to_char(item.report_period,'MM-DD') not in ('03-31','06-30','09-30','12-31')
   or (item.period_type='annual' and to_char(item.report_period,'MM-DD')<>'12-31')
   or (item.period_type='year_to_date' and to_char(item.report_period,'MM-DD')='12-31')
   or (item.period_type='quarter_end' and item.metric_code not in ('asset_liability_ratio','interest_debt_ratio',
        'capital_ratio','non_performing_loan_ratio','provision_coverage','monetary_funds','total_assets',
       'total_liabilities','core_tier1_capital_ratio'))
   or (annual_metric and (to_char(item.report_period,'MM-DD')<>'12-31' or item.period_type<>
       case when item.metric_code in ('monetary_funds','total_assets','total_liabilities','core_tier1_capital_ratio')
         then 'quarter_end' else 'annual' end)) then
  raise exception 'financial_basis_incomplete';
 end if;
 target_value:=public.review_number(case when p_payload->>'mode'='confirm' then item.value::text
   else p_payload->>'value' end,case when item.unit='CNY' then 14 else 6 end,false);
 select * into evidence from public.source_documents where source_document_id=(p_payload->>'evidence_id')::uuid
   and security_id=item.security_id
   and (report_period=item.report_period or (document_type='annual_report' and report_period>item.report_period
        and item.period_type in ('annual','quarter_end') and to_char(item.report_period,'MM-DD')='12-31'));
 if not found or coalesce(evidence.document_url,'')='' or coalesce(evidence.content_hash,'')='' then
  raise exception 'financial_evidence_required';
 end if;
 if annual_metric or evidence.report_period<>item.report_period then
  if evidence.document_type not in ('annual_report','financial_report') then raise exception 'financial_evidence_required'; end if;
  select f into normalized from jsonb_array_elements(evidence.normalized_facts) f
   where f->>'metric_code'=item.metric_code and f->>'period_type'=item.period_type
     and f->>'unit'=item.unit and f->>'report_period'=item.report_period::text
     and public.review_number(f->>'value',14,false)=target_value
     and (evidence.report_period=item.report_period
          or f->>'revision_basis'='reported_comparative'
          or (f->>'revision_basis'='restated_comparative' and coalesce(f->>'comparability_key','')<>''))
   limit 1;
  if not found or (item.metric_code='capital_expenditure' and target_value<0) then
   raise exception 'financial_evidence_value_mismatch';
  end if;
 end if;
 if item.period_type='single_quarter' then
  if not exists(select 1 from jsonb_array_elements(evidence.normalized_facts) f
    where f->>'metric_code'='roe' and f->>'period_type'='single_quarter'
    and f->>'period_start'=date_trunc('quarter',item.report_period)::date::text and f->>'period_end'=item.report_period::text
    and f->>'annualized'='false' and f->>'roe_method'='weighted'
    and f->>'revision_basis' in ('original_report','latest_available')
    and f->>'revision_basis'=item.review_data->>'revision_basis'
    and public.review_number(f->>'value',6,false)=target_value) then raise exception 'financial_basis_incomplete';end if;
 end if;
 if evidence.document_type like 'structured_%' then
  if not exists(select 1 from jsonb_array_elements(evidence.normalized_facts) f
    where f->>'metric_code'=item.metric_code and f->>'period_type'=item.period_type
      and f->>'unit'=item.unit and f->>'report_period'=item.report_period::text
      and public.review_number(f->>'value',14,false)=target_value) then
   raise exception 'financial_evidence_value_mismatch';
  end if;
 elsif evidence.document_type not in ('annual_report','quarterly_report','semi_annual_report','financial_report') then
  raise exception 'financial_evidence_required';
 end if;
 if p_payload->>'mode'='confirm' and item.verification_status='verified' then
  if item.review_data->>'evidence_id' is distinct from evidence.source_document_id::text then
   raise exception 'financial_already_verified';
  end if;
  result_id:=item.financial_fact_id;
 elsif p_payload->>'mode'='edit' and item.value=target_value
   and item.verification_status='verified' and item.review_data->>'evidence_id'=evidence.source_document_id::text then
  result_id:=item.financial_fact_id;
 else
  metadata:=jsonb_build_object('method','manual','evidence_id',evidence.source_document_id,
    'evidence_title',evidence.title,'evidence_hash',evidence.content_hash);
  if normalized is not null then metadata:=metadata||jsonb_strip_nulls(jsonb_build_object(
    'revision_basis',normalized->>'revision_basis','comparability_key',normalized->>'comparability_key'));end if;
  if item.period_type='single_quarter' then metadata:=metadata||jsonb_build_object('revision_basis',item.review_data->>'revision_basis');end if;
  if p_payload->>'mode'='confirm' or (item.verification_status<>'verified' and item.value=target_value) then
   -- Confirming the same value changes verification state, preserving version and creation time.
   result_id:=item.financial_fact_id;
   update public.financial_facts set verification_status='verified',verified_by=p_actor,verified_at=now(),
    review_data=(review_data-'ready')||metadata where financial_fact_id=result_id;
  else
   select coalesce(max(version),0)+1 into next_version from public.financial_facts
    where security_id=item.security_id and report_period=item.report_period and metric_code=item.metric_code;
   update public.financial_facts set is_current=false where financial_fact_id=item.financial_fact_id;
   insert into public.financial_facts(security_id,report_period,metric_code,value,unit,period_type,
     announcement_date,source_document_id,version,is_current,verification_status,verified_by,verified_at,review_data)
   values(item.security_id,item.report_period,item.metric_code,target_value,item.unit,item.period_type,
     coalesce(evidence.announcement_date,item.announcement_date),evidence.source_document_id,next_version,true,'verified',p_actor,now(),
     (item.review_data-'reference'-'ready'-'revision_basis')||metadata||jsonb_build_object('original',to_jsonb(item)))
   returning financial_fact_id into result_id;
  end if;
  perform public.review_event('change',public.financial_review_key(item.security_id,item.report_period,item.metric_code,item.period_type),
    item.security_id,p_actor,jsonb_build_object('kind','financial','report_period',item.report_period,
      'metric_code',item.metric_code,'reason','人工核实完成','invalidate',true,'old_id',item.financial_fact_id,'new_id',result_id));
 end if;
 perform public.review_event('financial_save',public.financial_review_key(item.security_id,item.report_period,item.metric_code,item.period_type),
   item.security_id,p_actor,jsonb_build_object('request_id',request_id,'fingerprint',fingerprint,
    'result_id',result_id,'original',to_jsonb(item),'evidence_id',evidence.source_document_id,
    'evidence_title',evidence.title,'evidence_hash',evidence.content_hash,'mode',p_payload->>'mode'));
 select to_jsonb(r) into result from public.financial_data_records r where id=result_id;
 if result is null and annual_metric then
  select to_jsonb(f)||jsonb_build_object('id',f.financial_fact_id) into result
   from public.financial_facts f where f.financial_fact_id=result_id;
 end if;
 return jsonb_build_object('item',result,'replayed',false);
end $$;
