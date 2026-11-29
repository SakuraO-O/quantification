// Operational status presentation. Investment calculations remain in Python.
type Row = Record<string, any>;
const names: Row = {CN:"A股", HK:"港股", US:"美股"};
const zones: Row = {CN:"Asia/Shanghai", HK:"Asia/Hong_Kong", US:"America/New_York"};
export function validDate(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(value + "T00:00:00Z");
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0,10) === value ? value : null;
}
export function actualDate(asset: Row): string | null {
  // A delayed asset's trade_date is the EXPECTED date, not an observation.
  return asset.data_status === "delayed" ? validDate(asset.last_valid_trade_date)
    : validDate(asset.last_valid_trade_date) || validDate(asset.trade_date);
}
function dayAt(now: Date, zone: string): string {
  return new Intl.DateTimeFormat("en-CA", {timeZone:zone, year:"numeric",month:"2-digit",day:"2-digit"}).format(now);
}
function shift(day: string, n: number): string {
  const d = new Date(day+"T00:00:00Z"); d.setUTCDate(d.getUTCDate()+n); return d.toISOString().slice(0,10);
}
export function nextPublication(now: Date): string {
  const day = dayAt(now,"Asia/Shanghai");
  const time = new Intl.DateTimeFormat("en-GB",{timeZone:"Asia/Shanghai",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).format(now);
  // Same planned slots as trend_observer_v2.yml; these are start times, not ETAs.
  const slots=["07:30","20:30"];
  const weekday=new Date(day+"T00:00:00Z").getUTCDay();
  if (weekday!==0) for (let minute=8*60;minute<=9*60+30;minute+=10) {
    slots.push(`${String(Math.floor(minute/60)).padStart(2,"0")}:${String(minute%60).padStart(2,"0")}`);
  }
  const next=slots.sort().find(slot=>slot>time);
  return next ? `${day} ${next}` : `${shift(day,1)} 07:30`;
}
export function publicationStatus(version: Row, assets: Row[], runtime: Row | null, now = new Date()) {
  const known = !!runtime && ["current","pending","publishing","failed"].includes(runtime.state);
  const details: {kind:string; text:string; occurred_at?:string}[] = [];
  let calendarUnknown = false, delayed = false, closed = false;
  const markets = ["CN","HK","US"].filter(m => assets.some(a=>a.market===m)).map(market => {
    const group = assets.filter(a=>a.market===market);
    const dates = group.map(actualDate).filter((d): d is string => !!d).sort();
    const date = dates.at(-1) || null;
    const today = dayAt(now,zones[market]);
    const calendar = (Array.isArray(runtime?.calendars) ? runtime.calendars : []).find((c:Row)=>c.market===market && validDate(c.trade_date)===today && typeof c.is_trading_day === "boolean");
    const flags: string[] = [];
    if (known && calendar?.is_trading_day===false) {
      closed = true; flags.push("休市");
      let first=today,last=today;
      const prev=validDate(calendar.previous_trade_date), next=validDate(calendar.next_trade_date);
      if (prev && next && prev<today && next>today) {first=shift(prev,1);last=shift(next,-1);}
      details.push({kind:"市场休市",text:`${names[market]}${first===last?first:`${first}至${last}`}休市。`});
    } else if (known && !calendar) {
      calendarUnknown = true;
      details.push({kind:"交易日历未知",text:`${names[market]}交易日历未知，最新行情截至${date || "—"}。`});
    }
    const issues: Row[] = version.completeness?.asset_issues || version.completeness?.missing_asset_signals || [];
    for (const asset of group) {
      if (asset.data_status!=="delayed") continue;
      delayed = true;
      const issue=issues.find(i=>i.symbol===asset.symbol);
      const reason=String(asset.data_issue || issue?.reason || "原因待确认");
      details.push({kind:"行情延迟",text:`${asset.name || asset.symbol}行情延迟，实际日期${actualDate(asset) || "-"}，原因：${reason}。`});
    }
    if (group.some(a=>a.data_status==="delayed")) flags.push("数据延迟");
    return {market,label:names[market],date,flags};
  });
  const pending = known && ["pending","publishing"].includes(runtime!.state);
  const failed = known && runtime!.state==="failed";
  if (!known) details.push({kind:"运行状态未知",text:"运行状态接口暂时不可用，保留当前已发布版本及已知行情日期。"});
  if (pending) details.push({kind:"已入库待发布",text:`${runtime!.state==="publishing"?"正在计算或校验。":""}下次计划发布时间：${nextPublication(now)}（北京时间，计划启动时间）。`});
  if (failed) {
    const attempt = runtime!.latest_attempt || {};
    const failedTasks=Object.entries(runtime!.latest_batch?.tasks || {}).filter(([,s])=>s==="failed").map(([task])=>task);
    const reason=attempt.status==="failed" ? String(attempt.error || "原因待确认") : failedTasks.length ? `上游任务失败：${failedTasks.join("、")}` : "原因待确认";
    details.push({kind:"发布失败",text:`发布失败，失败原因：${reason}。当前展示最近完整版本。`,...(attempt.status==="failed" && attempt.finished_at ? {occurred_at:attempt.finished_at} : {})});
  }
  if (runtime?.current_version_id && runtime.current_version_id!==version.dashboard_version_id) {
    details.push({kind:"版本更新",text:"已有新版本发布，刷新页面可查看；当前日期与数据版本仍对应本页内容。"});
  }
  // Matches the PRD priority; secondary issues are never discarded.
  const state=failed?"failed":!known?"unknown":calendarUnknown?"calendar_unknown":delayed?"delayed":pending?"pending":closed?"closed":"current";
  const labels:Row={failed:"发布失败",unknown:"运行状态未知",calendar_unknown:"交易日历未知",delayed:"行情延迟",pending:"已入库待发布",closed:"市场休市",current:"数据正常"};
  const tone=state==="failed"?"error":["unknown","calendar_unknown","closed"].includes(state)?"muted":["delayed","pending"].includes(state)?"warn":"good";
  return {state,label:labels[state],tone,markets,details};
}
