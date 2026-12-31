/* Stock query presentation; the published list renderer owns all filtering. */
(() => {
 const root=document.querySelector('#stock-research'),view=root?.querySelector('#stock-view'),original=view?.querySelector('.toolbar');
 if(!root||!view||!original)return;
 const advice=document.querySelector('#stock-advice'),industry=document.querySelector('#stock-industry'),anomaly=document.querySelector('#stock-anomaly'),search=document.querySelector('#stock-search'),body=document.querySelector('#stock-body');
 if(!advice||!industry||!anomaly||!search||!body)return;
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 root.classList.add('sq-redesign');original.classList.add('sq-original');original.hidden=true;
 const card=document.createElement('section');card.className='dq-query-card sq-query-card';card.setAttribute('aria-label','股票研究查询');card.innerHTML='<div class="dq-filter-row"><button type="button" class="dq-pill" data-sq-pop="advice" aria-haspopup="dialog" aria-expanded="false"></button><button type="button" class="dq-pill" data-sq-pop="industry" aria-haspopup="dialog" aria-expanded="false"></button><label class="dq-switch sq-anomaly"><input type="checkbox" data-sq-anomaly><span class="dq-track"></span>仅看异常</label><span class="dq-spacer"></span><div class="sq-search"></div><div class="dq-actions"><button type="button" class="dq-ghost" data-sq-reset>重置</button></div></div><div class="dq-summary"></div>';
 const stateFilter=document.createElement('select');stateFilter.id='stock-state-filter';stateFilter.className='sq-state-filter';stateFilter.setAttribute('aria-label','综合状态');
 card.querySelector('.sq-anomaly').before(stateFilter);
 original.before(card);search.type='search';search.setAttribute('aria-label','搜索股票名称或代码');card.querySelector('.sq-search').append(search);
 const compare=view.querySelector('[data-native-watch-compare]');if(compare){compare.classList.add('dq-ghost');card.querySelector('.dq-actions').append(compare);}
 let popup=null,opener=null,signature='',scheduled=false;
 const adviceInputs=()=>[...advice.querySelectorAll('.filter-menu input[type=checkbox]')],selected=()=>adviceInputs().filter(i=>i.checked).map(i=>i.value);
 const industryLabel=()=>industry.options[0]?.textContent.includes('模板')?'行业模板':'行业';
 function close(restore=false){popup?.remove();popup=null;if(opener?.isConnected){opener.setAttribute('aria-expanded','false');if(restore)opener.focus({preventScroll:true});}opener=null;}
 function apply(){updateFilterSelect(advice);renderStock();paint();}
 function reset(){adviceInputs().forEach(i=>i.checked=false);industry.value='';stateFilter.value='';anomaly.checked=false;search.value='';close();apply();}
 function paint(){
 const states=[...new Set(stocks.map(a=>a.status).filter(v=>v&&!['数据不足','数据预热'].includes(v)))];
 if(JSON.stringify(states)!==stateFilter.dataset.options){
   const active=stateFilter.value;
   stateFilter.replaceChildren(new Option('全部综合状态',''),...states.map(value=>new Option(value,value)));
   stateFilter.value=states.includes(active)?active:'';
   stateFilter.dataset.options=JSON.stringify(states);
   if(active&&!stateFilter.value)renderStock();
 }
 const values=selected(),label=industryLabel(),q=search.value.trim(),hits=body.querySelectorAll('tr[data-type="stock"]').length,total=typeof stocks!=='undefined'?stocks.length:hits,stamp=JSON.stringify([values,industry.value,stateFilter.value,label,anomaly.checked,q,hits,total]);if(stamp===signature)return;signature=stamp;
 const setPill=(key,k,v,on)=>{const b=card.querySelector('[data-sq-pop="'+key+'"]');b.innerHTML='<span class="dq-k">'+esc(k)+'</span><span class="dq-v">'+esc(v)+'</span><span class="dq-chev" aria-hidden="true">⌄</span>';b.classList.toggle('is-on',on);};
 setPill('advice','趋势建议',values.length===1?values[0]:values.length?'已选 '+values.length+' 项':'全部建议',values.length>0);setPill('industry',label,industry.value||('全部'+label),Boolean(industry.value));card.querySelector('[data-sq-anomaly]').checked=anomaly.checked;
 const chips=values.map(v=>({kind:'advice',value:v,text:'趋势建议：'+v}));if(industry.value)chips.push({kind:'industry',value:'',text:label+'：'+industry.value});if(stateFilter.value)chips.push({kind:'state',value:'',text:'综合状态：'+stateFilter.value});if(anomaly.checked)chips.push({kind:'anomaly',value:'',text:'仅看异常'});if(q)chips.push({kind:'search',value:'',text:'搜索：'+q});card.querySelector('[data-sq-reset]').disabled=chips.length===0;
 card.querySelector('.dq-summary').innerHTML='<div class="dq-summary-left">'+(chips.length?'<span>当前条件</span><span class="dq-chips">'+chips.map(c=>'<span class="dq-chip"><span>'+esc(c.text)+'</span><button type="button" data-sq-remove="'+c.kind+'" data-sq-value="'+esc(c.value)+'" aria-label="移除条件：'+esc(c.text)+'">×</button></span>').join('')+'</span><button type="button" class="dq-link" data-sq-clear>清除全部</button>':'<span class="dq-empty">未设条件，显示全部股票</span>')+'</div><div class="dq-hit">命中 <b class="'+(hits===0?'zero':'')+'">'+hits+'</b> 只 · 共 '+total+' 只股票</div>';
 }
 function position(){if(!popup||!opener)return;const r=opener.getBoundingClientRect(),width=Math.min(340,innerWidth-24),minTop=Math.max(12,(document.querySelector('.research-navigation')?.getBoundingClientRect().bottom||0)+8),below=innerHeight-r.bottom-12,above=r.top-minTop-8,up=below<Math.min(250,above);if(r.bottom<minTop||r.top>innerHeight-12){close();return;}popup.style.width=width+'px';popup.style.left=Math.max(12,Math.min(innerWidth-width-12,r.left))+'px';popup.style.maxHeight=Math.max(60,Math.min(360,up?above:below))+'px';popup.style.top=Math.max(minTop,Math.min(innerHeight-popup.offsetHeight-12,up?r.top-popup.offsetHeight-6:r.bottom+6))+'px';}
 function open(kind,b){if(opener===b&&popup){close(true);return;}close();opener=b;opener.setAttribute('aria-expanded','true');popup=document.createElement('div');popup.className='dq-popup sq-popup';popup.setAttribute('role','dialog');popup.setAttribute('aria-label',kind==='advice'?'选择趋势建议':'选择'+industryLabel());root.append(popup);
 if(kind==='advice'){popup.innerHTML='<div class="sq-pop-title">趋势建议 <span>可多选</span></div><div class="sq-advice-options">'+adviceInputs().map(i=>'<label><input type="checkbox" data-sq-choice="'+esc(i.value)+'" '+(i.checked?'checked':'')+'><span>'+esc(i.value)+'</span></label>').join('')+'</div><footer><button type="button" data-sq-advice-clear>清空</button><button type="button" data-sq-done>完成</button></footer>';popup.querySelector('[data-sq-advice-clear]').onclick=()=>{adviceInputs().forEach(i=>i.checked=false);popup.querySelectorAll('input').forEach(i=>i.checked=false);apply();};popup.querySelector('[data-sq-done]').onclick=()=>close(true);popup.addEventListener('change',e=>{const v=e.target.dataset.sqChoice;if(v){const input=adviceInputs().find(i=>i.value===v);if(input){input.checked=e.target.checked;apply();}}});
 }else{popup.innerHTML='<div class="dq-pop-search"><input type="search" aria-label="搜索'+industryLabel()+'" placeholder="搜索'+industryLabel()+'"></div><div class="dq-pop-list" role="listbox" aria-label="'+industryLabel()+'"></div>';const input=popup.querySelector('input'),list=popup.querySelector('.dq-pop-list');const draw=()=>{const q=input.value.trim().toLowerCase();list.innerHTML=[...industry.options].filter(o=>o.textContent.toLowerCase().includes(q)).map(o=>'<button type="button" role="option" data-sq-industry="'+esc(o.value)+'" aria-selected="'+(o.value===industry.value)+'"><span>'+esc(o.textContent)+'</span><i>'+(o.value===industry.value?'✓':'')+'</i></button>').join('')||'<p class="dq-no-options">无匹配行业</p>';};input.oninput=draw;list.onclick=e=>{const b=e.target.closest('[data-sq-industry]');if(b){industry.value=b.dataset.sqIndustry;close(true);apply();}};draw();}
 position();popup.querySelector('input,button')?.focus({preventScroll:true});
 }
 root.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.sqPop)return open(b.dataset.sqPop,b);if(b.hasAttribute('data-sq-reset')||b.hasAttribute('data-sq-clear')||b.hasAttribute('data-sq-empty-clear'))return reset();if(b.dataset.sqRemove){const k=b.dataset.sqRemove;if(k==='advice'){const input=adviceInputs().find(i=>i.value===b.dataset.sqValue);if(input)input.checked=false;}else if(k==='industry')industry.value='';else if(k==='state')stateFilter.value='';else if(k==='anomaly')anomaly.checked=false;else if(k==='search')search.value='';apply();}});
 stateFilter.onchange=apply;
 card.querySelector('[data-sq-anomaly]').onchange=e=>{anomaly.checked=e.target.checked;apply();};search.addEventListener('input',paint);
 document.addEventListener('pointerdown',e=>{if(popup&&!popup.contains(e.target)&&!opener?.contains(e.target))close();});
 document.addEventListener('keydown',e=>{if(!popup)return;if(e.key==='Escape'){e.preventDefault();close(true);}else if(['ArrowDown','ArrowUp'].includes(e.key)){const nodes=[...popup.querySelectorAll('input[type=checkbox],.dq-pop-list button')];if(nodes.length){e.preventDefault();const index=nodes.indexOf(document.activeElement);nodes[(index+(e.key==='ArrowDown'?1:-1)+nodes.length)%nodes.length].focus();}}});
 function schedule(){if(scheduled)return;scheduled=true;queueMicrotask(()=>{scheduled=false;paint();});}
 new MutationObserver(schedule).observe(body,{childList:true});new MutationObserver(schedule).observe(industry,{childList:true});new MutationObserver(()=>{if(root.hidden||view.hidden||root.classList.contains('local-compare-active'))close();}).observe(root,{attributes:true,attributeFilter:['hidden','class']});
 window.addEventListener('resize',position);window.addEventListener('scroll',position,{passive:true});window.addEventListener('trend-dashboard-overview',schedule);paint();
})();
