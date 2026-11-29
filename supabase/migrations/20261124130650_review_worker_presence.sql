-- Explicit user-triggered checks; heartbeat is not a guarantee of Wind success.
create table public.review_worker_presence (
 worker_key text primary key check(worker_key='local-wind'),
 state text not null check(state in ('online','offline','failed')),
 seen_at timestamptz not null default clock_timestamp()
);
alter table public.review_worker_presence enable row level security;
revoke all on public.review_worker_presence from public,anon,authenticated;
grant all on public.review_worker_presence to service_role;
alter table public.review_jobs drop constraint review_jobs_state_check;
alter table public.review_jobs add constraint review_jobs_state_check check(state in ('queued','running','completed','failed','expired','cancelled'));

create function public.review_worker_status() returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('state',case when state='online' and seen_at>=clock_timestamp()-interval '90 seconds' then 'online' else 'offline' end,
  'seen_at',seen_at,'reported_state',state,'heartbeat_seconds',30,'timeout_seconds',90)
 from (select (select state from public.review_worker_presence where worker_key='local-wind') state,
  (select seen_at from public.review_worker_presence where worker_key='local-wind') seen_at) p
$$;

create or replace function public.review_reap() returns void language plpgsql set search_path='' as $$
declare j public.review_jobs; item record; target record; offline boolean;
begin
 -- Same issuer-before-job lock order as manual changes and late callbacks.
 perform pg_advisory_xact_lock(hashtextextended('review-local-worker',0));
 offline:=public.review_worker_status()->>'state'<>'online';
 for target in select q.job_id,coalesce(f.security_id,d.security_id) sid from public.review_jobs q
  left join public.financial_facts f on q.fact_kind='financial' and f.financial_fact_id=q.fact_id
  left join public.dividend_events d on q.fact_kind='dividend' and d.dividend_event_id=q.fact_id
  where q.kind='verification' and ((offline and q.state='queued') or (q.state='running' and q.lease_until<now()))
  order by coalesce(f.security_id,d.security_id),q.job_id loop
  perform 1 from public.securities where security_id=target.sid for update;
  select * into j from public.review_jobs where job_id=target.job_id and
   ((offline and state='queued') or (state='running' and lease_until<now())) for update;
  if not found then continue; end if;
  if j.state='queued' then
   update public.review_jobs set state='cancelled',lease_token=null,lease_until=null,
    error='本地执行器离线，已撤销未领取任务',updated_at=now(),result=jsonb_build_object('status','cancelled','reason','worker_offline') where job_id=j.job_id;
   select object_key,security_id into item from public.quarterly_review_records where id=j.fact_id;
   perform public.review_event('task_cancelled',coalesce(item.object_key,j.object_key),target.sid,'system',
    jsonb_build_object('job_id',j.job_id,'attempt_seq',j.attempt_seq,'reason','worker_offline'));
  else
   update public.review_jobs set state='failed',lease_token=null,lease_until=null,error='校验执行超时，请人工核实或主动重试',updated_at=now() where job_id=j.job_id;
  end if;
 end loop;
 update public.review_jobs set state='failed',error='云端工作流未按时启动或执行超时',updated_at=now()
  where kind='publish' and state in ('queued','running') and coalesce(lease_until,created_at+interval '10 minutes')<now();
end $$;

create function public.review_heartbeat(p_state text default 'online') returns jsonb language plpgsql set search_path='' as $$
begin
 if p_state not in ('online','offline','failed') or p_state is null then raise exception 'review_invalid_worker_state'; end if;
 perform pg_advisory_xact_lock(hashtextextended('review-local-worker',0));
 -- Reap against the OLD presence before refreshing it. Coming back online
 -- must not revive queued tasks whose previous heartbeat has expired.
 perform public.review_reap();
 insert into public.review_worker_presence(worker_key,state,seen_at) values('local-wind',p_state,clock_timestamp())
  on conflict(worker_key) do update set state=excluded.state,seen_at=excluded.seen_at;
 if p_state<>'online' then perform public.review_reap(); end if;
 return public.review_worker_status();
end $$;


create or replace function public.review_enqueue(p_kind text,p_id uuid,p_actor text) returns jsonb language plpgsql set search_path='' as $$
declare item jsonb; job public.review_jobs; key text;
begin
 perform public.review_reap();
 if public.review_worker_status()->>'state'<>'online' then return jsonb_build_object('state','skipped','reason','worker_offline'); end if;
 item:=public.review_item(p_kind,p_id);
 perform 1 from public.securities where security_id=(item->>'security_id')::uuid for update;
 item:=public.review_item(p_kind,p_id);
 if item->>'verification_status'='verified' then raise exception 'review_already_verified'; end if;
 key:=p_kind||':'||p_id||':'||(item->>'fact_hash');
 select * into job from public.review_jobs where kind='verification' and object_key=key for update;
 if found and (job.state='queued' or (job.state='running' and job.lease_until>now())) then return to_jsonb(job); end if;
 insert into public.review_jobs(kind,object_key,fact_kind,fact_id,fact_hash,state,requested_by)
 values('verification',key,p_kind,p_id,item->>'fact_hash','queued',p_actor)
 on conflict on constraint review_jobs_kind_object_key_key do update set state='queued',attempt_seq=public.review_jobs.attempt_seq+1,
  lease_token=null,lease_until=null,error=null,result=null,requested_by=p_actor,updated_at=now()
 returning * into job;
 if p_kind='financial' then update public.financial_facts set review_data=review_data-'ready' where financial_fact_id=p_id;
 else update public.dividend_events set review_data=review_data-'ready' where dividend_event_id=p_id; end if;
 perform public.review_event('attempt',item->>'object_key',(item->>'security_id')::uuid,p_actor,
  jsonb_build_object('job_id',job.job_id,'attempt_seq',job.attempt_seq,'state','queued'));
 return to_jsonb(job);
end $$;

create or replace function public.review_claim(p_kind text,p_job uuid default null,p_attempt int default null)
returns jsonb language plpgsql set search_path='' as $$
declare j public.review_jobs; item jsonb;
begin
 if p_kind='verification' then
  perform public.review_reap();
  if public.review_worker_status()->>'state'<>'online' then return null; end if;
 end if;
 select * into j from public.review_jobs where kind=p_kind and (p_job is null or job_id=p_job)
  and (p_attempt is null or attempt_seq=p_attempt)
  and (state='queued' or (p_kind='publish' and state='running' and lease_until<now()))
  order by updated_at for update skip locked limit 1;
 if not found then return null; end if;
 update public.review_jobs set state='running',lease_token=gen_random_uuid(),
  attempt_seq=attempt_seq+case when j.state='running' then 1 else 0 end,
  lease_until=now()+case when p_kind='publish' then interval '30 minutes' else interval '10 minutes' end,
  updated_at=now() where job_id=j.job_id returning * into j;
 if p_kind='verification' then
  begin item:=public.review_item(j.fact_kind,j.fact_id);
   if item->>'fact_hash'<>j.fact_hash or item->>'verification_status'='verified' then raise exception 'stale'; end if;
  exception when others then
   update public.review_jobs set state='expired',error='事实版本已变化' where job_id=j.job_id;
   return null;
  end;
 end if;
 return to_jsonb(j)||jsonb_build_object('item',item);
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
  key:='financial:'||p_security||':'||(payload->>'report_period')||':'||(payload->>'metric_code');
  select financial_fact_id into current_id from public.financial_facts where security_id=p_security
   and report_period=(payload->>'report_period')::date and metric_code=payload->>'metric_code' and is_current;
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
     and f.metric_code=payload->>'metric_code' and sd.source=document->>'source'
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

create or replace function public.review_command(p_action text,p_payload jsonb,p_actor text) returns jsonb
language plpgsql set search_path='' as $$
declare item jsonb; x jsonb; results jsonb:='[]'; sid uuid; evidence jsonb; fresh jsonb;
 kind text; id uuid; note text; changes jsonb; original_input jsonb; value numeric; year int; annual jsonb; job public.review_jobs;
begin
 perform public.review_reap();
 if coalesce(p_actor,'')='' then raise exception 'review_actor_required'; end if;
 if p_action='enqueue' then
  if jsonb_typeof(p_payload->'items') is distinct from 'array' or jsonb_array_length(p_payload->'items') not between 1 and 100 then raise exception 'review_batch_size'; end if;
  for x in select e.value from jsonb_array_elements(p_payload->'items') e loop
   results:=results||jsonb_build_array(public.review_enqueue(x->>'kind',(x->>'id')::uuid,p_actor));
  end loop;
  return results;
 elsif p_action in ('confirm','mark_ready','metadata') then
  if jsonb_array_length(p_payload->'items') not between 1 and 100 then raise exception 'review_batch_size'; end if;
  -- A failed item rolls back the whole RPC, including any previous item writes.
  for x in select e.value from jsonb_array_elements(p_payload->'items') e order by e.value->>'security_id',e.value->>'id' loop
   kind:=x->>'kind';id:=(x->>'id')::uuid;item:=public.review_item(kind,id);sid:=(item->>'security_id')::uuid;
   perform 1 from public.securities where security_id=sid for update;
   item:=public.review_item(kind,id);
   if x->>'fact_hash' is distinct from item->>'fact_hash' or item->>'verification_status'='verified' then raise exception 'review_version_changed'; end if;
   if exists(select 1 from public.review_jobs j where j.fact_id=id and
       (j.state='queued' or (j.state='running' and j.lease_until>now()))) then raise exception 'review_task_active'; end if;
   note:=btrim(coalesce(x->>'note',''));if length(note) not between 1 and 1000 then raise exception 'review_note_required'; end if;
   evidence:=public.review_evidence((x->>'evidence_id')::uuid,sid);
   changes:=coalesce(x->'changes','{}');
   if evidence->>'report_period' is distinct from coalesce(changes->>'report_period',item->>'report_period') then raise exception 'review_evidence_period_mismatch'; end if;
   if not coalesce((x->>'reviewed')::boolean,false) then raise exception 'review_evidence_not_reviewed'; end if;
   if p_action='metadata' then
    if changes ? 'revision_basis' and coalesce(changes->>'revision_basis','') not in ('original_report','latest_available') then
     raise exception 'review_revision_basis_invalid';
    end if;
    original_input:=changes;
    if changes->>'unit' in ('万元','亿元','百万元') then
     value:=public.review_number(changes->>'value',14,false)*(case changes->>'unit' when '万元' then 10000 when '亿元' then 100000000 else 1000000 end);
     changes:=changes||jsonb_build_object('unit','CNY','value',value::text);
    end if;
    if changes->>'currency' is distinct from 'CNY' then raise exception 'review_currency_unsupported'; end if;
    if to_char((changes->>'report_period')::date,'MM-DD') not in ('03-31','06-30','09-30','12-31') then raise exception 'review_invalid_period'; end if;
    value:=public.review_number(changes->>'value',case when item->>'unit'='CNY' then 14 else 6 end,kind='dividend');
    if value is null or value::text in ('NaN','Infinity','-Infinity') then raise exception 'review_invalid_value'; end if;
    if kind='dividend' then
     if changes->>'unit' is distinct from 'CNY/share' or changes->>'period_type' is distinct from 'event' then raise exception 'review_invalid_basis'; end if;
     perform public.review_number(changes->>'cash_dividend_total',14,true);
     perform public.review_number(changes->>'bonus_shares_per_share',6,true);
     perform public.review_number(changes->>'transfer_shares_per_share',6,true);
    end if;
    if kind='financial' and changes->>'unit' is distinct from
     (case when item->>'metric_code' in ('roe','asset_liability_ratio') then 'percent' else 'CNY' end) then raise exception 'review_invalid_unit'; end if;
    if kind='financial' and changes->>'period_type' is distinct from
     (case when to_char((changes->>'report_period')::date,'MM-DD')='12-31' then 'annual' else 'year_to_date' end) then raise exception 'review_invalid_basis'; end if;
    fresh:=public.review_replace(kind,id,changes||jsonb_build_object('source_document_id',evidence->>'source_document_id'),false,p_actor,
      jsonb_build_object('status','pending','note',note,'evidence_id',evidence->>'source_document_id','original_input',original_input,'revision_basis',changes->>'revision_basis'));
    if not (fresh->>'metadata_complete')::boolean then raise exception 'review_metadata_incomplete'; end if;
   else
    if not (item->>'metadata_complete')::boolean then raise exception 'review_metadata_incomplete'; end if;
    if not coalesce((x->>'reviewed')::boolean,false) then raise exception 'review_evidence_not_reviewed'; end if;
    if p_action='mark_ready' then
     if x->>'mode' is distinct from 'candidate' then raise exception 'review_batch_mode'; end if;
     if kind='financial' then update public.financial_facts set review_data=review_data||jsonb_build_object(
      'ready',true,'note',note,'evidence_id',evidence->>'source_document_id') where financial_fact_id=id;
     else update public.dividend_events set review_data=review_data||jsonb_build_object(
      'ready',true,'note',note,'evidence_id',evidence->>'source_document_id') where dividend_event_id=id; end if;
     fresh:=public.review_item(kind,id);
    else
     if jsonb_array_length(p_payload->'items')>1 and not coalesce((item->'review_data'->>'ready')::boolean,false) then raise exception 'review_batch_not_ready'; end if;
     if jsonb_array_length(p_payload->'items')>1 and x->>'mode' is distinct from 'candidate' then raise exception 'review_batch_mode'; end if;
     if x->>'mode'='candidate' then value:=(item->>'value')::numeric;
     elsif x->>'mode'='reference' then
      if item->'review_data'->'reference'->>'unit' is distinct from item->>'unit'
       or item->'review_data'->'reference'->>'report_period' is distinct from item->>'report_period'
       or item->'review_data'->'reference'->>'period_type' is distinct from item->>'period_type'
       or (item->>'unit'<>'percent' and item->'review_data'->'reference'->>'currency' is distinct from 'CNY')
       or item->'review_data'->'reference'->>'wind_code' is distinct from (right(item->>'symbol',6)||(case when left(item->>'symbol',2)='sh' then '.SH' else '.SZ' end))
       then raise exception 'review_reference_not_comparable'; end if;
      if kind='dividend' then
       -- Adoption only changes per-share cash. Never splice another event's
       -- amount into the candidate's identity, total or share distribution.
       if nullif(btrim(item->'fields'->>'plan_key'),'') is null
        or item->'review_data'->'reference'->>'plan_key' is distinct from item->'fields'->>'plan_key'
        or (item->'review_data'->'reference'->>'fiscal_year')::int is distinct from (item->>'fiscal_year')::int
        or item->'review_data'->'reference'->>'event_stage' is distinct from item->'fields'->>'event_stage'
        or item->'review_data'->'reference'->>'ex_date' is distinct from item->'fields'->>'ex_date'
        or item->'review_data'->'reference'->>'approval_basis' is distinct from item->'fields'->>'approval_basis'
        or item->'review_data'->'reference'->>'cash_dividend_total' is null
        or item->'review_data'->'reference'->>'bonus_shares_per_share' is null
        or item->'review_data'->'reference'->>'transfer_shares_per_share' is null
        or (item->'review_data'->'reference'->>'cash_dividend_total')::numeric is distinct from (item->'fields'->>'cash_dividend_total')::numeric
        or (item->'review_data'->'reference'->>'bonus_shares_per_share')::numeric is distinct from (item->'fields'->>'bonus_shares_per_share')::numeric
        or (item->'review_data'->'reference'->>'transfer_shares_per_share')::numeric is distinct from (item->'fields'->>'transfer_shares_per_share')::numeric
        then raise exception 'review_reference_plan_mismatch'; end if;
      end if;
      value:=(item->'review_data'->'reference'->>'value')::numeric;
     elsif x->>'mode'='custom' then value:=(x->>'value')::numeric;
     else raise exception 'review_invalid_mode'; end if;
     value:=public.review_number(value::text,case when item->>'unit'='CNY' then 14 else 6 end,kind='dividend');
     fresh:=public.review_replace(kind,id,jsonb_build_object('value',value::text,'source_document_id',evidence->>'source_document_id'),true,p_actor,
      jsonb_build_object('method','manual','note',note,'reference',item->'review_data'->'reference','original',item));
    end if;
   end if;
   perform public.review_event(p_action,item->>'object_key',sid,p_actor,
    jsonb_build_object('original',item,'result_id',fresh->>'id','note',note,'evidence_id',evidence->>'source_document_id'));
   results:=results||jsonb_build_array(fresh);
  end loop;
  return results;
 elsif p_action='annual' then
  sid:=(p_payload->>'security_id')::uuid;year:=(p_payload->>'fiscal_year')::int;
  perform 1 from public.securities where security_id=sid and is_active and asset_type='股票' for update;
  select e.value into annual from jsonb_array_elements(public.review_annual_records()) e where
    e.value->>'security_id'=sid::text and (e.value->>'fiscal_year')::int=year;
  if annual is null or not (annual->>'ready')::boolean or (annual->>'unresolved')::int>0 then raise exception 'review_year_not_ready'; end if;
  if (annual->>'version')::int<>(p_payload->>'version')::int then raise exception 'review_year_changed'; end if;
  if annual->>'status'='complete' then raise exception 'review_year_already_complete'; end if;
  if not coalesce((p_payload->>'scope_checked')::boolean,false) then raise exception 'review_year_scope_required'; end if;
  evidence:=public.review_evidence((p_payload->>'evidence_id')::uuid,sid);
  if evidence->>'report_period' is distinct from make_date(year,12,31)::text then raise exception 'review_evidence_period_mismatch'; end if;
  if evidence->>'document_type' like 'structured_%' or length(evidence->>'content_hash')<>64 then raise exception 'review_formal_evidence_required'; end if;
  if p_payload->>'conclusion'='zero' then
   if (annual->>'positive_plans')::int>0 or not coalesce((p_payload->>'zero_confirmed')::boolean,false) then raise exception 'review_year_zero_evidence'; end if;
  elsif p_payload->>'conclusion'='with_dividend' then
   if (annual->>'positive_plans')::int=0 then raise exception 'review_year_no_dividend'; end if;
  else raise exception 'review_year_conclusion_required'; end if;
  note:=btrim(coalesce(p_payload->>'note',''));if length(note) not between 1 and 1000 then raise exception 'review_note_required'; end if;
  insert into public.dividend_year_reviews(security_id,fiscal_year,status,source_document_id,version,reviewed_by,reviewed_at,review_note,zero_confirmed,evidence_scope)
  values(sid,year,'complete',(evidence->>'source_document_id')::uuid,1,p_actor,now(),note,
    coalesce((p_payload->>'zero_confirmed')::boolean,false),jsonb_build_object('scope_checked',true,'conclusion',p_payload->>'conclusion'))
  on conflict(security_id,fiscal_year) do update set status='complete',source_document_id=excluded.source_document_id,
    version=public.dividend_year_reviews.version+1,reviewed_by=p_actor,reviewed_at=now(),review_note=note,
    zero_confirmed=excluded.zero_confirmed,evidence_scope=excluded.evidence_scope;
  perform public.review_event('change','annual:'||sid||':'||year,sid,p_actor,
    jsonb_build_object('kind','annual','fiscal_year',year,'reason','年度查全完成','invalidate',false,'note',note));
  return public.review_overview();
 elsif p_action='publish' then
  -- One active publish request; a terminal request gets a new attempt.
  insert into public.review_jobs(kind,object_key,state,target_revision,requested_by)
   values('publish','dashboard','queued',public.review_revision(),p_actor)
  on conflict on constraint review_jobs_kind_object_key_key do update set
   state=case when public.review_jobs.state in ('queued','running') and coalesce(public.review_jobs.lease_until,now()+interval '1 minute')>now() then public.review_jobs.state else 'queued' end,
   attempt_seq=case when public.review_jobs.state in ('queued','running') and coalesce(public.review_jobs.lease_until,now()+interval '1 minute')>now() then public.review_jobs.attempt_seq else public.review_jobs.attempt_seq+1 end,
   target_revision=case when public.review_jobs.state in ('queued','running') and coalesce(public.review_jobs.lease_until,now()+interval '1 minute')>now() then public.review_jobs.target_revision else excluded.target_revision end,
   lease_until=case when public.review_jobs.state in ('queued','running') and coalesce(public.review_jobs.lease_until,now()+interval '1 minute')>now() then public.review_jobs.lease_until else null end,
   lease_token=case when public.review_jobs.state in ('queued','running') and coalesce(public.review_jobs.lease_until,now()+interval '1 minute')>now() then public.review_jobs.lease_token else null end,
   error=null,result=null,requested_by=p_actor,updated_at=now()
   returning * into job;
  return to_jsonb(job);
 else raise exception 'review_unknown_action'; end if;
end $$;

create or replace function public.review_overview(p_version uuid default null) returns jsonb language sql stable set search_path='' as $$
 with annual as (select value item from jsonb_array_elements(public.review_annual_records())),
 changes as (select distinct on(object_key) * from public.review_events
   where event_type='change' and event_id>public.review_published_revision(p_version) order by object_key,event_id desc)
 select jsonb_build_object('revision',public.review_revision(),'published_revision',public.review_published_revision(p_version),
  'pending_facts',(select count(*) from public.quarterly_review_records where verification_status<>'verified'),
  'pending_years',(select count(*) from annual where (item->>'ready')::boolean and item->>'status'<>'complete'),
  'waiting_years',(select count(*) from annual where not (item->>'ready')::boolean),
  'auto',(select count(*) from public.quarterly_review_records where status='auto'),
  'manual',(select count(*) from public.quarterly_review_records where status in ('manual','legacy')),
  'pending_publish',(select count(*) from changes),
  'invalidations',(select coalesce(jsonb_agg(jsonb_build_object('security_id',security_id,'symbol',(select s.symbol from public.securities s where s.security_id=invalid.security_id),'object_key',object_key)||data),'[]')
    from (select distinct on(object_key) * from public.review_events where event_type='change' and event_id>public.review_published_revision(p_version) and (data->>'invalidate')::boolean order by object_key,event_id desc) invalid),
  'latest_publish_job',(select to_jsonb(j)-'lease_token' from public.review_jobs j where kind='publish' order by updated_at desc limit 1),
  'latest_job',(select to_jsonb(j) from public.review_jobs j order by updated_at desc limit 1),
  'worker',public.review_worker_status())
$$;

create or replace function public.review_enqueue_all(p_actor text) returns jsonb language plpgsql set search_path='' as $$
declare r record; total int:=0; job jsonb;
begin
 perform public.review_reap();
 if public.review_worker_status()->>'state'<>'online' then return jsonb_build_object('queued',0,'skipped',true,'reason','worker_offline'); end if;
 for r in select kind,id from public.quarterly_review_records where verification_status<>'verified' order by security_id,id loop
  begin job:=public.review_enqueue(r.kind,r.id,p_actor);if job->>'state' in ('queued','running') then total:=total+1;end if;
  exception when raise_exception then if sqlerrm not in ('review_item_not_current','review_already_verified') then raise; end if;end;
 end loop;
 return jsonb_build_object('queued',total);
end $$;


do $$ declare f regprocedure; begin
 for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on p.pronamespace=n.oid
 where n.nspname='public' and p.proname like 'review_%' loop
 execute format('revoke all on function %s from public,anon,authenticated',f);
 execute format('grant execute on function %s to service_role',f);
 end loop;
end $$;
