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
  await page.goto(pageUrl+'?verify='+revision+'#research',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.TrendDashboardRuntime?.comparisonContext().source==='api',{},{timeout:60000});
  const ctx=await page.evaluate(()=>{const c=window.TrendDashboardRuntime.comparisonContext();return {version:c.version,stocks:c.stocks.map(a=>a.code)};});
  const selected=ctx.stocks.slice(0,2).map(s=>s.replace(/^(sh|sz|bj)/,'')).join(',');
  await page.evaluate(h=>{location.hash=h;},'#research/compare?codes='+selected+'&range=5');
  const svg=page.locator('.nc-chart svg').first();await expect(svg).toBeVisible();
  await page.waitForFunction(()=>[...document.querySelectorAll('.nc-chart svg path[stroke-width="2"]')].some(p=>/M.*L/.test(p.getAttribute('d')||'')),{},{timeout:60000});
  const box=await svg.boundingBox();assert(box.width>0&&box.height>0);
  await expect(page.locator('[data-action=share]')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'分享',exact:true})).toHaveCount(0);
  await page.locator('[data-view="table"]').click();await expect(page.locator('.nc-data tbody tr')).not.toHaveCount(0);
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({ui_fixes_render_acceptance:'passed',version:ctx.version,comparison_rendered:true,share_removed:true,table_rows:await page.locator('.nc-data tbody tr').count(),page_errors:errors}));
} finally {
  if (browser) await browser.close();
  const response = await fetch(config.supabaseUrl+'/auth/v1/logout?scope=local', {
    method:'POST',headers:{apikey:config.publishableKey,Authorization:`Bearer ${session.access_token}`},
    signal:AbortSignal.timeout(30000)
  });
  assert(response.ok, 'Temporary production session cleanup failed');
  console.log('Temporary production session revoked');
}
