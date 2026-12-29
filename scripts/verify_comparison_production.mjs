/** Read-only production acceptance. Uses and then revokes one temporary owner session. */
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {chromium, expect as baseExpect} from '@playwright/test';
const expect = baseExpect.configure({timeout:60000});
import {waitForDataRead} from './data_read_acceptance.mjs';

const sandbox = {window:{}};
vm.runInNewContext(readFileSync('codex/dashboard_config.js','utf8'), sandbox);
const config = sandbox.window.TREND_DASHBOARD_CONFIG;
const pageUrl = 'https://sakurao-o.github.io/quantification/';
const secret = process.env.SUPABASE_SECRET_KEY;
assert(secret, 'Missing production server key');
assert.equal(config.supabaseUrl, process.env.SUPABASE_URL?.replace(/\/$/, ''));
const revision = process.env.GITHUB_SHA || 'acceptance';
for (const file of ['dashboard_example.html', 'dashboard_config.js', 'dashboard_auth.js', 'dashboard_quarterly.js', 'dashboard_runtime.js', 'dashboard_review.js', 'dashboard_cache.js', 'dashboard_review.css', 'dashboard_annual.js', 'dashboard_annual.css', 'dashboard_research.js', 'dashboard_research.css', 'dashboard_data_query.js', 'dashboard_data_query.css', 'dashboard_stock_query.js', 'dashboard_stock_query.css', 'dashboard_compare.js', 'dashboard_compare.css']) {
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
  let releaseOverview;const overviewGate=new Promise(resolve=>{releaseOverview=resolve;});
  await page.route('**/functions/v1/dashboard-api/overview',async route=>{await overviewGate;await route.continue();});
  await page.goto(pageUrl+'?verify='+revision+'#research',{waitUntil:'domcontentloaded'});
  await expect(page.locator('.dd-navigation')).toBeVisible();
  await expect(page.locator('.dd-navigation')).toHaveText('投资看板股票研究数据明细');
  await expect(page.locator('#dashboard-loading')).toContainText('正在加载最新数据');
  await expect(page.locator('#stock-research')).toBeHidden();
  assert(!/2026-07-09|2026-07-10|Mock/.test(await page.locator('body').innerText()));
  releaseOverview();
  await page.waitForFunction(()=>window.TrendDashboardRuntime?.comparisonContext().source==='api',{},{timeout:60000});
  await expect(page.locator('#dashboard-loading')).toBeHidden();
  const ctx=await page.evaluate(()=>{const c=window.TrendDashboardRuntime.comparisonContext();return {version:c.version,stocks:c.stocks.map(a=>({symbol:a.code,name:a.name,industry:a.comparisonIndustry?.name}))};});
  assert(ctx.stocks.length>=2);
  const annualReads=[];
  async function annualRead(trigger){
    const started=Date.now(),pending=page.waitForResponse(r=>r.url().includes('/dashboard-api/asset/')&&r.url().includes('view=published'),{timeout:60000});
    await trigger();const response=await pending;assert(response.ok());
    const packet=await response.json();assert.equal(packet.version,ctx.version);assert(packet.annual?.years.length>0);
    assert.equal(response.headers()['x-query-count'],'1');
    await expect(page.locator('#pane-annual .av-kpis')).toBeVisible();
    await expect(page.locator('#pane-annual tbody th[scope="row"]')).toHaveCount(packet.annual.years.length);
    annualReads.push({symbol:packet.asset.symbol,elapsed_ms:Date.now()-started,db_requests:1,years:packet.annual.years.length,request_id:response.headers()['x-request-id'],server_timing:response.headers()['server-timing']});
  }
  await annualRead(()=>page.locator('#stock-body tr').first().click());
  const action=page.locator('[data-local-compare]');await expect(action).toBeVisible();const before=await action.boundingBox();
  await annualRead(()=>page.locator('#next-detail').click());
  const after=await action.boundingBox();assert(Math.abs(before.x-after.x)<2);assert(Math.abs(before.y-after.y)<2);
  await expect(page.locator('.stock-switch')).toHaveCount(1);await expect(action).toHaveCount(1);
  await page.locator('#stock-back').click();
  const first=ctx.stocks[0],code=first.symbol.replace(/^(sh|sz|bj)/,'');
  await page.evaluate(h=>{location.hash=h;},'#research/compare?codes='+code);
  await page.locator('.nc-bar [data-action=add]').click();
  const dialog=page.getByRole('dialog',{name:'选择对比股票'}),rows=dialog.locator('[data-picker-code]');
  const openingOrder=await rows.evaluateAll(ns=>ns.map(n=>n.dataset.pickerCode));
  const other=ctx.stocks.find(a=>a.symbol!==first.symbol&&a.industry!==first.industry)||ctx.stocks[1],otherCode=other.symbol.replace(/^(sh|sz|bj)/,'');
  for(const c of [otherCode,code,otherCode]){
    await dialog.locator('[data-picker-code="'+c+'"]').click();assert.deepEqual(await rows.evaluateAll(ns=>ns.map(n=>n.dataset.pickerCode)),openingOrder);
  }
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  const selected=ctx.stocks.slice(0,2).map(a=>a.symbol.replace(/^(sh|sz|bj)/,'')).join(',');
  await page.evaluate(h=>{location.hash=h;},'#research/compare?codes='+selected+'&range=5');
  await expect(page.locator('.nc-matrix tbody td').first()).toBeVisible();
  await expect(page.locator('.nc-chart svg path').first()).toBeVisible();
  await expect(page.locator('[data-action=share]')).toHaveCount(0);
  await page.locator('[data-view="table"]').click();await expect(page.locator('.nc-data tbody tr')).not.toHaveCount(0);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({ui_fixes_production_acceptance:'passed',version:ctx.version,annualReads,stable_compare_action:true,stable_picker_order:true,share_removed:true,page_errors:errors}));
} finally {
  if (browser) await browser.close();
  const response = await fetch(config.supabaseUrl+'/auth/v1/logout?scope=local', {
    method:'POST',headers:{apikey:config.publishableKey,Authorization:`Bearer ${session.access_token}`},
    signal:AbortSignal.timeout(30000)
  });
  assert(response.ok, 'Temporary production session cleanup failed');
  console.log('Temporary production session revoked');
}
