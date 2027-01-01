
window.TrendReportYears=(()=>{
 let panel,active,decade,anchor=null,hovered=null;
 const valid=value=>value===''||(/^\d{4}$/.test(value)&&Number(value)>=1);
 function defaultYear(now=new Date()){
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
  const part=type=>Number(parts.find(p=>p.type===type).value),year=part('year');return String(part('month')<5?year-1:year);
 }
 const icon='<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true"><rect x="3" y="4" width="14" height="13" rx="1"/><path d="M3 8h14M7 2v4m6-4v4M6 11h2m3 0h2m-7 3h2m3 0h2"/></svg>';
 function html(prefix,label){return '<div class="report-year-field"><span>'+label+'</span><div class="report-year-range" role="group" aria-label="'+label+'范围">'+['start','end'].map((side,i)=>(i?'<span class="report-year-separator" aria-hidden="true">→</span>':'')+'<span class="report-year-input-wrap"><input id="'+prefix+'-year-'+side+'" class="report-year-input" type="text" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="'+(i?'结束年份':'开始年份')+'" aria-label="'+label+(i?'结束年份':'开始年份')+'" aria-haspopup="dialog" aria-expanded="false"></span>').join('')+'<button type="button" class="report-year-calendar" aria-label="选择年度范围">'+icon+'</button><button type="button" class="report-year-clear" aria-label="清空年度范围" hidden>×</button></div></div>'}
 function group(){return active.closest('.report-year-range')}
 function inputs(){return group().querySelectorAll('input')}
 function close(){if(panel)panel.hidden=true;if(active){inputs().forEach(input=>input.setAttribute('aria-expanded','false'));group().dataset.open='false'}active=null;anchor=null;hovered=null}
 function sync(input){const range=input.closest('.report-year-range');range.querySelector('.report-year-clear').hidden=Array.from(range.querySelectorAll('input')).every(field=>!field.value)}
 function normalize(pair){if(pair[0].value&&pair[1].value&&valid(pair[0].value)&&valid(pair[1].value)&&pair[0].value>pair[1].value){const first=pair[0].value;pair[0].value=pair[1].value;pair[1].value=first}}
 function commit(input){sync(input);input.dispatchEvent(new Event('change',{bubbles:true}))}
 function position(){const rect=group().getBoundingClientRect(),width=Math.min(308,innerWidth-24),height=panel.offsetHeight;panel.style.left=Math.max(12,Math.min(rect.left,innerWidth-width-12))+'px';panel.style.top=(rect.bottom+8+height<=innerHeight?rect.bottom+8:Math.max(12,rect.top-height-8))+'px'}
 function paint(){const pair=inputs(),chosen=anchor===null?Array.from(pair,input=>valid(input.value)&&input.value?Number(input.value):null):[anchor,hovered],bounds=chosen.filter(year=>year!==null),min=Math.min(...bounds),max=Math.max(...bounds);panel.querySelectorAll('[data-report-year]').forEach(button=>{const year=Number(button.dataset.reportYear);button.setAttribute('aria-pressed',String(bounds.includes(year)));button.classList.toggle('in-range',bounds.length===2&&year>min&&year<max)})}
 function draw(){panel.innerHTML='<div class="report-year-picker-head"><button type="button" data-year-shift="-10" aria-label="前十年"'+(decade===0?' disabled':'')+'>«</button><strong>'+String(Math.max(1,decade)).padStart(4,'0')+'年–'+String(Math.min(9999,decade+9)).padStart(4,'0')+'年</strong><button type="button" data-year-shift="10" aria-label="后十年"'+(decade===9990?' disabled':'')+'>»</button></div><div class="report-year-grid" role="group" aria-label="选择两个年份">'+Array.from({length:12},(_,i)=>decade-1+i).filter(year=>year>=1&&year<=9999).map(year=>'<button type="button" data-report-year="'+year+'" class="'+(year<decade||year>decade+9?'adjacent':'')+'" aria-pressed="false">'+String(year).padStart(4,'0')+'</button>').join('')+'</div><div class="report-year-picker-hint" role="status">'+(anchor===null?'任选两个年份，自动按先后排序':'已选 '+String(anchor).padStart(4,'0')+' 年，再选一个年份即生效')+'</div>';paint();position()}
 function open(input){if(active&&group()===input.closest('.report-year-range')){active=input;position();return}close();active=input;const pair=inputs();decade=Math.floor(Number(Array.from(pair,field=>field.value).find(value=>value&&valid(value))||defaultYear())/10)*10;
  if(!panel){panel=document.createElement('section');panel.className='report-year-picker';panel.setAttribute('role','dialog');panel.setAttribute('aria-label','选择报告年度范围');panel.hidden=true;document.body.append(panel);panel.addEventListener('mousedown',e=>{if(e.target.closest('button'))e.preventDefault()});panel.addEventListener('click',e=>{const button=e.target.closest('button');if(!button||button.disabled)return;if(button.dataset.yearShift){decade+=Number(button.dataset.yearShift);draw()}else if(button.dataset.reportYear){const year=Number(button.dataset.reportYear);if(anchor===null){anchor=year;hovered=null;draw()}else{const pair=inputs(),focus=active;pair[0].value=String(Math.min(anchor,year)).padStart(4,'0');pair[1].value=String(Math.max(anchor,year)).padStart(4,'0');pair.forEach(sync);close();commit(pair[1]);focus.focus()}}});panel.addEventListener('mouseover',e=>{const button=e.target.closest('[data-report-year]');if(anchor!==null&&button){hovered=Number(button.dataset.reportYear);paint()}});panel.addEventListener('mouseleave',()=>{if(active&&anchor!==null){hovered=null;paint()}})}
  panel.hidden=false;group().dataset.open='true';inputs().forEach(field=>field.setAttribute('aria-expanded','true'));draw();
 }
 function mount(root,prefix){const pair=['start','end'].map(side=>root.querySelector('#'+prefix+'-year-'+side)),range=pair[0].closest('.report-year-range');range.querySelector('.report-year-calendar').addEventListener('click',()=>{pair[0].focus();open(pair[0])});range.querySelector('.report-year-clear').addEventListener('click',()=>{pair.forEach(input=>{input.value='';sync(input)});close();commit(pair[1]);pair[0].focus()});range.addEventListener('click',e=>{if(e.target===range||e.target.classList.contains('report-year-separator')){pair[0].focus();open(pair[0])}});
  pair.forEach(input=>{input.value=defaultYear();sync(input);input.addEventListener('click',()=>open(input));input.addEventListener('input',()=>sync(input));input.addEventListener('change',()=>{normalize(pair);sync(input);close()});input.addEventListener('keydown',e=>{if(e.key==='Escape'){close();e.stopPropagation()}else if(e.key==='ArrowDown'){e.preventDefault();open(input)}else if(e.key==='Enter'){e.preventDefault();commit(input);close()}});});}
 function error(root,prefix){const pair=['start','end'].map(side=>root.querySelector('#'+prefix+'-year-'+side));const message=pair.every(input=>valid(input.value))?'':'请输入有效的四位年份。';pair.forEach(input=>input.parentElement.setAttribute('aria-invalid',String(!!message)));return message}
 function matches(root,prefix,year){const start=root.querySelector('#'+prefix+'-year-start').value,end=root.querySelector('#'+prefix+'-year-end').value;return (!start||Number(year)>=Number(start))&&(!end||Number(year)<=Number(end))}
 function setRange(root,prefix,start,end){const pair=['start','end'].map(side=>root.querySelector('#'+prefix+'-year-'+side));pair[0].value=start;pair[1].value=end;normalize(pair);pair.forEach(sync);close();commit(pair[1])}
 document.addEventListener('mousedown',e=>{if(active&&!panel.contains(e.target)&&!group().contains(e.target))close()});document.addEventListener('focusin',e=>{if(active&&!panel.contains(e.target)&&!group().contains(e.target))close()});document.addEventListener('keydown',e=>{if(e.key==='Escape')close()});window.addEventListener('resize',close);window.addEventListener('scroll',e=>{if(active&&!panel.contains(e.target))close()},true);
 return {html,mount,error,matches,setRange,defaultYear,close};
})();

(function () {
  'use strict';
  const auth = window.TrendDashboardAuth;
  const config = window.TREND_DASHBOARD_CONFIG || {};
  const base = config.reviewApiBase || String(config.apiBase || '').replace(/dashboard-api\/?$/, 'quarterly-review');
  if (!auth || !base) return;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const metrics = [['revenue','营业收入','CNY'],['net_profit','归母净利润','CNY'],['deducted_net_profit','扣非归母净利润','CNY'],['operating_cashflow','经营现金流','CNY'],['roe','加权净资产收益率','percent'],['asset_liability_ratio','资产负债率','percent'],['earnings_per_share','基本每股收益','CNY/share'],['free_cashflow','自由现金流','CNY'],['interest_debt_ratio','有息负债率','percent'],['operating_cashflow_per_share','每股经营现金流','CNY/share'],['capital_ratio','核心一级资本充足率','percent'],['net_interest_margin','净息差','percent'],['non_performing_loan_ratio','不良贷款率','percent'],['provision_coverage','拨备覆盖率','percent']];
  const categoryNames = {financial:'财报',dividend:'分红',market:'行情'};
  const stateNames = {normal:'正常',pending:'等待更新',running:'正在更新',failed:'失败',backoff:'等待自动重试',ready:'待手动重试',paused:'账号暂停'};
  const stages = {proposal:'预案',approved:'已批准未实施',implemented:'已实施'};
  const bases = {annual:'全年',year_to_date:'年初至今累计',quarter_end:'期末',single_quarter:'单季度',ttm:'TTM'};
  const providerNames = {eastmoney:'东方财富',tencent:'腾讯行情',cninfo:'巨潮资讯'};
  const time = value => {
    if(!value||!Number.isFinite(Date.parse(value)))return '—';
    return new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',...(/T\d{2}:\d{2}:\d{2}/.test(String(value))?{second:'2-digit'}:{}),hour12:false}).format(new Date(value));
  };
  const number = (value, digits=2, scale=1) => value == null || !Number.isFinite(Number(value)) ? '—' : (Number(value)/scale).toLocaleString('zh-CN',{minimumFractionDigits:digits,maximumFractionDigits:digits});
  const unit = value => ({CNY:'元',percent:'%', 'CNY/share':'元/股'}[value] || value || '单位未确认');
  const formatted = (value, basis, digits=2) => number(value,digits,basis==='CNY'?1e8:1);
  const stockLabel = row => `<b>${escape(row.name)}</b><small class="dv-sub">${escape(row.symbol)}</small>`;
  const link = (url, label) => /^https:\/\//.test(url || '') ? `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${escape(label)}</a>` : escape(label || '未关联直达链接');
  const percent = value => value == null ? '—' : number(value)+'%';
  const status = value => `<span class="fm-status ${value==='verified'?'':'candidate'}">${value==='verified'?'已核实':'待核实'}</span>`;
  const facts = rows => `<dl class="fm-facts">${rows.map(([label,value])=>`<dt>${escape(label)}</dt><dd>${value == null ? '—' : value}</dd>`).join('')}</dl>`;
  function marketRange() {
    const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
    const day = new Date(today+'T00:00:00Z');
    const at = offset => new Date(+day-offset*86400000).toISOString().slice(0,10);
    return {start:at(7),end:at(1)};
  }
  const yearRange=()=>({year_from:window.TrendReportYears.defaultYear(),year_to:window.TrendReportYears.defaultYear()});
  const withinYear=(f,y)=>(!f.year_from||Number(y)>=Number(f.year_from))&&(!f.year_to||Number(y)<=Number(f.year_to));
  const state = {loggedIn:false,visible:false,tab:'financial',views:{financial:'period',dividend:'plans',market:'daily',sources:'overview'},sorts:{},filters:{financial:yearRange(),dividend:yearRange(),market:marketRange(),sources:{}},pages:{},bundle:null,market:{items:[],total:0},sequence:0,marketSequence:0,detailSequence:0,detail:null,form:null,busy:false,navigation:[],index:0};
  const Cache=window.TrendVersionCache;
  const pageCache=new Cache.VersionCache(),navigationCache=new Cache.VersionCache(2,2*1024*1024),inFlight=new Map();
  let epoch=0,loadController=null,detailController=null;
  const performanceReads=[],scrollPositions=new Map();
  window.__trendDataPerformance=performanceReads;
  function acceptRevisions(revisions) {
    if(!revisions)return;
    pageCache.invalidate(e=>e.stamp!==Cache.stamp(revisions,e.scope));
    navigationCache.invalidate(e=>e.stamp!==Cache.stamp(revisions,'financial'));
    state.revisions=revisions;
  }
  function resetCache(){epoch++;pageCache.clear();navigationCache.clear();scrollPositions.clear();state.renderedKey=null;state.lastPage=null;loadController?.abort();detailController?.abort();inFlight.clear();}
  const main = document.querySelector('main');
  const nav = document.createElement('nav'); nav.className='dd-navigation';nav.hidden=false;
  nav.setAttribute('aria-label','主导航');
  nav.innerHTML='<button data-dd-page="dashboard" aria-current="page">投资看板</button><button data-dd-page="data">数据明细</button>';
  document.querySelector('.topmeta')?.prepend(nav);
  document.querySelector('.brand h1').textContent='自选观察台';
  const root = document.createElement('section');root.id='financial-prototype';root.hidden=true;
  root.innerHTML='<div class="fm-shell"><nav class="fm-side" aria-label="数据类别">'+[['financial','财报数据'],['dividend','分红数据'],['market','行情数据'],['sources','来源与更新']].map(([key,name])=>`<button data-dd-tab="${key}">${name}</button>`).join('')+'</nav><div class="fm-content"><div id="dd-toolbar"></div><div id="dd-message" role="status"></div><div id="dd-table" class="fm-table-wrap"></div><div id="dd-pages" class="dd-pages"></div></div></div>';
  main.after(root);
  const drawer = document.createElement('dialog');drawer.id='financial-detail';drawer.setAttribute('aria-label','数据详情');document.body.append(drawer);
  const modal = document.createElement('dialog');modal.id='sources-detail';modal.setAttribute('aria-label','来源与更新详情');document.body.append(modal);
  let sourceContext = null,sourceNavigation=[],sourceIndex=-1,sourceNavigationParent=null;

  function api(path, body, signal) {
    const key=epoch+':'+path,existing=inFlight.get(key);
    if(body===undefined&&existing&&!existing.signal?.aborted)return existing.promise;
    const promise=(async()=>{
      const token=await auth.getAccessToken();
      if(!token||!state.loggedIn)throw new Error('unauthorized');
      const url=new URL(base+path);if(body===undefined&&config.queryRegion)url.searchParams.set('forceFunctionRegion',config.queryRegion);
      const response=await fetch(url.toString(),{method:body===undefined?'GET':'POST',signal,headers:{Authorization:`Bearer ${token}`,apikey:auth.publishableKey(),'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
      const result=await response.json();
      state.responseMetric={request_id:response.headers.get('X-Request-ID'),server_timing:response.headers.get('Server-Timing'),db_requests:Number(response.headers.get('X-Query-Count')||0)};
      if(response.status===401){resetCache();auth.clearSession();window.dispatchEvent(new CustomEvent('trend-dashboard-signed-out'));auth.showGate('登录已失效，请重新登录。');}
      if(!response.ok)throw new Error(result.error||`HTTP ${response.status}`);
      return result;
    })();
    if(body!==undefined)return promise;
    inFlight.set(key,{promise,signal});promise.finally(()=>{if(inFlight.get(key)?.promise===promise)inFlight.delete(key);}).catch(()=>{});return promise;
  }
  const messages = {financial_version_changed:'该数据已有新版本。输入已保留，请取消后刷新核对。',dividend_version_changed:'该方案已有新版本。输入已保留，请取消后刷新核对。',financial_task_active:'该记录有活动核对任务，请稍后刷新。',dividend_task_active:'该方案有活动核对任务，请稍后刷新。',data_object_busy:'来源正在更新，请稍后重试。',financial_evidence_value_mismatch:'该来源记录不支持当前指标或数值，请选择对应正式报告。',dividend_evidence_incomplete:'该来源记录不能同时支持两项金额，请选择完整正式依据。',financial_basis_incomplete:'期间或来源口径尚不完整，请补齐真实依据。',dividend_basis_incomplete:'方案口径尚不完整，请补齐可靠来源。',dividend_year_zero_evidence:'尚无明确覆盖全年、无现金分红的正式依据。',dividend_year_changed:'年度事项已变化，请重新核对。',dividend_year_not_ready:'请先核实该年度的方案事项，或等待完整年报依据。',unauthorized:'登录已失效，请重新登录。'};
  function friendly(error) { const value=String(error.message || error);return Object.entries(messages).find(([key])=>value.includes(key))?.[1] || '操作未完成，请重试。已提交请求将按原请求编号查询处理。'; }
  function message(text, error=false) {const el=root.querySelector('#dd-message');el.textContent=text;el.className=error?'fm-form-error':'fm-action-result';el.hidden=!text;}
  window.TrendDataNavigation = {
    show: showPage,
    openStockCandidates: (tab, stock, years) => {
      if (!['financial','dividend'].includes(tab)) return;
      window.StockResearch?.showPage('data');
      state.tab=tab;
      state.views[tab]=tab==='financial'?'metric':'plans';
      state.filters[tab]={stock,status:'candidate',year_from:years[0]||'',year_to:years[1]||''};
      state.pages[tab+':'+selectedView()]=0;
      return load();
    },
    getReadSnapshot: () => state.lastPage ? structuredClone(state.lastPage) : null,
    getQueryState: () => ({tab:state.tab,view:selectedView(),filters:{...filter()},total:state.bundle?.total??null}),
    applyFilters: patch => {
      Object.assign(filter(),patch);
      state.pages[state.tab+':'+selectedView()]=0;
      return load();
    }
  };
  const selectedView = () => state.views[state.tab];
  const filter = () => state.filters[state.tab];
  const modelFor = sid => state.bundle?.models.find(row=>row.security_id===sid);
  function showPage(data) {
    if (!state.loggedIn) return;
    state.visible=data;root.hidden=!data;main.hidden=data;
    nav.querySelectorAll('button').forEach(button=>button.setAttribute('aria-current',button.dataset.ddPage===(data?'data':'dashboard')?'page':'false'));
    if (!data) {closeDrawer();modal.close();window.dispatchEvent(new CustomEvent('trend-dashboard-main-visible'));return;}
    load();
  }
  function queryFor(tab=state.tab,view=state.views[tab]) {
    const f=state.filters[tab],params=new URLSearchParams({tab,view,page:String(state.pages[tab+':'+view]||0)});
    const keys=['stock',...(tab==='financial'?['year_from','year_to',...(view==='metric'?['metric','basis','status','history']:view==='quarter'?['quarter']:view==='period'?['period']:[])]:tab==='dividend'?['year_from','year_to',...(view==='plans'?['stage','status']:['complete'])]:tab==='market'?['start','end',...(view==='daily'?['source']:[])]:['category',...(view==='overview'?['status']:['source','start','end'])])];
    for(const key of keys)if(f[key])params.set(key,String(f[key]));
    if(tab==='financial'&&view!=='metric'&&state.sorts[view]){params.set('sort_by',state.sorts[view].key);params.set('sort_dir',state.sorts[view].direction);}
    return params;
  }
  async function load(quiet=false,force=false) {
    loadController?.abort();loadController=new AbortController();const signal=loadController.signal;
    const sequence=++state.sequence,tab=state.tab,view=selectedView(),params=queryFor(),key=params.toString(),started=performance.now();
    const scroller=root.querySelector('#dd-table');
    if(state.renderedKey&&scroller.firstElementChild){scrollPositions.delete(state.renderedKey);scrollPositions.set(state.renderedKey,{top:scroller.scrollTop,left:scroller.scrollLeft});while(scrollPositions.size>8)scrollPositions.delete(scrollPositions.keys().next().value);}
    const renderPage=()=>{render();const position=scrollPositions.get(key);scroller.scrollTop=position?.top||0;scroller.scrollLeft=position?.left||0;state.renderedKey=key;};
    const entry=config.dataCacheEnabled===true&&!force&&pageCache.get(key);let visible=null;
    state.loading=(state.loading||0)+1;state.lastReadChanged=false;
    if(entry&&state.bundle){state.bundle={...state.bundle,...entry.value};if(tab==='market')state.market=entry.value;renderPage();visible=performance.now()-started;message('');}
    else if(!quiet){message('正在读取入库数据…');root.querySelector('#dd-table').textContent='';root.querySelector('#dd-pages').textContent='';}
    try {
      if(entry&&state.bundle?.read_schema_version===2){
        const revisions=await api('/data/revisions',undefined,signal);if(sequence!==state.sequence||!state.loggedIn)return false;
        acceptRevisions(revisions);
        if(entry.stamp===Cache.stamp(revisions,tab)){
          state.lastPage=entry.value;state.statusUnknown=false;if(tab==='sources')renderSources();message('');performanceReads.push({...state.responseMetric,tab,view,cache:true,visible_ms:visible,confirmed_ms:performance.now()-started});if(performanceReads.length>100)performanceReads.shift();return true;
        }
        message('数据已变化，正在读取当前数据…');root.querySelector('#dd-table').textContent='';
      }
      if(!state.bundle||force||(!quiet&&!state.bundle.catalog_rev)){
        const options=await api('/data/options',undefined,signal);if(sequence!==state.sequence||!state.loggedIn)return false;
        state.bundle={financial:[],dividends:[],sources:[],overview:[],models:[],annual:[],...state.bundle,...options};
      }
      toolbar();
      let result;
      if(tab==='market') {
        const f=state.filters.market;if(f.start&&f.end&&f.start>f.end){message('开始日期不能晚于结束日期。',true);return false;}
        const p=new URLSearchParams({page:String(state.pages['market:'+view]||0)});
        for(const [k,v]of [['security_id',f.stock],['start',f.start],['end',f.end],['source',view==='daily'?f.source:null]])if(v)p.set(k,v);
        result=await api('/data/market?'+p,undefined,signal);
      } else result=await api('/data/page?'+params,undefined,signal);
      if(sequence!==state.sequence||tab!==state.tab||view!==selectedView()||!state.loggedIn)return false;
      acceptRevisions(result.revisions);
      if(result.revisions?.catalog_rev!==undefined&&state.bundle.catalog_rev!==result.revisions.catalog_rev){const options=await api('/data/options',undefined,signal);if(sequence!==state.sequence)return false;state.bundle={...state.bundle,...options};}
      state.lastPage=result;state.bundle={...state.bundle,...result};if(tab==='market')state.market=result;state.statusUnknown=false;state.lastReadChanged=true;
      const pageKey=tab+':'+view,last=Math.max(0,Math.ceil(result.total/50)-1);
      if((state.pages[pageKey]||0)>last){state.pages[pageKey]=last;return load(quiet);}
      if(config.dataCacheEnabled===true&&result.read_schema_version===2)pageCache.set(key,result,Cache.stamp(result.revisions,tab),tab);
      if(!state.form)renderPage();message('');
      performanceReads.push({...state.responseMetric,tab,view,cache:false,visible_ms:performance.now()-started,confirmed_ms:performance.now()-started});if(performanceReads.length>100)performanceReads.shift();
      for(const model of result.models||[]) {
        if(Object.values(model.valid).every(Boolean)){state.calculationRequested?.delete(model.security_id);continue;}
        if(state.calculationRequested?.has(model.security_id))continue;
        state.calculationRequested??=new Set();state.calculationRequested.add(model.security_id);
        api('/data/recalculate',{security_id:model.security_id}).then(r=>{if(r.dispatch_error)message(r.dispatch_error,true);}).catch(error=>message(friendly(error),true));
      }
      return true;
    }catch(error){if(error.name==='AbortError')return false;if(sequence===state.sequence){state.statusUnknown=true;message('数据读取失败，当前状态暂未知。保留最近已知数据，请刷新重试。',true);if(state.tab==='sources'&&state.bundle)renderSources();}return false;}finally{state.loading--;}
  }
  function mergeModels(models=[]) {
    const byId=new Map(state.bundle.models.map(m=>[m.security_id,m]));
    for(const model of models)byId.set(model.security_id,model);
    state.bundle.models=[...byId.values()];
  }
  async function loadContext(sid,period) {
    const context=await api('/data/context?'+new URLSearchParams({security_id:sid,period}));
    mergeModels(context.models);return context;
  }
  function selectControl(name, label, options, value='') {
    return `<label>${label}<select data-dd-filter="${name}"><option value="">全部</option>${options.map(([key,text])=>`<option value="${escape(key)}" ${String(key)===String(value)?'selected':''}>${escape(text)}</option>`).join('')}</select></label>`;
  }
  function toolbar() {
    const tab=state.tab, view=selectedView(), f=filter(), b=state.bundle;
    const stocks=b.stocks;
    let controls=selectControl('stock','股票',stocks.map(s=>[s.security_id,`${s.name} · ${s.symbol}`]),f.stock);
    if (tab==='financial' || tab==='dividend') {
      const years=(tab==='financial'?b.financial_years:b.dividend_years)||[];
      controls+=window.TrendReportYears.html('dd',tab==='financial'?'报告年度':'所属报告年度');
      if (tab==='financial') {
        if (view==='period') controls+=selectControl('period','报告期',[['03-31','一季度'],['06-30','半年报'],['09-30','三季度'],['12-31','年报']],f.period);
        if (view==='quarter') controls+=selectControl('quarter','季度',[['1','一季度'],['2','二季度'],['3','三季度'],['4','四季度']],f.quarter);
        if (view==='metric') controls+=selectControl('metric','指标',metrics.map(m=>[m[0],m[1]]),f.metric)+selectControl('basis','入库口径',Object.entries(bases).filter(([key])=>key!=='ttm'),f.basis)+selectControl('status','核实状态',[['candidate','待核实'],['verified','已核实']],f.status)+`<label class="fm-check"><input data-dd-filter="history" type="checkbox" ${f.history?'checked':''}>包含历史版本</label>`;
      } else if(view==='plans') controls+=selectControl('stage','方案阶段',Object.entries(stages),f.stage)+selectControl('status','核实状态',[['candidate','待核实'],['verified','已核实']],f.status);
      else controls+=selectControl('complete','年度查全',[['complete','已查全'],['pending','未查全']],f.complete);
    } else if (tab==='market') {
      controls+=`<label>交易日期<span class="mk-filter-date"><input aria-label="开始交易日期" type="date" data-dd-filter="start" value="${escape(f.start)}">至<input aria-label="结束交易日期" type="date" data-dd-filter="end" value="${escape(f.end)}"></span></label>`;
      if(view==='daily') controls+=selectControl('source','行情来源',(b.market_providers||[]).map(s=>[s,providerNames[s]||s]),f.source);
    } else {
      controls+=selectControl('category','数据类别',Object.entries(categoryNames),f.category);
      if(view==='overview') controls+=selectControl('status','更新状态',[['attention','需关注'],...Object.entries(stateNames)],f.status);
      else controls+=selectControl('source','来源',(b.providers||[]).map(s=>[s,providerNames[s]||s]),f.source)+`<label>抓取日期<span class="mk-filter-date"><input aria-label="开始抓取日期" type="date" data-dd-filter="start" value="${escape(f.start||'')}">至<input aria-label="结束抓取日期" type="date" data-dd-filter="end" value="${escape(f.end||'')}"></span></label>`;
    }
    const views={financial:[['period','按报告期'],['year','按年度'],['quarter','按单季度'],['metric','逐项记录']],dividend:[['plans','逐笔方案'],['years','年度汇总']],market:[['daily','每日行情'],['signals','计算结果']],sources:[['overview','更新概况'],['records','来源记录']]};
    root.querySelector('#dd-toolbar').innerHTML=`<div class="data-report-toolbar"><div class="fm-filter">${controls}<button class="mk-reset" data-dd-reset>重置</button><button class="mk-reset" data-dd-refresh>刷新</button></div><div class="fm-view"><div>${views[tab].map(([key,label])=>`<button data-dd-view="${key}" class="${view===key?'active':''}">${label}</button>`).join('')}</div></div></div>`;
    if(tab==='financial'||tab==='dividend'){
      window.TrendReportYears.mount(root,'dd');
      ['start','end'].forEach((side,i)=>root.querySelector('#dd-year-'+side).value=f[i?'year_to':'year_from']||'');
      root.querySelector('.report-year-clear').hidden=!f.year_from&&!f.year_to;
    }
  }
  function cell(value, basis, reason, id, digits=2) {
    const text=formatted(value,basis,digits);
    return `<button class="fm-cell" ${id?`data-dd-open="${escape(id)}"`: 'disabled'}>${text}${reason?`<small>${escape(reason)}</small>`:''}</button>`;
  }
  function hint(value,reasons=[]){return reasons.length?`<span class="dd-hint" tabindex="0" title="${escape(reasons.join('；'))}">${value}</span>`:value;}
  function table(headers, rows) {
    root.querySelector('#dd-table').innerHTML=`<table class="fm-table fm-stock-report"><thead><tr>${headers.map((h,i)=>`<th class="${i===headers.length-1&&h==='操作'?'dd-operation':''}">${(h.includes('<')?h:h.replace(/( \/ .*)$/,'<span class="fm-row-unit">$1</span>'))}</th>`).join('')}</tr></thead><tbody>${rows.length?rows.join(''):`<tr><td colspan="${headers.length}" class="fm-no-results">暂无符合条件的数据，可调整当前视图的查询条件。</td></tr>`}</tbody></table>`;
  }
  function pageRows(rows) {
    const key=state.tab+':'+selectedView(), page=state.pages[key]||0;
    const total=state.bundle.total||0,max=Math.max(0,Math.ceil(total/50)-1);state.pages[key]=Math.min(page,max);
    const current=state.pages[key];
    root.querySelector('#dd-pages').innerHTML=`<span>共 ${total} 条</span><button data-dd-page-step="-1" ${current===0?'disabled':''}>上一页</button><span>${current+1} / ${max+1}</span><button data-dd-page-step="1" ${current===max?'disabled':''}>下一页</button>`;
    return rows;
  }
  function financialRows() {
    const f=state.filters.financial,view=state.views.financial;
    const rows=state.bundle.financial.filter(r=>(!f.stock||r.security_id===f.stock)&&withinYear(f,r.report_year));
    if(view==='metric') return rows.filter(r=>(f.history||r.is_current)&&(!f.metric||r.metric_code===f.metric)&&(!f.basis||r.period_type===f.basis)&&(!f.status||r.verification_status===f.status));
    return rows.filter(r=>r.is_current && (r.period_type==='quarter_end'||r.period_type===(String(r.report_period).endsWith('12-31')?'annual':'year_to_date')) && (view!=='year'||String(r.report_period).endsWith('12-31')) && (view!=='period'||!f.period||String(r.report_period).endsWith(f.period)));
  }
  function renderFinancial() {
    const view=selectedView(),f=filter(),rows=financialRows();
    if (view==='metric') {
      const sorted=rows.sort((a,b)=>b.report_period.localeCompare(a.report_period)||a.symbol.localeCompare(b.symbol)||metrics.findIndex(m=>m[0]===a.metric_code)-metrics.findIndex(m=>m[0]===b.metric_code)||b.version-a.version);

      table(['股票','报告期','指标','入库值','单位','统计口径','核实状态','核实时间','入库时间','版本'],pageRows(sorted).map(r=>`<tr><td>${stockLabel(r)}</td><td>${escape(r.report_period)}${r.is_current?'':'<small>历史</small>'}</td><td>${escape(r.metric_name)}</td><td>${cell(r.value,r.unit,r.verification_status==='verified'?null:'待核实','financial:'+r.id)}</td><td>${r.unit==='CNY'?'亿元':unit(r.unit)}</td><td>${escape(bases[r.period_type]||r.period_type)}</td><td>${status(r.verification_status)}</td><td>${time(r.verified_at)}</td><td>${time(r.created_at)}</td><td>v${r.version}</td></tr>`));
      return;
    }
    let grouped=[];
    if(view==='quarter') {
      for(const stock of state.bundle.stocks) {
        if(f.stock&&stock.security_id!==f.stock) continue;
        const model=modelFor(stock.security_id);
        const periods=[...new Set(state.bundle.financial.filter(r=>r.security_id===stock.security_id&&r.is_current).map(r=>r.report_period))];
        grouped.push(...periods.filter(p=>withinYear(f,p.slice(0,4))&&(!f.quarter||String(Number(p.slice(5,7))/3)===f.quarter)).map(period=>{
          const computed=model?.single_rows?.find(r=>r.period===period);
          return {...stock,period,raw_ids:state.bundle.financial.find(r=>r.security_id===stock.security_id&&r.report_period===period)?.raw_ids||{},cells:Object.fromEntries(metrics.slice(0,6).map(([key])=>[key,computed?computed.cells[key]:{value:null,reason:key==='roe'?'待补单季值':'待重算'}])),computed:true};
        }));
      }
    } else {
      const map=new Map();
      for(const row of rows) {
        if(!metrics.slice(0,6).some(m=>m[0]===row.metric_code)) continue;
        const key=row.security_id+':'+row.report_period;
        if(!map.has(key)) map.set(key,{...row,period:row.report_period,cells:{}});
        const group=map.get(key);
        if(!group.cells[row.metric_code]||row.period_type==='quarter_end') group.cells[row.metric_code]=row;
      }
      grouped=[...map.values()];
    }
    const positions=new Map(state.bundle.financial.map((r,i)=>[r.security_id+':'+r.report_period,i]));
    grouped.sort((a,b)=>positions.get(a.security_id+':'+a.period)-positions.get(b.security_id+':'+b.period));
    table(['股票',view==='year'?'年度':view==='quarter'?'季度':'报告期',...metrics.slice(0,6).map(m=>`<button class="dd-sort" data-dd-sort="${m[0]}" aria-label="按${m[1]}排序">${m[1]}<span class="fm-row-unit"> / ${m[2]==='CNY'?'亿元':'%'}</span>${state.sorts[view]?.key===m[0]?(state.sorts[view].direction==='desc'?' ↓':' ↑'):' ↕'}</button>`)],pageRows(grouped).map(row=>`<tr><td>${stockLabel(row)}</td><td>${view==='year'?row.period.slice(0,4)+'年':view==='quarter'?row.period.slice(0,4)+' Q'+Number(row.period.slice(5,7))/3:escape(row.period)}</td>${metrics.slice(0,6).map(([metric,,basis])=>{const item=row.cells[metric];return `<td>${item?cell(item.value,basis,row.computed?item.reason:item.verification_status==='verified'?null:'待核实',row.computed?(row.raw_ids?.[metric]?'financial:'+row.raw_ids[metric]:'calculation:'+row.security_id+':'+row.period+':'+metric):'financial:'+item.id):'<span class="fm-empty">—<small class="dv-sub">指标缺失</small></span>'}</td>`;}).join('')}</tr>`));
  }
  function renderDividends() {
    const f=filter();
    if(selectedView()==='plans') {
      const rows=state.bundle.dividends.filter(r=>r.is_current&&(!f.stock||r.security_id===f.stock)&&withinYear(f,r.fiscal_year)&&(!f.stage||r.event_stage===f.stage)&&(!f.status||(r.amount_status==='verified'&&r.total_status==='verified'?'verified':'candidate')===f.status)).sort((a,b)=>b.report_period.localeCompare(a.report_period)||a.symbol.localeCompare(b.symbol));
      table(['股票','所属报告期','方案阶段','税前每股分红 / 元','现金总额 / 亿元','批准日期','除权除息日','核实时间','操作'],pageRows(rows).map(r=>`<tr><td>${stockLabel(r)}</td><td>${escape(r.report_period)}<small class="dv-sub">${r.fiscal_year}年度 · ${escape(r.plan_key||'方案标识待补')}</small></td><td>${escape(stages[r.event_stage])}</td><td>${cell(r.cash_dividend_per_share,'CNY/share',r.amount_status==='verified'?null:'待核实','dividend:'+r.id,4)}</td><td>${cell(r.cash_dividend_total,'CNY',r.cash_dividend_total==null?'缺失，需补齐':r.total_status==='verified'?null:'待核实','dividend:'+r.id)}</td><td>${escape(r.approval_date||'—')}</td><td>${escape(r.ex_date||'—')}</td><td>${time(r.verification_time||r.verified_at)}</td><td><button class="su-link" data-dd-open="dividend:${r.id}">查看</button></td></tr>`));
    } else {
      const rows=state.bundle.annual.filter(r=>(!f.stock||r.security_id===f.stock)&&withinYear(f,r.fiscal_year)&&(!f.complete||(r.status==='complete'?'complete':'pending')===f.complete)).sort((a,b)=>b.fiscal_year-a.fiscal_year||a.symbol.localeCompare(b.symbol));
      table(['股票','报告年度','已实施 / 元/股','已批准未实施 / 元/股','全年每股分红 / 元/股','全年分红金额 / 亿元','全年归母净利润 / 亿元','股利支付率 / %','年度查全','最近确认','操作'],pageRows(rows).map(r=>{
        const model=modelFor(r.security_id),v=model?.annual_rows?.find(y=>y.year===r.fiscal_year)?.maintenance;
        const show=(key,quality,digits=2,scale=1,valid=model?.valid.amount)=>{
          const reasons=valid&&v?(v.quality?.[quality]||[]):[{reason:'待重算'}];
          return hint(number(valid?v?.[key]:null,digits,scale),reasons.map(i=>[i.plan_key,i.period,i.reason].filter(Boolean).join(' · ')));
        };
        return `<tr><td>${stockLabel(r)}</td><td>${r.fiscal_year}</td><td>${show('implemented_dividend_per_share','implemented',4)}</td><td>${show('approved_dividend_per_share','approved',4)}</td><td>${show('last_year_dividend','per_share',4)}</td><td>${show('cash_dividend_total','cash_total',2,1e8)}</td><td>${show('profit_value','profit',2,1e8,model?.valid.payout)}</td><td>${show('payout_ratio','payout',2,1,model?.valid.payout)}</td><td>${r.status==='complete'?'已查全':r.ready?'待查全':'等待年报'}</td><td>${time(r.reviewed_at)}</td><td><button class="su-link" data-dd-open="annual:${r.security_id}:${r.fiscal_year}">查看</button></td></tr>`;
      }));
    }
  }
  function renderMarket() {
    const daily=selectedView()==='daily',rows=state.market.items.filter(r=>daily?(!filter().source||r.m.source===filter().source):true);
    const headers=daily?['股票','交易日期','实际收盘 / 未复权','开盘 / 前复权','最高 / 前复权','最低 / 前复权','收盘 / 前复权','成交量 / 来源原值','行情来源','PE（TTM）','PB（MRQ）','估值来源']:['股票','交易日期','收盘 / 前复权','MA20','MA60','MA120','MA200','MA20斜率','MA60斜率','MA120斜率','MA200斜率','短期趋势','中期趋势','长期趋势'];
    headers.push('操作');
    table(headers,rows.map((r,index)=>{const m=r.m,s=m.signal||{};return `<tr><td>${stockLabel(r)}</td><td><button class="su-link" data-dd-market="${state.market.items.indexOf(r)}">${escape(m.trade_date)}</button>${r.current?'':'<small class="dv-sub">最近完整版本，更新待完成</small>'}</td>${daily?`<td><button class="su-link" data-dd-market="${state.market.items.indexOf(r)}">${hint(number(m.raw_close),m.raw_close==null?['实际收盘未取得']:[])}</button></td>${['open','high','low','close'].map(k=>`<td>${k==='close'?`<button class="su-link" data-dd-market="${state.market.items.indexOf(r)}">${hint(number(m[k]),m[k]==null?['来源缺失']:[])}</button>`:hint(number(m[k]),m[k]==null?['来源缺失']:[])}</td>`).join('')}<td>${number(m.volume)}<small class="dv-sub">${escape(m.volume_unit||'单位未确认')}</small></td><td>${escape(providerNames[m.source]||m.source)}</td>${["pe","pb"].map(key=>`<td>${hint(number(r.current?m.valuation?.[key]?.value:null),[!r.current?"估值模型待重算":m.valuation?.[key]?.issue||""].filter(Boolean))}</td>`).join("")}<td>${escape([...new Set(["pe","pb"].map(k=>m.valuation?.[k]?.source).filter(Boolean))].map(k=>providerNames[k]||k).join(" / ")||"—")}</td>`:['close','ma20','ma60','ma120','ma200','ma20_slope_5d','ma60_slope_10d','ma120_slope_20d','ma200_slope_40d','short_trend','mid_trend','long_trend'].map(k=>`<td>${hint(k==='close'?number(m.close):typeof s[k]==='string'?escape(s[k]):number(s[k]),(k==='close'?m.close:s[k])==null?[k==='close'?'前复权价格缺失':m.signal_reason||'缺少计算结果']:[])}</td>`).join('')}<td><button class="su-link" data-dd-market="${state.market.items.indexOf(r)}">查看</button></td></tr>`;}));
    const p=state.pages['market:'+selectedView()]||0,total=state.market.total;
    root.querySelector('#dd-pages').innerHTML=`共 ${total} 条 <button data-dd-page-step="-1" ${p===0?'disabled':''}>上一页</button> ${p+1} / ${Math.max(1,Math.ceil(total/50))} <button data-dd-page-step="1" ${(p+1)*50>=total?'disabled':''}>下一页</button>`;
  }
  function renderSources() {
    const f=filter();
    if(selectedView()==='overview') {
      const rows=state.bundle.overview.filter(r=>(!f.stock||r.security_id===f.stock)&&(!f.category||r.category===f.category)&&(!f.status||(f.status==='attention'?Boolean(r.error||r.consecutive_failures>0||['failed','backoff','ready','paused'].includes(r.state)):r.state===f.status)));
      table(['股票','数据类别','已入库至','最近成功','更新情况','下次重试','操作'],pageRows(rows).map(r=>`<tr><td>${stockLabel(r)}</td><td>${categoryNames[r.category]}</td><td>${escape(r.database_latest_date||'—')}</td><td>${time(r.last_success_at)}</td><td>${hint(escape(state.statusUnknown?'状态未知':stateNames[r.state]||'状态未知'),r.error?[r.error]:[])}</td><td>${r.next_retry_at?time(r.next_retry_at):r.error?'未安排':'—'}</td><td><button class="su-link" data-dd-source-object="${r.security_id}:${r.category}">查看</button>${['failed','backoff','ready'].includes(r.state)?` <button class="su-retry" data-dd-retry="${r.security_id}:${r.category}">重试更新</button>`:''}</td></tr>`));
    } else {
      if(f.start&&f.end&&f.start>f.end){message('开始日期不能晚于结束日期。',true);return;}
      const rows=state.bundle.sources.filter(r=>{const day=r.fetched_at?time(r.fetched_at).slice(0,10):'';return (!f.stock||r.security_id===f.stock)&&(!f.category||r.category===f.category)&&(!f.source||r.source===f.source)&&(!f.start||day>=f.start)&&(!f.end||day<=f.end);}).sort((a,b)=>String(b.fetched_at).localeCompare(String(a.fetched_at))||a.id.localeCompare(b.id));
      table(['股票','数据类别','报告期 / 交易日','来源','标题 / 接口类型','公告日期','抓取时间','操作'],pageRows(rows).map(r=>`<tr><td>${stockLabel(r)}</td><td>${categoryNames[r.category]}</td><td>${escape(r.period||'—')}</td><td>${escape(providerNames[r.source]||r.source)}</td><td><button class="su-title" data-dd-source="${r.id}:${r.category}">${escape(r.title||r.document_type)}</button><small class="dv-sub">${escape(r.document_type)}</small></td><td>${escape(r.announcement_date||'—')}</td><td>${time(r.fetched_at)}</td><td><button class="su-link" data-dd-source="${r.id}:${r.category}">查看</button></td></tr>`));
    }
  }
  function render() {
    if(!state.bundle)return;
    const scroller=root.querySelector('#dd-table'),top=scroller.scrollTop,left=scroller.scrollLeft;
    root.querySelectorAll('[data-dd-tab]').forEach(button=>{button.classList.toggle('active',button.dataset.ddTab===state.tab);button.setAttribute('aria-current',button.dataset.ddTab===state.tab?'page':'false');});
    toolbar();
    if(state.tab==='financial')renderFinancial();else if(state.tab==='dividend')renderDividends();else if(state.tab==='market')renderMarket();else renderSources();
    scroller.scrollTop=top;scroller.scrollLeft=left;
  }
  function closeDrawer() {
    if(state.busy)return;
    detailController?.abort();state.detailSequence++;state.detail=null;state.form=null;drawer.close();
  }
  function drawerShell(title,subtitle,value,body,actions='') {
    drawer.innerHTML=`<div class="fm-drawer"><div class="fm-drawer-head"><div><h2>${escape(title)}</h2><p>${escape(subtitle)}</p></div><div class="dd-detail-nav">${actions}${['financial','calculation','dividend','annual','market'].includes(state.detail?.kind)?`<button data-dd-previous ${state.index<=0||state.form?'disabled':''}>上一条</button><button data-dd-next ${state.index<0||state.index>=state.navigation.length-1||state.form?'disabled':''}>下一条</button>`:''}<button data-dd-close aria-label="关闭详情">关闭</button></div></div><div class="fm-value">${value}</div><div id="dd-form"></div><div class="fm-drawer-scroll">${body}</div><div id="dd-detail-error" role="alert" class="fm-form-error"></div></div>`;
    if(!drawer.open)drawer.showModal();
  }
  function publishedFor(sid,category) {
    const published=state.bundle.published,asset=published?.payload?.assets?.find(a=>a.security_id===sid||state.bundle.stocks.some(s=>s.security_id===sid&&s.symbol===a.symbol));
    const model=modelFor(sid),hash=model?.input_hashes?.[category];
    return model?.valid?.[category]&&hash&&asset?.data_detail_hashes?.[category]===hash?escape(published.dashboard_version_id):'未关联发布记录';
  }
  function historyTable(rows,kind) {
    return `<table class="fm-history"><thead><tr><th>版本 / 创建时间（北京时间）</th><th>${kind==='financial'?'入库原值':'元/股'}</th><th>${kind==='financial'?'核实状态':'现金总额 / 亿元'}</th></tr></thead><tbody>${rows.map(r=>`<tr><td>v${r.version}${r.is_current?'':' · 历史'}<small class="dv-sub">${time(r.created_at)}</small></td><td>${escape(kind==='financial'?r.value:number(r.cash_dividend_per_share,4))}</td><td>${kind==='financial'?status(r.verification_status):number(r.cash_dividend_total,2,1e8)}</td></tr>`).join('')}</tbody></table>`;
  }
  async function openRecord(kind,id,keepNavigation=false) {
    if(state.form||state.busy)return;
    detailController?.abort();detailController=new AbortController();
    const sequence=++state.detailSequence;
    state.detail={kind,id};
    drawerShell('正在读取详情','', '', '<p>正在读取…</p>');
    try {
    if(!keepNavigation&&['dividend','annual'].includes(kind)){
      const snapshot=await api('/data/navigation?'+queryFor('dividend',state.views.dividend),undefined,detailController.signal);
      if(sequence!==state.detailSequence)return;
      state.navigation=snapshot.items;state.index=state.navigation.findIndex(e=>e.kind===kind&&e.id===id);
    }
      if(state.bundle.read_schema_version===2){
        const needNav=!keepNavigation&&(kind==='financial'||kind==='calculation'),navQuery=queryFor('financial',state.views.financial);navQuery.delete('page');
        const navKey=navQuery.toString(),cachedNav=needNav?navigationCache.get(navKey):null;
        const p=needNav?new URLSearchParams(navQuery):new URLSearchParams();p.set('kind',kind==='calculation'?'context':kind);
        if(kind==='financial'||kind==='dividend')p.set('id',id);else {const [sid,period]=id.split(':');p.set('security_id',sid);p.set('period',kind==='annual'?period+'-12-31':period);}
        if(needNav&&!cachedNav)p.set('navigation','true');
        const detail=await api('/data/detail?'+p,undefined,detailController.signal);if(sequence!==state.detailSequence||!drawer.open)return;
        acceptRevisions(detail.revisions);mergeModels(detail.models);state.bundle.published=detail.published;
        if(needNav){
          let navigation=detail.navigation;
          if(!navigation&&cachedNav?.stamp===Cache.stamp(detail.revisions,'financial'))navigation=cachedNav.value;
          if(!navigation){const snapshot=await api('/data/navigation?'+navQuery,undefined,detailController.signal);if(sequence!==state.detailSequence)return;navigation=snapshot.items;}
          state.navigation=navigation;state.index=state.navigation.findIndex(r=>r.kind===kind&&r.id===id);
          navigationCache.set(navKey,navigation,Cache.stamp(detail.revisions,'financial'),'financial');
        }
        if(kind==='financial'){const entry=state.navigation[state.index];if(entry?.current&&!detail.item.is_current){const current=detail.history.find(r=>r.is_current);if(current){entry.id=current.id;return openRecord(kind,current.id,true);}}state.detail={kind,id,...detail};renderFinancialDetail();}
        else if(kind==='dividend'){state.detail={kind,id,...detail};renderDividendDetail();}
        else if(kind==='annual'){state.detail={kind,id,...detail};renderAnnualDetail();}
        else renderCalculation(state.navigation.find(r=>r.kind==='calculation'&&r.id===id),kind,id);
        return;
      }
      if(!keepNavigation&&(kind==='financial'||kind==='calculation')) {
        const snapshot=await api('/data/navigation?'+queryFor('financial',state.views.financial));
        if(sequence!==state.detailSequence||!drawer.open)return;
        state.navigation=snapshot.items;state.index=Math.max(0,state.navigation.findIndex(r=>r.kind===kind&&r.id===id));
      }
      if(kind==='financial') {
        const detail=await api('/financial/detail/'+id);
        if(sequence!==state.detailSequence||!drawer.open)return;
        const entry=state.navigation[state.index];
        if(entry?.current&&!detail.item.is_current){const current=detail.history.find(r=>r.is_current);if(current){entry.id=current.id;return openRecord(kind,current.id,true);}}
        await loadContext(detail.item.security_id,detail.item.report_period);
        if(sequence!==state.detailSequence||!drawer.open)return;
        state.detail={kind,id,...detail};renderFinancialDetail();
      } else if(kind==='dividend') {
        const detail=await api('/data/dividend?'+new URLSearchParams({id}));
        if(sequence!==state.detailSequence||!drawer.open)return;
        mergeModels(detail.models);state.detail={kind,id,...detail};renderDividendDetail();
      } else if(kind==='annual') {
        const [sid,year]=id.split(':');
        const detail=await api('/data/annual-detail?'+new URLSearchParams({security_id:sid,period:year+'-12-31'}));
        if(sequence!==state.detailSequence||!drawer.open)return;
        mergeModels(detail.models);state.detail={kind,id,...detail};renderAnnualDetail();
      } else {
        const entry=state.navigation.find(r=>r.kind==='calculation'&&r.id===id);
        if(!entry)return;
        await loadContext(entry.security_id,entry.period);
        if(sequence!==state.detailSequence||!drawer.open)return;
        renderCalculation(entry,kind,id);
      }
    } catch(error){if(sequence===state.detailSequence)drawer.querySelector('#dd-detail-error').textContent='详情读取失败，关闭后可重试。'+friendly(error);}
  }
  function renderCalculation(entry,kind,id){
    if(!entry)return;
        const computed=modelFor(entry.security_id)?.single_rows?.find(r=>r.period===entry.period);
        entry.row={...state.bundle.stocks.find(s=>s.security_id===entry.security_id),period:entry.period,cells:computed?.cells||Object.fromEntries(metrics.slice(0,6).map(([key])=>[key,{value:null,reason:key==='roe'?'待补单季值':'待重算'}]))};
        state.detail={kind,id,item:entry.row};
        const metric=metrics.find(m=>m[0]===entry.metric),cell=entry.row.cells[entry.metric];
        drawerShell(entry.row.name+' · '+metric[1],entry.row.period+' · 单季度',`<strong>${formatted(cell.value,metric[2])}</strong><span>${metric[2]==='CNY'?'亿元':unit(metric[2])}</span>`,facts([['计算状态',escape(cell.reason||'已计算')],['当前输入',escape(JSON.stringify(cell.source||{}))],['前期输入',escape(JSON.stringify(cell.minus_source||{}))],['计算规则',escape(modelFor(entry.row.security_id)?.calculation_version||'未记录')],['发布采用',publishedFor(entry.row.security_id,'financial')]]));
  }
  function renderFinancialDetail() {
    const d=state.detail,r=d.item,metric=metrics.find(m=>m[0]===r.metric_code);
    const original=r.is_current;
    drawerShell(r.name+' · '+(metric?.[1]||r.metric_name),r.symbol+' · '+r.report_period+' · '+(bases[r.period_type]||r.period_type),`<strong>${escape(r.value??'—')}</strong><span>${unit(r.unit)}</span>${status(r.verification_status)}`,
      facts([['入库原值',escape(r.value??'—')],['统计口径',escape(bases[r.period_type]||r.period_type)],['修订口径',escape(r.revision_basis||'未记录')],...(r.metric_code==='earnings_per_share'?[['加权平均股份分母',escape(r.weighted_average_shares||'未取得，保留财报披露值')]]:[]),['公告日期',escape(r.announcement_date||'—')],['入库时间',time(r.created_at)],['来源',escape(r.source_title||r.source||'未关联')],['来源链接',link(r.document_url,'原文')],['内容指纹',escape(r.content_hash||'未记录')],['采用依据',escape(r.evidence_title||'尚无关联核实记录')],['核实时间',time(r.verified_at)],['参考值',r.reference?escape(JSON.stringify(r.reference)):'尚无参考记录'],['发布采用',publishedFor(r.security_id,'financial')]])+'<h3>版本记录</h3>'+historyTable(d.history,'financial'),
      original?`${r.verification_status==='verified'?'':'<button data-dd-form="confirm">确认</button>'}<button class="secondary" data-dd-form="edit">编辑</button>`:'<span>历史版本只读</span>');
  }
  function renderDividendDetail() {
    const r=state.detail.item;
    drawerShell(r.name,r.symbol+' · '+r.report_period+' · 分红金额',`<div><span>税前每股分红</span><strong>${number(r.cash_dividend_per_share,4)} 元/股</strong>${status(r.amount_status)}</div><div><span>税前现金总额</span><strong>${number(r.cash_dividend_total,2,1e8)} 亿元</strong>${status(r.total_status)}</div>`,
      '<section class="dv-review-section">'+facts([['核实范围','税前每股分红、税前现金总额'],['核实时间',time(r.verified_at)],['采用依据',escape(r.evidence_title||'未关联')]])+'</section><h3>方案与日期</h3>'+facts([['报告年度',r.fiscal_year],['方案标识',escape(r.plan_key||'待补齐')],['方案阶段',stages[r.event_stage]],['每10股送股',r.bonus_shares_per_share==null?'—':number(Number(r.bonus_shares_per_share)*10,6)],['每10股转增',r.transfer_shares_per_share==null?'—':number(Number(r.transfer_shares_per_share)*10,6)],['公告日期',escape(r.announcement_date||'—')],['批准日期',escape(r.approval_date||'—')],['批准依据',escape(r.approval_basis||'未取得')],['除权除息日',escape(r.ex_date||'—')],['现金发放日',escape(r.payment_date||'—')],['股份基准日',escape(r.share_basis_date||'—')],['来源',escape(r.source_title||r.source||'未关联')],['公告链接',link(r.document_url,'原文')],['发布采用',publishedFor(r.security_id,'amount')]])+'<h3>版本记录</h3>'+historyTable(state.detail.history,'dividend'),
      r.is_current?`${r.amount_status==='verified'&&r.total_status==='verified'?'':`<button data-dd-form="confirm" ${r.cash_dividend_per_share==null||r.cash_dividend_total==null?'disabled':''}>确认</button>`}<button class="secondary" data-dd-form="edit">编辑</button>`:'<span>历史版本只读</span>');
  }
  function renderAnnualDetail() {
    const r=state.detail.item,model=modelFor(r.security_id),value=model?.annual_rows?.find(y=>y.year===r.fiscal_year)?.maintenance;
    const profit=state.detail.financial.find(f=>f.security_id===r.security_id&&f.report_period===r.fiscal_year+'-12-31'&&f.metric_code==='net_profit'&&f.period_type==='annual'&&f.is_current);
    const plans=state.detail.dividends.filter(p=>p.security_id===r.security_id&&p.fiscal_year===r.fiscal_year&&p.is_current);
    drawerShell(r.name,r.symbol+' · '+r.fiscal_year+'年度',`<strong>${r.status==='complete'?'已查全':r.ready?'待查全':'等待年报'}</strong>`,
      facts([['全年每股分红 / 元/股',hint(number(model?.valid.amount?value?.last_year_dividend:null,4),(value?.quality?.per_share||[]).map(i=>i.reason))],
      ['全年分红金额 / 亿元',hint(number(model?.valid.amount?value?.cash_dividend_total:null,2,1e8),(value?.quality?.cash_total||[]).map(i=>i.reason))],
      ['全年归母净利润 / 亿元',number(model?.valid.payout?value?.profit_value:null,2,1e8)],
      ['股利支付率',percent(model?.valid.payout?value?.payout_ratio:null)],
      ['年度范围',value?.scope_status==='complete'?'已证实完整':'完整性未知'],
      ['范围依据',escape((value?.scope_evidence_ids||[]).join('、')||'未关联完整范围依据')],
      ['方案批准',value?.approval_status==='complete'?'已全部批准或实施':'尚未全部批准或实施'],
      ['金额与利润质量',escape([...new Set(Object.values(value?.quality||{}).flat().map(i=>i.reason))].join('；')||'未记录异常')],
      ['人工查全',r.status==='complete'?'已查全':'待查全'],
      ['计算规则',escape(model?.calculation_version||'待重算')],['未处理方案',r.unresolved],['实际行情日',escape(value?.quote_day||'未取得')],['年报利润事实版本',profit?escape(profit.id)+' · v'+profit.version:'未取得'],['年报利润原值 / 元',escape(profit?.value??'—')],['关联方案',plans.map(p=>`<button class="su-link" data-dd-open="dividend:${p.id}">${escape(p.plan_key||p.report_period)}</button>`).join('<br>')||'暂无方案记录'],['最近确认',time(r.reviewed_at)],['依据',escape(state.detail.sources.find(s=>s.source_document_id===r.source_document_id)?.title||'未关联')]]),
      r.status!=='complete'?`<button data-dd-form="annual" ${!r.ready||r.unresolved?'disabled title="请先补齐完整依据并处理该年度方案"':''}>年度查全</button>`:'');
  }
  function shiftDecimal(value,places){
    const text=String(value??'').trim(),match=/^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text);
    if(!match)return text;
    const digits=match[2]+(match[3]||''),point=match[2].length+places;
    const result=point<=0?'0.'+'0'.repeat(-point)+digits:point>=digits.length?digits+'0'.repeat(point-digits.length):digits.slice(0,point)+'.'+digits.slice(point);
    return canonical((match[1]==='-'?'-':'')+result);
  }
  function canonical(value) {return String(value??'').trim().replace(/^\+/,'').replace(/^(-?)0+(?=\d)/,'$1').replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'');}
  function eligible(source, values) {
    const r=state.detail.item;
    if(!source.document_url||!source.content_hash||source.report_period!==(state.detail.kind==='annual'?r.fiscal_year+'-12-31':r.report_period))return false;
    if(state.detail.kind==='annual')return source.document_type==='annual_report'||source.evidence_scope?.full_year===true;
    if(state.detail.kind==='financial'&&r.metric_code==='roe'&&r.period_type==='single_quarter') {
      const proof=(source.normalized_facts||[]).some(f=>f.metric_code==='roe'&&f.period_type==='single_quarter'&&f.annualized===false&&f.roe_method==='weighted'&&f.revision_basis===r.revision_basis&&canonical(f.value)===canonical(values.value));
      if(!proof)return false;
    }
    if(!String(source.document_type).startsWith('structured_'))return ['annual_report','quarterly_report','semi_annual_report','financial_report','dividend_announcement'].includes(source.document_type);
    return (source.normalized_facts||[]).some(f=>state.detail.kind==='financial'?f.metric_code===r.metric_code&&f.unit===r.unit&&f.period_type===r.period_type&&canonical(f.value)===canonical(values.value):f.plan_key===r.plan_key&&f.event_stage===r.event_stage&&canonical(f.cash_dividend_per_share)===canonical(values.amount)&&canonical(f.cash_dividend_total)===canonical(values.total));
  }
  function openForm(mode) {
    if(state.busy||state.form)return;
    const d=state.detail,r=d.item;
    state.form={mode,request_id:crypto.randomUUID()};
    drawer.querySelectorAll('.fm-actions button,.dd-detail-nav button:not([data-dd-close])').forEach(b=>b.disabled=true);
    drawer.querySelector('.dv-review-section')?.setAttribute('hidden','');
    let inputs='';
    if(mode==='edit')inputs=d.kind==='financial'?`<label>入库值（${r.unit==='CNY'?'亿元':unit(r.unit)}）<input name="value" value="${escape(r.unit==='CNY'?shiftDecimal(r.value,-8):r.value)}" required inputmode="decimal"></label>`:`<label>税前每股分红（元/股）<input name="amount" value="${escape(r.cash_dividend_per_share??'')}" required inputmode="decimal"></label><label>税前现金总额（元）<input name="total" value="${escape(r.cash_dividend_total??'')}" required inputmode="decimal"></label>`;
    if(mode==='annual')inputs='<label class="fm-ack"><input name="scope_checked" type="checkbox" required checked>已覆盖季度、中期、年终、特别分红及后续变更</label><label>全年结论<select name="conclusion"><option value="with_dividend">全年方案已查全，有现金分红</option><option value="zero" disabled>正式依据明确全年无现金分红</option></select></label><p id="dd-zero-reason">全年零分红须有已关联且覆盖全年的明确正式依据。</p>';
    const slot=drawer.querySelector('#dd-form');
    slot.innerHTML=`<form class="fm-form" id="dd-save-form">${inputs}<label>核实依据<select name="evidence_id" required><option value="">请选择</option>${d.sources.map(s=>`<option value="${s.source_document_id}">${escape(s.title||s.source_document_id)}</option>`).join('')}</select></label><p id="dd-evidence-record" class="fm-evidence-record"></p><button type="button" class="fm-link" data-dd-register>登记正式报告 / 公告</button><div id="dd-form-error" role="alert" class="fm-form-error"></div><div><button type="submit">${mode==='edit'?'保存并确认':mode==='annual'?'确认年度查全':'确认并标为已核实'}</button> <button type="button" data-dd-cancel>取消</button></div></form>`;
    updateEvidence();slot.querySelector('input,select')?.focus();
  }
  function updateEvidence() {
    const form=drawer.querySelector('#dd-save-form');if(!form)return;
    const r=state.detail.item,values={value:form.elements.value?.value??r.value,amount:form.elements.amount?.value??r.cash_dividend_per_share,total:form.elements.total?.value??r.cash_dividend_total};
    if(state.detail.kind==='financial'&&r.unit==='CNY'&&form.elements.value)values.value=shiftDecimal(values.value,8);
    const picker=form.elements.evidence_id;
    for(const option of [...picker.options].slice(1)){const source=state.detail.sources.find(s=>s.source_document_id===option.value);option.disabled=!eligible(source,values);}
    if(picker.selectedOptions[0]?.disabled)picker.value='';
    const source=state.detail.sources.find(s=>s.source_document_id===picker.value);
    form.querySelector('#dd-evidence-record').textContent=source?source.title+' · '+source.report_period:state.detail.sources.some(s=>eligible(s,values))?'请选择对应的实际依据记录。':'暂无支持当前字段和数值的依据，请先关联完整正式报告。';
    if(form.elements.conclusion){const zero=Boolean(source?.evidence_scope?.full_year&&source?.evidence_scope?.cash_dividend_conclusion==='zero');form.elements.conclusion.querySelector('[value=zero]').disabled=!zero;if(!zero&&form.elements.conclusion.value==='zero')form.elements.conclusion.value='with_dividend';form.querySelector('#dd-zero-reason').hidden=zero;}
    form.querySelector('[type=submit]').disabled=!source||state.busy;
  }
  async function submitForm(form) {
    if(state.busy||!form.reportValidity())return;
    const d=state.detail,r=d.item,values=Object.fromEntries(new FormData(form)),sequence=state.detailSequence,navigation=[...state.navigation];
    if(d.kind==='financial'&&r.unit==='CNY'&&values.value!==undefined){if(!/^[+-]?\d+(?:\.\d{1,14})?$/.test(values.value)){form.querySelector('#dd-form-error').textContent='亿元金额最多14位小数。';return;}values.value=shiftDecimal(values.value,8);}
    const body={...values,request_id:state.form.request_id,id:r.id,version:r.version,mode:state.form.mode};
    if(d.kind==='annual'){Object.assign(body,{security_id:r.security_id,year:r.fiscal_year,scope_checked:values.scope_checked==='on'});}
    state.busy=true;updateEvidence();form.querySelectorAll('button').forEach(b=>b.disabled=true);
    try {
      const result=await api(d.kind==='financial'?'/financial/save':d.kind==='dividend'?'/dividend/save':'/dividend/annual',body);
      if(sequence!==state.detailSequence||!state.loggedIn)return;
      const originalId=r.id;
      state.form=null;pageCache.clear();navigationCache.clear();state.calculationRequested?.delete(r.security_id);
      const refreshed=await load(true);
      if(!refreshed){
        message('核实结果已保存，页面刷新失败。当前仍是保存前数据，请刷新查看。',true);
        drawerShell('核实结果已保存','','','<p>页面刷新失败，请关闭后刷新查看最新数据。</p>');
        return;
      }
      if(result.unchanged)message('金额未变化。');else message('已保存核实结果，计算按当前输入更新。');
      const id=result.item?.id||result.id||d.id;
      state.navigation=navigation;
      if(['financial','dividend'].includes(d.kind)&&id!==originalId)state.navigation=state.navigation.map(entry=>entry.id===originalId?{...entry,id}:entry);
      state.busy=false;
      await openRecord(d.kind,id,true);
    } catch(error){form.querySelector('#dd-form-error').textContent=friendly(error);}
    finally {state.busy=false;if(state.form){form.querySelectorAll('button').forEach(b=>b.disabled=false);updateEvidence();}}
  }
  async function registerEvidence() {
    const form=drawer.querySelector('#dd-save-form'),r=state.detail.item;
    if(form.querySelector('#dd-register-form'))return;
    const area=document.createElement('div');area.id='dd-register-form';
    area.innerHTML='<label>正式HTTPS链接<input name="official_url" type="url"></label><label>标题<input name="official_title"></label><label>公告日期<input name="official_date" type="date"></label><label>类型<select name="official_type"><option value="annual_report">年度报告</option><option value="quarterly_report">季度报告</option><option value="semi_annual_report">半年度报告</option><option value="dividend_announcement">分红公告</option></select></label><button type="button" data-dd-register-save>保存依据</button>';
    form.querySelector('#dd-form-error').before(area);
  }
  async function saveEvidence() {
    const form=drawer.querySelector('#dd-save-form'),r=state.detail.item;
    try {
      const saved=await api('/evidence',{security_id:r.security_id,report_period:r.report_period||r.fiscal_year+'-12-31',url:form.elements.official_url.value,title:form.elements.official_title.value,announcement_date:form.elements.official_date.value,document_type:form.elements.official_type.value});
      state.detail.sources.push(saved);
      const option=new Option(saved.title,saved.source_document_id);form.elements.evidence_id.add(option);form.elements.evidence_id.value=saved.source_document_id;
      form.querySelector('#dd-register-form').remove();updateEvidence();
    } catch(error){form.querySelector('#dd-form-error').textContent=friendly(error);}
  }
  async function openSourceObject(key,restore=false,keepNavigation=false) {
    const [sid,category]=key.split(':'),r=state.bundle.overview.find(o=>o.security_id===sid&&o.category===category)||(sourceContext?.key===key?sourceContext.record:null);
    const opening=state.sourceSequence=(state.sourceSequence||0)+1;
    if(!restore&&!keepNavigation){try{const snapshot=await api('/data/navigation?'+queryFor('sources','overview'));if(opening!==state.sourceSequence)return;sourceNavigation=snapshot.items;}catch(error){message(friendly(error),true);return;}}
    sourceIndex=sourceNavigation.findIndex(e=>e.id===key);
    const previous=restore?sourceContext:null;
    sourceContext={key,kind:'overview',top:previous?.top||0,expanded:previous?.expanded||[]};
    renderSourceObject(r||{...state.bundle.stocks.find(s=>s.security_id===sid),security_id:sid,category,state:'pending'},[],true);
    try {const detail=await api('/data/source?'+new URLSearchParams({security_id:sid,category}));if(opening!==state.sourceSequence||sourceContext?.key!==key||sourceContext?.kind!=='overview'||!modal.open)return;sourceContext.record=detail.overview;sourceContext.sources=detail.sources;sourceContext.latest_period=detail.latest_period;renderSourceObject(detail.overview,detail.jobs);}
    catch(error){if(modal.open&&sourceContext?.key===key&&sourceContext?.kind==='overview')modal.querySelector('.su-modal-body')?.insertAdjacentHTML('beforeend',`<p role="alert">更新历史读取失败，可关闭后重试。</p>`);}
  }
  function sourceShell(title,body,actions='',subtitle='') {
    modal.innerHTML=`<div class="su-modal-frame"><header class="su-modal-head"><div><h2>${escape(title)}</h2><small class="dv-sub">${escape(subtitle)}</small></div><div class="su-footer-actions">${actions}<button class="su-button" data-dd-source-previous ${sourceIndex<=0?'disabled':''}>上一条</button><button class="su-button" data-dd-source-next ${sourceIndex<0||sourceIndex>=sourceNavigation.length-1?'disabled':''}>下一条</button><button class="su-close" data-dd-source-close aria-label="关闭来源详情">×</button></div></header><div class="su-modal-body">${body}</div><footer class="su-modal-foot"><span id="dd-source-related"></span><button class="su-retry" data-dd-source-close>关闭</button></footer></div>`;
    if(!modal.open)modal.showModal();
  }
  function renderSourceObject(r,jobs,loading=false) {
    const key=r.security_id+':'+r.category;
    const retry=['failed','backoff','ready'].includes(r.state),check=r.state==='paused';
    const sourceLinks=sourceContext?.sources||[];
    const errorText=[r.name,r.symbol,categoryNames[r.category],r.adopted_source,r.last_attempt_at,r.last_success_at,r.database_latest_date,r.consecutive_failures,r.next_retry_at||'未安排',r.error].join('\n');
    const history=loading?'<p>正在读取执行历史…</p>':jobs.map(j=>`<details data-dd-history="${j.job_id}"><summary>${time(j.started_at||j.requested_at)} · ${escape(({running:'执行中',queued:'等待执行',succeeded:'成功',failed:'失败',partial:'部分成功',skipped:'无变化',expired:'超时'})[j.state]||'结果未知')} · ${j.operation==='check'?'连接检查 · ':''}${j.trigger_type==='retry'?'重试':j.trigger_type==='schedule'?'定时':'手动'}</summary>${facts([['开始时间',time(j.started_at)],['结束时间',time(j.finished_at)],['返回条数',j.result?.rows_received??'—'],['变更条数',j.result?.rows_changed??'—'],['最早受影响日期',escape(j.result?.first_affected_date||'—')],['处理说明',escape(j.error||j.result?.error||j.result?.message||'未记录')],['本次来源',(j.result?.source_ids||[]).map(id=>sourceLinks.find(s=>s.id===id)).filter(Boolean).map(s=>`<button class="su-link" data-dd-source="${s.id}:${s.category}">${escape(s.title)}</button>`).join('<br>')||'本次未取得新来源记录']])}</details>`).join('')||'<p>暂无该对象的独立执行记录。</p>';
    sourceShell(r.name,`<div class="su-detail-grid"><section class="su-current"><h3>当前数据</h3>${facts([['更新状态',escape(stateNames[r.state]||'状态未知')],['已入库至',escape(r.database_latest_date||'—')],['最近成功',time(r.last_success_at)],['已知来源至',escape(sourceContext?.latest_period||'未知')],['最近尝试',time(r.last_attempt_at)],['使用来源',escape(providerNames[r.adopted_source]||r.adopted_source||'未记录')],['连续失败',r.consecutive_failures??0],['下次重试',r.next_retry_at?time(r.next_retry_at):'未安排']])}</section><section class="su-detail-main"><h3>影响与处理方式</h3><p>${escape(r.error||'已保存的数据与核实状态可分别查看。')}</p>${r.state==='paused'?'<p>请在该来源已有的账号或授权入口恢复后检查连接。</p>':''}<button class="su-link" data-dd-related="${key}:${r.database_latest_date||''}">查看${categoryNames[r.category]}数据</button><h3>更新历史</h3>${history}</section></div>${r.error?`<textarea id="dd-error-copy" hidden readonly>${escape(errorText)}</textarea>`:''}`,`${retry?`<button class="su-retry" data-dd-retry="${key}">重试更新</button>`:''}${r.state==='running'?'<button class="su-retry" disabled>正在更新</button>':''}${check?`<button class="su-retry" data-dd-check="${key}" ${r.active_operation==='check'?'disabled':''}>${r.active_operation==='check'?'检查中':'检查连接状态'}</button>`:''}${r.error?'<button class="su-retry" data-dd-copy>复制错误说明</button>':''}`,r.symbol+' · '+categoryNames[r.category]+' · '+(stateNames[r.state]||'状态未知'));
    const relatedAction=modal.querySelector('[data-dd-related]');if(relatedAction)modal.querySelector('#dd-source-related').append(relatedAction);
    if(sourceContext){modal.querySelector('.su-modal-body').scrollTop=sourceContext.top;sourceContext.expanded.forEach(id=>modal.querySelector(`[data-dd-history="${id}"]`)?.setAttribute('open',''));}
  }
  async function openSource(id,keepNavigation=false) {
    const [recordId,category]=id.split(':');
    const context=sourceContext,sequence=state.sequence,sourceSequence=state.sourceSequence=(state.sourceSequence||0)+1;
    let source;
    try {const result=await api('/data/source-record?'+new URLSearchParams({id:recordId,category}));if(sourceContext!==context||sequence!==state.sequence||sourceSequence!==state.sourceSequence||!state.visible||!state.loggedIn)return;source=result.item;if(!source)throw new Error('missing');}
    catch(error){message('来源详情读取失败，请重试。',true);return;}
    if(!keepNavigation){
      if(modal.open&&sourceContext?.kind==='overview'){
        sourceNavigationParent={items:sourceNavigation,index:sourceIndex};
        sourceNavigation=(sourceContext.sources||[]).map(s=>({kind:'source',id:s.id+':'+s.category}));
      }else if(!sourceContext){
        const snapshot=await api('/data/navigation?'+queryFor('sources','records'));if(sourceSequence!==state.sourceSequence)return;sourceNavigation=snapshot.items;
      }
    }
    sourceIndex=sourceNavigation.findIndex(e=>e.id===id);
    if(modal.open&&sourceContext?.kind==='overview'){
      sourceContext.top=modal.querySelector('.su-modal-body').scrollTop;
      sourceContext.expanded=[...modal.querySelectorAll('details[open][data-dd-history]')].map(d=>d.dataset.ddHistory);
    } else if(!modal.open) sourceContext=null;
    if(sourceContext)sourceContext.kind='source';
    sourceShell(source.name||'来源记录',`${sourceContext?'<button class="su-link su-back" data-dd-source-back>返回更新详情</button>':''}${facts([['标题',escape(source.title||source.document_type)],['股票',stockLabel(source)],['数据类别',categoryNames[source.category]],['报告期 / 交易日',escape(source.period||'—')],['来源',escape(providerNames[source.source]||source.source)],['公告日期',escape(source.announcement_date||'—')],['抓取时间',time(source.fetched_at)],['原文链接',link(source.document_url,'查看原文')]])}<h3>关联数据</h3><pre class="dd-pre">${escape(JSON.stringify(source.associated_data||[],null,2))}</pre><details><summary>取数信息</summary>${facts([['记录编号',escape(source.id)],['内容指纹',escape(source.content_hash||'未记录')],['取数参数',`<pre class="dd-pre">${escape(JSON.stringify(source.request_params||{},null,2))}</pre>`]])}</details>`,'',[source.symbol,source.period,categoryNames[source.category]].filter(Boolean).join(' · '));
    if(source.period)modal.querySelector('#dd-source-related').innerHTML=`<button class="su-link" data-dd-related="${source.security_id}:${source.category}:${source.period}">查看${categoryNames[source.category]}数据</button>`;
  }
  async function sourceAction(key,check=false,button) {
    if(button?.disabled)return;if(button)button.disabled=true;
    const [security_id,category]=key.split(':');
    try {
      const result=await api(check?'/data/check':'/data/retry',{security_id,category});
      await load(true);
      message(result.dispatch_error||'请求已受理，执行结果以任务记录为准。',Boolean(result.dispatch_error));
      if(modal.open&&sourceContext?.key===key&&sourceContext.kind==='overview')await openSourceObject(key,true);
    } catch(error){message(friendly(error),true);}finally{if(button)button.disabled=false;}
  }
  async function openMarket(id,keepNavigation=false){
    const sequence=++state.detailSequence,[sid,day]=id.split(':');
    if(!keepNavigation){const nav=await api('/data/navigation?'+queryFor('market',state.views.market));if(sequence!==state.detailSequence)return;state.navigation=nav.items;}
    state.index=state.navigation.findIndex(e=>e.kind==='market'&&e.id===id);
    const result=await api('/data/market?'+new URLSearchParams({security_id:sid,start:day,end:day,page:'0'}));
    if(sequence!==state.detailSequence||!state.loggedIn)return;
    const r=result.items[0];if(!r)return;const m=r.m;
    await loadContext(sid,day);if(sequence!==state.detailSequence)return;
    state.detail={kind:'market',id,item:r};
    drawerShell(r.name,r.symbol+' · '+m.trade_date+' · 行情与计算结果',`<strong>${number(m.raw_close)}</strong><span>实际收盘 · 未复权</span><strong>${number(m.close)}</strong><span>收盘 · 前复权</span>`,facts([['实际收盘价来源',escape(providerNames[m.raw_close_source]||m.raw_close_source||'未取得')],['前复权价格来源',escape(providerNames[m.source]||m.source||'未取得')],['复权方式',escape(m.adjustment_method||'未记录')],['复权基准日',escape(m.adjustment_basis_date||'未记录')],['成交量来源原值',escape(m.volume??'—')],['成交量单位',escape(m.volume_unit||'未确认')],['来源更新时间',time(m.source_updated_at)],['入库时间',time(m.created_at)],['最近更新时间',time(m.updated_at)],['计算规则版本',escape(m.signal?.calculation_version||'未记录')],['计算时间',time(m.signal?.created_at)],...['ma20','ma60','ma120','ma200'].map(k=>[k.toUpperCase(),hint(number(m.signal?.[k]),m.signal?.[k]==null?[m.signal_reason||'缺少计算结果']:[])]),...['pe','pb'].flatMap(key=>{const v=m.valuation?.[key]||{};return [[key==='pe'?'PE（TTM）':'PB（MRQ）',hint(number(r.current?v.value:null),[!r.current?'估值模型待重算':v.issue||''].filter(Boolean))],['估值来源',escape(providerNames[v.source]||v.source||'未取得')],['来源字段',escape(v.methodology||'未记录')],['估值日期',escape(v.trade_date||'未取得')],['估值取数时间',time(v.fetched_at)],['估值来源记录',escape(v.source_record_id||'未关联')]];}),['计算结果',`<pre class="dd-pre">${escape(JSON.stringify(m.signal||{},null,2))}</pre>`],['发布采用',publishedFor(r.security_id,'market')]]))
  }
  function related(key) {
    const [sid,category,period]=key.split(':');if(!period){message('尚无已保存的关联期间。',true);return;}modal.close();state.tab=category==='financial'?'financial':category==='dividend'?'dividend':'market';
    state.filters[state.tab]=category==='financial'?{stock:sid,year_from:period.slice(0,4),year_to:period.slice(0,4)}:category==='dividend'?{stock:sid,year_from:period.slice(0,4),year_to:period.slice(0,4)}:{stock:sid,start:period||'',end:period||''};
    state.views[state.tab]=category==='financial'?'metric':category==='dividend'?'plans':'daily';state.pages[state.tab+':'+selectedView()]=0;load();
  }
  nav.addEventListener('click',event=>{const button=event.target.closest('[data-dd-page]');if(button&&!window.StockResearch)showPage(button.dataset.ddPage==='data');});
  root.addEventListener('change',event=>{
    if(event.target.matches('.report-year-input')){
      const error=window.TrendReportYears.error(root,'dd');if(error){message(error,true);return;}
      filter().year_from=root.querySelector('#dd-year-start').value;filter().year_to=root.querySelector('#dd-year-end').value;
      state.pages[state.tab+':'+selectedView()]=0;load();return;
    }
    const input=event.target.closest('[data-dd-filter]');if(!input)return;
    filter()[input.dataset.ddFilter]=input.type==='checkbox'?input.checked:input.value;state.pages[state.tab+':'+selectedView()]=0;load();
  });
  root.addEventListener('click',async event=>{
    const b=event.target.closest('button');if(!b||b.disabled)return;
    if(b.dataset.ddSort){const view=selectedView(),prior=state.sorts[view];state.sorts[view]={key:b.dataset.ddSort,direction:prior?.key===b.dataset.ddSort&&prior.direction==='desc'?'asc':'desc'};state.pages['financial:'+view]=0;load();}
    else if(b.dataset.ddTab){state.tab=b.dataset.ddTab;closeDrawer();modal.close();load();}
    else if(b.dataset.ddView){state.views[state.tab]=b.dataset.ddView;load();}
    else if(b.hasAttribute('data-dd-reset')){state.filters[state.tab]=state.tab==='market'?marketRange():['financial','dividend'].includes(state.tab)?yearRange():{};state.pages[state.tab+':'+selectedView()]=0;load();}
    else if(b.hasAttribute('data-dd-refresh')){state.calculationRequested=new Set();load(false,true);}
    else if(b.dataset.ddPageStep){const key=state.tab+':'+selectedView();state.pages[key]=(state.pages[key]||0)+Number(b.dataset.ddPageStep);load();}
    else if(b.dataset.ddOpen){const [kind,...id]=b.dataset.ddOpen.split(':');openRecord(kind,id.join(':'));}
    else if(b.dataset.ddSourceObject)openSourceObject(b.dataset.ddSourceObject);
    else if(b.dataset.ddSource)openSource(b.dataset.ddSource);
    else if(b.dataset.ddRetry)sourceAction(b.dataset.ddRetry,false,b);
    else if(b.dataset.ddMarket)openMarket(state.market.items[Number(b.dataset.ddMarket)].security_id+':'+state.market.items[Number(b.dataset.ddMarket)].m.trade_date);
  });
  drawer.addEventListener('submit',event=>{if(event.target.id==='dd-save-form'){event.preventDefault();submitForm(event.target);}});
  drawer.addEventListener('input',updateEvidence);drawer.addEventListener('change',updateEvidence);
  drawer.addEventListener('click',event=>{
    const b=event.target.closest('button');if(!b||b.disabled||state.busy)return;
    if(b.hasAttribute('data-dd-close')){if(state.form){state.form=null;closeDrawer();}else closeDrawer();}
    else if(b.dataset.ddForm)openForm(b.dataset.ddForm);
    else if(b.hasAttribute('data-dd-cancel')){state.form=null;state.detail.kind==='financial'?renderFinancialDetail():state.detail.kind==='dividend'?renderDividendDetail():renderAnnualDetail();}
    else if(b.hasAttribute('data-dd-next')||b.hasAttribute('data-dd-previous')){if(state.form)return;state.index+=b.hasAttribute('data-dd-next')?1:-1;const entry=state.navigation[state.index];if(entry){if(entry.kind==='market')openMarket(entry.id,true);else openRecord(entry.kind,entry.id,true);}}
    else if(b.hasAttribute('data-dd-register'))registerEvidence();
    else if(b.hasAttribute('data-dd-register-save'))saveEvidence();
    else if(b.dataset.ddOpen){const [kind,...parts]=b.dataset.ddOpen.split(':'),id=parts.join(':');
      if(state.detail?.kind==='annual'&&kind==='dividend'){
        state.navigation=state.detail.dividends.filter(p=>p.is_current).map(p=>({kind:'dividend',id:p.id}));state.index=state.navigation.findIndex(e=>e.id===id);openRecord(kind,id,true);
      }else openRecord(kind,id);
    }
  });
  drawer.addEventListener('cancel',event=>{event.preventDefault();if(!state.busy){state.form=null;closeDrawer();}});
  modal.addEventListener('click',async event=>{
    const b=event.target.closest('button');if(!b||b.disabled)return;
    if(b.hasAttribute('data-dd-source-close')){state.sourceSequence=(state.sourceSequence||0)+1;modal.close();sourceContext=null;}
    else if(b.dataset.ddSource)openSource(b.dataset.ddSource);
    else if(b.hasAttribute('data-dd-source-back')){if(sourceNavigationParent){sourceNavigation=sourceNavigationParent.items;sourceIndex=sourceNavigationParent.index;sourceNavigationParent=null;}openSourceObject(sourceContext.key,true);}
    else if(b.hasAttribute('data-dd-source-next')||b.hasAttribute('data-dd-source-previous')){sourceIndex+=b.hasAttribute('data-dd-source-next')?1:-1;const entry=sourceNavigation[sourceIndex];if(entry){if(entry.kind==='overview')openSourceObject(entry.id,false,true);else openSource(entry.id,true);}}
    else if(b.dataset.ddRetry)sourceAction(b.dataset.ddRetry,false,b);
    else if(b.dataset.ddCheck)sourceAction(b.dataset.ddCheck,true,b);
    else if(b.dataset.ddRelated)related(b.dataset.ddRelated);
    else if(b.hasAttribute('data-dd-copy')){const text=modal.querySelector('#dd-error-copy');try{await navigator.clipboard.writeText(text.value);b.textContent='已复制';}catch(_){text.hidden=false;text.select();b.textContent='请选中下方文字复制';}}
  });
  modal.addEventListener('close',()=>{if(!modal.open){state.sourceSequence=(state.sourceSequence||0)+1;sourceContext=null;sourceNavigation=[];sourceNavigationParent=null;sourceIndex=-1;}});
  function signedIn(){if(!state.loggedIn)resetCache();state.loggedIn=true;nav.hidden=false;}
  window.addEventListener('trend-dashboard-authenticated',signedIn);
  window.addEventListener('trend-dashboard-overview',signedIn);
  window.addEventListener('trend-dashboard-signed-out',()=>{resetCache();state.loggedIn=false;state.visible=false;state.sequence++;state.detailSequence++;state.bundle=null;state.form=null;sourceContext=null;sourceNavigation=[];sourceNavigationParent=null;state.sourceSequence=(state.sourceSequence||0)+1;root.hidden=true;main.hidden=false;nav.hidden=true;drawer.close();modal.close();});
  auth.getAccessToken().then(token=>{if(token)signedIn();}).catch(()=>{});
  document.addEventListener('visibilitychange',()=>{
    if(!document.hidden&&state.loggedIn&&state.visible&&!state.loading&&!state.busy&&!state.form&&!drawer.open&&!modal.open)load(true);
  });
  setInterval(async()=>{
    if(state.loading||!state.loggedIn||!state.visible||document.hidden||state.busy||state.form||drawer.open)return;
    if(modal.open&&sourceContext?.kind!=='overview')return;
    const context=sourceContext;
    if(context&&modal.open){context.top=modal.querySelector('.su-modal-body').scrollTop;context.expanded=[...modal.querySelectorAll('details[open][data-dd-history]')].map(d=>d.dataset.ddHistory);}
    await load(true);
    if(state.lastReadChanged&&context&&sourceContext===context&&modal.open)openSourceObject(context.key,true);
  },10000);
})();
