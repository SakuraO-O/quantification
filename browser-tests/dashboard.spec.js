const { test, expect } = require('@playwright/test');

const categories = ['海外', '红利', '成长', '债券', '大宗商品', '现金'];
const fixedAllocation = (first = 20) => ({
  rows: categories.map((category, index) => ({
    category,
    target_ratio: index === 0 ? first : index === 5 ? 5 - (first - 20) : index === 3 ? 25 : index === 4 ? 10 : 20,
    actual_amount: index === 3 ? 150000 : index === 4 ? 60000 : index === 5 ? 30000 : 120000,
    actual_ratio: index === 0 ? 20 : index === 3 ? 25 : index === 4 ? 10 : index === 5 ? 5 : 20,
    deviation: 0,
    deviation_state: '均衡',
    target_amount: index === 3 ? 150000 : index === 4 ? 60000 : index === 5 ? 30000 : 120000,
    theoretical_adjustment_amount: 0
  })),
  summary: { text: `测试配置：海外目标 ${first}%`, total_amount: 600000 },
  target_data_date:'2026-10-09', actual_data_date:'2026-10-10',
  data_date: '2026-10-10',
  updated_at: '2026-10-10T10:00:00Z'
});

const assets = [
  {
    asset_type: '指数', symbol: '000300', name: '沪深300', market: 'CN', trade_date: '2026-10-10',
    close: 4100, daily_return: 0.01, pe: 12, pe_percentile: 40,
    valuation_status: '合理', investment_advice: '可新增', overall_status: '健康上升',
    short_trend: '短期强势', mid_trend: '中期上升', long_trend: '长期上升'
  },
  {
    asset_type: '股票', symbol: '600900', name: '长江电力', market: 'CN', trade_date: '2026-10-10',
    close: 30, daily_return: 0.005, investment_advice: '可关注', overall_status: '健康上升',
    short_trend: '短期强势', mid_trend: '中期上升', long_trend: '长期上升',
    dividend_yield: 4, last_year_dividend: 1.2, dividend_fiscal_year: 2025,
    dividend_yield_status: '已计算', dividend_safety_status: '稳健',
    implemented_dividend_per_share: 1, approved_dividend_per_share: 0.2,
    latest_financial_report_period: '2026-06-30', price_adjustment: 'qfq', price_basis_date: '2026-10-10',
    fundamental_status: '稳健', report_period: '2026Q2'
  }
];

test('dividend summary distinguishes an empty stage from zero and preserves verified parts',async({page})=>{
  await mockBackend(page,{customAssets:[assets[0],{...assets[1],last_year_dividend:null,dividend_yield:null,
    implemented_dividend_per_share:1,approved_dividend_per_share:0,implemented_dividend_status:'已核验',approved_dividend_status:'暂无记录',
    dividend_yield_issue:'全年分红事项待确认',dividend_detail_issue:'已核验部分，全年分红事项待确认'}]});
  await login(page);await page.locator('[data-research-nav]').click();
  await expect(page.locator('#stock-body tr')).toHaveCount(1);
  await expect(page.locator('#stock-body tr td').nth(7)).toContainText('—');
  await page.locator('#stock-body tr').click();
  await page.locator('.modal-tab[data-pane="price"]').click();

  const amount = page.locator('[popovertarget="stock-detail-dividend"]');
  await expect(amount).toHaveText('1.0000 元/股');
  await expect(amount.locator('..')).toContainText('已知部分');
  const detail = page.locator('#stock-detail-dividend');
  await expect(detail).toBeHidden();
  await amount.hover();
  await expect(detail).toBeVisible();
  await expect(detail.locator('dd')).toHaveText(['1.0000 元/股','暂无记录']);
  await expect(detail).toContainText('全年分红事项待确认');
  await page.locator('[data-pane="annual"]').click();
  await expect(detail).toBeHidden();
  await expect(amount).toBeVisible();
});

test('stock valuation disclosure handles hover, touch, dates and missing evidence', async ({page}) => {
  await mockBackend(page,{customAssets:[assets[0],{...assets[1],pe:22.84,pb:null,valuation:{
    pe:{source:'eastmoney',trade_date:'2026-10-10',fetched_at:'2026-10-10T10:00:00Z'},
    pb:{source:'eastmoney',trade_date:'2026-10-09',issue:'估值尚未更新至行情日'}
  }}]});
  await login(page);
  await page.locator('[data-research-nav]').click();
  await page.locator('#stock-body tr').click();
  await page.locator('.modal-tab[data-pane="price"]').click();

  const pe=page.locator('[popovertarget="stock-detail-pe"]');
  const pb=page.locator('[popovertarget="stock-detail-pb"]');
  const pePanel=page.locator('#stock-detail-pe');
  const pbPanel=page.locator('#stock-detail-pb');
  await expect(pe).toHaveText('22.84');
  await expect(pb).toHaveText('—');
  await pe.hover();
  await expect(pePanel.locator('dd')).toHaveText(['东方财富','2026-10-10','2026-10-10 18:00:00']);
  await page.locator('#detail-title').hover();
  await expect(pePanel).toBeHidden();
  await pb.focus();
  await page.keyboard.press('Enter');
  await expect(pbPanel).toBeVisible();
  await expect(pbPanel).toContainText('估值尚未更新至行情日');
  await expect(pbPanel.getByText('取数时间', {exact:false})).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(pbPanel).toBeHidden();
  await expect(page.locator('#detail-modal')).toBeVisible();
  const cdp=await page.context().newCDPSession(page);
  await page.setViewportSize({width:390,height:680});
  await cdp.send('Emulation.setTouchEmulationEnabled',{enabled:true});
  await pb.scrollIntoViewIfNeeded();
  const target=await pb.boundingBox();
  const tap=async()=>{
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:target.x+target.width/2,y:target.y+target.height/2}]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  };
  await tap();
  await expect(pbPanel).toBeVisible();
  const bounds=await pbPanel.boundingBox();
  expect(bounds.x+ bounds.width).toBeLessThan(390);
  await tap();
  await expect(pbPanel).toBeHidden();
});

test('stock dividend disclosure covers both stages, pending plans and confirmed zero', async ({page}) => {
  await mockBackend(page,{customAssets:[assets[0],
    {...assets[1],implemented_dividend_status:'已核验',approved_dividend_status:'已核验'},
    {...assets[1],symbol:'600001',name:'待批准样本',last_year_dividend:null,implemented_dividend_per_share:null,
      approved_dividend_per_share:null,implemented_dividend_status:'暂无记录',approved_dividend_status:'方案待批准',
      dividend_yield_issue:'分红方案待批准'},
    {...assets[1],symbol:'600002',name:'零分红样本',last_year_dividend:0,implemented_dividend_per_share:0,
      approved_dividend_per_share:0,implemented_dividend_status:'暂无记录',approved_dividend_status:'暂无记录',
      dividend_detail_issue:'全年已确认无现金分红'},
    {...assets[1],symbol:'600003',name:'待核对样本',last_year_dividend:null,implemented_dividend_per_share:null,
      approved_dividend_per_share:null,implemented_dividend_status:'待核对',approved_dividend_status:'待核对',
      dividend_yield_issue:'待实施方案的每股基准日期待核对'},
    {...assets[1],symbol:'600004',name:'已批准样本',last_year_dividend:null,implemented_dividend_per_share:0,
      approved_dividend_per_share:0.2,implemented_dividend_status:'暂无记录',approved_dividend_status:'已核验',
      dividend_scope_status:'年度待确认',dividend_detail_issue:'全年分红事项待确认'},
  ]});
  await login(page);
  await page.locator('[data-research-nav]').click();
  for (const [name,total,stages,issue,partial] of [
    ['长江电力','1.2000 元/股',['1.0000 元/股','0.2000 元/股']],
    ['待批准样本','—',['暂无记录','—'],'方案待批准'],
    ['零分红样本','0.0000 元/股',['暂无记录','暂无记录'],'全年已确认无现金分红'],
    ['待核对样本','—',['—','—'],'待实施方案的每股基准日期待核对'],
    ['已批准样本','0.2000 元/股',['暂无记录','0.2000 元/股'],'全年分红事项待确认',true],
  ]) {
    await page.locator('#stock-body tr').filter({hasText:name}).click();
  await page.locator('.modal-tab[data-pane="price"]').click();
    const button=page.locator('[popovertarget="stock-detail-dividend"]');
    const panel=page.locator('#stock-detail-dividend');
    await expect(button).toHaveText(total);
    await expect(button.locator('..').getByText('已知部分')).toHaveCount(partial ? 1 : 0);
    await button.click();
    await expect(panel).toBeVisible();
    await expect(panel.locator('dd')).toHaveText(stages);
    if (issue) await expect(panel).toContainText(issue);
    await page.locator('#stock-back:visible, #detail-modal [data-close="detail-modal"]:visible').click();
    await expect(panel).toBeHidden();
  }
});

function json(route, body, status = 200) {
  return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
}

async function mockBackend(page, options = {}) {
  const state = { allocation: fixedAllocation(), writes: [], unexpected: [], requests: [], detailGates: [], ...options };
  const localOrigin = new URL(test.info().project.use.baseURL).origin;
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== localOrigin) {
      state.unexpected.push(`${request.method()} ${url.origin}${url.pathname}`);
      return route.abort();
    }
    state.requests.push(`${request.method()} ${url.pathname}`);
    if (url.pathname === '/dashboard_config.js') {
      return route.fulfill({ contentType: 'text/javascript', body: `window.TREND_DASHBOARD_CONFIG = Object.freeze({
        projectRef: 'local-browser-test',
        dataCacheEnabled: ${state.dataCacheEnabled===true},
        supabaseUrl: location.origin,
        apiBase: location.origin + '/functions/v1/dashboard-api',
        portfolioApiBase: location.origin + '/functions/v1/portfolio-config',
        publishableKey: 'sb_publishable_local_browser_test'
      });` });
    }
    if (url.pathname.startsWith('/functions/v1/quarterly-review/') && state.reviewHandler) return state.reviewHandler(route,url,request);
    if (url.pathname.startsWith('/functions/v1/quarterly-review/')) return json(route,{pending_facts:0,pending_years:0,pending_publish:0,auto:0,manual:0,items:[],stocks:[],periods:[]});
    if (url.pathname === '/auth/v1/token') {
      if (state.badLogin) return json(route, { error_description: '测试账号无效' }, 400);
      return json(route, { access_token: 'local-test-token', refresh_token: 'local-test-refresh', expires_in: 3600 });
    }
    if (url.pathname === '/auth/v1/logout') return json(route, {});
    if (url.pathname === '/functions/v1/dashboard-api/compare' && state.compareHandler) return state.compareHandler(route,url);
    if (url.pathname === '/functions/v1/dashboard-api/stock-order' && state.stockOrderHandler) return state.stockOrderHandler(route,request);
    if (url.pathname === '/functions/v1/dashboard-api/overview') {
      if (state.overviewGate) await state.overviewGate;
      if (state.overviewNetworkError) return route.abort('failed');
      if (state.overviewStatus) return json(route, { error: 'dashboard_not_ready' }, state.overviewStatus);
      return json(route, {
        version: 'local-fixed-version-1', generated_at: '2026-10-10T10:00:00Z',
        runtime: state.runtime || null, market_dates: state.marketDates || [], publication: state.publication || {label:'数据正常',tone:'good',markets:[],details:[]},
        completeness: { asset_catalog_valid: true }, permissions: state.permissions||['view_dashboard', 'view_fundamentals', 'edit_configuration'],
        review: state.reviewSummary,
        assets: state.incompleteCatalog ? assets.slice(0, 1) : (state.customAssets || assets),
        style_compass: state.styleCompass || [], allocation: state.allocation
      });
    }
    if (url.pathname === '/functions/v1/dashboard-api/data-status') {
      if (state.statusHandler) return state.statusHandler(route);
      if (state.statusGate) await state.statusGate;
      if (state.statusFailure) return route.abort('failed');
      return json(route,{review:state.reviewSummary,version:'local-fixed-version-1',generated_at:'2026-10-10T10:00:00Z',runtime:state.runtime || null,publication:state.publication || {label:'数据正常',tone:'good',markets:[],details:[]}});
    }
    if (url.pathname.startsWith('/functions/v1/dashboard-api/asset/')) {
      if (state.fundamentalsHandler && url.searchParams.get('section') === 'fundamentals' && url.searchParams.get('view') !== 'published') return state.fundamentalsHandler(route,url);
      if (state.historyHandler && url.searchParams.get('section') === 'history') return state.historyHandler(route, url);
      if (state.holdDetails && url.searchParams.get("section") !== "fundamentals") await new Promise(resolve => state.detailGates.push(resolve));
      const symbol = decodeURIComponent(url.pathname.split('/').pop());
      const asset = (state.customAssets || assets).find(item => item.symbol === symbol);
      return json(route, {
        version: 'local-fixed-version-1', asset, range: url.searchParams.get('range'),
        history: state.customDetailHistory || ['2026-10-08', '2026-10-09', '2026-10-10'].map((date, index) => ({
          trade_date: date, close: (asset?.close || 30) + index + (url.searchParams.get("range") === "5y" ? 100 : 0), ma20: 29 + index,
          ma60: 28 + index, ma120: 27 + index, ma200: 26 + index,
          short_trend: '短期强势', mid_trend: '中期上升', long_trend: '长期上升',
          pe: 12, pe_percentile: 40
        })),
        pe_history: state.customPeHistory || ['2026-10-08', '2026-10-09', '2026-10-10'].map((trade_date, index) => ({trade_date, pe: 11 + index, pe_percentile: 38 + index})),
        fundamentals_access: true, fundamental_assessment: state.detailAssessment || null,
        financial_facts: [], dividend_events: state.detailDividends || [], industry_metrics: [], sources: [],
        quarterly: state.detailQuarterly || null,
        annual: state.annualBySymbol?.[symbol] || null
      });
    }
    if (url.pathname === '/functions/v1/portfolio-config') {
      const payload = JSON.parse(request.postData() || '{}');
      state.writes.push(payload);
      if (state.saveGate) await state.saveGate;
      if (state.saveNetworkError) return route.abort('failed');
      if (state.saveStatus) return json(route, { error: 'allocation_save_failed' }, state.saveStatus);
      if (payload.allocation_type === 'target_ratio') {
        const actualDate=state.allocation?.actual_data_date;
        state.allocation=fixedAllocation(payload.values[0].value);
        state.allocation.target_data_date=payload.data_date;
        state.allocation.actual_data_date=actualDate;
      }
      if (Object.hasOwn(state,'savedAllocation')) state.allocation=state.savedAllocation;
      return json(route, { allocation_type: payload.allocation_type, data_date: payload.data_date,
        version: state.writes.length, allocation: state.allocation });
    }
    if (['/', '/dashboard_compare.js', '/dashboard_compare.css', '/dashboard_data_query.js', '/dashboard_data_query.css', '/dashboard_stock_query.js', '/dashboard_stock_query.css', '/dashboard_stock_observation.css', '/dashboard_stock_observation.js', '/dashboard_stock_order.js', '/dashboard_stock_order.css', '/dashboard_research.js', '/dashboard_research.css', '/dashboard_cache.js', '/dashboard_review.js', '/dashboard_review.css', '/dashboard_auth.js', '/dashboard_quarterly.js', '/dashboard_annual.js', '/dashboard_annual.css', '/dashboard_runtime.js'].includes(url.pathname)) return route.continue();
    state.unexpected.push(`${request.method()} ${url.pathname}`);
    return route.abort();
  });
  return state;
}

async function login(page) {
  await page.goto('/');
  await expect(page.locator('#auth-gate')).toBeVisible();
  await page.locator('#auth-email').fill('local@example.test');
  await page.locator('#auth-password').fill('test-only-password');
  await page.locator('#auth-submit').click();
}

test('new review revision invalidates fundamentals cache even when publication version is unchanged',async({page})=>{
  const state=await mockBackend(page,{reviewSummary:{revision:1,pending_facts:0,pending_years:0,pending_publish:0}});
  await login(page);await page.locator('[data-research-nav]').click();await page.locator('#stock-body tr').click();
  await expect.poll(()=>state.requests.filter(p=>p.includes('dashboard-api/asset/600900')).length).toBe(2);
  const count=state.requests.length;state.reviewSummary.revision=2;state.reviewSummary.pending_facts=1;
  await page.evaluate(()=>window.TrendDashboardRuntime.refresh());
  await expect(page.locator('#detail-modal')).toBeVisible();
  await expect.poll(()=>state.requests.slice(count).filter(p=>p.includes('dashboard-api/asset/600900')).length).toBe(1);
  await expect(page.locator('[data-dd-page=data]')).toBeVisible();
});

test('loads the exact preview bundle, logs in, reads a version, and logs out', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const state = await mockBackend(page);
  await login(page);
  await expect(page.locator('[data-publication-version]')).toContainText('local-fi');
  await expect(page.locator('#index-body tr')).toHaveCount(1);
  await expect(page.locator('#stock-body tr')).toHaveCount(1);
  for (const file of ['/', '/dashboard_config.js', '/dashboard_auth.js', '/dashboard_runtime.js']) {
    expect(state.requests).toContain(`GET ${file}`);
  }
  await page.locator('#dashboard-logout').click();
  await expect(page.locator('#auth-gate')).toBeVisible();
  await expect(page.locator('#dashboard-source')).toContainText('已退出');
  expect(errors).toEqual([]);
  expect(state.unexpected).toEqual([]);
  expect(state.writes).toEqual([]);
});

test('filters assets and opens index and stock details with chart labels', async ({ page }) => {
  const state = await mockBackend(page, {
    detailAssessment: { report_period: '2026Q2' },
    detailDividends: [{ report_period: '2025', event_stage: '中期', cash_dividend_per_share: 0.12345 }]
  });
  await login(page);
  await expect(page.locator('#dashboard-publication-status')).toBeVisible();
  await page.locator('#index-search').fill('不存在');
  await expect(page.locator('#index-body tr')).toHaveCount(0);
  await page.locator('#index-search').fill('沪深300');
  await page.locator('#index-body tr').click();
  await expect(page.locator('#detail-modal')).toBeVisible();
  await expect(page.locator('#detail-title')).toContainText('沪深300');
  await expect(page.locator('#price-chart')).toBeVisible();
  await page.locator('#price-chart').hover({ position: { x: 90, y: 80 } });
  await expect(page.locator('#dashboard-chart-tooltip')).toBeVisible();
  await page.locator('[data-range="3"]').first().click();
  await expect(page.locator('[data-range="3"]').first()).toHaveClass(/active/);
  await page.locator('#stock-back:visible, #detail-modal [data-close="detail-modal"]:visible').click();
  await page.locator('[data-research-nav]').click();
  await page.locator('#stock-search').fill('长江');
  await expect(page.locator('#stock-body tr')).toHaveCount(1);
  await expect(page.locator('#stock-body tr')).toContainText('1.2000');
  await expect(page.locator('#stock-body tr')).toContainText('4.00%');
  expect(await page.evaluate(() => dividendAmount(1.23456))).toBe('1.2346');
  await page.locator('#stock-body tr').click();
  await expect(page.locator('#detail-title')).toContainText('长江电力');
  await page.locator('.modal-tab[data-pane="price"]').click();
  const dividend=page.locator('[popovertarget="stock-detail-dividend"]');
  await expect(dividend).toHaveText('1.2000 元/股');
  await dividend.click();
  await expect(page.locator('#stock-detail-dividend:popover-open dd')).toHaveText(['1.0000 元/股','0.2000 元/股']);
  await page.locator('.modal-tab[data-pane=annual]').click();
  await expect(page.locator('#pane-annual')).toContainText('年度基本面尚未接入当前发布版本');
  await expect(page.locator('#detail-content')).toBeVisible();
  await page.locator('#detail-content').evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(page.locator('#detail-modal')).toBeVisible();
  expect(state.unexpected).toEqual([]);
});

test('closing index and stock details cancels pending reads and stays closed', async ({ page }) => {
  const state = await mockBackend(page, { holdDetails: true });
  await login(page);
  await expect(page.locator('#dashboard-publication-status')).toBeVisible();
  for (const type of ['index', 'stock']) {
    if (type === 'stock') await page.locator('[data-research-nav]').click();
    await page.locator(`#${type}-body tr`).first().click();
    await expect(page.locator('#detail-modal')).toBeVisible();
    await expect.poll(() => state.detailGates.length).toBe(1);
    const aborted=page.waitForEvent('requestfailed',r=>r.url().includes('/dashboard-api/asset/')&&r.url().includes('section=history'));
    await page.locator('#stock-back:visible, #detail-modal [data-close="detail-modal"]:visible').click();
    await expect(page.locator('#detail-modal')).not.toBeVisible();
    await aborted;
    state.detailGates.shift()();
    await page.waitForTimeout(50);
    await expect(page.locator('#detail-modal')).not.toBeVisible();
  }
  expect(state.unexpected).toEqual([]);
});

test('shows cloud PE history when the current trading day has no PE', async ({ page }) => {
  const staleAsset = {...assets[0], trade_date: '2026-10-10', pe: null, pe_percentile: null, valuation_status: '估值数据缺失'};
  const state = await mockBackend(page, {
    customAssets: [staleAsset, assets[1]],
    customPeHistory: [
      {trade_date: '2026-09-20', pe: 11, pe_percentile: 35},
      {trade_date: '2026-10-08', pe: 12, pe_percentile: 40}
    ],
    customDetailHistory: [
      {trade_date: '2026-10-08', close: 4090, pe: 12, pe_percentile: 40},
      {trade_date: '2026-10-09', close: 4095, pe: null, pe_percentile: null},
      {trade_date: '2026-10-10', close: 4100, pe: null, pe_percentile: null}
    ]
  });
  await login(page);
  await expect(page.locator('#dashboard-publication-status')).toBeVisible();
  await page.locator('#index-body tr').click();
  await expect(page.locator('#detail-content')).toContainText('2026-10-08 · 最近 PE 12.00');
  await expect(page.locator('#detail-content')).toContainText('PE 尚未更新至行情日');
  await expect(page.locator('#detail-content')).toContainText('PE历史覆盖信息未取得');
  await page.locator('[data-range="3"]').first().click();
  await expect(page.locator('#detail-content')).toContainText('2026-10-08 · 最近 PE 12.00');
  expect(state.unexpected).toEqual([]);
});

test('shows login rejection and API failure without claiming published data', async ({ page }) => {
  const state = await mockBackend(page, { badLogin: true });
  await login(page);
  await expect(page.locator('#auth-error')).toContainText('测试账号无效');
  await expect(page.locator('#auth-gate')).toBeVisible();
  state.badLogin = false;
  state.overviewStatus = 503;
  await page.locator('#auth-submit').click();
  await expect(page.locator('#dashboard-source')).toContainText('最新数据加载失败');
  expect(state.writes).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test('shows missing catalogue as an error instead of a valid version', async ({ page }) => {
  const state = await mockBackend(page, { incompleteCatalog: true });
  await login(page);
  await expect(page.locator('#dashboard-source')).toContainText('资产清单不完整');
  await expect(page.locator('#dashboard-source')).toHaveClass(/error/);
  expect(state.writes).toEqual([]);
});

test('shows network failure without switching to a published source', async ({ page }) => {
  const state = await mockBackend(page, { overviewNetworkError: true });
  await login(page);
  await expect(page.locator('#dashboard-source')).toContainText('最新数据加载失败');
  await expect(page.locator('#dashboard-source')).toHaveClass(/error/);
  expect(state.writes).toEqual([]);
  expect(state.unexpected).toEqual([]);
});

test('saves test configuration, rereads it after refresh, and surfaces save failures', async ({ page }) => {
  const state = await mockBackend(page);
  await login(page);
  await expect(page.locator('#dashboard-publication-status')).toBeVisible();
  await page.locator('[data-edit="target"]').click();
  await expect(page.locator('#edit-modal')).toBeVisible();
  await page.locator('[data-edit-index="0"]').fill('21');
  await page.locator('[data-edit-index="5"]').fill('4');
  await page.locator('#save-edit').click();
  await expect(page.locator('#edit-modal')).not.toBeVisible();
  expect(state.writes).toHaveLength(1);
  expect(state.writes[0].allocation_type).toBe('target_ratio');
  expect(state.writes[0].values[0].value).toBe(21);
  await page.reload();
  await expect(page.locator('#dashboard-publication-status')).toBeVisible();
  await page.locator('[data-edit="target"]').click();
  await expect(page.locator('[data-edit-index="0"]')).toHaveValue('21');
  await page.locator('#edit-modal [data-close="edit-modal"]').last().click();
  state.saveStatus = 500;
  await page.locator('[data-edit="target"]').click();
  await page.locator('#save-edit').click();
  await expect(page.locator('#edit-error')).toContainText('保存失败');
  await expect(page.locator('#edit-modal')).toBeVisible();
  expect(state.unexpected).toEqual([]);
});

test('keeps missing production allocation and style score visibly unavailable', async ({ page }) => {
  const state = await mockBackend(page, {
    allocation: null,
    styleCompass: [{ left: { name: '红利低波' }, right: { name: '创业板100' },
      score: null, direction: '数据不足', recommendation: '数据不足',
      recommendation_reason: '比较组历史不足' }]
  });
  await login(page);
  await expect(page.locator('#dashboard-publication-status')).toBeVisible();
  await expect(page.locator('#target-stack')).toContainText('未配置');
  await expect(page.locator('[data-allocation-target-date]')).toHaveText('-');
  await expect(page.locator('#target-stack .stack-seg')).toHaveCount(0);
  await expect(page.locator('#compass-grid .score-value').first()).toHaveText('—');
  await expect(page.locator('#compass-grid .score-dot')).toHaveCount(0);
  await page.locator('[data-edit="target"]').click();
  await expect(page.locator('[data-edit-index="0"]')).toHaveValue('');
  expect(state.unexpected).toEqual([]);
});

test('shows published dividend gaps without inventing a zero yield', async ({ page }) => {
  const issue = '分红来源尚未完成近期核验 <em>待确认</em>';
  await mockBackend(page, { customAssets: [assets[0], {
    ...assets[1], dividend_yield: null, last_year_dividend: null,
    implemented_dividend_per_share: null, approved_dividend_per_share: null,
    dividend_yield_status: '数据不足', dividend_yield_issue: issue
  }] });
  await login(page);
  await page.locator('[data-research-nav]').click();
  const row = page.locator('#stock-body tr');
  await expect(row.getByTitle(issue).first()).toHaveText('—');
  await expect(row).not.toContainText('0.00%');
  await row.click();
  await page.locator('.modal-tab[data-pane="price"]').click();

  await expect(page.locator('#detail-modal .metric-card').filter({ hasText: '股息率' }).locator('b')).toHaveText('—');
  const dividend=page.locator('[popovertarget="stock-detail-dividend"]');
  await expect(dividend).toHaveText('—');
  await dividend.click();
  await expect(page.locator('#stock-detail-dividend:popover-open dd')).toHaveText(['—','—']);
  await expect(page.locator('#stock-detail-dividend')).toContainText(issue);
  await expect(page.locator('#stock-detail-dividend em')).toHaveCount(0);
});

test('renders published quarterly figures, switches metrics, and shows source labels', async ({ page }) => {
  const cell = (value, period, minus = null) => ({
    value, status: '已核验', basis: 'single_quarter',
    source: { report_period: period, source: '巨潮资讯', announcement_date: '2026-10-28' },
    minus_source: minus && { report_period: minus, source: '巨潮资讯', announcement_date: '2026-08-20' }
  });
  const missing = { value: null, status: '未披露' };
  const metric = (label, amount = 100000000) => ({
    label, unit: 'CNY', years: [
      { quarters: [cell(amount, '2025-03-31'), cell(amount, '2025-06-30', '2025-03-31'), missing, missing],
        year_value: amount * 2, year_status: '已核验', year_quarter: 2, comparison: missing },
      { quarters: [cell(amount, '2026-03-31'), cell(-amount, '2026-06-30', '2026-03-31'), missing, missing],
        year_value: 0, year_status: '已核验', year_quarter: 2, comparison: { value: -100, status: '已计算' } }
    ]
  });
  const quarterly = {
    status: '已计算', years: [2025, 2026],
    metrics: {
      net_profit: metric('归母净利润'), deducted_net_profit: metric('扣非归母净利润'),
      revenue: metric('营业总收入'), operating_cashflow: metric('经营现金流净额'),
      roe: { ...metric('加权平均ROE'), unit: 'percent' },
      asset_liability_ratio: { ...metric('资产负债率'), unit: 'percent' }
    },
    dividends: {
      '2025': { per_share: 0.5, unimplemented: true, payout_ratio: 50, status: '已核验' },
      '2026': { per_share: null, payout_ratio: null, status: '待核对' }
    },
    top: {
      report_period: '2026Q2', announcement_date: '2026-08-20',
      dividend_year: 2026, payout_year: 2025,
      dividend: { implemented_per_share: null, approved_per_share: null, status: '待核对' },
      payout: { payout_ratio: 50, status: '已核验' },
      summary: Object.fromEntries(['net_profit', 'deducted_net_profit', 'revenue'].map(key =>
        [key, { value: 0, comparison: { value: -100, status: '已计算' } }]))
    }
  };
  quarterly.metrics.asset_liability_ratio.years[0].quarters[3] = {
    value:null, status:'数据不足', reason:'指标数据缺失'
  };
  quarterly.metrics.net_profit.years[1].quarters[1].value = -5000000;
  quarterly.metrics.revenue.years[1].quarters[1].value = 100000000;
  const state = await mockBackend(page, { detailQuarterly: quarterly, holdDetails: true });
  await login(page);
  await page.locator('[data-research-nav]').click();
  await page.locator('#stock-body tr').click();
  await page.waitForFunction(() => window.__trendDashboardRuntime.fundamentalDetails.size > 0);
  await page.locator('.modal-tab[data-pane="quarter"]').click();
  await expect(page.locator('#pane-quarter')).toContainText('2025报告年度');
  await expect(page.locator('#quarter-content')).toContainText('含已批准未实施');
  await expect(page.locator('#quarter-content .quarter-bar.quarter-negative')).toHaveCount(1);
  await expect(page.locator('.quarter-matrix tbody tr').filter({hasText:'全年／已披露累计'}).locator('td').first()).toHaveCSS('font-weight', '700');
  await expect(page.locator('.quarter-matrix tbody tr').filter({hasText:'Q4'}).locator('td').last()).toHaveText('-');
  await expect(page.locator('.quarter-matrix tbody')).not.toContainText('亿元');
  await page.locator('#quarter-content [data-quarter-tip]').first().hover();
  await expect(page.locator('#quarter-tooltip')).toBeVisible();
  await expect(page.locator('#quarter-tooltip')).toContainText('本期依据：2025-03-31 · 巨潮资讯');
  const tooltipOnTop = await page.locator('#quarter-tooltip').evaluate(tip => tip.parentElement===document.body);
  expect(tooltipOnTop).toBe(true);
  const chartSpacing = () => page.locator('.quarter-bar-chart').evaluate(chart => {
    const box = selector => chart.querySelector(selector).getBoundingClientRect();
    const zero = box('.quarter-zero-line').top;
    const negative = chart.querySelector('.quarter-bar.quarter-negative')?.getBoundingClientRect();
    return {
      yearGap: box('.quarter-year > span').top - zero,
      positiveEnd: box('.quarter-bar:not(.quarter-negative)').bottom - zero,
      negativeStart: negative ? negative.top - zero : null,
      negativeHeight: negative?.height ?? 0,
    };
  });
  const mixed = await chartSpacing();
  expect(mixed.positiveEnd).toBeCloseTo(0);
  expect(mixed.negativeStart).toBeCloseTo(0);
  expect(mixed.negativeHeight).toBeGreaterThan(0);
  expect(mixed.yearGap - mixed.negativeHeight).toBeLessThanOrEqual(10);
  await page.locator('[data-quarter-metric="revenue"]').click();
  const positive = await chartSpacing();
  expect(positive.negativeStart).toBeNull();
  expect(positive.yearGap).toBeLessThanOrEqual(10);
  await page.locator('[data-quarter-metric="asset_liability_ratio"]').click();
  await expect(page.locator('#quarter-content .quarter-line-chart')).toBeVisible();
  const missingRatio = page.locator('.quarter-matrix tbody tr').filter({hasText:'年末资产负债率'}).locator('.quarter-missing').first();
  await expect(missingRatio).toHaveText('数据不足');
  await expect(missingRatio).toHaveAttribute('title','指标数据缺失');
  await page.locator('.quarter-line-chart circle').first().hover();
  await expect(page.locator('#quarter-tooltip')).toBeVisible();
  await expect.poll(() => state.detailGates.length).toBe(1);
  state.detailGates.shift()();
  await page.waitForFunction(() => window.__trendDashboardRuntime.histories.has('600900'));
  await expect(page.locator('#pane-quarter')).toBeVisible();
  await expect(page.locator('[data-quarter-metric="asset_liability_ratio"]')).toHaveClass(/active/);
  await page.locator('#stock-back:visible, #detail-modal [data-close="detail-modal"]:visible').click();
  await page.evaluate(() => window.dispatchEvent(new Event('trend-dashboard-authenticated')));
  await expect(page.locator('#stock-research')).toBeVisible();
  await page.locator('#stock-body tr').click();
  await page.locator('.modal-tab[data-pane="quarter"]').click();
  await expect(page.locator('#pane-quarter')).toContainText('2025报告年度');
  expect(state.unexpected).toEqual([]);
});

test('adapting one assessment does not alter a shared industry template', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/');
  const [adapted, untouched] = await page.evaluate(() => [
    profileFor({ template: 'utility', dividendSafety: '稳健', fund: '稳健',
      assessment: { report_period: '2026Q2', fundamental_status: '个股评估', evidence: ['个股证据'] } }),
    profileFor({ template: 'utility', dividendSafety: '稳健', fund: '稳健', assessment: {} })
  ]);
  expect(adapted.summary).toBe('个股评估');
  expect(untouched.summary).not.toBe('个股评估');
  expect(untouched.evidence).not.toContain('个股证据');
});

test('renders API text as text instead of executable markup', async ({ page }) => {
  const injected = '<img src=x onerror="window.__injected=true">';
  const state = await mockBackend(page, { customAssets: [
    { ...assets[0], name: injected }, assets[1]
  ] });
  await login(page);
  await expect(page.locator('#index-body')).toContainText(injected);
  await expect(page.locator('#index-body img')).toHaveCount(0);
  expect(await page.evaluate(() => window.__injected || false)).toBe(false);
  expect(state.unexpected).toEqual([]);
});

test('data rules show real metadata only once and disclose all details together', async ({page}) => {
  const state=await mockBackend(page, {
    runtime:{checked_at:'2026-10-10T11:00:00Z'},
    publication:{label:'行情延迟',tone:'warn',markets:[{label:'A股',date:'2026-10-09',flags:['休市','数据延迟']}],details:[{kind:'行情延迟',text:'沪深300行情延迟，实际日期2026-10-08，原因：来源未更新。'}]}
  });
  await login(page);
  const host=page.locator('#dashboard-publication-status'), details=page.locator('#publication-details');
  await expect(page.locator('.topmeta')).not.toContainText('发布于');
  await expect(page.locator('.topmeta')).not.toContainText('local-fixed');
  await expect(host.locator('[data-publication-time]')).toHaveText('2026-10-10 18:00:00');
  await expect(host.locator('[data-publication-checked]')).toHaveText('2026-10-10 19:00:00');
  await expect(details).toBeHidden();
  await host.getByRole('button',{name:'展开明细'}).click();
  await expect(details).toBeVisible();await expect(details).toContainText('来源未更新');
  await expect(details).toContainText('统计规则说明');await expect(details.locator('.market-flag')).toHaveCount(2);
  expect(await details.locator('.market-delay').evaluate(e=>getComputedStyle(e).backgroundColor)).toBe('rgb(255, 242, 217)');
  await host.getByRole('button',{name:'收起明细'}).click();await expect(details).toBeHidden();
  await expect(host).not.toContainText('2项资产');expect(state.writes).toEqual([]);
});

test('status polling preserves disclosure and known metadata on failure then recovers', async({page})=>{
  await page.clock.install();
  const state=await mockBackend(page,{runtime:{checked_at:'2026-10-10T11:00:00Z'},publication:{label:'行情延迟',tone:'warn',markets:[{label:'A股',date:'2026-10-09',flags:['数据延迟']}],details:[]}});
  await login(page);await page.getByRole('button',{name:'展开明细'}).click();
  state.statusFailure=true;await page.clock.runFor(16000);
  const host=page.locator('#dashboard-publication-status');
  await expect(host.locator('.publication-status')).toHaveText('运行状态未知');
  await expect(page.locator('#publication-details')).toBeVisible();
  await expect(host.locator('[data-publication-checked]')).toHaveText('2026-10-10 19:00:00');
  await expect(host).toContainText('2026-10-09');
  state.statusFailure=false;state.publication={label:'数据正常',tone:'good',markets:[{label:'A股',date:'2026-10-10',flags:[]}],details:[]};
  await page.clock.runFor(15000);await expect(host.locator('.publication-status')).toHaveText('数据正常');
  await expect(page.locator('#publication-details')).toBeVisible();
  await page.locator('#dashboard-logout').click();await expect(host).toBeHidden();
});

test('late status response cannot replace a signed-out view',async({page})=>{
  await page.clock.install();let release;const gate=new Promise(resolve=>release=resolve);
  const state=await mockBackend(page,{statusGate:gate});await login(page);
  await expect(page.locator('#dashboard-publication-status')).toBeVisible();
  await page.clock.runFor(16000);
  await expect.poll(()=>state.requests.filter(r=>r.includes('/data-status')).length).toBe(1);
  await page.locator('#dashboard-logout').click();release();
  await expect(page.locator('#dashboard-publication-status')).toBeHidden();
  await expect(page.locator('#auth-gate')).toBeVisible();
});

test('status requests coalesce while busy and queued refresh suppresses stale response',async({page})=>{
  await page.clock.install();let release;const gate=new Promise(resolve=>release=resolve);let polls=0;
  await mockBackend(page,{statusHandler:async route=>{
    const old=++polls===1;if(old)await gate;
    return json(route,{version:'local-fixed-version-1',generated_at:'2026-10-10T10:00:00Z',publication:{label:old?'发布失败':'数据正常',tone:old?'error':'good',markets:[],details:[]}});
  }});
  await login(page);await expect(page.locator('#dashboard-publication-status')).toBeVisible();await page.clock.runFor(16000);await expect.poll(()=>polls).toBe(1);
  await page.clock.runFor(15000);expect(polls).toBe(1);await page.evaluate(()=>{for(let i=0;i<20;i++)window.dispatchEvent(new Event('trend-dashboard-main-visible'));});expect(polls).toBe(1);
  await expect(page.locator('.publication-status')).not.toHaveText('发布失败');
  const response=page.waitForResponse(r=>r.url().includes('/data-status'));release();await response;await page.clock.runFor(20);await expect.poll(()=>polls).toBe(2);
  await expect(page.locator('.publication-status')).toHaveText('数据正常');
});

test('empty records and long exception text remain safe and readable on a narrow screen',async({page})=>{
  const unsafe='<img src=x onerror=window.__statusInjected=true>';
  await mockBackend(page,{publication:{label:'运行状态未知',tone:'muted',markets:[{label:'A股',date:null,flags:[]}],details:[{kind:'运行状态未知',text:unsafe+'；'+('来源暂时不可用。'.repeat(12))}]}});
  await login(page);
  const host=page.locator('#dashboard-publication-status');
  await expect(host.locator('[data-publication-checked]')).toHaveText('暂无记录');
  await page.getByRole('button',{name:'展开明细'}).click();
  await expect(host.locator('.publication-exceptions img')).toHaveCount(0);
  expect(await page.evaluate(()=>window.__statusInjected || false)).toBe(false);
  await expect(host.locator('.market-date time')).toHaveText('—');
  await page.screenshot({path:'/tmp/trend-data-rules-desktop.png'});
  await page.setViewportSize({width:390,height:844});
  expect(await host.evaluate(e=>e.scrollWidth<=e.clientWidth+1)).toBe(true);
  await expect(host.getByRole('button',{name:'收起明细'})).toBeVisible();
  await page.screenshot({path:'/tmp/trend-data-rules-narrow.png'});
});

test('redraws chart after changing its time range without JavaScript errors', async ({page}) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await mockBackend(page);
  await login(page);
  await page.locator('[data-research-nav]').click();
  await page.locator('#stock-body tr').click();
  await page.locator('.modal-tab[data-pane="price"]').click();

  await page.waitForFunction(() => window.__trendDashboardRuntime.historyRanges.get('600900') === '1y');
  await page.locator('[data-range="60"]').click();
  await page.waitForFunction(() => window.__trendDashboardRuntime.historyRanges.get('600900') === '5y');
  await page.locator('#price-chart').scrollIntoViewIfNeeded();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.locator('#price-chart').hover();
  await expect(page.locator('#dashboard-chart-tooltip')).toContainText(/13[0-2]\.00/);
  expect(errors).toEqual([]);
});

test('stock list follows the compact field contract and latest report never falls back to annual assessment', async ({page}) => {
  const stock = {...assets[1], latest_financial_report_period:'2026-09-30', return_3y:0.35, price_return_3y:0.99, total_return_3y:1.2};
  await mockBackend(page,{customAssets:[assets[0],stock,{...stock,symbol:'600001',name:'测试异常',investment_advice:'暂停关注',fundamental_status:'稳健'}, {...stock,symbol:'600002',name:'基本面缺数',fundamental_status:'数据不足'}],detailAssessment:{report_period:'2025-12-31'}});
  await login(page);await page.locator('[data-research-nav]').click();
  await expect(page.locator('#stock-view thead th')).toHaveCount(19);
  await expect(page.locator('#stock-body tr').first().locator('td').nth(17)).toHaveText('+35.00%');
  await expect(page.locator('#stock-body tr').first().locator('td').last()).toHaveText('2026Q3');
  await page.setViewportSize({width:390,height:1000});
  const identity = await page.locator('#stock-view .table-scroll').evaluate(wrapper => {
    const name = wrapper.querySelector('#stock-body .asset-cell');
    const before = name.getBoundingClientRect().left;
    wrapper.scrollLeft = wrapper.scrollWidth;
    return {delta:name.getBoundingClientRect().left-before,scroll:wrapper.scrollLeft};
  });
  expect(identity.scroll).toBeGreaterThan(0);
  expect(identity.delta).toBeCloseTo(0);
  await page.setViewportSize({width:1440,height:1000});
  await page.locator('.sq-anomaly').click();
  await expect(page.locator('#stock-body tr')).toHaveCount(1);await expect(page.locator('#stock-body tr')).toContainText('测试异常');
  await page.locator('.sq-anomaly').click();await page.locator('#stock-search').fill('长江');
  await page.locator('#stock-body tr').click();
  await expect(page.locator('.stock-common > .metric-card')).toHaveCount(6);
  await expect(page.locator('#stock-body tr').first().locator('td').last()).toContainText('2026Q3');
  await expect.poll(()=>page.evaluate(()=>stocks[detailIndex].assessment?.report_period)).toBe('2025-12-31');
  await expect(page.locator('#stock-body tr').first().locator('td').last()).toContainText('2026Q3');
  await expect(page.locator('#detail-position')).toHaveText('1 / 1');
  await expect(page.locator('#next-detail')).toBeDisabled();
});

test('index related fields share one row and chart controls reset after close', async ({page}) => {
  await page.setViewportSize({width:1280,height:900});
  await mockBackend(page,{customAssets:[{...assets[0],ma120:4000,ma200:3900,ma120_slope_20d:0.0092,ma200_slope_40d:0.0283},assets[1]]});
  await login(page);await expect(page.locator('#index-body tr')).toHaveCount(1);await page.locator('#index-body tr').click();
  await expect(page.locator('.index-overview > .metric-card')).toHaveCount(9);
  for (const label of ['PE百分位','MA120','MA200']) {
    const card=page.locator('.index-overview > .metric-card').filter({has:page.locator('small').filter({hasText:new RegExp('^'+label+'$')})});
    const parts=await card.locator('.detail-value-row').evaluate(row=>[...row.children].map(el=>({y:el.getBoundingClientRect().y,h:el.getBoundingClientRect().height})));
    expect(parts).toHaveLength(2);expect(Math.abs(parts[0].y+parts[0].h/2-parts[1].y-parts[1].h/2)).toBeLessThan(3);
  }
  await page.locator('[data-ma="ma120"]').click();await page.locator('[data-ma="ma200"]').click();await page.locator('[data-trend-band="long"]').click();
  await expect(page.locator('[data-ma][aria-pressed="true"]')).toHaveCount(0);
  await expect(page.locator('[data-trend-band][aria-pressed="true"]')).toHaveCount(0);
  await page.locator('#stock-back:visible, #detail-modal [data-close="detail-modal"]:visible').click();await page.locator('#index-body tr').click();
  await expect(page.locator('[data-range="12"]')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('[data-ma="ma120"]')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('[data-trend-band="long"]')).toHaveAttribute('aria-pressed','true');
  await page.screenshot({path:'/tmp/implemented-index-detail.png'});
});

test('stock page keeps tabs visible and scopes trend cards to price pane', async ({page}) => {
  await page.setViewportSize({width:1280,height:900});await mockBackend(page);await login(page);
  await page.locator('[data-research-nav]').click();await page.locator('#stock-body tr').click();
  await page.locator('.modal-tab[data-pane="price"]').click();

  await expect(page.locator('#history-count')).toContainText('已加载 3 条');
  const legends=await page.locator('.detail-legends').evaluate(el=>[...el.children].map(child=>child.getBoundingClientRect().y));
  expect(Math.abs(legends[0]-legends[1])).toBeLessThan(10);
  await page.screenshot({path:'/tmp/implemented-stock-detail.png'});
  await page.setViewportSize({width:390,height:680});
  await page.evaluate(()=>window.scrollTo(0,300));
  await expect(page.locator('.modal-tabs')).toBeVisible();
  for (const pane of ['annual','quarter','source','price']) {
    await page.locator(`[data-pane="${pane}"]`).click();
    await expect(page.locator('#detail-modal .modal-pane:visible')).toHaveCount(1);
    await expect(page.locator(`#pane-${pane}`)).toBeVisible();
    if (pane !== 'price') await expect(page.locator('.stock-overview')).toBeHidden();
  }
  await expect(page.locator('#stock-back:visible, #detail-modal [data-close="detail-modal"]:visible')).toBeVisible();
  expect(await page.locator('.detail-scroll').evaluate(el=>el.clientHeight)).toBeGreaterThan(100);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('delayed stock keeps independent financial fields and shows a reason beside missing prices', async ({page}) => {
  await mockBackend(page,{customAssets:[assets[0],{...assets[1],data_status:'delayed',data_issue:'应有 2026-10-10，来源最新 2026-10-09',last_valid_trade_date:'2026-10-09', latest_financial_report_period:'2026-09-30'}]});
  await login(page);await page.locator('[data-research-nav]').click();await page.locator('#stock-body tr').click();
  await page.locator('.modal-tab[data-pane="price"]').click();

  await expect(page.locator('.stock-market')).toContainText('—');
  await expect(page.locator('.stock-date')).toContainText('2026-10-09');
  await expect(page.locator('.detail-warning')).toContainText('应有 2026-10-10');
  await expect(page.locator('#stock-body tr').first().locator('td').last()).toContainText('2026Q3');
  await expect(page.locator('.stock-common .metric-card').filter({hasText:'股息率'}).locator('b')).toHaveText('—');
});

test('history basis changes give a usable refresh action while fundamentals stay available', async ({page}) => {
  const state=await mockBackend(page,{historyHandler:route=>json(route,{error:'history_basis_changed'},409)});
  await login(page);await page.locator('[data-research-nav]').click();await page.locator('#stock-body tr').click();
  await expect(page.locator('#history-count')).toContainText('历史价格口径已更新');
  await expect(page.locator('[data-detail-retry="history"]')).toHaveText('刷新看板');
  await page.locator('[data-pane="source"]').click();await expect(page.locator('#pane-source')).toContainText('2026Q2');
  state.historyHandler=route=>json(route,{history:[{trade_date:'2026-10-09',close:30},{trade_date:'2026-10-10',close:31}],pe_history:[]});
  await page.locator('[data-pane="price"]').click();await page.locator('[data-detail-retry="history"]').click();
  await expect(page.locator('#history-count')).toContainText('已加载 2 条');
  expect(state.unexpected).toEqual([]);
});

test('late failure from the old range does not replace the newly loaded chart', async ({page}) => {
  let release;const oldResponse=new Promise(resolve=>{release=resolve;});
  await mockBackend(page,{historyHandler:async(route,url)=>{
    if (url.searchParams.get('range')==='1y') {await oldResponse;return json(route,{error:'old_range_failed'},500);}
    return json(route,{history:[{trade_date:'2026-10-09',close:30},{trade_date:'2026-10-10',close:31}],pe_history:[]});
  }});
  await login(page);await page.locator('[data-research-nav]').click();await expect(page.locator('#stock-body tr')).toHaveCount(1);await page.locator('#stock-body tr').click();
  await page.locator('.modal-tab[data-pane="price"]').click();

  await expect(page.locator('#history-count')).toContainText('正在加载');await page.locator('[data-range="60"]').click();
  await expect(page.locator('#history-count')).toContainText('已加载 2 条');
  const failed=page.waitForResponse(response=>response.url().includes('range=1y')&&response.status()===500);release();await failed;
  await expect(page.locator('#history-count')).toContainText('已加载 2 条');
  await expect(page.locator('[data-detail-retry="history"]')).toHaveCount(0);
});

test('stock navigation follows the visible sorted list and preserves chart choices', async ({page}) => {
  await mockBackend(page,{customAssets:[assets[0],assets[1],{...assets[1],symbol:'600001',name:'测试上涨',daily_return:0.03},{...assets[1],symbol:'600002',name:'测试下跌',daily_return:-0.02}]});
  await login(page);await page.locator('[data-research-nav]').click();await expect(page.locator('#stock-body tr')).toHaveCount(3);
  await page.locator('[data-stock-sort="day"]').click();
  const first=await page.locator('#stock-body tr').first().locator('td b').innerText();
  const second=await page.locator('#stock-body tr').nth(1).locator('td b').innerText();
  await page.locator('#stock-body tr').first().click();await expect(page.locator('#detail-title')).toContainText(first);
  await page.locator('.modal-tab[data-pane="price"]').click();

  await page.locator('[data-range="36"]').click();await page.locator('[data-ma="ma60"]').click();await page.locator('[data-trend-band="short"]').click();
  await page.locator('#next-detail').click();await expect(page.locator('#detail-title')).toContainText(second);
  await expect(page.locator('#detail-position')).toHaveText('2 / 3');
  await expect(page.locator('[data-range="36"]')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('[data-ma="ma60"]')).toHaveAttribute('aria-pressed','true');
  await expect(page.locator('[data-trend-band="short"]')).toHaveAttribute('aria-pressed','true');
});


test('allocation has one heading, footer actions, independent dates and all numeric sorts',async({page})=>{
 const packet=fixedAllocation();
 packet.rows.forEach((row,index)=>{row.deviation=[-8,6.5,4.5,-2,0.5,-1.5][index];row.theoretical_adjustment_amount=[80000,-65000,-45000,20000,-5000,15000][index];row.actual_amount=[170000,265000,245000,180000,55000,85000][index];});
 const state=await mockBackend(page,{allocation:packet});await login(page);
 const section=page.locator('#allocation-section');
 await expect(section.locator('h2')).toHaveText('资产配置');await expect(section.locator('h3')).toHaveCount(0);
 await expect(section).not.toContainText('先看组合结构');
 await expect(page.locator('[data-allocation-target-date]')).toHaveText('2026-10-09');await expect(page.locator('[data-allocation-actual-date]')).toHaveText('2026-10-10');
 await expect(section.locator('.allocation-actions #toggle-allocation')).toBeVisible();await expect(section.locator('.allocation-actions [data-edit]')).toHaveCount(2);
 await page.locator('#toggle-allocation').click();await expect(page.locator('#allocation-table-wrap th')).toHaveCount(8);
 await expect(page.locator('#allocation-body td:first-child')).toHaveText(categories);
 for(const [key,col] of [['target',1],['actual',2],['deviation',3],['adjust',5],['amount',7]]){
  for(const direction of ['desc','asc']){
   await page.locator(`[data-allocation-sort="${key}"]`).click();
   const values=await page.locator('#allocation-body tr').evaluateAll((rows,col)=>rows.map(row=>Number(row.children[col].textContent.replace(/[^0-9.\-]/g,''))),col);
   expect(values).toEqual([...values].sort((a,b)=>direction==='desc'?b-a:a-b));
  }
 }
 expect(state.unexpected).toEqual([]);
});

test('allocation validation prevents requests and failed retry preserves both values and dates',async({page})=>{
 const state=await mockBackend(page,{saveStatus:500});await login(page);await page.locator('[data-edit="target"]').click();
 const first=page.locator('[data-edit-index="0"]');
 await first.fill('');await page.locator('#save-edit').click();await expect(first).toHaveAttribute('aria-invalid','true');await expect(page.locator('#edit-error')).toContainText('请完整填写');
 for(const value of ['-1','101','20.01']){await first.fill(value);await page.locator('#save-edit').click();await expect(page.locator('#edit-error')).toContainText('最多1位小数');}
 await first.fill('21');await page.locator('#save-edit').click();await expect(page.locator('#edit-error')).toContainText('当前合计为101.0%');expect(state.writes).toHaveLength(0);
 await page.locator('[data-edit-index="5"]').fill('4');await page.locator('#save-edit').click();await expect(page.locator('#edit-error')).toContainText('保存失败');await expect(first).toHaveValue('21');await expect(page.locator('[data-allocation-target-date]')).toHaveText('2026-10-09');
 state.saveStatus=0;await page.locator('#save-edit').click();await expect(page.locator('#edit-modal')).not.toBeVisible();
 await expect(page.locator('#allocation-toast')).toHaveText('目标比例保存成功。');await expect(page.locator('.allocation #allocation-toast')).toHaveCount(0);
 expect(await page.locator('#allocation-toast').evaluate(el=>getComputedStyle(el).position)).toBe('fixed');
 await expect(page.locator('#allocation-toast')).not.toBeVisible({timeout:4500});
 await page.locator('[data-edit="target"]').click();await expect(first).toHaveValue('21');await first.fill('25');await page.locator('#edit-modal [data-close="edit-modal"]').last().click();
 await page.locator('[data-edit="target"]').click();await expect(first).toHaveValue('21');expect(state.writes).toHaveLength(2);
});

test('partial allocation shows only available data and never prefills the other side from mock',async({page})=>{
 const partial=fixedAllocation();partial.actual_data_date=null;partial.rows=partial.rows.map(row=>({...row,actual_amount:null,actual_ratio:null,deviation:null,deviation_state:null,theoretical_adjustment_amount:null,target_amount:null}));
 const state=await mockBackend(page,{allocation:partial});await login(page);await expect(page.locator('#target-stack .stack-seg')).toHaveCount(6);await expect(page.locator('#actual-stack')).toHaveText('未配置');await expect(page.locator('[data-allocation-actual-date]')).toHaveText('-');
 await page.locator('[data-edit="actual"]').click();await expect(page.locator('[data-edit-index="0"]')).toHaveValue('');
 for(let i=0;i<6;i++)await page.locator(`[data-edit-index="${i}"]`).fill('0');
 await page.locator('#save-edit').click();await expect(page.locator('#edit-error')).toContainText('至少一个类别');
 await page.locator('[data-edit-index="0"]').fill('1.001');await page.locator('#save-edit').click();await expect(page.locator('#edit-error')).toContainText('最多2位小数');expect(state.writes).toHaveLength(0);
 await page.locator('#edit-modal [data-close="edit-modal"]').last().click();
 const actual=fixedAllocation();actual.target_data_date=null;actual.rows=actual.rows.map(row=>({...row,target_ratio:null,deviation:null,deviation_state:null,theoretical_adjustment_amount:null,target_amount:null}));state.allocation=actual;
 await page.reload();await expect(page.locator('#actual-stack .stack-seg')).toHaveCount(6);await expect(page.locator('#target-stack')).toHaveText('未配置');await page.locator('[data-edit="target"]').click();await expect(page.locator('[data-edit-index="0"]')).toHaveValue('');
});

test('allocation displays owner supplied precision and state without recomputing conclusions',async({page})=>{
 const packet=fixedAllocation();packet.rows[0]={...packet.rows[0],deviation:2.04,deviation_state:'关注',target_amount:123456.789,theoretical_adjustment_amount:23456.789,actual_amount:100000.12};
 await mockBackend(page,{allocation:packet});await login(page);await page.locator('#toggle-allocation').click();
 const cells=page.locator('#allocation-body tr').first().locator('td');
 await expect(cells.nth(3)).toHaveText('+2.0pp');await expect(cells.nth(4)).toHaveText('关注');await expect(cells.nth(5)).toHaveText('+23,456.79');await expect(cells.nth(6)).toHaveText('123,456.79');await expect(cells.nth(7)).toHaveText('100,000.12');
 await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

test('actual amount save uses one request and preserves the other configuration during a slow save',async({page})=>{
 let release;const gate=new Promise(resolve=>release=resolve);
 const saved=fixedAllocation();saved.actual_data_date='2026-11-29';saved.rows[0].actual_amount=100000.13;
 const state=await mockBackend(page,{saveGate:gate,savedAllocation:saved});await login(page);await page.locator('[data-edit="actual"]').click();
 await page.locator('[data-edit-index="0"]').fill('100000.13');await page.locator('#edit-date').fill('2026-11-29');await page.locator('#save-edit').click();
 try {
  await expect(page.locator('#save-edit')).toBeDisabled();await expect(page.locator('#edit-modal [data-close="edit-modal"]').last()).toBeDisabled();
  await page.keyboard.press('Escape');await expect(page.locator('#edit-modal')).toBeVisible();expect(state.writes).toHaveLength(1);
 } finally {release();}
 await expect(page.locator('#edit-modal')).not.toBeVisible();await expect(page.locator('#allocation-toast')).toHaveText('实际金额保存成功。');
 expect(state.writes[0].allocation_type).toBe('actual_amount');expect(state.writes[0].values[0].value).toBe(100000.13);
 await expect(page.locator('[data-allocation-target-date]')).toHaveText('2026-10-09');await expect(page.locator('[data-allocation-actual-date]')).toHaveText('2026-11-29');
 await page.locator('[data-edit="actual"]').click();await expect(page.locator('[data-edit-index="0"]')).toHaveValue('100000.13');
});

test('lost save response keeps input and asks for verification without claiming an uncommitted write',async({page})=>{
 const state=await mockBackend(page,{saveNetworkError:true});await login(page);await page.locator('[data-edit="actual"]').click();await page.locator('[data-edit-index="0"]').fill('100000.13');await page.locator('#save-edit').click();
 await expect(page.locator('#edit-error')).toContainText('未收到保存结果，请刷新核对');await expect(page.locator('[data-edit-index="0"]')).toHaveValue('100000.13');await expect(page.locator('#edit-modal')).toBeVisible();expect(state.writes).toHaveLength(1);
});

test('index trend gaps render dashes without hiding advice or inventing valuation',async({page})=>{
 const customAssets=assets.map(asset=>asset.asset_type==='指数'?{...asset,pe:null,pe_percentile:null,valuation_status:'估值数据缺失',investment_advice:'仅持有',overall_status:'数据不足',short_trend:'数据不足',mid_trend:'数据不足',long_trend:'数据不足'}:asset);
 const state=await mockBackend(page,{customAssets});await login(page);
 const cells=page.locator('#index-body tr').first().locator('td');
 for(const index of [6,8,9,10,11])await expect(cells.nth(index)).toHaveText('-');
 await expect(cells.nth(7)).toHaveText('仅持有');
 await page.locator('#index-value .filter-trigger').click();await page.locator('#index-value input[value="数据不足"]').check();await expect(page.locator('#index-body tr')).toHaveCount(1);
 expect(state.unexpected).toEqual([]);
});

async function detailsBackend(page,{v2=false}={}) {
  const sid='11111111-1111-1111-1111-111111111111';
  const stock={security_id:sid,symbol:'sh600900',name:'长江电力',is_active:true,asset_type:'股票'};
  const names=[['revenue','营业收入','CNY'],['net_profit','归母净利润','CNY'],['deducted_net_profit','扣非归母净利润','CNY'],['operating_cashflow','经营现金流','CNY'],['roe','加权净资产收益率','percent'],['asset_liability_ratio','资产负债率','percent']];
  const doc=(id,period,title,type='quarterly_report',category='financial')=>({id,source_document_id:id,...stock,category,period,report_period:period,title,document_type:type,source:'cninfo',document_url:'https://static.cninfo.com.cn/test.pdf',content_hash:'a'.repeat(64),fetched_at:'2026-12-06T01:00:00Z',associated_data:[],normalized_facts:[],evidence_scope:{}});
  const sources=[doc('22222222-2222-2222-2222-222222222222','2026-03-31','2026第一季度报告'),doc('33333333-3333-3333-3333-333333333333','2026-06-30','2026半年度报告','semi_annual_report'),doc('44444444-4444-4444-4444-444444444444','2025-12-31','2025年度报告','annual_report'),doc('55555555-5555-5555-5555-555555555555','2025-12-31','年度分红实施公告','dividend_announcement','dividend')];
  const financial=[];
  for(const [pi,period] of ['2026-03-31','2026-06-30','2025-12-31'].entries()) for(const [mi,[metric,name,unit]] of names.entries()){
    financial.push({...stock,id:`66666666-6666-6666-6666-${String(pi*6+mi).padStart(12,'0')}`,report_period:period,report_year:Number(period.slice(0,4)),metric_code:metric,metric_name:name,value:String((pi+1)*100+mi),unit,period_type:metric==='asset_liability_ratio'?'quarter_end':period.endsWith('12-31')?'annual':'year_to_date',verification_status:mi===0&&pi===0?'candidate':'verified',version:1,is_current:true,source_document_id:sources[pi].id,source:'cninfo',source_title:sources[pi].title,document_url:sources[pi].document_url,content_hash:sources[pi].content_hash,created_at:'2026-12-01T02:00:00Z',verified_at:mi===0?null:'2026-12-01T03:00:00Z'});
  }
  const dividend={...stock,id:'77777777-7777-7777-7777-777777777777',report_period:'2025-12-31',fiscal_year:2025,plan_key:'verified-plan',event_stage:'implemented',cash_dividend_per_share:'0.5',cash_dividend_total:null,amount_status:'verified',total_status:'candidate',verification_status:'candidate',version:1,is_current:true,created_at:'2026-12-01T02:00:00Z',ex_date:'2026-06-10',share_basis_date:'2026-06-09',source_document_id:sources[3].id};
  const annual={...stock,fiscal_year:2025,version:1,ready:true,status:'pending',unresolved:0,positive_plans:1};
  const model={security_id:sid,valid:{financial:true,amount:true,payout:true,market:true},input_hashes:{financial:'fixture',amount:'fixture',payout:'fixture',market:'fixture'},calculation_version:'data-details-test',single_rows:['2026-03-31','2026-06-30'].map((period,i)=>({period,cells:Object.fromEntries(names.map(([metric])=>[metric,{value:metric==='roe'?null:100+i,reason:metric==='roe'?'待补单季值':null,current:true,source:{fact_id:financial.find(f=>f.report_period===period&&f.metric_code===metric).id,fact_version:1}}]))})),annual_rows:[{year:2025,profit_value:'301',profit_id:financial.find(f=>f.report_period==='2025-12-31'&&f.metric_code==='net_profit').id,profit_version:1,implemented_dividend_per_share:.5,approved_dividend_per_share:0,implemented_dividend_status:'已核验',approved_dividend_status:'暂无记录',last_year_dividend:null,dividend_yield:null,payout_ratio:null,dividend_yield_issue:'全年分红事项待确认',payout_issue:'现金总额缺失',quote_day:'2026-12-05'}]};
  const overview=['financial','dividend','market'].map((category,i)=>({...stock,category,state:i===0?'failed':i===1?'paused':'normal',error:i===0?'来源请求超时':i===1?'来源授权失效':null,consecutive_failures:i===2?0:2,database_latest_date:i===2?'2026-12-05':i===1?'2025-12-31':'2026-06-30',last_success_at:'2026-12-01T01:00:00Z',last_attempt_at:'2026-12-06T01:00:00Z',adopted_source:'cninfo',next_retry_at:null}));
  const jobs=[{job_id:'job-old',state:'failed',trigger_type:'retry',requested_at:'2026-12-06T01:00:00Z',started_at:'2026-12-06T01:00:00Z',finished_at:'2026-12-06T01:01:00Z',error:'来源请求超时',result:{source_ids:[sources[1].id],rows_received:0,rows_changed:0}}];
  model.annual_rows.forEach(row=>row.maintenance={...row,quality:{}});
  const data={stocks:[stock],financial,dividends:[dividend],sources,overview,models:[model],annual:[annual],published:null};
  const revisions={catalog_rev:'1:2026-12-08',day:'2026-12-08',publication_version:null,objects:{[sid]:{inputs:{financial:1,amount:1,payout:1,market:1,source:1},generation:'fixture-gen',calculation_version:'fixture',ready:true}}};
  const writes=[];let conflict=false;
  const backend=await mockBackend(page,{dataCacheEnabled:v2,reviewHandler:async(route,url,request)=>{
    const path=url.pathname.replace('/functions/v1/quarterly-review','');
    if(request.method()==='POST'){
      const body=JSON.parse(request.postData());writes.push({path,body});
      if(path==='/financial/save'){
        if(conflict)return json(route,{error:'financial_version_changed'},409);
        const old=data.financial.find(f=>f.id===body.id);
        let item=old;
        if(body.mode==='edit'&&body.value!==old.value){old.is_current=false;item={...old,id:'88888888-8888-8888-8888-'+String(writes.length).padStart(12,'0'),value:body.value,version:old.version+1,is_current:true,created_at:'2026-12-07T01:00:00Z'};data.financial.push(item);}
        Object.assign(item,{verification_status:'verified',evidence_id:body.evidence_id,evidence_title:sources.find(s=>s.id===body.evidence_id)?.title,verified_at:'2026-12-07T01:00:00Z'});
        return json(route,{item});
      }
      if(path==='/dividend/save'){
        if(conflict)return json(route,{error:'dividend_version_changed'},409);
        const old=data.dividends.find(r=>r.id===body.id);old.is_current=false;
        const item={...old,id:'99999999-9999-9999-9999-999999999999',cash_dividend_per_share:body.amount,cash_dividend_total:body.total,amount_status:'verified',total_status:'verified',verification_status:'verified',verified_at:'2026-12-07T01:00:00Z',version:old.version+1,is_current:true};data.dividends.push(item);annual.status='pending';annual.version++;
        return json(route,{id:item.id});
      }
      if(path==='/dividend/annual'){annual.status='complete';return json(route,{});}
      if(path==='/data/retry'){const row=overview.find(r=>r.category===body.category);row.state='running';jobs.unshift({job_id:'job-new',state:'running',trigger_type:'retry',requested_at:'2026-12-07T01:00:00Z',result:{}});return json(route,{job:{job_id:'job-new',state:'queued'}});}
      if(path==='/data/check'){const row=overview.find(r=>r.category===body.category);row.state='ready';row.error='连接恢复，尚未重新获取数据';return json(route,{job:{job_id:'check-new'}});}
      if(path==='/data/recalculate')return json(route,{job:{job_id:'calculation'}});
      return json(route,{});
    }
    if(path==='/data/bundle')throw new Error('Bulk bundle must not be requested');
    if(path==='/data/revisions')return json(route,revisions);
    if(path==='/data/options')return json(route,{...(v2?{catalog_rev:revisions.catalog_rev}:{}),stocks:data.stocks,financial_years:[...new Set(data.financial.map(r=>r.report_year))],dividend_years:[2025],providers:['cninfo'],market_providers:['eastmoney'],published:data.published});
    if(path==='/data/page'||path==='/data/navigation') {
      const p=url.searchParams,tab=p.get('tab'),view=p.get('view'),page=Number(p.get('page')||0),f=Object.fromEntries(p);
      let rows=tab==='financial'?data.financial:tab==='dividend'?(view==='plans'?data.dividends:data.annual):(view==='overview'?data.overview:data.sources);
      rows=rows.filter(r=>(!f.stock||r.security_id===f.stock)&&(!f.year||String(r.report_year||r.fiscal_year)===f.year)&&(!f.year_from||Number(r.report_year||r.fiscal_year)>=Number(f.year_from))&&(!f.year_to||Number(r.report_year||r.fiscal_year)<=Number(f.year_to)));
      if(tab==='financial') {
        rows=rows.filter(r=>view==='metric'?((f.history==='true'||r.is_current)&&(!f.metric||r.metric_code===f.metric)&&(!f.basis||r.period_type===f.basis)&&(!f.status||r.verification_status===f.status)):r.is_current&&(view==='quarter'||r.period_type==='quarter_end'||r.period_type===(r.report_period.endsWith('12-31')?'annual':'year_to_date'))&&(view!=='year'||r.report_period.endsWith('12-31'))&&(view!=='period'||!f.period||r.report_period.endsWith(f.period))&&(view!=='quarter'||!f.quarter||String(Number(r.report_period.slice(5,7))/3)===f.quarter));
        rows.sort((a,b)=>b.report_period.localeCompare(a.report_period)||a.symbol.localeCompare(b.symbol)||names.findIndex(m=>m[0]===a.metric_code)-names.findIndex(m=>m[0]===b.metric_code)||b.version-a.version||a.id.localeCompare(b.id));
        if(path==='/data/navigation') {
          const nav=view==='quarter'?[...new Map(rows.map(r=>[r.security_id+':'+r.report_period,r])).values()].flatMap(r=>names.map(([metric])=>({kind:'calculation',id:r.security_id+':'+r.report_period+':'+metric,security_id:r.security_id,period:r.report_period,metric}))):rows.map(r=>({kind:'financial',id:r.id,current:r.is_current}));
          return json(route,{items:nav});
        }
      } else if(tab==='dividend')rows=rows.filter(r=>view==='plans'?r.is_current&&(!f.stage||r.event_stage===f.stage)&&(!f.status||(r.amount_status==='verified'&&r.total_status==='verified'?'verified':'candidate')===f.status):!f.complete||(r.status==='complete'?'complete':'pending')===f.complete);
      else rows=rows.filter(r=>(!f.category||r.category===f.category)&&(!f.status||(f.status==='attention'?Boolean(r.error||r.consecutive_failures>0||['failed','backoff','ready','paused'].includes(r.state)):r.state===f.status)));
      if(path==='/data/navigation')return json(route,{items:rows.map(r=>tab==='dividend'?{kind:view==='years'?'annual':'dividend',id:view==='years'?r.security_id+':'+r.fiscal_year:r.id}:tab==='market'?{kind:'market',id:sid+':2026-12-05'}:{kind:view==='overview'?'overview':'source',id:view==='overview'?r.security_id+':'+r.category:r.id+':'+r.category})});
      let total=rows.length;
      if(tab==='financial'&&view!=='metric') {
        const keys=[...new Set(rows.map(r=>r.security_id+':'+r.report_period))];total=keys.length;const selected=new Set(keys.slice(page*50,page*50+50));rows=rows.filter(r=>selected.has(r.security_id+':'+r.report_period));
      } else rows=rows.slice(page*50,page*50+50);
      const out={...(v2?{read_schema_version:2,revisions,published:data.published}:{}),financial:[],dividends:[],annual:[],sources:[],overview:[],models:data.models,total,page,page_size:50,items:rows};
      out[tab==='financial'?'financial':tab==='dividend'?(view==='plans'?'dividends':'annual'):view==='overview'?'overview':'sources']=rows;
      return json(route,out);
    }
    if(path==='/data/detail') {
      const p=url.searchParams,kind=p.get('kind'),id=p.get('id');
      const item=kind==='financial'?data.financial.find(r=>r.id===id):kind==='dividend'?data.dividends.find(r=>r.id===id):kind==='annual'?data.annual[0]:{security_id:sid,report_period:p.get('period')};
      const filtered=data.financial.filter(r=>r.is_current&&(!p.get('metric')||r.metric_code===p.get('metric'))).sort((a,b)=>b.report_period.localeCompare(a.report_period)||names.findIndex(m=>m[0]===a.metric_code)-names.findIndex(m=>m[0]===b.metric_code));
      const navigation=kind==='context'?data.models[0].single_rows.flatMap(row=>names.map(([metric])=>({kind:'calculation',id:sid+':'+row.period+':'+metric,security_id:sid,period:row.period,metric}))):filtered.map(r=>({kind:'financial',id:r.id,current:r.is_current}));
      return json(route,{item,history:kind==='financial'?data.financial.filter(r=>r.metric_code===item.metric_code&&r.report_period===item.report_period):data.dividends,sources:data.sources.filter(s=>s.period===(item.report_period||item.fiscal_year+'-12-31')),models:data.models,financial:data.financial,dividends:data.dividends,revisions,published:data.published,navigation:p.get('navigation')==='true'?navigation:null,read_schema_version:2});
    }
    if(path==='/data/context')return json(route,{models:data.models});
    if(path==='/data/dividend'){const item=data.dividends.find(r=>r.id===url.searchParams.get('id'));return json(route,{item,history:data.dividends.filter(r=>r.plan_key===item.plan_key),sources:data.sources.filter(s=>s.period===item.report_period),models:data.models});}
    if(path==='/data/annual-detail'){const item=data.annual.find(r=>String(r.fiscal_year)===url.searchParams.get('period').slice(0,4));return json(route,{item,financial:data.financial,dividends:data.dividends,sources:data.sources.filter(s=>s.period===item.fiscal_year+'-12-31'),models:data.models});}
    if(path==='/data/source-record')return json(route,{item:data.sources.find(s=>s.id===url.searchParams.get('id'))});
    if(path.startsWith('/financial/detail/')){const item=data.financial.find(r=>r.id===path.split('/').pop());return json(route,{item,history:data.financial.filter(r=>r.metric_code===item.metric_code&&r.report_period===item.report_period).sort((a,b)=>b.version-a.version),sources:sources.filter(s=>s.period===item.report_period)});}
    if(path==='/data/source')return json(route,{jobs,overview:data.overview.find(r=>r.category===url.searchParams.get('category')),sources:data.sources,latest_period:'2026-06-30'});
    if(path==='/data/market')return json(route,{items:[{...stock,current:true,calculated_at:'2026-12-06T01:00:00Z',m:{trade_date:'2026-12-05',raw_close:20,open:19.8,high:20.2,low:19.5,close:20,source:'eastmoney',raw_close_source:'tencent',volume:123456,volume_unit:null,signal:{ma20:19,calculation_version:'trend-v2.4.0'}}}],total:1,page:0,page_size:50});
    if(path==='/summary')return json(route,{revision:0,pending_facts:0,pending_publish:0});
    return json(route,{items:[]});
  }});
  return {data,writes,backend,revisions,setConflict:value=>conflict=value,finishSource:()=>{overview[0].state='normal';overview[0].error=null;overview[0].consecutive_failures=0;jobs[0].state='succeeded';jobs[0].finished_at='2026-12-07T01:01:00Z';}};
}
async function openDetails(page){await login(page);await page.locator('[data-dd-page=data]').click();await expect(page.locator('#dd-table tbody tr')).not.toHaveCount(0);}

test('data details has the approved four tabs and dynamic filters with real current records',async({page})=>{
  const state=await detailsBackend(page);await openDetails(page);
  await expect(page.locator('#review-entry')).toHaveCount(0);
  await expect(page.locator('[data-dd-tab]')).toHaveText(['财报数据','分红数据','行情数据','来源与更新']);
  await page.locator('[data-dd-view=metric]').click();
  await selectQuery(page,'metric','revenue');
  await expect(page.locator('#dd-table tbody tr')).toHaveCount(2);
  await page.locator('[data-dd-view=year]').click();
  await expect(page.locator('[data-dd-filter=metric]')).toHaveCount(0);
  await expect(page.locator('#dd-table')).toContainText('暂无符合条件的数据');
  await page.locator('[data-dq-pop=years]').click();await page.locator('[data-dq-range-clear]').click();
  await expect(page.locator('#dd-table tbody tr')).toHaveCount(1);
  await expect(page.locator('#dd-table')).toContainText('归母净利润');
  await page.locator('[data-dd-view=quarter]').click();
  await expect(page.locator('#dd-table')).toContainText('待补单季值');
  expect(state.writes.filter(w=>w.path.includes('save'))).toEqual([]);
});
test('financial edits preserve precision, conflict input, evidence and opened navigation order',async({page})=>{
  const state=await detailsBackend(page);await openDetails(page);
  await page.locator('[data-dd-view=metric]').click();await selectQuery(page,'metric','revenue');
  await page.locator('[data-dd-open^="financial:"]').first().click();
  await page.locator('[data-dd-form=edit]').click();await page.locator('[name=value]').fill('123.12345678901234');
  await expect(page.locator('[data-dd-next]')).toBeDisabled();
  await page.locator('[name=evidence_id]').selectOption(state.data.sources[1].id);
  state.setConflict(true);await page.locator('#dd-save-form [type=submit]').click();
  await expect(page.locator('#dd-form-error')).toContainText('输入已保留');
  await expect(page.locator('[name=value]')).toHaveValue('123.12345678901234');
  const request=state.writes.find(w=>w.path==='/financial/save');
  expect(request.body.note).toBeUndefined();expect(request.body.reviewed).toBeUndefined();
  state.setConflict(false);await page.locator('#dd-save-form [type=submit]').click();
  expect(state.writes.filter(w=>w.path==='/financial/save').at(-1).body.value).toBe('12312345678.901234');
  await expect(page.locator('#financial-detail')).toContainText('12312345678.901234');
  await expect(page.locator('#financial-detail')).toContainText('历史');
  await expect(page.locator('[data-dd-filter=metric]')).toHaveValue('revenue');
  expect(state.writes.filter(w=>w.path==='/financial/save')[1].body.request_id).toBe(request.body.request_id);
  await page.locator('[data-dd-next]').click();await expect(page.locator('#financial-detail')).toContainText('2026-03-31');
});
test('dividend edit confirms both amounts and keeps annual scope independent with zero disabled',async({page})=>{
  const state=await detailsBackend(page);await openDetails(page);await page.locator('[data-dd-tab=dividend]').click();await page.locator('[data-dq-pop=years]').click();await page.locator('[data-dq-range-clear]').click();
  await page.locator('[data-dd-open^="dividend:"]').first().click();
  await expect(page.locator('[data-dd-form=confirm]')).toBeDisabled();
  await page.locator('[data-dd-form=edit]').click();await page.locator('[name=total]').fill('123456789.123456');
  await page.locator('[name=evidence_id]').selectOption(state.data.sources[3].id);
  await page.locator('#dd-save-form [type=submit]').click();
  await expect(page.locator('#financial-detail .fm-value .fm-status')).toHaveText(['已核实','已核实']);
  const body=state.writes.find(w=>w.path==='/dividend/save').body;
  expect(body.amount).toBe('0.5');expect(body.total).toBe('123456789.123456');
  await page.locator('[data-dd-close]').click();await page.locator('[data-dd-view=years]').click();
  await page.locator('[data-dd-open^="annual:"]').click();await page.locator('[data-dd-form=annual]').click();
  await page.locator('[name=evidence_id]').selectOption(state.data.sources[2].id);
  await expect(page.locator('[name=conclusion] option[value=zero]')).toHaveJSProperty('disabled',true);
  expect(state.data.annual[0].status).toBe('pending');
});
test('market defaults and reset use Beijing previous seven dates and preserve independent sources',async({page})=>{
  await page.clock.install({time:new Date('2026-12-07T03:00:00Z')});await detailsBackend(page);await openDetails(page);
  await page.locator('[data-dd-tab=market]').click();await expect(page.locator('[data-dd-filter=start]')).toHaveValue('2026-11-30');await expect(page.locator('[data-dd-filter=end]')).toHaveValue('2026-12-06');
  await page.locator('[data-dq-pop=dates]').click();await page.getByLabel('查询开始日期').fill('2026-01-01');await page.locator('[data-dq-range-apply]').click();await page.locator('[data-dd-reset]').click();await expect(page.locator('[data-dd-filter=start]')).toHaveValue('2026-11-30');
  await page.locator('[data-dd-market]').first().click();await expect(page.locator('#financial-detail')).toContainText('腾讯行情');await expect(page.locator('#financial-detail')).toContainText('东方财富');await expect(page.locator('#financial-detail')).toContainText('未确认');
  await expect(page.locator('[data-dd-form]')).toHaveCount(0);
  await page.locator('[data-dd-close]').click();await page.locator('[data-dd-view=signals]').click();
  await expect(page.locator('#dd-table tbody tr').first().locator('td').nth(2)).toHaveText('20.00');
  await expect(page.locator('[data-dd-filter=source]')).toHaveCount(0);
});
test('source modal preserves history on return and attention through real retry states',async({page})=>{
  await page.clock.install();const state=await detailsBackend(page);await openDetails(page);await page.locator('[data-dd-tab=sources]').click();await selectQuery(page,'status','attention');
  await page.locator('[data-dd-source-object$=financial]').click();await page.locator('[data-dd-history=job-old] summary').click();
  await page.locator('#sources-detail [data-dd-source]').click();await page.locator('[data-dd-source-back]').click();await expect(page.locator('[data-dd-history=job-old]')).toHaveAttribute('open','');
  await page.locator('#sources-detail [data-dd-retry]').click();await expect(page.locator('#sources-detail')).toContainText('正在更新');await expect(page.locator('#dd-table tbody tr')).toHaveCount(2);
  state.finishSource();await page.clock.fastForward(11000);await expect(page.locator('#sources-detail')).toContainText('正常');await expect(page.locator('#dd-table tbody tr')).toHaveCount(1);
});
test('connection check opens manual retry without changing successful ingestion dates',async({page})=>{
  const state=await detailsBackend(page);await openDetails(page);await page.locator('[data-dd-tab=sources]').click();await page.locator('[data-dd-source-object$=dividend]').click();
  const before=state.data.overview[1].last_success_at;await page.locator('[data-dd-check]').click();
  await expect(page.locator('#sources-detail')).toContainText('待手动重试');await expect(page.locator('#sources-detail [data-dd-retry]')).toBeVisible();expect(state.data.overview[1].last_success_at).toBe(before);
  expect(state.writes.filter(w=>w.path==='/data/retry')).toHaveLength(0);
});
test('four data tabs and fixed detail controls stay usable at desktop and narrow widths',async({page},testInfo)=>{
  const errors=[];page.on('pageerror',e=>errors.push(e.message));await detailsBackend(page);await openDetails(page);
  for(const width of [1440,758,390]){
    await page.setViewportSize({width,height:900});
    for(const tab of ['financial','dividend','market','sources']){await page.locator(`[data-dd-tab=${tab}]`).click();await expect(page.locator('#dd-toolbar')).toBeVisible();expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);if(process.env.DATA_DETAIL_SCREENSHOTS)await page.screenshot({path:`/tmp/data-detail-${tab}-${width}.png`});}
    await page.locator('[data-dd-source-object$=financial]').click();await expect(page.locator('#sources-detail [data-dd-source-close]').first()).toBeInViewport();if(process.env.DATA_DETAIL_SCREENSHOTS)await page.screenshot({path:`/tmp/data-detail-modal-${width}.png`});await page.locator('#sources-detail [data-dd-source-close]').first().click();
  }
  expect(errors).toEqual([]);
});

test('a saved financial fact is not reported as unsaved when the following page refresh fails',async({page})=>{
 const state=await detailsBackend(page);await openDetails(page);
 await page.locator('[data-dd-open^="financial:"]').first().click();
 await page.locator('[data-dd-form=edit]').click();await page.locator('[name=value]').fill('123');
 await page.locator('[name=evidence_id]').selectOption('33333333-3333-3333-3333-333333333333');
 await page.route('**/functions/v1/quarterly-review/data/page?**',route=>json(route,{error:'unavailable'},500));
 await page.locator('#dd-save-form [type=submit]').click();
 await expect(page.locator('#financial-detail')).toContainText('核实结果已保存');
 await expect(page.locator('#dd-message')).toContainText('当前仍是保存前数据');
 expect(state.writes.filter(w=>w.path==='/financial/save')).toHaveLength(1);
});

test('changed inputs cannot claim an old cached publication as their adopted version',async({page})=>{
 const state=await detailsBackend(page);
 state.data.published={dashboard_version_id:'published-old-fixture',payload:{assets:[{security_id:state.data.stocks[0].security_id,data_detail_hashes:{financial:'fixture'}}]}};
 await openDetails(page);await page.locator('[data-dd-open^="financial:"]').first().click();
 await expect(page.locator('#financial-detail')).toContainText('published-old-fixture');
 await page.locator('[data-dd-close]').click();state.data.models[0].valid.financial=false;
 await page.locator('[data-dd-refresh]').click();await expect(page.locator('#dd-message')).toBeHidden();
 await page.locator('[data-dd-open^="financial:"]').first().click();
 await expect(page.locator('#financial-detail')).toContainText('未关联发布记录');
 await expect(page.locator('#financial-detail')).not.toContainText('published-old-fixture');
});

test('annual rows without scheme results explain missing values without claiming verified amounts',async({page})=>{
 const state=await detailsBackend(page);state.data.models[0].annual_rows=[];state.data.annual[0].ready=false;
 await openDetails(page);await page.locator('[data-dd-tab=dividend]').click();await page.locator('[data-dq-pop=years]').click();await page.locator('[data-dq-range-clear]').click();await page.locator('[data-dd-view=years]').click();
 await expect(page.locator('#dd-table tbody')).toContainText('等待年报');
 await expect(page.locator('#dd-table tbody')).not.toContainText('已核实部分');
 state.data.annual[0].ready=true;await page.locator('[data-dd-refresh]').click();
 await expect(page.locator('#dd-table .dd-hint').first()).toHaveAttribute('title','待重算');
 await expect(page.locator('#dd-table tbody')).not.toContainText('已核实部分');
});

test('a slow data read can finish without polling replacing its in-flight response',async({page})=>{
 await page.clock.install();await detailsBackend(page);let release;const gate=new Promise(resolve=>{release=resolve;});let reads=0;
 await page.route('**/functions/v1/quarterly-review/data/page?**',async route=>{reads++;await gate;await route.fallback();});
 await login(page);await page.locator('[data-dd-page=data]').click();await expect.poll(()=>reads).toBe(1);
 await page.clock.fastForward(20000);expect(reads).toBe(1);
 release();await expect(page.locator('#dd-table tbody tr')).not.toHaveCount(0);
 await page.clock.fastForward(10000);await expect.poll(()=>reads).toBe(2);
});


test('financial pages query only current logical rows, retain cross-page navigation and ignore hidden filters',async({page})=>{
 const state=await detailsBackend(page),template=state.data.financial[0];state.data.financial=[];
 for(let year=2000;year<2026;year++)for(const month of ['03-31','06-30','09-30','12-31'])for(let mi=0;mi<6;mi++)state.data.financial.push({...template,id:`paged-${year}-${month}-${mi}`,report_period:`${year}-${month}`,report_year:year,metric_code:['revenue','net_profit','deducted_net_profit','operating_cashflow','roe','asset_liability_ratio'][mi],is_current:true,period_type:mi===5?'quarter_end':month==='12-31'?'annual':'year_to_date'});
 const requests=[];page.on('request',r=>{if(r.url().includes('/quarterly-review/data/'))requests.push(new URL(r.url()));});
 await openDetails(page);await page.locator('[data-dq-pop=years]').click();await page.locator('[data-dq-range-clear]').click();await expect(page.locator('#dd-pages')).toContainText('共 104 条');await expect(page.locator('#dd-table tbody tr')).toHaveCount(50);
 expect(requests.some(u=>u.pathname.endsWith('/bundle'))).toBe(false);
 const first=await page.locator('[data-dd-open^="financial:"]').first().getAttribute('data-dd-open');
 await page.locator('[data-dd-page-step="1"]').click();await expect(page.locator('#dd-pages')).toContainText('2 / 3');
 const next=await page.locator('[data-dd-open^="financial:"]').first().getAttribute('data-dd-open');expect(next).not.toBe(first);
 expect(requests.filter(u=>u.pathname.endsWith('/page')).at(-1).searchParams.get('page')).toBe('1');
 // At the end of page one, next follows the captured global row-major order.
 await page.locator('[data-dd-page-step="-1"]').click();await expect(page.locator('#dd-pages')).toContainText('1 / 3');
 const lastId=await page.locator('[data-dd-open^="financial:"]').last().getAttribute('data-dd-open');
 await page.locator(`[data-dd-open="${lastId}"]`).click();await expect(page.locator('[data-dd-next]')).toBeEnabled();
 await page.locator('[data-dd-next]').click();await expect(page.locator('#financial-detail')).toContainText(state.data.financial.find(r=>'financial:'+r.id===next).report_period);
 await page.locator('[data-dd-close]').click();
 await page.locator('[data-dd-view=metric]').click();await selectQuery(page,'metric','revenue');await expect(page.locator('#dd-pages')).toContainText('共 104 条');
 await page.locator('[data-dd-view=year]').click();await expect(page.locator('#dd-pages')).toContainText('共 26 条');
 const query=requests.filter(u=>u.pathname.endsWith('/page')).at(-1).searchParams;expect(query.has('metric')).toBe(false);expect(query.has('history')).toBe(false);
});


test('v2 cached pages confirm versions silently, avoid unchanged reads and still show failures',async({page})=>{
 const state=await detailsBackend(page,{v2:true});await openDetails(page);await page.locator('[data-dd-view=metric]').click();await expect(page.locator('#dd-table tbody tr')).toHaveCount(12);
 const count=state.backend.requests.length;let release;const gate=new Promise(resolve=>{release=resolve;});
 await page.route('**/quarterly-review/data/revisions',async route=>{await gate;return route.fallback();});
 const {waitForDataRead}=await import('../scripts/data_read_acceptance.mjs');let completed=false;
 const confirmation=waitForDataRead(page,()=>page.locator('[data-dd-view=period]').click()).then(metric=>{completed=true;return metric;});
 await expect(page.locator('#dd-table tbody tr')).toHaveCount(2);await expect(page.locator('#dd-message')).toBeHidden();expect(completed).toBe(false);
 expect(state.backend.requests.slice(count).some(r=>r.includes('/data/page'))).toBe(false);
 release();const metric=await confirmation;await expect(page.locator('#dd-message')).toBeHidden();
 expect(metric.tab).toBe('financial');expect(metric.view).toBe('period');expect(await page.evaluate(()=>window.TrendDataNavigation.getReadSnapshot().read_schema_version)).toBe(2);expect(metric.cache).toBe(true);expect(metric.visible_ms).toBeLessThan(100);
 expect(state.backend.requests.filter(r=>r.includes('/data/options'))).toHaveLength(1);
 const pageReads=state.backend.requests.filter(r=>r.includes('/data/page')).length;
 await page.route('**/quarterly-review/data/revisions',route=>json(route,{error:'unavailable'},500));
 await page.locator('[data-dd-view=metric]').click();await expect(page.locator('#dd-table tbody tr')).toHaveCount(12);
 await expect(page.locator('#dd-message')).toContainText('数据读取失败');await expect(page.locator('#dd-message')).toHaveClass('fm-form-error');
 expect(state.backend.requests.filter(r=>r.includes('/data/page'))).toHaveLength(pageReads);
});
test('v2 detail is aggregated and a changed revision reloads the cached page',async({page})=>{
 const state=await detailsBackend(page,{v2:true});await openDetails(page);const count=state.backend.requests.length;
 await page.locator('[data-dd-open^="financial:"]').first().click();await expect(page.locator('#financial-detail')).toContainText('版本记录');
 const requests=state.backend.requests.slice(count);expect(requests.filter(r=>r.includes('/data/detail'))).toHaveLength(1);expect(requests.some(r=>r.includes('/financial/detail/')||r.includes('/data/context')||r.includes('/data/navigation'))).toBe(false);
 await page.locator('[data-dd-close]').click();state.revisions.objects[state.data.stocks[0].security_id].inputs.financial++;
 const previous=state.backend.requests.filter(r=>r.includes('/data/page')).length;
 await page.locator('[data-dd-view=period]').click();await expect.poll(()=>state.backend.requests.filter(r=>r.includes('/data/page')).length).toBe(previous+1);
 await expect(page.locator('#dd-message')).toBeHidden();
});


test('v2 cached returns and changed revisions preserve per-query scroll and visibility resumes validation',async({page})=>{
 const state=await detailsBackend(page,{v2:true});await openDetails(page);
 const position=await page.locator('#dd-table').evaluate(el=>{el.style.height='80px';el.style.width='400px';el.style.overflow='auto';el.scrollTop=50;el.scrollLeft=100;return {top:el.scrollTop,left:el.scrollLeft};});
 expect(position.top).toBeGreaterThan(0);expect(position.left).toBeGreaterThan(0);
 await page.locator('[data-dd-view=metric]').click();await expect(page.locator('#dd-table tbody tr')).toHaveCount(12);
 const firstChecks=await page.evaluate(()=>window.__trendDataPerformance.length);
 await page.locator('[data-dd-view=period]').click();await expect.poll(()=>page.evaluate(()=>window.__trendDataPerformance.length)).toBe(firstChecks+1);await expect(page.locator('#dd-message')).toBeHidden();
 const scroll=()=>page.locator('#dd-table').evaluate(el=>({top:el.scrollTop,left:el.scrollLeft}));expect(await scroll()).toEqual(position);
 state.revisions.objects[state.data.stocks[0].security_id].inputs.financial++;
 const changedChecks=await page.evaluate(()=>window.__trendDataPerformance.length);
 await page.locator('[data-dd-view=period]').click();await expect.poll(()=>page.evaluate(()=>window.__trendDataPerformance.length)).toBe(changedChecks+1);await expect(page.locator('#dd-message')).toBeHidden();expect(await scroll()).toEqual(position);
 const previous=state.backend.requests.filter(r=>r.includes('/data/revisions')).length;
 await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
 await expect.poll(()=>state.backend.requests.filter(r=>r.includes('/data/revisions')).length).toBe(previous+1);
});

test('parallel token refresh is single-flight and logout fences the late response',async({page})=>{
 await mockBackend(page);await login(page);await expect(page.locator('[data-publication-version]')).toContainText('local-fi');let calls=0,release;const gate=new Promise(resolve=>{release=resolve;});
 await page.route('**/auth/v1/token?grant_type=refresh_token',async route=>{calls++;await gate;return json(route,{access_token:'late-token',refresh_token:'late-refresh',expires_in:3600});});
 await page.evaluate(()=>{sessionStorage.setItem('trend-dashboard-token-expires-at','1');window.pendingTokens=Promise.all([TrendDashboardAuth.getAccessToken(),TrendDashboardAuth.getAccessToken(),TrendDashboardAuth.getAccessToken()]);});
 await expect.poll(()=>calls).toBe(1);await page.evaluate(()=>TrendDashboardAuth.clearSession());release();
 expect(await page.evaluate(()=>window.pendingTokens)).toEqual([null,null,null]);
 expect(await page.evaluate(()=>sessionStorage.getItem('trend-dashboard-access-token'))).toBeNull();expect(calls).toBe(1);
});


test('returning from hidden maintenance checks publication immediately and refreshes changed review data',async({page})=>{
 const state=await detailsBackend(page,{v2:true});await page.clock.install();await openDetails(page);
 const count=state.backend.requests.filter(r=>r.includes('/dashboard-api/data-status')).length;
 await page.clock.fastForward(16000);expect(state.backend.requests.filter(r=>r.includes('/dashboard-api/data-status')).length).toBe(count);
 state.backend.reviewSummary={revision:2,pending_facts:1,pending_years:0,pending_publish:1};
 state.backend.statusHandler=route=>json(route,{version:'local-fixed-version-1',review:state.backend.reviewSummary,publication:{label:'数据正常',tone:'good',markets:[],details:[]}});
 const overview=state.backend.requests.filter(r=>r.includes('/dashboard-api/overview')).length;
 await page.locator('[data-dd-page=dashboard]').click();await expect.poll(()=>state.backend.requests.filter(r=>r.includes('/dashboard-api/data-status')).length).toBe(count+1);
 await expect.poll(()=>state.backend.requests.filter(r=>r.includes('/dashboard-api/overview')).length).toBe(overview+1);
});

test('report years use Beijing May boundary and apply a validated input range',async({page})=>{
 await detailsBackend(page,{v2:true});await openDetails(page);
 expect(await page.evaluate(()=>window.TrendReportYears.defaultYear(new Date('2026-04-30T15:59:59Z')))).toBe('2025');
 expect(await page.evaluate(()=>window.TrendReportYears.defaultYear(new Date('2026-04-30T16:00:00Z')))).toBe('2026');
 const requests=[];page.on('request',r=>{if(r.url().includes('/data/page?'))requests.push(new URL(r.url()));});
 await page.locator('[data-dq-pop=years]').click();await page.getByLabel('查询开始年度').fill('2026');await page.getByLabel('查询结束年度').fill('2025');await page.locator('[data-dq-range-apply]').click();await expect(page.locator('.dq-pop-error')).toContainText('开始年度');
 expect(requests).toHaveLength(0);
 await page.getByLabel('查询开始年度').fill('2025');await page.getByLabel('查询结束年度').fill('2026');await page.locator('[data-dq-range-apply]').click();
 await expect(page.locator('#dd-year-start')).toHaveValue('2025');await expect(page.locator('#dd-year-end')).toHaveValue('2026');
 await expect.poll(()=>requests.length).toBe(1);expect(requests[0].searchParams.get('year_from')).toBe('2025');expect(requests[0].searchParams.get('year_to')).toBe('2026');
 await page.locator('[data-dd-sort=revenue]').click();await expect.poll(()=>requests.at(-1)?.searchParams.get('sort_dir')).toBe('desc');
 await page.locator('[data-dd-sort=revenue]').click();await expect.poll(()=>requests.at(-1)?.searchParams.get('sort_dir')).toBe('asc');
});

test('annual maintenance shows candidate totals and independent profit with compact quality notes',async({page})=>{
 const state=await detailsBackend(page,{v2:true});
 Object.assign(state.data.models[0].annual_rows[0].maintenance,{last_year_dividend:1.5,cash_dividend_total:150000000,profit_value:-200000000,payout_ratio:null,quality:{per_share:[{plan_key:'final',period:'2025-12-31',reason:'方案待批准'}],cash_total:[{reason:'含待核实现金总额'}],profit:[],payout:[{reason:'归母净利润非正'}]}});
 await openDetails(page);await page.locator('[data-dd-tab=dividend]').click();await page.locator('[data-dq-pop=years]').click();await page.locator('[data-dq-range-clear]').click();await page.locator('[data-dd-view=years]').click();
 await expect(page.locator('#dd-table thead')).not.toContainText('股息率');
 const cells=page.locator('#dd-table tbody tr').first().locator('td');
 await expect(cells.nth(4)).toHaveText('1.5000');await expect(cells.nth(5)).toHaveText('1.50');await expect(cells.nth(6)).toHaveText('-2.00');
 await expect(cells.nth(4).locator('.dd-hint')).toHaveAttribute('title','final · 2025-12-31 · 方案待批准');
 await expect(cells.nth(7)).toHaveText('—');await expect(cells.last()).toHaveText('查看');
 await page.screenshot({path:'/tmp/data-alignment-annual-desktop.png'});
 await page.setViewportSize({width:390,height:844});
 await page.locator('[data-dd-open^="annual:"]').click();await page.locator('[data-dd-form=annual]').click();
 await expect(page.locator('[name=scope_checked]')).toBeChecked();
 await page.screenshot({path:'/tmp/data-alignment-annual-mobile.png'});
});


test('daily valuations retain simple headers, precise sorting and keyboard source hints',async({page})=>{
 const valuation={pe:{value:22.35,source:'eastmoney',methodology:'PE_TTM',trade_date:'2026-10-10',fetched_at:'2026-10-10T11:00:00Z'},pb:{value:3.2,source:'eastmoney',methodology:'PB_MRQ',trade_date:'2026-10-10',fetched_at:'2026-10-10T11:00:00Z'}};
 await mockBackend(page,{customAssets:[{...assets[0],pe_history:{start:'2025-01-02',end:'2026-10-10',status:'partial',sample_count:420}},
 {...assets[1],pe:22.35,pb:3.2,valuation}, {...assets[1],symbol:'600036',name:'招商银行',pe:-1.2,pb:null,valuation:{pe:{...valuation.pe,value:-1.2},pb:{value:null,issue:'PB尚未取得'}}}]});
 await login(page);
 await expect(page.locator('#index-body tr')).toHaveCount(1);
 const percentile=page.locator('#index-body .pe-percentile');
 await expect(percentile.locator('.pe-track i')).toHaveAttribute('style',/width:40%/);
 await page.evaluate(()=>window.scrollTo(0,0));
 await percentile.locator('.pe-help').focus();
 await expect(page.locator('#dashboard-research-tooltip')).toContainText('历史不足10年');
 await page.locator('[data-research-nav]').click();
 const headers=await page.locator('.stock-observation-table th').allTextContents();
 expect(headers.slice(4,8)).toEqual(['PE（TTM）','PB（MRQ）','股息率','每股分红']);
 await page.locator('[data-stock-sort="pe"]').click();
 const rows=page.locator('#stock-body tr');
 // First click uses the established descending sort convention.
 const values=await rows.locator('td:nth-child(5)').allTextContents();
 expect(values).toEqual(['22.35','-1.20']);
 const hint=rows.first().locator('td:nth-child(6) .pe-help');await hint.focus();
 await expect(page.locator('#dashboard-research-tooltip')).toContainText('东方财富 PB（MRQ）');
 await rows.first().click();
  await page.locator('.modal-tab[data-pane="price"]').click();
 await expect(page.locator('#detail-modal')).toContainText('PE（TTM）');
 await page.locator('[popovertarget="stock-detail-pe"]').focus();
 await page.keyboard.press('Enter');
 await expect(page.locator('#stock-detail-pe:popover-open dd')).toHaveText(['东方财富','2026-10-10','2026-10-10 19:00:00']);
});


test('legacy daily-index payload exposes unknown coverage without inventing a history window',async({page})=>{
 await mockBackend(page);await login(page);await expect(page.locator('#index-body tr')).toHaveCount(1);
 const cell=page.locator('#index-body .pe-percentile .pe-help');await expect(cell).toHaveText('40.00%');
 await cell.focus();await expect(page.locator('#dashboard-research-tooltip')).toContainText('PE历史覆盖信息未取得');
 await expect(page.locator('#index-body tr td').nth(7)).toHaveText('可新增');
});

test('annual detail uses one published value in KPI, chart and frozen table', async ({page}) => {
  const source = {title:'长江电力2025年报',url:'https://static.cninfo.com.cn/annual.pdf',report_period:'2025-12-31'};
  const row = {capital_expenditure:{value:12345678900,sources:[source]},revenue:{value:86241940222.2,sources:[source]},free_cashflow:{value:42074458711.12,sources:[source]},
    dividend_per_share:{value:0.12345,sources:[source]}, payout_ratio:{value:null,reason:'全年分红方案或查全依据尚未齐备',sources:[]}};
  const annual = {schema_version:1,layout:'nonfinancial',latest_year:2025,years:[2024,2025,2023],
    rows:{2023:{},2024:{},2025:row},statistics:{},comparison:{}};
  await mockBackend(page,{annualBySymbol:{600900:annual}});
  await login(page);
  await page.locator('[data-research-nav]').click();
  await page.locator('#stock-body tr').click();
  await expect(page.locator('#detail-modal .modal-tab')).toHaveText(['基本面—年度','基本面—季度','价格与趋势','数据说明']);
  const pane = page.locator('#pane-annual');
  await expect(pane).toBeVisible();
  await expect(page.locator('#pane-price')).toBeHidden();
  await expect(pane.locator('tbody th[scope="row"]')).toHaveText(['2023','2024','2025']);
  await expect(pane.locator('.av-kpis')).toContainText('862.42');await expect(pane.locator('.av-kpis [data-av-cell=capital_expenditure]')).toContainText('123.46');await expect(pane.locator('.av-kpis')).toContainText('Capex');
  await expect(pane.locator('tbody tr').last()).toContainText('862.42');
  await expect(pane.locator('tbody tr').last()).toContainText('0.1235');
  await expect(pane.locator('tbody tr').nth(1)).toContainText('2024');
  const chart = pane.locator('canvas').first();
  await expect.poll(() => chart.evaluate(canvas => canvas.width)).toBeGreaterThan(300);
  expect((JSON.parse(await chart.getAttribute('data-av-chart')).list[0].values)[0]).toBeNull();
  expect((JSON.parse(await chart.getAttribute('data-av-chart')).list[0].values)[2]).toBeCloseTo(862.419402222);
  await chart.scrollIntoViewIfNeeded();
  await chart.hover({position:{x:80,y:55}});
  await expect(pane.locator('.av-tip')).toBeVisible();
  await pane.locator('.av-kpis [data-av-cell=revenue]').click();
  await expect(pane.locator('.av-tip a')).toHaveText('长江电力2025年报');
  const annualTable = pane.getByRole('region', {name:'年度数据汇总'});
  await expect(annualTable.locator('tbody th').first()).toHaveCSS('position','sticky');
});

test('bank annual detail switches metrics without altering the card height', async ({page}) => {
  const row = {core_tier1_capital_ratio:{value:14.16,sources:[]},non_performing_loan_ratio:{value:0.94,sources:[]},
    provision_coverage:{value:391.79,sources:[]},net_interest_margin:{value:1.87,sources:[]}};
  const annual = {schema_version:1,layout:'bank',latest_year:2025,years:[2025],
    rows:{2025:row},statistics:{},comparison:{}};
  const bank = {...assets[1],name:'招商银行',symbol:'600036'};
  await mockBackend(page,{customAssets:[assets[0],bank],annualBySymbol:{600036:annual}});
  await login(page);
  await page.locator('[data-research-nav]').click();
  await expect(page.locator('#stock-body tr')).toHaveCount(1);
  await page.locator('#stock-body tr').click();
  await page.locator('.modal-tab[data-pane=annual]').click();
  const pane = page.locator('#pane-annual');
  await expect(pane.locator('.av-kpis')).toContainText('14.16');
  await expect(pane.getByRole('heading',{name:'净息差'})).toBeVisible();
  const card = pane.locator('.av-card').filter({has:page.getByRole('heading',{name:'资本与资产质量'})});
  const height = (await card.boundingBox()).height;
  await pane.getByRole('button',{name:'拨备覆盖率',exact:true}).click();
  await expect(pane.locator('[data-av-panel=provision_coverage] canvas')).toBeVisible();
  expect((await card.boundingBox()).height).toBeCloseTo(height);
});

test('research route, filtered picker, keyboard, responsive drawer and history stay in sync',async({page})=>{
  await page.setViewportSize({width:1280,height:900});
  const extra={...assets[1],symbol:'600036',name:'招商银行',industry:'银行'};
  await mockBackend(page,{customAssets:[assets[0],{...assets[1],industry:'电力'},extra]});await login(page);
  await page.locator('[data-research-nav]').click();await page.locator('#stock-body tr').first().click();
  await expect(page).toHaveURL(/#research\/stock\/600900\/annual$/);
  await expect(page.locator('#stock-detail-page')).toBeVisible();
  const pickerSpacing = await page.locator('#stock-picker').evaluate(picker => {
    const heading = picker.querySelector('.picker-heading').getBoundingClientRect();
    const search = picker.querySelector('#picker-search').getBoundingClientRect();
    return search.top - heading.bottom;
  });
  expect(pickerSpacing).toBeCloseTo(3);
  expect(await page.locator('#detail-modal').evaluate(e=>e.matches(':modal'))).toBe(false);
  await page.locator('[data-pane="source"]').click();await page.locator('#next-detail').click();
  await expect(page).toHaveURL(/600036\/source$/);await expect(page.locator('#detail-title')).toContainText('招商银行');
  await expect(page.locator('#next-detail')).toBeDisabled();
  await page.goBack();await expect(page.locator('#detail-title')).toContainText('长江电力');
  await page.locator('#picker-search').fill('长江');await expect(page.locator('#next-detail')).toBeDisabled();
  await page.locator('#picker-search').press('ArrowDown');await expect(page.locator('#detail-title')).toContainText('长江电力');
  await page.locator('#picker-search').fill('');
  for(const width of [800,799,390]){
    await page.setViewportSize({width,height:900});
    if(width<800){await page.locator('#stock-rail').click();await expect(page.locator('#stock-picker')).toBeVisible();await page.keyboard.press('Escape');await expect(page.locator('#stock-picker')).toBeHidden();}
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  await page.locator('#stock-back:visible, #detail-modal [data-close="detail-modal"]:visible').click();await expect(page.locator('#stock-research')).toBeVisible();
});

test('research detail link refresh restores stock and selected tab',async({page})=>{
  await mockBackend(page);await login(page);await page.locator('[data-research-nav]').click();await page.locator('#stock-body tr').click();await page.locator('[data-pane="source"]').click();await page.reload();
  await expect(page.locator('#detail-title')).toContainText('长江电力');await expect(page.locator('#pane-source')).toBeVisible();
});


test('industry filters carry their current results into the stock picker without a scope menu',async({page})=>{
  await mockBackend(page,{customAssets:[assets[0],{...assets[1],industry:'电力'},{...assets[1],symbol:'600036',name:'招商银行',industry:'银行'}]});await login(page);await page.locator('[data-research-nav]').click();
  await selectIndustry(page,'银行');await expect(page.locator('#stock-body tr')).toHaveCount(1);await expect(page.locator('#stock-body tr')).toContainText('招商银行');
  await page.locator('#stock-body tr').first().click();await expect(page.locator('#picker-scope')).toHaveCount(0);
  await expect(page.locator('.picker-row')).toHaveCount(1);await expect(page.locator('.picker-row')).toContainText('招商银行');await expect(page.locator('#prev-detail')).toBeDisabled();
  await expect(page.locator('#next-detail')).toBeDisabled();
  await page.locator('#stock-back').click();await selectIndustry(page,'');await page.locator('#stock-body tr').first().click();
  await expect(page.locator('.picker-row')).toHaveCount(2);await page.locator('#next-detail').click();await expect(page.locator('#detail-title')).toContainText('招商银行');
});

test('research removes duplicate headings and freezes stock identity and tabs below the main header',async({page})=>{
  const years=Array.from({length:10},(_,i)=>2016+i);
  const row={revenue:{value:1e10,sources:[]},net_profit:{value:1e9,sources:[]},roe:{value:12,sources:[]},free_cashflow:{value:1e9,sources:[]}};
  await mockBackend(page,{annualBySymbol:{600900:{schema_version:1,layout:'nonfinancial',latest_year:2025,years,rows:Object.fromEntries(years.map(y=>[y,row])),statistics:{},comparison:{}}}});
  await page.setViewportSize({width:1149,height:769});await login(page);await page.locator('[data-research-nav]').click();
  await expect(page.locator('#stock-research > h2,#stock-research > h3')).toHaveCount(0);
  await page.locator('#stock-body tr').click();await expect(page.locator('.av-kpis')).toBeVisible();
  for(const width of [1149,800,799,390]){
    await page.setViewportSize({width,height:769});await page.evaluate(()=>scrollTo(0,0));
    await page.locator('#pane-annual canvas').first().hover();await page.mouse.wheel(0,700);
    await expect.poll(()=>page.evaluate(()=>scrollY)).toBeGreaterThan(450);
    if(width>=800){
      await expect.poll(()=>page.evaluate(()=>{
        const top=document.querySelector('.research-navigation').getBoundingClientRect();
        const head=document.querySelector('#stock-page-header').getBoundingClientRect();
        return head.top>=top.bottom-1;
      })).toBe(true);
      const clear=await page.locator('#detail-title').evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.left+10,r.top+r.height/2));});expect(clear).toBe(true);
      await expect(page.locator('.stock-compact-yield')).toBeVisible();
      const bounds=await page.locator('#stock-picker').boundingBox();const bottom=await page.locator('.research-navigation').evaluate(el=>el.getBoundingClientRect().bottom);expect(bounds.y).toBeGreaterThanOrEqual(bottom);
    }
    await page.screenshot({path:`/tmp/stock-freeze-${width}.png`});
    await page.locator('[data-pane="quarter"]').click();await expect(page.locator('#pane-quarter')).toBeVisible();await page.locator('[data-pane="annual"]').click();
  }
  await page.evaluate(()=>scrollTo(0,0));await expect(page.locator('.stock-common')).toBeVisible();
});

test('market cap uses source CNY and exposes dated provenance without a mock fallback', async ({page}) => {
  const observation = {value:756312609601.56,source:'eastmoney',raw_field:'TOTAL_MARKET_CAP',unit:'CNY',
    trade_date:'2026-10-10',fetched_at:'2026-10-10T10:00:00Z'};
  const state=await mockBackend(page,{customAssets:[assets[0],{...assets[1],market_cap:observation.value,
    valuation:{market_cap:observation}}]});
  await login(page);
  await page.locator('[data-research-nav]').click();
  await page.locator('#stock-body tr').click();
  const card=page.locator('[popovertarget="stock-detail-market-cap"]');
  await expect(card).toHaveText('7563.13');
  await expect(card.locator('..')).toContainText('亿元');
  await card.hover();
  const panel=page.locator('#stock-detail-market-cap');
  await expect(panel).toContainText('东方财富');
  await expect(panel).toContainText('TOTAL_MARKET_CAP');
  await expect(panel).toContainText('2026-10-10');
  await expect(panel).toContainText('人民币元');
  await expect(panel).toContainText('2026-10-10 18:00:00');
  await page.keyboard.press('Escape');
  // Same number with stale provenance cannot masquerade as the quote day's market cap.
  state.customAssets[1].valuation.market_cap={...observation,trade_date:'2026-10-09',issue:'总市值尚未更新至行情日'};
  await page.evaluate(()=>window.TrendDashboardRuntime.refresh());
  await expect(card).toHaveText('—');
  await card.hover();
  await expect(panel).toContainText('总市值尚未更新至行情日');
  await page.keyboard.press('Escape');
  delete state.customAssets[1].market_cap;
  delete state.customAssets[1].valuation;
  await page.evaluate(()=>window.TrendDashboardRuntime.refresh());
  await expect(card).toHaveText('—');
  await expect(page.locator('[popovertarget="stock-detail-dividend"]')).toBeVisible();
  expect(state.unexpected).toEqual([]);
});

async function selectQuery(page,name,value){
 await page.locator('[data-dq-pop="'+name+'"]').click();
 await page.locator('[data-dq-option="'+value+'"]').click();
}
async function selectIndustry(page,value){
 await page.locator('[data-sq-pop="industry"]').click();
 await page.locator('[data-sq-industry="'+value+'"]').click();
}

test('formal stock query preserves selection and sort on clear with responsive pills',async({page},testInfo)=>{
 const state=await mockBackend(page,{customAssets:[assets[0],{...assets[1],industry:'电力'}, {...assets[1],symbol:'600036',name:'招商银行',industry:'银行',overall_status:'趋势转弱'}]});await login(page);await page.locator('[data-research-nav]').click();
 await expect(page.locator('.sq-query-card')).toBeVisible();
 await selectIndustry(page,'银行');await expect(page.locator('#stock-body tr')).toHaveCount(1);
 await page.locator('[data-sq-pop=advice]').click();await expect(page.locator('.sq-popup input[type=checkbox]')).not.toHaveCount(0);await page.keyboard.press('Escape');
 await page.locator('[data-watch-code="600036"]').check();
 await page.locator('[data-stock-sort="day"]').click();
 await page.locator('#stock-search').fill('无匹配');await expect(page.locator('.sq-query-card .dq-hit')).toContainText('命中 0');
 await expect(page.getByRole('button',{name:'取消选择招商银行'})).toBeVisible();
 await page.getByRole('button',{name:'清除条件',exact:true}).click();
 await expect(page.locator('#stock-search')).toHaveValue('');
 await expect(page.locator('#stock-body tr')).toHaveCount(2);
 await expect(page.locator('[data-watch-code="600036"]')).toBeChecked();
 await expect(page.locator('th[aria-sort="descending"] [data-stock-sort="day"]')).toBeVisible();
 await page.getByRole('combobox',{name:'综合状态'}).selectOption('趋势转弱');
 await expect(page.locator('#stock-body tr[data-index]')).toHaveCount(1);
 await expect(page.locator('#stock-body')).toContainText('招商银行');
 await page.getByRole('button',{name:'移除条件：综合状态：趋势转弱'}).click();
 await expect(page.locator('#stock-body tr[data-index]')).toHaveCount(2);
 for(const width of [1440,390]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:testInfo.outputPath('股票查询_'+width+'.png')});}
 expect(state.unexpected).toEqual([]);
});
test('formal data query covers ten views, single selection, clear and current-page CSV',async({page},testInfo)=>{
 await detailsBackend(page,{v2:true});await openDetails(page);
 for(const [tab,views] of Object.entries({financial:['period','year','quarter','metric'],dividend:['plans','years'],market:['daily','signals'],sources:['overview','records']})){
  await page.locator('[data-dd-tab='+tab+']').click();
  for(const view of views){await page.locator('[data-dd-view='+view+']').click();await expect(page.locator('.dq-results-head h2')).not.toBeEmpty();await expect(page.locator('#financial-prototype .dq-query-card')).toBeVisible();}
 }
 await page.locator('[data-dd-tab=financial]').click();await page.locator('[data-dd-view=period]').click();
 await page.locator('[data-dq-pop=stock]').click();await page.locator('[data-dq-option]').first().click();
 await page.locator('[data-dq-clear]').click();await expect(page.locator('#dd-year-start')).toHaveValue('');
 const download=page.waitForEvent('download');await page.locator('[data-dq-export]').click();expect((await download).suggestedFilename()).toContain('本页.csv');
 for(const width of [1440,390]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);await page.screenshot({path:testInfo.outputPath('数据查询_'+width+'.png')});}
});

 test('comparison reads one version and restores chart and table state',async({page})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const fs=require('node:fs');const {compare}=await import('data:text/javascript;base64,'+fs.readFileSync('supabase/functions/dashboard-api/compare.js').toString('base64'));
 const stocks=[{...assets[1],symbol:'sh600900'},{...assets[1],symbol:'sh600795',name:'国电电力'}].map(a=>({...a,comparison_industry:{code:'power',name:'电力'},annual:{layout:'nonfinancial',disclosed_years:[2021,2025],years:[2021,2025],rows:{2021:{revenue:{value:100e8},roe:{value:10}},2025:{revenue:{value:146.41e8},roe:{value:14}}}}}));
 const state=await mockBackend(page,{customAssets:[assets[0],...stocks],compareHandler:(route,url)=>{expect(url.searchParams.get('version')).toBe('local-fixed-version-1');expect(url.searchParams.get('read_schema_version')).toBe('2');return json(route,{version:'local-fixed-version-1',...compare(url.searchParams.get('symbols').split(',').map(s=>stocks.find(a=>a.symbol===s)),url.searchParams)});}});
 await login(page);await expect(page.locator('main').first()).toBeVisible();await page.locator('[data-research-nav]').click();
 await expect(page.locator('[data-watch-code]')).toHaveCount(2);
 await page.locator('[data-watch-code]').nth(0).check();await page.locator('[data-watch-code]').nth(1).check();await page.locator('[data-native-watch-compare]').click();
 await expect(page.locator('.nc-matrix')).toContainText('10.00');await expect.poll(()=>page.evaluate(()=>window.__trendComparisonPerformance.length)).toBeGreaterThan(0);
 const before=state.requests.filter(p=>p.includes('/dashboard-api/compare')).length;state.reviewSummary={revision:99,invalidations:[]};await page.evaluate(()=>window.dispatchEvent(new Event('trend-dashboard-main-visible')));await expect.poll(()=>state.requests.filter(p=>p.includes('/dashboard-api/compare')).length).toBeGreaterThan(before);
 await page.locator('[data-view="table"]').click();await expect(page.locator('.nc-data')).toContainText('146.41');
 await expect(page).toHaveURL(/view=table/);
 await page.locator('[data-view="charts"]').click();
 await page.locator('[data-module="cash"]').click();
 await page.reload();
 await expect(page.locator('[data-module="cash"]')).toHaveAttribute('aria-current','true');
 await page.locator('[data-module="safety"]').click();
 await page.goBack();
 await expect(page.locator('[data-module="cash"]')).toHaveAttribute('aria-current','true');

 await expect(page.locator('[data-action=share]')).toHaveCount(0);
 await expect(page.getByRole('button',{name:'分享',exact:true})).toHaveCount(0);
 await page.locator('.nc-menu summary').click();await page.locator('[data-action=save]').click();
 const saveDialog=page.getByRole('dialog',{name:'保存组合'});
 await saveDialog.getByRole('textbox',{name:'组合名称'}).fill('测试组合');
 await page.evaluate(()=>{Storage.prototype.setItem=()=>{throw new DOMException('Storage blocked','QuotaExceededError');};});
 await saveDialog.getByRole('button',{name:'确定',exact:true}).click();
 await expect(saveDialog).toContainText('浏览器未允许保存，请检查存储设置后重试。');
 await expect(saveDialog).not.toContainText('分享');
 await expect(saveDialog.getByRole('textbox',{name:'组合名称'})).toHaveValue('测试组合');
 expect(state.writes).toHaveLength(0);expect(errors).toEqual([]);
 });
test('six-stock comparison on mobile keeps all columns and rejects seventh selection',async({page})=>{
 await page.setViewportSize({width:390,height:844});
 const fs=require('node:fs');const {compare}=await import('data:text/javascript;base64,'+fs.readFileSync('supabase/functions/dashboard-api/compare.js').toString('base64'));
 const list=Array.from({length:7},(_,i)=>({...assets[1],symbol:'sh'+String(600900+i),name:'测试公司'+i,annual:{layout:'nonfinancial',disclosed_years:[2021,2025],years:[2021,2025],rows:{2021:{revenue:{value:100e8}},2025:{revenue:{value:(120+i)*1e8}}}}}));
 await mockBackend(page,{customAssets:[assets[0],...list],compareHandler:(route,url)=>json(route,{version:'local-fixed-version-1',...compare(url.searchParams.get('symbols').split(',').map(s=>list.find(a=>a.symbol===s)),url.searchParams)})});
 await login(page);await page.locator('[data-research-nav]').click();await expect(page.locator('[data-watch-code]')).toHaveCount(7);
 for(let i=0;i<6;i++)await page.locator('[data-watch-code]').nth(i).check();
 await page.locator('[data-watch-code]').nth(6).click();await expect(page.locator('[data-watch-code]').nth(6)).not.toBeChecked();
 await page.locator('[data-native-watch-compare]').click();await expect(page.locator('.nc-matrix')).toContainText('测试公司5');
 await expect(page.locator('[data-mode="difference"]')).toHaveCount(0);
 const chart=page.locator('#nc-chart-2 svg'),tip=page.locator('#nc-chart-2 .nc-chart-tip');
 await expect(chart.locator('.nc-year-cursor')).toBeAttached();
 await chart.scrollIntoViewIfNeeded();
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 const bounds=await chart.boundingBox(),pointer={x:bounds.x+bounds.width-5,y:bounds.y+60};
 await page.mouse.move(pointer.x,pointer.y);
 await expect(tip).toBeVisible();await expect(tip).toContainText('2025年');
 await expect(tip).toContainText('测试公司0');await expect(tip).not.toContainText('测试公司5');
 await expect(tip).toHaveCSS('white-space','nowrap');
 const box=await tip.boundingBox();expect(box.x).toBeGreaterThanOrEqual(8);expect(box.x+box.width).toBeLessThan(pointer.x);
 expect(box.y).toBeGreaterThanOrEqual(8);expect(box.y+box.height).toBeLessThanOrEqual(836);
 await page.mouse.move(pointer.x,pointer.y+20);
 await expect.poll(async()=>(await tip.boundingBox())?.y).toBeCloseTo(box.y+20,0);
 await page.mouse.move(0,0);await expect(tip).toBeHidden();
 await chart.focus();await page.keyboard.press('Home');
 await expect(tip).toContainText('2021年');await expect(tip).toBeVisible();
 await page.keyboard.press('Escape');await expect(tip).toBeHidden();

 await page.locator('[data-view="table"]').click();await expect(page.locator('.nc-data')).toContainText('125.00');
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
});

test('rapid stock visits discard detail reads before dispatch',async({page})=>{
 const state=await mockBackend(page);await login(page);await expect(page.locator('#dashboard-publication-status')).toBeVisible();
 await page.evaluate(()=>{for(let i=0;i<14;i++){openDetail('stock',0);document.querySelector('#stock-back').click();}});
 await page.waitForTimeout(300);expect(state.requests.filter(r=>r.includes('/dashboard-api/asset/'))).toHaveLength(0);await expect(page.locator('#stock-detail-page')).toBeHidden();
});


test('login waits for live overview with all three entries and no sample fallback',async({page})=>{
  let release;const overviewGate=new Promise(resolve=>{release=resolve;});
  const state=await mockBackend(page,{overviewGate});await login(page);
  await expect(page.locator('#auth-gate')).toBeHidden();
  await expect(page.locator('.dd-navigation')).toHaveText('投资看板股票研究数据明细');
  await expect(page.locator('.dd-navigation')).toBeVisible();
  await expect(page.locator('#dashboard-loading')).toContainText('正在加载最新数据');
  await expect(page.locator('main').first()).toBeHidden();
  expect(await page.locator('body').innerText()).not.toMatch(/2026-07-09|2026-07-10|Mock/);
  state.overviewStatus=503;release();
  await expect(page.locator('#dashboard-loading')).toContainText('最新数据加载失败');
  await expect(page.locator('main').first()).toBeHidden();
  state.overviewStatus=null;await page.locator('#dashboard-loading button').click();
  await expect(page.locator('#dashboard-loading')).toBeHidden();
  await expect(page.locator('#index-body tr')).toHaveCount(1);
  await page.locator('[data-research-nav]').click();await expect(page.locator('#stock-body tr')).toHaveCount(1);
  expect(state.unexpected).toEqual([]);
});

test('annual published data does not wait for source queries and source failure preserves annual',async({page})=>{
  let release;const sourceGate=new Promise(resolve=>{release=resolve;});let sourceReads=0;
  const annual={schema_version:1,layout:'nonfinancial',latest_year:2025,years:[2025],rows:{2025:{revenue:{value:12300000000,sources:[]}}},statistics:{},comparison:{}};
  const state=await mockBackend(page,{annualBySymbol:{600900:annual},fundamentalsHandler:async(route)=>{sourceReads++;await sourceGate;return json(route,{error:'source_unavailable'},503);}});
  const published=[];page.on('request',r=>{if(r.url().includes('view=published'))published.push(r.url());});
  await login(page);await page.locator('[data-research-nav]').click();await page.locator('#stock-body tr').click();
  await expect(page.locator('#pane-annual .av-kpis')).toContainText('123.00');expect(sourceReads).toBe(0);expect(published).toHaveLength(1);
  await page.locator('[data-pane=source]').click();await expect.poll(()=>sourceReads).toBe(1);
  await expect(page.locator('#pane-source')).toContainText('正在加载');
  await page.locator('[data-pane=annual]').click();await expect(page.locator('#pane-annual .av-kpis')).toContainText('123.00');
  release();await expect(page.locator('#pane-source [data-detail-retry=fundamentals]')).toHaveCount(1);
  await expect(page.locator('#pane-annual .av-kpis')).toContainText('123.00');
  await page.locator('#stock-back').click();await page.locator('#stock-body tr').click();await expect(page.locator('#pane-annual .av-kpis')).toContainText('123.00');expect(published).toHaveLength(1);
  expect(state.unexpected).toEqual([]);
});

test('comparison action stays after stock navigation across repeated switches',async({page})=>{
  await page.setViewportSize({width:1440,height:1000});
  await mockBackend(page,{customAssets:[assets[0],{...assets[1],industry:'电力'},{...assets[1],symbol:'600001',name:'测试电力',industry:'电力'}]});
  await login(page);await page.locator('[data-research-nav]').click();await page.locator('#stock-body tr').first().click();
  const action=page.locator('[data-local-compare]');await expect(action).toBeVisible();
  const initial=await action.boundingBox();
  for(const selector of ['#next-detail','#prev-detail','#next-detail']){
    await page.locator(selector).click();await expect(action).toBeVisible();
    const box=await action.boundingBox();expect(Math.abs(box.x-initial.x)).toBeLessThan(2);expect(Math.abs(box.y-initial.y)).toBeLessThan(2);
    expect(await page.locator('#stock-page-header .modal-actions').evaluate(n=>[...n.children].filter(c=>c.matches('.stock-switch,[data-local-compare]')).map(c=>c.matches('.stock-switch')?'switch':'compare'))).toEqual(['switch','compare']);
    await expect(page.locator('.stock-switch')).toHaveCount(1);await expect(action).toHaveCount(1);
  }
});


test('comparison picker freezes opening order through selection, limits and search',async({page})=>{
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const fs=require('node:fs');const {compare}=await import('data:text/javascript;base64,'+fs.readFileSync('supabase/functions/dashboard-api/compare.js').toString('base64'));
  const companies=[['600036','招商银行','银行'],['600900','长江电力','电力'],['600795','国电电力','电力'],['600941','中国移动','通信'],['601088','中国神华','煤炭'],['000333','美的集团','家电'],['000651','格力电器','家电']].map(([symbol,name,industry])=>({...assets[1],symbol:'sh'+symbol,name,industry,comparison_industry:{name:industry}}));
  const state=await mockBackend(page,{customAssets:[assets[0],...companies],compareHandler:(route,url)=>json(route,{version:'local-fixed-version-1',...compare(url.searchParams.get('symbols').split(',').map(s=>companies.find(a=>a.symbol===s)),url.searchParams)})});
  await login(page);await expect(page.locator('#dashboard-loading')).toBeHidden();
  await page.evaluate(()=>{location.hash='#research/compare?codes=600900';});
  await page.locator('.nc-bar [data-action=add]').click();
  const dialog=page.getByRole('dialog',{name:'选择对比股票'}),rows=dialog.locator('[data-picker-code]');
  const codes=()=>rows.evaluateAll(nodes=>nodes.map(n=>n.dataset.pickerCode));
  const initial=['600900','600795','600036','600941','601088','000333','000651'];
  expect(await codes()).toEqual(initial);
  for(const code of ['600036','600900','600036']){
    await dialog.locator('[data-picker-code="'+code+'"]').click();expect(await codes()).toEqual(initial);
  }
  for(const code of initial.slice(0,6))await dialog.locator('[data-picker-code="'+code+'"]').click();
  await expect(dialog.locator('[data-picker-code="000651"]')).toBeDisabled();
  expect(await codes()).toEqual(initial);
  await dialog.getByRole('textbox',{name:'搜索股票'}).fill('银行');expect(await codes()).toEqual(['600036']);
  await dialog.getByRole('textbox',{name:'搜索股票'}).fill('');expect(await codes()).toEqual(initial);
  await dialog.locator('[data-picker-code="600900"]').click();
  await expect(dialog.locator('[data-picker-code="000651"]')).toBeEnabled();expect(await codes()).toEqual(initial);
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  await expect(page.locator('.nc-chips [data-open-stock]')).toHaveText(['长江电力']);
  await page.locator('[data-remove="600900"]').click();
  await page.locator('.nc-bar [data-action=add]').click();
  expect(await codes()).toEqual(companies.map(a=>a.symbol.slice(2)));
  await dialog.locator('[data-picker-code="600900"]').click();
  await dialog.locator('[data-picker-code="600036"]').click();
  expect(await codes()).toEqual(companies.map(a=>a.symbol.slice(2)));
  await dialog.getByRole('button',{name:'确定',exact:true}).click();
  await expect(dialog).toBeHidden();await expect(page.locator('.nc-chips [data-open-stock]')).toHaveText(['长江电力','招商银行']);
  await expect(page.locator('.nc-matrix')).toBeVisible();
  expect(errors).toEqual([]);expect(state.unexpected).toEqual([]);
});

test('observation registration submits confirmed ranges and keeps an unpublished stock out of detail navigation', async ({page}) => {
  const state=await mockBackend(page,{permissions:['view_dashboard','maintain_stock_observations']});
  let task=null;
  const stock={symbol:'sz000001',name:'平安银行',listing_date:'1991-04-03',industry:'银行'};
  await page.route('**/quarterly-review/observation/**',route=>{
    const url=new URL(route.request().url());
    if(url.pathname.endsWith('/identify')){
      expect(url.searchParams.get('code')).toBe('000001.SZ');
      return json(route,{stock,registered:false,tasks:[],coverage:{}});
    }
    if(url.pathname.endsWith('/submit')){
      const {ranges,kind,template,symbol}=route.request().postDataJSON();
      expect({ranges,kind,template,symbol}).toEqual({ranges:{market:1,valuation:1,financial:10,dividend:null},kind:'add',template:'bank',symbol:'sz000001'});
      task={...stock,task_id:'task-one',kind,ranges,created_at:'2027-01-01T06:00:00Z',state:'queued',steps:{},
        published:false,pending_financial:0,pending_dividend:0};
      return json(route,{task_id:'task-one'});
    }
    return json(route,{items:task?[task]:[]});
  });
  await login(page);
  await page.locator('[data-research-nav]').click();
  await page.getByRole('button',{name:'新增观察股票'}).click();
  const form=page.locator('#stock-observation-form');
  await form.getByRole('textbox',{name:'股票代码'}).fill('000001.SZ');
  await form.getByRole('button',{name:'识别股票'}).click();
  await expect(form).toContainText('平安银行');
  await expect(form).toContainText('长期趋势可能不足240个有效交易日');
  await form.getByRole('button',{name:'确认新增'}).click();
  const drawer=page.locator('#stock-observation-tasks');
  await expect(drawer).toContainText('初始化中');
  await expect(drawer.getByRole('button',{name:'查看股票'})).toHaveCount(0);
  await drawer.getByRole('button',{name:'关闭'}).click();
  await page.locator('#stock-search').fill('000001');
  await expect(page.locator('#stock-body')).toContainText('平安银行');
  await expect(page.locator('#stock-body tr[data-index]')).toHaveCount(0);
  expect(state.unexpected).toEqual([]);
});

test('a closed observation intake leaves the published list available', async ({page}) => {
  await mockBackend(page,{permissions:['view_dashboard','maintain_stock_observations']});
  await page.route('**/quarterly-review/observation/tasks',route=>json(route,{error:'stock_observation_closed'},503));
  const closed=page.waitForResponse(response=>response.url().includes('/observation/tasks'));
  await login(page);
  expect((await closed).status()).toBe(503);
  await page.locator('[data-research-nav]').click();
  await expect(page.locator('#stock-body')).toContainText('长江电力');
  await expect(page.getByRole('button',{name:'新增观察股票',exact:true})).toBeHidden();
  await expect(page.getByRole('button',{name:'数据任务',exact:true})).toBeHidden();
});

test('personal default order saves the full list and keeps temporary metric sorting separate',async({page})=>{
  let preference={symbols:['sh600036','sh600900'],revision:1};
  const catalog=[assets[0],{...assets[1],symbol:'sh600900',dividend_yield:4},
    {...assets[1],symbol:'sh600036',name:'招商银行',dividend_yield:3},
    {...assets[1],symbol:'sh601899',name:'紫金矿业',dividend_yield:1}];
  const state=await mockBackend(page,{customAssets:catalog,permissions:['view_dashboard','edit_stock_order'],
    stockOrderHandler:(route,request)=>{
      if(request.method()==='POST'){
        const draft=request.postDataJSON();
        expect(draft.revision).toBe(preference.revision);
        preference={symbols:draft.symbols,revision:draft.revision+1};
      }
      return json(route,preference);
    }});
  await login(page);
  await page.locator('[data-research-nav]').click();
  const rows=page.locator('#stock-body tr[data-index] .asset-cell b');
  await expect(rows).toHaveText(['招商银行','长江电力','紫金矿业']);
  await page.locator('#stock-search').fill('紫金矿业');
  await page.getByRole('button',{name:'排序设置',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'调整默认顺序'});
  await expect(dialog.locator('ol li')).toHaveCount(3);
  await dialog.locator('[data-symbol="sh601899"] .stock-order-grip').dragTo(
    dialog.locator('[data-symbol="sh600036"]'),{targetPosition:{x:110,y:8}});
  await dialog.getByRole('button',{name:'保存排序'}).click();
  await expect(dialog).toBeHidden();
  expect(preference.symbols).toEqual(['sh601899','sh600036','sh600900']);
  await expect(page.locator('#stock-search')).toHaveValue('紫金矿业');
  await page.locator('#stock-search').fill('');
  await expect(rows).toHaveCount(3);
  const sort=page.locator('[data-stock-sort="yield"]');
  await sort.click();
  await expect(sort.locator('..')).toHaveAttribute('aria-sort','descending');
  await expect(rows.first()).toHaveText('长江电力');
  await page.getByRole('button',{name:'回到默认顺序'}).click();
  await expect(rows.first()).toHaveText('紫金矿业');
  await page.reload();
  await expect(rows.first()).toHaveText('紫金矿业');
  expect(state.unexpected).toEqual([]);
});
