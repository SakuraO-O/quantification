create view public.data_dividend_records with (security_invoker=true) as
select d.dividend_event_id as id,d.security_id,s.symbol,s.name,d.report_period,d.fiscal_year,d.plan_key,
 d.event_stage,d.cash_dividend_per_share::text as cash_dividend_per_share,d.cash_dividend_total::text as cash_dividend_total,
 d.approval_date,d.approval_basis,d.ex_date,d.payment_date,d.announcement_date,d.share_basis_date,
 d.bonus_shares_per_share::text as bonus_shares_per_share,d.transfer_shares_per_share::text as transfer_shares_per_share,
 d.version,d.is_current,d.created_at,d.verification_status,d.verified_at,d.source_document_id,
 coalesce(d.review_data->>'amount_status',case when d.verification_status='verified' and d.cash_dividend_per_share is not null then 'verified' else 'candidate' end) as amount_status,
 coalesce(d.review_data->>'total_status',case when d.verification_status='verified' and d.cash_dividend_total is not null then 'verified' else 'candidate' end) as total_status,
 d.review_data->>'evidence_id' as evidence_id,d.review_data->>'evidence_title' as evidence_title,
 sd.title as source_title,sd.source,sd.document_url,sd.content_hash
from public.dividend_events d join public.securities s using(security_id)
left join public.source_documents sd using(source_document_id)
where s.is_active and s.asset_type='股票' and d.superseded_by_plan_key is null;
revoke all on public.data_dividend_records from public,anon,authenticated;
grant select on public.data_dividend_records,public.dividend_events,public.dividend_year_reviews to service_role;

create function public.dividend_save(p_payload jsonb,p_actor text) returns jsonb language plpgsql set search_path='' as $$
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
 changed:=item.cash_dividend_per_share is distinct from amount or item.cash_dividend_total is distinct from total;
 if p_payload->>'mode'='edit' and not changed and item.verification_status='verified'
  and coalesce(item.review_data->>'amount_status','verified')='verified' and coalesce(item.review_data->>'total_status','verified')='verified' then return jsonb_build_object('id',item.dividend_event_id,'unchanged',true);end if;
 if p_payload->>'mode'='confirm' and item.verification_status='verified' and item.review_data->>'amount_status'='verified'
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
    'evidence_id',doc.source_document_id,'evidence_title',doc.title,'evidence_hash',doc.content_hash)
  where dividend_event_id=rid;
 perform public.review_touch_year(item.security_id,item.fiscal_year,p_actor,'分红金额核实或修改，需重新查全');
 perform public.review_event('change','dividend:'||item.security_id||':'||item.plan_key,item.security_id,p_actor,
  jsonb_build_object('kind','dividend','fiscal_year',item.fiscal_year,'invalidate',true,'old_id',item.dividend_event_id,'new_id',rid));
 perform public.review_event('dividend_save','dividend:'||item.security_id||':'||item.plan_key,item.security_id,p_actor,
  jsonb_build_object('request_id',request_id,'fingerprint',fingerprint,'result_id',rid,'original',to_jsonb(item),'evidence_id',doc.source_document_id,'evidence_title',doc.title));
 return jsonb_build_object('id',rid,'replayed',false);
end $$;
create unique index dividend_save_request_unique on public.review_events(actor,(data->>'request_id')) where event_type='dividend_save';

create function public.dividend_annual_save(p_payload jsonb,p_actor text) returns jsonb language plpgsql set search_path='' as $$
declare sid uuid;yr integer;annual jsonb;doc public.source_documents;conclusion text;
begin
 if coalesce(p_actor,'')='' then raise exception 'dividend_actor_required';end if;
 sid:=(p_payload->>'security_id')::uuid;yr:=(p_payload->>'year')::int;conclusion:=p_payload->>'conclusion';
 perform 1 from public.securities where security_id=sid and is_active and asset_type='股票' for update;
 if not found then raise exception 'dividend_stock_missing';end if;
 select value into annual from jsonb_array_elements(public.review_annual_records()) where value->>'security_id'=sid::text and (value->>'fiscal_year')::int=yr;
 if exists(select 1 from public.dividend_events where security_id=sid and fiscal_year=yr and is_current and superseded_by_plan_key is null
  and (coalesce(plan_key,'')='' or (event_stage='implemented' and ex_date is null) or (event_stage='approved' and approval_basis is null))) then raise exception 'dividend_year_not_ready';end if;
 if annual is null or not (annual->>'ready')::boolean or (annual->>'unresolved')::int>0 then raise exception 'dividend_year_not_ready';end if;
 if (annual->>'version')::int is distinct from (p_payload->>'version')::int then raise exception 'dividend_year_changed';end if;
 if annual->>'status'='complete' then return annual;end if;
 if not coalesce((p_payload->>'scope_checked')::boolean,false) then raise exception 'dividend_year_scope_required';end if;
 select * into doc from public.source_documents where source_document_id=(p_payload->>'evidence_id')::uuid and security_id=sid and report_period=make_date(yr,12,31);
 if not found or doc.document_type like 'structured_%' or length(doc.content_hash)<>64 or coalesce(doc.document_url,'')='' then raise exception 'dividend_formal_evidence_required';end if;
 if doc.document_type<>'annual_report' and not coalesce((doc.evidence_scope->>'full_year')::boolean,false) then raise exception 'dividend_year_evidence_incomplete';end if;
 if conclusion='zero' then
  if not coalesce((doc.evidence_scope->>'full_year')::boolean,false) or doc.evidence_scope->>'cash_dividend_conclusion' is distinct from 'zero'
   or coalesce((annual->>'positive_plans')::int,0)>0 then raise exception 'dividend_year_zero_evidence';end if;
 elsif conclusion='with_dividend' then
  if coalesce((annual->>'positive_plans')::int,0)=0 then raise exception 'dividend_year_no_dividend';end if;
 else raise exception 'dividend_year_conclusion_required';end if;
 insert into public.dividend_year_reviews(security_id,fiscal_year,status,source_document_id,version,reviewed_by,reviewed_at,zero_confirmed,evidence_scope)
 values(sid,yr,'complete',doc.source_document_id,1,p_actor,now(),conclusion='zero',doc.evidence_scope||jsonb_build_object('full_year',true,'conclusion',conclusion))
 on conflict(security_id,fiscal_year) do update set status='complete',source_document_id=excluded.source_document_id,
 version=public.dividend_year_reviews.version+1,reviewed_by=p_actor,reviewed_at=now(),zero_confirmed=excluded.zero_confirmed,evidence_scope=excluded.evidence_scope;
 perform public.review_event('change','annual:'||sid||':'||yr,sid,p_actor,jsonb_build_object('kind','annual','fiscal_year',yr,'invalidate',true,'reason','年度查全完成'));
 return public.review_overview();
end $$;
revoke all on function public.dividend_save(jsonb,text),public.dividend_annual_save(jsonb,text) from public,anon,authenticated;
grant execute on function public.dividend_save(jsonb,text),public.dividend_annual_save(jsonb,text) to service_role;
