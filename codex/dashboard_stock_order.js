(() => {
  const actions=document.querySelector('#stock-view .sq-query-card .dq-actions');
  const runtime=window.TrendDashboardRuntime;
  if(!actions||!runtime)return;

  let active=false,session=0,reading=null,saving=false;
  let preference={symbols:[],revision:0},draft=[],dragged='';
  const catalog=()=>new Map(stocks.map(stock=>[stock.code,stock]));
  function defaultOrder(){
    const current=catalog();
    return [...new Set([...preference.symbols.filter(code=>current.has(code)),...current.keys()])];
  }
  function button(label,click,className='btn'){
    const element=document.createElement('button');
    element.type='button';element.className=className;element.textContent=label;element.onclick=click;
    return element;
  }
  const toolbar=document.createElement('div');
  toolbar.className='stock-order-toolbar';
  toolbar.hidden=true;
  const notice=document.createElement('span');
  notice.className='stock-order-message';notice.setAttribute('role','status');
  const edit=button('排序设置',open);
  const back=button('回到默认顺序',()=>{
    stockSort={key:null,dir:'desc'};renderStock();
  },'dq-link');
  back.hidden=true;
  toolbar.append(notice,back,edit);
  actions.prepend(toolbar);

  const dialog=document.createElement('dialog');
  dialog.className='stock-order-dialog';
  dialog.setAttribute('aria-labelledby','stock-order-title');
  dialog.innerHTML='<header class="stock-order-head"><div><h2 id="stock-order-title">调整默认顺序</h2><p>打开股票观察时，按当前账户保存的顺序展示。</p></div></header>'+
    '<div class="stock-order-body"><p class="stock-order-hint">上下拖动，或使用上移和下移按钮。</p>'+
    '<ol class="stock-order-list" aria-label="已发布股票排序"></ol>'+
    '<p class="stock-order-error" role="alert" hidden></p></div>'+
    '<footer class="stock-order-foot"><div class="stock-order-buttons"></div><div class="stock-order-buttons"></div></footer>';
  document.body.append(dialog);
  const list=dialog.querySelector('ol'),error=dialog.querySelector('[role="alert"]');
  const close=button('×',()=>dialog.close(),'icon-btn');
  close.setAttribute('aria-label','关闭');
  dialog.querySelector('header').append(close);
  const reset=button('恢复系统顺序',()=>{draft=[...catalog().keys()];draw();},'stock-order-link');
  const reloadButton=button('读取最新顺序',reload,'stock-order-link');
  const cancel=button('取消',()=>dialog.close());
  const confirm=button('保存排序',save,'btn primary');
  const footer=dialog.querySelector('footer');
  footer.firstElementChild.append(reset,reloadButton);
  footer.lastElementChild.append(cancel,confirm);
  dialog.addEventListener('cancel',event=>{if(saving)event.preventDefault();});

  function message(text='',bad=false){
    notice.textContent=text;notice.classList.toggle('error',bad);
  }
  function hideError(){
    error.hidden=true;reloadButton.hidden=true;
  }
  function showError(text,needsReload=false){
    error.textContent=text;error.hidden=false;reloadButton.hidden=!needsReload;
  }
  function readPreference(){
    if(reading)return reading;
    const generation=session;
    edit.disabled=true;
    const pending=(async()=>{
      try {
        const result=await runtime.request('/stock-order');
        if(generation!==session||!active)return false;
        preference=result;message();renderStock();return true;
      } catch {
        if(generation===session&&active)message('暂时无法读取默认顺序，请重试。',true);
        return false;
      } finally {
        if(reading===pending){reading=null;edit.disabled=false;}
      }
    })();
    reading=pending;
    return pending;
  }
  async function open(){
    if(!active||!await readPreference()||!active)return;
    draft=defaultOrder();hideError();draw();dialog.showModal();
  }
  async function reload(){
    const generation=session;
    const needsAssets=reloadButton.dataset.assets==='true';
    reloadButton.disabled=true;
    if(needsAssets)await runtime.refresh();
    if(generation===session&&active&&await readPreference()&&generation===session&&dialog.open){
      draft=defaultOrder();hideError();draw();
    }
    if(generation===session)reloadButton.disabled=false;
  }
  function lock(value){
    saving=value;
    for(const element of [close,cancel,reset,reloadButton])element.disabled=value;
    confirm.disabled=value||!draft.length;
  }
  async function save(){
    if(saving||!active||!draft.length)return;
    const generation=session;
    hideError();lock(true);
    try {
      const result=await runtime.request('/stock-order',{body:{symbols:draft,revision:preference.revision}});
      if(generation!==session||!active)return;
      preference=result;
      stockSort={key:null,dir:'desc'};
      dialog.close();message('已保存默认顺序');renderStock();
    } catch (failure) {
      if(generation!==session||!active)return;
      const changed=failure.message==='stock_order_changed',assets=failure.message==='stock_order_assets_changed';
      reloadButton.dataset.assets=String(assets);
      showError(changed?'默认顺序已在其他设备更新。请读取最新顺序后再调整。':
        assets?'观察股票清单已更新。请读取最新清单后再调整。':'排序保存失败，请重试。',changed||assets);
    } finally {
      if(generation===session)lock(false);
    }
  }
  function move(code,position,delta){
    const from=draft.indexOf(code);
    if(saving||from<0||position===from||position<0||position>=draft.length)return;
    draft.splice(from,1);draft.splice(position,0,code);draw();
    if(delta){
      const row=list.querySelector(`[data-symbol="${code}"]`);
      (row.querySelector(`[data-direction="${delta}"]:not(:disabled)`)||row.querySelector('button:not(:disabled)'))?.focus({preventScroll:true});
    }
  }
  function draw(){
    const byCode=catalog();
    list.replaceChildren();
    for(const [index,code] of draft.entries()){
      const stock=byCode.get(code);
      if(!stock)continue;
      const row=document.createElement('li');row.className='stock-order-item';row.dataset.symbol=code;
      const n=document.createElement('span');n.className='stock-order-position';n.textContent=index+1;
      const grip=document.createElement('span');grip.className='stock-order-grip';
      grip.textContent='⠿';grip.draggable=true;grip.setAttribute('aria-hidden','true');
      grip.ondragstart=event=>{
        if(saving){event.preventDefault();return;}
        dragged=code;event.dataTransfer.effectAllowed='move';event.dataTransfer.setData('text/plain',code);
      };
      grip.ondragend=()=>{
        dragged='';list.querySelectorAll('.drop-before,.drop-after').forEach(el=>el.classList.remove('drop-before','drop-after'));
      };
      const after=event=>event.clientY>row.getBoundingClientRect().top+row.offsetHeight/2;
      row.ondragover=event=>{
        if(!dragged||dragged===code||saving)return;
        event.preventDefault();event.dataTransfer.dropEffect='move';
        row.classList.toggle('drop-before',!after(event));row.classList.toggle('drop-after',after(event));
      };
      row.ondragleave=event=>{
        if(!row.contains(event.relatedTarget))row.classList.remove('drop-before','drop-after');
      };
      row.ondrop=event=>{
        if(!dragged||saving)return;
        event.preventDefault();
        const insert=index+Number(after(event));
        move(dragged,insert-Number(draft.indexOf(dragged)<insert));
        dragged='';row.classList.remove('drop-before','drop-after');
      };
      const identity=document.createElement('div'),name=document.createElement('b'),symbol=document.createElement('small');
      name.textContent=stock.name;symbol.textContent=code;
      identity.append(name,symbol);
      const controls=document.createElement('div');controls.className='stock-order-controls';
      for(const [delta,label] of [[-1,'上移'],[1,'下移']]){
        const moveButton=button(label,()=>move(code,index+delta,delta));
        moveButton.dataset.direction=delta;moveButton.setAttribute('aria-label',label+stock.name);
        moveButton.disabled=index+delta<0||index+delta>=draft.length;
        controls.append(moveButton);
      }
      row.append(n,grip,identity,controls);list.append(row);
    }
    confirm.disabled=saving||!draft.length;
  }
  window.StockOrder={apply(rows){
    const positions=new Map(preference.symbols.map((code,index)=>[code,index]));
    rows.sort((a,b)=>(positions.get(a.code)??positions.size)-(positions.get(b.code)??positions.size));
    back.hidden=!stockSort.key;
  }};
  function enable(){
    if(active||!runtime.supportsStockOrder())return;
    active=true;toolbar.hidden=false;readPreference();
  }
  function resetAccount(){
    session++;active=false;reading=null;preference={symbols:[],revision:0};
    draft=[];toolbar.hidden=true;edit.disabled=false;message();lock(false);
    if(dialog.open)dialog.close();
  }
  window.addEventListener('trend-dashboard-overview',enable);
  window.addEventListener('trend-dashboard-authenticated',resetAccount);
  window.addEventListener('trend-dashboard-signed-out',resetAccount);
  enable();
})();
