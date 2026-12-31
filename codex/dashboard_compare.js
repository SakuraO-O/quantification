/* Native comparison UI. All financial values come from the authenticated comparison API. */
(() => {
  const root=document.querySelector('#stock-research');
  if(!root||!window.StockResearch)return;
  const performanceReads=window.__trendComparisonPerformance=[];
  let comparisonController=null;
  let dismissChartTooltip = null;
  let packet=null, pendingKey='', generation=0;
  const h=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const finite=Number.isFinite, fmt=(v,d=2)=>finite(v)?v.toLocaleString('zh-CN',{minimumFractionDigits:d,maximumFractionDigits:d}):'—';
  const palette=['#315cbd','#8158ac','#b57820','#497a95','#a36598','#6f7684'];
  const byCode={};let all=[];const preset=[];
  const quote=a=>packet?.companies.find(c=>c.symbol===a.symbol)?.quote;
  function syncCompanies(){const ctx=window.TrendDashboardRuntime?.comparisonContext();if(ctx?.source!=='api')return;all=ctx.stocks.map((a,i)=>{const code=a.code.replace(/^(sh|sz|bj)/,'');return byCode[code]={...a,code,symbol:a.code,color:palette[i%palette.length],industry:a.comparisonIndustry?.name||'行业待确认'};});preset.splice(0,preset.length,...[['家电',['000333','000651']],['煤炭',['601088','601225']]].filter(([,codes])=>codes.every(c=>byCode[c])));}
  syncCompanies();
  const storageKey=()=>{try{const token=sessionStorage.getItem('trend-dashboard-access-token')||'';return 'trend.compare.native.v1.'+(JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).sub||'local');}catch{return 'trend.compare.native.v1.local';}};
  let saved=[];try{saved=JSON.parse(localStorage.getItem(storageKey())||'[]').filter(a=>typeof a.name==='string'&&Array.isArray(a.codes)&&a.codes.length>=2&&a.codes.length<=6&&a.codes.every(c=>byCode[c]));}catch{}
  const tabs=document.createElement('nav');tabs.className='local-research-tabs';tabs.setAttribute('aria-label','股票研究视图');tabs.innerHTML='<button data-local-view="stock">股票观察</button><button data-local-view="compare">对比分析</button>';root.prepend(tabs);
  const section=document.createElement('section');section.id='native-compare';section.hidden=true;root.append(section);
  const dialog=document.createElement('dialog');dialog.className='nc-dialog';dialog.setAttribute('aria-label','选择对比股票');document.body.append(dialog);
  let state={codes:[],range:'5',common:true,mode:'amount',module:'earnings',view:'charts',focus:[],hidden:[],profit:3,dividend:11,metrics:[2],from:new Date().getFullYear()-5,to:new Date().getFullYear()-1}, active=false, lastHash='',returnHash='',returnY=0;
  const M={0:['扣非归母净利润','亿元'],1:['加权平均ROE','%'],2:['营业收入','亿元'],3:['归母净利润','亿元'],4:['经营现金流','亿元'],5:['自由现金流','亿元'],6:['每股分红','元/股'],7:['资产负债率','%'],8:['资本开支','亿元'],9:['毛利率','%'],11:['股利支付率','%'],12:['净现比','倍'],13:['分红/FCF','%'],14:['净息差','%']};
  function value(a,m,y){const i=packet?.years.indexOf(y)??-1;return packet?.companies.find(c=>c.symbol===a.symbol)?.values[m]?.[i]??null;}
  const selected=()=>state.codes.map(c=>byCode[c]).filter(Boolean), same=()=>packet?.same===true;
  function years(){return packet?.years||[];}
  function modules(){
    const groups=[
      ['earnings','营收与利润',[2,state.profit]],
      ['quality','盈利质量',[1,9,14]],
      ['cash','现金创造',[4,12,5,8]],
      ['dividend','分红回报',[state.dividend,13]],
      ['safety','财务安全',[7]],
    ];
    const allowed=applicable();
    return groups.map(([key,title,metrics])=>[key,title,metrics.filter(metric=>allowed.includes(metric))])
      .filter(([, ,metrics])=>metrics.length);
  }
  const dot=a=>'<i class="nc-dot" style="--stock-color:'+a.color+'"></i>';
  const button=(label,attrs='',on=false)=>'<button '+attrs+' class="'+(on?'selected':'')+'">'+label+'</button>';
  const mean=x=>{const a=x.filter(finite);return a.length?a.reduce((s,v)=>s+v,0)/a.length:null},median=x=>{const a=x.filter(finite).sort((a,b)=>a-b);return a.length?(a[Math.floor(a.length/2)]+a[Math.floor((a.length-1)/2)])/2:null};
  function cagr(a,m){return packet?.companies.find(c=>c.symbol===a.symbol)?.statistics[m===2?'revenue_cagr':'profit_cagr']??null;}
  function matrixRows(){const ys=years(),quoteVal=(a,k)=>{const q=quote(a);return q?.[k]??null;};return [['营收 CAGR','%',a=>cagr(a,2),'earnings',2],['归母净利润 CAGR','%',a=>cagr(a,3),'earnings',3],['ROE 区间均值','%',a=>packet?.companies.find(c=>c.symbol===a.symbol)?.statistics.roe_mean??null,'quality',1],...(applicable().includes(12)?[['净现比中位数','倍',a=>packet?.companies.find(c=>c.symbol===a.symbol)?.statistics.cash_median??null,'cash',12]]:[]),['股息率','%',a=>quoteVal(a,'yield'),'dividend',state.dividend],['PE（TTM）','倍',a=>quoteVal(a,'pe'),'valuation',null],['PB（MRQ）','倍',a=>quoteVal(a,'pb'),'valuation',null]];}
  function encode(){const p=new URLSearchParams();p.set('codes',state.codes.join(','));p.set('range',state.range);p.set('mode',state.mode);p.set('module',state.module);p.set('view',state.view);p.set('common',state.common?'1':'0');if(state.range==='custom'){p.set('from',String(state.from));p.set('to',String(state.to));}if(state.focus.length)p.set('focus',state.focus.join(','));p.set('profit',String(state.profit));p.set('dividend',String(state.dividend));if(state.view==='table')p.set('metrics',state.metrics.join(','));return '#research/compare?'+p;}
  function read(){const p=new URLSearchParams(location.hash.split('?')[1]||'');state.codes=[...new Set((p.get('codes')||'').split(',').filter(c=>byCode[c]))].slice(0,6);state.range=['3','5','10','custom'].includes(p.get('range'))?p.get('range'):'5';state.mode=['amount','index','difference','multiple'].includes(p.get('mode'))?p.get('mode'):'amount';if(state.codes.length!==2&&['difference','multiple'].includes(state.mode))state.mode='amount';state.common=p.get('common')!=='0';state.from=Math.max(1900,Math.min(new Date().getFullYear(),Number(p.get('from'))||new Date().getFullYear()-5));state.to=Math.max(state.from,Math.min(new Date().getFullYear(),Number(p.get('to'))||new Date().getFullYear()-1));state.profit=p.get('profit')==='0'?0:3;state.dividend=p.get('dividend')==='6'?6:11;state.module=p.get('module')||'earnings';state.view=p.get('view')==='table'?'table':'charts';state.focus=(p.get('focus')||'').split(',').filter(c=>state.codes.includes(c)).slice(0,3);state.hidden=[];const ms=(p.get('metrics')||'2').split(',').map(Number).filter(m=>M[m]);state.metrics=ms.length?[...new Set(ms)].slice(0,8):[2];}
  function update(patch,{replace=false,focusKey}={}){restorePosition=false;Object.assign(state,patch);if(state.codes.length!==2&&['difference','multiple'].includes(state.mode))state.mode='amount';const hash=encode();history.replaceState({...history.state,ncScroll:scrollY},'');history[replace?'replaceState':'pushState']({ncScroll:scrollY},'',hash);lastHash=hash;render();if(focusKey)section.querySelector(focusKey)?.focus({preventScroll:true});}
  function show(){window.StockResearch.showPage('research',false);root.classList.add('local-compare-active');section.hidden=false;active=true;tabs.querySelectorAll('button').forEach(b=>b.setAttribute('aria-current',String(b.dataset.localView==='compare')));}
  let restorePosition=false;
  function restoreComparisonPosition(){
    if(!active||!packet||!restorePosition)return;
    restorePosition=false;
    const hash=location.hash, savedY=history.state?.ncScroll;
    requestAnimationFrame(()=>{
      if(!active||location.hash!==hash)return;
      if(Number.isFinite(savedY))scrollTo(0,savedY);
      else if(state.view==='charts'&&state.module!=='earnings'){
        section.querySelector('#nc-module-'+state.module)?.scrollIntoView({block:'start'});
      }
    });
  }
  function route(){if(location.hash.startsWith('#research/compare')){show();if(location.hash!==lastHash){read();restorePosition=true;lastHash=location.hash;render();restoreComparisonPosition();}else layout();}else{dismissChartTooltip?.();if(comparisonController){comparisonController.abort();comparisonController=null;pendingKey='';generation++;}active=false;section.hidden=true;root.classList.remove('local-compare-active');tabs.querySelectorAll('button').forEach(b=>b.setAttribute('aria-current',String(b.dataset.localView==='stock')));}}
  function launch(codes){show();state.codes=codes||state.codes;state.focus=[];state.hidden=[];update({codes:state.codes});scrollTo(0,0);}
  function control(){const a=selected(),range=state.range==='custom'?`${state.from}—${state.to}`:`近${state.range}年 · ${packet?.from||'—'}—${packet?.to||'—'}`;return '<div class="nc-bar"><div class="nc-chips">'+a.map(s=>'<span class="nc-chip">'+dot(s)+button(h(s.name),'data-open-stock="'+s.code+'"')+button('×','data-remove="'+s.code+'" aria-label="移除'+h(s.name)+'"')+'</span>').join('')+button('＋ 添加','data-action="add"')+'</div><div class="nc-bar-tools"><label class="nc-range"><span class="nc-sr">时间范围</span><select aria-label="时间范围" data-field="range">'+[['3','近3年'],['5','近5年'],['10','近10年'],['custom','自定义']].map(([v,t])=>'<option value="'+v+'" '+(state.range===v?'selected':'')+'>'+t+'</option>').join('')+'</select></label>'+(state.range==='custom'?'<label>从 <input aria-label="开始年度" data-field="from" type="number" min="1900" max="'+new Date().getFullYear()+'" value="'+state.from+'"></label><label>至 <input aria-label="结束年度" data-field="to" type="number" min="'+state.from+'" max="'+new Date().getFullYear()+'" value="'+state.to+'"></label>':'')+(a.length>=2?'<select aria-label="历史区间对齐" data-field="common"><option value="1" '+(state.common?'selected':'')+'>共同区间</option><option value="0" '+(!state.common?'selected':'')+'>各自历史</option></select>':'')+'<details class="nc-menu"><summary>组合</summary><div><b>示例组合</b>'+preset.map(([n,c])=>button(n,'data-preset="'+c.join(',')+'"')).join('')+'<b>我的组合</b>'+saved.map((s,i)=>button(h(s.name),'data-saved="'+i+'"')).join('')+button('保存当前组合','data-action="save" '+(a.length<2?'disabled':''))+'</div></details></div></div>'}
  function quoteDate(q){
    return h(q?.date||'—')+(q?.delayed?' · '+h(q.dataIssue||'数据延迟'):'');
  }
  function matrix(){const a=selected(),ys=years(),rows=matrixRows();return '<section class="nc-matrix" aria-label="关键指标对比"><header><h3>关键指标</h3><span>'+ (same()?'同行业 · 口径可比':packet?.companies.every(c=>c.industry)?'跨行业 · 仅部分指标可比':'行业口径待核对 · 仅通用指标')+'</span><button data-action="matrix-help" class="nc-info" aria-label="指标口径说明">ⓘ</button></header><div class="nc-scroll"><table><thead><tr><th>指标</th>'+a.map(s=>'<th>'+dot(s)+h(s.name)+'</th>').join('')+(a.length===2?'<th>差异 A−B</th>':'')+'</tr></thead><tbody>'+rows.map(([label,unit,fn,mod,m])=>{const vals=a.map(fn),valid=vals.filter(finite),hi=valid.length>1?Math.max(...valid):null;return '<tr><th>'+button(label,'data-evidence="'+mod+'" data-m="'+m+'"')+'</th>'+vals.map(v=>'<td class="'+(a.length>2&&v===hi&&valid.some(x=>x!==hi)?'nc-high':'')+'">'+fmt(v)+(finite(v)?'<small>'+unit+'</small>':'')+(a.length>2&&v===hi&&valid.some(x=>x!==hi)?'<em>较高</em>':'')+'</td>').join('')+(a.length===2?'<td>'+fmt(finite(vals[0])&&finite(vals[1])?vals[0]-vals[1]:null)+(finite(vals[0])&&finite(vals[1])?'<small>'+(unit==='%'?'个百分点':unit)+'</small>':'')+'</td>':'')+'</tr>'}).join('')+'</tbody></table></div><div class="nc-matrix-foot">'+(ys.length?ys[0]+'—'+ys.at(-1)+' · '+ys.length+'个年度':(state.common?'无共同年度':'所选区间无有效年度'))+'；均值/中位数仅含有效年度。估值与股息率不随年度变化。'+a.map(s=>h(s.name)+' '+quoteDate(quote(s))).join('；')+'</div></section>';}
  function facts(){return '<div class="nc-facts">'+(packet?.facts||[]).map(f=>{const name=packet.companies.find(c=>c.symbol===f.symbol)?.name||'',t=f.kind==='revenue'?f.year+'年，'+name+'营业收入最高（'+fmt(f.value)+'亿元）。':f.kind==='roe'?'所选区间，'+name+' ROE均值较高（'+fmt(f.value)+'%）。':'仅展示通用指标；行业专属指标不参与跨行业对比。';return button(h(t)+' ↗','data-evidence="'+f.module+'" data-m="'+f.metric+'"');}).join('')+'</div>';}
  function legend(){const a=selected(),focus=state.focus.length?state.focus:a.length>=5?state.codes.slice(0,3):state.codes;return '<div class="nc-legend" aria-label="公司图例">'+a.map(s=>'<div>'+button(dot(s)+h(s.name),'data-focus="'+s.code+'" aria-pressed="'+focus.includes(s.code)+'"')+'</div>').join('')+button('重置','data-action="reset-focus"')+(a.length>=5?'<span class="nc-muted">展示 '+focus.length+'/'+a.length+' 只</span>':'')+'</div>';}

  function chartCards(metrics){return '<div class="nc-chart-grid">'+metrics.map(m=>'<article class="nc-chart" id="nc-chart-'+m+'" data-metric="'+m+'"><header><h4>'+M[m][0]+'</h4>'+(m===state.profit?'<div class="nc-switch">'+[3,0].map(k=>button(M[k][0],'data-profit="'+k+'" aria-pressed="'+(state.profit===k)+'"',state.profit===k)).join('')+'</div>':m===state.dividend?'<div class="nc-switch">'+[11,6].map(k=>button(M[k][0],'data-dividend="'+k+'" aria-pressed="'+(state.dividend===k)+'"',state.dividend===k)).join('')+'</div>':'')+button('ⓘ','data-help="'+m+'" aria-label="'+M[m][0]+'口径说明"')+'</header><svg role="img" tabindex="0" aria-label="'+M[m][0]+'年度对比；左右方向键查看年度，Escape关闭数值"></svg><div class="chart-tooltip chart-tooltip-follow nc-chart-tip" role="tooltip" hidden></div><div class="nc-sr" aria-live="polite"></div></article>').join('')+'</div>';}
  function valuation(){return '<section class="nc-valuation"><h3>行情估值</h3><p>对应关键指标矩阵的 PE、PB 与股息率；以下价格采用各股票所标行情日期。</p><div class="nc-scroll"><table><thead><tr><th>股票</th><th>价格（元）</th><th>PE（TTM）</th><th>PB（MRQ）</th><th>股息率</th><th>行情日</th></tr></thead><tbody>'+selected().map(a=>{const q=quote(a);return '<tr><th>'+dot(a)+h(a.name)+'</th>'+['close','pe','pb','yield'].map(k=>'<td>'+fmt(q?.[k])+(k==='yield'&&finite(q?.yield)?'%':'')+'</td>').join('')+'<td>'+quoteDate(q)+'</td></tr>'}).join('')+'</tbody></table></div></section>';}
  function charts(){return '<div class="nc-module-head"><h3>年度对比</h3><div class="nc-modes" role="group" aria-label="图表数值模式">'+[['amount','实际金额'],['index','指数化（首年=100）'],...(state.codes.length===2?[['difference','差额 A−B'],['multiple','倍数 A÷B']]:[])].map(([k,t])=>button(t,'data-mode="'+k+'" aria-pressed="'+(state.mode===k)+'"',state.mode===k)).join('')+'</div></div>'+legend()+modules().map(([key,title,metrics])=>'<section class="nc-expanded-module" id="nc-module-'+key+'"><h3>'+title+'</h3>'+chartCards(metrics)+'</section>').join('');}

  function applicable(){
    return packet?.allowed ?? [0,1,2,3,6,11];
  }
  function table(){const a=selected(),ys=years(),available=applicable(),ms=state.metrics.filter(m=>available.includes(m));if(!ms.length)ms.push(2);return '<div class="nc-data-tools"><details><summary>选择指标（'+ms.length+'）</summary><div class="nc-metric-choices" role="group" aria-label="选择对比指标">'+available.map(m=>'<label><input type="checkbox" data-table-metric="'+m+'" '+(ms.includes(m)?'checked':'')+'><span>'+M[m][0]+'</span></label>').join('')+'</div></details>'+'<span class="nc-muted">按年度对齐；虚线单元格提示负利润或负现金流。</span></div><div class="nc-scroll nc-data"><table><thead><tr><th rowspan="2">年度</th>'+ms.map(m=>'<th colspan="'+a.length+'">'+M[m][0]+'（'+M[m][1]+'）</th>').join('')+'</tr><tr>'+ms.map(()=>a.map(s=>'<th>'+dot(s)+h(s.name)+'</th>').join('')).join('')+'</tr></thead><tbody>'+ys.map(y=>'<tr><th>'+y+'</th>'+ms.map(m=>a.map(s=>{const v=value(s,m,y),abnormal=finite(v)&&((v<0&&[0,3,4,5].includes(m)));return '<td class="'+(abnormal?'nc-anomaly':'')+'" '+(abnormal?'title="异常值提示，请结合年度图表核对"':'')+'>'+fmt(v)+'</td>'}).join('')).join('')+'</tr>').join('')+'</tbody></table></div>';}
  async function loadComparison(){
    if(state.codes.length<2){comparisonController?.abort();comparisonController=null;generation++;packet=null;pendingKey='';return;}
    const ctx=window.TrendDashboardRuntime.comparisonContext(),params=new URLSearchParams({symbols:selected().map(a=>a.symbol).join(','),version:ctx.version||'',read_schema_version:'2',range:state.range,common:state.common?'1':'0',mode:state.mode,from:String(state.from),to:String(state.to)}),key=params.toString();
    if(key===pendingKey)return;comparisonController?.abort();const controller=new AbortController();comparisonController=controller;const started=performance.now();pendingKey=key;packet=null;const id=++generation;
    try{const result=await window.TrendDashboardRuntime.request('/compare?'+key,{signal:controller.signal});const apiReady=performance.now();if(id!==generation||key!==pendingKey)return;comparisonController=null;packet=result;state.metrics=state.metrics.filter(m=>result.allowed.includes(m));if(!state.metrics.length)state.metrics=[2];render();restoreComparisonPosition();requestAnimationFrame(()=>requestAnimationFrame(()=>{if(id!==generation||!active)return;performanceReads.push({count:result.companies.length,version:result.version,api_ms:apiReady-started,visible_ms:performance.now()-started,decoded_bytes:new TextEncoder().encode(JSON.stringify(result)).length});if(performanceReads.length>50)performanceReads.shift();}));}
    catch(error){if(error.name==='AbortError')return;if(id===generation){packet=null;notify('对比数据读取失败，请重试。');const b=document.createElement('button');b.textContent='重试';b.onclick=()=>{pendingKey='';render();};section.querySelector('#nc-status')?.append(b);}}
  }
  function render(){if(!active)return;loadComparison();
    if(packet&&!modules().some(([key])=>key===state.module)&&state.module!=='valuation')state.module='earnings';
    const a=selected();section.innerHTML=control()+'<div id="nc-status" role="status" aria-live="polite"></div>'+(a.length<2?'<div class="nc-empty"><h3>选 2 只股票，开始对比</h3><p>从股票观察勾选，或选择同行业公司。</p>'+button('选择股票','data-action="add"')+button('从自选勾选','data-action="watch"')+'<div class="nc-empty-examples">'+preset.slice(0,4).map(([n,c])=>button(n+'示例','data-preset="'+c.join(',')+'"')).join('')+'</div></div>':matrix()+facts()+'<nav class="nc-evidence-tabs" aria-label="对比证据">'+button('图表','data-view="charts" aria-current="'+(state.view==='charts')+'"',state.view==='charts')+button('数据表','data-view="table" aria-current="'+(state.view==='table')+'"',state.view==='table')+'<span></span>'+(state.view==='charts'?modules().map(([k,t])=>button(t,'data-module="'+k+'" aria-current="'+(state.module===k)+'"',state.module===k)).join(''):'')+'</nav><div id="nc-evidence">'+(state.view==='table'?table():charts())+'</div>');layout();draw();}
  function layout(){const bar=section.querySelector('.nc-bar'),nav=document.querySelector('.research-navigation');if(bar){section.style.setProperty('--nc-top',(nav?.getBoundingClientRect().height||48)+'px');section.style.setProperty('--nc-bar-height',bar.getBoundingClientRect().height+'px');}}
  function niceAxis(values){const min=Math.min(...values),max=Math.max(...values),span=max-min||Math.abs(max)*.2||1,raw=span/4,power=10**Math.floor(Math.log10(raw)),fraction=raw/power,step=([1,2,2.5,5,10].find(n=>n>=fraction)||10)*power,low=Math.floor(min/step)*step,high=Math.ceil(max/step)*step;return {low:low===high?low-step:low,high:low===high?high+step:high,step};}
  function draw(){dismissChartTooltip?.();if(!active||state.view!=='charts')return;section.querySelectorAll('.nc-chart').forEach(card=>{const m=Number(card.dataset.metric),svg=card.querySelector('svg'),a=selected(),ys=years(),focus=state.focus.length?state.focus:a.length>=5?state.codes.filter(c=>!state.hidden.includes(c)).slice(0,3):state.codes,visible=a.filter(s=>!state.hidden.includes(s.code)&&(a.length<5||focus.includes(s.code))),pair=a.length===2,rawMode=state.mode;let unit=M[m][1];let lines=visible.map(s=>({a:s,values:ys.map(y=>value(s,m,y)),faded:!focus.includes(s.code)}));if(rawMode==='index'){lines=lines.map(l=>({...l,values:packet?.companies.find(c=>c.symbol===l.a.symbol)?.transformed[m]||[]}));unit='指数';}if(pair&&['difference','multiple'].includes(rawMode)){lines=[{a:{name:a[0].name+(rawMode==='difference'?' − ':' ÷ ')+a[1].name,color:a[0].color},values:packet?.pair[m]||[],faded:false}];unit=rawMode==='multiple'?'倍':unit==='%'?'个百分点':unit;}
  const vals=lines.flatMap(l=>l.values).filter(finite),w=svg.clientWidth||400,H=245,L=48,R=Math.max(L+30,w-112),T=22,B=207,x=i=>ys.length<=1?(L+R)/2:L+(R-L)*i/(ys.length-1);svg.setAttribute('viewBox',`0 0 ${w} ${H}`);svg.setAttribute('aria-label',M[m][0]+'年度对比；'+lines.map(l=>l.a.name).join('、')+'；左右方向键查看年度');if(!vals.length){svg.innerHTML='<text x="50%" y="50%" text-anchor="middle" font-size="12" fill="#60778c">当前区间无可比数据</text>';return;}const axis=niceAxis(vals),y=v=>B-(v-axis.low)/(axis.high-axis.low)*(B-T),precision=Math.max(0,-Math.floor(Math.log10(axis.step)));let html='<text x="'+L+'" y="12" font-size="11" fill="#60778c">'+h(unit)+'</text>';for(let v=axis.low,i=0;v<=axis.high+axis.step*.01&&i<9;v+=axis.step,i++){const label=Number(v.toFixed(precision+1)).toLocaleString('zh-CN',{maximumFractionDigits:precision+1});html+='<path d="M'+L+' '+y(v)+'H'+R+'" stroke="#e0e7ef" stroke-dasharray="3 4"/><text x="'+(L-7)+'" y="'+(y(v)+4)+'" text-anchor="end" fill="#738397" font-size="10">'+label+'</text>';}
  ys.forEach((v,i)=>{if(ys.length<=5||i%2===0||i===ys.length-1)html+='<text x="'+x(i)+'" y="230" text-anchor="middle" fill="#60778c" font-size="11">'+String(v).slice(2)+'</text>';});const endpoints=[];lines.forEach(l=>{let d='';l.values.forEach((v,i)=>{if(finite(v))d+=(finite(l.values[i-1])?'L':'M')+x(i)+' '+y(v)});html+='<path d="'+d+'" fill="none" stroke="'+l.a.color+'" stroke-width="2" opacity="'+(l.faded?.2:1)+'"/>';const i=l.values.findLastIndex(finite);if(i>=0&&!l.faded)endpoints.push({l,i,py:y(l.values[i]),labelY:y(l.values[i])});});endpoints.sort((a,b)=>a.py-b.py);endpoints.forEach((e,i)=>e.labelY=Math.max(T+8,Math.min(B-8,e.py),i?endpoints[i-1].labelY+27:T));for(let i=endpoints.length-1;i>=0;i--)endpoints[i].labelY=Math.min(endpoints[i].labelY,B-8-(endpoints.length-1-i)*27);endpoints.forEach(e=>{html+='<path d="M'+x(e.i)+' '+e.py+'L'+(R+7)+' '+e.labelY+'" stroke="'+e.l.a.color+'" fill="none" opacity=".55"/><text x="'+(R+10)+'" y="'+(e.labelY-4)+'" fill="'+e.l.a.color+'" font-size="10">'+h(e.l.a.name.length>9?e.l.a.name.slice(0,9)+'…':e.l.a.name)+'</text><text x="'+(R+10)+'" y="'+(e.labelY+10)+'" fill="'+e.l.a.color+'" font-size="11">'+fmt(e.l.values[e.i])+h(unit)+'</text>';});svg.innerHTML=html+'<path class="nc-year-cursor" stroke="#8c9db1" stroke-dasharray="3 3"/>';
    const tip = card.querySelector('.nc-chart-tip');
    const live = card.querySelector('[aria-live]');
    const cursor = svg.querySelector('.nc-year-cursor');
    let index = ys.length - 1;
    function hide() {
      cursor.removeAttribute('d');
      tip.hidden = true;
      live.textContent = '';
      if (dismissChartTooltip === hide) dismissChartTooltip = null;
    }
    function display(nextIndex, clientX, clientY, announce = false) {
      const previous = index;
      index = Math.max(0, Math.min(ys.length - 1, nextIndex));
      if (tip.hidden) {
        dismissChartTooltip?.();
        dismissChartTooltip = hide;
      }
      if (tip.hidden || index !== previous) {
        cursor.setAttribute('d', `M${x(index)} ${T}V${B}`);
        tip.innerHTML = '<strong>'+ys[index]+'年</strong>'+lines.filter(l=>!l.faded).map(l=>{
          const value=l.values[index];
          return '<div style="color:'+l.a.color+'">'+h(l.a.name)+'：'+fmt(value)+(finite(value)?h(unit):'')+'</div>';
        }).join('');
      }
      tip.hidden = false;
      window.TrendDashboardRuntime.positionChartTooltip(tip, clientX, clientY);
      if (announce) live.textContent = Array.from(tip.children, item => item.textContent).join('，');
    }
    svg.onpointerenter = svg.onpointermove = e => {
      const left = svg.getBoundingClientRect().left;
      display(Math.round((e.clientX - left - L) / (R - L) * (ys.length - 1)), e.clientX, e.clientY);
    };
    svg.onpointerleave = svg.onblur = hide;
    svg.onkeydown = e => {
      if (!['ArrowLeft','ArrowRight','Home','End','Escape'].includes(e.key)) return;
      e.preventDefault();
      if (e.key === 'Escape') { hide(); return; }
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? ys.length - 1
        : Math.max(0, Math.min(ys.length - 1, index + (e.key === 'ArrowRight' ? 1 : -1)));
      const rect = svg.getBoundingClientRect();
      display(next, rect.left + x(next), rect.top + T, true);
    };
  });}

  function notify(text){const n=section.querySelector('#nc-status');if(n)n.textContent=text;}
  function modal(title,body,apply){dismissChartTooltip?.();dialog.setAttribute('aria-label',title);dialog.innerHTML='<header><h3>'+h(title)+'</h3><button data-native-close>关闭</button></header>'+body+(apply?'<footer><span role="status" id="nc-dialog-note"></span><button data-apply>确定</button></footer>':'');dialog.querySelector('[data-native-close]').onclick=()=>dialog.close();if(apply)dialog.querySelector('[data-apply]').onclick=apply;dialog.showModal();}
  function picker(initial=state.codes){let draft=initial.slice();const industry=initial.length===1?byCode[initial[0]].industry:null;const ordered=all.slice().sort((a,b)=>Number(b.industry===industry)-Number(a.industry===industry));const hasPeer=industry&&industry!=='行业待确认'&&ordered.some(a=>a.code!==initial[0]&&a.industry===industry);modal('选择对比股票','<input class="nc-picker-search" aria-label="搜索股票" placeholder="名称、代码或行业"><div class="nc-picker-hint"></div><div class="nc-picker-list"></div>',()=>{if(draft.length<2)return;dialog.close();update({codes:draft,focus:[],hidden:[]});});const input=dialog.querySelector('input'),list=dialog.querySelector('.nc-picker-list'),note=dialog.querySelector('.nc-picker-hint');function refresh(){note.textContent='已选 '+draft.length+'/6'+(industry?(hasPeer?' · 优先推荐同行业 '+industry:' · 当前列表暂无已知同行，请选择另一只股票'):'');const candidates=ordered.filter(a=>(a.name+a.code+a.industry).includes(input.value.trim()));list.innerHTML=candidates.map(a=>button(dot(a)+h(a.name)+' <small>'+a.code+' · '+a.industry+'</small>','data-picker-code="'+a.code+'" aria-pressed="'+draft.includes(a.code)+'" '+(!draft.includes(a.code)&&draft.length>=6?'disabled':''),draft.includes(a.code))).join('');dialog.querySelector('[data-apply]').disabled=draft.length<2;}input.oninput=refresh;list.onclick=e=>{const c=e.target.closest('[data-picker-code]')?.dataset.pickerCode;if(!c)return;draft=draft.includes(c)?draft.filter(x=>x!==c):draft.concat(c);refresh();};refresh();input.focus();}

  function openStock(code){const i=stocks.findIndex(s=>String(s.code).replace(/^(sh|sz)/,'').startsWith(code)||String(s.code).endsWith(code));if(i<0){notify('当前自选中没有该股票，可继续在对比页查看。');return;}returnHash=encode();returnY=scrollY;openDetail('stock',i);route();}
  section.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;const d=b.dataset;
    if(d.openStock)return openStock(d.openStock);
    if(d.remove){const codes=state.codes.filter(c=>c!==d.remove);return update({codes,focus:state.focus.filter(c=>codes.includes(c)),hidden:state.hidden.filter(c=>codes.includes(c))});}
    if(d.preset)return update({codes:d.preset.split(','),focus:[],hidden:[]});
    if(d.saved)return update({codes:saved[Number(d.saved)].codes.slice(),focus:[],hidden:[]});
    if(d.mode)return update({mode:d.mode},{focusKey:'[data-mode="'+d.mode+'"]'});
    if(d.module){update({module:d.module},{focusKey:'[data-module="'+d.module+'"]'});requestAnimationFrame(()=>section.querySelector('#nc-module-'+d.module)?.scrollIntoView({block:'start'}));return;}
    if(d.view)return update({view:d.view},{focusKey:'[data-view="'+d.view+'"]'});
    if(d.profit)return update({profit:Number(d.profit)},{focusKey:'[data-profit="'+d.profit+'"]'});
    if(d.dividend)return update({dividend:Number(d.dividend)},{focusKey:'[data-dividend="'+d.dividend+'"]'});
    if(d.focus){const focused=state.focus.length===1&&state.focus[0]===d.focus?[]:[d.focus];return update({focus:focused,hidden:state.hidden.filter(c=>c!==d.focus)},{focusKey:'[data-focus="'+d.focus+'"]'});}

    if(d.evidence){if(d.evidence==='valuation'){modal('行情估值',valuation());return;}const patch={view:'charts',module:d.evidence};if(d.m==='0'||d.m==='3')patch.profit=Number(d.m);update(patch);requestAnimationFrame(()=>{const node=section.querySelector(d.m!=='null'?'#nc-chart-'+d.m:'#nc-evidence');node?.scrollIntoView({block:'center'});node?.querySelector('svg')?.focus({preventScroll:true});});return;}
    if(d.help!==undefined){const m=Number(d.help),descriptions={12:'净现比＝经营现金流净额÷归母净利润。以小数倍数展示；分母非正时留空。',13:'年度现金分红总额÷自由现金流。FCF非正或分红数据缺失时留空。',11:'年度现金分红总额÷归母净利润；归母净利润非正时留空。',8:'资本开支取购建长期资产的现金支出。',14:'净息差仅适用于银行。'};modal(M[m][0]+'口径','<p>'+h(descriptions[m]||'沿用年度指标口径，缺失值不按零处理。')+'</p><p>所选区间按各年原始值绘图；指数化以区间首年为100，首年非正时留空。差额为A−B，百分比指标按百分点差；倍数为A÷B，分母非正时留空。图表保留完整范围。</p>');return;}
    const action=d.action;
    if(action==='add')return picker();
    if(action==='watch'){history.pushState(null,'','#research');window.StockResearch.showPage('research',false);route();watchControls();notify('请勾选两只股票。');return;}
    if(action==='reset-focus')return update({focus:[],hidden:[]});
    if(action==='save'){modal('保存组合','<label>组合名称<input aria-label="组合名称" maxlength="24"></label>',()=>{const name=dialog.querySelector('input').value.trim(),note=dialog.querySelector('#nc-dialog-note');if(!name){note.textContent='请输入名称';return;}if(name.length>24){note.textContent='名称最多24字符';return;}if(saved.some(s=>s.name===name)){note.textContent='名称已存在';return;}const next=saved.concat({name,codes:state.codes.slice()});try{localStorage.setItem(storageKey(),JSON.stringify(next));saved=next;dialog.close();render();notify('已保存到我的组合。');}catch{note.textContent='浏览器未允许保存，请检查存储设置后重试。'}});return;}
    if(action==='matrix-help'){modal('指标口径','<p>CAGR使用所选区间的首尾年度，首尾必须有正值；不跨缺失端点补算。ROE为年度加权ROE的算术均值；净现比取有效年度中位数，避免近零利润导致极端值支配平均数。</p><p>差异为A−B；百分数相减用百分点。多股标记只表示数值较高，不代表投资价值更优。PE、PB、股息率以各自行情日为准，缺失不回填。</p>');return;}

  });
  section.addEventListener('change',e=>{const d=e.target.dataset,v=e.target.value;if(d.field==='range')update({range:v});else if(d.field==='common')update({common:v==='1'});else if(d.field==='from'){const from=Math.max(1900,Math.min(new Date().getFullYear(),Number(v)||new Date().getFullYear()-5));update({from,to:Math.max(from,state.to)});}else if(d.field==='to')update({to:Math.max(state.from,Math.min(new Date().getFullYear(),Number(v)||new Date().getFullYear()-1))});else if(d.tableMetric){const m=Number(d.tableMetric),metrics=e.target.checked?[...state.metrics,m]:state.metrics.filter(k=>k!==m);if(!metrics.length||metrics.length>8){e.target.checked=!e.target.checked;notify('请选择1至8项指标。');return;}update({metrics});const menu=section.querySelector('.nc-data-tools details');if(menu){menu.open=true;positionMetricChoices();menu.querySelector('[data-table-metric="'+m+'"]')?.focus({preventScroll:true});}}});
  function positionMetricChoices(){const menu=section.querySelector('.nc-data-tools details[open]'),panel=menu?.querySelector('.nc-metric-choices');if(!panel)return;const r=menu.querySelector('summary').getBoundingClientRect(),minTop=Math.max(12,(document.querySelector('.research-navigation')?.getBoundingClientRect().bottom||0)+8),below=innerHeight-r.bottom-12,above=r.top-minTop-8,width=Math.min(420,innerWidth-24),up=below<Math.min(270,above);if(r.bottom<minTop||r.top>innerHeight-12){menu.open=false;return;}panel.style.width=width+'px';panel.style.left=Math.max(12,Math.min(innerWidth-width-12,r.left))+'px';panel.style.maxHeight=Math.max(40,Math.min(320,up?above:below))+'px';panel.style.top=Math.max(minTop,Math.min(innerHeight-panel.offsetHeight-12,up?r.top-panel.offsetHeight-6:r.bottom+6))+'px';}
  section.addEventListener('click',e=>{const summary=e.target.closest('.nc-data-tools summary');if(!summary)return;e.preventDefault();const menu=summary.parentElement;menu.open=!menu.open;if(menu.open)positionMetricChoices();});
  section.addEventListener('toggle',e=>{if(e.target.matches('.nc-data-tools details')&&e.target.open)positionMetricChoices();},true);
  document.addEventListener('pointerdown',e=>{const menu=section.querySelector('.nc-data-tools details[open]');if(menu&&!menu.contains(e.target))menu.open=false;});
  document.addEventListener('keydown',e=>{if(e.key==='Escape'){const menu=section.querySelector('.nc-data-tools details[open]');if(menu){menu.open=false;menu.querySelector('summary').focus({preventScroll:true});}}});
  window.addEventListener('resize',positionMetricChoices);window.addEventListener('scroll',positionMetricChoices,{passive:true});
  tabs.onclick=e=>{const view=e.target.closest('[data-local-view]')?.dataset.localView;if(view==='compare'){show();if(!location.hash.startsWith('#research/compare'))update({});}else if(view==='stock'){window.StockResearch.showPage('research');route();watchControls();}};
  const watchSelection=new Set();
  function renderWatchSelection(stockView){
    const button=stockView.querySelector('[data-native-watch-compare]');
    if(!button)return;
    const count=watchSelection.size;
    button.textContent='对比已选（'+count+'）';
    button.disabled=count<2;
    let list=stockView.querySelector('.stock-selection-list');
    if(!list){
      list=document.createElement('div');
      list.className='stock-selection-list';
      list.setAttribute('aria-label','已选股票');
      (stockView.querySelector('.stock-scroll-hint')||stockView.querySelector('.table-scroll')).before(list);
    }
    list.hidden=!count;
    list.replaceChildren(...[...watchSelection].map(code=>{
      const control=document.createElement('button');
      control.type='button';
      control.className='btn';
      const name=byCode[code]?.name||code;
      control.textContent=name+' ×';
      control.setAttribute('aria-label','取消选择'+name);
      control.onclick=()=>{
        watchSelection.delete(code);
        stockView.querySelectorAll('[data-watch-code]').forEach(input=>{
          if(input.dataset.watchCode===code)input.checked=false;
        });
        renderWatchSelection(stockView);
      };
      return control;
    }));
  }
  function watchControls(){const stockView=document.querySelector('#stock-view');if(!stockView)return;if(!stockView.querySelector('[data-native-watch-compare]')){const b=document.createElement('button');b.dataset.nativeWatchCompare='';b.className='btn';b.textContent='对比已选（0）';b.disabled=true;(stockView.querySelector('.sq-query-card .dq-actions')||stockView.querySelector('.toolbar')).append(b);b.onclick=()=>launch([...watchSelection]);}stockView.querySelectorAll('#stock-body tr[data-index]').forEach(row=>{if(row.querySelector('[data-watch-code]'))return;const asset=stocks[Number(row.dataset.index)],a=all.find(s=>s.name===asset.name);if(!a)return;const label=document.createElement('label');label.className='nc-watch-check';label.innerHTML='<input type="checkbox" data-watch-code="'+a.code+'" aria-label="选择'+h(a.name)+'参与对比" '+(watchSelection.has(a.code)?'checked':'')+'>';label.onclick=e=>e.stopPropagation();label.querySelector('input').onchange=e=>{if(e.target.checked&&watchSelection.size>=6){e.target.checked=false;return;}e.target.checked?watchSelection.add(a.code):watchSelection.delete(a.code);renderWatchSelection(stockView);};row.firstElementChild.prepend(label);});renderWatchSelection(stockView);}
  new MutationObserver(watchControls).observe(document.querySelector('#stock-body'),{childList:true});watchControls();
  new MutationObserver(()=>{const actions=document.querySelector('#stock-detail-host .modal-actions');if(!actions||actions.querySelector('[data-local-compare]'))return;const b=document.createElement('button');b.className='icon-btn local-compare-launch';b.dataset.localCompare='';b.textContent='发起对比';b.onclick=()=>{const name=document.querySelector('#detail-title')?.textContent.trim(),a=all.find(s=>s.name===name);if(!a)return;const peer=all.find(s=>s.code!==a.code&&a.industry!=='行业待确认'&&s.industry===a.industry);launch(peer?[a.code,peer.code]:[a.code]);if(!peer)picker([a.code]);else{notify('已补充同行业公司。');const status=section.querySelector('#nc-status');status.append(document.createTextNode(' '));const swap=document.createElement('button');swap.textContent='换一只';swap.onclick=()=>picker([a.code]);status.append(swap);}};actions.append(b);}).observe(document.querySelector('#stock-detail-host'),{childList:true,subtree:true});
  document.addEventListener('click',e=>{if(returnHash&&e.target.closest('#stock-back')){e.preventDefault();e.stopImmediatePropagation();history.pushState({ncScroll:returnY},'',returnHash);lastHash='';route();requestAnimationFrame(()=>scrollTo(0,returnY));returnHash='';}},true);
  window.addEventListener('hashchange',route);window.addEventListener('popstate',()=>{lastHash='';route();requestAnimationFrame(()=>scrollTo(0,history.state?.ncScroll||0));});window.addEventListener('trend-dashboard-overview',()=>{generation++;packet=null;pendingKey='';syncCompanies();try{saved=JSON.parse(localStorage.getItem(storageKey())||'[]').filter(a=>typeof a.name==='string'&&Array.isArray(a.codes)&&a.codes.every(c=>byCode[c]));}catch{saved=[];}lastHash='';route();watchControls();});window.addEventListener('resize',()=>{layout();draw();});window.addEventListener('scroll',()=>{if(active){dismissChartTooltip?.();history.replaceState({...history.state,ncScroll:scrollY},'');}},{passive:true});
  document.querySelector('[data-research-nav]').addEventListener('click',()=>{lastHash='';route();watchControls();});
  window.addEventListener('trend-dashboard-signed-out',()=>{comparisonController?.abort();comparisonController=null;generation++;packet=null;pendingKey='';watchSelection.clear();renderWatchSelection(document.querySelector('#stock-view'));all=[];Object.keys(byCode).forEach(k=>delete byCode[k]);section.innerHTML='';});
  window.NativeComparison={launch};route();
})();
