/* Annual fundamentals presentation. Values and comparisons come from the published snapshot. */
(() => {
  const fields = {
    revenue: ["营业收入", "亿元"], revenue_yoy: ["营收同比", "%"],
    net_profit: ["归母净利润", "亿元"], net_profit_yoy: ["归母同比", "%"],
    deducted_net_profit: ["扣非归母净利润", "亿元"], deducted_net_profit_yoy: ["扣非同比", "%"],
    gross_margin: ["毛利率", "%"], net_interest_margin: ["净息差", "%"],
    net_margin: ["归母净利率", "%"], deducted_to_profit: ["扣非／归母", "%"], roe: ["加权平均ROE", "%"],
    operating_cashflow: ["经营现金流", "亿元"], capital_expenditure: ["资本开支", "亿元"],
    free_cashflow: ["自由现金流", "亿元"], operating_cashflow_to_profit: ["经营现金流／归母", "倍"],
    free_cashflow_to_profit: ["自由现金流／归母", "倍"],
    asset_liability_ratio: ["资产负债率", "%"], monetary_funds: ["货币资金", "亿元"],
    core_tier1_capital_ratio: ["核心一级资本充足率", "%"],
    non_performing_loan_ratio: ["不良贷款率", "%"], provision_coverage: ["拨备覆盖率", "%"],
    dividend_per_share: ["每股分红", "元/股"], payout_ratio: ["股利支付率", "%"],
  };
  const escape = value => String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);
  const displayValue = (value, unit) => Number.isFinite(value) ? value / (unit === "亿元" ? 1e8 : 1) : null;
  const format = (value, unit) => Number.isFinite(value) ? value.toLocaleString("zh-CN", {
    minimumFractionDigits: unit === "元/股" ? 4 : 2, maximumFractionDigits: unit === "元/股" ? 4 : 2,
  }) : "—";
  const sign = value => value > 0 ? "+" : "";
  const negative = value => value < 0 ? "neg" : "";
  const tipText = "自由现金流 = 经营活动产生的现金流量净额 − 资本开支。资本开支取合并现金流量表的购建固定资产、无形资产和其他长期资产支付的现金。";
  const blue = "#4a73a8", teal = "#087f89", gold = "#ad935d", amber = "#a66b00";
  const profitKeys = ["net_profit", "deducted_net_profit"];
  const revisionLabels = {
    original_report: "原年报口径", latest_available: "最新披露口径", reported_comparative: "年报比较数据",
    restated_comparative: "年报追溯调整后", not_comparable: "口径不可比",
  };

  function markup(data, selectedBankMetric, selectedProfitMetric) {
    if (data?.schema_version !== 1 || !data.years?.length) {
      return `<div class="data-missing">${escape(data?.status || "年度基本面尚未接入当前发布版本")}</div>`;
    }
    const { rows, layout, latest_year: latest, statistics, comparison } = data;
    const years = [...data.years].sort((a, b) => a - b);
    const bank = layout === "bank", nonfinancial = layout === "nonfinancial";
    const current = rows[latest];
    const cell = (entry, key, year, unit = fields[key][1]) => {
      const value = displayValue(entry?.value, unit);
      const text = (key.endsWith("_yoy") ? sign(value) : "") + format(value, unit)
        + (year === "cagr" && Number.isFinite(value) ? "%" : "");
      return entry?.sources?.length || entry?.reason
        ? `<button type="button" class="av-cell ${negative(value)}" data-av-cell="${key}" data-av-year="${year}" aria-label="${escape(fields[key][0] + " " + text + "，查看依据")}">${text}</button>`
        : `<span class="${negative(value)}">${text}</span>`;
    };
    const series = (key, kind = "line", color = blue, secondary = false) => ({
      label: fields[key][0], kind, color, ...(secondary ? {unit: fields[key][1]} : {}),
      values: years.map(year => displayValue(rows[year][key]?.value, fields[key][1])),
    });
    const chart = (unit, list, title = "") => `<div class="av-chart"><div class="av-chart-head">
      ${title ? `<h5 class="av-chart-title">${title}</h5>` : ""}
      <div class="av-legend">${list.map(s => `<span><i class="${s.kind}" style="--series:${s.color}"></i>${s.label}</span>`).join("")}</div></div>
      <canvas role="img" aria-label="${escape(list.map(s => s.label).join("、"))}" data-av-chart="${escape(JSON.stringify({unit, years, list}))}"></canvas></div>`;
    const pair = (...charts) => `<div class="av-chart-pair">${charts.join("")}</div>`;
    const card = (title, content, wide = false, controls = "") =>
      `<article class="av-card${wide ? " av-card-wide" : ""}"><header><h4>${title}</h4>${controls}</header>${content}</article>`;
    const kpiKeys = ["revenue", "net_profit", "roe", ...(bank ? ["core_tier1_capital_ratio"] : nonfinancial ? ["free_cashflow", "capital_expenditure"] : [])];
    const kpis = kpiKeys.map(key => {
      const pct = key === "roe" || key === "core_tier1_capital_ratio";
      const change = pct ? comparison[key] : current[key + "_yoy"];
      const label = key === "capital_expenditure" ? `<span title="资本开支：购建固定资产、无形资产和其他长期资产支付的现金">Capex</span>` : key === "free_cashflow" ? `<span tabindex="0" title="${tipText}">${fields[key][0]}</span>` : fields[key][0];
      return `<div><div class="av-kpi-label">${label}<small>${latest} 年</small></div><div class="av-kpi-value"><strong>${cell(current[key], key, latest)}</strong>
        <small>${fields[key][1]}</small>${change ? `<span class="av-kpi-change ${negative(change.value)} ${change.value>0?"pos":""}">${pct?"较上年":"同比"} ${sign(change.value)}${format(change.value, "%")}${Number.isFinite(change.value) ? pct ? "个百分点" : "%" : ""}</span>` : ""}</div></div>`;
    }).join("");
    const amountAndGrowth = key => chart("亿元", [
      series(key, "bar"),
      {...series(key + "_yoy", "line", amber, true), label: "同比增长率", growthRate: true},
    ]);
    const selectedProfit = profitKeys.includes(selectedProfitMetric) ? selectedProfitMetric : profitKeys[0];
    const profitControls = `<div class="av-switch" role="group" aria-label="利润指标">${profitKeys.map(key =>
      `<button type="button" data-av-mode="${key}" aria-pressed="${key === selectedProfit}">${fields[key][0]}</button>`).join("")}</div>`;
    const earnings = card("营收与利润", `<div class="av-chart-pair av-earnings">
      <div>
        <div class="av-earnings-top"><h5 class="av-chart-title">营业收入</h5></div>
        ${amountAndGrowth("revenue")}
      </div>
      <div>
        <div class="av-earnings-top"><h5 class="av-chart-title">利润</h5>${profitControls}</div>
        ${profitKeys.map(key => `<div data-av-panel="${key}" ${key === selectedProfit ? "" : "hidden"}>${amountAndGrowth(key)}</div>`).join("")}
      </div>
    </div>`, true);
    const returnCard = card("资本回报", chart("%",[series("roe")]), !bank && !nonfinancial);
    const marginKey = bank ? "net_interest_margin" : "gross_margin";
    const margin = bank || nonfinancial ? card(fields[marginKey][0],chart("%",[series(marginKey)])) : "";
    const distribution = chart("元/股",[series("dividend_per_share","bar"),series("payout_ratio","line",teal,true)],nonfinancial?"每股回报":"");
    const bankKeys = ["core_tier1_capital_ratio","non_performing_loan_ratio","provision_coverage"];
    const selected = bankKeys.includes(selectedBankMetric) ? selectedBankMetric : bankKeys[0];
    const controls = `<div class="av-switch" role="group" aria-label="资本与资产质量指标">${bankKeys.map(key =>
      `<button type="button" data-av-mode="${key}" aria-pressed="${key === selected}">${key === bankKeys[0] ? "资本充足率" : fields[key][0]}</button>`).join("")}</div>`;
    const bankCard = card("资本与资产质量", bankKeys.map(key => `<div data-av-panel="${key}" ${key === selected ? "" : "hidden"}>${chart("%",[series(key)])}</div>`).join(""), false, controls);
    const later = bank ? `<div class="av-grid av-bank-pair av-card-wide">${card("股东回报与分配",distribution)}${bankCard}</div>`
      : nonfinancial ? card("现金创造与股东回报",pair(chart("亿元",[series("operating_cashflow","bar"),series("capital_expenditure","bar",gold),series("free_cashflow","line",teal)],"现金与再投资"),distribution),true)
        + card("资产负债与资金缓冲",pair(chart("%",[series("asset_liability_ratio")]),chart("亿元",[series("monetary_funds","bar",teal)])),true)
      : card("股东回报与分配",distribution,true);
    const groups = [
      ["规模与增长",["revenue","revenue_yoy","net_profit","net_profit_yoy","deducted_net_profit","deducted_net_profit_yoy"]],
      ["盈利质量与回报",[...(bank || nonfinancial ? [marginKey] : []),"net_margin","deducted_to_profit","roe"]],
    ];
    if (bank) groups.push(["资本与资产质量",bankKeys]);
    if (nonfinancial) groups.push(["现金流",["operating_cashflow","capital_expenditure","free_cashflow","operating_cashflow_to_profit","free_cashflow_to_profit"]],["财务结构",["asset_liability_ratio","monetary_funds"]]);
    groups.push(["股东回报",["dividend_per_share","payout_ratio"]]);
    const columns = render => groups.map(([,keys]) => keys.map((key,index) => render(key,index === 0 ? ' class="av-group-start"' : "")).join("")).join("");
    const tableRow = (title, render) => `<tr><th scope="row" class="av-year">${title}</th>${columns((key,attrs) => `<td${attrs}>${render(key)}</td>`)}</tr>`;
    const interval = years.at(-1) - years[0];
    return `<div class="av-kpis">${kpis}</div>
      <div class="av-grid">${earnings}${returnCard}${margin}${later}</div>
      <section class="av-card av-table-section"><header><h4 id="annual-summary-title">年度数据汇总</h4></header>
      <div class="av-table" role="region" aria-labelledby="annual-summary-title" tabindex="0"><table>
      <thead><tr><th class="av-year" scope="col" rowspan="2">年度</th>${groups.map(([label,keys]) => `<th scope="colgroup" class="av-group-start" colspan="${keys.length}">${label}</th>`).join("")}</tr>
      <tr>${columns((key,attrs) => `<th scope="col"${attrs}>${fields[key][0]}<small>／${fields[key][1]}</small></th>`)}</tr></thead>
      <tbody>${years.map(year => tableRow(year,key => cell(rows[year][key],key,year))).join("")}</tbody>
      <tfoot>${tableRow("区间中位数",key => cell(statistics[key]?.median,key,"median"))}
      ${tableRow(interval ? interval + " 年复合增速" : "区间复合增速",key => cell(statistics[key]?.cagr,key,"cagr","%"))}</tfoot></table></div></section>
      <div class="av-tip" hidden></div>`;
  }

  function tooltip(pane) { return pane.querySelector(".av-tip"); }
  function hideTip(pane) { const tip = tooltip(pane); if (tip) tip.hidden = true; }
  function axisTicks(min, max) {
    const intervals = 4;
    const integerTicks = max - min >= intervals;
    const minimumStep = (max - min) / intervals;
    const base = 10 ** Math.floor(Math.log10(minimumStep));
    const step = [1, 1.5, 2, 2.5, 3, 4, 5, 10, 20].map(factor => factor * base).find(candidate =>
      (!integerTicks || Number.isInteger(candidate)) &&
      Math.ceil(-min / candidate) + Math.ceil(max / candidate) <= intervals
    );
    const bottom = -Math.ceil(-min / step);
    return Array.from({length: intervals + 1}, (_, index) => (bottom + index) * step);
  }
  function draw(pane) {
    for(const canvas of pane.querySelectorAll('[data-av-chart]')){
      const width=canvas.clientWidth,height=canvas.clientHeight;
      if(!width||!height)continue;
      const {unit,years,list}=JSON.parse(canvas.dataset.avChart);
      const values=list.filter(s=>!s.unit).flatMap(s=>s.values).filter(Number.isFinite);
      const secondary=list.find(s=>s.unit);
      const secondaryValues=secondary?.values.filter(Number.isFinite)??[];
      const ticks=axisTicks(Math.min(0,...values),Math.max(values.length ? .01 : 1,...values)*1.12);
      const secondaryTicks=axisTicks(Math.min(0,...secondaryValues),Math.max(secondary?.growthRate?5:100,...secondaryValues));
      const min=ticks[0],max=ticks.at(-1),dpr=devicePixelRatio||1;
      const secondaryMin=secondaryTicks[0],secondaryMax=secondaryTicks.at(-1);
      const tickLabel=value=>value.toLocaleString('zh-CN',{maximumFractionDigits:8});
      canvas.width=width*dpr;canvas.height=height*dpr;
      const c=canvas.getContext('2d');c.scale(dpr,dpr);
      const left=46,right=width-(secondary?38:10),top=23,bottom=height-25,step=(right-left)/years.length;
      const x=i=>left+(i+.5)*step,y=v=>bottom-(v-min)/(max-min)*(bottom-top);
      const secondaryY=v=>bottom-(v-secondaryMin)/(secondaryMax-secondaryMin)*(bottom-top);
      c.font='11px sans-serif';c.fillStyle='#637b92';
      c.textAlign='right';c.fillText(unit,left-6,13);
      if(secondary){
        c.textAlign='left';c.fillText(secondary.unit,right+6,13);
      }
      for(let i=0;i<ticks.length;i++){
        const value=ticks[i],yy=y(value);
        c.strokeStyle='#dbe5ef';c.setLineDash(i===0?[]:[3,4]);c.beginPath();c.moveTo(left,yy);c.lineTo(right,yy);c.stroke();
        c.fillStyle='#637b92';c.textAlign='right';c.fillText(tickLabel(value),left-6,yy+4);
        if(secondary){
          c.textAlign='left';
          c.fillText(tickLabel(secondaryTicks[i]),right+6,yy+4);
        }
      }
      if(secondary?.growthRate&&secondaryMin<0){
        const zero=secondaryY(0);
        c.strokeStyle='#a9c4ce';c.setLineDash([4,4]);
        c.beginPath();c.moveTo(left,zero);c.lineTo(right,zero);c.stroke();
      }
      c.setLineDash([]);c.textAlign='center';
      years.forEach((year,index)=>{if(width>320||index%2===0||index===years.length-1)c.fillText(String(year).slice(2),x(index),height-7);});
      const bars=list.filter(s=>s.kind==='bar'),barWidth=Math.min(20,step*.7/Math.max(1,bars.length));
      bars.forEach((s,index)=>{s.values.forEach((v,i)=>{c.fillStyle=v<0?'#13815c':s.color;if(Number.isFinite(v))c.fillRect(x(i)+(index-bars.length/2)*barWidth,y(Math.max(0,v)),barWidth-1,Math.abs(y(v)-y(0)));});});
      for(const s of list.filter(s=>s.kind==='line')){
        c.strokeStyle=s.color;c.lineWidth=2;c.beginPath();let connected=false;
        const plotY=s.unit?secondaryY:y;
        s.values.forEach((v,i)=>{if(!Number.isFinite(v)){connected=false;return;}if(connected)c.lineTo(x(i),plotY(v));else c.moveTo(x(i),plotY(v));connected=true;});c.stroke();
        s.values.forEach((v,i)=>{if(!Number.isFinite(v))return;c.beginPath();c.arc(x(i),plotY(v),3,0,2*Math.PI);c.fillStyle='#fff';c.fill();c.stroke();});
      }
      canvas.onpointermove=event=>{
        const index=Math.max(0,Math.min(years.length-1,Math.floor((event.clientX-canvas.getBoundingClientRect().left-left)/step)));
        const tip = tooltip(pane);
        delete tip.dataset.target;
        tip.classList.add("chart-tooltip-follow");
        tip.replaceChildren();
        const readings=list.map(s=>{
          const value=s.values[index];
          if(!Number.isFinite(value))return s.label+'：—';
          if(s.growthRate)return s.label+'：'+sign(value)+format(value,'%')+'%';
          return s.label+'：'+format(value,s.unit||unit)+' '+(s.unit||unit);
        });
        for(const label of [years[index]+'年',...readings]){
          const line=document.createElement('div');line.textContent=label;tip.append(line);
        }
        tip.hidden=false;
        window.TrendDashboardRuntime.positionChartTooltip(tip, event.clientX, event.clientY, canvas.closest("dialog"));
      };
      canvas.onpointerenter = canvas.onpointermove;
      canvas.onpointerleave = () => hideTip(pane);
    }
  }
  function showEvidence(pane, button, data) {
    const {avCell: key,avYear: year} = button.dataset;
    const entry = data.rows[year]?.[key] || data.statistics[key]?.[year];
    const tip = tooltip(pane);
    if (!entry || !tip) return;
    if (!tip.hidden && tip.dataset.target === key + year) {
      hideTip(pane);
      return;
    }
    tip.classList.remove("chart-tooltip-follow");
    tip.dataset.target = key + year;
    const list = entry.sources.map(source => {
      const url = /^https?:\/\//i.test(source.url || "") ? source.url : "";
      const title = escape(source.title || source.plan_key || "正式核实依据");
      return `<li>${url ? `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${title}</a>` : title}
        <br>${escape([source.report_period, source.source_report_period !== source.report_period ? source.source_report_period : null,
          source.announcement_date, revisionLabels[source.revision_basis], source.value, source.unit].filter(Boolean).join(" · "))}</li>`;
    }).join("");
    tip.innerHTML = `<strong>${fields[key][0]}</strong>${entry.reason ? `<div>${escape(entry.reason)}</div>` : ""}${list ? `<ul>${list}</ul>` : ""}`;
    tip.hidden = false;
    const anchor = button.getBoundingClientRect(), rect = tip.getBoundingClientRect();
    tip.style.left = Math.max(8, Math.min(anchor.left, innerWidth - rect.width - 8)) + "px";
    tip.style.top = Math.max(8, Math.min(anchor.bottom + 5, innerHeight - rect.height - 8)) + "px";
  }
  function activate(pane, asset) {
    if (!pane) return;
    pane.onclick = event => {
      const mode = event.target.closest("[data-av-mode]");
      if (mode) {
        const key = mode.dataset.avMode;
        if (profitKeys.includes(key)) asset.annualProfitMetric = key;
        else asset.annualBankMetric = key;
        const card = mode.closest(".av-card");
        card.querySelectorAll("[data-av-mode]").forEach(control => control.setAttribute("aria-pressed", String(control === mode)));
        card.querySelectorAll("[data-av-panel]").forEach(panel => panel.hidden = panel.dataset.avPanel !== key);
        hideTip(pane);
        draw(pane);
      } else {
        const button = event.target.closest("[data-av-cell]");
        if (button) showEvidence(pane, button, asset.annual);
        else if (!event.target.closest(".av-tip")) hideTip(pane);
      }
    };
    if (pane.classList.contains("active")) requestAnimationFrame(() => draw(pane));
  }
  document.addEventListener("click", event => {
    if (event.target.closest('.modal-tab[data-pane="annual"]')) requestAnimationFrame(() => {
      const pane = document.querySelector("#pane-annual.active");
      if (pane) draw(pane);
    });
  });
  document.addEventListener("scroll", event => {
    const pane = document.querySelector("#pane-annual");
    if (pane && event.target !== tooltip(pane)) hideTip(pane);
  }, true);
  window.addEventListener("resize", () => {
    const pane = document.querySelector("#pane-annual.active");
    if (pane) { hideTip(pane); draw(pane); }
  });
  window.TrendAnnual = {markup, activate};
})();
