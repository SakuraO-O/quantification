-- Input revisions are transactional. Unknown legacy model revisions stay NULL.
create table public.data_object_revisions(
 security_id uuid primary key references public.securities on delete cascade,
 financial bigint not null default 0,amount bigint not null default 0,payout bigint not null default 0,
 market bigint not null default 0,source bigint not null default 0);
insert into public.data_object_revisions(security_id) select security_id from public.securities;
alter table public.data_detail_results add column input_revisions jsonb,add column read_generation uuid,add column read_schema_version integer;
create table public.data_quarter_rows(generation uuid not null,security_id uuid not null references public.securities,period date not null,payload jsonb not null,primary key(generation,security_id,period));
create table public.data_annual_rows(generation uuid not null,security_id uuid not null references public.securities,year integer not null,payload jsonb not null,primary key(generation,security_id,year));
create table public.data_market_rows(generation uuid not null,security_id uuid not null references public.securities,trade_date date not null,source text,payload jsonb not null,primary key(generation,security_id,trade_date));
create index data_quarter_period on public.data_quarter_rows(period desc,security_id,generation);
create index data_annual_year on public.data_annual_rows(year desc,security_id,generation);
create index data_market_date on public.data_market_rows(trade_date desc,security_id,generation);
create index data_market_source_date on public.data_market_rows(source,trade_date desc,security_id,generation);
create index data_source_security_period on public.source_documents(security_id,report_period,fetched_at desc,source_document_id);

create function public.data_bump_revisions(p_changes jsonb) returns void language plpgsql set search_path='' as $$
declare r record;b integer;begin
 for r in select key,value from jsonb_each_text(p_changes) order by key loop
 b:=r.value::integer;
 if exists(select 1 from public.securities where security_id=r.key::uuid) then
 insert into public.data_object_revisions(security_id,financial,amount,payout,market,source)
 values(r.key::uuid,(b&1>0)::integer,(b&2>0)::integer,(b&4>0)::integer,(b&8>0)::integer,(b&16>0)::integer)
 on conflict(security_id) do update set financial=public.data_object_revisions.financial+excluded.financial,
 amount=public.data_object_revisions.amount+excluded.amount,payout=public.data_object_revisions.payout+excluded.payout,
 market=public.data_object_revisions.market+excluded.market,source=public.data_object_revisions.source+excluded.source;
 end if;end loop;
end $$;
create function public.data_revision_changed() returns trigger language plpgsql set search_path='' as $$
declare changed jsonb;keys jsonb:='{}';r jsonb;sid uuid;b integer;link record;quote_changed boolean:=true;doc_changed boolean:=true;
begin
 if tg_op='TRUNCATE' then
 b:=case tg_table_name when 'financial_facts' then 5 when 'source_documents' then 23 when 'market_daily' then 30 when 'asset_daily_signals' then 8 when 'dividend_events' then 22 when 'dividend_year_reviews' then 22 when 'dividend_event_sources' then 22 when 'securities' then 31 else 16 end;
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
 loop keys:=jsonb_set(keys,array[link.security_id::text],to_jsonb(coalesce((keys->>link.security_id::text)::integer,0)|link.bits|16));end loop;
 end if;
 elsif tg_table_name='dividend_event_sources' then
 select security_id into sid from public.dividend_events where dividend_event_id=(r->>'dividend_event_id')::uuid;b:=6|16;
 elsif tg_table_name='ingestion_source_records' then
 for link in select security_id from public.securities s where r->>'dataset_key' like 'market_daily:'||s.market||':'||s.symbol||':%' loop
 keys:=jsonb_set(keys,array[link.security_id::text],to_jsonb(coalesce((keys->>link.security_id::text)::integer,0)|16));end loop;
 end if;
 if sid is not null and b>0 then keys:=jsonb_set(keys,array[sid::text],to_jsonb(coalesce((keys->>sid::text)::integer,0)|b));end if;
 end loop;
 perform public.data_bump_revisions(keys);return null;
end $$;
do $$ declare t text;begin
 foreach t in array array['securities','financial_facts','source_documents','dividend_events','dividend_event_sources','dividend_year_reviews','market_daily','asset_daily_signals','data_jobs','data_source_objects','ingestion_source_records'] loop
 execute format('create trigger data_revision_insert after insert on public.%I referencing new table as new_rows for each statement execute function public.data_revision_changed()',t);
 execute format('create trigger data_revision_update after update on public.%I referencing old table as old_rows new table as new_rows for each statement execute function public.data_revision_changed()',t);
 execute format('create trigger data_revision_delete after delete on public.%I referencing old table as old_rows for each statement execute function public.data_revision_changed()',t);
 execute format('create trigger data_revision_truncate after truncate on public.%I for each statement execute function public.data_revision_changed()',t);
 end loop;end $$;
create function public.data_revisions(p_securities uuid[] default null) returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('read_schema_version',2,'catalog_rev',(select revision::text||':'||current_date::text from public.data_catalog_state where singleton),
 'publication_version',(select c.dashboard_version_id from public.dashboard_publication_state s join public.dashboard_publication_checks c on c.check_id=s.current_check_id where s.singleton),
 'review_revision',public.review_revision(),'day',current_date,
 'objects',(select coalesce(jsonb_object_agg(s.security_id,jsonb_build_object('inputs',to_jsonb(v)-'security_id','generation',r.read_generation,'result_inputs',r.input_revisions,'calculation_version',r.calculation_version,'ready',r.read_schema_version=2)),'{}')
 from public.securities s left join public.data_object_revisions v using(security_id) left join public.data_detail_results r using(security_id)
 where s.is_active and s.asset_type='股票' and (p_securities is null or s.security_id=any(p_securities))))
$$;
-- Capture inputs and counters under the same SQL statement snapshot.
create function public.data_detail_inputs_v2(p_security uuid) returns jsonb language sql stable set search_path='' as $$
 select public.data_detail_inputs(p_security)||jsonb_build_object('input_revisions',to_jsonb(v)-'security_id'-'source') from public.data_object_revisions v where security_id=p_security
$$;
-- A v1 writer remains supported, but must never leave a stale v2 generation marked ready.
create function public.data_legacy_result_written() returns trigger language plpgsql set search_path='' as $$
begin
 if new.read_generation is null or (tg_op='UPDATE' and new.read_generation is not distinct from old.read_generation) then
 new.input_revisions:=null;new.read_generation:=null;new.read_schema_version:=null;
 end if;return new;
end $$;
create trigger data_legacy_result before insert or update on public.data_detail_results for each row execute function public.data_legacy_result_written();
create function public.data_store_result_v2(p_security uuid,p_hash text,p_payload jsonb,p_version text,p_revisions jsonb)
returns boolean language plpgsql set search_path='' as $$
declare actual jsonb;gen uuid:=gen_random_uuid();previous uuid;job public.data_jobs;headers jsonb;
begin
 perform 1 from public.securities where security_id=p_security for update;
 select to_jsonb(v)-'security_id'-'source' into actual from public.data_object_revisions v where security_id=p_security for update;
 if actual is distinct from p_revisions then return false;end if;
 headers:=coalesce(nullif(current_setting('request.headers',true),''),'{}')::jsonb;
 if headers->>'x-data-job' is not null then
 select * into job from public.data_jobs where job_id=(headers->>'x-data-job')::uuid;
 if job.state is distinct from 'running' or job.lease_token::text is distinct from headers->>'x-data-lease' or job.lease_until<now() then raise exception 'data_stale_worker';end if;
 if job.security_id is distinct from p_security or job.operation not in ('fetch','calculate') then raise exception 'data_wrong_object';end if;
 end if;
 if public.data_input_hash(p_security) is distinct from p_hash then return false;end if;
 select read_generation into previous from public.data_detail_results where security_id=p_security;
 insert into public.data_quarter_rows select gen,p_security,(v->>'period')::date,v from jsonb_array_elements(coalesce(p_payload->'single_rows','[]')) v;
 insert into public.data_annual_rows select gen,p_security,(v->>'year')::integer,v from jsonb_array_elements(coalesce(p_payload->'annual_rows','[]')) v;
 insert into public.data_market_rows select gen,p_security,(v->>'trade_date')::date,v->>'source',v from jsonb_array_elements(coalesce(p_payload->'market','[]')) v;
 insert into public.data_detail_results(security_id,input_hash,payload,calculation_version,input_hashes,input_revisions,read_generation,read_schema_version)
 values(p_security,p_hash,p_payload,p_version,public.data_hashes(p_security),p_revisions,gen,2)
 on conflict(security_id) do update set input_hash=excluded.input_hash,payload=excluded.payload,calculation_version=excluded.calculation_version,
 input_hashes=excluded.input_hashes,input_revisions=excluded.input_revisions,read_generation=excluded.read_generation,read_schema_version=2,calculated_at=now();
 -- Only derived, unreferenced generations are removed. Facts, reports and audits are untouched.
 delete from public.data_quarter_rows where security_id=p_security and generation<>gen and generation is distinct from previous;
 delete from public.data_annual_rows where security_id=p_security and generation<>gen and generation is distinct from previous;
 delete from public.data_market_rows where security_id=p_security and generation<>gen and generation is distinct from previous;
 return true;
end $$;
-- Initialized v2 models read only selected periods, and compare O(stocks) counters.
create function public.data_page_models_v2(p_keys jsonb) returns jsonb language sql stable set search_path='' as $$
 with keys as (select distinct (k->>'security_id')::uuid security_id,(k->>'period')::date period from jsonb_array_elements(p_keys) k),
 models as (select r.security_id,r.input_hashes,r.input_revisions,r.read_generation,r.calculation_version,r.calculated_at,
 jsonb_build_object('financial',r.input_revisions->'financial'=to_jsonb(v.financial),'amount',r.input_revisions->'amount'=to_jsonb(v.amount),'payout',r.input_revisions->'payout'=to_jsonb(v.payout),'market',r.input_revisions->'market'=to_jsonb(v.market)) valid,
 (select coalesce(jsonb_agg(q.payload order by q.period desc),'[]') from public.data_quarter_rows q where q.generation=r.read_generation and q.security_id=r.security_id and exists(select 1 from keys k where k.security_id=q.security_id and k.period=q.period)) single_rows,
 (select coalesce(jsonb_agg(a.payload order by a.year desc),'[]') from public.data_annual_rows a where a.generation=r.read_generation and a.security_id=r.security_id and exists(select 1 from keys k where k.security_id=a.security_id and extract(year from k.period)::integer=a.year)) annual_rows
 from public.data_detail_results r join public.data_object_revisions v using(security_id)
 where r.read_schema_version=2 and exists(select 1 from keys k where k.security_id=r.security_id)),
 inputs as (select f.* from public.financial_data_records f where is_current and exists(select 1 from keys k where k.security_id=f.security_id and (k.period=f.report_period or (date_trunc('quarter',k.period)::date-1)=f.report_period)))
 select jsonb_build_object('models',(select coalesce(jsonb_agg(to_jsonb(m)),'[]') from models m),
 'financial',(select coalesce(jsonb_agg(to_jsonb(f)),'[]') from inputs f),
 'sources',(select coalesce(jsonb_agg(jsonb_build_object('id',d.source_document_id,'category','financial','associated_data',d.normalized_facts)),'[]') from public.source_documents d where exists(select 1 from inputs f where f.source_document_id=d.source_document_id)),
 'revisions',public.data_revisions(array(select distinct security_id from keys)))
$$;
create function public.data_market_records_v2(p_security uuid default null,p_start date default null,p_end date default null,p_page integer default 0,p_source text default null)
returns jsonb language sql stable set search_path='' as $$
 with candidates as (
 select m.security_id,s.symbol,s.name,m.payload m,r.calculated_at,r.calculation_version,
 coalesce(r.input_revisions->'market'=to_jsonb(v.market),false) current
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
do $$ declare t text;f regprocedure;begin
 foreach t in array array['data_object_revisions','data_quarter_rows','data_annual_rows','data_market_rows'] loop
 execute format('alter table public.%I enable row level security',t);execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant select,insert,update,delete on public.%I to service_role',t);end loop;
 for f in select oid::regprocedure from pg_proc where pronamespace='public'::regnamespace and proname in ('data_bump_revisions','data_revision_changed','data_revisions','data_detail_inputs_v2','data_legacy_result_written','data_store_result_v2','data_page_models_v2','data_market_records_v2') loop
 execute format('revoke all on function %s from public,anon,authenticated',f);execute format('grant execute on function %s to service_role',f);end loop;
end $$;

create function public.data_revisions_packet(p_securities uuid[] default null) returns jsonb language plpgsql set search_path='' as $$
begin perform public.data_reap();return public.data_revisions(p_securities);end $$;
revoke all on function public.data_revisions_packet(uuid[]) from public,anon,authenticated;
grant execute on function public.data_revisions_packet(uuid[]) to service_role;

-- Maintenance of a referenced projection cannot leave its generation looking complete.
create function public.data_projection_removed() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='TRUNCATE' then update public.data_detail_results set read_schema_version=null,input_revisions=null,read_generation=null;
 else update public.data_detail_results r set read_schema_version=null,input_revisions=null,read_generation=null
 where exists(select 1 from old_rows o where o.security_id=r.security_id and o.generation=r.read_generation);
 end if;return null;
end $$;
do $$ declare t text;begin
 foreach t in array array['data_quarter_rows','data_annual_rows','data_market_rows'] loop
 execute format('create trigger data_projection_delete after delete on public.%I referencing old table as old_rows for each statement execute function public.data_projection_removed()',t);
 execute format('create trigger data_projection_update after update on public.%I referencing old table as old_rows for each statement execute function public.data_projection_removed()',t);
 execute format('create trigger data_projection_truncate after truncate on public.%I for each statement execute function public.data_projection_removed()',t);
 end loop;end $$;
revoke all on function public.data_projection_removed() from public,anon,authenticated;
grant execute on function public.data_projection_removed() to service_role;
