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
async function verifyQuarterLayout(page) {
  await page.goto(`${pageUrl}?verify=${revision}#research/stock/sh601318/quarter`, {waitUntil:'domcontentloaded'});
  await expect(page.locator('#detail-title')).toHaveText('中国平安', {timeout:90000});
  const plot = page.locator('#quarter-content .quarter-bar-chart');
  await expect(plot.locator('.quarter-bar').first()).toBeVisible({timeout:90000});
  const spacing = await plot.evaluate(chart => {
    const zero = chart.querySelector('.quarter-zero-line').getBoundingClientRect().top;
    const year = chart.querySelector('.quarter-year > span').getBoundingClientRect().top;
    const lowestBar = Math.max(zero, ...Array.from(chart.querySelectorAll('.quarter-bar'),
      bar => bar.getBoundingClientRect().bottom));
    const heading = document.querySelector('.picker-heading').getBoundingClientRect();
    const search = document.querySelector('#picker-search').getBoundingClientRect();
    return {chart_label_gap:year-lowestBar,picker_search_gap:search.top-heading.bottom};
  });
  assert(spacing.chart_label_gap >= 0 && spacing.chart_label_gap <= 10,
    `Unexpected space between quarter bars and year labels: ${spacing.chart_label_gap}px`);
  assert(Math.abs(spacing.picker_search_gap - 3) < 0.5,
    `Unexpected space between picker heading and search: ${spacing.picker_search_gap}px`);
  await plot.locator('.quarter-bar').first().hover();
  await expect(page.locator('#quarter-tooltip')).toBeVisible();
  await page.locator('#picker-search').fill('中国平安');
  await expect(page.locator('#picker-rows a')).toHaveCount(1);
  return spacing;
}

async function verifyStockUsability(page) {
  await page.goto(`${pageUrl}?verify=${revision}#research`, {waitUntil:'domcontentloaded'});
  const row = page.locator('#stock-body tr[data-index]').filter({hasText:'中国平安'});
  await expect(row).toBeVisible({timeout:90000});
  const table = page.locator('#stock-view .table-scroll');
  const measurements = [];
  for (const width of [1440,390]) {
    await page.setViewportSize({width,height:1000});
    const layout = await table.evaluate(wrapper => {
      const cell = wrapper.querySelector('#stock-body .asset-cell');
      wrapper.scrollLeft = 0;
      const left = cell.getBoundingClientRect().left;
      wrapper.scrollLeft = wrapper.scrollWidth;
      return {scrolled:wrapper.scrollLeft,identity_shift:cell.getBoundingClientRect().left-left,document_width:document.documentElement.scrollWidth};
    });
    assert(layout.document_width <= width, `Stock page overflow at ${width}px`);
    assert(Math.abs(layout.identity_shift) < 1, `Stock identity moved at ${width}px`);
    if (width === 390) assert(layout.scrolled > 0, 'Mobile stock table did not scroll');
    measurements.push({width,...layout});
  }
  await table.evaluate(wrapper => {wrapper.scrollLeft = 0;});
  await row.locator('[data-watch-code]').check();
  const search = page.locator('#stock-search');
  await search.fill('没有匹配的验收文本');
  await expect(page.getByRole('button',{name:'取消选择中国平安'})).toBeVisible();
  await page.getByRole('button',{name:'清除条件',exact:true}).click();
  await expect(search).toHaveValue('');
  await expect(row.locator('[data-watch-code]')).toBeChecked();
  await page.setViewportSize({width:1440,height:1000});
  const quarter = await verifyQuarterLayout(page);
  await expect(page.locator('#quarter-content .quarter-axis')).toContainText('亿元');
  await expect(page.locator('#quarter-content .quarter-table-hint')).toBeVisible();
  await page.setViewportSize({width:390,height:1000});
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  return {stock_layout:measurements,...quarter};
}

async function runAcceptance() {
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
  let releaseHistory;
  const historyGate = new Promise(resolve => {releaseHistory=resolve;});
  const scope = process.env.ACCEPTANCE_SCOPE;
  let holdHistory = !['quarter_layout','stock_usability','stock_observation','stock_order'].includes(scope);
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    assert(allowed.has(url.origin), 'Unexpected browser destination');
    // Acceptance never modifies portfolio or financial facts.
    if (!['GET','OPTIONS'].includes(request.method())) return route.abort();
    if (holdHistory && url.pathname.includes('/asset/') && url.searchParams.get('section') === 'history') await historyGate;
    if (url.origin === new URL(pageUrl).origin && /\.(js|css)$/.test(url.pathname)) {
      url.searchParams.set('verify',revision);
      return route.continue({url:url.toString()});
    }
    return route.continue();
  });
  if (scope === 'stock_order') {
    const responsePromise=page.waitForResponse(response=>
      response.request().method()==='GET' && new URL(response.url()).pathname.endsWith('/dashboard-api/stock-order'));
    await page.goto(`${pageUrl}?verify=${revision}#research`, {waitUntil:'domcontentloaded'});
    const response=await responsePromise;
    assert.equal(response.status(),200);
    assert.equal(response.headers()['cache-control'],'no-store');
    const preference=await response.json();
    assert(Array.isArray(preference.symbols) && Number.isInteger(preference.revision));
    const settings=page.getByRole('button',{name:'排序设置',exact:true});
    await expect(settings).toBeEnabled();
    const symbols=()=>page.evaluate(()=>{
      const stocks=window.TrendDashboardRuntime.comparisonContext().stocks;
      return [...document.querySelectorAll('#stock-body tr[data-index]')].map(row=>stocks[Number(row.dataset.index)].code);
    });
    const catalogue=await page.evaluate(()=>window.TrendDashboardRuntime.comparisonContext().stocks.map(stock=>stock.code));
    const expected=[...new Set([...preference.symbols.filter(symbol=>catalogue.includes(symbol)),...catalogue])];
    assert(expected.length>1);
    await expect.poll(symbols).toEqual(expected);
    await settings.click();
    const dialog=page.getByRole('dialog',{name:'调整默认顺序'});
    const draft=dialog.locator('li[data-symbol]');
    await expect(draft).toHaveCount(expected.length);
    await expect(draft.first()).toHaveAttribute('data-symbol',expected[0]);
    await draft.nth(1).getByRole('button',{name:/^上移/}).click();
    await expect(draft.first()).toHaveAttribute('data-symbol',expected[1]);
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    await expect(dialog).toBeHidden();
    await expect.poll(symbols).toEqual(expected);
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({stock_order_acceptance:'passed',published_stocks:expected.length,
      version:await page.evaluate(()=>window.TrendDashboardRuntime.comparisonContext().version)}));
    return;
  }
  if (scope === 'stock_observation') {
    const overviewRead = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/dashboard-api/overview'));
    await page.goto(`${pageUrl}?verify=${revision}#research`, {waitUntil:'domcontentloaded'});
    const overviewResponse = await overviewRead;
    assert.equal(overviewResponse.status(),200);
    const overview = await overviewResponse.json();
    assert.equal(overview.completeness.asset_catalog_valid,true);
    await expect(page.locator('#stock-body tr[data-index]').filter({hasText:'紫金矿业'})).toBeVisible();
    await page.getByRole('button',{name:'新增观察股票',exact:true}).click();
    const dialog = page.locator('#stock-observation-form');
    await dialog.getByRole('textbox',{name:'股票代码'}).fill('000001.SZ');
    await dialog.getByRole('button',{name:'识别股票'}).click();
    await expect(dialog).toContainText('平安银行');
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    await page.getByRole('button',{name:/^数据任务/}).click();
    await expect(page.locator('#stock-observation-tasks')).toBeVisible();
    await expect(page.locator('#stock-observation-tasks')).not.toContainText('正在查询任务');
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({stock_observation_acceptance:'passed',version:overview.version,assets:overview.assets.length}));
    return;
  }
  if (scope === 'quarter_layout' || scope === 'stock_usability') {
    const result = await (scope === 'stock_usability' ? verifyStockUsability(page) : verifyQuarterLayout(page));
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({[scope+'_acceptance']:'passed',...result}));
    return;
  }
  const overviewResponse = page.waitForResponse(response => response.request().method() === 'GET' && new URL(response.url()).pathname.endsWith('/dashboard-api/overview'));
  await page.goto(`${pageUrl}?verify=${revision}`, {waitUntil:'domcontentloaded'});
  const receivedOverview = await overviewResponse;
  assert.equal(receivedOverview.status(), 200, "Production overview request failed");
  const overview = await receivedOverview.json();
  assert.equal(overview.completeness.asset_catalog_valid, true);
  const counts = {
    index:overview.assets.filter(asset => asset.asset_type === '指数').length,
    stock:overview.assets.filter(asset => asset.asset_type === '股票').length
  };
  await expect(page.locator('#dashboard-publication-status')).toBeVisible({timeout:90000});
  await expect(page.locator('#index-body tr')).toHaveCount(counts.index);
  await page.locator('[data-research-nav]').click();
  await expect(page.locator('#stock-body tr')).toHaveCount(counts.stock);
  await expect(page.locator('#dashboard-publication-status')).toContainText('最近检查');
  const cnooc = overview.assets.find(asset => asset.symbol === 'sh600938');
  assert.equal(cnooc.dividend_fiscal_year, 2025);
  assert.equal(cnooc.last_year_dividend, 1.14493);
  assert.equal(cnooc.implemented_dividend_per_share, cnooc.last_year_dividend);
  assert.equal(cnooc.approved_dividend_per_share, 0);
  assert(Number.isFinite(cnooc.dividend_yield) && cnooc.dividend_yield > 0);
  const cnoocDps = cnooc.last_year_dividend.toFixed(4);
  const cnoocYield = cnooc.dividend_yield.toFixed(2) + '%';
  const cnoocRow = page.locator('#stock-body tr').filter({hasText:'中国海油'});
  await expect(cnoocRow.locator('td').nth(6)).toHaveText(cnoocYield);
  await expect(cnoocRow.locator('td').nth(7)).toContainText(cnoocDps);
  await cnoocRow.click();
  await expect(page.locator('#detail-modal .modal-tab')).toHaveText(['基本面—年度','基本面—季度','价格与趋势','数据说明']);
  await expect(page.locator('#pane-annual.active')).toBeVisible();
  await expect(page.locator('#pane-price')).toBeHidden();
  await page.locator('.modal-tab[data-pane="price"]').click();
  await expect(page.locator('.stock-common [popovertarget="stock-detail-dividend"]')).toHaveText(cnoocDps + ' 元/股');
  await expect(page.locator('.stock-common .metric-card').filter({hasText:'股息率'})).toContainText(cnoocYield);
  await page.locator('.modal-tab[data-pane="quarter"]').click();
  await expect(page.locator('#quarter-content .quarter-bar').first()).toBeVisible({timeout:90000});
  await page.locator('#quarter-content [data-quarter-tip]').first().hover();
  await expect(page.locator('#quarter-tooltip')).toBeVisible();
  await expect(page.locator('.quarter-annual-total td').first()).toHaveCSS('font-weight','700');
  await expect(page.locator('.quarter-matrix tbody')).not.toContainText('亿元');
  await expect(page.locator('.quarter-matrix thead th').first()).toContainText('亿元');
  const quarterly = await page.evaluate(() => window.__trendDashboardRuntime.fundamentalDetails.values().next().value.quarterly);
  assert.equal(quarterly.top.dividend.dividend_yield, cnooc.dividend_yield);
  const cnoocQuarterDividend = page.locator('#pane-quarter .metric-card').filter({hasText:'2025年每股分红'});
  await expect(cnoocQuarterDividend).toContainText('已实施');
  await expect(cnoocQuarterDividend.locator('strong')).toHaveText(cnoocDps);
  await expect(cnoocQuarterDividend).toContainText('股息率 ' + cnoocYield);
  assert.equal(await page.locator('#detail-modal').evaluate(el=>el.tagName),'SECTION');
  await expect(page).toHaveURL(/#research\/stock\/sh600938\/quarter$/);
  const cnoocDividendAcceptance = {symbol:cnooc.symbol,year:cnooc.dividend_fiscal_year,per_share:cnooc.last_year_dividend,dividend_yield:cnooc.dividend_yield};
  await expect(page.locator('.quarter-matrix thead th')).toHaveCount(quarterly.years.length + 1);
  if (quarterly.metrics.net_profit.years.at(-1).quarters[3].status === '未披露') {
    await expect(page.locator('.quarter-matrix tbody tr').filter({hasText:'Q4'}).locator('td').last()).toHaveText('-');
  }
  for (const key of ['roe','asset_liability_ratio']) {
    await page.locator(`[data-quarter-metric="${key}"]`).click();
    const cells = page.locator('.quarter-annual-total td');
    for (const [index,year] of quarterly.metrics[key].years.entries()) {
      const cell = year.quarters[3];
      if (cell.value == null) {
        const expected = cell.status === '未披露' ? '-' : cell.reason || cell.status || '数据不足';
        await expect(cells.nth(index)).toHaveText(expected);
      }
    }
  }
  holdHistory = false;
  releaseHistory();
  await page.waitForFunction(() => window.__trendDashboardRuntime.historyRanges.get('sh600938') === '1y', null, {timeout:90000});
  await expect(page.locator('#pane-quarter')).toBeVisible();
  await page.locator('.modal-tab[data-pane="price"]').click();
  await page.locator('[data-range="60"]').click();
  await page.waitForFunction(() => window.__trendDashboardRuntime.historyRanges.get('sh600938') === '5y', null, {timeout:90000});
  await page.locator('#price-chart').hover();
  await expect(page.locator('#dashboard-chart-tooltip')).toBeVisible();
  await page.locator('#stock-back:visible, #detail-modal [data-close="detail-modal"]:visible').click();
  const annualAcceptance = [];
  const cosco = overview.assets.find(asset => asset.symbol === 'sh601919');
  assert.equal(cosco.last_year_dividend, 1);
  assert(Number.isFinite(cosco.dividend_yield) && cosco.dividend_yield > 0);
  const coscoYield = cosco.dividend_yield.toFixed(2) + '%';
  const coscoRow = page.locator('#stock-body tr').filter({hasText:'中远海控'});
  await expect(coscoRow.locator('td').nth(6)).toHaveText(coscoYield);
  await expect(coscoRow.locator('td').nth(7)).toContainText('1.0000');
  await coscoRow.click();
  await expect(page.locator('#pane-annual.active tbody [data-av-cell="dividend_per_share"][data-av-year="2025"]')).toHaveText('1.0000');
  await expect(page.locator('#pane-annual tbody [data-av-cell="dividend_per_share"][data-av-year="2020"]')).toHaveText('0.0000');
  await expect(page.locator('#pane-annual tbody [data-av-cell="payout_ratio"][data-av-year="2020"]')).toHaveText('0.00');
  await page.locator('.modal-tab[data-pane="price"]').click();
  await expect(page.locator('.stock-common [popovertarget="stock-detail-dividend"]')).toHaveText('1.0000 元/股');
  await expect(page.locator('.stock-common .metric-card').filter({hasText:'股息率'})).toContainText(coscoYield);
  await page.locator('.modal-tab[data-pane="quarter"]').click();
  const coscoQuarter = page.locator('#pane-quarter .metric-card').filter({hasText:'2025年每股分红'});
  await expect(coscoQuarter).toContainText('已实施');
  await expect(coscoQuarter.locator('strong')).toHaveText('1.0000');
  await expect(coscoQuarter).toContainText('股息率 ' + coscoYield);
  await page.locator('#stock-back:visible, #detail-modal [data-close="detail-modal"]:visible').click();
  const coscoDividendAcceptance = {symbol:cosco.symbol,per_share:cosco.last_year_dividend,dividend_yield:cosco.dividend_yield};
  const stockOverviewAcceptance = [];
  assert(overview.assets.every(asset => !asset.annual), 'Overview carried stock annual detail');
  for (const sample of [
    {name:'长江电力',symbol:'sh600900',layout:'nonfinancial',metric:'free_cashflow',year:2025},
    {name:'招商银行',symbol:'sh600036',layout:'bank',metric:'core_tier1_capital_ratio',year:2025},
    {name:'云铝股份',symbol:'sz000807',layout:'nonfinancial',metric:'payout_ratio',year:2024},
  ]) {
    const received = page.waitForResponse(response => {
      const url = new URL(response.url());
      return response.request().method()==='GET' && url.pathname.endsWith('/asset/'+sample.symbol)
        && url.searchParams.get('section')==='fundamentals';
    },{timeout:90000});
    received.catch(() => {});
    await page.locator('#stock-body tr').filter({hasText:sample.name}).click();
    await expect(page.locator('#pane-annual.active')).toBeVisible();
    if (sample.symbol !== 'sh600036' && !sample.confirmedZero) {
      const stock = overview.assets.find(asset => asset.symbol === sample.symbol);
      await page.locator('.modal-tab[data-pane="price"]').click();
      await expect(page.locator('#pane-price.active > .stock-overview')).toBeVisible();
      for (const key of ['pe','pb']) {
        const estimate = stock.valuation[key];
        assert(Number.isFinite(stock[key]) && estimate.trade_date === stock.trade_date);
        const trigger = page.locator(`[popovertarget="stock-detail-${key}"]`);
        await expect(trigger).toHaveText(stock[key].toFixed(2));
        await trigger.hover();
        const disclosure = page.locator(`#stock-detail-${key}:popover-open`);
        await expect(disclosure).toContainText('东方财富');
        await expect(disclosure).toContainText(estimate.trade_date);
        if (estimate.fetched_at) await expect(disclosure).toContainText('取数时间');
      }
      const dividend = page.locator('[popovertarget="stock-detail-dividend"]');
      const isPartial = stock.last_year_dividend === null;
      const dividendValue = isPartial ? stock.implemented_dividend_per_share : stock.last_year_dividend;
      assert(Number.isFinite(dividendValue) && dividendValue > 0);
      await expect(dividend).toHaveText(`${dividendValue.toFixed(4)} 元/股`);
      if (isPartial) await expect(dividend.locator('..')).toContainText('已知部分');
      else await expect(dividend.locator('..')).not.toContainText('已知部分');
      await dividend.click();
      await expect(page.locator('#stock-detail-dividend:popover-open dt')).toHaveText(['已实施','已批准未实施']);
      stockOverviewAcceptance.push({symbol:sample.symbol,valuation_day:stock.trade_date,dividend:dividendValue,partial:isPartial});
    }
    await page.locator('.modal-tab[data-pane="annual"]').click();
    await expect(page.locator('.stock-overview')).toBeHidden();
    await expect(page.locator('.detail-disclosure-panel:popover-open')).toHaveCount(0);
    const detailResponse = await received;
    assert.equal(detailResponse.status(),200);
    const detail = await detailResponse.json();
    assert.equal(detail.version,overview.version,'Annual detail mixed snapshot versions');
    const annual = detail.annual;
    assert.equal(annual.layout,sample.layout);
    const entry=annual.rows[sample.year]?.[sample.metric];
    assert(Number.isFinite(entry?.value) && entry.sources?.length,'Annual value or evidence missing: '+sample.symbol);
    const display=entry.value/(sample.metric==='free_cashflow' ? 1e8 : 1);
    const formatted=display.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
    const annualPane=page.locator('#pane-annual.active');
    await expect(annualPane.locator(`tbody [data-av-cell="${sample.metric}"][data-av-year="${sample.year}"]`)).toHaveText(formatted);
    if (sample.confirmedZero) {
      assert.equal(entry.value, 0);
      const dividend = annual.rows[sample.year].dividend_per_share;
      assert.equal(dividend.value, 0);
      assert(dividend.sources.some(source => source.url), 'Confirmed zero dividend is missing evidence');
      await expect(annualPane.locator(`tbody [data-av-cell="dividend_per_share"][data-av-year="${sample.year}"]`)).toHaveText('0.0000');
    }
    await expect(annualPane.locator('tbody th[scope="row"]')).toHaveText([...annual.years].sort((a,b)=>a-b).map(String));
    if (sample.year===annual.latest_year && sample.metric!=='payout_ratio') {
      await expect(annualPane.locator(`.av-kpis [data-av-cell="${sample.metric}"]`)).toHaveText(formatted);
    }
    if (sample.layout==='bank') {
      await annualPane.getByRole('button',{name:'拨备覆盖率',exact:true}).click();
      await expect(annualPane.locator('[data-av-panel="provision_coverage"] canvas')).toBeVisible();
    }
    annualAcceptance.push({symbol:sample.symbol,year:sample.year,metric:sample.metric,value:entry.value});
    await page.locator('#stock-back:visible, #detail-modal [data-close="detail-modal"]:visible').click();
  }
  const capAcceptance = [];
  const securities = await authRequest('/rest/v1/securities?select=security_id,symbol&is_active=eq.true&asset_type=eq.' + encodeURIComponent('股票'));
  for (const stock of overview.assets.filter(item => item.asset_type === '股票')) {
    const cap = stock.valuation?.market_cap;
    const day = stock.last_valid_trade_date || stock.trade_date;
    assert(Number.isFinite(stock.market_cap) && stock.market_cap > 0, 'Missing current market cap: '+stock.symbol);
    assert.equal(cap.value, stock.market_cap);
    assert.equal(cap.trade_date, day);
    assert.equal(cap.source, 'eastmoney');assert.equal(cap.raw_field, 'TOTAL_MARKET_CAP');assert.equal(cap.unit, 'CNY');
    const sid = securities.find(item => item.symbol === stock.symbol)?.security_id;
    assert(sid, 'Unknown stock security');
    const facts = await authRequest('/rest/v1/valuation_daily?security_id=eq.'+sid+'&trade_date=eq.'+day+'&valuation_type=eq.market_cap');
    assert.equal(facts.length,1);assert.equal(Number(facts[0].value),stock.market_cap);
    assert.equal(facts[0].ingestion_source_record_id,cap.source_record_id);
    const sources = await authRequest('/rest/v1/ingestion_source_records?ingestion_source_record_id=eq.'+cap.source_record_id);
    assert.equal(sources.length,1);
    const observed = sources[0].metadata.values.find(item=>item.trade_date===day && item.valuation_type==='market_cap');
    assert.equal(observed.unit,'CNY');assert.equal(observed.value,stock.market_cap);
    const detail = await authRequest('/functions/v1/dashboard-api/asset/'+stock.symbol+'?section=fundamentals&version='+overview.version,undefined,{apikey:config.publishableKey,Authorization:'Bearer '+session.access_token});
    assert.equal(detail.version,overview.version);assert.equal(detail.asset.market_cap,stock.market_cap);
    await page.evaluate(symbol => { location.hash='#research/stock/'+symbol+'/annual'; },stock.symbol);
    await expect(page.locator('#detail-title')).toContainText(stock.name);
    const trigger=page.locator('[popovertarget="stock-detail-market-cap"]');
    await expect(trigger).toHaveText((stock.market_cap/1e8).toFixed(2));
    await trigger.hover();await expect(page.locator('#stock-detail-market-cap:popover-open')).toContainText(day);
    await expect(page.locator('#stock-detail-market-cap:popover-open')).toContainText('东方财富');
    await page.locator('#stock-back').click();
    capAcceptance.push({symbol:stock.symbol,day,value:stock.market_cap,source_record_id:cap.source_record_id});
  }
  assert(overview.review && Number.isInteger(overview.review.pending_facts), 'Live review summary missing');
  const bundleStarted=Date.now();
  const firstRead = await waitForDataRead(page, () => page.locator('[data-dd-page="data"]').click());
  const bundleReadMs=Date.now()-bundleStarted;
  const firstPage=await page.evaluate(()=>window.TrendDataNavigation.getReadSnapshot());
  assert(firstPage,'Maintenance read completed without a current packet');
  assert.equal(firstPage.read_schema_version,2);assert.equal(firstPage.page_size,50);assert.equal(firstPage.page,0);
  assert((firstPage.financial||[]).length<=300,'Financial page transported more than fifty six-metric rows');
  assert(Buffer.byteLength(JSON.stringify(firstPage))<750000,'Financial page unexpectedly large');
  assert(bundleReadMs<30000,'Financial first page exceeded 30s');
  const firstRecord=firstPage.financial?.[0]?.id;
  if(firstPage.total>50){
    const nextResponse=page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname.endsWith('/quarterly-review/data/page')&&new URL(r.url()).searchParams.get('page')==='1',{timeout:30000});
    await page.locator('[data-dd-page-step="1"]').click();const next=await nextResponse;assert.equal(next.status(),200);
    const secondPage=await next.json();assert.equal(secondPage.page,1);assert.equal(secondPage.total,firstPage.total);
    assert(!secondPage.financial.some(r=>r.id===firstRecord),'Duplicate logical row across pages');
  }
  await expect(page.locator('#financial-prototype')).toBeVisible();
  for (const tab of ['financial','dividend','market','sources']) {
    const tabReply=page.waitForResponse(r => r.request().method()==='GET' && ((new URL(r.url()).pathname.endsWith('/quarterly-review/data/'+(tab==='market'?'market':'page'))&&(tab==='market'||new URL(r.url()).searchParams.get('tab')===tab))||(config.dataCacheEnabled&&new URL(r.url()).pathname.endsWith('/quarterly-review/data/revisions'))),{timeout:30000});
    await page.locator(`[data-dd-tab="${tab}"]`).click();
    assert.equal((await tabReply).status(),200,'Maintenance '+tab+' request failed');
    await expect(page.locator('#dd-table th').first()).toBeVisible();
    if(tab==='financial'){
      const item=page.locator('[data-dd-open^="financial:"]').first();
      if(await item.count()){
        const detailReply=page.waitForResponse(r => r.request().method()==='GET' && (new URL(r.url()).pathname.includes('/financial/detail/')||(new URL(r.url()).pathname.endsWith('/quarterly-review/data/detail')&&new URL(r.url()).searchParams.get('kind')==='financial')),{timeout:90000});
        await item.click();assert.equal((await detailReply).status(),200,'Maintenance financial detail failed');
        await expect(page.locator('#financial-detail')).toContainText('版本记录',{timeout:30000});
        await page.locator('#financial-detail [data-dd-close]').click();
      }
    }
  }
  const source = page.locator('[data-dd-source-object]').first();
  if (await source.count()) {
    const historyReply=page.waitForResponse(r => r.request().method()==='GET' && new URL(r.url()).pathname.endsWith('/quarterly-review/data/source'),{timeout:90000});
    await source.click();assert.equal((await historyReply).status(),200,'Source execution history failed');await expect(page.locator('#sources-detail')).toBeVisible();
    await expect(page.locator('#sources-detail')).toContainText('当前数据');
    await page.locator('#sources-detail [data-dd-source-close]').first().click();
  }
  const pagedViews=[];
  for(const [tab,view,slot] of [['financial','quarter','financial'],['financial','metric','financial'],['dividend','years','annual'],['sources','records','sources']]) {
    if(await page.locator(`[data-dd-tab="${tab}"]`).getAttribute('aria-current')!=='page') {
      const tabReady=page.waitForResponse(r=>r.request().method()==='GET'&&((new URL(r.url()).pathname.endsWith('/quarterly-review/data/page')&&new URL(r.url()).searchParams.get('tab')===tab)||(config.dataCacheEnabled&&new URL(r.url()).pathname.endsWith('/quarterly-review/data/revisions'))),{timeout:30000});
      await page.locator(`[data-dd-tab="${tab}"]`).click();assert.equal((await tabReady).status(),200);
    }
    const started=Date.now();
    const viewReady=page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname.endsWith('/quarterly-review/data/page')&&new URL(r.url()).searchParams.get('view')===view,{timeout:30000});
    await page.locator(`[data-dd-view="${view}"]`).click();const response=await viewReady;assert.equal(response.status(),200,tab+'/'+view+' failed');
    const data=await response.json();assert.equal(data.page_size,50);assert(data[slot].length<=(tab==='financial'&&view==='quarter'?700:50));
    pagedViews.push({tab,view,ms:Date.now()-started,total:data.total,items:data[slot].length});
    if(tab==='dividend'&&data.annual.length) {
      const detail=page.waitForResponse(r=>r.request().method()==='GET'&&(new URL(r.url()).pathname.endsWith('/quarterly-review/data/annual-detail')||(new URL(r.url()).pathname.endsWith('/quarterly-review/data/detail')&&new URL(r.url()).searchParams.get('kind')==='annual')),{timeout:30000});
      await page.locator('[data-dd-open^="annual:"]').first().click();assert.equal((await detail).status(),200);
      await expect(page.locator('#financial-detail')).toContainText('年报利润事实版本',{timeout:30000});await page.locator('#financial-detail [data-dd-close]').click();
    }
    if(tab==='sources'&&data.sources.length) {
      const detail=page.waitForResponse(r=>r.request().method()==='GET'&&new URL(r.url()).pathname.endsWith('/quarterly-review/data/source-record'),{timeout:30000});
      await page.locator('[data-dd-source]').first().click();assert.equal((await detail).status(),200);
      await expect(page.locator('#sources-detail')).toContainText('内容指纹',{timeout:30000});await page.locator('#sources-detail [data-dd-source-close]').first().click();
    }
  }
  let cacheAcceptance=null;
  if(config.dataCacheEnabled){
    await waitForDataRead(page,()=>page.locator('[data-dd-tab="financial"]').click());
    await waitForDataRead(page,()=>page.locator('[data-dd-view="quarter"]').click());
    cacheAcceptance=await waitForDataRead(page,()=>page.locator('[data-dd-view="quarter"]').click());
    assert.equal(cacheAcceptance.tab,'financial');assert.equal(cacheAcceptance.view,'quarter');
    assert.equal(cacheAcceptance.cache,true,'Repeated unchanged quarter page did not use the session cache');
    assert(cacheAcceptance.visible_ms<100,'Cached page render exceeded 100ms');
    await page.route('**/quarterly-review/data/revisions*',route=>route.abort('failed'));
    await page.locator('[data-dd-view="quarter"]').click();await expect(page.locator('#dd-message')).toContainText('当前状态暂未知');
    await page.unroute('**/quarterly-review/data/revisions*');
    await waitForDataRead(page,()=>page.locator('[data-dd-view="quarter"]').click());await expect(page.locator('#dd-message')).toBeHidden();
  }
  await page.locator('[data-dd-page="dashboard"]').click();
  assert.deepEqual(errors, []);
  const result = await page.evaluate(() => ({
    version:window.__trendDashboardRuntime.version,
    five_year_rows:window.__trendDashboardRuntime.histories.get('sh600938').history.length,
    status:document.querySelector('#dashboard-publication-status').textContent
  }));
  console.log(JSON.stringify({production_acceptance:'passed',market_cap_acceptance:capAcceptance,cosco_dividend_acceptance:coscoDividendAcceptance,cnooc_dividend_acceptance:cnoocDividendAcceptance,annual_acceptance:annualAcceptance,stock_overview_acceptance:stockOverviewAcceptance,cache_acceptance:cacheAcceptance,data_first_page_ms:bundleReadMs,data_page_bytes:Buffer.byteLength(JSON.stringify(firstPage)),data_report_rows:firstPage.total,paged_views:pagedViews,...result,review_counts:{pending_facts:overview.review.pending_facts,pending_years:overview.review.pending_years}}));
} finally {
  if (browser) await browser.close();
  const response = await fetch(config.supabaseUrl+'/auth/v1/logout?scope=local', {
    method:'POST',headers:{apikey:config.publishableKey,Authorization:`Bearer ${session.access_token}`},
    signal:AbortSignal.timeout(30000)
  });
  assert(response.ok, 'Temporary production session cleanup failed');
  console.log('Temporary production session revoked');
}
}

await runAcceptance();
