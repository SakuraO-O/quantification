-- Keep quote freshness and availability in both comparison read packets.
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
 trade_date jsonb,valuation_status jsonb,data_status jsonb,data_issue jsonb,price_available jsonb,dividend_yield jsonb,dividend_yield_status jsonb,dividend_yield_issue jsonb,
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
