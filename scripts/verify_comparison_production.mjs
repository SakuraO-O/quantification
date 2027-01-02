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
  await page.goto(pageUrl+'?verify='+revision+'#research',{waitUntil:'domcontentloaded'});
  await expect(page.locator('#stock-body tr')).not.toHaveCount(0);
  const overview=await page.evaluate(()=>window.TrendDashboardRuntime.request('/overview'));
  const stocks=overview.assets.filter(a=>a.asset_type==='股票');
  assert(stocks.length>=6);
  const receipts=[];
  for(const count of [2,6]){
    const selected=count===2?['sz000333','sz000651']:stocks.slice(0,6).map(a=>a.symbol);
    const params=new URLSearchParams({symbols:selected.join(','),version:overview.version,range:'5',common:'1',mode:'amount'});
    const started=Date.now();
    const comparison=await page.evaluate(q=>window.TrendDashboardRuntime.request('/compare?'+q),params.toString());
    assert.equal(comparison.version,overview.version);assert.equal(comparison.companies.length,count);
    params.set('read_schema_version','2');
    const compact=await page.evaluate(q=>window.TrendDashboardRuntime.request('/compare?'+q),params.toString());
    assert.equal(compact.version,overview.version);
    assert.deepEqual(compact.years,comparison.years);
    assert.deepEqual(compact.allowed,comparison.allowed);
    for(const [i,c] of compact.companies.entries()){
      const asset=stocks.find(a=>a.symbol===c.symbol);
      assert.deepEqual(c.quote,comparison.companies[i].quote);
      assert.equal(c.quote.date,asset.price_available===false?null:asset.trade_date);
      assert.equal(c.quote.delayed,asset.data_status==='delayed'||asset.valuation_status==='数据延迟');
      assert.deepEqual(c.values,comparison.companies[i].values);
    }
    for(const c of comparison.companies){
      const single=await page.evaluate(({symbol,version})=>window.TrendDashboardRuntime.request('/asset/'+symbol+'?section=fundamentals&version='+version),{symbol:c.symbol,version:overview.version});
      assert.equal(single.version,overview.version);
      for(const y of comparison.years){
        const row=single.annual.rows[y];
        assert(row&&Object.hasOwn(row,'cash_dividend_total'),'New annual cash total not published');
        assert.deepEqual(c.annual.rows[y],row);
        if(row.dividend_to_fcf?.value!==null&&row.dividend_to_fcf?.value!==undefined){assert(row.free_cashflow.value>0);assert(Math.abs(row.dividend_to_fcf.value-row.cash_dividend_total.value/row.free_cashflow.value*100)<1e-8);}
      }
    }
    const codes=selected.map(s=>s.replace(/^(sh|sz|bj)/,'')).join(',');
    await page.evaluate(hash=>{location.hash=hash;},'#research/compare?codes='+codes+'&range=5&view=table');
    await expect(page.locator('.nc-data tbody tr')).toHaveCount(comparison.years.length);
    await expect(page.locator('.nc-matrix')).toContainText(comparison.companies[0].name);
    await page.locator('[data-view="charts"]').click();
    await expect(page.locator('.nc-chart')).not.toHaveCount(0);
    if(count===2){
      assert(compact.allowed.includes(4),'同行业非金融组合须提供经营现金流');
      await page.locator('[data-module="cash"]').click();
      await page.reload({waitUntil:'domcontentloaded'});
      await expect(page.locator('[data-module="cash"]')).toHaveAttribute('aria-current','true');
    }
    receipts.push({count,version:comparison.version,years:comparison.years,elapsed_ms:Date.now()-started,bytes:Buffer.byteLength(JSON.stringify(comparison))});
  }
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({comparison_production_acceptance:'passed',receipts}));
} finally {
  if (browser) await browser.close();
  const response = await fetch(config.supabaseUrl+'/auth/v1/logout?scope=local', {
    method:'POST',headers:{apikey:config.publishableKey,Authorization:`Bearer ${session.access_token}`},
    signal:AbortSignal.timeout(30000)
  });
  assert(response.ok, 'Temporary production session cleanup failed');
  console.log('Temporary production session revoked');
}
