-- Read-only projection. Keep dashboard_read_packet unchanged for existing clients.
create or replace function public.dashboard_compare_packet(p_version uuid,p_symbols text[])
returns jsonb language plpgsql stable set search_path='' set statement_timeout='30s' as $$
declare wanted uuid; stored public.dashboard_versions; projected jsonb; runtime jsonb;
begin
 if coalesce(cardinality(p_symbols),0)<2 or cardinality(p_symbols)>6
 or exists(select 1 from unnest(p_symbols) s where s is null or s !~ '^(sh|sz|bj)[0-9]{6}$')
 or (select count(distinct s) from unnest(p_symbols) s)<>cardinality(p_symbols)
 then raise exception 'invalid_symbols';end if;
 wanted:=p_version;
 if wanted is null then
  begin runtime:=public.dashboard_runtime_status();exception when others then runtime:=null;end;
  wanted:=(runtime->>'current_version_id')::uuid;
  if wanted is null then select dashboard_version_id into wanted from public.dashboard_publication_checks where status='succeeded' order by finished_at desc limit 1;end if;
 end if;
 select * into stored from public.dashboard_versions where dashboard_version_id=wanted and is_complete;
 if not found then return null;end if;
 with selected as materialized (
 select a.* from jsonb_to_recordset(jsonb_path_query_array(stored.payload,
 '$.assets[*] ? (@.asset_type == "股票" && @.symbol == $symbols[*])',jsonb_build_object('symbols',to_jsonb(p_symbols))))
 as a(security_id jsonb,symbol text,name jsonb,asset_type jsonb,annual jsonb,close jsonb,pe jsonb,pb jsonb,
 trade_date jsonb,valuation_status jsonb,dividend_yield jsonb,dividend_yield_status jsonb,dividend_yield_issue jsonb,
 review_field_dependencies jsonb,review_dependencies jsonb))
 select coalesce(jsonb_agg(to_jsonb(a) order by array_position(p_symbols,a.symbol)),'[]'::jsonb)
 into projected from selected a;
 return jsonb_build_object('version',jsonb_build_object('dashboard_version_id',stored.dashboard_version_id,
 'generated_at',stored.generated_at,'payload',jsonb_build_object('assets',projected)),
 'review',public.review_overview(stored.dashboard_version_id));
end $$;
revoke all on function public.dashboard_compare_packet(uuid,text[]) from public,anon,authenticated;
grant execute on function public.dashboard_compare_packet(uuid,text[]) to service_role;
notify pgrst,'reload schema';

-- A small DB-to-Edge packet retains only source comparability metadata needed by the calculator.
create or replace function public.dashboard_compare_view_packet(p_version uuid,p_symbols text[])
returns jsonb language plpgsql stable set search_path='' set statement_timeout='30s' as $$
declare packet jsonb; assets jsonb;
begin
 packet:=public.dashboard_compare_packet(p_version,p_symbols);
 if packet is null then return null;end if;
 select coalesce(jsonb_agg(
 case when jsonb_typeof(a->'annual')='object' then jsonb_set(a,'{annual}',
 ((a->'annual')-'statistics'-'comparison'-'rows')||jsonb_build_object('rows',
 (select coalesce(jsonb_object_agg(y.key,
 (select coalesce(jsonb_object_agg(c.key,
 (c.value-'sources')||jsonb_build_object('sources',
 (select coalesce(jsonb_agg(jsonb_build_object('comparability_key',s->'comparability_key','revision_basis',s->'revision_basis')),'[]'::jsonb)
 from jsonb_array_elements(case when jsonb_typeof(c.value->'sources')='array' then c.value->'sources' else '[]'::jsonb end) s))), '{}'::jsonb)
 from jsonb_each(y.value) c where c.key=any(array['revenue','net_profit','deducted_net_profit','roe','gross_margin','net_interest_margin','operating_cashflow','free_cashflow','capital_expenditure','dividend_per_share','payout_ratio','asset_liability_ratio','operating_cashflow_to_profit','dividend_to_fcf']))) ,'{}'::jsonb)
 from jsonb_each(coalesce(a->'annual'->'rows','{}'::jsonb)) y))) else a end order by ord),'[]'::jsonb)
 into assets from jsonb_array_elements(packet->'version'->'payload'->'assets') with ordinality x(a,ord);
 return jsonb_set(packet,'{version,payload,assets}',assets);
end $$;
revoke all on function public.dashboard_compare_view_packet(uuid,text[]) from public,anon,authenticated;
grant execute on function public.dashboard_compare_view_packet(uuid,text[]) to service_role;

create or replace function public.data_detail_options() returns jsonb language sql stable set search_path='' as $$
 with current_version as materialized (select (public.dashboard_runtime_status()->>'current_version_id')::uuid id)
 select jsonb_build_object(
 'catalog_rev',(select revision::text||':'||current_date::text from public.data_catalog_state where singleton),'stocks',(select coalesce(jsonb_agg(jsonb_build_object('security_id',security_id,'symbol',symbol,'name',name) order by symbol),'[]') from public.securities where is_active and asset_type='股票'),
 'financial_years',(select coalesce(jsonb_agg(y order by y desc),'[]') from (select distinct extract(year from f.report_period)::int y from public.financial_facts f join public.securities s using(security_id) where s.is_active and s.asset_type='股票') q),
 'dividend_years',(select coalesce(jsonb_agg(y order by y desc),'[]') from (select distinct generate_series(coalesce(extract(year from max(f.report_period))::int,extract(year from current_date)::int)-9,coalesce(extract(year from max(f.report_period))::int,extract(year from current_date)::int)) y from public.securities s left join public.financial_facts f using(security_id) where s.is_active and s.asset_type='股票' group by s.security_id union select distinct fiscal_year from public.dividend_events) q),
 'providers',(select coalesce(jsonb_agg(source order by source),'[]') from (select distinct source from public.source_documents union select distinct source from public.ingestion_source_records) q where source is not null),
 'market_providers',(select coalesce(jsonb_agg(source order by source),'[]') from (select distinct source from public.ingestion_source_records where dataset_key like 'market_daily:%') q where source is not null),
 'published',(select jsonb_build_object('dashboard_version_id',dashboard_version_id,'generated_at',generated_at,'payload',jsonb_build_object('assets',
 (select coalesce(jsonb_agg(jsonb_build_object('security_id',a.security_id,'symbol',a.symbol,'data_detail_hashes',a.data_detail_hashes)),'[]') from jsonb_to_recordset(v.payload->'assets') a(security_id text,symbol text,data_detail_hashes jsonb))))
 from public.dashboard_versions v where v.dashboard_version_id=(select id from current_version) and is_complete)
 )
$$;
notify pgrst,'reload schema';
