-- Canonical point-in-time facts retain all values, IDs, versions and timestamps.
update public.financial_facts f set is_current=false where is_current and metric_code in ('asset_liability_ratio','interest_debt_ratio','capital_ratio','non_performing_loan_ratio','provision_coverage')
 and period_type in ('annual','year_to_date') and exists(select 1 from public.financial_facts n
 where n.security_id=f.security_id and n.report_period=f.report_period and n.metric_code=f.metric_code and n.period_type='quarter_end' and n.is_current);
select public.review_event('change','financial:'||security_id||':'||report_period||':'||metric_code,security_id,'migration',
 jsonb_build_object('kind','financial','report_period',report_period,'metric_code',metric_code,'invalidate',true,'reason','期末口径归类更新'))
from public.financial_facts where is_current and metric_code in ('asset_liability_ratio','interest_debt_ratio','capital_ratio','non_performing_loan_ratio','provision_coverage') and period_type in ('annual','year_to_date');
update public.financial_facts set period_type='quarter_end' where metric_code in ('asset_liability_ratio','interest_debt_ratio','capital_ratio','non_performing_loan_ratio','provision_coverage') and period_type in ('annual','year_to_date');

create or replace function public.review_observe(p_kind text,p_security uuid,p_payload jsonb,p_actor text default 'source')
returns jsonb language plpgsql set search_path='' as $$
declare key text; source_key text; prior jsonb; observation jsonb; current_item jsonb; current_id uuid;
 payload jsonb; document jsonb; item_hash text; old_source jsonb; baseline text; d_id uuid;
begin
 perform 1 from public.securities where security_id=p_security for update;
 if p_kind not in ('financial','dividend') then raise exception 'review_invalid_kind'; end if;
 payload:=p_payload->'fact';
 if p_kind='financial' and payload->>'metric_code' in ('asset_liability_ratio','interest_debt_ratio','capital_ratio','non_performing_loan_ratio','provision_coverage') and payload->>'period_type' in ('annual','year_to_date') then
  payload:=payload||jsonb_build_object('period_type','quarter_end');
 end if;
 perform public.review_number(payload->>'value',14,p_kind='dividend');
 d_id:=(p_payload->>'source_document_id')::uuid;
 select to_jsonb(d) into document from public.source_documents d where source_document_id=d_id and security_id=p_security;
 if document is null then raise exception 'review_source_document_missing'; end if;
 if p_kind='financial' then
  key:=public.financial_review_key(p_security,(payload->>'report_period')::date,payload->>'metric_code',payload->>'period_type');
  select financial_fact_id into current_id from public.financial_facts where security_id=p_security
   and report_period=(payload->>'report_period')::date and metric_code=payload->>'metric_code' and period_type=payload->>'period_type' and is_current;
 else
  key:='dividend:'||p_security||':'||coalesce(payload->>'plan_key',payload->>'announcement_id');
  select dividend_event_id into current_id from public.dividend_events where security_id=p_security and is_current
   and superseded_by_plan_key is null and ((payload->>'plan_key' is not null and plan_key=payload->>'plan_key')
    or announcement_id=payload->>'announcement_id') order by version desc limit 1;
 end if;
 source_key:=(document->>'source')||':'||key;
 -- The caller provides normalized per-fact content, excluding fetch timestamps.
 item_hash:=p_payload->>'observation_hash';if coalesce(item_hash,'')='' then raise exception 'review_observation_hash_required'; end if;
 select data into prior from public.review_events where event_type='observation' and object_key=source_key order by event_id desc limit 1;
 if prior->>'hash'=item_hash then
  if current_id is not null and not exists(select 1 from public.review_jobs where fact_id=current_id) then
   current_item:=public.review_item(p_kind,current_id);
   -- Candidate stays pending until the user explicitly requests verification.
  end if;
  return jsonb_build_object('changed',false,'id',current_id);
 end if;
 if current_id is not null then current_item:=public.review_item(p_kind,current_id); end if;
 observation:=jsonb_build_object('hash',item_hash,'source',document->>'source','fact',payload,'source_document_id',d_id);
 perform public.review_event('observation',source_key,p_security,p_actor,observation);
 if current_id is null then
  -- A legacy candidate may have been moved to the correct period before its
  -- first observed sync. The exact old source document is not a new report.
  if p_kind='financial' then
   select e.data->'original'||jsonb_build_object('result_id',e.data->>'result_id') into old_source
   from public.review_events e where e.event_type='metadata' and e.object_key=key
    and e.data->'original'->>'source_document_id'=d_id::text
    and exists(select 1 from public.financial_facts f where f.financial_fact_id=(e.data->>'result_id')::uuid and f.is_current)
   order by e.event_id desc limit 1;
   if old_source is not null and (old_source->>'value')::numeric is not distinct from (payload->>'value')::numeric
    and old_source->>'unit' is not distinct from payload->>'unit'
    and old_source->>'period_type' is not distinct from payload->>'period_type' then
    return jsonb_build_object('changed',false,'baseline',true,'id',old_source->>'result_id');
   end if;
  end if;
  if p_kind='financial' then
   insert into public.financial_facts(security_id,report_period,metric_code,value,unit,period_type,source_document_id,
    announcement_date,version,verification_status)
   values(p_security,(payload->>'report_period')::date,payload->>'metric_code',(payload->>'value')::numeric,
    payload->>'unit',payload->>'period_type',d_id,(document->>'announcement_date')::date,
    (select coalesce(max(version),0)+1 from public.financial_facts where security_id=p_security
      and report_period=(payload->>'report_period')::date and metric_code=payload->>'metric_code'),'candidate') returning financial_fact_id into current_id;
  else
   insert into public.dividend_events(security_id,report_period,fiscal_year,event_stage,announcement_id,plan_key,
    cash_dividend_per_share,cash_dividend_total,ex_date,announcement_date,bonus_shares_per_share,transfer_shares_per_share,
    source_document_id,verification_status,is_current)
   values(p_security,(payload->>'report_period')::date,(payload->>'fiscal_year')::int,payload->>'event_stage',payload->>'announcement_id',payload->>'plan_key',
    (payload->>'value')::numeric,(payload->>'cash_dividend_total')::numeric,(payload->>'ex_date')::date,
    (payload->>'announcement_date')::date,(payload->>'bonus_shares_per_share')::numeric,(payload->>'transfer_shares_per_share')::numeric,d_id,'candidate',true)
   returning dividend_event_id into current_id;
   perform public.review_touch_year(p_security,(payload->>'fiscal_year')::int,p_actor,'新增分红方案');
  end if;
  perform public.review_event('change',key,p_security,p_actor,jsonb_build_object('kind',p_kind,'report_period',payload->>'report_period',
   'metric_code',payload->>'metric_code','fiscal_year',payload->>'fiscal_year','invalidate',false,'reason','新候选'));
 else
  -- Initial adoption: compare against the original provider observation saved
  -- in fact history. If unavailable, establish a baseline without discarding a
  -- pre-existing verified result whose provenance must remain intact.
  if prior is null and current_item->>'verification_status'='verified' then
   if p_kind='financial' then
    select to_jsonb(f)||jsonb_build_object('source_date',sd.announcement_date) into old_source
    from public.financial_facts f join public.source_documents sd using(source_document_id)
    where f.security_id=p_security and f.report_period=(payload->>'report_period')::date
     and f.metric_code=payload->>'metric_code' and f.period_type=payload->>'period_type'
     and sd.source=document->>'source'
     and coalesce(f.review_data->>'method','') not in ('manual','auto')
    order by f.version desc limit 1;
   else
    select to_jsonb(d)||jsonb_build_object('source_date',sd.announcement_date) into old_source
    from public.dividend_events d join public.source_documents sd using(source_document_id)
    where d.security_id=p_security and d.announcement_id=payload->>'announcement_id' and sd.source=document->>'source'
     and coalesce(d.review_data->>'method','') not in ('manual','auto')
    order by d.version desc limit 1;
   end if;
   if old_source is null or
    ((case when p_kind='financial' then old_source->>'value' else old_source->>'cash_dividend_per_share' end)::numeric
       is not distinct from (payload->>'value')::numeric
      and old_source->>'source_date' is not distinct from document->>'announcement_date') then
    return jsonb_build_object('changed',false,'baseline',true,'id',current_id);
   end if;
  end if;
  if current_item->>'verification_status'='verified' and document->>'announcement_date' is not null
    and current_item->>'announcement_date' is not null
    and (document->>'announcement_date')::date<(current_item->>'announcement_date')::date
    and not coalesce((p_payload->>'restatement')::boolean,false) then
   return jsonb_build_object('changed',false,'older_source',true,'id',current_id);
  end if;
  if prior is null and (current_item->>'value')::numeric is not distinct from (payload->>'value')::numeric
    and current_item->>'source_document_id'=d_id::text then
   -- Candidate stays pending until the user explicitly requests verification.
   return jsonb_build_object('changed',false,'id',current_id);
  end if;
  current_item:=public.review_replace(p_kind,current_id,payload||jsonb_build_object('source_document_id',d_id),false,p_actor,
    jsonb_build_object('status','changed','reason','来源自身出现新有效观察版本，需重新核实'));
  current_id:=(current_item->>'id')::uuid;
 end if;
 -- No implicit task creation during source sync.
 return jsonb_build_object('changed',true,'id',current_id);
end $$;

create or replace function public.financial_save(p_payload jsonb,p_actor text) returns jsonb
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
   or item.unit is distinct from expected_unit or item.period_type not in ('annual','year_to_date','quarter_end','single_quarter')
   or (item.period_type='single_quarter' and item.metric_code<>'roe')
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
 return jsonb_build_object('item',result,'replayed',false);
end $$;
