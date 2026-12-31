/* Presentation of Python-published quarterly figures; no financial rules here. */
window.TrendQuarterly = (() => {
  const keys = ["net_profit", "deducted_net_profit", "revenue", "operating_cashflow", "roe", "asset_liability_ratio"];
  const ratio = key => key === "roe" || key === "asset_liability_ratio";
  const escape = value => String(value ?? "—").replace(/[&<>"']/g, char =>
    ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[char]));
  const number = (value, key) => value == null ? "数据不足" :
    `${(Number(value) / (ratio(key) ? 1 : 1e8)).toFixed(2)}${ratio(key) ? "%" : "亿元"}`;
  const tableNumber = (value, key) => (Number(value) / (ratio(key) ? 1 : 1e8)).toFixed(2) + (ratio(key) ? "%" : "");
  const percent = value => value?.value == null ? escape(value?.status || "数据不足") :
    `${value.value > 0 ? "+" : ""}${Number(value.value).toFixed(2)}%`;
  const negative = value => value < 0 ? "quarter-negative" : "";
  const source = item => item
    ? `${item.report_period || "报告期待核对"} · ${item.source || "来源待核对"} · ${item.announcement_date || "公告日期待核对"}`
    : "待核对";
  const tooltip = (year, quarter, data, cell, key) => escape([
    `${year}年${quarter}季度 · ${data.label}`, number(cell.value, key),
    `口径：${({single_quarter:"单季度",year_to_date:"年初至今累计",quarter_end:"季度末"})[cell.basis] || "—"}`,
    `本期依据：${source(cell.source)}`,
    ...(cell.minus_source ? [`减项依据：${source(cell.minus_source)}`] : [])
  ].join("|"));

  function chart(data, years, key) {
    const points = data.years.flatMap((column, i) => column.quarters.map((cell, j) =>
      ({year:years[i], quarter:j + 1, cell, value:cell.value})));
    const values = points.map(item => item.value).filter(value => value != null);
    if (!values.length) return '<div class="data-missing">该指标暂无已核验季度数据。</div>';
    const missingYears = years.filter((_, i) => data.years[i].quarters.every(cell => cell?.value == null));
    const missingNote = missingYears.length
      ? `<p class="quarter-chart-note">暂无已核验季度值：${missingYears.join("、")} 年</p>`
      : "";
    if (ratio(key)) {
      const min = Math.min(...values), span = Math.max(...values) - min || 1;
      const xy = (item, index) => ({x:55 + index * 28, y:190 - (item.value - min) / span * 160});
      const groups = []; let group = [];
      points.forEach((item, index) => {
        if (item.value == null) { if (group.length) groups.push(group); group = []; }
        else group.push(xy(item, index));
      });
      if (group.length) groups.push(group);
      const paths = groups.map(items => {
        const [first, ...rest] = items;
        const d = `M ${first.x} ${first.y}` + rest.map((point, i) => {
          const prior = items[i], dx = (point.x - prior.x) / 3;
          return ` C ${prior.x + dx} ${prior.y} ${point.x - dx} ${point.y} ${point.x} ${point.y}`;
        }).join("");
        return `<path d="${d}" fill="none" stroke="#5470c6" stroke-width="2.5"/>`;
      }).join("");
      const dots = points.map((item, index) => item.value == null ? "" :
        `<circle cx="${xy(item,index).x}" cy="${xy(item,index).y}" r="5" fill="#5470c6" data-quarter-negative="${item.value < 0}" data-quarter-tip="${tooltip(item.year,item.quarter,data,item.cell,key)}"/>`).join("");
      const labels = years.map((year, i) => `<text x="${97 + i * 112}" y="219" text-anchor="middle">${year}</text>`).join("");
      return `<div class="quarter-chart-scroll"><svg class="quarter-line-chart" viewBox="0 0 1175 230" role="img" aria-label="${escape(data.label)}近十年季度曲线"><text x="7" y="13" class="quarter-axis-text">%</text>${[30,110,190].map((y,i)=>`<text x="42" y="${y}" text-anchor="end" class="quarter-axis-text">${Number((min + (2-i) * span / 2).toFixed(2))}</text>`).join("")}${paths}${dots}${labels}</svg></div>${missingNote}`;
    }
    const maximum = Math.max(...values.map(Math.abs), 1);
    const barHeight = value => Math.max(2, Math.abs(value) / maximum * 94);
    const positiveHeight = values.some(value => value >= 0) ? barHeight(Math.max(...values)) : 0;
    const negativeHeight = values.some(value => value < 0) ? barHeight(Math.min(...values)) : 0;
    const zero = 8 + positiveHeight;
    const plotHeight = zero + negativeHeight + 4;
    const columns = years.map((year, i) => `<div class="quarter-year"><div class="quarter-bars">${data.years[i].quarters.map((cell, j) => {
      if (cell.value == null) return '<span class="quarter-absent"></span>';
      const height = barHeight(cell.value);
      const top = cell.value < 0 ? zero : zero - height;
      return `<i class="quarter-bar ${negative(cell.value)}" style="left:${8 + j * 23}px;height:${height}px;top:${top}px" data-quarter-negative="${cell.value < 0}" data-quarter-tip="${tooltip(year,j+1,data,cell,key)}"></i>`;
    }).join("")}</div><span>${year}</span></div>`).join("");
    const axis = [`<span style="top:0">亿元</span>`];
    const peak = maximum / 1e8;
    const power = 10 ** Math.floor(Math.log10(peak));
    const step = ([0.2, 0.5, 1, 2, 5, 10].find(factor => factor * power >= peak / 4) || 10) * power;
    const precision = Math.min(8, Math.max(0, 1 - Math.floor(Math.log10(step))));
    for (let i = -4; i <= 4; i++) {
      const tick = i * step, pos = zero - tick / peak * 94;
      if (i && (pos < 15 || pos > plotHeight - 12 || Math.abs(pos-zero)<16)) continue;
      axis.push(`<span style="top:${pos}px">${Number(tick.toFixed(precision))}</span>`);
    }
    return `<div class="quarter-chart-scroll"><div class="quarter-bar-chart" style="--quarter-zero:${zero}px;--quarter-plot-height:${plotHeight}px"><div class="quarter-zero-line"></div><div class="quarter-axis" aria-hidden="true">${axis.join("")}</div>${columns}</div></div>${missingNote}`;
  }

  function render(key, quarterly) {
    const host = document.querySelector("#quarter-content");
    activeTarget = null;
    document.querySelector("#quarter-tooltip")?.remove();
    const data = quarterly?.metrics?.[key], years = quarterly?.years;
    if (!host || !data) return;
    const rows = [1,2,3,4].map(q => [`Q${q}`, ...data.years.map(year => year.quarters[q-1])]);
    if (ratio(key)) rows.push([key === "roe" ? "年度ROE" : "年末资产负债率",
      ...data.years.map(year => year.quarters[3])]);
    else {
      rows.push(["全年／已披露累计", ...data.years.map(year => ({value:year.year_value,status:year.year_status}))]);
      rows.push(["同期累计同比", ...data.years.map(year => year.comparison)]);
    }
    rows.push(["每股分红（元/股）", ...years.map(year => quarterly.dividends[String(year)])]);
    rows.push(["股利支付率", ...years.map(year => quarterly.dividends[String(year)])]);
    const missing = (reason, state) => {
      const text = reason || state || "数据不足";
      const label = state === "未披露" ? "未披露" : /待|未核验|未确认/.test(text) ? "待核实" : "数据不足";
      return `<span class="quarter-missing" tabindex="0" title="${escape(text)}" aria-label="${escape(label+"："+text)}">${label}</span>`;
    };
    const body = rows.map(([label,...cells]) => `<tr class="${["全年／已披露累计", "年度ROE", "年末资产负债率"].includes(label) ? "quarter-annual-total" : ""}"><th>${escape(label)}</th>${cells.map(cell => {
      let value;
      if (label === "每股分红（元/股）") value = cell?.per_share == null
        ? missing(null,cell?.status)
        : `${Number(cell.per_share).toFixed(4)}${cell.unimplemented ? "（含已批准未实施）" : ""}${cell.status !== "已核验" ? `（已确认部分；${escape(cell.status)}）` : ""}`;
      else if (label === "股利支付率") value = cell?.payout_ratio == null
        ? missing(cell?.payout_issue,cell?.status) : `${Number(cell.payout_ratio).toFixed(2)}%`;
      else if (label === "同期累计同比") value = cell?.value == null ? missing(cell?.reason,cell?.status) : percent(cell);
      else value = cell?.value == null ? (cell?.status === "未披露" ? '<span class="quarter-missing" title="尚未披露" aria-label="尚未披露">-</span>' : missing(cell?.reason,cell?.status)) : tableNumber(cell.value, key);
      const tone = negative(cell?.value);
      return `<td class="${tone} ${label.startsWith("每股分红") && cell?.per_share === 0 ? "quarter-zero" : ""}">${value}</td>`;
    }).join("")}</tr>`).join("");
    host.innerHTML = chart(data, years, key) +
      `<div class="quarter-table-scroll" tabindex="0" role="region" aria-label="季度数据汇总，可横向滚动查看全部年份"><table class="quarter-matrix"><thead><tr><th>${escape(data.label)}（${ratio(key) ? "%" : "亿元"}）</th>${years.map(year => `<th>${year}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div><p class="quarter-table-hint">横向滑动查看全部年份 · 悬停缺数提示可查看原因</p>`;
  }

  function pane(quarterly) {
    if (!quarterly || quarterly.status !== "已计算") return `<div class="data-missing">${escape(quarterly?.reason || "季度数据尚未发布或正式报告尚未核验")}</div>`;
    const top = quarterly.top;
    const summary = (key, label) => {
      const item = top.summary[key];
      return `<div class="metric-card"><div class="av-kpi-label">年初至今${label}</div><div class="av-kpi-value"><strong class="${negative(item?.value)}">${item?.value == null ? "数据不足" : (Number(item.value)/1e8).toFixed(2)}</strong><small class="q-unit">${item?.value == null ? "" : "亿元"}</small><span class="${negative(item?.comparison?.value)} ${item?.comparison?.value>0?"quarter-positive":""}">同期同比 ${percent(item?.comparison)}</span></div></div>`;
    };
    const perShare = value => value == null ? "—" : `${Number(value).toFixed(4)} 元/股`;
    const dividend = top.dividend || {}, payout = top.payout || {};
    const dividendYield = dividend.dividend_yield == null ? "—" : `${Number(dividend.dividend_yield).toFixed(2)}%`;
    return `<div class="quarter-summary">
      <div class="metric-card"><div class="av-kpi-label">最新报告期</div><div class="av-kpi-value"><strong>${escape(top.report_period)}</strong><span>公告日期：${escape(top.announcement_date || "待核对")}</span></div></div>
      ${summary("net_profit","归母净利润")}${summary("deducted_net_profit","扣非归母净利润")}${summary("revenue","营业总收入")}
      <div class="metric-card"><div class="av-kpi-label">${escape(top.dividend_year || "—")}年每股分红 · 已实施</div><div class="av-kpi-value"><strong>${["暂无记录","方案待批准"].includes(dividend.implemented_status)?escape(dividend.implemented_status):dividend.implemented_per_share == null ? "—" : Number(dividend.implemented_per_share).toFixed(4)}</strong><small class="q-unit">${dividend.implemented_per_share == null ? "" : "元/股"}</small><span>已批准未实施：${["暂无记录","方案待批准"].includes(dividend.approved_status)?escape(dividend.approved_status):perShare(dividend.approved_per_share)} · ${escape(dividend.detail_issue || dividend.status)}</span><span class="quarter-yield">股息率 ${dividendYield}</span></div></div>
      <div class="metric-card"><div class="av-kpi-label">股利支付率</div><div class="av-kpi-value"><strong>${payout.payout_ratio == null ? escape(payout.payout_issue || payout.status || "数据不足") : Number(payout.payout_ratio).toFixed(2)}</strong><small class="q-unit">${payout.payout_ratio == null ? "" : "%"}</small><span>${escape(top.payout_year || "—")}报告年度</span></div></div>
    </div><div class="chart-box"><div class="chart-title"><h4>近10年季度经营</h4><small>仅展示已核验财报${quarterly.year_range_issue ? ` · ${escape(quarterly.year_range_issue)}` : ""}</small></div>
      <div class="quarter-control">${keys.map((key,i) => `<button class="chart-chip ${i ? "" : "active"}" data-quarter-metric="${key}" aria-pressed="${!i}">${escape(quarterly.metrics[key]?.label || key)}</button>`).join("")}</div>
      <div id="quarter-content"></div></div>`;
  }

  let activeTarget = null;
  let pointerPosition = null;
  document.addEventListener("pointermove", event => {
    pointerPosition = {x:event.clientX, y:event.clientY};
    const target = event.target.closest?.("[data-quarter-tip]");
    const tip = document.querySelector("#quarter-tooltip");
    if (!target) {
      activeTarget = null;
      if (tip) tip.hidden = true;
      return;
    }
    const host = target.closest(".stock-page-panel") ? document.body : target.closest("dialog") || document.body;
    const visibleTip = tip || Object.assign(document.createElement("div"), {id:"quarter-tooltip", className:"chart-tooltip chart-tooltip-follow"});
    if (visibleTip.parentElement !== host) host.appendChild(visibleTip);
    if (target !== activeTarget) {
      activeTarget = target;
      visibleTip.replaceChildren(...target.dataset.quarterTip.split("|").map((line, index) => {
        const row = document.createElement("div");
        row.textContent = line;
        if (index === 1 && target.dataset.quarterNegative === "true") row.className = "quarter-tip-negative";
        return row;
      }));
    }
    visibleTip.hidden = false;
    window.TrendDashboardRuntime.positionChartTooltip(visibleTip, event.clientX, event.clientY, host.closest("dialog"));
  });
  const hideTooltip = () => {
    const tip = document.querySelector("#quarter-tooltip");
    activeTarget = null;
    if (tip) tip.hidden = true;
  };
  document.addEventListener("mouseleave", hideTooltip);
  document.addEventListener("scroll", event => {
    const hovered = pointerPosition && document.elementFromPoint(pointerPosition.x, pointerPosition.y)?.closest("[data-quarter-tip]");
    if (event.target.matches?.(".quarter-chart-scroll, .quarter-table-scroll") || hovered !== activeTarget) hideTooltip();
  }, true);
  document.addEventListener("click", hideTooltip);
  document.addEventListener("close", hideTooltip, true);
  return {pane, render};
})();
