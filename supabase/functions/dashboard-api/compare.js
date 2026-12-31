// Pure comparison of already published, review-filtered annual cells.
export const metrics={0:'deducted_net_profit',1:'roe',2:'revenue',3:'net_profit',4:'operating_cashflow',5:'free_cashflow',6:'dividend_per_share',7:'asset_liability_ratio',8:'capital_expenditure',9:'gross_margin',11:'payout_ratio',12:'operating_cashflow_to_profit',13:'dividend_to_fcf',14:'net_interest_margin'};
const amounts=new Set([0,2,3,4,5,8]);
const number=x=>typeof x==='number'&&Number.isFinite(x)?x:null;
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
const median=a=>{a.sort((x,y)=>x-y);return a.length?(a[Math.floor(a.length/2)]+a[Math.floor((a.length-1)/2)])/2:null;};
function comparable(cells){const sources=cells.flatMap(c=>c?.sources||[]),keys=new Set(sources.map(s=>s.comparability_key).filter(Boolean));return keys.size<=1&&!sources.some(s=>s.revision_basis==='not_comparable')&&(!sources.some(s=>s.revision_basis==='restated_comparative')||(keys.size===1&&cells.every(c=>c?.sources?.some(s=>keys.has(s.comparability_key)))));}
export function compare(assets,query){
 const compact=query.get("read_schema_version")==="2";
 if(assets.length<2||assets.length>6)throw new Error('invalid_symbols');
 const common=query.get('common')!=='0',range=query.get('range')||'5',mode=query.get('mode')||'amount';
 if(!['3','5','10','custom'].includes(range)||!['amount','index','difference','multiple'].includes(mode))throw new Error('invalid_parameters');
 const histories=assets.map(a=>a.annual?.disclosed_years||a.annual?.years?.filter(y=>Object.values(a.annual.rows?.[y]||{}).some(c=>number(c?.value)!==null))||[]);
 const withHistory=histories.filter(years=>years.length);
 const available=common?withHistory.length===assets.length:withHistory.length>0;
 const end=available?(common?Math.min:Math.max)(...withHistory.map(years=>Math.max(...years))):null;
 let to=range==='custom'?Number(query.get('to')):end,from=range==='custom'?Number(query.get('from')):to-Number(range)+1;
 if(range==='custom'&&(!Number.isInteger(from)||!Number.isInteger(to)||from<1900||to>new Date().getUTCFullYear()||from>to||to-from>99))throw new Error('invalid_years');
 if(common&&available){from=Math.max(from,...histories.map(a=>Math.min(...a)));to=Math.min(to,end);}
 const years=(available||(!common&&range==='custom'))&&from<=to?Array.from({length:to-from+1},(_,i)=>from+i):[];
 // Only explicitly supplied classifications qualify for same-industry claims.
 const industries=assets.map(a=>a.comparison_industry?.code),same=industries.every(Boolean)&&new Set(industries).size===1;
 const banks=assets.every(a=>a.annual?.layout==='bank'),nonfinancial=assets.every(a=>a.annual?.layout==='nonfinancial');
 const allowed=Object.keys(metrics).map(Number).filter(m=>!([4,5,7,8,9,12,13].includes(m)&&!(same&&nonfinancial))&&(m!==14||banks));
 const companies=assets.map(a=>{const raw=(m,y)=>a.annual?.rows?.[y]?.[metrics[m]];const values={};for(const m of allowed)values[m]=years.map(y=>{const v=number(raw(m,y)?.value);return v===null?null:amounts.has(m)?v/1e8:v;});
 const cagr=m=>{if(years.length<2)return null;const first=raw(m,years[0]),last=raw(m,years.at(-1)),x=number(first?.value),y=number(last?.value);return x>0&&y>0&&comparable([first,last])?((y/x)**(1/(years.at(-1)-years[0]))-1)*100:null;};
 const statistics={revenue_cagr:cagr(2),profit_cagr:cagr(3),roe_mean:mean((values[1]||[]).filter(v=>v!==null)),cash_median:median((values[12]||[]).filter(v=>v!==null))};
 const transformed={};for(const m of allowed){const vs=values[m];transformed[m]=vs.map(v=>mode==='index'?(vs[0]>0&&v!==null?v/vs[0]*100:null):v);}
 return {symbol:a.symbol,name:a.name,industry:a.comparison_industry||null,values,transformed,statistics,reasons:Object.fromEntries(allowed.map(m=>[m,years.map(y=>raw(m,y)?.reason||null)])),annual:compact?{layout:a.annual?.layout,as_of:a.annual?.as_of,status:a.annual?.status,years:a.annual?.years,disclosed_years:a.annual?.disclosed_years}:a.annual,quote:{close:a.close,pe:a.pe,pb:a.pb,yield:a.dividend_yield,date:a.price_available===false?null:a.trade_date,delayed:a.data_status==='delayed'||a.valuation_status==='数据延迟',dataIssue:a.data_issue,yieldStatus:a.dividend_yield_status,yieldIssue:a.dividend_yield_issue}};});
 const pair={};if(assets.length===2&&['difference','multiple'].includes(mode))for(const m of allowed)pair[m]=years.map((_,i)=>{const a=companies[0].values[m][i],b=companies[1].values[m][i];return a===null||b===null?null:mode==='difference'?a-b:b>0?a/b:null;});
 const facts=[];
 const highest=(get)=>{const ranked=companies.map(c=>({c,v:get(c)}));if(ranked.some(x=>number(x.v)===null))return null;ranked.sort((a,b)=>b.v-a.v);return ranked[0].v>ranked[1].v?ranked[0]:null;};
 const revenue=highest(c=>c.values[2]?.at(-1));if(revenue)facts.push({kind:'revenue',symbol:revenue.c.symbol,year:years.at(-1),value:revenue.v,module:'earnings',metric:2});
 const roe=highest(c=>c.statistics.roe_mean);if(roe)facts.push({kind:'roe',symbol:roe.c.symbol,value:roe.v,module:'quality',metric:1});
 if(!same)facts.push({kind:'scope',module:'quality',metric:1});
 return {read_schema_version:compact?2:1,facts,years,from:years[0]??null,to:years.at(-1)??null,same,banks,nonfinancial,allowed,companies,pair,mode:assets.length!==2&&['difference','multiple'].includes(mode)?'amount':mode};
}
