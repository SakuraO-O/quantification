-- Structured snapshots retain the facts they can support as manual evidence.
alter table public.source_documents add column normalized_facts jsonb not null default '[]'::jsonb
  check (jsonb_typeof(normalized_facts)='array');

create function public.financial_save(p_payload jsonb,p_actor text) returns jsonb
language plpgsql set search_path='' as $$
declare item public.financial_facts; evidence public.source_documents;
 request_id uuid; prior_request jsonb; fingerprint text; target_value numeric;
 result_id uuid; next_version integer; result jsonb; metadata jsonb; expected_unit text;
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
 if item.metric_code not in ('revenue','net_profit','deducted_net_profit','operating_cashflow',
   'roe','asset_liability_ratio','earnings_per_share','free_cashflow','interest_debt_ratio',
   'operating_cashflow_per_share','capital_ratio','net_interest_margin','non_performing_loan_ratio','provision_coverage')
   or item.unit is distinct from expected_unit or item.period_type not in ('annual','year_to_date','quarter_end')
   or to_char(item.report_period,'MM-DD') not in ('03-31','06-30','09-30','12-31')
   or (item.period_type='annual' and to_char(item.report_period,'MM-DD')<>'12-31')
   or (item.period_type='year_to_date' and to_char(item.report_period,'MM-DD')='12-31')
   or (item.period_type='quarter_end' and item.metric_code not in ('asset_liability_ratio','interest_debt_ratio',
       'capital_ratio','non_performing_loan_ratio','provision_coverage')) then
  raise exception 'financial_basis_incomplete';
 end if;
 target_value:=public.review_number(case when p_payload->>'mode'='confirm' then item.value::text
   else p_payload->>'value' end,case when item.unit='CNY' then 14 else 6 end,false);
 select * into evidence from public.source_documents where source_document_id=(p_payload->>'evidence_id')::uuid
   and security_id=item.security_id and report_period=item.report_period;
 if not found or coalesce(evidence.document_url,'')='' or coalesce(evidence.content_hash,'')='' then
  raise exception 'financial_evidence_required';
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
 return jsonb_build_object('item',result,'replayed',false);
end $$;
create unique index financial_save_request_unique on public.review_events(actor,(data->>'request_id'))
 where event_type='financial_save';
revoke all on function public.financial_save(jsonb,text) from public,anon,authenticated;
grant execute on function public.financial_save(jsonb,text) to service_role;
