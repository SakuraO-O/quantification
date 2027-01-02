/*
 * Trend Observer dashboard runtime.
 *
 * Project endpoints come from dashboard_config.js.  Auth is handled by
 * dashboard_auth.js; only the public publishable key may be stored locally.
 */
(() => {
  "use strict";

  const EXTRA_MOCK_INDICES = [
    {name:"中证A500",code:"000510",date:"2026-07-10",close:5188.42,day:-1.12,pe:16.82,pep:63.2,value:"合理",advice:"可新增",status:"健康上升",short:"短期震荡",mid:"中期上升",long:"长期上升",ytd:7.6,w:-1.1,m:2.8,y:18.2,y3:25.1,ma120:5030.1,ma200:4882.3,s120:1.2,s200:2.3},
    {name:"中证消费",code:"000932",date:"2026-07-10",close:12640.18,day:-0.84,pe:25.41,pep:41.8,value:"合理",advice:"可新增",status:"趋势修复",short:"短期强势",mid:"中期修复",long:"长期上升",ytd:4.1,w:0.3,m:3.5,y:10.4,y3:-2.8,ma120:12320.2,ma200:12110.6,s120:0.7,s200:0.5},
    {name:"全指医药",code:"000991",date:"2026-07-10",close:10442.37,day:-1.36,pe:31.27,pep:34.6,value:"低估",advice:"观察等待",status:"趋势修复",short:"短期震荡",mid:"中期修复",long:"长期修复",ytd:6.9,w:-0.4,m:4.2,y:8.5,y3:-16.2,ma120:10220.4,ma200:10310.7,s120:0.8,s200:-0.2},
    {name:"纳斯达克100",code:"NDX100",date:"2026-07-09",close:24612.8,day:0.31,pe:32.14,pep:84.3,value:"高估",advice:"仅持有",status:"健康上升",short:"短期强势",mid:"中期上升",long:"长期上升",ytd:9.8,w:1.4,m:3.1,y:17.7,y3:61.3,ma120:23210.5,ma200:22480.2,s120:1.4,s200:2.1},
    {name:"标普500",code:"SPX",date:"2026-07-09",close:6942.11,day:0.18,pe:24.63,pep:79.1,value:"高估",advice:"仅持有",status:"健康上升",short:"短期震荡",mid:"中期上升",long:"长期上升",ytd:7.2,w:0.9,m:2.4,y:13.6,y3:44.8,ma120:6720.7,ma200:6540.3,s120:1.0,s200:1.6}
  ];

  const runtimeState = {
    apiBase: "",
    portfolioApiBase: "",
    token: "",
    version: null,
    reviewRevision: null,
    source: "mock",
    histories: new Map(),
    historyRanges: new Map(),
    detailErrors: new Map(),
    detailRequests: new Map(),
    detailControllers: new Map(),
    fundamentalDetails: new Map(),
    historyCache: new Map(),
    permissions: new Set(["view_dashboard", "view_fundamentals", "edit_configuration"])
  };
  // Mock is a precomputed fixture. It intentionally contains display results,
  // not browser-side allocation or style rules.
  const MOCK_ALLOCATION = {
    rows: [
      {category:"海外", target_amount:200000, target_ratio:20, actual_amount:180000, actual_ratio:18, deviation:-2, deviation_state:"均衡", theoretical_adjustment_amount:20000},
      {category:"红利", target_amount:200000, target_ratio:20, actual_amount:265000, actual_ratio:26.5, deviation:6.5, deviation_state:"明显超配", theoretical_adjustment_amount:-65000},
      {category:"成长", target_amount:200000, target_ratio:20, actual_amount:245000, actual_ratio:24.5, deviation:4.5, deviation_state:"关注", theoretical_adjustment_amount:-45000},
      {category:"债券", target_amount:250000, target_ratio:25, actual_amount:170000, actual_ratio:17, deviation:-8, deviation_state:"明显低配", theoretical_adjustment_amount:80000},
      {category:"大宗商品", target_amount:100000, target_ratio:10, actual_amount:85000, actual_ratio:8.5, deviation:-1.5, deviation_state:"均衡", theoretical_adjustment_amount:15000},
      {category:"现金", target_amount:50000, target_ratio:5, actual_amount:55000, actual_ratio:5.5, deviation:0.5, deviation_state:"均衡", theoretical_adjustment_amount:-5000}
    ],
    summary: {text:"红利实际占比26.5%，较目标高6.5个百分点；债券低配8.0个百分点，是当前最需要补足的类别。", total_amount:1000000},
    updated_at:null,
    target_data_date:"2026-07-09", actual_data_date:"2026-07-10",
    data_date:"2026-07-10"
  };
  const MOCK_COMPASS = [
    {left:"红利低波", right:"创业板100", date:"2026-07-10", score:-100, direction:"偏右", recommendation:"暂不倾斜", recommendationReason:"占优侧投资建议为“仅持有”，未通过新增约束。", leftReturns:[-6.8,-12.4,-18.1], rightReturns:[0,0,0], d:[-6.8,-12.4,-18.1], lp:45.22, rp:null, la:"暂停参与", ra:"仅持有"},
    {left:"国证自由现金流", right:"科创50", date:"2026-07-10", score:-100, direction:"偏右", recommendation:"暂不倾斜", recommendationReason:"占优侧投资建议为“仅持有”，未通过新增约束。", leftReturns:[-8.2,-16.3,-20.5], rightReturns:[0,0,0], d:[-8.2,-16.3,-20.5], lp:28.4, rp:99.65, la:"优先新增", ra:"仅持有"},
    {left:"沪深300", right:"中证500", date:"2026-07-10", score:-59, direction:"偏右", recommendation:"暂不倾斜", recommendationReason:"占优侧投资建议为“仅持有”，未通过新增约束。", leftReturns:[-4.59,-3.83,-6.81], rightReturns:[0,0,0], d:[-4.59,-3.83,-6.81], lp:78.13, rp:82.94, la:"仅持有", ra:"仅持有"}
  ];
  runtimeState.allocation = MOCK_ALLOCATION;
  window.__trendDashboardRuntime = runtimeState;

  const injected = window.TREND_DASHBOARD_CONFIG || {};
  runtimeState.apiBase = String(injected.apiBase || localStorage.getItem("trend-dashboard-api-base") || "").replace(/\/$/, "");
  runtimeState.portfolioApiBase = String(injected.portfolioApiBase || "").replace(/\/$/, "");

  const loading = document.createElement("section");
  loading.id = "dashboard-loading";
  loading.hidden = true;
  loading.setAttribute("role", "status");
  document.querySelector(".topbar").after(loading);
  const loadingStyle = document.createElement("style");
  loadingStyle.textContent = `body.dashboard-pending main,body.dashboard-pending #stock-detail-page,body.dashboard-pending #financial-prototype{display:none!important}#dashboard-loading:not([hidden]){max-width:1460px;margin:24px auto;padding:32px 22px;color:#60778c}#dashboard-loading[data-error=true]{color:#b73535}`;
  document.head.append(loadingStyle);
  function pendingOverview(message, failed = false) {
    document.body.classList.add("dashboard-pending");
    loading.hidden = false;
    loading.dataset.error = String(failed);
    loading.replaceChildren(document.createTextNode(message));
    if (failed) {
      const retry = document.createElement("button");
      retry.textContent = "重试"; retry.onclick = () => loadOverview(); loading.append(" ", retry);
    }
    const nav = document.querySelector(".dd-navigation");
    if (nav) { nav.hidden = false; nav.inert = true; }
  }
  function readyOverview() {
    document.body.classList.remove("dashboard-pending"); loading.hidden = true;
    const nav = document.querySelector(".dd-navigation"); if (nav) nav.inert = false;
  }

  const numberOr = (value, fallback = null) => {
    if (value === null || value === undefined || value === "") return fallback;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  };
  const returnPercent = value => {
    const parsed = numberOr(value);
    return parsed === null ? null : parsed * 100;
  };
  const displayCode = symbol => String(symbol || "").replace(/^(sh|sz|hk)(?=\d)/i, "");
  const escapeHtml = value => String(value ?? "—").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
  const safeExternalHref = value => {
    try {
      const url = new URL(String(value));
      return ["http:", "https:"].includes(url.protocol) ? escapeHtml(url.href) : null;
    } catch {
      return null;
    }
  };
  const safeBadge = value => value == null || value === "" ? "—" : `<span class="badge ${tone(value)}">${escapeHtml(value)}</span>`;
  const safeTrendBadge = value => ["数据不足","数据预热","估值数据缺失",null,""].includes(value)
    ? `<span class="muted" title="${escapeHtml(value || "数据不足")}">-</span>` : safeBadge(value);
  const safeStatusCard = (label, value) => `<div class="pillar-card"><small>${escapeHtml(label)}</small>${safeBadge(value)}</div>`;
  const templateAlias = template => ({
    utility_concession: "utility",
    resource_cycle: "resource",
    durable_manufacturing: "consumer"
  })[template] || template || "consumer";
  const templateAnchor = template => ({
    utility_concession: "公用事业与特许经营",
    resource_cycle: "资源周期",
    durable_manufacturing: "耐用消费制造",
    bank: "银行",
    telecom: "通信运营",
    insurance: "保险与综合金融"
  })[template] || "行业经营";

  let publicationPacket = null;
  let publicationGeneration = 0;
  let publicationRequest = 0;

  function setSourceStatus(source, message) {
    runtimeState.source = source;
    const publication = document.querySelector("#dashboard-publication-status");
    if (publication) publication.hidden = source !== "api";
    const meta = document.querySelector(".topmeta");
    if (!meta) return;
    const badge = document.createElement("span");
    badge.id = "dashboard-source";
    badge.className = "source-pill " + (source === "api" ? "api" : source === "error" ? "error" : source === "loading" ? "loading" : "mock");
    badge.textContent = message;
    badge.title = source === "api"
      ? "数据来自已鉴权的 Supabase Edge API"
      : source === "mock" ? "本地演示数据" : "正在读取已鉴权的正式数据";
    const navigation = meta.querySelector(".dd-navigation");
    const parts = navigation ? [navigation] : [];
    if (source !== "api") parts.push(badge);
    if (source !== "api") publicationPacket = null;
    if (source === "api") {
      const logout = document.createElement("button");
      logout.className = "source-pill source-pill-button";
      logout.id = "dashboard-logout";
      logout.type = "button";
      logout.textContent = "退出";
      parts.push(logout);
    }
    const reviewEntry = document.querySelector("#review-entry");
    if (reviewEntry) parts.unshift(reviewEntry);
    meta.replaceChildren(...parts);
  }

  function mapAsset(asset, type) {
    const fallback = (type === "index" ? indices : stocks).find(item => item.name === asset.name) || {};
    const assessment = asset.fundamental_assessment || {};
    const delayed = asset.data_status === "delayed";
    const unavailable = delayed && !asset.price_available;
    // API payload is authoritative: missing fields must not inherit fabricated Mock values.
    const currentNumber = value => unavailable ? null : numberOr(value);
    const currentText = (value, fallbackText = "数据延迟") => unavailable ? fallbackText : value || "数据不足";
    return {
      ...fallback,
      name: asset.name || fallback.name || asset.symbol,
      code: asset.symbol || fallback.code,
      industry: asset.industry || asset.sector || (asset.industry_template ? templateAnchor(asset.industry_template) : ""),
      comparisonIndustry:asset.comparison_industry||null,
      industryIsTemplate: !asset.industry && !asset.sector && !!asset.industry_template,
      date: unavailable ? "—" : asset.trade_date || "—",
      dataStatus: asset.data_status || "current",
      dataIssue: asset.data_issue || null,
      lastValidDate: asset.last_valid_trade_date || null,
      close: currentNumber(asset.close),
      day: unavailable ? null : returnPercent(asset.daily_return),
      pe: currentNumber(asset.pe),
      pb: currentNumber(asset.pb),
      marketCap: currentNumber(asset.market_cap),
      valuation: asset.valuation || null,
      peHistory: asset.pe_history || null,
      pep: unavailable ? null : numberOr(asset.pe_percentile),
      value: currentText(asset.valuation_status),
      advice: unavailable && type === "stock" ? null : currentText(asset.investment_advice, "暂不判断"),
      status: unavailable && type === "stock" ? null : currentText(asset.overall_status),
      short: unavailable && type === "stock" ? null : currentText(asset.short_trend),
      mid: unavailable && type === "stock" ? null : currentText(asset.mid_trend),
      long: unavailable && type === "stock" ? null : currentText(asset.long_trend),
      ytd: unavailable ? null : returnPercent(asset.return_ytd),
      w: unavailable ? null : returnPercent(asset.return_1w),
      m: unavailable ? null : returnPercent(asset.return_1m),
      y: unavailable ? null : returnPercent(asset.return_1y),
      y3: unavailable ? null : returnPercent(asset.return_3y),
      y3Total: unavailable ? null : returnPercent(asset.total_return_3y),
      totalReturnStatus: escapeHtml(unavailable ? "数据延迟" : asset.total_return_3y_status || "数据不足"),
      ma120: currentNumber(asset.ma120),
      ma200: currentNumber(asset.ma200),
      s120: unavailable ? null : returnPercent(asset.ma120_slope_20d),
      s200: unavailable ? null : returnPercent(asset.ma200_slope_40d),
      div: numberOr(asset.last_year_dividend),
      yield: unavailable ? null : numberOr(asset.dividend_yield),
      dividendFiscalYear: asset.dividend_fiscal_year || null,
      dividendReferenceIssue: asset.dividend_reference_issue || null,
      implementedDividend: asset.implemented_dividend_per_share, approvedDividend: asset.approved_dividend_per_share,
      implementedDividendStatus: asset.implemented_dividend_status, approvedDividendStatus: asset.approved_dividend_status,
      dividendDetailIssue: asset.dividend_detail_issue,
      dividendYieldStatus: asset.dividend_yield_status || "数据不足",
      dividendYieldIssue: asset.dividend_yield_issue || null,
      dividendScopeStatus: asset.dividend_scope_status || "",
      dividendSafety: assessment.dividend_safety_status || asset.dividend_safety_status || "数据不足",
      fund: assessment.fundamental_status || asset.fundamental_status || "数据不足",
      period: asset.latest_financial_report_period || null,
      reportIssue: asset.latest_financial_report_issue || null,
      priceAdjustment: asset.price_adjustment || null,
      priceBasisDate: asset.price_basis_date || asset.last_valid_trade_date || asset.trade_date,
      announce: asset.latest_announcement_date || "数据不足",
      template: templateAlias(asset.industry_template) || fallback.template,
      sourceTemplate: asset.industry_template,
      anchor: fallback.anchor || templateAnchor(asset.industry_template),
      change: assessment.main_risk || "数据不足",
      assessment
    };
  }

  function applyOverview(payload) {
    runtimeState.permissions = new Set(["view_dashboard", "view_fundamentals", "edit_configuration"]);
    runtimeState.stockOrderEnabled = payload.permissions?.includes("edit_stock_order") === true;
    const assets = Array.isArray(payload.assets) ? payload.assets : [];
    const apiIndices = assets.filter(item => item.asset_type === "指数").map(item => mapAsset(item, "index"));
    const apiStocks = assets.filter(item => item.asset_type === "股票").map(item => mapAsset(item, "stock"));
    // The publisher owns the enabled catalogue. A client-side stock count
    // would reject a valid new version whenever the registry expands.
    if (!apiIndices.length || !apiStocks.length || payload.completeness?.asset_catalog_valid === false) {
      throw new Error(`资产清单不完整：指数 ${apiIndices.length}，股票 ${apiStocks.length}`);
    }
    const indexOrder = ["沪深300", "中证500", "中证A500", "创业板100", "科创50", "红利低波", "国证自由现金流", "恒生指数", "中证消费", "全指医药", "标普500", "纳斯达克100"];
    const indexRank = new Map(indexOrder.map((name, index) => [name, index]));
    apiIndices.sort((left, right) => (indexRank.get(left.name) ?? Number.MAX_SAFE_INTEGER) - (indexRank.get(right.name) ?? Number.MAX_SAFE_INTEGER));
    indices.splice(0, indices.length, ...apiIndices);
    stocks.splice(0, stocks.length, ...apiStocks);

    setAllocation(payload.allocation);

    const compass = Array.isArray(payload.style_compass) ? payload.style_compass : [];
    const publishedPairs = compass.map(item => ({
        left: item.left && item.left.name,
        right: item.right && item.right.name,
        date: item.as_of_date || "—",
        leftReturns: [20, 60, 120].map(window => returnPercent(item[`return_${window}d_left`])),
        rightReturns: [20, 60, 120].map(window => returnPercent(item[`return_${window}d_right`])),
        d: [20, 60, 120].map(window => returnPercent(item[`return_${window}d_diff`])),
        score: numberOr(item.score),
        direction: item.direction || "数据不足",
        recommendation: item.recommendation || "数据不足",
        recommendationReason: item.recommendation_reason || "服务端未提供风格建议说明。",
        lp: numberOr(item.left && item.left.pe_percentile),
        rp: numberOr(item.right && item.right.pe_percentile),
        la: item.left && item.left.investment_advice || "数据不足",
        ra: item.right && item.right.investment_advice || "数据不足"
      }));
    const publishedKeys = new Set(publishedPairs.map(pair => `${pair.left}|${pair.right}`));
    const unavailablePairs = MOCK_COMPASS.filter(pair => !publishedKeys.has(`${pair.left}|${pair.right}`))
      .map(pair => ({
        left: pair.left, right: pair.right, date: "—", score: null,
        direction: "数据不足", recommendation: "数据不足", recommendationReason: "服务端未提供该比较组数据。",
        leftReturns: [null, null, null], rightReturns: [null, null, null], d: [null, null, null],
        lp: null, rp: null, la: "数据不足", ra: "数据不足"
      }));
    pairs.splice(0, pairs.length, ...publishedPairs, ...unavailablePairs);
    if (runtimeState.version !== payload.version) {
      runtimeState.histories.clear();
      runtimeState.historyCache.clear();
      runtimeState.historyRanges.clear();
      runtimeState.fundamentalDetails.clear();
      runtimeState.detailErrors.clear();
    }
    if (runtimeState.reviewRevision !== (payload.review?.revision ?? null)) {
      runtimeState.fundamentalDetails.clear();
      runtimeState.detailErrors.clear();
      detailGeneration += 1;
    }
    runtimeState.reviewRevision = payload.review?.revision ?? null;
    runtimeState.version = payload.version || null;
    runtimeState.completeness = payload.completeness || {};
    publicationGeneration += 1;
    renderPublicationStatus(payload);
  }

  function publicationTime(value, missing = "—") {
    const date = value ? new Date(value) : null;
    if (!date || !Number.isFinite(+date)) return missing;
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
      timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit",
      hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"
    }).formatToParts(date).map(part => [part.type,part.value]));
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
  }

  function renderPublicationStatus(payload, unavailable = false) {
    if (payload.version !== runtimeState.version) return;
    const sameVersion = publicationPacket?.version === payload.version;
    const checkedAt = payload.runtime?.checked_at || (sameVersion ? publicationPacket.runtime?.checked_at : null);
    publicationPacket = {...payload, runtime:{...payload.runtime,checked_at:checkedAt}};
    let host = document.querySelector("#dashboard-publication-status");
    if (!host) {
      host = document.createElement("section");
      host.id = "dashboard-publication-status";
      host.className = "publication-strip";
      host.setAttribute("aria-label", "数据规则说明");
      host.innerHTML = `<div class="publication-mainline">
        <span class="publication-status" role="status"></span>
        <span class="publication-timestamp">发布时间 <time data-publication-time></time></span>
        <span class="publication-timestamp">最近检查 <time data-publication-checked></time></span>
        <span class="publication-version">数据版本 <code data-publication-version></code></span>
        <button class="publication-text-button" type="button" aria-expanded="false" aria-controls="publication-details">展开明细<span aria-hidden="true">⌄</span></button>
      </div>
      <div id="publication-details" hidden><div class="publication-marketline"></div>
        <section class="publication-exceptions"><h3>异常明细说明</h3><dl></dl></section>
        <section class="publication-help"><h3>统计规则说明</h3><dl>
          <dt>发布时间</dt><dd>当前展示的数据版本生成时间。</dd>
          <dt>最近检查</dt><dd>后台最近一次成功完成检查的时间。</dd>
          <dt>行情截止日</dt><dd>当前版本实际采用的各市场交易日期，按当地交易日显示。</dd>
          <dt>数据版本</dt><dd>用于识别当前展示的数据，便于核对更新记录。</dd>
        </dl></section>
      </div>`;
      const button = host.querySelector("button");
      button.addEventListener("click", () => {
        const details = host.querySelector("#publication-details");
        details.hidden = !details.hidden;
        button.setAttribute("aria-expanded",String(!details.hidden));
        button.innerHTML = details.hidden ? '展开明细<span aria-hidden="true">⌄</span>' : '收起明细<span aria-hidden="true">⌃</span>';
      });
      document.querySelector("main")?.prepend(host);
    }
    const view = payload.publication || {label:"运行状态未知",tone:"muted",markets:[],details:[]};
    const status = host.querySelector(".publication-status");
    status.textContent = unavailable ? "运行状态未知" : view.label;
    status.dataset.tone = unavailable ? "muted" : view.tone;
    host.querySelector("[data-publication-time]").textContent = publicationTime(payload.generated_at);
    host.querySelector("[data-publication-checked]").textContent = publicationTime(checkedAt,"暂无记录");
    const code = host.querySelector("[data-publication-version]");
    code.textContent = String(payload.version || "—").slice(0,8);
    code.title = payload.version || "—";
    const markets = host.querySelector(".publication-marketline");
    markets.innerHTML = `<span class="market-heading">行情截止日</span>` + (view.markets || []).map(item =>
      `<span class="market-date">${escapeHtml(item.label)} <time>${escapeHtml(item.date || "—")}</time><span class="market-flags">${(item.flags || []).map(flag => `<span class="market-flag ${flag === "数据延迟" ? "market-delay" : ""}">${escapeHtml(flag)}</span>`).join("")}</span></span>`
    ).join("") + '<span class="market-heading">各市场当地交易日</span>';
    const details = [...(view.details || [])];
    if (unavailable || !payload.publication) details.unshift({kind:"运行状态未知",text:"运行状态接口暂时不可用，保留当前已发布版本、已知行情日期及成功检查记录。"});
    const exceptions = host.querySelector(".publication-exceptions");
    exceptions.hidden = details.length === 0;
    exceptions.querySelector("dl").innerHTML = details.map(item => `<dt>${escapeHtml(item.kind)}</dt><dd>${item.occurred_at ? escapeHtml(publicationTime(item.occurred_at)) + " " : ""}${escapeHtml(item.text)}</dd>`).join("");
  }

  function renderAll() {
    window.renderAllocation();
    window.renderCompass();
    renderFocus();
    renderIndex();
    renderStock();
  }

  const CATEGORY_ORDER = ["海外", "红利", "成长", "债券", "大宗商品", "现金"];
  const categoryRank = new Map(CATEGORY_ORDER.map((name, index) => [name, index]));
  const isAllocationPacket = (allocation) => {
    const rows = allocation?.rows;
    return Array.isArray(rows) && rows.length === CATEGORY_ORDER.length &&
      new Set(rows.map((row) => row?.category)).size === CATEGORY_ORDER.length &&
      rows.every((row) =>
        CATEGORY_ORDER.includes(row?.category) &&
        [
          "target_ratio",
          "actual_amount",
          "actual_ratio",
          "deviation",
          "theoretical_adjustment_amount",
        ]
          .every((key) =>
            Object.hasOwn(row, key) &&
            (row[key] === null || numberOr(row[key]) !== null)
          )
      );
  };
  let allocationSort = { key: "category", direction: "asc" };
  let allocationSaving = false, allocationToastTimer;
  function setAllocation(allocation) {
    runtimeState.allocation = isAllocationPacket(allocation) ? allocation : null;
    const saved = new Map(
      (runtimeState.allocation?.rows || []).map((row) => [row.category, row]),
    );
    categories.forEach((category) => {
      const row = saved.get(category.name);
      category.target = numberOr(row?.target_ratio);
      category.actual = numberOr(row?.actual_amount);
    });
  }
  const allocationNumber = (value, digits = 2) =>
    value === null ? "—" : new Intl.NumberFormat("zh-CN", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }).format(Object.is(value, -0) ? 0 : value);
  const allocationSigned = (value, digits = 2) =>
    value === null
      ? "—"
      : `${value > 0 ? "+" : ""}${allocationNumber(value, digits)}`;
  function allocationToast(text) {
    let notice = document.querySelector("#allocation-toast");
    if (!notice) {
      notice = document.createElement("div");
      notice.id = "allocation-toast";
      notice.className = "allocation-toast";
      notice.setAttribute("role", "status");
      notice.setAttribute("aria-atomic", "true");
      document.body.append(notice);
    }
    clearTimeout(allocationToastTimer);
    notice.textContent = text;
    if (text) {
      allocationToastTimer = setTimeout(() => notice.textContent = "", 3000);
    }
  }
  window.renderAllocation = function renderAllocationWithConfiguredOrder() {
    const source = new Map(
      (runtimeState.allocation?.rows || []).map((row) => [row.category, row]),
    );
    const colors = new Map(
      categories.map((category) => [category.name, category.color]),
    );
    const rows = CATEGORY_ORDER.map((name) => {
      const row = source.get(name);
      return {
        name,
        color: colors.get(name),
        target: numberOr(row?.target_ratio),
        actual: numberOr(row?.actual_ratio),
        deviation: numberOr(row?.deviation),
        state: row?.deviation_state || "未配置",
        adjust: numberOr(row?.theoretical_adjustment_amount),
        targetAmount: numberOr(row?.target_amount),
        amount: numberOr(row?.actual_amount),
      };
    });
    for (const [type, key] of [["target", "target"], ["actual", "actual"]]) {
      const stack = document.querySelector(`#${type}-stack`);
      stack.innerHTML = rows.every((row) => row[key] !== null)
        ? rows.map((row) =>
          `<div class="stack-seg" data-cat="${
            escapeHtml(row.name)
          }" data-allocation-tooltip="${escapeHtml(row.name)} ${
            allocationNumber(row[key], 1)
          }%" style="width:${row[key]}%"><span>${
            allocationNumber(row[key], 1)
          }%</span></div>`
        ).join("")
        : '<span class="allocation-empty">未配置</span>';
      document.querySelector(`[data-allocation-${type}-date]`).textContent =
        runtimeState.allocation?.[`${type}_data_date`] || "-";
    }
    bindAllocationTooltips();
    document.querySelector("#alloc-legend").innerHTML = rows.map((row) =>
      `<span><i style="background:${row.color}"></i>${
        escapeHtml(row.name)
      }</span>`
    ).join("");
    const sorted = [...rows].sort((a, b) => {
      if (allocationSort.key === "category") {
        return categoryRank.get(a.name) - categoryRank.get(b.name);
      }
      const left = a[allocationSort.key], right = b[allocationSort.key];
      if (left === null || right === null) {
        return left === right
          ? categoryRank.get(a.name) - categoryRank.get(b.name)
          : left === null
          ? 1
          : -1;
      }
      return (left - right) * (allocationSort.direction === "asc" ? 1 : -1) ||
        categoryRank.get(a.name) - categoryRank.get(b.name);
    });
    document.querySelectorAll("[data-allocation-sort]").forEach((button) => {
      const active = allocationSort.key === button.dataset.allocationSort;
      const label = button.textContent.replace(/[ ↕↑↓]+$/, "");
      button.textContent = `${label} ${
        active ? (allocationSort.direction === "asc" ? "↑" : "↓") : "↕"
      }`;
      button.classList.toggle("active", active);
      button.closest("th").setAttribute(
        "aria-sort",
        active
          ? (allocationSort.direction === "asc" ? "ascending" : "descending")
          : "none",
      );
    });
    document.querySelector("#allocation-body").innerHTML = sorted.map((row) =>
      `<tr><td><i class="category-dot" style="background:${row.color}"></i>${
        escapeHtml(row.name)
      }</td><td class="num">${
        row.target === null ? "—" : allocationNumber(row.target, 1) + "%"
      }</td><td class="num">${
        row.actual === null ? "—" : allocationNumber(row.actual, 1) + "%"
      }</td><td class="num ${
        row.deviation > 0 ? "pos" : row.deviation < 0 ? "neg" : ""
      }">${allocationSigned(row.deviation, 1)}${
        row.deviation === null ? "" : "pp"
      }</td><td><span class="badge ${
        /^明显/.test(row.state) ? "risk" : row.state === "关注" ? "warn" : "info"
      }">${escapeHtml(row.state)}</span></td><td class="num">${
        allocationSigned(row.adjust)
      }</td><td class="num">${
        allocationNumber(row.targetAmount)
      }</td><td class="num">${allocationNumber(row.amount)}</td></tr>`
    ).join("");
  };

  function bindAllocationTooltips() {
    const tooltipId = "dashboard-allocation-tooltip";
    const hide = () => document.querySelector(`#${tooltipId}`)?.remove();
    document.querySelectorAll("[data-allocation-tooltip]").forEach(segment => {
      const show = event => {
        let tooltip = document.querySelector(`#${tooltipId}`);
        if (!tooltip) {
          tooltip = document.createElement("div");
          tooltip.id = tooltipId;
          tooltip.className = "chart-tooltip";
          document.body.appendChild(tooltip);
        }
        tooltip.textContent = segment.dataset.allocationTooltip || "";
        tooltip.style.left = `${Math.min(event.clientX + 14, window.innerWidth - 180)}px`;
        tooltip.style.top = `${Math.min(event.clientY + 14, window.innerHeight - 60)}px`;
      };
      segment.onpointerenter = show;
      segment.onpointermove = show;
      segment.onpointerleave = hide;
    });
  }

  function updateTargetTotalHint() {
    const hint = document.querySelector("#target-total");
    const values = [...document.querySelectorAll("[data-edit-index]")].map(input => numberOr(input.value, 0));
    const total = values.reduce((sum, value) => sum + value, 0);
    const valid = Math.abs(total - 100) < 1e-8;
    if (hint) {
      hint.textContent = `目标配置合计：${total.toFixed(1)}%${valid ? "" : "（必须等于100%）"}`;
      hint.classList.toggle("invalid", !valid);
    }
    return valid;
  }

  window.openEdit = function openAllocationEditor(mode) {
    if (allocationSaving) return;
    editMode = mode;
    const target = mode === "target",
      rows = new Map(
        (runtimeState.allocation?.rows || []).map((row) => [row.category, row]),
      );
    document.querySelector("#edit-title").textContent = target
      ? "编辑目标比例"
      : "编辑实际金额";
    const today = new Date().toLocaleDateString("en-CA", {
      timeZone: "Asia/Shanghai",
    });
    document.querySelector("#edit-grid").innerHTML =
      '<span class="edit-column-label">配置类别</span>' +
      `<span class="edit-column-label">${
        target ? "目标配置比例（%）" : "实际金额（元）"
      }</span>` + CATEGORY_ORDER.map((name, index) => {
        const value = numberOr(
          rows.get(name)?.[target ? "target_ratio" : "actual_amount"],
        );
        const color = categories.find((item) => item.name === name)?.color;
        return `<div class="edit-row"><label for="allocation-input-${index}"><i class="category-dot" style="background:${color}"></i>${name}</label><input id="allocation-input-${index}" type="number" min="0" ${
          target ? 'max="100" step="0.1"' : 'step="0.01"'
        } data-edit-index="${index}" required value="${
          value === null ? "" : value
        }" aria-describedby="edit-error"></div>`;
      }).join("") +
      (target
        ? '<div class="target-total" id="target-total" aria-live="polite"></div>'
        : "") +
      `<div class="edit-row"><label for="edit-date">数据日期</label><input type="date" id="edit-date" value="${today}" required aria-describedby="edit-error"></div>`;
    document.querySelectorAll("#edit-grid input").forEach((input) =>
      input.addEventListener("input", () => {
        input.removeAttribute("aria-invalid");
        if (target) updateTargetTotalHint();
      })
    );
    if (target) updateTargetTotalHint();
    document.querySelector("#edit-error").textContent = "";
    allocationToast("");
    document.querySelector("#edit-modal").showModal();
  };
  function allocationError(message, fields = []) {
    document.querySelector("#edit-error").textContent = message;
    fields.forEach((field) => field.setAttribute("aria-invalid", "true"));
    fields[0]?.focus();
  }
  async function saveAllocationEditor() {
    if (allocationSaving) return;
    const modal = document.querySelector("#edit-modal"),
      inputs = [...modal.querySelectorAll("[data-edit-index]")],
      dateInput = modal.querySelector("#edit-date");
    inputs.concat(dateInput).forEach((input) =>
      input.removeAttribute("aria-invalid")
    );
    const missing = inputs.filter((input) => !input.value.trim());
    if (!dateInput.value) missing.push(dateInput);
    if (missing.length) {
      return allocationError("请完整填写六类配置数据。", missing);
    }
    const mode = editMode,
      target = mode === "target",
      precision = target ? 1 : 2,
      values = inputs.map((input) => Number(input.value));
    const invalid = inputs.filter((input, i) =>
      !Number.isFinite(values[i]) || values[i] < 0 ||
      (target && values[i] > 100) ||
      Number(values[i].toFixed(precision)) !== values[i]
    );
    if (invalid.length) {
      return allocationError(
        target
          ? "目标配置比例须为0至100之间的数值，最多1位小数。"
          : "实际配置金额须为非负数，最多2位小数。",
        invalid,
      );
    }
    const total = values.reduce((sum, value) => sum + value, 0);
    if (!Number.isFinite(total)) {
      return allocationError("数值合计超出可处理范围，请检查后重试。", inputs);
    }
    if (target && Math.abs(total - 100) > 1e-8) {
      return allocationError(
        `目标配置比例合计须等于100%，当前合计为${total.toFixed(1)}%。`,
        inputs,
      );
    }
    if (!target && total <= 0) {
      return allocationError("至少一个类别的实际配置金额须大于0。", inputs);
    }
    const controls = [...modal.querySelectorAll("button,input")],
      button = document.querySelector("#save-edit");
    const token = runtimeState.token;
    allocationSaving = true;
    controls.forEach((control) => control.disabled = true);
    button.textContent = "保存中…";
    allocationError("");
    try {
      const result = await saveAllocation(
        target ? "target_ratio" : "actual_amount",
        dateInput.value,
        CATEGORY_ORDER.map((category, i) => ({ category, value: values[i] })),
      );
      if (runtimeState.token !== token) return;
      if (!isAllocationPacket(result.allocation)) {
        throw new Error("allocation_response_invalid");
      }
      setAllocation(result.allocation);
      window.renderAllocation();
      modal.close();
      allocationToast(target ? "目标比例保存成功。" : "实际金额保存成功。");
    } catch (error) {
      if (runtimeState.token !== token) return;
      const messages = {
        allocation_save_failed: "保存失败，请稍后重试。",
        invalid_payload: "配置数据或数据日期无效，请检查后重试。",
        invalid_categories_or_values: "配置数据格式无效，请检查数值及小数位数。",
        invalid_configuration: "配置校验未通过，请检查后重试。",
        target_ratio_must_total_100: "目标配置比例合计须等于100%。",
        actual_amount_must_not_be_all_zero: "至少一个类别的实际配置金额须大于0。",
        allocation_response_invalid: "未能确认保存结果，请刷新核对后再操作。",
      };
      allocationError(
        /Failed to fetch|NetworkError|fetch failed/i.test(error.message || "")
          ? "未收到保存结果，请刷新核对后再操作。"
          : messages[error.message] || error.message || "保存失败，请稍后重试。",
      );
    } finally {
      allocationSaving = false;
      controls.forEach((control) => control.disabled = false);
      button.textContent = "确定";
    }
  }
  document.querySelector("#edit-modal").addEventListener("cancel", (event) => {
    if (allocationSaving) event.preventDefault();
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest("#save-edit")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    saveAllocationEditor();
  }, true);

  window.renderCompass = function renderCompassWithActualDates() {
    document.querySelector("#compass-grid").innerHTML = pairs.map(pair => {
      const score = numberOr(pair.score), direction = pair.direction || "数据不足";
      const scoreDot = score === null ? "" : `<div class="score-dot" style="left:${Math.max(0, Math.min(100, (score + 100) / 2))}%"></div>`;
      const recommendation = pair.recommendation || "数据不足";
      const why = pair.recommendationReason || "服务端未提供风格建议说明。";
      const lefts = pair.leftReturns || [null, null, null], rights = pair.rightReturns || [null, null, null];
      const left = escapeHtml(pair.left), right = escapeHtml(pair.right);
      const differences = Array.isArray(pair.d) ? pair.d : [];
      const periods = [20, 60, 120].map((window, index) => {
        const difference = differences[index];
        const tone = difference > 0 ? "pos" : difference < 0 ? "neg" : "";
        return `<div class="period-row"><span>${window}日</span><span>${pct(lefts[index])}</span><span>${pct(rights[index])}</span><span class="${tone}">${pct(difference)}</span></div>`;
      }).join("");
      const side = (name, percentile, advice) => `
        <div class="pair-side"><b>${name}</b>
          <div class="fact"><span>PE百分位</span><strong>${peHistoryHint(indices.find(a=>escapeHtml(a.name)===name)||{pep:percentile},percentile == null ? "—" : percentile.toFixed(2) + "%")}</strong></div>
          <div class="fact"><span>投资建议</span><strong>${escapeHtml(advice)}</strong></div>
        </div>`;
      return `
        <article class="panel compass">
          <div class="pair-head"><div class="pair-title">${left} <span class="muted">vs</span> ${right}</div><div class="pair-date">${escapeHtml(pair.date || "—")}</div></div>
          <div class="score-line"><div class="score-track"></div>${scoreDot}
            <div class="score-labels"><span>${left}</span><span>均衡</span><span>${right}</span></div>
          </div>
          <div class="score-box"><div><div class="score-value">${score === null ? "—" : score}</div><small class="muted">综合分数</small></div><div class="direction"><b>${escapeHtml(direction)}</b><span>原始风格方向</span></div></div>
          <div class="periods"><div class="period-row header"><span>周期</span><span>左侧</span><span>右侧</span><span>收益差</span></div>${periods}</div>
          <div class="pair-facts">${side(left, pair.lp, pair.la)}${side(right, pair.rp, pair.ra)}</div>
          <div class="recommend"><b>${escapeHtml(recommendation)}</b><small>${escapeHtml(why)}</small></div>
        </article>`;
    }).join("");
  };

  document.addEventListener("click", event => {
    const button = event.target.closest("[data-allocation-sort]");
    if (!button) return;
    const key=button.dataset.allocationSort;
    allocationSort={key,direction:allocationSort.key===key&&allocationSort.direction==="desc"?"asc":"desc"};
    window.renderAllocation();
  });

  const originalRenderFocus = renderFocus;
  renderFocus = function renderDynamicFocus() {
    if (!indices.length || !stocks.length) return originalRenderFocus();
    const focusStatuses = new Set(["强趋势", "下跌通道"]);
    const isAvailable = asset => asset.dataStatus !== "delayed"
      && Number.isFinite(asset.close)
      && Number.isFinite(asset.day)
      && !["数据不足", "数据延迟", "—"].includes(asset.status)
      && !["数据不足", "数据延迟", "—"].includes(asset.mid)
      && !["数据不足", "数据延迟", "—"].includes(asset.long);
    const candidates = [
      ...indices.filter(asset => isAvailable(asset) && Number.isFinite(asset.pep))
        .filter(asset => asset.pep <= 35 || asset.pep >= 70 || focusStatuses.has(asset.status))
        .map(asset => ({type: "index", asset, cls: asset.pep >= 70 || asset.status === "下跌通道" ? "risk" : "good"})),
      ...stocks.filter(asset => isAvailable(asset) && Number.isFinite(asset.yield))
        .filter(asset => asset.yield <= 3 || asset.yield >= 5 || focusStatuses.has(asset.status))
        .map(asset => ({type: "stock", asset, cls: asset.yield <= 3 || asset.status === "下跌通道" ? "risk" : "good"}))
    ];
    const countNode = document.querySelector("#focus-count");
    if (countNode) countNode.textContent = `共 ${candidates.length} 项`;
    document.querySelector("#focus-grid").innerHTML = candidates.map(item => {
      const list = item.type === "index" ? indices : stocks;
      const i = list.indexOf(item.asset);
      const valuationMetric = item.type === "index"
        ? `<div><small>PE百分位</small><b>${peHistoryHint(item.asset,item.asset.pep.toFixed(2)+"%")}</b></div>`
        : `<div><small>股息率</small><b>${item.asset.yield.toFixed(2)}%</b></div>`;
      const statusMetric = focusStatuses.has(item.asset.status)
        ? `<div><small>综合状态</small><b>${escapeHtml(item.asset.status)}</b></div>`
        : "";
      return `<${item.type === "stock" ? "a" : "button"} ${item.type === "stock" ? `href="#research/stock/${encodeURIComponent(item.asset.code)}/annual" data-stock-link` : ""} class="focus-card ${item.cls}" data-focus-type="${item.type}" data-focus-index="${i}"><div class="focus-top"><div><div class="focus-name">${escapeHtml(item.asset.name)}</div><div class="focus-code">${escapeHtml(displayCode(item.asset.code))} · ${item.type === "index" ? "指数" : "股票"}</div></div><div class="focus-price"><b>${num(item.asset.close)}</b><div class="${item.asset.day > 0 ? "pos" : "neg"}">${pct(item.asset.day)}</div></div></div><div class="focus-metrics">${valuationMetric}${statusMetric}<div><small>中期趋势</small><b>${escapeHtml(item.asset.mid)}</b></div><div><small>长期趋势</small><b>${escapeHtml(item.asset.long)}</b></div></div></${item.type === "stock" ? "a" : "button"}>`;
    }).join("") || '<div class="data-missing">当前没有满足优先关注条件且数据完整的资产。</div>';
  };

  const originalProfileFor = profileFor;
  profileFor = function profileFromAssessment(asset) {
    const template = originalProfileFor(asset);
    const assessment = asset.assessment || {};
    if (!assessment.report_period) return template;
    // Industry templates are shared Mock fixtures. Never mutate one while
    // adapting an API assessment for an individual stock.
    const profile = { ...template, pillars: [
      assessment.dividend_safety_status || asset.dividendSafety,
      assessment.operating_quality_status || asset.fund,
      assessment.cash_reinvestment_status || "数据不足",
      assessment.capital_structure_status || "数据不足"
    ], summary: assessment.fundamental_status || "数据不足" };
    const evidence = Array.isArray(assessment.evidence) ? assessment.evidence : [];
    profile.evidence = evidence.length
      ? evidence.map(item => typeof item === "string" ? item : item.summary || item.metric_code || JSON.stringify(item)).slice(0, 5)
      : ["尚无可展示的结构化研究证据。"];
    if (assessment.main_risk) profile.evidence.push(`主要风险：${assessment.main_risk}`);
    return profile;
  };

  const originalAnnualResearch = annualResearch;
  annualResearch = function annualResearchFromApi(asset) {
    if (runtimeState.source === "api") {
      return window.TrendAnnual.markup(asset.annual, asset.annualBankMetric, asset.annualProfitMetric);
    }
    return originalAnnualResearch(asset).replace("数据完整度：原型示例", "数据完整度：Mock 示例");
  };

  document.addEventListener("click", event => {
    const button = event.target.closest("[data-quarter-metric]");
    if (button) {
      document.querySelectorAll("[data-quarter-metric]").forEach(item => {
        item.classList.toggle("active", item === button);
        item.setAttribute("aria-pressed", String(item === button));
      });
      const asset = stocks[detailIndex];
      if (asset) asset.quarterMetric = button.dataset.quarterMetric;
      window.TrendQuarterly.render(button.dataset.quarterMetric, asset?.quarterly);
    } else if (event.target.closest('.modal-tab[data-pane="quarter"]')) {
      window.TrendQuarterly.render(stocks[detailIndex]?.quarterMetric || "net_profit", stocks[detailIndex]?.quarterly);
    }
  });

  const chartRanges = [[3,"近3个月"],[6,"近6个月"],[12,"近1年"],[36,"近3年"],[60,"近5年"]];
  const chartMAs = [["ma20","MA20","#75a7d8"],["ma60","MA60","#8fc4b5"],["ma120","MA120","#b09bc9"],["ma200","MA200","#d7a68f"]];
  const chartBands = [["short","短期"],["mid","中期"],["long","长期"]];
  const reportLabel = reportPeriodLabel;
  function detailIssue(text) { return text ? `<small class="detail-issue">${escapeHtml(text)}</small>` : ""; }
  function detailMetric(label, value, related = "", issue = "") {
    return `<div class="metric-card"><small>${label}</small><div class="detail-value-row"><b>${value}</b>${related}</div>${detailIssue(issue)}</div>`;
  }
  function detailDisclosure(key, label, value, rows, issues, note = "") {
    const id = `stock-detail-${key}`;
    return `<div class="metric-card"><small>${escapeHtml(label)}</small><div class="detail-value-row">
      <button type="button" class="detail-disclosure" popovertarget="${id}" aria-expanded="false" aria-label="${escapeHtml(`${label} ${value} 明细`)}"><b>${value}</b></button>${note}</div>
      <div id="${id}" class="detail-disclosure-panel" popover><dl>${rows.map(([name, text]) =>
        `<div><dt>${escapeHtml(name)}</dt><dd>${escapeHtml(text)}</dd></div>`).join("")}</dl>
        ${[...new Set(issues.filter(Boolean))].map(detailIssue).join("")}</div></div>`;
  }
  function stockValuationCard(asset, key, label) {
    const valuation = asset.valuation?.[key];
    const time = publicationTime(valuation?.fetched_at, "");
    const source = valuation?.source === "eastmoney" ? "东方财富" : valuation?.source;
    const rows = [["来源", source || "未取得"], ["估值日期", valuation?.trade_date || "未取得"]];
    if (time) rows.push(["取数时间（北京时间）", time]);
    const issue = numberOr(asset[key]) === null
      ? valuation?.issue || (asset.dataStatus === "delayed" ? asset.dataIssue : null) || "尚未取得当日估值"
      : null;
    return detailDisclosure(key, label, num(asset[key]), rows, [issue]);
  }
  function stockMarketCapCard(asset) {
    const observation = asset.valuation?.market_cap;
    const value = numberOr(asset.marketCap);
    const quoteDate = asset.lastValidDate || asset.date;
    const valid = value !== null && value > 0 && observation?.source === "eastmoney"
      && observation?.raw_field === "TOTAL_MARKET_CAP" && observation?.unit === "CNY"
      && observation?.trade_date === quoteDate;
    const time = publicationTime(observation?.fetched_at, "");
    const rows = [["来源", observation?.source === "eastmoney" ? "东方财富" : observation?.source || "未取得"],
      ["原始字段", "TOTAL_MARKET_CAP"], ["数据日期", observation?.trade_date || "未取得"], ["入库单位", "人民币元"]];
    if (time) rows.push(["取数时间（北京时间）", time]);
    return detailDisclosure("market-cap", "最新总市值", valid ? (value / 1e8).toFixed(2) : "—", rows,
      [valid ? null : observation?.issue || "缺少与行情日一致的有效总市值"], '<span class="detail-meta">亿元</span>');
  }
  function stockDividendCard(asset) {
    const stages = [
      ["已实施", numberOr(asset.implementedDividend), asset.implementedDividendStatus],
      ["已批准未实施", numberOr(asset.approvedDividend), asset.approvedDividendStatus],
    ];
    const unavailable = status => status === "暂无记录" || status === "方案待批准" || status === "待核对";
    const amounts = stages.filter(([, amount, status]) => amount !== null && !unavailable(status));
    const finalAmount = numberOr(asset.div);
    const known = finalAmount === null && amounts.some(([, amount]) => amount > 0);
    const displayAmount = known ? amounts.reduce((sum, [, amount]) => sum + amount, 0) : finalAmount;
    const money = amount => amount === null ? "—" : `${dividendAmount(amount)} 元/股`;
    const rows = stages.map(([label, amount, status]) => [
      label, status === "暂无记录" ? status : money(unavailable(status) ? null : amount),
    ]);
    const issues = [asset.dividendDetailIssue, asset.dividendReferenceIssue];
    if (displayAmount === null || known) issues.push(asset.dividendDetailIssue || asset.dividendYieldIssue ||
      (known ? "全年分红事项待确认" : "尚无可用的已核验分红金额"));
    if (stages.some(([, , status]) => status === "方案待批准")) issues.push("方案待批准");
    const label = asset.dividendFiscalYear ? `${asset.dividendFiscalYear}年每股分红` : "年报年度每股分红";
    return detailDisclosure("dividend", label, money(displayAmount), rows, issues,
      known ? '<span class="detail-meta">已知部分</span>' : "");
  }
  function bindOverviewDisclosures(dialog) {
    for (const button of dialog.querySelectorAll(".detail-disclosure")) {
      const card = button.closest(".metric-card");
      const panel = button.popoverTargetElement;
      function show() {
        if (!panel.matches(":popover-open")) panel.showPopover({source: button});
        const anchor = button.getBoundingClientRect();
        const {width, height} = panel.getBoundingClientRect();
        const left = Math.max(8, Math.min(anchor.left, innerWidth - width - 8));
        const top = anchor.bottom + height + 8 <= innerHeight ? anchor.bottom : Math.max(8, anchor.top - height);
        panel.style.left = `${left}px`;
        panel.style.top = `${top}px`;
      }
      button.addEventListener("pointerenter", event => {
        if (event.pointerType === "mouse" && !dialog.querySelector(".detail-disclosure-panel:popover-open[data-pinned]")) show();
      });
      card.addEventListener("pointerleave", () => {
        if (!panel.hasAttribute("data-pinned") && panel.matches(":popover-open")) panel.hidePopover();
      });
      button.addEventListener("click", event => {
        event.preventDefault();
        if (panel.hasAttribute("data-pinned")) {
          panel.hidePopover();
        } else {
          show();
          panel.dataset.pinned = "";
        }
      });
      panel.addEventListener("beforetoggle", event => {
        const open = event.newState === "open";
        button.setAttribute("aria-expanded", String(open));
        if (!open) delete panel.dataset.pinned;
      });
    }
  }
  function closeOverviewDisclosure() {
    document.querySelector(".detail-disclosure-panel:popover-open")?.hidePopover();
  }
  function priceChartMarkup(asset, type) {
    const chip = (key,value,label,active) => `<button class="chart-chip ${active ? "active" : ""}" data-${key}="${value}" aria-pressed="${active}">${label}</button>`;
    const priceLabel = type === "stock" ? "收盘（前复权）" : "收盘";
    return `<div class="chart-box"><div class="chart-title"><h4>价格与趋势</h4><small>${type === "stock" ? (asset.priceAdjustment === "qfq" ? `前复权 · 基准日 ${escapeHtml(asset.priceBasisDate || asset.lastValidDate || asset.date)}` : "前复权口径待核对") : ""}</small></div>
      ${asset.dataStatus === "delayed" ? `<p class="detail-warning">${escapeHtml(asset.dataIssue || "行情延迟")} · ${asset.close === null ? "暂无可用行情" : "实际行情日 " + escapeHtml(asset.date)}</p>` : ""}
      <div class="chart-control-bar"><div class="chart-controls"><span class="control-label">时间范围</span>${chartRanges.map(([v,l])=>chip("range",v,l,detailRange===v)).join("")}</div><div class="chart-control-right"><div class="chart-controls"><span class="control-label">均线</span>${chartMAs.map(([v,l])=>chip("ma",v,l,selectedMAs.has(v))).join("")}</div><div class="chart-controls"><span class="control-label">趋势带</span>${chartBands.map(([v,l])=>chip("trend-band",v,l,selectedTrendBands.has(v))).join("")}</div></div></div>
      <div class="detail-legends"><div class="chart-legend"><span><i style="background:#172b3a"></i>${priceLabel}</span>${chartMAs.filter(([key])=>selectedMAs.has(key)).map(([,label,color])=>`<span><i style="background:${color}"></i>${label}</span>`).join("")}</div><div class="trend-key">${[["上升","#9fcfb7"],["修复","#aebfe2"],["转弱","#e2c891"],["下跌","#e4aaa7"],["震荡","#cfd5da"]].map(([label,color])=>`<span><i style="background:${color}"></i>${label}</span>`).join("")}</div></div>
      <canvas id="price-chart"></canvas><p class="data-note" id="history-count"></p></div>`;
  }
  function stockModule(name, render) {
    try { return render(); }
    catch (error) {
      console.warn("股票展示模块未完成", name);
      return `<div class="data-missing">该模块暂时无法显示 <button data-detail-retry="fundamentals" data-module="${name}">重试</button></div>`;
    }
  }
  window.stockDetail = function stockDetailFromApi(asset) {
    const year = escapeHtml(asset.dividendFiscalYear || "—");
    const yieldValue = numberOr(asset.yield);
    const missing = asset.dataStatus === "delayed" ? asset.dataIssue || "行情延迟" : "";
    const overview = [
      stockMarketCapCard(asset),
      stockValuationCard(asset, "pe", "PE（TTM）"),
      stockValuationCard(asset, "pb", "PB（MRQ）"),
      detailMetric("股息率", yieldValue === null ? "—" : yieldValue.toFixed(2)+"%", `<span class="detail-meta">${year}年度</span>`, asset.dividendYieldIssue || missing),
      stockDividendCard(asset),
      detailMetric("趋势建议", safeBadge(asset.advice), "", missing)
    ];
    const trends = [["短期趋势",asset.short],["中期趋势",asset.mid],["长期趋势",asset.long],["综合状态",asset.status]].map(([label,value])=>detailMetric(label,safeTrendBadge(value),"",missing)).join("");
    const sourceRows = Array.isArray(asset.sources) ? asset.sources : [];
    const sourceList = sourceRows.map(row => {
      const href = safeExternalHref(row.document_url), title = escapeHtml(row.title || row.source_record_id);
      return `<li>${href ? `<a href="${href}" target="_blank" rel="noopener noreferrer">${title}</a>` : title} · ${escapeHtml(row.announcement_date)}</li>`;
    }).join("");
    return `<div class="detail-fixed"><div class="overview-grid stock-common">${overview.join("")}</div><nav class="modal-tabs" aria-label="股票详情页签"><button class="modal-tab active" data-pane="annual">基本面—年度</button><button class="modal-tab" data-pane="quarter">基本面—季度</button><button class="modal-tab" data-pane="price">价格与趋势</button><button class="modal-tab" data-pane="source">数据说明</button></nav></div>
      <div class="detail-scroll"><div class="modal-pane active" id="pane-annual">${stockModule("annual",()=>annualResearch(asset))}</div><div class="modal-pane" id="pane-quarter">${stockModule("quarter",()=>window.TrendQuarterly.pane(asset.quarterly))}</div><div class="modal-pane" id="pane-price"><div class="overview-grid stock-overview">${trends}</div>${priceChartMarkup(asset,"stock")}</div><div class="modal-pane" id="pane-source"><div class="chart-box"><p>行情数据截至：${escapeHtml(asset.lastValidDate || asset.date)}</p><p>最新财报报告期：${escapeHtml(reportLabel(asset.period))}</p><p>分红参考年度：${year}</p><p>价格口径：前复权 · 基准日 ${escapeHtml(asset.priceBasisDate || asset.lastValidDate || asset.date)}</p><ul>${sourceList}</ul></div></div></div>`;
  };

  window.indexDetail = function indexDetailFromApi(asset) {
    const detail = hasLoadedDetailRange(asset) ? runtimeState.histories.get(asset.code) : null;
    const rows = detail?.pe_history || [], last = rows.at(-1);
    const waiting = runtimeState.source === "api" && isDetailLoading(asset);
    const lastCaption = waiting ? "正在加载…" : last ? `${escapeHtml(last.trade_date)} · 最近 PE ${num(numberOr(last.pe))}${numberOr(last.pe_percentile) === null ? "" : ` · 百分位 ${num(numberOr(last.pe_percentile))}%`}${last.trade_date < (asset.lastValidDate || asset.date) ? " · PE 尚未更新至行情日" : ""}` : runtimeState.source === "api" ? "暂无历史 PE 数据" : "本地 Mock";
    return `<div class="overview-grid index-overview">${[
      detailMetric("投资建议",peHistoryHint(asset,safeBadge(asset.advice))),detailMetric("综合状态",safeTrendBadge(asset.status)),
      detailMetric("短期趋势",safeTrendBadge(asset.short)),detailMetric("中期趋势",safeTrendBadge(asset.mid)),detailMetric("长期趋势",safeTrendBadge(asset.long)),
      detailMetric("PE",num(numberOr(asset.pe)), "", numberOr(asset.pe)===null?"当期 PE 缺失，历史仍可查看":""),detailMetric("PE百分位",pePercentileCell(asset),numberOr(asset.pep)===null?"":peHistoryHint(asset,safeTrendBadge(asset.value)),peHistoryText(asset)),
      detailMetric("MA120",num(numberOr(asset.ma120)),`<span class="detail-meta">二十日斜率 <strong>${pct(numberOr(asset.s120))}</strong></span>`),
      detailMetric("MA200",num(numberOr(asset.ma200)),`<span class="detail-meta">四十日斜率 <strong>${pct(numberOr(asset.s200))}</strong></span>`)
    ].join("")}</div>${priceChartMarkup(asset,"index")}<div class="chart-box"><div class="chart-title"><h4>PE 与百分位历史</h4><small>${lastCaption}</small></div><div class="chart-legend"><span>PE（左轴）</span><span>PE 百分位（右轴）</span></div><canvas class="pe-canvas" id="pe-chart"></canvas></div>`;
  };

  async function apiFetch(path, options={}) {
    const auth = window.TrendDashboardAuth;
    const token = await auth.getAccessToken();
    const key = auth.publishableKey();
    if (!token || !key) throw new Error("unauthorized");
    runtimeState.token = token;
    const url=new URL(runtimeState.apiBase+path);if(injected.queryRegion)url.searchParams.set('forceFunctionRegion',injected.queryRegion);
    const response = await fetch(url.toString(), {
      signal:options.signal,
      headers: {Authorization: `Bearer ${token}`, apikey: key, Accept: "application/json",
        ...(options.body === undefined ? {} : {"Content-Type":"application/json"})},
      ...(options.body === undefined ? {} : {method:"POST",body:JSON.stringify(options.body)})
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    return body;
  }

  async function saveAllocation(allocationType, dataDate, values) {
    const auth = window.TrendDashboardAuth;
    const token = await auth.getAccessToken();
    const key = auth.publishableKey();
    if (!runtimeState.portfolioApiBase || !token || !key) throw new Error("unauthorized");
    const response = await fetch(runtimeState.portfolioApiBase, {
      method: "POST",
      headers: {Authorization: `Bearer ${token}`, apikey: key, "Content-Type": "application/json"},
      body: JSON.stringify({allocation_type: allocationType, data_date: dataDate, values})
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 401) {
        auth.clearSession();
        auth.showGate("登录已失效，请重新登录。");
      }
      if (response.status === 403) throw new Error("配置请求未被接受，请检查登录状态。");
      throw new Error(body.error || `HTTP ${response.status}`);
    }
    return body;
  }

  runtimeState.saveAllocation = saveAllocation;

  const rangeKey = months => ({3:"3m",6:"6m",12:"1y",36:"3y",60:"5y"})[months] || "1y";
  const detailRequestKey = (asset, months, section = "history") => `${runtimeState.version}:${asset.code}:${section}:${rangeKey(months)}:${section !== "history" ? runtimeState.reviewRevision : ""}`;
  const hasLoadedDetailRange = (asset, months = detailRange) => runtimeState.historyRanges.get(asset.code) === rangeKey(months);
  const isDetailLoading = (asset, months = detailRange) => {
    const key = detailRequestKey(asset, months);
    return runtimeState.detailRequests.has(key) || (!hasLoadedDetailRange(asset, months) && !runtimeState.detailErrors.has(key));
  };
  function applyFundamentalDetail(asset, detail) {
    if (detail.fundamental_assessment) {
      asset.assessment = detail.fundamental_assessment;
      asset.dividendSafety = detail.fundamental_assessment.dividend_safety_status || asset.dividendSafety;
      asset.fund = detail.fundamental_assessment.fundamental_status || asset.fund;
      // Assessment periods never replace the latest disclosed report period.
      asset.change = detail.fundamental_assessment.main_risk || asset.change;
    }
    if (Object.hasOwn(detail,"financial_facts")) asset.financialFacts = detail.financial_facts || [];
    asset.quarterly = detail.quarterly || null;
    asset.annual = detail.annual || null;
    if (Object.hasOwn(detail,"dividend_events")) asset.dividendEvents = detail.dividend_events || [];
    if (Object.hasOwn(detail,"industry_metrics")) asset.industryMetrics = detail.industry_metrics || [];
    if (Object.hasOwn(detail,"sources")) asset.sources = detail.sources || [];
  }
  function abortDetailReads(keepCode=null){
    const prefix=keepCode?runtimeState.version+':'+keepCode+':':null;
    for(const [key,controller] of runtimeState.detailControllers){if(prefix&&key.startsWith(prefix))continue;controller.abort();runtimeState.detailControllers.delete(key);runtimeState.detailRequests.delete(key);}
  }
  function waitForDetailSelection(signal){
    return new Promise((resolve,reject)=>{
      const abort=()=>{clearTimeout(timer);reject(new DOMException('Selection changed','AbortError'));};
      const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},200);
      if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true});
    });
  }
  async function loadAssetDetail(asset, months, section = "history") {
    if (runtimeState.source !== "api") return;
    const key = detailRequestKey(asset, section !== "history" ? 12 : months, section);
    if (runtimeState.detailRequests.has(key)) return runtimeState.detailRequests.get(key);
    if (section !== "history" && runtimeState.fundamentalDetails.has(key)) {
      applyFundamentalDetail(asset, runtimeState.fundamentalDetails.get(key));
      return;
    }
    if (section === "history" && runtimeState.historyCache.has(key)) {
      runtimeState.histories.set(asset.code, runtimeState.historyCache.get(key));
      runtimeState.historyRanges.set(asset.code, rangeKey(months));
      return;
    }
    const version = runtimeState.version;
    const reviewRevision = runtimeState.reviewRevision;
    const controller=new AbortController();runtimeState.detailControllers.set(key,controller);
    const request = (stocks.includes(asset)?waitForDetailSelection(controller.signal):Promise.resolve()).then(()=>apiFetch(`/asset/${encodeURIComponent(asset.code)}?range=${rangeKey(months)}&section=${section === "published" ? "fundamentals&view=published" : section}&version=${encodeURIComponent(version || "")}`,{signal:controller.signal}))
      .then(detail => {
        if (version !== runtimeState.version || (section !== "history" && reviewRevision !== runtimeState.reviewRevision)) return;
        runtimeState.detailErrors.delete(key);
        if (section === "history") {
          runtimeState.historyCache.set(key, detail);
          if (months === detailRange) {
            runtimeState.histories.set(asset.code, detail);
            runtimeState.historyRanges.set(asset.code, rangeKey(months));
          }
          return detail;
        }
        runtimeState.fundamentalDetails.set(key, detail);
        applyFundamentalDetail(asset, detail);
        return detail;
      })
      .catch(error => {
        if(error.name==='AbortError')return;
        runtimeState.detailErrors.set(key, error);
        throw error;
      })
      .finally(() => {if(runtimeState.detailRequests.get(key)===request)runtimeState.detailRequests.delete(key);if(runtimeState.detailControllers.get(key)===controller)runtimeState.detailControllers.delete(key);});
    runtimeState.detailRequests.set(key, request);
    return request;
  }

  let detailGeneration = 0;
  const originalOpenDetail = openDetail;
  function refreshDetailSection(asset, type, section) {
    if (section === "history") {
      document.querySelector('[data-detail-retry="history"]')?.remove();
      const pane = document.querySelector("#pane-price");
      if (!pane || pane.classList.contains("active")) drawPriceChart(asset, type);
      if (type === "index") {
        const template = document.createElement("div");
        template.innerHTML = indexDetail(asset);
        const title = document.querySelector("#pe-chart")?.closest(".chart-box")?.querySelector(".chart-title");
        const updated = template.querySelector("#pe-chart")?.closest(".chart-box")?.querySelector(".chart-title");
        if (title && updated) title.replaceChildren(...updated.childNodes);
        drawPeChart(asset);
      }
      return;
    }
    const currentMetric = document.querySelector("[data-quarter-metric].active")?.dataset.quarterMetric || asset.quarterMetric || "net_profit";
    const body = document.querySelector("#detail-content .detail-scroll") || document.querySelector("#detail-content");
    const pageState = type === "stock" ? window.StockResearch?.capturePosition() : null;
    const scrollTop = body.scrollTop;
    const quarterScroll = document.querySelector(".quarter-table-scroll")?.scrollLeft || 0;
    const annualScroll = document.querySelector("#pane-annual .av-table")?.scrollLeft || 0;
    const template = document.createElement("div");
    template.innerHTML = stockDetail(asset);
    for (const selector of (section === "published" ? ["#pane-annual", "#pane-quarter"] : ["#pane-source"])) {
      const current = document.querySelector(`#detail-content ${selector}`);
      const updated = template.querySelector(selector);
      if (current && updated) current.replaceChildren(...updated.childNodes);
    }
    if (document.querySelector("#pane-quarter.active")) {
      window.TrendQuarterly.render(currentMetric, asset.quarterly);
      document.querySelectorAll("[data-quarter-metric]").forEach(button => {
        const active = button.dataset.quarterMetric === currentMetric;
        button.classList.toggle("active", active);
        button.setAttribute("aria-pressed", String(active));
      });
    }
    body.scrollTop = scrollTop;
    const table = document.querySelector(".quarter-table-scroll");
    if (table) table.scrollLeft = quarterScroll;
    const annualTable = document.querySelector("#pane-annual .av-table");
    if (annualTable) annualTable.scrollLeft = annualScroll;
    window.TrendAnnual.activate(document.querySelector("#pane-annual"), asset);
    if (pageState) window.StockResearch?.restorePosition(pageState);
  }
  function requestDetailSection(asset, type, section, generation) {
    const requestedMonths = detailRange;
    const stillCurrent = () => generation === detailGeneration && document.querySelector("#detail-modal").open
      && (section !== "history" || requestedMonths === detailRange);
    return loadAssetDetail(asset, requestedMonths, section).then(() => {
      if (stillCurrent()) {
        refreshDetailSection(asset, type, section);
      }
    }).catch(error => {
      if (!stillCurrent()) return;
      if (section === "history") {
        drawUnavailableChart(document.querySelector("#price-chart"), "历史行情加载失败");
        if (type === "index") drawUnavailableChart(document.querySelector("#pe-chart"), "历史数据加载失败");
        const basisChanged = error.message === "history_basis_changed";
        const message = basisChanged ? "历史价格口径已更新，请刷新看板后重试。" : error.message === "stock_adjustment_not_ready" ? "股票前复权历史尚未完成重算，暂不展示趋势图。" : "历史行情加载失败，可以重新加载；基本面仍可独立查看。";
        const count = document.querySelector("#history-count");
        if (count) count.textContent = message;
        if (!document.querySelector('[data-detail-retry="history"]')) {
          const button = document.createElement("button");
          button.dataset.detailRetry = "history";
          if (basisChanged) button.dataset.detailRefresh = "true";
          button.textContent = basisChanged ? "刷新看板" : "重新加载";
          document.querySelector("#price-chart")?.before(button);
        }
      }
      else document.querySelectorAll(section === "published" ? "#pane-annual, #pane-quarter" : "#pane-source").forEach(pane => {
        pane.innerHTML = `<div class="data-missing">基本面加载失败 <button data-detail-retry="${section}">重试</button></div>`;
      });
      console.warn("详情区域加载失败：", error);
    });
  }
  openDetail = function openDetailWithApi(type, index) {
    closeOverviewDisclosure();
    document.querySelector("#dashboard-chart-tooltip")?.remove();
    const wasOpen = document.querySelector("#detail-modal").open;
    const pane = wasOpen && type === "stock" && detailType === "stock"
      ? document.querySelector(".modal-tab.active")?.dataset.pane : null;
    const quarterMetric = wasOpen && type === "stock" && detailType === "stock"
      ? document.querySelector("[data-quarter-metric].active")?.dataset.quarterMetric : null;
    if (quarterMetric && stocks[Number(index)]) stocks[Number(index)].quarterMetric = quarterMetric;
    if (type === "stock" && stocks[Number(index)]) {
      stocks[Number(index)].annualProfitMetric = wasOpen && detailType === "stock"
        ? stocks[detailIndex]?.annualProfitMetric : undefined;
    }
    const dialog = document.querySelector("#detail-modal");
    dialog.classList.toggle("detail-stock", type === "stock");
    dialog.classList.toggle("detail-index", type === "index");
    originalOpenDetail(type, index);
    if (type === "stock") bindOverviewDisclosures(dialog);
    if (pane) {
      document.querySelectorAll(".modal-tab").forEach(tab => tab.classList.toggle("active", tab.dataset.pane === pane));
      document.querySelectorAll(".modal-pane").forEach(item => item.classList.toggle("active", item.id === `pane-${pane}`));
    }
    const asset = (type === "index" ? indices : stocks)[Number(index)];
    if (!asset || runtimeState.source !== "api") return;
    abortDetailReads(asset.code);
    if (type === "stock") window.TrendAnnual.activate(document.querySelector("#pane-annual"), asset);
    const generation = ++detailGeneration;
    if (type === "stock" && runtimeState.permissions.has("view_fundamentals")) {
      const section = document.querySelector(".modal-tab.active")?.dataset.pane === "source" ? "fundamentals" : "published";
      const key = detailRequestKey(asset, 12, section);
      if (!runtimeState.fundamentalDetails.has(key)) document.querySelectorAll(section === "published" ? "#pane-annual, #pane-quarter" : "#pane-source").forEach(pane => {
        pane.innerHTML = '<div class="data-missing">正在加载基本面…</div>';
      });
      requestDetailSection(asset, type, section, generation);
    }
    requestDetailSection(asset, type, "history", generation);
  };
  document.addEventListener("close", event => { if(event.target.id!=="detail-modal")return;abortDetailReads();detailGeneration += 1; document.querySelector("#dashboard-chart-tooltip")?.remove(); }, true);
  document.addEventListener("scroll", event => {
    if (!document.querySelector("#detail-modal")?.contains(event.target) || event.target.closest(".detail-disclosure-panel")) return;
    closeOverviewDisclosure();
    document.querySelector("#dashboard-chart-tooltip")?.remove();
  }, true);
  window.addEventListener("resize", () => {closeOverviewDisclosure();document.querySelector("#dashboard-chart-tooltip")?.remove();redrawActivePriceChart();});
  document.addEventListener("click", event => {
    const tab = event.target.closest(".modal-tab");
    if (tab) {
      closeOverviewDisclosure();
      if (detailType === "stock" && runtimeState.source === "api") {
        const asset = stocks[detailIndex];
        const section = tab.dataset.pane === "source" ? "fundamentals" : "published";
        if (section === "fundamentals" && !runtimeState.fundamentalDetails.has(detailRequestKey(asset,12,section))) {
          document.querySelector("#pane-source").innerHTML = '<div class="data-missing">正在加载来源…</div>';
        }
        requestDetailSection(asset, "stock", section, detailGeneration);
      }
    }
    const retry = event.target.closest("[data-detail-retry]");
    if (!retry) return;
    if (retry.dataset.detailRefresh === "true") { retry.disabled = true; loadOverview(); return; }
    const asset = (detailType === "index" ? indices : stocks)[detailIndex];
    if (retry.dataset.detailRetry !== "history") {
      document.querySelectorAll(retry.dataset.detailRetry === "published" ? "#pane-annual, #pane-quarter" : "#pane-source").forEach(pane => {
        pane.innerHTML = '<div class="data-missing">正在加载基本面…</div>';
      });
    } else retry.textContent = "正在重试…";
    requestDetailSection(asset, detailType, retry.dataset.detailRetry, detailGeneration);
  });

  function drawDateTicks(c, rows, left, right, height) {
    if (!rows.length) return;
    const count = Math.min(rows.length,Math.max(2,Math.min(10,Math.floor((right-left)/(c.measureText("2026-11-27").width+38))+1)));
    for(let tick=0;tick<count;tick++) {
      const i=Math.round(tick*(rows.length-1)/Math.max(count-1,1));
      c.textAlign=tick===0?"left":tick===count-1?"right":"center";
      c.fillText(rows[i].trade_date,left+i*(right-left)/Math.max(rows.length-1,1),height-8);
    }
  }

  function syncPriceLegend() {
    const legend = document.querySelector(".detail-legends .chart-legend");
    if (legend) legend.innerHTML = `<span><i style="background:#172b3a"></i>收盘${detailType === "stock" ? "（前复权）" : ""}</span>` + chartMAs.filter(([key])=>selectedMAs.has(key)).map(([,label,color])=>`<span><i style="background:${color}"></i>${label}</span>`).join("");
    document.querySelectorAll("[data-ma],[data-trend-band]").forEach(button => button.setAttribute("aria-pressed", String(button.hasAttribute("data-ma") ? selectedMAs.has(button.dataset.ma) : selectedTrendBands.has(button.dataset.trendBand))));
  }
  const mockDrawPriceChart = drawPriceChart;
  drawPriceChart = function drawApiPriceChart(asset, type) {
    syncPriceLegend();
    const detail = hasLoadedDetailRange(asset) ? runtimeState.histories.get(asset.code) : null;
    const historyRows = detail && Array.isArray(detail.history) ? detail.history : [];
    const canvas = document.querySelector("#price-chart");
    if (!canvas) return;
    const historyCount = document.querySelector("#history-count");
    if (historyCount) historyCount.textContent = runtimeState.source === "api" && isDetailLoading(asset) ? "正在加载历史数据…" : `已加载 ${historyRows.length} 条历史行情。${runtimeState.source !== "api" ? "本地 Mock" : ""}`;
    if (historyRows.length < 2) {
      if (runtimeState.source === "api") {
        return isDetailLoading(asset)
          ? drawLoadingChart(canvas, "正在加载")
          : drawUnavailableChart(canvas, "暂无历史行情数据");
      }
      mockDrawPriceChart(asset, type);
      bindChartTooltip(canvas, [], () => [
        `数据：本地 Mock · ${asset.date || "—"}`,
        `收盘：${num(numberOr(asset.close))}`,
        `短期趋势：${asset.short || "—"}`,
        `中期趋势：${asset.mid || "—"}`,
        `长期趋势：${asset.long || "—"}`
      ]);
      return;
    }
    const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    canvas.width = w * dpr; canvas.height = h * dpr;
    const c = canvas.getContext("2d"); c.scale(dpr, dpr); c.clearRect(0, 0, w, h);
    const rows = historyRows.filter(row => numberOr(row.close) !== null);
    const count = document.querySelector("#history-count");
    if (count) count.textContent = `已加载 ${historyRows.length} 条历史行情。${runtimeState.source === "api" ? "" : "本地 Mock"}`;
    if (rows.length < 2) return drawUnavailableChart(canvas, "暂无可用的真实收盘价数据");
    const left = 60, right = w - 14;
    const lanes = [
      {key:"short", label:"短期", value:"short_trend"},
      {key:"mid", label:"中期", value:"mid_trend"},
      {key:"long", label:"长期", value:"long_trend"}
    ].filter(lane => selectedTrendBands.has(lane.key));
    const top = lanes.length ? lanes.length * 16 + 16 : 18, bottom = h - 36;
    const keys = {ma20:"#75a7d8",ma60:"#8fc4b5",ma120:"#b09bc9",ma200:"#d7a68f"};
    const values = rows.flatMap(row => [numberOr(row.close), ...[...selectedMAs].map(key => numberOr(row[key]))]).filter(value => value !== null);
    const pad = Math.max((Math.max(...values)-Math.min(...values))*.05,.01);
    const min = Math.min(...values)-pad, max = Math.max(...values)+pad;
    const x = i => left + i * (right-left) / Math.max(rows.length-1, 1);
    const y = value => top + (max-value) * (bottom-top) / Math.max(max-min, 1e-9);
    const stateColor = state => /上升|强势/.test(state || "") ? "#9fcfb7" : /修复/.test(state || "") ? "#aebfe2" : /转弱/.test(state || "") ? "#e2c891" : /下跌/.test(state || "") ? "#e4aaa7" : "#cfd5da";
    c.font="10px sans-serif";
    lanes.forEach((lane, laneIndex) => {
      const laneTop = 6 + laneIndex * 16, segmentWidth = (right - left) / rows.length;
      c.fillStyle="#687684"; c.fillText(lane.label, 6, laneTop + 9);
      rows.forEach((row, index) => { if (!row[lane.value] || ["数据不足","数据预热"].includes(row[lane.value])) return; c.fillStyle = stateColor(row[lane.value]); c.fillRect(left + index * segmentWidth, laneTop, Math.max(1, segmentWidth), 10); });
    });
    c.strokeStyle="#e5eaee"; c.lineWidth=1;
    for(let i=0;i<5;i++){const gy=top+i*(bottom-top)/4;c.beginPath();c.moveTo(left,gy);c.lineTo(right,gy);c.stroke();c.fillStyle="#687684";c.textAlign="right";c.fillText(num(max-i*(max-min)/4),left-8,gy+3);}
    c.textAlign="left";
    const stroke = (key,color,width) => {
      c.strokeStyle=color;c.lineWidth=width;c.beginPath();let started=false;
      rows.forEach((row,i)=>{const value=key==="close"?numberOr(row.close):numberOr(row[key]);if(value===null){started=false;return;}if(started)c.lineTo(x(i),y(value));else{c.moveTo(x(i),y(value));started=true;}});
      c.stroke();
    };
    stroke("close","#172b3a",2); selectedMAs.forEach(key=>stroke(key,keys[key],1.5));
    c.fillStyle="#687684";c.font="10px sans-serif";
    drawDateTicks(c, rows, left, right, h);
    c.textAlign="left";
    bindChartTooltip(canvas, rows, event => {
      const rect = canvas.getBoundingClientRect();
      const index = Math.max(0, Math.min(rows.length - 1, Math.round((event.clientX - rect.left - left) / Math.max(right - left, 1) * (rows.length - 1))));
      const row = rows[index];
      const lines = [`日期：${row.trade_date}`, `收盘${type === "stock" ? "（前复权）" : ""}：${num(numberOr(row.close))}`];
      [...selectedMAs].forEach(key => lines.push(`${key.toUpperCase()}：${num(numberOr(row[key]))}`));
      lanes.forEach(lane => lines.push(`${lane.label}趋势：${row[lane.value] || "—"}`));
      return lines;
    });
  };

  const mockDrawPeChart = drawPeChart;
  drawPeChart = function drawApiPeChart(asset) {
    const detail = hasLoadedDetailRange(asset) ? runtimeState.histories.get(asset.code) : null;
    const rows = detail && Array.isArray(detail.pe_history)
      ? detail.pe_history.filter(row => numberOr(row.pe) !== null && Number(row.pe) > 0 && row.trade_date)
      : [];
    const canvas=document.querySelector("#pe-chart");if(!canvas)return;
    if (!rows.length) {
      if (runtimeState.source === "api") {
        return isDetailLoading(asset)
          ? drawLoadingChart(canvas, "正在加载")
          : drawUnavailableChart(canvas, "暂无历史 PE 数据");
      }
      mockDrawPeChart(asset);
      bindChartTooltip(canvas, [], () => [
        `数据：本地 Mock · ${asset.date || "—"}`,
        `PE：${num(numberOr(asset.pe))}`,
        `PE百分位：${num(numberOr(asset.pep))}%`,
        `估值状态：${asset.valuation || "—"}`
      ]);
      return;
    }
    const dpr=window.devicePixelRatio||1,w=canvas.clientWidth,h=canvas.clientHeight;
    canvas.width=w*dpr;canvas.height=h*dpr;const c=canvas.getContext("2d");c.scale(dpr,dpr);c.clearRect(0,0,w,h);
    const left=48,right=w-43,top=14,bottom=h-32;
    const domain=detail?.history || rows;
    const firstDate=new Date(domain[0]?.trade_date || rows[0].trade_date).getTime(),lastDate=new Date(asset.lastValidDate || asset.date || rows.at(-1).trade_date).getTime();
    const x=row=>left+(new Date(row.trade_date).getTime()-firstDate)/Math.max(lastDate-firstDate,86400000)*(right-left);
    const peValues=rows.map(row=>Number(row.pe)),min=Math.min(...peValues),max=Math.max(...peValues);
    const padding=Math.max((max-min)*0.1,max*0.02,0.1),low=Math.max(0,min-padding),high=max+padding;
    const peY=value=>top+(high-value)/(high-low)*(bottom-top);
    const percentileY=value=>top+(100-value)/100*(bottom-top);
    c.strokeStyle="#e1e7eb";c.lineWidth=1;c.fillStyle="#687684";c.font="10px sans-serif";
    for(let i=0;i<=4;i++){const y=top+i*(bottom-top)/4;c.beginPath();c.moveTo(left,y);c.lineTo(right,y);c.stroke();c.textAlign="left";c.fillText((high-(high-low)*i/4).toFixed(1),3,y+3);c.textAlign="right";c.fillText(`${100-i*25}%`,w-2,y+3);}
    const stroke=(points,y,color)=>{c.strokeStyle=color;c.lineWidth=2;c.beginPath();let started=false;points.forEach(row=>{const value=y(row);if(!Number.isFinite(value)){started=false;return;}if(started)c.lineTo(x(row),value);else c.moveTo(x(row),value);started=true;});if(points.length>1)c.stroke();else if(points.length&&Number.isFinite(y(points[0]))){c.fillStyle=color;c.beginPath();c.arc(x(points[0]),y(points[0]),4,0,Math.PI*2);c.fill();}};
    stroke(rows,row=>peY(Number(row.pe)),"#172b3a");
    const percentileRows=rows.filter(row=>numberOr(row.pe_percentile)!==null&&Number(row.pe_percentile)>=0&&Number(row.pe_percentile)<=100);
    stroke(rows,row=>numberOr(row.pe_percentile)===null?NaN:percentileY(Number(row.pe_percentile)),"#b7791f");
    c.fillStyle="#687684";c.font="10px sans-serif";drawDateTicks(c, domain, left, right, h);c.textAlign="left";
    bindChartTooltip(canvas, rows, event => {
      const rect = canvas.getBoundingClientRect();
      const position=(event.clientX-rect.left)/rect.width*w;
      let index=0;for(let i=1;i<rows.length;i++)if(Math.abs(x(rows[i])-position)<Math.abs(x(rows[index])-position))index=i;
      const row = rows[index];
      return [`日期：${row.trade_date}`, `PE：${num(numberOr(row.pe))}`, ...(numberOr(row.pe_percentile)===null?[]:[`PE百分位：${num(numberOr(row.pe_percentile))}%`,`估值状态：${row.valuation_status || "—"}`])];
    });
  };

  function positionChartTooltip(tooltip, clientX, clientY, dialog = null) {
    const margin = 8, gap = 12;
    const width = document.documentElement.clientWidth, height = document.documentElement.clientHeight;
    const viewport = {left: 0, top: 0, right: width, bottom: height};
    const owner = dialog?.getBoundingClientRect() || viewport;
    const box = tooltip.getBoundingClientRect();
    const position = (point, size, start, end, limit) => {
      const min = Math.max(0, start) + margin, max = Math.min(limit, end) - margin - size;
      if (max < min) return Math.max(margin, Math.min(point + gap, limit - margin - size));
      const preferred = point + gap <= max ? point + gap : point - gap - size;
      return Math.max(min, Math.min(preferred, max));
    };
    tooltip.style.left = position(clientX, box.width, owner.left, owner.right, width) + "px";
    tooltip.style.top = position(clientY, box.height, owner.top, owner.bottom, height) + "px";
  }

  function showTooltip({tooltipId, host, html, event, follow = false}) {
    let tooltip = document.querySelector(`#${tooltipId}`);
    if (!tooltip) {
      tooltip = document.createElement("div");
      tooltip.id = tooltipId;
      tooltip.className = "chart-tooltip";
      tooltip.setAttribute("role", "tooltip");
    }
    // A modal dialog is rendered in the browser's top layer. Tooltips attached
    // to document.body sit below it, so mount each tooltip in its owning dialog.
    if (tooltip.parentElement !== host) host.appendChild(tooltip);
    tooltip.innerHTML = html;
    tooltip.classList.toggle("chart-tooltip-follow", follow);
    if (follow) {
      positionChartTooltip(tooltip, event.clientX, event.clientY, host.closest("dialog"));
      return;
    }
    tooltip.style.visibility = "hidden";
    tooltip.style.left = "0px";
    tooltip.style.top = "0px";
    const bounds = tooltip.getBoundingClientRect();
    const owner = host.matches("dialog:not(.stock-page-panel)") ? host.getBoundingClientRect() : {left:0,top:0,right:innerWidth,bottom:innerHeight};
    tooltip.style.left = `${Math.max(owner.left+8, Math.min(event.clientX + 14, owner.right - bounds.width - 8))}px`;
    tooltip.style.top = `${Math.max(owner.top+8, Math.min(event.clientY + 14, owner.bottom - bounds.height - 8))}px`;
    tooltip.style.visibility = "visible";
  }

  function bindChartTooltip(canvas, rows, formatter) {
    const tooltipId = "dashboard-chart-tooltip";
    const hide = () => document.querySelector(`#${tooltipId}`)?.remove();
    canvas.onmouseleave = hide;
    canvas.onmousemove = event => {
      const lines = formatter(event);
      const html = lines.map((line, index) => {
        const [label, ...rest] = String(line).split("：");
        const value = rest.join("：") || "—";
        return index === 0
          ? `<strong>${escapeHtml(label)}：${escapeHtml(value)}</strong>`
          : `<div class="chart-tooltip-row"><span>${escapeHtml(label)}</span><span>${escapeHtml(value)}</span></div>`;
      }).join("");
      const stockPage = canvas.closest(".stock-page-panel");
      showTooltip({tooltipId, host: stockPage ? document.body : canvas.closest("dialog[open]") || canvas.closest("dialog") || document.body, html, event, follow: Boolean(stockPage)});
    };
  }

  // The browser's native `title` popup has an intentional hover delay and does
  // not wrap reliably. Replace it with the same immediate, readable tooltip
  // used by the market charts, while keeping the chart markup data-driven.
  function bindResearchTooltips() {
    const selector = ".pe-help[title], .pe-help[data-research-tooltip], .research-year[title], .anchor-item[title], .quality-line-canvas[title]";
    const tooltipId = "dashboard-research-tooltip";
    const hide = () => document.querySelector(`#${tooltipId}`)?.remove();
    const show = (target, event) => {
      const raw = target.dataset.researchTooltip || target.getAttribute("title") || "";
      if (!raw) return;
      target.dataset.researchTooltip = raw;
      target.removeAttribute("title");
      const lines = raw.split("｜").filter(Boolean);
      const html = lines.map((line, index) => {
        const [label, ...rest] = line.split("：");
        const value = rest.join("：");
        if (!value) return `<strong>${escapeHtml(line)}</strong>`;
        return index === 0
          ? `<strong>${escapeHtml(label)}：${escapeHtml(value)}</strong>`
          : `<div class="chart-tooltip-row"><span>${escapeHtml(label)}</span><span>${escapeHtml(value)}</span></div>`;
      }).join("");
      showTooltip({tooltipId, host: target.closest(".stock-page-panel") ? document.body : target.closest("dialog[open]") || target.closest("dialog") || document.body, html, event});
    };
    document.addEventListener("focusin", event => {
      const target=event.target.closest(selector);
      if(target)requestAnimationFrame(()=>{
        // Focus may first scroll a cell into view. Show after that scroll has
        // cleared old tooltips, so keyboard users retain the new explanation.
        if(document.activeElement!==target||!target.isConnected)return;
        const rect=target.getBoundingClientRect();show(target,{clientX:rect.left,clientY:rect.bottom});
      });
    });
    document.addEventListener("focusout", hide);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("click", hide);
    document.addEventListener("close", hide, true);
    document.addEventListener("pointerover", event => {
      const target = event.target.closest(selector);
      if (target) show(target, event);
    });
    document.addEventListener("pointermove", event => {
      const target = event.target.closest(".pe-help[data-research-tooltip], .research-year[data-research-tooltip], .anchor-item[data-research-tooltip], .quality-line-canvas[data-research-tooltip]");
      if (target) show(target, event);
    });
    document.addEventListener("pointerout", event => {
      const target = event.target.closest(".pe-help[data-research-tooltip], .research-year[data-research-tooltip], .anchor-item[data-research-tooltip], .quality-line-canvas[data-research-tooltip]");
      if (target && !target.contains(event.relatedTarget)) hide();
    });
  }

  function drawUnavailableChart(canvas, message) {
    document.querySelector("#dashboard-chart-tooltip")?.remove();
    const dpr = window.devicePixelRatio || 1, width = canvas.clientWidth, height = canvas.clientHeight;
    canvas.width = width * dpr; canvas.height = height * dpr;
    const context = canvas.getContext("2d"); context.scale(dpr, dpr); context.clearRect(0, 0, width, height);
    context.fillStyle = "#687684"; context.font = "13px sans-serif"; context.textAlign = "center";
    context.fillText(message, width / 2, height / 2); context.textAlign = "left";
    canvas.onmousemove = null; canvas.onmouseleave = null;
  }

  function drawLoadingChart(canvas, message) {
    document.querySelector("#dashboard-chart-tooltip")?.remove();
    const dpr = window.devicePixelRatio || 1, width = canvas.clientWidth, height = canvas.clientHeight;
    canvas.width = width * dpr; canvas.height = height * dpr;
    const context = canvas.getContext("2d"); context.scale(dpr, dpr); context.clearRect(0, 0, width, height);
    const x = width / 2 - 74, y = height / 2;
    context.strokeStyle = "#5470c6"; context.lineWidth = 2;
    context.beginPath(); context.arc(x, y - 3, 8, Math.PI * .15, Math.PI * 1.75); context.stroke();
    context.fillStyle = "#687684"; context.font = "13px sans-serif"; context.textAlign = "left";
    context.fillText(message, x + 18, y + 2); context.textAlign = "left";
    canvas.onmousemove = null; canvas.onmouseleave = null;
  }

  function redrawActivePriceChart() {
    if (!document.querySelector("#detail-modal").open) return;
    const asset = (detailType === "index" ? indices : stocks)[detailIndex];
    if (!asset) return;
    const pricePane = document.querySelector("#pane-price");
    if (!pricePane || pricePane.classList.contains("active")) drawPriceChart(asset, detailType);
    if (detailType === "index") drawPeChart(asset);
  }

  document.addEventListener("trend-dashboard-range-change", event => {
    if (runtimeState.source !== "api") return;
    const {months, type, index} = event.detail || {};
    const asset = type === "index" ? indices[index] : stocks[index];
    if (!asset) return;
    requestDetailSection(asset, type, "history", detailGeneration);
    refreshDetailSection(asset,type,"history");
  });

  document.addEventListener("click", async event => {
    if (!event.target.closest("#dashboard-logout")) return;
    await window.TrendDashboardAuth.signOut();
    setSourceStatus("mock", "已退出 · 本地 Mock");
  });

  async function loadOverview() {
    const initial = runtimeState.source !== "api";
    if (initial) pendingOverview("正在加载最新数据…");
    setSourceStatus(initial ? "loading" : "api", "正在加载最新数据…");
    runtimeState.token = await window.TrendDashboardAuth.ensureAuthenticated();
    if (initial) setSourceStatus("loading", "正在加载最新数据…");
    try {
      const payload = await apiFetch("/overview");
      const activeCode = document.querySelector("#detail-modal").open && detailType === "stock" ? stocks[detailIndex]?.code : null;
      applyOverview(payload);
      const issues = payload.completeness && (payload.completeness.asset_issues || payload.completeness.missing_asset_signals);
      const issueLabels = Array.isArray(issues) ? issues.map(item => item && item.symbol).filter(Boolean) : [];
      const suffix = issueLabels.length ? ` · ${issueLabels.join("、")} 数据延迟` : "";
      setSourceStatus("api", `Edge API · 版本 ${String(payload.version || "—").slice(0, 8)}${suffix}`, payload.generated_at);
      renderAll();
      readyOverview();
      if (activeCode) {
        const activeIndex = stocks.findIndex(item => item.code === activeCode);
        if (activeIndex >= 0) openDetail("stock", activeIndex);
        else document.querySelector("#detail-modal").close();
      }
      window.dispatchEvent(new CustomEvent("trend-dashboard-overview", {detail:payload}));
    } catch (error) {
      if (String(error.message).includes("unauthorized")) {
        window.TrendDashboardAuth.clearSession();
        window.TrendDashboardAuth.showGate("登录已失效，请重新登录。");
      }
      setSourceStatus("error", `最新数据加载失败：${error.message}`);
      if (initial) pendingOverview("最新数据加载失败，请重试。", true);
    }
  }

  async function boot() {
    const existingNames = new Set(indices.map(item => item.name));
    indices.push(...EXTRA_MOCK_INDICES.filter(item => !existingNames.has(item.name)));
    pairs.splice(0, pairs.length, ...MOCK_COMPASS);
    renderAll();
    if (!runtimeState.apiBase || !window.TrendDashboardAuth) {
      setSourceStatus("mock", "本地 Mock · 12 个指数 / 9 只股票");
      return;
    }
    await loadOverview();
  }

  window.TrendDashboardRuntime = {positionChartTooltip, refresh:loadOverview, request:apiFetch,
    supportsStockOrder:()=>runtimeState.stockOrderEnabled===true,
    comparisonContext:()=>({version:runtimeState.version,stocks:stocks,source:runtimeState.source})};
  window.addEventListener("trend-dashboard-authenticated", () => loadOverview());
  window.addEventListener("trend-dashboard-signed-out", () => {
    runtimeState.stockOrderEnabled = false;
    runtimeState.source = "loading";
    pendingOverview("登录后加载最新数据…");
    setSourceStatus("loading", "已退出");
  });
  bindResearchTooltips();
  let publicationInFlight=null,publicationQueued=false;
  async function checkPublication(resuming=false) {
    if (runtimeState.source !== "api" || document.hidden || (document.querySelector("main")?.hidden && document.querySelector("#stock-research")?.hidden)) return;
    if(publicationInFlight){publicationQueued ||= resuming;return publicationInFlight;}
    if(resuming&&publicationPacket)renderPublicationStatus(publicationPacket,true);
    const version=runtimeState.version,token=runtimeState.token,generation=publicationGeneration,request=++publicationRequest;
    const stillCurrent=()=>!document.hidden&&runtimeState.source==='api'&&runtimeState.version===version&&runtimeState.token===token&&publicationGeneration===generation&&publicationRequest===request;
    publicationInFlight=(async()=>{
      try{
        const status=await apiFetch('/data-status?version='+encodeURIComponent(version||''));
        if(stillCurrent()&&!publicationQueued){
          if((status.review?.revision??null)!==runtimeState.reviewRevision||(status.runtime?.current_version_id&&status.runtime.current_version_id!==runtimeState.version))await loadOverview();
          else renderPublicationStatus(status);
        }
      }catch(_){if(stillCurrent()&&!publicationQueued&&publicationPacket)renderPublicationStatus(publicationPacket,true);}
      finally{publicationInFlight=null;if(publicationQueued){publicationQueued=false;queueMicrotask(()=>checkPublication(true));}}
    })();
    return publicationInFlight;
  }
  setInterval(()=>checkPublication(),15000);
  window.addEventListener('trend-dashboard-main-visible',()=>checkPublication(true));
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)checkPublication(true);});
  boot();
})();
