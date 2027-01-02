/** Read-only production acceptance. Uses and then revokes one temporary owner session. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {chromium, expect as baseExpect} from '@playwright/test';
const expect = baseExpect.configure({timeout:30000});
import {waitForDataRead} from './data_read_acceptance.mjs';

const sandbox = {window:{}};
vm.runInNewContext(readFileSync('codex/dashboard_config.js','utf8'), sandbox);
const config = sandbox.window.TREND_DASHBOARD_CONFIG;
const pageUrl = 'https://sakurao-o.github.io/quantification/';
const secret = process.env.SUPABASE_SECRET_KEY;
assert(secret, 'Missing production server key');
assert.equal(config.supabaseUrl, process.env.SUPABASE_URL?.replace(/\/$/, ''));
const revision = process.env.GITHUB_SHA || 'acceptance';
for (const file of ['dashboard_example.html', 'dashboard_config.js', 'dashboard_auth.js', 'dashboard_quarterly.js', 'dashboard_runtime.js', 'dashboard_review.js', 'dashboard_cache.js', 'dashboard_review.css', 'dashboard_annual.js', 'dashboard_annual.css', 'dashboard_research.js', 'dashboard_research.css', 'dashboard_data_query.js', 'dashboard_data_query.css', 'dashboard_stock_query.js', 'dashboard_stock_query.css', 'dashboard_stock_observation.css', 'dashboard_stock_observation.js', 'dashboard_stock_order.js', 'dashboard_stock_order.css', 'dashboard_compare.js', 'dashboard_compare.css']) {
  const path = file === 'dashboard_example.html' ? 'index.html' : file;
  const response = await fetch(`${pageUrl}${path}?verify=${revision}`, {signal:AbortSignal.timeout(30000)});
  assert(response.ok, `Deployed asset unavailable: ${file}`);
  const digest = value => createHash('sha256').update(value).digest('hex');
  assert.equal(digest(Buffer.from(await response.arrayBuffer())), digest(readFileSync(`codex/${file}`)), `Deployed asset differs from tested commit: ${file}`);
}
const adminHeaders = {apikey:secret, 'Content-Type':'application/json'};
if (!secret.startsWith('sb_secret_')) adminHeaders.Authorization = `Bearer ${secret}`;
async function authRequest(path, body, headers = adminHeaders) {
  const response = await fetch(config.supabaseUrl + path, {
    method:body ? 'POST':'GET', headers, body:body ? JSON.stringify(body):undefined,
    signal:AbortSignal.timeout(60000)
  });
  assert(response.ok, `Auth acceptance request failed (${response.status}) at ${path.split('?')[0]}`);
  return response.status === 204 ? null : response.json();
}

const {users} = await authRequest('/auth/v1/admin/users?page=1&per_page=100');
const owners = users.filter(user => user.email && !user.deleted_at);
assert.equal(owners.length, 1, 'Production acceptance requires one configured owner');
const link = await authRequest('/auth/v1/admin/generate_link', {type:'magiclink',email:owners[0].email});
const session = await authRequest('/auth/v1/verify', {type:'magiclink',token_hash:link.hashed_token}, {
  apikey:config.publishableKey,'Content-Type':'application/json'
});
assert(session?.access_token, 'Temporary session was not issued');
// Mask credentials before browser use. No auth response or trace is uploaded.
for (const value of [session.access_token, session.refresh_token, link.hashed_token]) {
  if (value && process.env.GITHUB_ACTIONS) console.log(`::add-mask::${value}`);
}
let browser;
try {
  browser = await chromium.launch({headless:true});
  const context = await browser.newContext({viewport:{width:1440,height:1000}});
  await context.addInitScript(session => {
    sessionStorage.setItem('trend-dashboard-access-token',session.access_token);
    sessionStorage.setItem('trend-dashboard-refresh-token',session.refresh_token);
    sessionStorage.setItem('trend-dashboard-token-expires-at', String(Date.now()+session.expires_in*1000));
  }, session);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack || error.message));
  const allowed = new Set([new URL(pageUrl).origin, new URL(config.supabaseUrl).origin]);
  const network=[],failures=[];
  page.on('requestfailed',r=>failures.push({url:new URL(r.url()).pathname,error:r.failure()?.errorText}));
  page.on('response',async r=>{if(!r.url().includes('/functions/v1/'))return;const u=new URL(r.url());const item={path:u.pathname,query:u.search,at:Date.now(),status:r.status(),server_timing:r.headers()['server-timing'],request_id:r.headers()['x-request-id']};network.push(item);try{item.decoded_bytes=(await r.body()).byteLength;}catch{}});
  const ready=async()=>{await page.waitForFunction(()=>window.TrendDashboardRuntime?.comparisonContext().source==='api',{},{timeout:60000});};
  await page.goto(pageUrl+'?verify='+revision+'#research',{waitUntil:'domcontentloaded'});await ready();
  const stocks=await page.evaluate(()=>window.TrendDashboardRuntime.comparisonContext().stocks.map(a=>({symbol:a.code,name:a.name}))); 
  // Reproduce the historical entry after visiting all stock details, without unrelated writes.
  for(const stock of stocks){await page.evaluate(s=>{location.hash='#research/stock/'+s+'/annual';},stock.symbol);await expect(page.locator('#detail-title')).toContainText(stock.name);await page.locator('#stock-back').click();}
  for(const kind of ['after_stock_history','cached_return']){
    const index=network.length,started=Date.now(),beforeRead=await page.evaluate(()=>window.__trendDataPerformance?.length||0);
    await page.locator('[data-dd-page="data"]').click();
    let failure=null;try{await page.waitForFunction(prior=>(window.__trendDataPerformance?.length||0)>prior&&!document.querySelector('#financial-prototype')?.hidden,beforeRead,{timeout:90000});}catch(e){failure=e.message;}
    console.log(JSON.stringify({data_entry:kind,elapsed_ms:Date.now()-started,failure,network:network.slice(index),state:await page.evaluate(()=>({hash:location.hash,rootHidden:document.querySelector('#financial-prototype')?.hidden,message:document.querySelector('#dd-message')?.textContent,query:window.TrendDataNavigation?.getQueryState(),metrics:window.__trendDataPerformance}))}));
    if(failure)throw new Error('Data entry did not finish');
    await page.locator('[data-research-nav]').click();
  }
  const results=[];
  for(const count of [2,6])for(let sample=0;sample<3;sample++){
    await page.reload({waitUntil:'domcontentloaded'});await ready();
    const selected=count===2?['sz000333','sz000651']:stocks.slice(0,6).map(a=>a.symbol),hash='#research/compare?codes='+selected.map(s=>s.replace(/^(sh|sz|bj)/,'')).join(',')+'&range=5';
    for(const phase of ['cold','warm']){
      const offset=network.length,started=Date.now();await page.evaluate(h=>{location.hash=h;},hash);
      let failure=null;try{await page.waitForFunction(()=>document.querySelector('.nc-chart svg path[stroke-width="2"]')&&[...document.querySelectorAll('.nc-matrix tbody td')].some(c=>/[0-9]/.test(c.textContent)),{},{timeout:90000});}catch(e){failure=e.message;}
      await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
      const result={count,sample,phase,ui_ready_ms:Date.now()-started,failure,client_metric:await page.evaluate(()=>window.__trendComparisonPerformance?.at(-1)||null),network:network.slice(offset),resources:await page.evaluate(()=>performance.getEntriesByType('resource').filter(r=>r.name.includes('/compare?')).map(r=>({duration:r.duration,encoded_bytes:r.encodedBodySize,decoded_bytes:r.decodedBodySize,transfer_bytes:r.transferSize})))};
      results.push(result);console.log(JSON.stringify({comparison_sample:result}));if(failure)throw new Error('Comparison sampling stopped after failed render');
      await page.locator('[data-research-nav]').click();
    }
  }
  const summaries=[2,6].flatMap(count=>['cold','warm'].map(phase=>{const group=results.filter(r=>r.count===count&&r.phase===phase),values=group.map(r=>r.ui_ready_ms).sort((a,b)=>a-b);return {count,phase,samples:values.length,p50_ms:values[Math.ceil(values.length*.5)-1],p95_ms:values[Math.ceil(values.length*.95)-1],failures:group.filter(r=>r.failure).length};}));
  console.log(JSON.stringify({diagnostic_complete:true,errors,failures,summaries,results}));
  assert(results.every(r=>!r.failure),'Comparison did not render');assert.deepEqual(errors,[]);
} finally {
  if (browser) await browser.close();
  const response = await fetch(config.supabaseUrl+'/auth/v1/logout?scope=local', {
    method:'POST',headers:{apikey:config.publishableKey,Authorization:`Bearer ${session.access_token}`},
    signal:AbortSignal.timeout(30000)
  });
  assert(response.ok, 'Temporary production session cleanup failed');
  console.log('Temporary production session revoked');
}
