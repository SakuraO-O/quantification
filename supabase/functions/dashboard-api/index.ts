import {classification} from './industries.js';
import {compare} from './compare.js';
import {traceFor} from '../_shared/performance.ts';
// Published dashboard data and personal stock order settings.
// Deploy with: supabase functions deploy dashboard-api --no-verify-jwt
// The function verifies Auth itself so browser clients never receive a service key.

import { authorizedClients, canMaintainStockObservations, corsHeaders } from "../_shared/supabase.ts";
import {safeSummary, applyReviewInvalidations} from "../_shared/review.ts";
import {actualDate, publicationStatus} from "./publication.ts";

function json(request: Request, body: unknown, status = 200) {
  const trace=traceFor(request),start=performance.now(),text=JSON.stringify(body);trace.times.serialize=performance.now()-start;
  return new Response(text, { status, headers: { ...corsHeaders(request),...trace.headers(), "Content-Type": "application/json" } });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders(request) });
  const url = new URL(request.url);
  const path = url.pathname.replace(/^.*dashboard-api/, "") || "/overview";
  const orderPath = path === "/stock-order";
  if (request.method !== "GET" && !(orderPath && request.method === "POST")) {
    return json(request, { error: "method_not_allowed" }, 405);
  }
  const authHeader = request.headers.get("Authorization");
  if (!authHeader) return json(request, { error: "unauthorized" }, 401);
  const authorized = await authorizedClients(authHeader,traceFor(request),request.signal);
  if ("error" in authorized) return json(request, { error: authorized.error }, authorized.status);
  const { admin } = authorized;
  if (orderPath) {
    const respond = (body:unknown,status=200) => {
      const response=json(request,body,status);
      response.headers.set("Cache-Control","no-store");
      return response;
    };
    const identity={p_user:authorized.user.id};
    if (request.method==="GET") {
      const result=await admin.rpc("personal_stock_order_get",identity);
      return result.error ? respond({error:"stock_order_read_failed"},503) : respond(result.data);
    }
    const invalid=()=>respond({error:"invalid_stock_order"},400);
    if (Number(request.headers.get("Content-Length"))>16000) return invalid();
    let payload;
    try {
      const body=await request.text();
      if (body.length>16000) return invalid();
      payload=JSON.parse(body);
    } catch { return invalid(); }
    if (!payload || typeof payload!=="object" || Array.isArray(payload) ||
      Object.keys(payload).some(key=>!["symbols","revision"].includes(key)) ||
      !Number.isInteger(payload.revision) || payload.revision<0 || payload.revision>=2147483647 ||
      !Array.isArray(payload.symbols) || payload.symbols.length>1000 ||
      payload.symbols.some((symbol:unknown)=>typeof symbol!=="string"||!/^(sh|sz|bj)[0-9]{6}$/.test(symbol)) ||
      new Set(payload.symbols).size!==payload.symbols.length) return invalid();
    const result=await admin.rpc("personal_stock_order_save",
      {...identity,p_symbols:payload.symbols,p_revision:payload.revision});
    if (result.error) {
      if (["stock_order_changed","stock_order_assets_changed"].includes(result.error.message)) {
        return respond({error:result.error.message},409);
      }
      if (result.error.message==="invalid_stock_order") return invalid();
      return respond({error:"stock_order_save_failed"},503);
    }
    return respond(result.data);
  }
  const permissions = new Set(["view_dashboard", "view_fundamentals", "edit_configuration", "edit_stock_order"]);
  if (canMaintainStockObservations(authorized.user)) permissions.add("maintain_stock_observations");
  const canViewFundamentals = true;
  const requestedVersion=url.searchParams.get('version');
  if(path==='/compare') {
    const symbols=(url.searchParams.get('symbols')||'').split(',');
    if(symbols.length<2||symbols.length>6||new Set(symbols).size!==symbols.length||symbols.some(s=>!/^((sh|sz|bj)[0-9]{6})$/.test(s)))return json(request,{error:'invalid_symbols'},400);
    const result=await admin.rpc(url.searchParams.get('read_schema_version')==='2'?'dashboard_compare_view_packet':'dashboard_compare_packet',{p_version:requestedVersion,p_symbols:symbols});
    if(result.error)return json(request,{error:'dashboard_query_failed'},503);
    if(!result.data)return json(request,{error:'dashboard_not_ready'},503);
    const packet=result.data;
    const visible=applyReviewInvalidations(packet.version.payload.assets||[],safeSummary(packet.review));
    const selected=symbols.map(symbol=>visible.find((a:any)=>a.symbol===symbol&&a.asset_type==='股票'));
    if(selected.some(a=>!a))return json(request,{error:'asset_not_found'},404);
    try {return json(request,{version:packet.version.dashboard_version_id,review:safeSummary(packet.review),...compare(selected.map((a:any)=>({...a,comparison_industry:classification(a.symbol)})),url.searchParams)});}
    catch(error){return json(request,{error:String((error as Error).message)},400);}
  }
  let version:any,runtime:any,review:any,allocationPacket:any,summaryAssets:any;
  if(Deno.env.get('DASHBOARD_READ_MODE')!=='v1') {
    const symbol=path.startsWith('/asset/')?decodeURIComponent(path.slice('/asset/'.length)):null;
    const result=await admin.rpc('dashboard_read_packet',{p_version:requestedVersion,p_symbol:symbol,p_quarterly:!!symbol&&url.searchParams.get('section')!=='history',p_allocation:path==='/overview'});
    if(result.error)return json(request,{error:'dashboard_query_failed'},500);
    if(!result.data)return json(request,{error:'dashboard_not_ready'},503);
    ({version,runtime,review:review,allocation:allocationPacket,summary_assets:summaryAssets}=result.data);
    review=safeSummary(review);
  } else {
  const {data: runtimeData, error: runtimeError} = await admin.rpc("dashboard_runtime_status");
  runtime = runtimeError ? null : runtimeData;

  let currentVersion = runtime?.current_version_id;
  if (!requestedVersion && !currentVersion) {
    // Reused content can make the current version older than the newest row.
    // Recover the latest SUCCESSFUL check rather than guessing by generated_at.
    const check = await admin.from("dashboard_publication_checks")
      .select("dashboard_version_id").eq("status","succeeded")
      .order("finished_at",{ascending:false}).limit(1).maybeSingle();
    if (check.error) return json(request,{error:"dashboard_query_failed"},500);
    currentVersion = check.data?.dashboard_version_id;
    if (!currentVersion) return json(request,{error:"dashboard_not_ready"},503);
  }
  const versionQuery = admin.from("dashboard_versions")
    .select("dashboard_version_id,generated_at,latest_market_date,completeness,payload")
    .eq("is_complete",true).eq("dashboard_version_id",requestedVersion || currentVersion).limit(1);
  const { data: storedVersion, error } = await versionQuery.maybeSingle();
  if (error) return json(request, { error: "dashboard_query_failed" }, 500);
  version=storedVersion;
  if (!version) return json(request, { error: "dashboard_not_ready" }, 503);

  const reviewResult = await admin.rpc("review_overview", {p_version:version.dashboard_version_id});
  if (reviewResult.error) return json(request,{error:"review_status_unavailable"},503);
  review = safeSummary(reviewResult.data);
  }
  const payload=version.payload as Record<string,unknown>;
  const assets = applyReviewInvalidations(Array.isArray(payload.assets) ? payload.assets as Array<Record<string, unknown>> : [], review).map((a:any)=>({...a,comparison_industry:classification(a.symbol)}));
  const statusAssets=summaryAssets?applyReviewInvalidations(summaryAssets,review):assets;
  const marketDates = ["CN", "HK", "US"].filter(market => statusAssets.some(asset => asset.market === market)).map(market => ({
    market,
    dates: [...new Set(statusAssets.filter(asset => asset.market === market).map(asset => actualDate(asset)).filter(Boolean))].sort(),
    delayed: statusAssets.some(asset => asset.market === market && asset.data_status === "delayed"),
  }));
  const publication = publicationStatus(version, statusAssets, runtime);
  const withoutDetail = (item: Record<string, unknown>) => {
    const { quarterly: _quarterly, annual: _annual, ...summary } = item;
    return summary;
  };
  if (path === "/overview") {
    // The RPC is the sole source for allocation ratios, thresholds, and text.
    // Do not derive these values from a dashboard-version snapshot in Edge.
    const { data: allocation, error: allocationError } = allocationPacket?{data:allocationPacket,error:null}:await admin.rpc("compute_portfolio_allocation");
    if (allocationError) return json(request, { error: "allocation_query_failed" }, 500);
    return json(request, { version: version.dashboard_version_id, generated_at: version.generated_at, latest_market_date: version.latest_market_date, completeness: version.completeness, permissions: [...permissions], ...payload, review, runtime, publication, market_dates: marketDates, assets: assets.map(withoutDetail), allocation });
  }
  if (path === "/indexes") return json(request, { version: version.dashboard_version_id, assets: assets.filter((asset) => asset.asset_type === "指数").map(withoutDetail) });
  if (path === "/stocks") return json(request, { version: version.dashboard_version_id, assets: assets.filter((asset) => asset.asset_type === "股票").map(withoutDetail) });
  if (path === "/style-compass") return json(request, { version: version.dashboard_version_id, results: payload.style_compass ?? [] });
  if (path === "/data-status") return json(request, { version: version.dashboard_version_id, generated_at: version.generated_at, runtime, review, publication, market_dates: marketDates, completeness: version.completeness });
  if (path.startsWith("/asset/")) {
    const symbol = decodeURIComponent(path.slice("/asset/".length));
    const asset = assets.find((item) => item.symbol === symbol);
    if (!asset) return json(request, { error: "asset_not_found" }, 404);
    // Annual and quarterly displays already contain reviewed, version-pinned values.
    // Live evidence queries belong to the separate source tab and must not delay them.
    if (url.searchParams.get("section") === "fundamentals" && url.searchParams.get("view") === "published") {
      if (!canViewFundamentals) return json(request, {error:"forbidden"}, 403);
      return json(request, {
        version: version.dashboard_version_id, asset: withoutDetail(asset),
        annual: asset.asset_type === "股票" ? asset.annual ?? null : null,
        quarterly: asset.asset_type === "股票" ? asset.quarterly ?? null : null,
        fundamental_assessment: asset.fundamental_assessment ?? null,
        fundamentals_access: true,
      });
    }
    const { data: security } = await admin.from("securities").select("security_id")
      .eq("symbol", symbol).eq("market", String(asset.market ?? "")).eq("is_active", true).maybeSingle();
    if (!security) return json(request, { error: "asset_not_found" }, 404);
    const section = url.searchParams.get("section") ?? "all";
    if (!["all", "history", "fundamentals"].includes(section)) return json(request, {error:"invalid_section"}, 400);
    if (section === "fundamentals" && !canViewFundamentals) return json(request, {error:"forbidden"}, 403);
    if (section !== "fundamentals" && asset.asset_type === "股票" && "price_adjustment" in asset && asset.price_adjustment !== "qfq") {
      return json(request, {error:"stock_adjustment_not_ready"}, 503);
    }
    const range = url.searchParams.get("range") ?? "1y";
    const months = ({ "3m": 3, "6m": 6, "1y": 12, "3y": 36, "5y": 60 } as Record<string, number>)[range] ?? 12;
    const historyEnd = String(asset.last_valid_trade_date || asset.trade_date || "").slice(0, 10);
    if (section !== "fundamentals" && !/^\d{4}-\d{2}-\d{2}$/.test(historyEnd)) return json(request, {error:"asset_market_date_missing"}, 503);
    const start = new Date(`${historyEnd}T00:00:00Z`); start.setUTCMonth(start.getUTCMonth() - months);
    const history: Array<Record<string, unknown>> = [];
    if (section !== "fundamentals") {
      for (let offset = 0; ; offset += 1000) {
        let query = admin.from("asset_daily_signals")
          .select("trade_date,close,ma20,ma60,ma120,ma200,short_trend,mid_trend,long_trend,pe,pe_percentile,valuation_status,pe_history")
          .eq("security_id", security.security_id).gte("trade_date", start.toISOString().slice(0, 10))
          .lte("trade_date", historyEnd).order("trade_date");
        if (asset.history_calculation_version || asset.calculation_version) query = query.eq("calculation_version", String(asset.history_calculation_version || asset.calculation_version));
        const page = await query.range(offset, offset + 999);
        if (page.error) return json(request, { error: "asset_detail_query_failed" }, 500);
        history.push(...(page.data ?? []));
        if ((page.data ?? []).length < 1000) break;
      }
    }
    // Market history can be rebased after a later corporate action. Do not
    // mix that history with an immutable older quote/adjustment basis.
    const last = history.at(-1);
    const reference = Number(asset.price_reference_close);
    if (asset.asset_type === "股票" && asset.price_reference_close != null && last
        && String(last.trade_date) === historyEnd && Number.isFinite(reference)
        && Math.abs(Number(last.close)-reference) > Math.max(0.000001, Math.abs(reference)*1e-8)) {
      return json(request, {error:"history_basis_changed", message:"历史价格口径已更新，请刷新看板后重试"}, 409);
    }
    const peHistory: Array<{ trade_date: string; pe: number | null; pe_percentile: number | null; valuation_status: string | null }> = [];
    if (asset.asset_type === "指数" && section !== "fundamentals") {
      const peEnd = historyEnd;
      const peStart = start;
      for (let offset = 0; ; offset += 1000) {
        let query = admin.from("asset_daily_signals")
          .select("trade_date,pe,pe_percentile,valuation_status,pe_history")
          .eq("security_id", security.security_id).gte("trade_date", peStart.toISOString().slice(0, 10)).lte("trade_date", peEnd)
          .not("pe", "is", null).order("trade_date");
        if (asset.calculation_version) query = query.eq("calculation_version", String(asset.calculation_version));
        const page = await query.range(offset, offset + 999);
        if (page.error) return json(request, { error: "asset_pe_history_query_failed" }, 500);
        peHistory.push(...(page.data ?? []));
        if ((page.data ?? []).length < 1000) break;
      }
    }
    if (!canViewFundamentals || section === "history") {
      return json(request, { version: version.dashboard_version_id, asset: withoutDetail(asset), range, history, history_start_date: start.toISOString().slice(0,10), history_end_date: historyEnd, pe_history: peHistory, fundamentals_access: false });
    }
    const [assessmentResult, factsResult, dividendsResult, industryResult, sourcesResult] = await Promise.all([
      admin.from("fundamental_assessments").select("report_period,dividend_safety_status,operating_quality_status,cash_reinvestment_status,capital_structure_status,fundamental_status,evidence,main_risk,calculation_version,created_at").eq("security_id", security.security_id).order("report_period", { ascending: false }).order("created_at", { ascending: false }).limit(1).maybeSingle(),
      admin.from("financial_facts").select("report_period,metric_code,value,unit,period_type,announcement_date,version,verification_status").eq("security_id", security.security_id).eq("is_current", true).order("report_period", { ascending: false }).limit(160),
      admin.from("dividend_events").select("fiscal_year,report_period,event_stage,announcement_id,cash_dividend_per_share,cash_dividend_total,ex_date,payment_date,announcement_date,verification_status").eq("security_id", security.security_id).eq("is_current", true).not("report_period", "is", null).order("fiscal_year", { ascending: false }).limit(20),
      admin.from("industry_metric_values").select("period,metric_code,value,unit,confirmation_status,version").eq("security_id", security.security_id).eq("confirmation_status", "confirmed").order("period", { ascending: false }).limit(80),
      admin.from("source_documents").select("source,source_record_id,title,document_type,report_period,announcement_date,document_url,content_hash,fetched_at").eq("security_id", security.security_id).order("announcement_date", { ascending: false }).limit(40),
    ]);
    if ([assessmentResult, factsResult, dividendsResult, industryResult, sourcesResult].some((result) => result.error)) {
      return json(request, { error: "asset_detail_query_failed" }, 500);
    }
    return json(request, {
      version: version.dashboard_version_id,
      asset: withoutDetail(asset),
      quarterly: asset.asset_type === "股票" ? asset.quarterly ?? null : null,
      annual: asset.asset_type === "股票" ? asset.annual ?? null : null,
      range,
      history,
      pe_history: peHistory,
      fundamentals_access: true,
      fundamental_assessment: Object.hasOwn(asset,"fundamental_assessment") ? asset.fundamental_assessment : assessmentResult.data,
      financial_facts: factsResult.data ?? [],
      dividend_events: dividendsResult.data ?? [],
      industry_metrics: industryResult.data ?? [],
      sources: sourcesResult.data ?? [],
    });
  }
  return json(request, { error: "not_found" }, 404);
});
