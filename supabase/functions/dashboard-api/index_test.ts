import { assertEquals, assert } from "jsr:@std/assert@1";
import {actualDate, publicationStatus, nextPublication} from "./publication.ts";

// Run the real Edge handler and Supabase client against in-memory HTTP responses.
// The fake fetch rejects every unrecognized URL, including any external request.
let handler: (request: Request) => Promise<Response>;
const originalServe = Deno.serve;
const originalFetch = globalThis.fetch;
const envNames = ["DASHBOARD_READ_MODE","SUPABASE_URL", "SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_SECRET_KEYS"];
const originalEnv = envNames.map(name => Deno.env.get(name));
Deno.env.set("SUPABASE_URL", "https://edge-test.invalid");
Deno.env.set("SUPABASE_PUBLISHABLE_KEYS", JSON.stringify({default:"sb_publishable_test"}));
Deno.env.set("SUPABASE_SECRET_KEYS", JSON.stringify({default:"sb_secret_test"}));
Deno.env.set("DASHBOARD_READ_MODE","v1");
Deno.serve = ((callback: typeof handler) => { handler = callback; return {} as Deno.HttpServer; }) as typeof Deno.serve;
let permissions: string[];
let calls: URL[];
let historyFailure: boolean;
let marketDate: string | null;
let assetType: string;
let runtimeFailure = false;
let authFailure=false;let authUnavailable=false;
let compareAssets: Array<Record<string,unknown>> | null = null;
let assetExtra: Record<string, unknown> = {};
let historyOverride: Array<Record<string, unknown>> | null = null;
let orderCall: Record<string, unknown> | null;
let orderConflict: boolean;

const rows = Array.from({length:1103}, (_, index) => ({trade_date:`day-${index}`, close:index}));
function reset() {
  compareAssets=null;
  authFailure=false;authUnavailable=false;
  permissions = ["view_dashboard", "view_fundamentals"];
  calls = [];
  historyFailure = false;
  marketDate = "2026-11-18";
  assetType = "股票";
  runtimeFailure = false;
  assetExtra = {};
  historyOverride = null;
  orderCall = null;
  orderConflict = false;
}
Deno.env.set("DASHBOARD_READ_MODE","v1");
reset();
globalThis.fetch = ((input: RequestInfo | URL, init?:RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin !== "https://edge-test.invalid") throw new Error("Unexpected external request");
  calls.push(url);
  const json = (data: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(data), {status, headers:{"Content-Type":"application/json"}}));
  if(url.pathname==='/rest/v1/rpc/dashboard_read_packet'||url.pathname==='/rest/v1/rpc/dashboard_compare_packet'||url.pathname==='/rest/v1/rpc/dashboard_compare_view_packet')return json({version:{dashboard_version_id:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',payload:{assets:compareAssets||[{symbol:'sh600938',market:'CN',asset_type:assetType,trade_date:marketDate,...assetExtra,quarterly:{years:[2026]}}]}},runtime:runtimeFailure?null:{state:'current'},review:{invalidations:[]},allocation:{rows:[]}});
  if (url.pathname === "/auth/v1/user") return authUnavailable?json({message:"service unavailable"},500):authFailure?json({message:"expired"},401):json({id:"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", app_metadata:{role:"viewer", permissions}});
  if (url.pathname === "/rest/v1/rpc/personal_stock_order_get" || url.pathname === "/rest/v1/rpc/personal_stock_order_save") {
    orderCall = JSON.parse(String(init?.body));
    return orderConflict ? json({message:"stock_order_changed"},400) : json({symbols:["sh600938"],revision:2});
  }
  if (url.pathname === "/rest/v1/rpc/review_overview") return json({invalidations:[]});
  if (url.pathname === "/rest/v1/rpc/dashboard_runtime_status") return runtimeFailure ? json({message:"status unavailable"},500) : json({state:"current",current_version_id:"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"});
  if (url.pathname === "/rest/v1/dashboard_publication_checks") return json([{dashboard_version_id:"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"}]);
  if (url.pathname === "/rest/v1/dashboard_versions") return json([{
    dashboard_version_id:"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb", payload:{assets:[{
      symbol:"sh600938", market:"CN", asset_type:assetType, trade_date:marketDate,
      ...assetExtra,
      quarterly:{status:"已计算", years:[2026]}
    }]}
  }]);
  if (url.pathname === "/rest/v1/securities") return json([{security_id:"cccccccc-cccc-cccc-cccc-cccccccccccc"}]);
  if (url.pathname === "/rest/v1/asset_daily_signals") {
    if (historyFailure) return json({message:"history unavailable"}, 500);
    const offset = Number(url.searchParams.get("offset") || 0);
    const limit = Number(url.searchParams.get("limit") || 1000);
    return json((historyOverride || rows).slice(offset, offset + limit));
  }
  if (["fundamental_assessments","financial_facts","dividend_events","industry_metric_values","source_documents"].some(table => url.pathname === `/rest/v1/${table}`)) return json([]);
  throw new Error(`Unmocked request ${url.pathname}`);
}) as typeof fetch;
await import("./index.ts");
Deno.serve = originalServe;

Deno.test("stock order requests use only authenticated account identity",async()=>{
  reset();
  const url="https://edge-test.invalid/functions/v1/dashboard-api/stock-order";
  const headers={Authorization:"Bearer test","Content-Type":"application/json"};
  assertEquals((await handler(new Request(url))).status,401);
  const read=await handler(new Request(url,{headers}));
  assertEquals(await read.json(),{symbols:["sh600938"],revision:2});
  assertEquals(read.headers.get("Cache-Control"),"no-store");
  assertEquals(orderCall,{p_user:"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"});
  orderCall=null;
  const post=(body:unknown)=>handler(new Request(url,{method:"POST",headers,body:JSON.stringify(body)}));
  assertEquals((await post({user_id:"other",symbols:["sh600938"],revision:2})).status,400);
  assertEquals(orderCall,null);
  assertEquals((await post({symbols:["sh600938"],revision:2})).status,200);
  assertEquals(orderCall,{p_user:"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",p_symbols:["sh600938"],p_revision:2});
  orderConflict=true;
  assertEquals((await post({symbols:["sh600938"],revision:2})).status,409);
  assertEquals((await handler(new Request(url.replace("stock-order","overview"),{method:"POST",headers}))).status,405);
});

function request(section: string) {
  return new Request(`https://edge-test.invalid/functions/v1/dashboard-api/asset/sh600938?section=${section}&range=5y`, {headers:{Authorization:"Bearer test"}});
}
Deno.test("five-year history is paginated and bounded by the published market date", async () => {
  reset();
  const response = await handler(request("history"));
  assertEquals(response.status, 200);
  const body = await response.json();
  assertEquals(body.history.length, 1103);
  const pages = calls.filter(url => url.pathname.endsWith("asset_daily_signals"));
  assertEquals(pages.length, 2);
  assert(pages[0].searchParams.getAll("trade_date").includes("lte.2026-11-18"));
  assert(pages[0].searchParams.getAll("trade_date").includes("gte.2021-11-18"));
});
Deno.test("fundamentals succeeds independently of missing or failing market history", async () => {
  reset(); historyFailure = true; marketDate = null;
  const response = await handler(request("fundamentals"));
  assertEquals(response.status, 200);
  assertEquals((await response.json()).quarterly.years, [2026]);
  assertEquals(calls.filter(url => url.pathname.endsWith("asset_daily_signals")).length, 0);
});
Deno.test("logged-in single user can read fundamentals without named permissions", async () => {
  reset(); permissions = ["view_dashboard"];
  const response = await handler(request("fundamentals"));
  assertEquals(response.status, 200);
  await response.body?.cancel();
  assertEquals(calls.filter(url => url.pathname.endsWith("financial_facts")).length, 1);
});
Deno.test("logged-in single user can read history with an empty permissions array", async () => {
  reset(); permissions = [];
  const response = await handler(request("history"));
  assertEquals(response.status, 200);
  await response.body?.cancel();
  assert(calls.some(url => url.pathname.startsWith("/rest/")));
});
Deno.test("history query failure remains local to the history response", async () => {
  reset(); historyFailure = true;
  const response = await handler(request("history"));
  assertEquals(response.status, 500);
  await response.body?.cancel();
});
Deno.test("detail histories share the selected window and use the snapshot calculation version", async () => {
  reset(); assetType = "指数"; assetExtra = {calculation_version:"trend-v2.4.0"};
  const req = new Request(request("history").url.replace("range=5y", "range=3m"), request("history"));
  const response = await handler(req);
  assertEquals(response.status, 200); await response.body?.cancel();
  const queries = calls.filter(url => url.pathname.endsWith("asset_daily_signals"));
  assert(queries.some(url => url.searchParams.get("pe") === "not.is.null"));
  for (const query of queries) {
    assert(query.searchParams.getAll("trade_date").includes("gte.2026-08-18"));
    assert(query.searchParams.getAll("trade_date").includes("lte.2026-11-18"));
    assertEquals(query.searchParams.get("calculation_version"), "eq.trend-v2.4.0");
  }
  assertEquals(calls.find(url => url.pathname.endsWith("asset_daily_signals"))!.searchParams.get("calculation_version"), "eq.trend-v2.4.0");
});
Deno.test("rebased stock history cannot be combined with an older quote snapshot", async () => {
  reset(); assetExtra = {price_reference_close:20}; historyOverride = [{trade_date:"2026-11-18",close:10}];
  const response = await handler(request("history"));
  assertEquals(response.status, 409);
  assertEquals((await response.json()).error, "history_basis_changed");
  const fundamental = await handler(request("fundamentals"));
  assertEquals(fundamental.status, 200); await fundamental.body?.cancel();
});
const publicationNow = new Date("2026-11-29T04:00:00Z");
const publicationVersion = {dashboard_version_id:"published-v1"};
const publicationAssets = [{name:"沪深300",symbol:"000300",market:"CN",trade_date:"2026-11-27"}];
const healthyRuntime = {state:"current",current_version_id:"published-v1",calendars:[{market:"CN",trade_date:"2026-11-29",is_trading_day:true}]};
Deno.test("market summary takes maximum actual date and keeps simultaneous closure and delay flags", () => {
  const view=publicationStatus(publicationVersion,[...publicationAssets,{name:"云铝",symbol:"000807",market:"CN",trade_date:"2026-11-27",last_valid_trade_date:"2026-11-26",data_status:"delayed"}],{...healthyRuntime,calendars:[{market:"CN",trade_date:"2026-11-29",is_trading_day:false,previous_trade_date:"2026-11-27",next_trade_date:"2026-11-30"}]},publicationNow);
  assertEquals(view.label,"行情延迟"); assertEquals(view.markets[0].date,"2026-11-27");
  assertEquals(view.markets[0].flags,["休市","数据延迟"]);
  assert(view.details.some(d=>d.text.includes("2026-11-28至2026-11-29")));
  assert(view.details.some(d=>d.text.includes("云铝") && d.text.includes("2026-11-26")));
});
Deno.test("missing actual history never uses the expected trade_date as an observation", () => {
  const asset={...publicationAssets[0],data_status:"delayed",last_valid_trade_date:null};
  assertEquals(actualDate(asset),null);
  const view=publicationStatus(publicationVersion,[asset],healthyRuntime,publicationNow);
  assertEquals(view.markets[0].date,null); assert(view.details.some(d=>d.text.includes("实际日期-")));
});
Deno.test("priority retains all details while publishing failure wins", () => {
  const asset={...publicationAssets[0],data_status:"delayed",last_valid_trade_date:"2026-11-26"};
  const view=publicationStatus(publicationVersion,[asset],{...healthyRuntime,state:"failed",calendars:[],latest_attempt:{status:"failed",finished_at:"2026-11-29T03:00:00Z",error:"校验失败"}},publicationNow);
  assertEquals(view.label,"发布失败");
  assertEquals(new Set(view.details.map(d=>d.kind)),new Set(["交易日历未知","行情延迟","发布失败"]));
  assertEquals(view.details.find(d=>d.kind==="发布失败")?.occurred_at,"2026-11-29T03:00:00Z");
});
Deno.test("calendar unknown outranks delays; stale calendars cannot imply holiday", () => {
  const view=publicationStatus(publicationVersion,[{...publicationAssets[0],data_status:"delayed"}],{...healthyRuntime,calendars:[{market:"CN",trade_date:"2026-11-28",is_trading_day:false}]},publicationNow);
  assertEquals(view.label,"交易日历未知"); assertEquals(view.markets[0].flags,["数据延迟"]);
});
Deno.test("calendar dates use each market local day rather than the Beijing day", () => {
  const view=publicationStatus(publicationVersion,[{market:"US",trade_date:"2026-11-27"}],{state:"current",calendars:[{market:"US",trade_date:"2026-11-28",is_trading_day:false}]},new Date("2026-11-29T04:00:00Z"));
  assertEquals(view.label,"市场休市");
});
Deno.test("unknown runtime preserves known snapshot dates without inventing market flags", () => {
  const view=publicationStatus(publicationVersion,publicationAssets,null,publicationNow);
  assertEquals(view.label,"运行状态未知"); assertEquals(view.markets[0].date,"2026-11-27"); assertEquals(view.markets[0].flags,[]);
});
Deno.test("unchanged healthy data is normal and pending carries a future planned time", () => {
  assertEquals(publicationStatus(publicationVersion,publicationAssets,healthyRuntime,publicationNow).label,"数据正常");
  const view=publicationStatus(publicationVersion,publicationAssets,{...healthyRuntime,state:"pending"},publicationNow);
  assertEquals(view.label,"已入库待发布"); assert(view.details.some(d=>d.text.includes("2026-11-29 20:30")));
  assertEquals(nextPublication(new Date("2026-11-29T22:00:00Z")),"2026-11-30 07:30");
  assertEquals(nextPublication(new Date("2026-11-30T00:01:00Z")),"2026-11-30 08:10");
  assertEquals(nextPublication(new Date("2026-11-30T01:30:00Z")),"2026-11-30 20:30");
});
Deno.test("stale successful attempt is never described as the latest failure", () => {
  const view=publicationStatus(publicationVersion,publicationAssets,{...healthyRuntime,state:"failed",latest_attempt:{status:"succeeded",finished_at:"old-date"},latest_batch:{tasks:{"sync-market:CN":"failed"}}},publicationNow);
  const failure=view.details.find(d=>d.kind==="发布失败")!;
  assertEquals(failure.occurred_at,undefined); assert(failure.text.includes("sync-market:CN"));
});
Deno.test("data-status keeps selected snapshot usable when runtime RPC fails", async () => {
  reset();runtimeFailure=true;
  const response=await handler(new Request("https://edge-test.invalid/functions/v1/dashboard-api/data-status?version=bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",{headers:{Authorization:"Bearer test"}}));
  assertEquals(response.status,200);const body=await response.json();
  assertEquals(body.publication.label,"运行状态未知");assertEquals(body.publication.markets[0].date,"2026-11-18");
  const query=calls.find(url=>url.pathname.endsWith("dashboard_versions"))!;
  assertEquals(query.searchParams.get("dashboard_version_id"),"eq.bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");
});

Deno.test("overview recovers the last successful publication rather than newest generated content", async () => {
  reset();runtimeFailure=true;
  const response=await handler(new Request("https://edge-test.invalid/functions/v1/dashboard-api/data-status",{headers:{Authorization:"Bearer test"}}));
  assertEquals(response.status,200);await response.body?.cancel();
  const check=calls.find(url=>url.pathname.endsWith("dashboard_publication_checks"))!;
  assertEquals(check.searchParams.get("status"),"eq.succeeded");assertEquals(check.searchParams.get("order"),"finished_at.desc");
  const version=calls.find(url=>url.pathname.endsWith("dashboard_versions"))!;
  assertEquals(version.searchParams.get("dashboard_version_id"),"eq.bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb");
});

Deno.test('v2 dashboard reads one projected packet and exposes bounded request metrics',async()=>{
 reset();Deno.env.set('DASHBOARD_READ_MODE','v2');
 const response=await handler(new Request('https://edge-test.invalid/functions/v1/dashboard-api/overview',{headers:{Authorization:'Bearer test'}}));
 assertEquals(response.status,200);assertEquals(response.headers.get('X-Query-Count'),'1');assert(response.headers.get('Server-Timing')?.includes('db;dur='));await response.body?.cancel();
 assertEquals(calls.filter(u=>u.pathname.startsWith('/rest/')).map(u=>u.pathname),['/rest/v1/rpc/dashboard_read_packet']);
 Deno.env.set('DASHBOARD_READ_MODE','v1');
});

Deno.test('missing and expired sessions are rejected before any projected database query',async()=>{
 reset();const missing=await handler(new Request('https://edge-test.invalid/functions/v1/dashboard-api/overview'));assertEquals(missing.status,401);await missing.body?.cancel();assertEquals(calls.length,0);
 authFailure=true;const expired=await handler(request('fundamentals'));assertEquals(expired.status,401);await expired.body?.cancel();assertEquals(calls.filter(u=>u.pathname.startsWith('/rest/')).length,0);
});

Deno.test("annual snapshot is scoped to the stock fundamentals response", async () => {
  reset();
  assetType = "股票";
  assetExtra = {annual:{schema_version:1,years:[2025]}, price_adjustment:"qfq"};
  const fundamentals = await (await handler(request("fundamentals"))).json();
  assertEquals(fundamentals.annual, {schema_version:1,years:[2025]});
  assertEquals(fundamentals.asset.annual, undefined);
  assert(!calls.some(url => url.pathname.endsWith("asset_daily_signals")));
  const history = await (await handler(request("history"))).json();
  assertEquals(history.annual, undefined);
  assertEquals(history.asset.annual, undefined);
});

Deno.test("comparison authenticates, fixes a version and excludes raw current facts",async()=>{
 reset();compareAssets=['sh600900','sh600795'].map(symbol=>({symbol,name:symbol,asset_type:'股票',annual:{layout:'nonfinancial',disclosed_years:[2021,2025],years:[2021,2025],rows:{2021:{revenue:{value:100}},2025:{revenue:{value:146.41}}}}}));
 const req=()=>new Request('https://edge-test.invalid/functions/v1/dashboard-api/compare?symbols=sh600900,sh600795&version=bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb&range=5',{headers:{Authorization:'Bearer test'}});
 let response=await handler(req());assertEquals(response.status,200);const body=await response.json();assertEquals(body.version,'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');assert(Math.abs(body.companies[0].statistics.revenue_cagr-10)<1e-9);assert(!calls.some(u=>u.pathname.includes('financial_facts')));
 const compact=await handler(new Request(req().url+'&read_schema_version=2',{headers:{Authorization:'Bearer test'}}));assertEquals(compact.status,200);assertEquals((await compact.json()).read_schema_version,2);assert(calls.some(u=>u.pathname.endsWith('dashboard_compare_view_packet')));
 authFailure=true;response=await handler(req());assertEquals(response.status,401);
});

Deno.test("temporary auth service failure preserves the session and returns unavailable",async()=>{
 reset();authUnavailable=true;const response=await handler(request('fundamentals'));assertEquals(response.status,503);assertEquals((await response.json()).error,'auth_unavailable');assertEquals(calls.filter(u=>u.pathname.startsWith('/rest/')).length,0);
});

Deno.test('published fundamentals reuse one reviewed snapshot read without live source queries',async()=>{
 reset();Deno.env.set('DASHBOARD_READ_MODE','v2');marketDate=null;historyFailure=true;
 assetExtra={annual:{schema_version:1,years:[2025],rows:{2025:{revenue:{value:123,review_dependencies:['fact:1'],review_values:['value']}}}},fundamental_assessment:{fundamental_status:'稳健'}};
 try {
   const response=await handler(request('fundamentals&view=published'));
   assertEquals(response.status,200);assertEquals(response.headers.get('X-Query-Count'),'1');
   const body=await response.json();assertEquals(body.annual,assetExtra.annual);assertEquals(body.quarterly,{years:[2026]});
   assertEquals(body.asset.annual,undefined);assertEquals(body.fundamental_assessment,assetExtra.fundamental_assessment);
   assertEquals(calls.filter(u=>u.pathname.startsWith('/rest/')).map(u=>u.pathname),['/rest/v1/rpc/dashboard_read_packet']);
   calls=[];const legacy=await handler(request('fundamentals'));assertEquals(legacy.status,200);assertEquals(legacy.headers.get('X-Query-Count'),'7');await legacy.body?.cancel();
   assert(calls.some(u=>u.pathname==='/rest/v1/source_documents'));
 } finally {Deno.env.set('DASHBOARD_READ_MODE','v1');}
});

Deno.test("restore process test boundaries", () => {
  globalThis.fetch = originalFetch;
  envNames.forEach((name, i) => originalEnv[i] === undefined ? Deno.env.delete(name) : Deno.env.set(name, originalEnv[i]!));
});
