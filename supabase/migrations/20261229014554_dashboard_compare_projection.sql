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
 select coalesce(jsonb_agg(jsonb_build_object(
 'security_id',a->'security_id','symbol',a->'symbol','name',a->'name','asset_type',a->'asset_type',
 'annual',a->'annual','close',a->'close','pe',a->'pe','pb',a->'pb',
 'trade_date',a->'trade_date','valuation_status',a->'valuation_status',
 'dividend_yield',a->'dividend_yield','dividend_yield_status',a->'dividend_yield_status',
 'dividend_yield_issue',a->'dividend_yield_issue','review_field_dependencies',a->'review_field_dependencies',
 'review_dependencies',a->'review_dependencies') order by wanted_symbols.ord),'[]'::jsonb)
 into projected from unnest(p_symbols) with ordinality wanted_symbols(symbol,ord)
 join lateral jsonb_array_elements(stored.payload->'assets') a on a->>'symbol'=wanted_symbols.symbol
 where a->>'asset_type'='股票';
 return jsonb_build_object('version',jsonb_build_object('dashboard_version_id',stored.dashboard_version_id,
 'generated_at',stored.generated_at,'payload',jsonb_build_object('assets',projected)),
 'review',public.review_overview(stored.dashboard_version_id));
end $$;
revoke all on function public.dashboard_compare_packet(uuid,text[]) from public,anon,authenticated;
grant execute on function public.dashboard_compare_packet(uuid,text[]) to service_role;
notify pgrst,'reload schema';
