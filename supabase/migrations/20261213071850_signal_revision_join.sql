-- Bound signal revision checks by object identity, preserving no-op and old/new ownership semantics.
create or replace function public.data_revision_changed() returns trigger language plpgsql set search_path='' as $$
declare changed jsonb;keys jsonb:='{}';r jsonb;sid uuid;b integer;link record;quote_changed boolean:=true;doc_changed boolean:=true;
begin
 -- Signal coverage metadata makes full JSON set operations needlessly large.
 -- Compare rows by their primary key; aggregate only the changed object IDs.
 if tg_table_name='asset_daily_signals' and tg_op<>'TRUNCATE' then
   if tg_op='UPDATE' then
     select coalesce(jsonb_object_agg(x.security_id,8),'{}') into keys from (
       select distinct coalesce(n.security_id,o.security_id) security_id
       from new_rows n full join old_rows o using(security_id,trade_date)
       where to_jsonb(n) is distinct from to_jsonb(o)
     ) x;
   elsif tg_op='INSERT' then
     select coalesce(jsonb_object_agg(x.security_id,8),'{}') into keys from (select distinct security_id from new_rows) x;
   else
     select coalesce(jsonb_object_agg(x.security_id,8),'{}') into keys from (select distinct security_id from old_rows) x;
   end if;
   perform public.data_bump_revisions(keys);return null;
 end if;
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

