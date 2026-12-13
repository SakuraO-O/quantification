-- Stock valuation facts and index coverage are independently traceable.
alter table public.valuation_daily alter column value drop not null;
alter table public.valuation_daily add column issue text, add column fetched_at timestamptz;
alter table public.asset_daily_signals add column pe_history jsonb;

alter function public.data_input_hash(uuid) rename to data_input_hash_before_valuation;
create function public.data_input_hash(p_security uuid) returns text language sql stable set search_path='' as $$
 select md5(jsonb_build_array(public.data_input_hash_before_valuation(p_security),
 (select coalesce(jsonb_agg(to_jsonb(v) order by trade_date,valuation_type),'[]') from public.valuation_daily v where security_id=p_security),
 (select coalesce(jsonb_agg(to_jsonb(s) order by ingestion_source_record_id),'[]') from public.ingestion_source_records s where ingestion_source_record_id in (select ingestion_source_record_id from public.valuation_daily where security_id=p_security)))::text)
$$;
alter function public.data_hashes(uuid) rename to data_hashes_before_valuation;
create function public.data_hashes(p_security uuid) returns jsonb language sql stable set search_path='' as $$
 select h || jsonb_build_object('market',md5(jsonb_build_array(h->'market',
 (select coalesce(jsonb_agg(to_jsonb(v) order by trade_date,valuation_type),'[]') from public.valuation_daily v where security_id=p_security),
 (select coalesce(jsonb_agg(to_jsonb(s) order by ingestion_source_record_id),'[]') from public.ingestion_source_records s where ingestion_source_record_id in (select ingestion_source_record_id from public.valuation_daily where security_id=p_security)))::text))
 from public.data_hashes_before_valuation(p_security) h
$$;
create or replace function public.data_detail_inputs_v2(p_security uuid) returns jsonb language sql stable set search_path='' as $$
 select public.data_detail_inputs(p_security)||jsonb_build_object(
 'input_revisions',to_jsonb(v)-'security_id'-'source',
 'valuations',(select coalesce(jsonb_agg(to_jsonb(q) order by trade_date,valuation_type),'[]') from public.valuation_daily q where security_id=p_security),
 'valuation_sources',(select coalesce(jsonb_agg(to_jsonb(s) order by ingestion_source_record_id),'[]') from public.ingestion_source_records s where ingestion_source_record_id in (select ingestion_source_record_id from public.valuation_daily where security_id=p_security)))
 from public.data_object_revisions v where security_id=p_security
$$;

create or replace function public.data_revision_changed() returns trigger language plpgsql set search_path='' as $$
declare changed jsonb;keys jsonb:='{}';r jsonb;sid uuid;b integer;link record;quote_changed boolean:=true;doc_changed boolean:=true;
begin
 if tg_op='TRUNCATE' then
 b:=case tg_table_name when 'financial_facts' then 5 when 'source_documents' then 23 when 'market_daily' then 30 when 'valuation_daily' then 24 when 'asset_daily_signals' then 8 when 'dividend_events' then 22 when 'dividend_year_reviews' then 22 when 'dividend_event_sources' then 22 when 'securities' then 31 else 16 end;
 select coalesce(jsonb_object_agg(security_id,b),'{}') into keys from public.securities;perform public.data_bump_revisions(keys);return null;
 elsif tg_op='UPDATE' then
 if not exists(select to_jsonb(n) from new_rows n except select to_jsonb(o) from old_rows o) then return null;end if;
 select coalesce(jsonb_agg(x),'[]') into changed from (
 (select to_jsonb(n) x from new_rows n except select to_jsonb(o) from old_rows o)
 union (select to_jsonb(o) from old_rows o except select to_jsonb(n) from new_rows n)) q;
 if tg_table_name='market_daily' then
 quote_changed:=exists(select jsonb_build_array(n.security_id,n.trade_date,n.raw_close) from new_rows n except select jsonb_build_array(o.security_id,o.trade_date,o.raw_close) from old_rows o)
 or exists(select jsonb_build_array(o.security_id,o.trade_date,o.raw_close) from old_rows o except select jsonb_build_array(n.security_id,n.trade_date,n.raw_close) from new_rows n);
 end if;
 elsif tg_op='INSERT' then select coalesce(jsonb_agg(to_jsonb(n)),'[]') into changed from new_rows n;
 else select coalesce(jsonb_agg(to_jsonb(o)),'[]') into changed from old_rows o;end if;
 for r in select * from jsonb_array_elements(changed) loop
 sid:=nullif(r->>'security_id','')::uuid;b:=16;
 if tg_table_name='financial_facts' then
 b:=case when (r->>'is_current')::boolean then 1 else 0 end;
 if b=1 and r->>'metric_code'='net_profit' and r->>'period_type'='annual' then b:=b|4;end if;
 elsif tg_table_name in ('dividend_events','dividend_year_reviews') then b:=6|16;
 elsif tg_table_name='market_daily' then b:=8|16|case when quote_changed then 6 else 0 end;
 elsif tg_table_name='valuation_daily' then b:=24;
 elsif tg_table_name='asset_daily_signals' then b:=8;
 elsif tg_table_name='securities' then b:=31;
 elsif tg_table_name='source_documents' then
 b:=1|16;
 doc_changed:=true;
 if tg_op='UPDATE' then
 select exists(
 select 1 from new_rows n full join old_rows o using(source_document_id)
 where coalesce(n.source_document_id,o.source_document_id)=(r->>'source_document_id')::uuid
 and jsonb_build_array(n.security_id,n.content_hash,n.normalized_facts,n.evidence_scope,n.document_type,n.report_period,n.document_url)
 is distinct from jsonb_build_array(o.security_id,o.content_hash,o.normalized_facts,o.evidence_scope,o.document_type,o.report_period,o.document_url)) into doc_changed;
 end if;
 if not doc_changed then
 b:=16;
 else
 -- Include adopted evidence and cross-issuer references, not just the document owner.
 for link in
 select security_id,1 bits from public.financial_facts f where f.source_document_id=(r->>'source_document_id')::uuid or f.review_data->>'evidence_id'=r->>'source_document_id'
 union all select security_id,6 from public.dividend_events d where d.source_document_id=(r->>'source_document_id')::uuid or d.review_data->>'evidence_id'=r->>'source_document_id'
 union all select security_id,6 from public.dividend_year_reviews y where y.source_document_id=(r->>'source_document_id')::uuid
 union all select d.security_id,6 from public.dividend_event_sources ds join public.dividend_events d using(dividend_event_id) where ds.source_document_id=(r->>'source_document_id')::uuid
 loop keys:=jsonb_set(keys,array[link.security_id::text],to_jsonb(coalesce((keys->>link.security_id::text)::integer,0)|link.bits|case when r->>'dataset_key' like 'valuation_daily:%' then 24 else 16 end));end loop;
 end if;
 elsif tg_table_name='dividend_event_sources' then
 select security_id into sid from public.dividend_events where dividend_event_id=(r->>'dividend_event_id')::uuid;b:=6|16;
 elsif tg_table_name='ingestion_source_records' then
 for link in select security_id from public.securities s where r->>'dataset_key' like 'market_daily:'||s.market||':'||s.symbol||':%' or r->>'dataset_key' like 'valuation_daily:'||s.market||':'||s.symbol||':%' loop
 keys:=jsonb_set(keys,array[link.security_id::text],to_jsonb(coalesce((keys->>link.security_id::text)::integer,0)|case when r->>'dataset_key' like 'valuation_daily:%' then 24 else 16 end));end loop;
 end if;
 if sid is not null and b>0 then keys:=jsonb_set(keys,array[sid::text],to_jsonb(coalesce((keys->>sid::text)::integer,0)|b));end if;
 end loop;
 perform public.data_bump_revisions(keys);return null;
end $$;

do $$ begin
 create trigger data_revision_insert after insert on public.valuation_daily referencing new table as new_rows for each statement execute function public.data_revision_changed();
 create trigger data_revision_update after update on public.valuation_daily referencing old table as old_rows new table as new_rows for each statement execute function public.data_revision_changed();
 create trigger data_revision_delete after delete on public.valuation_daily referencing old table as old_rows for each statement execute function public.data_revision_changed();
 create trigger data_revision_truncate after truncate on public.valuation_daily for each statement execute function public.data_revision_changed();
end $$;

create or replace function public.data_market_records_v2(p_security uuid default null,p_start date default null,p_end date default null,p_page integer default 0,p_source text default null)
returns jsonb language sql stable set search_path='' as $$
 with candidates as (
 select m.security_id,s.symbol,s.name,m.payload m,r.calculated_at,r.calculation_version,
 coalesce(r.input_revisions->'market'=to_jsonb(v.market) and r.payload->>'market_calculation_version'='market-valuation-v1',false) current
 from public.data_market_rows m join public.data_detail_results r on r.security_id=m.security_id and r.read_generation=m.generation
 join public.data_object_revisions v on v.security_id=m.security_id join public.securities s on s.security_id=m.security_id
 where s.is_active and (p_security is null or m.security_id=p_security) and (p_start is null or m.trade_date>=p_start) and (p_end is null or m.trade_date<=p_end) and (p_source is null or m.source=p_source)
 union all
 select r.security_id,s.symbol,s.name,m,r.calculated_at,r.calculation_version,false
 from public.data_detail_results r join public.securities s using(security_id),jsonb_array_elements(r.payload->'market') m
 where r.read_generation is null and s.is_active and (p_security is null or r.security_id=p_security)
 and (p_start is null or (m->>'trade_date')::date>=p_start) and (p_end is null or (m->>'trade_date')::date<=p_end) and (p_source is null or m->>'source'=p_source)
 ), rows as materialized (select * from candidates),
 page as (select * from rows order by m->>'trade_date' desc,symbol,security_id limit 50 offset p_page*50)
 select jsonb_build_object('items',(select coalesce(jsonb_agg(to_jsonb(p)),'[]') from page p),'total',(select count(*) from rows),'page',p_page,'page_size',50,
 'fallback_objects',(select coalesce(jsonb_agg(r.security_id),'[]') from public.data_detail_results r where r.read_generation is null and (p_security is null or r.security_id=p_security)),'read_schema_version',2,'revisions',public.data_revisions())
$$;

revoke all on function public.data_input_hash(uuid), public.data_hashes(uuid) from public,anon,authenticated;
grant execute on function public.data_input_hash(uuid), public.data_hashes(uuid) to service_role;

create or replace view public.data_source_records with (security_invoker=true) as
with links as (
 select distinct security_id,'financial'::text category,source_document_id from public.financial_facts
 union select distinct f.security_id,'financial',d.source_document_id from public.financial_facts f join public.source_documents d
  on d.source_document_id::text=f.review_data->>'evidence_id' and d.security_id=f.security_id
 union select distinct security_id,'dividend',source_document_id from public.dividend_events
 union select distinct e.security_id,'dividend',d.source_document_id from public.dividend_events e join public.source_documents d
  on d.source_document_id::text=e.review_data->>'evidence_id' and d.security_id=e.security_id
 union select distinct security_id,'dividend',source_document_id from public.dividend_year_reviews
 union select distinct d.security_id,'dividend',e.source_document_id from public.dividend_event_sources e join public.dividend_events d using(dividend_event_id)
)
select d.source_document_id::text as id,l.security_id,s.symbol,s.name,l.category,d.report_period as period,d.source,
 d.title,d.document_type,d.document_url,d.announcement_date,d.content_hash,d.fetched_at,
 d.normalized_facts as associated_data,d.evidence_scope,
 jsonb_build_object('report_period',d.report_period,'security_id',d.security_id) as request_params
from links l join public.source_documents d using(source_document_id) join public.securities s on s.security_id=l.security_id
where s.is_active
union all
select r.ingestion_source_record_id::text,s.security_id,s.symbol,s.name,'market',r.source_date,r.source,
 coalesce(r.metadata->>'title',r.data_type),r.data_type,r.metadata->>'source_url',null::date,r.content_hash,r.fetched_at,
 coalesce(r.metadata->'values','[]'), '{}'::jsonb,r.request_params
from public.ingestion_source_records r join public.securities s on (r.dataset_key like 'market_daily:'||s.market||':'||s.symbol||':%' or r.dataset_key like 'valuation_daily:'||s.market||':'||s.symbol||':%')
where s.is_active and s.asset_type='股票';


create or replace function public.data_write_guard() returns trigger language plpgsql set search_path='' as $$
declare headers jsonb;job public.data_jobs;sid uuid;target_category text;record jsonb;
begin
 headers:=coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
 record:=case when tg_op='DELETE' then to_jsonb(old) else to_jsonb(new) end;
 if headers->>'x-data-job' is not null then
  select * into job from public.data_jobs where job_id=(headers->>'x-data-job')::uuid;
  if job.state is distinct from 'running' or job.lease_token::text is distinct from headers->>'x-data-lease'
     or job.lease_until<now() then raise exception 'data_stale_worker';end if;
  if job.operation<>'fetch' then raise exception 'data_wrong_operation';end if;
  if (tg_table_name in ('financial_facts','fundamental_assessments') and job.category<>'financial')
     or (tg_table_name='dividend_events' and job.category<>'dividend')
     or (tg_table_name in ('market_daily','asset_daily_signals','valuation_daily') and job.category<>'market') then raise exception 'data_wrong_category';end if;
  if record->>'security_id' is not null and record->>'security_id'<>job.security_id::text then raise exception 'data_wrong_object';end if;
 else
  if tg_table_name in ('source_documents','ingestion_source_records') then return new;end if;
  sid:=(record->>'security_id')::uuid;
  target_category:=case tg_table_name when 'fundamental_assessments' then 'financial' when 'financial_facts' then 'financial' when 'dividend_events' then 'dividend' else 'market' end;
  if exists(select 1 from public.data_jobs where security_id=sid and data_jobs.category=target_category
    and operation='fetch' and state='running' and lease_until>now()) then raise exception 'data_object_busy';end if;
 end if;
 if tg_op='DELETE' then return old;end if;return new;
end $$;

create trigger data_source_guard before insert or update or delete on public.valuation_daily for each row execute function public.data_write_guard();

-- Invalidate only market consumers on rollout; existing financial/annual results
-- retain their independent revisions. A previous projection is never relabeled.
select public.data_bump_revisions(coalesce((select jsonb_object_agg(security_id,8) from public.securities where is_active and asset_type='股票'),'{}'));

-- Valuation-only writes must also fence immutable dashboard publications.
create trigger dashboard_input_changed after insert or update or delete or truncate on public.valuation_daily for each statement execute function public.bump_dashboard_input_revision();
