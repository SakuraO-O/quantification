import {assertEquals,assert,assertRejects} from 'jsr:@std/assert@1';
import {applyReviewInvalidations} from '../_shared/review.ts';

let handler: (request:Request)=>Promise<Response>;
const oldServe=Deno.serve,oldFetch=globalThis.fetch;
const names=['DATA_DETAILS_READ_MODE','SUPABASE_URL','SUPABASE_PUBLISHABLE_KEYS','SUPABASE_SECRET_KEYS','REVIEW_GITHUB_TOKEN','REVIEW_GITHUB_REPOSITORY'];
const oldEnv=names.map(n=>Deno.env.get(n));
Deno.env.set('DATA_DETAILS_READ_MODE','v1');
Deno.env.set('SUPABASE_URL','https://review-test.invalid');
Deno.env.set('SUPABASE_PUBLISHABLE_KEYS',JSON.stringify({default:'sb_publishable_test'}));
Deno.env.set('SUPABASE_SECRET_KEYS',JSON.stringify({default:'sb_secret_test'}));
Deno.env.delete('REVIEW_GITHUB_TOKEN');Deno.env.delete('REVIEW_GITHUB_REPOSITORY');
Deno.serve=((callback:typeof handler)=>{handler=callback;return {} as Deno.HttpServer;}) as typeof Deno.serve;
let calls:Array<{url:URL,body:Record<string,unknown>}> = [], conflict=false, authFailure=false;
let financialFailure = false;
let dataTables: Record<string,Array<Record<string,unknown>>> = {};
let dataRpc: Record<string,unknown> = {};
let enqueueFailure = false;
let hashFailure=false,hashDelay=false,activeHashes=0,maxHashes=0,financialCap=1000;

let financialRows: Array<Record<string, unknown>> = [];
const job={job_id:'11111111-1111-1111-1111-111111111111',attempt_seq:2,state:'queued',lease_until:null,lease_token:'must-not-leak'};
globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const url=new URL(input instanceof Request?input.url:String(input));
  if(url.origin!=='https://review-test.invalid')throw new Error('Unexpected network destination');
  const body=JSON.parse(String(init?.body||'{}'));calls.push({url,body});
  const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json','Content-Range':'0-49/117'}});
  if(url.pathname==='/auth/v1/user')return authFailure?json({message:'expired'},401):json({id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',app_metadata:{}});
  if (url.pathname.startsWith('/rest/v1/rpc/data_')) {
    const name = url.pathname.split('/').at(-1)!;
    if (name === 'data_hashes') {
      activeHashes++;maxHashes=Math.max(maxHashes,activeHashes);
      if(hashDelay)await new Promise(resolve=>setTimeout(resolve,2));
      activeHashes--;
      return hashFailure?json({message:'hash timeout'},500):json((dataRpc.data_hashes as Record<string,unknown>)?.[String(body.p_security)] || {});
    }
    if (name === 'data_enqueue' && enqueueFailure) return json({message:'queue unavailable'},500);
    if (name === 'data_enqueue') return json({job_id:job.job_id,state:'queued'});
    if (name === 'data_dispatch_claim') return json(dataRpc[name] ?? true);
    return json(dataRpc[name] ?? null);
  }
  if (url.pathname === '/rest/v1/rpc/review_annual_records') return json([]);
  if (url.pathname === '/rest/v1/rpc/dashboard_runtime_status') return json({});
  const table = url.pathname.split('/').at(-1)!;
  if (['securities','data_dividend_records','data_source_records','data_source_overview','data_detail_results','data_jobs'].includes(table)) {
    const rows = dataTables[table] || [];
    const offset = Number(url.searchParams.get('offset') || 0), limit = Number(url.searchParams.get('limit') || 500);
    return json(url.searchParams.get('category') && table === 'data_source_overview' ? rows[0] || null : rows.slice(offset,offset+limit));
  }
  if(url.pathname==='/rest/v1/rpc/review_reap')return json(null);
  if(url.pathname==='/rest/v1/rpc/review_overview')return json({pending_facts:0,pending_years:0,pending_publish:1,latest_job:job});
  if(url.pathname==='/rest/v1/rpc/financial_save')return conflict?json({message:'financial_version_changed',code:'P0001'},400):json({item:{id:body.p_payload,security_id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'},replayed:false});
  if(url.pathname==='/rest/v1/rpc/review_command')return conflict?json({message:'review_version_changed',code:'P0001'},400):json(body.p_action==='publish'?job:[]);
  if(url.pathname==='/rest/v1/rpc/review_prepare_dispatch')return json(true);
  if(url.pathname==='/rest/v1/rpc/review_publish_dispatched')return json(null);
  if(url.pathname==='/rest/v1/rpc/review_item')return json({id:'11111111-1111-1111-1111-111111111111',security_id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'});
  if(url.pathname==='/rest/v1/rpc/review_history'||url.pathname==='/rest/v1/source_documents')return json([]);
  if(url.pathname==='/rest/v1/review_jobs')return json([{state:'cancelled',error:'worker_offline'}]);
  if(url.pathname==='/rest/v1/financial_data_records') {
    if (financialFailure) return json({message:'unavailable'}, 500);
    const offset = Number(url.searchParams.get('offset') || 0);
    const limit = Math.min(financialCap,Number(url.searchParams.get('limit') || 50));
    const id = url.searchParams.get('id')?.replace(/^eq\./, '');
    const rows = id ? financialRows.filter(row => row.id === id) : financialRows;
    return json(rows.slice(offset, offset + limit));
  }
  if(url.pathname==='/rest/v1/quarterly_review_records')return json([]);
  throw new Error(`Unmocked ${url.pathname}`);
}) as typeof fetch;
const module=await import('./index.ts');Deno.serve=oldServe;
function request(path:string,body?:unknown,auth=true){return new Request('https://review-test.invalid/functions/v1/quarterly-review'+path,{method:body===undefined?'GET':'POST',headers:{...(auth?{Authorization:'Bearer local-test'}:{}),'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});}
function reset(){calls=[];conflict=false;authFailure=false;financialFailure=false;financialRows=[];dataTables={};dataRpc={};enqueueFailure=false;hashFailure=false;hashDelay=false;activeHashes=0;maxHashes=0;financialCap=1000;}

Deno.test('review requires login, with no business role gate',async()=>{
  reset();let response=await handler(request('/summary',undefined,false));assertEquals(response.status,401);await response.body?.cancel();
  response=await handler(request('/summary'));assertEquals(response.status,200);
  const data=await response.json();assertEquals(data.pending_facts,0);assertEquals(data.latest_job.lease_token,undefined);
  authFailure=true;response=await handler(request('/summary'));assertEquals(response.status,401);await response.body?.cancel();
});
Deno.test('record pages carry the exact filters and a bounded range',async()=>{
  reset();const response=await handler(request('/records?tab=pending&page=2&report_period=2024-12-31&status=diff'));
  assertEquals(response.status,200);const data=await response.json();assertEquals(data.total,117);
  const url=calls.find(c=>c.url.pathname.endsWith('/quarterly_review_records'))!.url;
  assertEquals(url.searchParams.get('offset'),'100');assertEquals(url.searchParams.get('limit'),'50');
  assertEquals(url.searchParams.get('report_period'),'eq.2024-12-31');assertEquals(url.searchParams.get('status'),'eq.diff');
});
Deno.test('manual operations bind actor to auth and return transaction conflicts',async()=>{
  reset();conflict=true;const response=await handler(request('/confirm',{items:[],actor:'spoof'}));
  assertEquals(response.status,409);assertEquals((await response.json()).error,'review_version_changed');
  assertEquals(calls.find(c=>c.url.pathname.endsWith('/review_command'))!.body.p_actor,'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
});
Deno.test('browser cannot submit worker success or alter verification state directly',async()=>{
  reset();const response=await handler(request('/review_complete',{status:'auto'}));assertEquals(response.status,400);await response.body?.cancel();
  assert(!calls.some(c=>c.url.pathname.endsWith('/review_command')));
});
Deno.test('missing cloud configuration is a persisted failure, never a success toast',async()=>{
  reset();const response=await handler(request('/publish',{}));assertEquals(response.status,200);const data=await response.json();
  assertEquals(data.dispatch_error,'云端发布尚未配置');assertEquals(data.job.lease_token,undefined);
  assertEquals(calls.find(c=>c.url.pathname.endsWith('/review_publish_dispatched'))!.body.p_error,'云端发布尚未配置');
});
Deno.test('official evidence rejects private and arbitrary hosts before making a request',async()=>{
  reset();for(const url of ['http://127.0.0.1/x','https://example.com/a','https://static.cninfo.com.cn.evil.test/a','https://user:pass@static.cninfo.com.cn/a']){
    await assertRejects(()=>module.evidenceBytes(url),Error,'review_official_url_required');
  }assertEquals(calls.length,0);
});
Deno.test('live invalidation blanks affected cumulative dependencies but preserves other cells and quotes',()=>{
  const original={security_id:'sid',symbol:'sh600000',close:20,fundamental_status:'稳健',dividend_safety_status:'稳健',quarterly:{review_contract:1,metrics:{a:{value:100,review_dependencies:['changed'],review_values:['value']},b:{value:50,review_dependencies:['unchanged'],review_values:['value']}}}};
  const [asset]=applyReviewInvalidations([original],{invalidations:[{security_id:'sid',object_key:'changed'}]});
  const q=asset.quarterly as {metrics:{a:{value:null,status:string},b:{value:number}}};
  assertEquals(q.metrics.a.value,null);assertEquals(q.metrics.a.status,'更新待确认');assertEquals(q.metrics.b.value,50);assertEquals(asset.close,20);assertEquals(asset.fundamental_status,null);assertEquals(asset.dividend_safety_status,null);
  assertEquals(original.quarterly.metrics.a.value,100);
  assertEquals(applyReviewInvalidations([{symbol:'sh600000',quarterly:{years:[2024]}}],{invalidations:[{symbol:'sh600000'}]})[0].quarterly,null);
});
Deno.test('detail reads clean up stale jobs before returning manual operation state',async()=>{
  reset();const response=await handler(request('/detail/financial/11111111-1111-1111-1111-111111111111'));
  assertEquals(response.status,200);const data=await response.json();assertEquals(data.jobs[0].state,'cancelled');
  const reaped=calls.findIndex(c=>c.url.pathname.endsWith('/review_reap'));
  const item=calls.findIndex(c=>c.url.pathname.endsWith('/review_item'));assert(reaped>=0&&reaped<item);
});
Deno.test('browser cannot forge local worker presence',async()=>{
  reset();const response=await handler(request('/heartbeat',{p_state:'online'}));assertEquals(response.status,400);await response.body?.cancel();
  assert(!calls.some(c=>c.url.pathname.endsWith('/review_heartbeat')));
});

Deno.test('financial records use all-metric facts, stable pages and current-only default', async () => {
  reset();
  const response = await handler(request('/financial/records?page=2&year=2025&metric=earnings_per_share'));
  assertEquals(response.status, 200);
  assertEquals((await response.json()).page, 2);
  const url = calls.find(c => c.url.pathname.endsWith('/financial_data_records'))!.url;
  assertEquals(url.searchParams.get('offset'), '100');
  assertEquals(url.searchParams.get('limit'), '50');
  assertEquals(url.searchParams.get('is_current'), 'eq.true');
  assertEquals(url.searchParams.get('metric_code'), 'eq.earnings_per_share');
  assertEquals(url.searchParams.get('report_year'), 'eq.2025');
  assert(url.searchParams.get('order')!.includes('metric_order.asc'));
});
Deno.test('financial history and strict filters reject malformed input before querying', async () => {
  reset();
  const response = await handler(request('/financial/records?include_history=true&period_type=single_quarter&verification_status=candidate'));
  assertEquals(response.status, 200); await response.body?.cancel();
  const url = calls.find(c => c.url.pathname.endsWith('/financial_data_records'))!.url;
  assertEquals(url.searchParams.get('is_current'), null);
  assertEquals(url.searchParams.get('period_type'), 'eq.single_quarter');
  for (const query of ['page=-1', 'page=1.2', 'metric=unknown', 'year=abc', 'security_id=bad', 'include_history=yes', 'period_type=bogus', 'verification_status=auto']) {
    reset();
    const invalid = await handler(request('/financial/records?' + query));
    assertEquals(invalid.status, 400); await invalid.body?.cancel();
    assert(!calls.some(c => c.url.pathname.endsWith('/financial_data_records')));
  }
});
Deno.test('financial filters paginate real records and preserve query failures', async () => {
  reset();
  financialRows = Array.from({length: 501}, (_, i) => ({id: String(i), security_id: i === 500 ? 'second' : 'first', symbol: i === 500 ? 'sh600001' : 'sh600000', name: '测试', report_year: i === 500 ? 2023 : 2025}));
  const response = await handler(request('/financial/filters'));
  assertEquals(response.status, 200);
  const body = await response.json();
  assertEquals(body.stocks.length, 2); assertEquals(body.years, [2025, 2023]);
  assertEquals(body.metrics.length, 14);
  assertEquals(calls.filter(c => c.url.pathname.endsWith('/financial_data_records')).length, 2);
  reset(); financialFailure = true;
  const failed = await handler(request('/financial/records'));
  assertEquals(failed.status, 500); assertEquals((await failed.json()).error, 'financial_records_failed');
  reset(); authFailure = true;
  const unauthorized = await handler(request('/financial/records'));
  assertEquals(unauthorized.status, 401); await unauthorized.body?.cancel();
  assert(!calls.some(c => c.url.pathname.endsWith('/financial_data_records')));
});

Deno.test('financial save binds the actor to login and returns version conflicts', async () => {
  reset();
  let response=await handler(request('/financial/save',{mode:'confirm',p_actor:'forged'}));
  assertEquals(response.status,200);await response.body?.cancel();
  const call=calls.find(c=>c.url.pathname.endsWith('/financial_save'))!;
  assertEquals(call.body.p_actor,'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  reset();conflict=true;
  response=await handler(request('/financial/save',{mode:'edit'}));
  assertEquals(response.status,409);assertEquals((await response.json()).error,'financial_version_changed');
  reset();authFailure=true;
  response=await handler(request('/financial/save',{mode:'confirm'}));
  assertEquals(response.status,401);await response.body?.cancel();
  assert(!calls.some(c=>c.url.pathname.endsWith('/financial_save')));
});
Deno.test('financial detail can read historical records with period-scoped sources and complete history', async () => {
  reset();
  const id='11111111-1111-1111-1111-111111111111';
  financialRows=[{id,security_id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',report_period:'2025-06-30',metric_code:'roe',period_type:'single_quarter',version:1,is_current:false,value:'5.123456'}];
  let response=await handler(request('/financial/detail/'+id));
  assertEquals(response.status,200);
  const data=await response.json();
  assertEquals(data.item.is_current,false);assertEquals(data.item.value,'5.123456');
  const history=calls.filter(c=>c.url.pathname.endsWith('/financial_data_records'))[1].url;
  assertEquals(history.searchParams.get('period_type'),'eq.single_quarter');
  const source=calls.find(c=>c.url.pathname.endsWith('/source_documents'))!.url;
  assertEquals(source.searchParams.get('report_period'),'eq.2025-06-30');
  reset();response=await handler(request('/financial/detail/'+id));
  assertEquals(response.status,404);await response.body?.cancel();
  reset();response=await handler(request('/financial/detail/invalid'));
  assertEquals(response.status,400);await response.body?.cancel();
});

Deno.test('data bundle paginates all real facts and strips private request parameters',async()=>{
  reset();
  financialRows=Array.from({length:501},(_,i)=>({id:String(i),security_id:'sid',is_current:true}));
  dataTables.securities=[{security_id:'sid',is_active:true,asset_type:'股票'},{security_id:'index',is_active:true,asset_type:'指数'}];
  dataTables.data_source_records=[{id:'doc',request_params:{symbol:'sh600900',access_token:'private',password:'private'}}];
  const response=await handler(request('/data/bundle'));assertEquals(response.status,200);
  const result=await response.json();assertEquals(result.financial.length,501);assertEquals(result.stocks.length,1);
  assertEquals(result.sources[0].request_params,{symbol:'sh600900'});assertEquals(result.published,null);
  assertEquals(calls.filter(c=>c.url.pathname.endsWith('/financial_data_records')).length,2);
});
Deno.test('input version and evidence changes hide stale single-quarter results with ordered reasons',async()=>{
  reset();
  financialRows=[{id:'current',security_id:'sid',is_current:true,report_period:'2026-06-30',metric_code:'net_profit',period_type:'year_to_date',value:'300',unit:'CNY',version:2,verification_status:'candidate'}];
  dataTables.data_detail_results=[{security_id:'sid',input_hashes:{financial:'old'},single_rows:[{period:'2026-06-30',cells:{net_profit:{value:200,source:{fact_id:'current',fact_version:1},inputs:[{period:'2026-06-30',metric:'net_profit',missing_reason:'本期缺失',unverified_reason:'待核实'},{period:'2026-03-31',metric:'net_profit',missing_reason:'缺前值',unverified_reason:'前期待核实'}]}}}]}];
  dataTables.securities=[{security_id:'sid',is_active:true,asset_type:'股票'}];
  dataRpc.data_hashes={sid:{financial:'new'}};
  let response=await handler(request('/data/bundle'));let result=await response.json();
  assertEquals(result.models[0].single_rows[0].cells.net_profit.value,null);
  assertEquals(result.models[0].single_rows[0].cells.net_profit.reason,'待核实');
  financialRows[0].verification_status='verified';
  response=await handler(request('/data/bundle'));result=await response.json();
  assertEquals(result.models[0].single_rows[0].cells.net_profit.reason,'缺前值');
});
Deno.test('market query validates inclusive real dates and forwards source and page',async()=>{
  reset();dataRpc.data_market_records={items:[{m:{raw_close:10,close:9.9,volume_unit:null}}],total:1};
  let response=await handler(request('/data/market?start=2026-11-30&end=2026-12-06&page=2&source=tencent'));
  assertEquals(response.status,200);assertEquals((await response.json()).total,1);
  const call=calls.find(c=>c.url.pathname.endsWith('/data_market_records'))!;
  assertEquals(call.body.p_start,'2026-11-30');assertEquals(call.body.p_end,'2026-12-06');assertEquals(call.body.p_page,2);assertEquals(call.body.p_source,'tencent');
  for(const query of ['start=2026-02-30','start=2026-12-07&end=2026-12-06','page=-1','security_id=bad']) {
    reset();response=await handler(request('/data/market?'+query));assertEquals(response.status,400);await response.body?.cancel();
    assert(!calls.some(c=>c.url.pathname.endsWith('/data_market_records')));
  }
});
Deno.test('source retry persists unknown dispatch once and cannot use Wind checks',async()=>{
  reset();dataTables.data_source_overview=[{state:'failed'}];
  const body={security_id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',category:'financial'};
  let response=await handler(request('/data/retry',body));assertEquals(response.status,200);
  let result=await response.json();assertEquals(result.dispatch_error,'来源任务执行服务尚未配置');
  assertEquals(calls.find(c=>c.url.pathname.endsWith('/data_enqueue'))!.body.p_operation,'fetch');
  assert(calls.some(c=>c.url.pathname.endsWith('/data_dispatch_failed')));
  assert(!calls.some(c=>c.url.pathname.includes('/review_command')));
  reset();dataTables.data_source_overview=[{state:'running'}];dataRpc.data_dispatch_claim=false;
  response=await handler(request('/data/retry',body));result=await response.json();assertEquals(response.status,200);assertEquals(result.dispatch_error,undefined);
  assert(!calls.some(c=>c.url.pathname.endsWith('/data_dispatch_failed')));
});
Deno.test('check requires a paused account and task history never requests worker leases',async()=>{
  reset();const body={security_id:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',category:'dividend'};
  dataTables.data_source_overview=[{state:'normal'}];let response=await handler(request('/data/check',body));assertEquals(response.status,400);await response.body?.cancel();
  reset();dataTables.data_source_overview=[{state:'paused'}];response=await handler(request('/data/check',body));assertEquals(response.status,200);await response.body?.cancel();
  assertEquals(calls.find(c=>c.url.pathname.endsWith('/data_enqueue'))!.body.p_operation,'check');
  reset();response=await handler(request('/data/source?security_id='+body.security_id+'&category=dividend'));assertEquals(response.status,200);await response.body?.cancel();
  const query=calls.find(c=>c.url.pathname.endsWith('/data_jobs'))!.url;
  assert(!query.searchParams.get('select')!.includes('lease'));
});
Deno.test('a committed fact remains saved when follow-up calculation scheduling fails',async()=>{
  reset();enqueueFailure=true;
  const response=await handler(request('/financial/save',{mode:'edit'}));assertEquals(response.status,200);
  const result=await response.json();assertEquals(result.replayed,false);assertEquals(result.calculation.error,'data_calculation_enqueue_failed');
});
Deno.test('profit invalidation retains independently verified per-share amounts and yield',()=>{
  const amount='annual:sid:2025',profit='financial:sid:2025-12-31:net_profit';
  const original={security_id:'sid',dividend_yield:5,last_year_dividend:0.5,review_field_dependencies:{dividend_yield:[amount],last_year_dividend:[amount]},quarterly:{review_contract:1,annual:{per_share:0.5,payout_ratio:50,review_field_dependencies:{per_share:[amount],payout_ratio:[amount,profit]}}}};
  const [asset]=applyReviewInvalidations([original],{invalidations:[{security_id:'sid',object_key:profit}]});
  assertEquals(asset.dividend_yield,5);assertEquals(asset.last_year_dividend,0.5);
  const annual=(asset.quarterly as {annual:{per_share:number,payout_ratio:null}}).annual;
  assertEquals(annual.per_share,0.5);assertEquals(annual.payout_ratio,null);
});


Deno.test('data version checks stay per-stock and bounded instead of scanning every history in one database request',async()=>{
 reset();hashDelay=true;
 dataTables.securities=Array.from({length:15},(_,i)=>({security_id:'stock-'+i,is_active:true,asset_type:'股票'}));
 const response=await handler(request('/data/bundle'));assertEquals(response.status,200);await response.body?.cancel();
 assertEquals(calls.filter(c=>c.url.pathname.endsWith('/data_hashes')).map(c=>c.body.p_security).sort(),dataTables.securities.map(s=>s.security_id).sort());
 assertEquals(maxHashes,1);assert(!calls.some(c=>c.url.pathname.endsWith('/data_result_status')));
 reset();dataTables.securities=[{security_id:'stock',is_active:true,asset_type:'股票'}];hashFailure=true;
 const failed=await handler(request('/data/bundle'));assertEquals(failed.status,500);assertEquals((await failed.json()).error,'data_read_failed');
});


Deno.test('history pagination continues through a smaller server row cap without dropping records',async()=>{
 reset();financialCap=137;
 financialRows=Array.from({length:701},(_,i)=>({id:String(i),is_current:i%2===0,value:'123.12345678901234'}));
 const response=await handler(request('/data/bundle'));assertEquals(response.status,200);
 const result=await response.json();assertEquals(result.financial.length,701);assertEquals(new Set(result.financial.map((r:{id:string})=>r.id)).size,701);
 assertEquals(result.financial.at(-1).value,'123.12345678901234');
 const offsets=calls.filter(c=>c.url.pathname.endsWith('/financial_data_records')).map(c=>c.url.searchParams.get('offset'));
 assertEquals(offsets,['0','137','274','411','548','685','701']);
});




Deno.test('financial page and navigation forward only active view filters without any bulk reads',async()=>{
 reset();dataRpc.data_financial_page={items:[],total:1500,page:2,page_size:50};
 let response=await handler(request('/data/page?tab=financial&view=period&page=2&period=06-30&metric=roe&history=true'));
 assertEquals(response.status,200);const result=await response.json();assertEquals(result.total,1500);
 let call=calls.find(c=>c.url.pathname.endsWith('/data_financial_page'))!;
 assertEquals(call.body,{p_filters:{view:'period',period:'06-30'},p_page:2});
 assertEquals(calls.length,2); // authentication and one paged RPC, no history/sources/models/hashes
 reset();dataRpc.data_financial_page={items:[{kind:'financial',id:'fact',current:true}]};
 response=await handler(request('/data/navigation?tab=financial&view=metric&metric=roe&history=true'));
 assertEquals(response.status,200);assertEquals((await response.json()).items[0].id,'fact');
 call=calls.find(c=>c.url.pathname.endsWith('/data_financial_page'))!;assertEquals(call.body.p_navigation,true);
 for(const query of ['tab=bad','view=invalid','page=-1','stock=bad','year=abc','year_from=abc','year_from=2026&year_to=2025','year=2025&year_from=2024','sort_by=unknown&sort_dir=asc','sort_by=revenue&sort_dir=wrong','sort_dir=asc','view=metric&metric=unknown','tab=sources&view=records&start=2026-02-30','tab=sources&view=records&start=2026-12-07&end=2026-12-06']) {
  reset();response=await handler(request('/data/page?'+query));assertEquals(response.status,400);await response.body?.cancel();assertEquals(calls.length,1);
 }
 reset();response=await handler(request('/data/options',undefined,false));assertEquals(response.status,401);await response.body?.cancel();assertEquals(calls.length,0);
});
Deno.test('dividend and source records use one database range with exact counts and Beijing inclusive dates',async()=>{
 for(const tab of ['dividend','sources']) {
  reset();const query=tab==='dividend'?'tab=dividend&view=plans&year=2025&status=candidate':'tab=sources&view=records&category=market&start=2026-12-01&end=2026-12-06';
  const response=await handler(request('/data/page?'+query+'&page=3'));assertEquals(response.status,200);const result=await response.json();assertEquals(result.total,117);assertEquals(result.page,3);
  const url=calls.at(-1)!.url;assertEquals(url.searchParams.get('offset'),'150');assertEquals(url.searchParams.get('limit'),'50');
  if(tab==='sources') {
   assertEquals(url.searchParams.get('fetched_at'),'gte.2026-12-01T00:00:00+08:00');
   assertEquals(url.searchParams.getAll('fetched_at')[1],'lt.2026-12-06T16:00:00.000Z');
   assert(!url.searchParams.get('select')!.includes('associated_data'));assert(!url.searchParams.get('select')!.includes('request_params'));
  } else {assertEquals(url.searchParams.get('fiscal_year'),'eq.2025');assertEquals(url.searchParams.get('is_current'),'eq.true');}
  assertEquals(calls.length,2);
 }
});

Deno.test('quarter pages hydrate only selected objects and preserve ordered invalidation reasons',async()=>{
 reset();const sid='11111111-1111-1111-1111-111111111111';
 const fact={id:'fact',security_id:sid,report_period:'2026-06-30',metric_code:'net_profit',period_type:'year_to_date',is_current:true,value:'300',verification_status:'candidate',version:2};
 dataRpc.data_financial_page={items:[fact],total:1,page:0,page_size:50};
 dataRpc.data_page_models={financial:[fact],sources:[],models:[{security_id:sid,input_hashes:{financial:'old'},single_rows:[{period:'2026-06-30',cells:{net_profit:{value:200,source:{fact_id:'fact',fact_version:1},inputs:[{period:'2026-06-30',metric:'net_profit',missing_reason:'本期缺失',unverified_reason:'待核实'}]}}}]}]};
 dataRpc.data_hashes={[sid]:{financial:'new'}};
 const response=await handler(request('/data/page?tab=financial&view=quarter'));assertEquals(response.status,200);
 const result=await response.json();assertEquals(result.models[0].single_rows[0].cells.net_profit.value,null);assertEquals(result.models[0].single_rows[0].cells.net_profit.reason,'待核实');assertEquals(result.items,undefined);
 assertEquals(calls.find(c=>c.url.pathname.endsWith('/data_page_models'))!.body.p_keys,[{security_id:sid,period:'2026-06-30'}]);
 assertEquals(calls.filter(c=>c.url.pathname.endsWith('/data_hashes')).length,1);
});
Deno.test('v2 financial page is one RPC with no live hashes, full-history reads or extra model requests',async()=>{
 reset();Deno.env.set('DATA_DETAILS_READ_MODE','v2');dataRpc.data_read_page_packet={items:[],model_packet:null,total:0,page:0,page_size:50,read_schema_version:2,revisions:{objects:{}}};
 const response=await handler(request('/data/page?tab=financial&view=period'));assertEquals(response.status,200);assertEquals(response.headers.get('X-Query-Count'),'1');assertEquals((await response.json()).read_schema_version,2);
 assertEquals(calls.filter(c=>c.url.pathname.startsWith('/rest/')).map(c=>c.url.pathname),['/rest/v1/rpc/data_read_page_packet']);
 reset();const invalid=await handler(request('/data/revisions?securities=invalid'));assertEquals(invalid.status,400);await invalid.body?.cancel();assertEquals(calls.length,1);
 Deno.env.set('DATA_DETAILS_READ_MODE','v1');
});

Deno.test('v2 keeps an independently valid Decimal cell and rejects a distinct value without Number rounding',async()=>{
 reset();Deno.env.set('DATA_DETAILS_READ_MODE','v2');const sid='11111111-1111-1111-1111-111111111111';
 const fact={id:'fact',security_id:sid,report_period:'2025-12-31',metric_code:'net_profit',period_type:'annual',is_current:true,verification_status:'verified',version:2,value:'123.1234567890123400',unit:'CNY',source_document_id:'doc',content_hash:'hash'};
 const model={security_id:sid,calculation_version:'data-details-v2',valid:{financial:false,amount:true,payout:false,market:true},single_rows:[{period:'2025-12-31',cells:{net_profit:{value:'123.12345678901234',source:{fact_id:'fact',fact_version:2,value:'123.12345678901234',unit:'CNY',document_id:'doc',document_hash:'hash'}}}}]};
 const packet=()=>({items:[{security_id:sid,report_period:'2025-12-31'}],total:1,page:0,page_size:50,model_packet:{models:[structuredClone(model)],financial:[fact],sources:[]},read_schema_version:2,revisions:{objects:{}}});
 dataRpc.data_read_page_packet=packet();let response=await handler(request('/data/page?tab=financial&view=quarter'));assertEquals(response.status,200);let result=await response.json();assertEquals(result.models[0].single_rows[0].cells.net_profit.value,'123.12345678901234');
 fact.value='123.12345678901235';dataRpc.data_read_page_packet=packet();response=await handler(request('/data/page?tab=financial&view=quarter'));result=await response.json();assertEquals(result.models[0].single_rows[0].cells.net_profit.value,null);assertEquals(result.models[0].valid.amount,true);
 Deno.env.set('DATA_DETAILS_READ_MODE','v1');
});

Deno.test('restore review test process boundaries',()=>{
  globalThis.fetch=oldFetch;names.forEach((n,i)=>oldEnv[i]===undefined?Deno.env.delete(n):Deno.env.set(n,oldEnv[i]!));
});
