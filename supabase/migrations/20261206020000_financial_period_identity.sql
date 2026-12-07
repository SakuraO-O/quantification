-- Add period-aware current identities without rewriting existing facts or audit keys.
alter table public.financial_facts drop constraint financial_facts_period_type_check;
alter table public.financial_facts add constraint financial_facts_period_type_check
  check (period_type in ('single_quarter','year_to_date','ttm','annual','quarter_end'));
drop index public.financial_facts_current_unique;
create unique index financial_facts_current_unique
  on public.financial_facts(security_id,report_period,metric_code,period_type) where is_current;

-- Existing cumulative/annual dependencies keep their keys. Independent single
-- quarters and explicit quarter-end facts have distinct audit and invalidation keys.
create function public.financial_review_key(p_security uuid,p_period date,p_metric text,p_basis text)
returns text language sql immutable set search_path='' as $$
  select 'financial:'||p_security||':'||p_period||':'||p_metric||
    case when p_basis=case when to_char(p_period,'MM-DD')='12-31' then 'annual' else 'year_to_date' end
      then '' else ':'||p_basis end
$$;
revoke all on function public.financial_review_key(uuid,date,text,text) from public,anon,authenticated;
grant execute on function public.financial_review_key(uuid,date,text,text) to service_role;

create or replace view public.quarterly_review_records with (security_invoker=true) as
with facts as (
 select 'financial'::text kind,f.financial_fact_id id,f.security_id,f.report_period,
   extract(year from f.report_period)::int fiscal_year,f.metric_code,
   f.value::text value,f.unit,f.period_type,f.version,f.verification_status,
   f.verified_by,f.verified_at,f.source_document_id,f.review_data,f.created_at,
   jsonb_build_object('period_type',f.period_type) fields
 from public.financial_facts f where f.is_current and f.metric_code in
   ('net_profit','deducted_net_profit','revenue','operating_cashflow','roe','asset_liability_ratio')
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
 where s.is_active and s.asset_type='股票' and coalesce(f.fiscal_year,9999)>=
  coalesce((select extract(year from max(x.report_period))::int-10 from public.financial_facts x where x.security_id=f.security_id),extract(year from current_date)::int-10)
)
select x.*,
 case when verification_status='verified' then coalesce(review_data->>'method','legacy')
   else coalesce(review_data->>'status','pending') end status,
 case coalesce(review_data->>'status','pending') when 'changed' then 1 when 'diff' then 2 when 'basis' then 3 when 'failed' then 4 else 5 end status_order,
 coalesce(verified_at,(review_data->>'checked_at')::timestamptz,created_at) review_updated_at,
 md5(jsonb_build_array(id,report_period,metric_code,value,unit,period_type,version,source_document_id,fields)::text) fact_hash,
 coalesce((value is not null and report_period is not null and source_document_id is not null and
  case when kind='financial' then
    unit=case when metric_code in ('roe','asset_liability_ratio') then 'percent' else 'CNY' end
    and (period_type=case when to_char(report_period,'MM-DD')='12-31' then 'annual' else 'year_to_date' end
      or (metric_code='asset_liability_ratio' and period_type='quarter_end'))
    and to_char(report_period,'MM-DD') in ('03-31','06-30','09-30','12-31')
  else fiscal_year=extract(year from report_period)::int and fields->>'plan_key' is not null and fields->>'plan_key' not like 'review:%'
    and fields->>'cash_dividend_total' is not null
    and ((fields->>'event_stage'='implemented' and fields->>'ex_date' is not null)
      or (fields->>'event_stage'='approved' and fields->>'approval_basis' is not null)
      or fields->>'event_stage'='proposal') end),false) metadata_complete
from scoped x;

create or replace function public.review_replace(p_kind text,p_id uuid,p_changes jsonb,p_verified boolean,p_actor text,p_data jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare old jsonb; fresh uuid; sid uuid; period date; ver int; old_year int; target uuid;
begin
 old:=public.review_item(p_kind,p_id);sid:=(old->>'security_id')::uuid;
 -- Serialize a security's logical facts, including edits that move a period.
 perform 1 from public.securities where security_id=sid for update;
 old:=public.review_item(p_kind,p_id);period:=coalesce((p_changes->>'report_period')::date,(old->>'report_period')::date);
 old_year:=(old->>'fiscal_year')::int;
 if p_kind='financial' then
  if exists(select 1 from public.financial_facts where security_id=sid and report_period=period
     and metric_code=old->>'metric_code'
     and period_type=coalesce(p_changes->>'period_type',old->>'period_type')
     and is_current and financial_fact_id<>p_id) then raise exception 'review_target_exists'; end if;
  select coalesce(max(version),0)+1 into ver from public.financial_facts
    where security_id=sid and report_period=period and metric_code=old->>'metric_code';
  update public.financial_facts set is_current=false where financial_fact_id=p_id;
  insert into public.financial_facts(security_id,report_period,metric_code,value,unit,period_type,
    announcement_date,source_document_id,version,is_current,verification_status,verified_by,verified_at,review_data)
   values(sid,period,old->>'metric_code',coalesce(p_changes->>'value',old->>'value')::numeric,
    coalesce(p_changes->>'unit',old->>'unit'),coalesce(p_changes->>'period_type',old->>'period_type'),
    coalesce((select announcement_date from public.source_documents where source_document_id=(p_changes->>'source_document_id')::uuid),(old->>'announcement_date')::date),coalesce((p_changes->>'source_document_id')::uuid,(old->>'source_document_id')::uuid),
    ver,true,case when p_verified then 'verified' else 'candidate' end,
    case when p_verified then p_actor end,case when p_verified then now() end,coalesce(p_data,'{}'))
   returning financial_fact_id into fresh;
 elsif p_kind='dividend' then
  select dividend_event_id into target from public.dividend_events where security_id=sid and is_current
    and dividend_event_id<>p_id and plan_key=coalesce(p_changes->>'plan_key',old->'fields'->>'plan_key') for update;
  if target is not null then
   if p_changes->>'supersedes_id' is distinct from target::text then raise exception 'review_plan_link_required'; end if;
   if exists(select 1 from public.review_jobs where fact_id=target and state in ('queued','running')) then raise exception 'review_task_active'; end if;
   update public.dividend_events set is_current=false,superseded_by_plan_key=p_changes->>'plan_key' where dividend_event_id=target;
  end if;
  update public.dividend_events set is_current=false,superseded_by_plan_key=coalesce(p_changes->>'plan_key',plan_key,'review:'||p_id) where dividend_event_id=p_id;
  insert into public.dividend_events(security_id,report_period,fiscal_year,event_stage,announcement_id,plan_key,
    cash_dividend_per_share,cash_dividend_total,ex_date,payment_date,announcement_date,
    bonus_shares_per_share,transfer_shares_per_share,approval_basis,source_document_id,version,is_current,
    verification_status,verified_by,verified_at,review_data)
  select sid,period,extract(year from period)::int,
    coalesce(p_changes->>'event_stage',d.event_stage),d.announcement_id,coalesce(p_changes->>'plan_key',d.plan_key,'review:'||p_id),
    coalesce(p_changes->>'value',d.cash_dividend_per_share::text)::numeric,
    coalesce(p_changes->>'cash_dividend_total',d.cash_dividend_total::text)::numeric,
    coalesce(p_changes->>'ex_date',d.ex_date::text)::date,d.payment_date,coalesce((select announcement_date from public.source_documents where source_document_id=(p_changes->>'source_document_id')::uuid),d.announcement_date),
    coalesce(p_changes->>'bonus_shares_per_share',d.bonus_shares_per_share::text)::numeric,
    coalesce(p_changes->>'transfer_shares_per_share',d.transfer_shares_per_share::text)::numeric,
    coalesce(p_changes->>'approval_basis',d.approval_basis),
    coalesce((p_changes->>'source_document_id')::uuid,d.source_document_id),
    (select coalesce(max(z.version),0)+1 from public.dividend_events z where z.security_id=sid
      and coalesce(z.plan_key,'review:'||p_id)=coalesce(p_changes->>'plan_key',d.plan_key,'review:'||p_id)),
    true,case when p_verified then 'verified' else 'candidate' end,
    case when p_verified then p_actor end,case when p_verified then now() end,coalesce(p_data,'{}')
   from public.dividend_events d where d.dividend_event_id=p_id returning dividend_event_id into fresh;
  insert into public.dividend_event_sources(dividend_event_id,source_document_id,evidence_role)
    select fresh,source_document_id,evidence_role from public.dividend_event_sources where dividend_event_id=p_id or dividend_event_id=target on conflict do nothing;
  perform public.review_touch_year(sid,old_year,p_actor,'分红事实变更，需重新查全');
  if old_year<>extract(year from period)::int then
    perform public.review_touch_year(sid,extract(year from period)::int,p_actor,'分红报告年度变更');
  end if;
 else raise exception 'invalid_fact_kind'; end if;
 perform public.review_event('change',old->>'object_key',sid,p_actor,
  jsonb_build_object('kind',p_kind,'report_period',old->>'report_period','metric_code',old->>'metric_code',
   'fiscal_year',old_year,'reason',case when p_verified then '核实完成' else '旧依据失效，重新核实' end,
   'invalidate',not p_verified,'old_id',p_id,'new_id',fresh,'old_value',old->>'value','new_value',p_changes->>'value'));
 return public.review_item(p_kind,fresh);
end $$;

create or replace function public.review_observe(p_kind text,p_security uuid,p_payload jsonb,p_actor text default 'source')
returns jsonb language plpgsql set search_path='' as $$
declare key text; source_key text; prior jsonb; observation jsonb; current_item jsonb; current_id uuid;
 payload jsonb; document jsonb; item_hash text; old_source jsonb; baseline text; d_id uuid;
begin
 perform 1 from public.securities where security_id=p_security for update;
 if p_kind not in ('financial','dividend') then raise exception 'review_invalid_kind'; end if;
 payload:=p_payload->'fact';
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
