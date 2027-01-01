(() => {
  const $ = selector => document.querySelector(selector);
  const config = window.TREND_DASHBOARD_CONFIG || {};
  const base = config.reviewApiBase || String(config.apiBase || '').replace(/dashboard-api\/?$/, 'quarterly-review');
  const labels = {market:'行情',valuation:'估值',financial:'财报',dividend:'分红及权益事件'};
  const options = {market:[1,3,5],valuation:[0,1],financial:[3,5,10,null],dividend:[3,5,10,null]};
  const defaults = {market:1,valuation:1,financial:10,dividend:null};
  const statuses = {running:'执行中',succeeded:'已完成',skipped:'已有有效数据',partial:'覆盖不足',failed:'来源失败',blocked:'依赖未满足',expired:'任务中断'};
  const templates = {'':'待匹配',resource_cycle:'资源周期',utility_concession:'公用事业／特许经营',bank:'银行',
    durable_manufacturing:'耐用消费制造',telecom:'电信运营',insurance:'保险'};
  const errors = {stock_code_invalid:'请输入六位股票代码，可带沪深市场前后缀。',
    stock_market_unsupported:'本期支持沪深 A 股。',stock_not_in_a_share_directory:'沪深 A 股名录未匹配到该证券。',
    stock_identity_unavailable:'证券名录暂不可用，请稍后重试。',stock_exchange_required:'请补充沪深市场前缀。',
    stock_already_observed:'该股票已加入观察，请使用补充数据。',stock_not_published:'首版发布后可补充数据。',
    stock_observation_closed:'股票观察维护暂未开放。',unauthorized:'请重新登录。'};
  let permitted = false, enabled = false, tasks = [], selected = null, busy = false, lookup = null;
  let session = 0;
  let kind = 'add', requestId, requestGeneration = 0, timer;
  const listButton = document.createElement('button'), addButton = document.createElement('button');
  const supplementButton = document.createElement('button');
  const form = document.createElement('dialog'), drawer = document.createElement('dialog');
  function button(node, text, action) {
    node.className='btn';
    node.type='button';
    node.textContent=text;
    node.onclick=action;
    return node;
  }
  function makeButton(text, action) { return button(document.createElement('button'),text,action); }
  function textNode(tag, text) {
    const node=document.createElement(tag);
    node.textContent=text;
    return node;
  }
  for (const [dialog,id] of [[form,'stock-observation-form'],[drawer,'stock-observation-tasks']]) {
    dialog.id=id;
    dialog.className='stock-observation-dialog';
    dialog.setAttribute('aria-labelledby',id+'-title');
    document.body.append(dialog);
  }
  function shell(dialog,title) {
    const head=document.createElement('header'), heading=textNode('h3',title), body=document.createElement('section');
    heading.id=dialog.id+'-title';
    head.append(heading,makeButton('关闭',()=>dialog.close()));
    body.className='stock-observation-content';
    dialog.replaceChildren(head,body);
    return body;
  }
  async function api(path, body) {
    const token=await window.TrendDashboardAuth.getAccessToken();
    if (!token) throw new Error('unauthorized');
    const response=await fetch(base.replace(/\/$/,'')+'/observation/'+path,{
      method:body?'POST':'GET',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
      ...(body?{body:JSON.stringify(body)}:{})
    });
    const data=await response.json();
    if (!response.ok) throw new Error(data.error||'request_failed');
    return data;
  }
  const errorText = error => errors[error.message] || '操作未完成。请刷新状态或重试。';
  const running = task => ['queued','running'].includes(task.state);
  const pending = task => task.pending_financial + task.pending_dividend;
  const taskStatus = task => running(task) ? (task.published?'执行中':'初始化中')
    : task.steps.publish?.status==='failed' ? '发布失败'
    : !task.published ? '初始化失败'
    : ['partial','expired','failed'].includes(task.state) ? '部分失败'
    : pending(task) ? '已完成 · 待核实' : '已完成';
  const attention = task => taskStatus(task)!=='已完成';
  const rangeLabel = value => value===null?'可获取全部历史':value===0?'最新交易日':`近${value}年`;

  function setEnabled(value) {
    enabled=value;
    for(const element of [listButton,addButton,supplementButton])element.hidden=!value;
  }
  async function refresh() {
    if (!permitted) return;
    const sessionAtRequest=session;
    let items;
    try {
      ({items}=await api('tasks'));
    } catch (error) {
      if (session===sessionAtRequest && ['stock_observation_closed','stock_maintenance_required','unauthorized'].includes(error.message)) {
        setEnabled(false);tasks=[];renderStock();
      }
      throw error;
    }
    if (!permitted||session!==sessionAtRequest) return;
    setEnabled(true);
    const before=new Map(tasks.map(task=>[task.task_id,task.current_version]));
    tasks=items;
    if (tasks.some(task=>before.has(task.task_id)&&task.current_version!==before.get(task.task_id)&&task.published)) {
      await window.TrendDashboardRuntime.refresh();
    }
    const count=tasks.filter(attention).length;
    listButton.textContent=count?`数据任务（${count}）`:'数据任务';
    renderStock();
    if (drawer.open && !busy) renderDrawer();
  }
  async function showTasks(id=null) {
    selected=id;
    if (form.open) form.close();
    if (!drawer.open) drawer.showModal();
    shell(drawer,'数据任务').append(textNode('p','正在查询任务'));
    try { await refresh(); if(drawer.open)renderDrawer(); }
    catch (error) {shell(drawer,'数据任务').append(textNode('p',errorText(error)),makeButton('重试',()=>showTasks(id)));}
  }
  function rows(tbody,query,filtersActive) {
    if (!enabled) return;
    const latest=new Map();
    for (const task of tasks) if (attention(task) && !latest.has(task.symbol)) latest.set(task.symbol,task);
    for (const row of tbody.querySelectorAll('tr[data-index]')) {
      const asset=stocks[Number(row.dataset.index)];
      const task=asset && latest.get(asset.code);
      if (task) row.cells[0].append(makeButton(taskStatus(task),event=>{event.stopPropagation();showTasks(task.task_id);}));
    }
    if (filtersActive) return;
    for (const task of latest.values()) {
      if (task.published || !`${task.name}${task.symbol}`.toLowerCase().includes(query)) continue;
      tbody.querySelector('.stock-empty')?.closest('tr')?.remove();
      const row=tbody.insertRow(), cell=row.insertCell();
      cell.append(textNode('b',task.name),textNode('small',task.symbol),
        makeButton(taskStatus(task),()=>showTasks(task.task_id)));
      cell.className='asset-cell';
      const rest=row.insertCell();
      rest.colSpan=18;
      rest.textContent='等待首版发布';
    }
  }
  function renderDrawer() {
    const task=tasks.find(item=>item.task_id===selected);
    const panel=shell(drawer,task?'数据任务详情':'数据任务');
    panel.append(makeButton('刷新',()=>showTasks(selected)));
    if (!task) {
      for (const row of tasks) {
        const line=textNode('p',`${row.name} ${row.symbol} · ${row.kind==='add'?'新增观察股票':'补充数据'} · ${new Date(row.created_at).toLocaleString('zh-CN')} · ${taskStatus(row)} · 待核实 ${pending(row)} 项 `);
        line.append(makeButton('查看',()=>{selected=row.task_id;renderDrawer();}));
        panel.append(line);
      }
      if (!tasks.length) panel.append(textNode('p','暂无数据任务'));
      return;
    }
    panel.append(makeButton('返回任务列表',()=>{selected=null;renderDrawer();}),
      textNode('h4',`${task.name} ${task.symbol} · ${taskStatus(task)}`),
      textNode('p',`登记 ${new Date(task.created_at).toLocaleString('zh-CN')}`),textNode('h4','抓取数据'));
    for (const [key,label] of Object.entries(labels)) {
      const item=task.steps[key], requested=Object.hasOwn(task.ranges,key);
      const line=textNode('p',`${label} · ${requested?rangeLabel(task.ranges[key]):'未选择'} · ${item?statuses[item.status]:requested?'等待执行':'—'}`);
      if (item?.coverage) {
        const cover=item.coverage, periods=cover.periods||[];
        line.append(textNode('small',`实际覆盖 ${cover.first||periods[0]||'—'} 至 ${cover.last||periods.at(-1)||'—'} · 接收 ${item.rows_received??0} 项`));
      }
      if (item?.error||item?.message) line.append(textNode('small',item.error||item.message));
      if (requested&&!running(task)&&(['failed','partial','blocked'].includes(item?.status)||
        (task.state==='expired'&&(!item||item.status==='running')))) {
        line.append(makeButton('重试',()=>retry(task,key,panel)));
      }
      panel.append(line);
    }
    panel.append(textNode('h4','核实'),textNode('p',`财报 ${task.pending_financial} 项 · 分红 ${task.pending_dividend} 项待核实`));
    for (const key of ['financial','dividend']) {
      if (task['pending_'+key]) panel.append(makeButton(`去核实${labels[key]}`,()=>{
        const years=(task.steps[key]?.coverage?.periods||[]).map(day=>day.slice(0,4));
        drawer.close();
        window.TrendDataNavigation.openStockCandidates(key,task.security_id,[years[0],years.at(-1)]);
      }));
    }
    const publish=task.steps.publish;
    const publicationStatus = {succeeded:`已发布 · ${task.version_id}`,failed:publish?.error||'发布失败',
      running:'发布中',blocked:'等待有效行情'};
    panel.append(textNode('h4','发布快照'),textNode('p',publicationStatus[publish?.status]||
      (task.steps.market?.status==='failed'?'等待有效行情':'等待发布')));
    if (!running(task)&&(publish?.status==='failed'||task.state==='expired'&&publish?.status==='running')) {
      panel.append(makeButton('重试发布',()=>retry(task,'publish',panel)));
    }
    const percent = value => value==null?'—':Number(value).toFixed(2)+'%';
    panel.append(textNode('p',`股息率 ${percent(task.dividend_yield)} ${task.dividend_yield_issue||''}`),
      textNode('p',`近3年含分红总回报 ${percent(task.total_return_3y==null?null:task.total_return_3y*100)} ${task.total_return_3y_issue||''}`));
    if (task.published) {
      panel.append(makeButton('查看股票',async()=>{
        drawer.close();
        const index=stocks.findIndex(asset=>asset.code===task.symbol);
        if(index!==-1) openDetail('stock',index);
      }));
      if (!running(task)) panel.append(makeButton('补充数据',()=>openForm('supplement',task.symbol)));
    }
  }
  async function retry(task,step,panel) {
    if (busy) return;
    busy=true;
    try { await api('retry',{task_id:task.task_id,step}); }
    catch(error) { panel.append(textNode('p',errorText(error))); return; }
    finally { busy=false; }
    await showTasks(task.task_id);
  }
  function openForm(mode, symbol) {
    if(drawer.open)drawer.close();
    kind=mode;lookup=null;requestId=crypto.randomUUID();requestGeneration++;
    if (!form.open) form.showModal();
    const panel=shell(form,mode==='add'?'新增观察股票':'补充历史数据');
    const input=document.createElement('input'), detail=document.createElement('section'), message=textNode('p','');
    message.setAttribute('role','status');
    input.placeholder='输入股票代码';
    input.setAttribute('aria-label','股票代码');
    input.autocomplete='off';
    input.oninput=()=>{requestGeneration++;lookup=null;detail.replaceChildren();message.textContent='';};
    async function identify() {
      const sequence=++requestGeneration;
      detail.replaceChildren();
      message.textContent='正在识别股票';
      try {
        const result=await api('identify?code='+encodeURIComponent(symbol||input.value));
        if (!form.open||sequence!==requestGeneration) return;
        lookup=result;message.textContent='';
        renderFormFields(detail);
      } catch(error) {if (sequence===requestGeneration) message.textContent=errorText(error);}
    }
    if (mode==='add') {
      panel.append(input,makeButton('识别股票',identify));
      input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();identify();}};
    }
    panel.append(message,detail);
    if (symbol) identify();
  }
  function renderFormFields(panel) {
    const {stock,registered,tasks:existing}=lookup;
    const preferred=existing.find(running)||existing[0];
    panel.append(textNode('p',`${stock.name} · ${stock.symbol} · ${stock.symbol.startsWith('sh')?'上交所':'深交所'}`),
      textNode('p',`上市日期 ${stock.listing_date||'待获取'} · 所属行业 ${stock.industry||'待补充'}`));
    if (kind==='add'&&registered) {
      panel.append(textNode('p',preferred&&!preferred.published?taskStatus(preferred):'已加入'));
      if (preferred) panel.append(makeButton('查看任务',()=>showTasks(preferred.task_id)));
      if (!preferred||preferred.published&&!running(preferred)) panel.append(makeButton('补充数据',()=>openForm('supplement',stock.symbol)));
      return;
    }
    if (kind==='supplement'&&existing.some(running)) {
      panel.append(makeButton('查看执行中的任务',()=>showTasks(preferred.task_id)));
      return;
    }
    const template=document.createElement('select');
    template.setAttribute('aria-label','行业模板');
    for (const [value,label] of Object.entries(templates)) template.add(new Option(label,value));
    template.value=stock.industry_template||(stock.industry?.includes('银行')?'bank':'');
    template.disabled=kind==='supplement';
    panel.append(textNode('label','行业模板'),template);
    const fields=document.createElement('div'), hint=textNode('p',''), feedback=textNode('p','');
    const choices=new Map();
    const warning=()=>{
      const market=choices.get('market'), years=market.checked.checked?Number(market.range.value):0;
      const notes=[];
      if (years===1) notes.push('近1年行情不足以计算近3年含分红总回报，长期趋势可能不足240个有效交易日。');
      if (choices.get('valuation').checked.checked&&!years) notes.push('估值需要匹配实际行情日，缺少行情时等待补齐。');
      if (!choices.get('financial').checked.checked||!choices.get('dividend').checked.checked) notes.push('财报或分红覆盖不足时，相关正式指标可能缺失。');
      hint.textContent=notes.join(' ');
    };
    function reset(useDefaults) {
      for (const [key,{checked,range}] of choices) {
        checked.checked=useDefaults||kind==='add'&&key==='market';
        range.value=String(defaults[key]);range.disabled=!checked.checked;
      }
      warning();
    }
    for (const [key,label] of Object.entries(labels)) {
      const line=document.createElement('label'), checked=document.createElement('input'), range=document.createElement('select');
      checked.type='checkbox';checked.disabled=kind==='add'&&key==='market';
      range.setAttribute('aria-label',label+'范围');
      for (const value of options[key]) range.add(new Option(rangeLabel(value),String(value)));
      checked.onchange=()=>{range.disabled=!checked.checked;if(checked.checked)range.value=String(defaults[key]);warning();};
      range.onchange=warning;
      line.append(checked,document.createTextNode(label),range);fields.append(line);
      if (kind==='supplement') {
        const coverage=lookup.coverage?.[key];
        line.append(textNode('small',coverage?.from?`已有有效覆盖 ${coverage.from} 至 ${coverage.to}`:'暂无有效覆盖'));
      }
      choices.set(key,{checked,range});
    }
    panel.append(fields,hint,feedback,makeButton('恢复推荐范围',()=>reset(true)),makeButton('取消',()=>form.close()));
    reset(kind==='add');
    const submit=makeButton(kind==='add'?'确认新增':'确认补充',async()=>{
      if(busy)return;
      const ranges={};
      for(const [key,{checked,range}] of choices) if(checked.checked) ranges[key]=range.value==='null'?null:Number(range.value);
      if(!Object.keys(ranges).length){feedback.textContent='至少选择一类数据。';return;}
      busy=true;submit.disabled=true;feedback.textContent='正在提交任务';
      try {
        const result=await api('submit',{kind,symbol:stock.symbol,ranges,template:template.value||null,request_id:requestId});
        await showTasks(result.task_id);
      } catch(error) {feedback.textContent=errorText(error);}
      finally{busy=false;submit.disabled=false;}
    });
    panel.append(submit);
  }
  button(addButton,'新增观察股票',()=>openForm('add'));
  button(listButton,'数据任务',()=>showTasks());
  button(supplementButton,'补充数据',()=>{
    const selectedStock=stocks[detailIndex];
    if(selectedStock)openForm('supplement',selectedStock.code);
  });
  const toolbar=$('#stock-view .sq-query-card .dq-actions')||$('#stock-view .toolbar');
  toolbar.append(listButton,addButton);
  setEnabled(false);
  window.StockObservation={rows,attachSupplement(actions,asset) {
    button(supplementButton,'补充数据',()=>openForm('supplement',asset.code));
    actions.insertBefore(supplementButton,actions.querySelector('[data-local-compare]'));
  }};
  window.addEventListener('trend-dashboard-overview',event=>{
    const allowed=event.detail.permissions?.includes('maintain_stock_observations');
    if (!allowed||permitted) return;
    permitted=true;
    refresh().catch(()=>{});
    timer=setInterval(()=>{if(!document.hidden&&!busy)refresh().catch(()=>{});},15000);
  });
  window.addEventListener('trend-dashboard-signed-out',()=>{
    permitted=false;session++;setEnabled(false);tasks=[];clearInterval(timer);
    for(const dialog of [form,drawer])if(dialog.open)dialog.close();
  });
})();
