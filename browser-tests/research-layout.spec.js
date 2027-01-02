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
    if (url.pathname === '/functions/v1/dashboard-api/overview') {
      if (state.overviewNetworkError) return route.abort('failed');
      if (state.overviewStatus) return json(route, { error: 'dashboard_not_ready' }, state.overviewStatus);
      return json(route, {
        version: 'local-fixed-version-1', generated_at: '2026-10-10T10:00:00Z',
        runtime: state.runtime || null, market_dates: state.marketDates || [], publication: state.publication || {label:'数据正常',tone:'good',markets:[],details:[]},
        completeness: { asset_catalog_valid: true }, permissions: ['view_dashboard', 'view_fundamentals', 'edit_configuration'],
        review: state.reviewSummary,
        assets: state.incompleteCatalog ? assets.slice(0, 1) : (state.customAssets || assets),
        style_compass: state.styleCompass || [], allocation: state.allocation
      });
    }
    if (url.pathname === '/functions/v1/dashboard-api/data-status') {
      if (state.statusHandler) return state.statusHandler(route);
      if (state.statusGate) await state.statusGate;
      if (state.statusFailure) return route.abort('failed');
      return json(route,{version:'local-fixed-version-1',generated_at:'2026-10-10T10:00:00Z',runtime:state.runtime || null,publication:state.publication || {label:'数据正常',tone:'good',markets:[],details:[]}});
    }
    if (url.pathname.startsWith('/functions/v1/dashboard-api/asset/')) {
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
    if (['/', '/dashboard_data_query.js', '/dashboard_data_query.css', '/dashboard_stock_query.js', '/dashboard_stock_query.css', '/dashboard_stock_observation.css', '/dashboard_stock_observation.js', '/dashboard_stock_order.js', '/dashboard_stock_order.css', '/dashboard_research.js', '/dashboard_research.css', '/dashboard_cache.js', '/dashboard_review.js', '/dashboard_review.css', '/dashboard_auth.js', '/dashboard_quarterly.js', '/dashboard_annual.js', '/dashboard_annual.css', '/dashboard_runtime.js'].includes(url.pathname)) return route.continue();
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


const fs = require('fs');
const evidence=process.env.STOCK_RESEARCH_EVIDENCE || '/tmp/stock-research-acceptance';fs.mkdirSync(evidence,{recursive:true});
const years=Array.from({length:10},(_,i)=>2016+i);
const row=Object.fromEntries(['revenue','net_profit','deducted_net_profit','roe','free_cashflow','gross_margin','operating_cashflow','capital_expenditure','asset_liability_ratio','monetary_funds','dividend_per_share','payout_ratio'].map((key,i)=>[key,{value:key==='dividend_per_share'?1:['roe','gross_margin','asset_liability_ratio','payout_ratio'].includes(key)?12:(i+1)*1e10,sources:[]}]));
const annual={schema_version:1,layout:'nonfinancial',latest_year:2025,years,rows:Object.fromEntries(years.map(y=>[y,row])),statistics:{},comparison:{}};
const quarter={status:'已计算',years:[2025,2026],metrics:Object.fromEntries(['net_profit','deducted_net_profit','revenue','operating_cashflow','roe','asset_liability_ratio'].map((key,i)=>[key,{label:['归母净利润','扣非归母净利润','营业总收入','经营现金流净额','加权平均ROE','资产负债率'][i],years:[2025,2026].map(y=>({quarters:[1,2,3,4].map(q=>({value:i>=4?12:1e9,basis:i>=4?'quarter_end':'single_quarter',status:'已核验',source:{report_period:`${y}-03-31`,source:'隔离测试',announcement_date:`${y}-04-30`}})),year_value:i>=4?12:4e9,year_status:'已核验',year_quarter:4,comparison:{value:10,status:'已计算'}}))}])),dividends:{2025:{per_share:1.2,payout_ratio:40,status:'已核验'},2026:{per_share:1.2,payout_ratio:40,status:'已核验'}},top:{report_period:'2026Q3',announcement_date:'2026-10-30',dividend_year:2025,payout_year:2025,summary:Object.fromEntries(['net_profit','deducted_net_profit','revenue'].map(key=>[key,{value:1e10,comparison:{value:10,status:'已计算'}}])),dividend:{implemented_per_share:1.2,approved_per_share:0,approved_status:'暂无记录',dividend_yield:4,status:'全年已核验'},payout:{payout_ratio:40,status:'已核验'}}};
async function setup(page, annualDetails=annual){
 const custom=[assets[0],...Array.from({length:14},(_,i)=>({...assets[1],symbol:String(600900+i),name:i?'测试股票'+i:'长江电力',industry_template:'utility_concession'}))];
 const state=await mockBackend(page,{customAssets:custom,detailQuarterly:quarter,annualBySymbol:Object.fromEntries(custom.slice(1).map(a=>[a.symbol,annualDetails]))});await login(page);await expect(page.locator('main > .section .tabs')).toBeHidden();await page.locator('[data-research-nav]').click();await page.locator('#stock-body tr').first().click();await expect(page.locator('#pane-annual .av-kpis')).toBeVisible();return state;
}
test('prototype layout fits desktop and narrow viewports with consistent value hierarchy',async({page})=>{
 const errors=[];page.on('pageerror',e=>errors.push(e.message));await setup(page);
 for(const width of [1440,1149,800,799,390]){
  await page.setViewportSize({width,height:900});await page.evaluate(()=>scrollTo(0,0));
  expect(await page.locator('#detail-modal').evaluate(el=>el.tagName)).toBe('SECTION');
  await expect(page.locator('#detail-title')).toContainText('长江电力');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  const crowded=await page.locator('.stock-common > .metric-card').evaluateAll(list=>list.filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.textContent));expect(crowded).toEqual([]);
  expect(await page.locator('#pane-annual .av-kpis strong').first().evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(17);
  await page.screenshot({path:evidence+`/年度_${width}.png`});
  await page.locator('[data-pane="quarter"]').click();await expect(page.locator('#quarter-content')).not.toBeEmpty();await expect(page.locator('#stock-crumb')).toHaveText('/ 长江电力');await expect(page.locator('[data-pane="quarter"]')).toHaveClass(/active/);await page.screenshot({path:evidence+`/季度_${width}.png`});
  await page.locator('[data-pane="price"]').click();await expect(page.locator('#history-count')).toContainText('已加载');await page.screenshot({path:evidence+`/价格_${width}.png`});await page.locator('[data-pane="annual"]').click();
 }
 expect(errors).toEqual([]);
});
test('natural annual scroll survives switching and a collapsed picker stays reachable',async({page})=>{
 await page.setViewportSize({width:1149,height:769});await setup(page);
 await page.evaluate(()=>scrollTo(0,750));await expect(page.locator('#stock-page-header')).toHaveClass(/compact/);await page.evaluate(()=>new Promise(requestAnimationFrame));
 const before=await page.evaluate(()=>window.StockResearch.capturePosition());expect(before.module).toBeTruthy();
 await page.locator('#next-detail').click();await expect(page.locator('#detail-title')).toContainText('测试股票1');
 await expect.poll(()=>page.evaluate(()=>window.StockResearch.capturePosition().module)).toBe(before.module);
 expect(await page.evaluate(()=>scrollY)).toBeGreaterThan(200);
 await page.locator('#stock-collapse').click();const box=await page.locator('#stock-rail').boundingBox();expect(box.y).toBeGreaterThanOrEqual(0);await page.locator('#stock-rail').click();await expect(page.locator('#stock-picker')).toBeVisible();
 const header=await page.locator('#stock-page-header').boundingBox(),nav=await page.locator('.research-navigation').boundingBox();expect(header.y).toBeGreaterThanOrEqual(nav.y+nav.height);
 await expect(page.locator('.stock-compact-yield')).toBeVisible();await page.screenshot({path:evidence+'/年度_滚动冻结.png'});
});
test('cross menu browser history restores the visible page and current navigation',async({page})=>{
 await setup(page);await page.locator('#stock-back').click();await page.locator('[data-dd-page="data"]').click();await expect(page.locator('#financial-prototype')).toBeVisible();await page.locator('[data-research-nav]').click();await page.goBack();await expect(page.locator('#financial-prototype')).toBeVisible();await expect(page.locator('[data-dd-page="data"]')).toHaveAttribute('aria-current','page');await page.goForward();await expect(page.locator('#stock-research')).toBeVisible();
});
test('mobile picker traps focus, isolates background and restores focus without changing desktop preference',async({page})=>{
 await page.setViewportSize({width:390,height:900});await setup(page);await page.locator('#stock-rail').click();await expect(page.locator('#picker-search')).toBeFocused();expect(await page.locator('#stock-detail-host').evaluate(el=>el.inert)).toBe(true);await page.keyboard.press('Escape');await expect(page.locator('#stock-rail')).toBeFocused();expect(await page.locator('#stock-detail-host').evaluate(el=>el.inert)).toBe(false);await page.setViewportSize({width:1149,height:900});await expect(page.locator('#stock-picker')).toBeVisible();
});


test('annual chart tooltip stays on one line per value and flips at the viewport edge',async({page})=>{
 const errors=[];page.on('pageerror',error=>errors.push(error.message));
 await page.setViewportSize({width:390,height:769});await setup(page);
 const canvas=page.locator('#pane-annual canvas').first();
 await canvas.scrollIntoViewIfNeeded();
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 const chart=await canvas.boundingBox(),pointerX=chart.x+chart.width-5;
 await page.mouse.move(pointerX,chart.y+55);
 const tip=page.locator('#pane-annual .av-tip');await expect(tip).toBeVisible();
 await expect(tip).toHaveCSS('white-space','nowrap');
 const box=await tip.boundingBox();expect(box.x).toBeGreaterThanOrEqual(8);expect(box.y).toBeGreaterThanOrEqual(8);
 expect(box.x+box.width).toBeLessThan(pointerX);expect(box.y+box.height).toBeLessThanOrEqual(761);
 expect(await tip.locator('div').evaluateAll(rows=>rows.every(row=>row.scrollWidth<=row.clientWidth+1))).toBe(true);
 await page.mouse.move(0,0);await expect(tip).toBeHidden();
 expect(errors).toEqual([]);
});

test('annual earnings charts use published growth values and switch the profit data together', async({page})=>{
 const latest = {...row,
  revenue_yoy:{value:12.34,sources:[]},
  net_profit_yoy:{value:-4.56,sources:[]},
  deducted_net_profit_yoy:{value:7.89,sources:[]},
 };
 await setup(page,{...annual,rows:{...annual.rows,2025:latest}});
 const earnings=page.locator('#pane-annual .av-earnings');
 const charts=earnings.locator('canvas:visible');
 const data=chart=>chart.evaluate(canvas=>JSON.parse(canvas.dataset.avChart).list);
 const revenue=await data(charts.first());
 expect(revenue[1]).toMatchObject({label:'同比增长率',unit:'%',color:'#a66b00'});
 expect(revenue[1].values.slice(-2)).toEqual([null,12.34]);
 expect((await data(charts.last())).map(series=>series.values.at(-1))).toEqual([200,-4.56]);
 const adjusted=earnings.getByRole('button',{name:'扣非归母净利润'});
 await adjusted.click();
 await expect(adjusted).toHaveAttribute('aria-pressed','true');
 await expect(charts).toHaveCount(2);
 expect((await data(charts.last())).map(series=>series.values.at(-1))).toEqual([300,7.89]);
 await charts.last().scrollIntoViewIfNeeded();
 const chart=await charts.last().boundingBox();
 await charts.last().hover({position:{x:chart.width-45,y:65}});
 const tip=page.locator('#pane-annual .av-tip');
 await expect(tip).toContainText('扣非归母净利润：300.00 亿元');
 await expect(tip).toContainText('同比增长率：+7.89%');
 await charts.last().hover({position:{x:52,y:65}});
 await expect(tip).toContainText('同比增长率：—');
 await page.locator('[data-pane="quarter"]').click();
 await page.locator('#next-detail').click();
 await page.locator('[data-pane="annual"]').click();
 await expect(adjusted).toHaveAttribute('aria-pressed','true');
 await page.locator('#stock-back').click();
 await page.locator('#stock-body tr').first().click();
 await expect(earnings.getByRole('button',{name:'归母净利润',exact:true})).toHaveAttribute('aria-pressed','true');
});
