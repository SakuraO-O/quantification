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
  const allowed = new Set([new URL(pageUrl).origin, new URL(config.supabaseUrl).origin]);
  await page.route('**/dashboard_config.js',async route=>{const js=readFileSync('codex/dashboard_config.js','utf8').replace('queryRegion: null',"queryRegion: 'ap-southeast-2'");await route.fulfill({contentType:'text/javascript',body:js});});
  await page.goto(pageUrl+'?verify='+revision+'#research',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>window.TrendDashboardAuth);
  const probes=[];
  for(const region of ['ap-southeast-2','auto'])for(const kind of ['options','two','six']){
    const result=await page.evaluate(async({region,kind})=>{
      const token=await window.TrendDashboardAuth.getAccessToken(),config=window.TREND_DASHBOARD_CONFIG;
      const symbols=kind==='two'?'sz000333,sz000651':'sh601318,sh600938,sh601088,sh600941,sh601919,sz000807';
      const url=new URL(kind==='options'?config.reviewApiBase+'/data/options':config.apiBase+'/compare');
      if(kind!=='options'){url.searchParams.set('symbols',symbols);url.searchParams.set('version','2198b510-b2f7-4531-ad0a-6ee75bd84d21');url.searchParams.set('range','5');}
      if(region!=='auto')url.searchParams.set('forceFunctionRegion',region);
      const started=performance.now();try{const response=await fetch(url,{signal:AbortSignal.timeout(15000),headers:{Authorization:'Bearer '+token,apikey:config.publishableKey}});const text=await response.text();return {region,kind,ms:performance.now()-started,status:response.status,bytes:new TextEncoder().encode(text).length,timing:response.headers.get('server-timing')};}catch(error){return {region,kind,ms:performance.now()-started,error:error.name};}
    },{region,kind});probes.push(result);console.log(JSON.stringify({region_probe:result}));
  }
  console.log(JSON.stringify({region_probe_complete:true,probes}));
} finally {
  if (browser) await browser.close();
  const response = await fetch(config.supabaseUrl+'/auth/v1/logout?scope=local', {
    method:'POST',headers:{apikey:config.publishableKey,Authorization:`Bearer ${session.access_token}`},
    signal:AbortSignal.timeout(30000)
  });
  assert(response.ok, 'Temporary production session cleanup failed');
  console.log('Temporary production session revoked');
}
