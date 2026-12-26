/* Page presentation and navigation. All financial values come from the published payload. */
(() => {
  const $ = selector => document.querySelector(selector);
  const main = $('main'), indexDialog = $('#detail-modal'), stockView = $('#stock-view');
  const research = document.createElement('main');
  research.id = 'stock-research'; research.hidden = true;
  research.setAttribute('aria-label', '股票研究');
  main.after(research); research.append(stockView); stockView.classList.add('active');
  const page = document.createElement('section'); page.id = 'stock-detail-page'; page.hidden = true;
  page.innerHTML = `<div class="stock-breadcrumb"><button id="stock-back">← 股票观察</button><span id="stock-crumb"></span></div>
    <div id="stock-detail-grid"><button id="stock-rail" aria-label="展开股票列表" aria-expanded="false">›<span>股票</span></button>
    <button id="stock-mask" aria-label="收起股票列表"></button>
    <aside id="stock-picker" aria-label="切换股票"><div class="picker-heading"><b>股票列表 <small id="picker-count"></small></b><button id="stock-collapse" aria-label="收起股票列表" aria-expanded="true">‹</button></div>
    <div class="picker-body"><div class="picker-controls"><input id="picker-search" type="search" placeholder="搜索股票名称或代码" aria-label="搜索切股列表"><select id="picker-scope" aria-label="选股范围"><option value="all">全部股票</option><option value="industry">同行业股票</option><option value="filtered">当前筛选结果</option></select></div>
    <div class="picker-head"><span>股票</span><span>收盘</span><span>股息率</span></div><div id="picker-rows"></div><div class="picker-foot">↑ ↓ 切换股票　Esc 收起</div></div></aside><div id="stock-detail-host"></div></div>`;
  research.after(page);
  const panel = document.createElement('section'); panel.className = 'stock-page-panel';
  panel.setAttribute('aria-label', '股票详情');
  // The renderer shares a small lifecycle interface; the stock page is a section, never a dialog.
  Object.defineProperty(panel, 'open', {get: () => panel.hasAttribute('open')});
  panel.show = () => panel.setAttribute('open', '');
  panel.close = () => { if (!panel.open) return; panel.removeAttribute('open'); panel.dispatchEvent(new Event('close')); };
  const detailShell = indexDialog.innerHTML;
  $('#stock-detail-host').append(panel);
  const industry = document.createElement('select'); industry.id = 'stock-industry'; industry.setAttribute('aria-label','行业筛选');
  industry.innerHTML = '<option value="">全部行业</option>'; stockView.querySelector('.filters').append(industry);
  industry.addEventListener('change', renderStock);
  const nav = $('.dd-navigation');
  const navButton = document.createElement('button'); navButton.dataset.researchNav = ''; navButton.textContent = '股票研究'; nav.children[0].after(navButton);
  nav.classList.add('research-navigation'); $('.topbar').after(nav);
  $('.tabs').hidden = true;
  let current = false, routing = false, origin = '#dashboard', originScroll = 0, anchorIndustry = '';
  let pointer = null;
  document.addEventListener('pointermove',event=>{pointer={x:event.clientX,y:event.clientY};},{passive:true});
  let pendingPosition = null, drawerOpener = null, observedCommon = null, compact = false;
  const paneNames = {annual:'基本面—年度',quarter:'基本面—季度',price:'价格与趋势',source:'数据说明'};
  let collapsed = false;
  try { collapsed = localStorage.getItem('stock-picker-collapsed') === 'true'; } catch {}
  const narrow = () => innerWidth < 800;
  function clearTips() { $('#dashboard-chart-tooltip')?.remove(); document.querySelectorAll('#quarter-tooltip,.av-tip').forEach(tip => tip.hidden = true); }
  function toggleDrawer(open, restoreFocus = true) {
    const was = page.classList.contains('picker-open');
    if (open) drawerOpener = document.activeElement;
    page.classList.toggle('picker-open', open);
    document.body.classList.toggle('stock-picker-open', open && narrow());
    $('#stock-detail-host').inert = open && narrow();
    nav.inert = open && narrow(); $('.topbar').inert = open && narrow();
    $('#stock-rail').setAttribute('aria-expanded', String(open));
    if (open) $('#picker-search').focus({preventScroll:true});
    else if (was && restoreFocus) (drawerOpener?.isConnected ? drawerOpener : $('#stock-rail')).focus({preventScroll:true});
  }
  function collapse(value) {
    collapsed = value; page.classList.toggle('picker-collapsed', value);
    try { localStorage.setItem('stock-picker-collapsed', String(value)); } catch {}
    $('#stock-rail').setAttribute('aria-expanded', String(!value && !narrow()));
  }
  collapse(collapsed);
  function indices() {
    const scope = $('#picker-scope').value, query = $('#picker-search').value.trim().toLowerCase();
    let list = scope === 'filtered' ? [...$('#stock-body').querySelectorAll('tr[data-index]')].map(row => Number(row.dataset.index)) : stocks.map((_,i) => i);
    if (scope === 'industry') list = anchorIndustry ? list.filter(i => stocks[i].industry === anchorIndustry) : [];
    if (scope !== 'filtered' && stockSort.key) list.sort((i,j) => {
      const a = stocks[i][stockSort.key], b = stocks[j][stockSort.key];
      return a == null ? b == null ? 0 : 1 : b == null ? -1 : (a-b)*(stockSort.dir === 'asc' ? 1 : -1);
    });
    return list.filter(i => !query || `${stocks[i].name}${stocks[i].code}`.toLowerCase().includes(query));
  }
  function revealCurrent() {
    const list = $('#picker-rows'), selected = list.querySelector('[aria-current="true"]');
    if (!selected) return;
    const row = selected.getBoundingClientRect(), box = list.getBoundingClientRect();
    if (row.top < box.top) list.scrollTop += row.top - box.top;
    else if (row.bottom > box.bottom) list.scrollTop += row.bottom - box.bottom;
  }
  function picker() {
    const list = indices();
    $('#picker-count').textContent = `${list.length} 只`;
    $('#picker-rows').innerHTML = list.map(i => {
      const a = stocks[i];
      return `<a class="picker-row ${i===detailIndex?'selected':''}" href="#research/stock/${encodeURIComponent(a.code)}/${activePane()}" data-pick-stock="${i}" aria-current="${i===detailIndex}"><span><strong>${escapeHtml(a.name)}</strong><small>${escapeHtml(a.code)}</small></span><span>${num(a.close)}</span><span>${a.yield==null?'—':Number(a.yield).toFixed(2)+'%'}</span></a>`;
    }).join('') || '<p class="picker-empty">没有匹配股票，请更换范围或关键词。</p>';
    const position = list.indexOf(detailIndex);
    $('#prev-detail').disabled = position <= 0; $('#next-detail').disabled = position < 0 || position >= list.length-1;
    $('#detail-position').textContent = `${position < 0 ? '—' : position+1} / ${list.length}`;
    revealCurrent();
  }
  const activePane = () => $('.modal-tab.active')?.dataset.pane || 'annual';
  const moduleKey = card => card.querySelector('h4')?.textContent || '';
  function capturePosition() {
    if (pendingPosition) return pendingPosition;
    const cards = [...panel.querySelectorAll('#pane-annual .av-card')];
    const edge = $('#stock-page-header')?.getBoundingClientRect().bottom || 0;
    const card = activePane() === 'annual' && scrollY > 140 ? cards.find(node => node.getBoundingClientRect().bottom > edge+16) : null;
    return {y:scrollY, pane:activePane(), module:card ? moduleKey(card) : null, offset:card ? card.getBoundingClientRect().top-edge : 0};
  }
  function restorePosition(position) {
    if (!current || !position || position.pane !== activePane()) return;
    pendingPosition = position;
    requestAnimationFrame(() => {
      if (!current || pendingPosition !== position) return;
      syncScroll();
      const cards = [...panel.querySelectorAll('#pane-annual .av-card')];
      const card = position.module && cards.find(node => moduleKey(node) === position.module);
      if (position.module && !cards.length && panel.querySelector('.stock-loading')) return;
      if (card) {
        const edge = $('#stock-page-header').getBoundingClientRect().bottom;
        scrollTo(0,Math.max(0,scrollY+card.getBoundingClientRect().top-edge-position.offset));
      } else scrollTo(0,position.y);
      pendingPosition = null; syncScroll();
    });
  }
  window.StockResearch = {active: () => current, indices, capturePosition, restorePosition};
  function setHash(hash) { if (location.hash !== hash) history.pushState(null,'',hash); }
  function navState(name) { nav.querySelectorAll('button').forEach(button => button.setAttribute('aria-current',(button === navButton ? name === 'research' : button.dataset.ddPage === name) ? 'page' : 'false')); }
  function leave() {
    toggleDrawer(false,false); clearTips(); pendingPosition = null;
    if (current) { panel.close(); panel.replaceChildren(); panel.removeAttribute('id'); document.body.append(indexDialog); indexDialog.id = 'detail-modal'; current = false; }
    page.hidden = true;
  }
  function showPage(name, write = true) {
    leave(); research.hidden = true;
    window.TrendDataNavigation?.show(name === 'data');
    main.hidden = name !== 'dashboard';
    if (name === 'research') { research.hidden = false; stockView.classList.add('active'); renderStock(); }
    navState(name); if (write) setHash('#'+name);
  }
  function buildHeader(asset) {
    const head = panel.querySelector('.modal-head'), title = $('#detail-title');
    const quote = title.querySelector('.modal-quote'), change = title.querySelector('.modal-change');
    const name = title.firstElementChild; name.classList.add('stock-name');
    const identity = document.createElement('div'); identity.className = 'stock-identity';
    const named = document.createElement('div'); named.className = 'stock-named';
    const subtitle = $('#detail-subtitle'); title.replaceChildren(name); named.append(title,subtitle);
    subtitle.classList.add('sd-extra'); subtitle.textContent = `${asset.code} · ${asset.industry || '行业暂缺'}${asset.industryIsTemplate?'（行业模板）':''}`;
    const market = document.createElement('div'); market.className = 'stock-market';
    const rate = document.createElement('div'); rate.className = 'stock-rate'; rate.append(quote,change);
    const date = document.createElement('small'); date.className = 'stock-date sd-extra';
    date.textContent = `${asset.dataStatus === 'delayed'?'行情延迟 · ':'收盘 · '}${asset.lastValidDate || asset.date}`;
    market.append(rate,date);
    const yieldLabel = document.createElement('span'); yieldLabel.className = 'stock-compact-yield';
    yieldLabel.textContent = `股息率 ${asset.yield==null?'—':Number(asset.yield).toFixed(2)+'%'}`;
    identity.append(named,market,yieldLabel); head.prepend(identity);
    head.querySelector('.modal-title')?.remove();
    $('#prev-detail').textContent = '‹ 上一只'; $('#next-detail').textContent = '下一只 ›';
    $('#prev-detail').onclick = () => navigateDetail(-1); $('#next-detail').onclick = () => navigateDetail(1);
    const switcher=document.createElement('div'); switcher.className='stock-switch'; switcher.append($('#prev-detail'),$('#next-detail')); head.querySelector('.modal-actions').append(switcher);
    head.querySelector('[data-close]')?.setAttribute('hidden','');
    const header = document.createElement('header'); header.id = 'stock-page-header';
    header.append(head,panel.querySelector('.detail-fixed')); panel.prepend(header);
    $('#stock-back').textContent = origin === '#dashboard' ? '← 投资看板' : '← 股票观察';
    $('#stock-crumb').textContent = `/ ${asset.name} / ${paneNames[activePane()]}`;
  }
  function preparePanel() {
    const header = $('#stock-page-header');
    if (!header) return;
    const head = header.querySelector('.modal-head');
    const identity = head.querySelector('.stock-identity');
    const title = $('#detail-title'), subtitle = $('#detail-subtitle');
    const holder = document.createElement('div'); holder.className = 'modal-title'; holder.append(title,subtitle);
    head.prepend(holder); identity?.remove(); panel.prepend(head); header.remove();
  }
  const baseOpen = openDetail;
  openDetail = function(type,index) {
    if (type !== 'stock') { leave(); return baseOpen(type,index); }
    const asset = stocks[Number(index)]; if (!asset) return;
    const position = current ? capturePosition() : null;
    if (!current) {
      origin = location.hash.startsWith('#research/stock/') ? '#research' : location.hash || '#dashboard'; originScroll = scrollY;
      anchorIndustry = asset.industry; $('#picker-scope').value = origin === '#research' ? 'filtered' : 'all';
      if (indexDialog.open) indexDialog.close();
      indexDialog.remove(); indexDialog.id = 'index-detail-modal'; panel.id = 'detail-modal'; panel.innerHTML = detailShell; current = true;
      window.TrendDataNavigation?.show(false); main.hidden = true; research.hidden = true; page.hidden = false;
    }
    clearTips(); preparePanel();
    baseOpen(type,index);
    if(position?.pane){panel.querySelectorAll('.modal-tab').forEach(tab=>tab.classList.toggle('active',tab.dataset.pane===position.pane));panel.querySelectorAll('.modal-pane').forEach(pane=>pane.classList.toggle('active',pane.id===`pane-${position.pane}`));}
    panel.classList.remove('detail-index'); panel.classList.add('stock-page-panel');
    buildHeader(asset); decorate(); syncLayout(); picker(); toggleDrawer(false,false); navState('research');
    if (!routing) setHash(`#research/stock/${encodeURIComponent(asset.code)}/${activePane()}`);
    if (position) restorePosition(position); else scrollTo(0,0);
  };
  function syncLayout() {
    if (!current) return;
    page.style.setProperty('--bar',`${nav.getBoundingClientRect().bottom+8}px`);
    const common = panel.querySelector('.stock-common');
    if (common && common !== observedCommon) { if (observedCommon) resizeObserver.unobserve(observedCommon); resizeObserver.observe(common); observedCommon = common; }
    syncScroll();
  }
  function syncScroll() {
    if (!current) return;
    const header = $('#stock-page-header'), grid = $('#stock-detail-grid'); if (!header) return;
    // The grid's original boundary does not move when the header compacts.
    page.style.setProperty('--bar',`${nav.getBoundingClientRect().bottom+8}px`);
    compact = !narrow() && (pendingPosition?.module ? true : grid.getBoundingClientRect().top < nav.getBoundingClientRect().bottom - 55);
    header.classList.toggle('compact',compact);
    const selected = capturePosition().module;
    panel.querySelectorAll('.annual-module-nav button').forEach(button => button.setAttribute('aria-current',String(compact && button.dataset.moduleKey === selected)));
  }
  function decorate() {
    if (!current) return;
    const tabs = panel.querySelector('.modal-tabs');
    if (tabs && !tabs.querySelector('.stock-module-state')) {
      const status = document.createElement('span'); status.className = 'stock-module-state'; status.setAttribute('role','status'); tabs.append(status);
    }
    const pane = panel.querySelector('.modal-pane.active'), status = tabs?.querySelector('.stock-module-state');
    panel.querySelectorAll('.data-missing').forEach(box => {
      if (!box.textContent.includes('正在加载') || box.classList.contains('stock-loading')) return;
      box.classList.add('stock-loading');
      box.innerHTML = '<span role="status">正在加载</span><div class="loading-summary"></div><div class="loading-chart"></div><div class="loading-chart"></div>';
    });
    const text = pane?.querySelector('.stock-loading') || pane?.textContent.includes('正在加载') ? '正在加载' : pane?.querySelector('[data-detail-retry]') ? '加载失败，可重试' : '已加载';
    if (status && status.textContent !== text) status.textContent = text;
    const annual = $('#pane-annual');
    if (annual && !annual.querySelector('.annual-module-nav') && annual.querySelector('.av-card')) {
      const navigation = document.createElement('nav'); navigation.className = 'annual-module-nav'; navigation.setAttribute('aria-label','年度分析模块');
      navigation.innerHTML = '<span class="module-guide">☷ 图表</span>';
      annual.querySelectorAll('.av-card').forEach((card,i) => {
        if (!card.querySelector('h4')) return;
        const key = moduleKey(card), button = document.createElement('button'); card.id = `stock-annual-module-${i}`;
        button.dataset.moduleKey = key; button.title = key;
        button.textContent = ({'现金创造与股东回报':'现金流与分红','资产负债与资金缓冲':'财务安全','股东回报与分配':'股东回报','年度数据汇总':'年度汇总'})[key] || key;
        button.onclick = () => { const edge = $('#stock-page-header').getBoundingClientRect().bottom; scrollTo(0,Math.max(0,scrollY+card.getBoundingClientRect().top-edge-14)); };
        navigation.append(button);
      });
      annual.querySelector('.av-kpis').after(navigation);
    }
    const quarterly = $('#pane-quarter');
    quarterly?.querySelector('.quarter-summary')?.classList.add('av-kpis');
    quarterly?.querySelector('.chart-box')?.classList.add('q-panel','av-card');
    const selectedMetric=quarterly?.querySelector('[data-quarter-metric].active');
    const series=stocks[detailIndex]?.quarterly?.metrics?.[selectedMetric?.dataset.quarterMetric];
    const basis=series?.years?.flatMap(year=>year.quarters||[]).find(cell=>cell?.basis)?.basis;
    const basisText=({single_quarter:'单季度',year_to_date:'年初至今累计',quarter_end:'季度末'})[basis]||'';
    const tableLabel=(selectedMetric?.textContent||'')+(basisText?' · '+basisText:'');
    const table = quarterly?.querySelector('.quarter-table-scroll');
    if (table && !quarterly.querySelector('.q-table-title')) {
      const title = document.createElement('header'); title.className = 'q-table-title';
      title.innerHTML = `<h4>季度数据汇总</h4><span>${escapeHtml(tableLabel)}</span>`; table.before(title);
    } else if (table) {
      const value = tableLabel;
      const label = quarterly.querySelector('.q-table-title span'); if (label && label.textContent !== value) label.textContent = value;
    }
    panel.querySelectorAll('.stock-overview .metric-card .badge').forEach(badge=>{if(badge.querySelector('.trend-icon'))return;const text=badge.textContent;const icon=document.createElement('i');icon.className='trend-icon';icon.setAttribute('aria-hidden','true');icon.textContent=/上升|强势/.test(text)?'↗':/下跌|转弱/.test(text)?'↘':'↔';badge.prepend(icon);});
    syncLayout(); if (pendingPosition) restorePosition(pendingPosition);
  }
  let scheduled = false;
  new MutationObserver(() => { if (!current || scheduled) return; scheduled = true; queueMicrotask(() => { scheduled = false; decorate(); }); }).observe(panel,{childList:true,subtree:true});
  const resizeObserver = new ResizeObserver(syncLayout); [nav,$('.topbar')].forEach(element => resizeObserver.observe(element));
  function route() {
    const match = location.hash.match(/^#research\/stock\/([^/]+)\/(annual|quarter|price|source)$/);
    if (match) {
      let code; try {code = decodeURIComponent(match[1]);} catch {return;}
      const i = stocks.findIndex(asset => asset.code === code); if (i < 0) return;
      if (current && stocks[detailIndex]?.code === code && activePane() === match[2]) return;
      routing = true; openDetail('stock',i); $(`.modal-tab[data-pane="${match[2]}"]`)?.click(); routing = false; return;
    }
    const name = location.hash === '#research' ? 'research' : location.hash.startsWith('#data') ? 'data' : 'dashboard';
    const restore = current && (name === 'research' || name === 'dashboard');
    showPage(name,false); if (restore) requestAnimationFrame(() => scrollTo(0,originScroll));
  }
  nav.addEventListener('click',event => { const button = event.target.closest('button'); if (!button) return; showPage(button === navButton ? 'research' : button.dataset.ddPage); scrollTo(0,0); });
  $('#stock-back').onclick = () => { const hash = origin; const y = originScroll; leave(); setHash(hash); route(); requestAnimationFrame(() => scrollTo(0,y)); };
  $('#stock-collapse').onclick = () => narrow() ? toggleDrawer(false) : collapse(true);
  $('#stock-rail').onclick = () => narrow() ? toggleDrawer(true) : (collapse(false),revealCurrent());
  $('#stock-mask').onclick = () => toggleDrawer(false);
  $('#picker-search').oninput = picker;
  $('#picker-scope').onchange = () => { if ($('#picker-scope').value === 'industry') anchorIndustry = stocks[detailIndex]?.industry || ''; picker(); };
  const modified = event => event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button > 0;
  document.addEventListener('click',event => {
    const pick = event.target.closest('[data-pick-stock]');
    if (pick) { if (modified(event)) {event.stopPropagation();return;} event.preventDefault(); openDetail('stock',Number(pick.dataset.pickStock)); return; }
    const link = event.target.closest('[data-stock-link],#stock-body a');
    if (link && modified(event)) {event.stopPropagation();return;}
    if (current && event.target.closest('[data-close="detail-modal"]')) { $('#stock-back').click(); return; }
  },true);
  document.addEventListener('click',event=>{
    const tab = event.target.closest('.modal-tab');
    if (current && tab) {
      clearTips(); pendingPosition = null;
      $('#stock-crumb').textContent = `/ ${stocks[detailIndex].name} / ${paneNames[tab.dataset.pane]}`;
      if (!routing) setHash(`#research/stock/${encodeURIComponent(stocks[detailIndex].code)}/${tab.dataset.pane}`);
      decorate();
    }
  });
  document.addEventListener('keydown',event => {
    if (!current) return;
    if (event.key === 'Escape') { if (page.classList.contains('picker-open')) toggleDrawer(false); else if (!narrow()) collapse(true); return; }
    if (page.classList.contains('picker-open') && event.key === 'Tab') {
      const controls = [...$('#stock-picker').querySelectorAll('a,button,input,select')].filter(el => !el.disabled);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) {event.preventDefault();last.focus();}
      else if (!event.shiftKey && document.activeElement === last) {event.preventDefault();first.focus();}
      return;
    }
    if (event.defaultPrevented || modified(event) || event.target.closest('input,select,textarea,[contenteditable="true"],.detail-disclosure-panel')) return;
    if (['ArrowUp','ArrowDown'].includes(event.key)) { event.preventDefault(); navigateDetail(event.key === 'ArrowUp' ? -1 : 1); }
  });
  function links() {
    $('#stock-body').querySelectorAll('tr[data-index]').forEach(row => {
      const name = row.querySelector('b'); if (!name || name.querySelector('a')) return;
      const a = document.createElement('a'); a.href = `#research/stock/${encodeURIComponent(stocks[Number(row.dataset.index)].code)}/annual`; a.textContent = name.textContent; a.dataset.stockLink = '';
      a.onclick = event => { if (!modified(event)) event.preventDefault(); }; name.replaceChildren(a);
    });
  }
  new MutationObserver(links).observe($('#stock-body'),{childList:true});
  window.addEventListener('hashchange',route); window.addEventListener('popstate',route);
  window.addEventListener('trend-dashboard-overview',() => {
    const value = industry.value, isTemplate = stocks.some(asset => asset.industryIsTemplate);
    industry.innerHTML = `<option value="">${isTemplate?'全部行业模板':'全部行业'}</option>` + [...new Set(stocks.map(asset => asset.industry).filter(Boolean))].map(value => `<option>${escapeHtml(value)}</option>`).join('');
    industry.value = value; industry.setAttribute('aria-label',isTemplate?'行业模板筛选':'行业筛选');
    $('#picker-scope option[value="industry"]').textContent = isTemplate ? '同行业模板股票' : '同行业股票'; links(); route();
  });
  window.addEventListener('trend-dashboard-signed-out',() => { leave(); research.hidden = true; });
  window.addEventListener('scroll',()=>{syncScroll();const canvas=panel.querySelector('#pane-price.active #price-chart');if(!current||!canvas||!pointer||document.elementFromPoint(pointer.x,pointer.y)!==canvas)$('#dashboard-chart-tooltip')?.remove();},{passive:true});
  window.addEventListener('resize',() => { if (!narrow()) toggleDrawer(false,false); syncLayout(); });
  links(); route();
})();
