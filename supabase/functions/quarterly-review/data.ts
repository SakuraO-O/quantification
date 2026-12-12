import type {supabaseClients} from '../_shared/supabase.ts';
import {FinancialQueryError, financialMetrics} from './financial.ts';
type Admin = ReturnType<typeof supabaseClients>['admin'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const categories = ['financial', 'dividend', 'market'];
const decimalText=(value:any)=>String(value??'').trim().replace(/^\+/, '').replace(/^(-?)0+(?=\d)/,'$1').replace(/(\.\d*?)0+$/,'$1').replace(/\.$/,'').replace(/^-0$/,'0');
const stable = (value: any): string => JSON.stringify(value && typeof value === 'object'
  ? Array.isArray(value) ? value.map(v => JSON.parse(stable(v)))
    : Object.fromEntries(Object.keys(value).sort().map(k => [k,JSON.parse(stable(value[k]))]))
  : value ?? null);


export async function allRows(admin: Admin, table: string, fields = '*', order = 'id') {
  const rows: Array<Record<string, any>> = [];
  for (let offset = 0; ; ) {
    let query = admin.from(table).select(fields).order(order);
    if (table === 'data_source_records' || table === 'data_source_overview') query = query.order('category');
    const result = await query.range(offset, offset + 999);
    if (result.error) throw new Error('data_read_failed');
    const page=result.data || [];
    rows.push(...page);
    if (!page.length) return rows;
    offset+=page.length;
  }
}

export async function dispatchDataJob(admin: Admin, job: Record<string, any>) {
  const claim = await admin.rpc('data_dispatch_claim', {p_job: job.job_id});
  if (claim.error) throw new Error('data_dispatch_status_failed');
  if (!claim.data) return {job};
  let error: string | null = null;
  try {
    const token = Deno.env.get('REVIEW_GITHUB_TOKEN');
    const repo = Deno.env.get('REVIEW_GITHUB_REPOSITORY');
    if (!token || !repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('来源任务执行服务尚未配置');
    const response = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/data_details.yml/dispatches`, {
      method: 'POST', headers: {Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json'},
      body: JSON.stringify({ref: Deno.env.get('REVIEW_GITHUB_REF') || 'main', inputs: {job_id: job.job_id}}),
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) throw new Error(`任务派发失败（${response.status}）`);
    await response.body?.cancel();
  } catch (exc) { error = exc instanceof Error ? exc.message : '任务受理结果待查询'; }
  if (error) {
    const saved = await admin.rpc('data_dispatch_failed', {p_job: job.job_id, p_error: error});
    if (saved.error) throw new Error('data_dispatch_status_failed');
  }
  return {job, dispatch_error: error};
}

export async function requestCalculation(admin: Admin, security: string) {
  const result = await admin.rpc('data_enqueue', {p_security: security, p_category: 'calculation', p_operation: 'calculate', p_trigger: 'manual'});
  if (result.error) throw new Error('data_calculation_enqueue_failed');
  return dispatchDataJob(admin, result.data);
}

async function objectHashes(admin: Admin, stocks: Array<Record<string, any>>) {
  const hashes: Record<string, any> = {};
  for (const stock of stocks) {
    const result = await admin.rpc('data_hashes',{p_security:stock.security_id});
    if (result.error || !result.data) throw new Error('data_read_failed');
    hashes[stock.security_id]=result.data;
  }
  return hashes;
}

export async function dataBundle(admin: Admin) {
  const reaped = await admin.rpc('data_reap');
  if (reaped.error) throw new Error('data_status_unknown');
  const stocks = (await allRows(admin, 'securities', 'security_id,symbol,name,is_active,asset_type', 'security_id')).filter(s => s.is_active && s.asset_type === '股票');
  // Keep one database read in flight: history pages and hashes compete for
  // the same constrained production database, even when each is small alone.
  const financial = await allRows(admin, 'financial_data_records', 'id,security_id,symbol,name,report_period,report_year,metric_code,metric_name,metric_order,value,unit,period_type,version,is_current,verification_status,verified_at,created_at,source_document_id,revision_basis,content_hash');
  const dividends = await allRows(admin, 'data_dividend_records');
  const sources = await allRows(admin, 'data_source_records');
  const overview = await allRows(admin, 'data_source_overview', '*', 'security_id');
  const models = await allRows(admin, 'data_detail_results', 'security_id,input_hashes,calculation_version,calculated_at,single_rows:payload->single_rows,annual_rows:payload->annual_rows', 'security_id');
  const annual = await admin.rpc('review_annual_records');
  const hashes = await objectHashes(admin,stocks);
  if (annual.error) throw new Error('data_read_failed');
  const state = validateModels(models,financial,sources,hashes);
  // Publication is optional metadata. A read failure cannot assert a current version.
  let published = null;
  const runtime = await admin.rpc('dashboard_runtime_status');
  if (!runtime.error && runtime.data?.current_version_id) {
    const version = await admin.from('dashboard_versions').select('dashboard_version_id,generated_at,payload')
      .eq('dashboard_version_id', runtime.data.current_version_id).eq('is_complete', true).maybeSingle();
    if (!version.error && version.data) published = {...version.data,payload:{assets:(version.data.payload?.assets || []).map((asset:Record<string,any>) => ({security_id:asset.security_id,symbol:asset.symbol,data_detail_hashes:asset.data_detail_hashes}))}};
  }
  return {stocks: stocks.filter(s => s.is_active && s.asset_type === '股票'), financial, dividends,
          sources: sources.map(source => ({...source, request_params: Object.fromEntries(Object.entries(source.request_params || {}).filter(([key]) => ['symbol','security_id','report_period','adjustment','start','end'].includes(key)))})), overview, models: state, annual: annual.data || [], published};
}

export async function sourceDetail(admin: Admin, security: string, category: string) {
  if (!uuid.test(security) || !categories.includes(category)) throw new FinancialQueryError('invalid_source_object');
  const jobs: Array<Record<string, any>> = [];
  for (let offset = 0; ; offset += 500) {
    const result = await admin.from('data_jobs').select('job_id,security_id,category,operation,state,trigger_type,requested_at,scheduled_at,started_at,finished_at,error,result,parent_job_id')
      .eq('security_id',security).eq('category',category).order('requested_at',{ascending:false}).order('job_id').range(offset,offset+499);
    if (result.error) throw new Error('data_history_failed');
    jobs.push(...(result.data || []));
    if ((result.data || []).length < 500) break;
  }
  const overview=required(await admin.from('data_source_overview').select('*').eq('security_id',security).eq('category',category).maybeSingle());
  const ids=[...new Set(jobs.flatMap(j=>j.result?.source_ids||[]))];
  const sources:any[]=[];
  for(let start=0;start<ids.length;start+=100) sources.push(...required(await admin.from('data_source_records').select('id,category,title,period').eq('security_id',security).eq('category',category).in('id',ids.slice(start,start+100))));
  const latest=required(await admin.from('data_source_records').select('period').eq('security_id',security).eq('category',category).order('period',{ascending:false,nullsFirst:false}).limit(1));
  return {jobs,overview,sources,latest_period:latest?.[0]?.period||null};
}

export async function sourceAction(admin: Admin, body: Record<string, any>, check = false) {
  if (!uuid.test(body.security_id || '') || !categories.includes(body.category)) throw new FinancialQueryError('invalid_source_object');
  const overview = await admin.from('data_source_overview').select('state,active_job_id').eq('security_id', body.security_id).eq('category',body.category).maybeSingle();
  if (overview.error) throw new Error('data_status_unknown');
  if (!overview.data) throw new FinancialQueryError('invalid_source_object');
  if (check ? overview.data.state !== 'paused' : !['failed','backoff','ready','running'].includes(overview.data.state)) {
    throw new FinancialQueryError('data_action_unavailable');
  }
  const queued = await admin.rpc('data_enqueue', {p_security: body.security_id, p_category: body.category,
    p_operation: check ? 'check' : 'fetch', p_trigger: 'retry'});
  if (queued.error) throw new Error(queued.error.message);
  return dispatchDataJob(admin, queued.data);
}

export async function marketRecords(admin: Admin, url: URL) {
  const p = url.searchParams;
  const security = p.get('security_id');
  const page = p.get('page') || '0';
  const validDate = (value: string | null) => {
    if (!value) return true;
    const parsed = new Date(value+'T00:00:00Z');
    return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(+parsed) && parsed.toISOString().slice(0,10) === value;
  };
  const start = p.get('start'), end = p.get('end');
  if ((security && !uuid.test(security)) || !/^\d+$/.test(page) || Number(page)>1000000
    || !validDate(start) || !validDate(end) || (start && end && start>end)) throw new FinancialQueryError('invalid_market_query');
  const result = await admin.rpc(Deno.env.get('DATA_DETAILS_READ_MODE')==='v1'?'data_market_records':'data_market_records_v2',{p_security:security || null,p_start:start || null,p_end:end || null,p_page:Number(page),p_source:p.get('source') || null});
  if (result.error) throw new Error('data_market_failed');
  return result.data;
}

function validateModels(models: any[], financial: any[], sources: any[], hashes: Record<string,any>) {
  const factsById = new Map(financial.map(f => [f.id,f]));
  const sourcesById = new Map(sources.filter(s => s.category==='financial').map(s => [s.id,s]));
  const factsByInput = new Map<string,any[]>();
  for (const f of financial) if(f.is_current) {
    const key=[f.security_id,f.report_period,f.metric_code].join(':');
    factsByInput.set(key,[...(factsByInput.get(key)||[]),f]);
  }
  return models.map(model => {
    const actual = hashes[model.security_id] || {};
    const matches = (source: Record<string,any> | undefined) => {
      if (!source?.fact_id) return false;
      const row = factsById.get(source.fact_id);
      const document = sourcesById.get(row?.source_document_id);
      return Boolean(row?.is_current && row.verification_status === 'verified' && row.version === source.fact_version
        && decimalText(row.value) === decimalText(source.value) && row.unit === source.unit
        && (row.revision_basis || null) === (source.revision_basis || null)
        && row.source_document_id === source.document_id && (row.content_hash || null) === (source.document_hash || null)
        && (!source.period_proof || (document?.associated_data || []).some((proof: any) => stable(proof) === stable(source.period_proof))));
    };
    model.single_rows = (model.single_rows || []).map((row: Record<string,any>) => ({...row,
      cells: Object.fromEntries(Object.entries(row.cells).map(([key,value]) => {
        const cell = value as Record<string,any>;
        const current = Boolean(cell.source && matches(cell.source) && (!cell.minus_source || matches(cell.minus_source)));
        if (!(model.valid ? model.valid.financial : Boolean(model.input_hashes?.financial && model.input_hashes.financial === actual.financial)) && !current) {
          let reason = key === 'roe' ? cell.reason || '待补单季值' : '待重算';
          for (const input of cell.inputs || []) {
            const candidates = (factsByInput.get([model.security_id,input.period,input.metric].join(':')) || []).filter(f => input.period_types ? input.period_types.includes(f.period_type) : f.period_type !== 'single_quarter');
            const fact = candidates.find(f => f.period_type === 'quarter_end') || candidates[0];
            if (!fact || fact.value == null) {reason = input.missing_reason;break;}
            if (fact.verification_status !== 'verified') {reason = input.unverified_reason;break;}
          }
          return [key,{...cell,value:null,reason,current:false}];
        }
        return [key,{...cell,current}];
      }))}));
    return {...model, valid: Object.fromEntries(['financial','amount','payout','market'].map(key => [key, (!['amount','payout'].includes(key)||model.calculation_version==='data-details-v2') && (model.valid ? Boolean(model.valid[key]) : Boolean(model.input_hashes?.[key] && model.input_hashes[key] === actual[key]))]))};
  });
}

const pageViews: Record<string,string[]> = {financial:['period','year','quarter','metric'],dividend:['plans','years'],sources:['overview','records'],market:['daily','signals']};
function pageQuery(url: URL) {
  const p=url.searchParams,tab=p.get('tab')||'financial',view=p.get('view')||pageViews[tab]?.[0],raw=p.get('page')||'0';
  if (!pageViews[tab]?.includes(view) || !/^\d+$/.test(raw) || Number(raw)>1000000) throw new FinancialQueryError('invalid_data_query');
  const keys=['stock',...(tab==='financial'?['year','year_from','year_to',...(view==='metric'?['metric','basis','status','history']:view==='quarter'?['quarter']:view==='period'?['period']:[])]:tab==='dividend'?['year','year_from','year_to',...(view==='plans'?['stage','status']:['complete'])]:tab==='market'?['start','end',...(view==='daily'?['source']:[])]:['category',...(view==='overview'?['status']:['source','start','end'])])];
  const f: Record<string,any>={view};
  for(const key of keys)if(p.get(key))f[key]=p.get(key);
  if(tab==='financial'&&view!=='metric')for(const key of ['sort_by','sort_dir'])if(p.get(key))f[key]=p.get(key);
  if ([f.year_from,f.year_to].some(y=>y&&!/^[1-9]\d{3}$/.test(y))
    || (f.year_from&&f.year_to&&f.year_from>f.year_to)
    || (f.year&&((f.year_from&&f.year_from!==f.year)||(f.year_to&&f.year_to!==f.year)))
    || (f.sort_by&&!financialMetrics.slice(0,6).includes(f.sort_by))
    || (f.sort_dir&&!['asc','desc'].includes(f.sort_dir)) || Boolean(f.sort_by)!==Boolean(f.sort_dir))throw new FinancialQueryError('invalid_data_query');
  if ((f.stock&&!uuid.test(f.stock)) || (f.year&&!/^[1-9]\d{3}$/.test(f.year))
    || (f.metric&&!financialMetrics.includes(f.metric)) || (f.basis&&!['annual','year_to_date','quarter_end','single_quarter'].includes(f.basis))
    || (f.history&&!['true','false'].includes(f.history)) || (f.period&&!['03-31','06-30','09-30','12-31'].includes(f.period))
    || (f.quarter&&!['1','2','3','4'].includes(f.quarter)) || (f.stage&&!['proposal','approved','implemented'].includes(f.stage))
    || (f.complete&&!['complete','pending'].includes(f.complete)) || (f.category&&!categories.includes(f.category))
    || (f.status&&!(tab==='sources'?['attention','normal','pending','running','failed','backoff','ready','paused']:['candidate','verified']).includes(f.status))
    || [f.start,f.end].some(d=>d&&(!/^\d{4}-\d{2}-\d{2}$/.test(d)||!Number.isFinite(Date.parse(d))||new Date(d).toISOString().slice(0,10)!==d))
    || (f.start&&f.end&&f.start>f.end)) throw new FinancialQueryError('invalid_data_query');
  return {tab,view,filters:f,page:Number(raw)};
}
function required(result: any) {if(result.error)throw new Error('data_read_failed');return result.data;}
const safeSource = (source: any) => ({...source,request_params:Object.fromEntries(Object.entries(source.request_params||{}).filter(([key])=>['symbol','security_id','report_period','adjustment','start','end'].includes(key)))});
export async function dataOptions(admin: Admin) {return required(await admin.rpc('data_detail_options'));}
export async function pageModels(admin: Admin, keys: any[]) {
  if (!keys.length)return [];
  if(Deno.env.get('DATA_DETAILS_READ_MODE')!=='v1')return decodeModels(required(await admin.rpc('data_page_models_v2',{p_keys:keys})),keys);
  const data=required(await admin.rpc('data_page_models',{p_keys:keys}));
  const stocks=[...new Set(keys.map(k=>k.security_id))].map(security_id=>({security_id}));
  const hashes=await objectHashes(admin,stocks);
  return validateModels(data.models||[],data.financial||[],data.sources||[],hashes);
}
export async function dataPage(admin: Admin,url: URL,navigation=false) {
  const {tab,view,filters:f,page}=pageQuery(url);
  if(navigation) {
    if(tab==='financial')return required(await admin.rpc('data_financial_page',{p_filters:f,p_page:page,p_navigation:true}));
    return required(await admin.rpc('data_navigation',{p_tab:tab,p_filters:f}));
  }
  if(Deno.env.get('DATA_DETAILS_READ_MODE')!=='v1') {
    const result=required(await admin.rpc('data_read_page_packet',{p_tab:tab,p_filters:f,p_page:page}));
    const {items,model_packet,...meta}=result;
    const keys=items.map((r:any)=>({security_id:r.security_id,period:r.report_period||r.fiscal_year+'-12-31'}));
    const out:any={...meta,financial:[],dividends:[],annual:[],sources:[],overview:[],models:decodeModels(model_packet,keys)};
    out[tab==='financial'?'financial':tab==='dividend'?(view==='years'?'annual':'dividends'):view==='overview'?'overview':'sources']=items;
    return out;
  }
  let result:any;
  if(tab==='financial')result=required(await admin.rpc('data_financial_page',{p_filters:f,p_page:page}));
  else if(tab==='dividend'&&view==='years') result=required(await admin.rpc('data_annual_page',{p_filters:f,p_page:page}));
  else {
    if(tab==='sources'&&view==='overview')required(await admin.rpc('data_reap'));
    const table=tab==='dividend'?'data_dividend_records':view==='overview'?'data_source_overview':'data_source_records';
    const fields=table==='data_source_records'?'id,security_id,symbol,name,category,period,source,title,document_type,announcement_date,fetched_at':'*';
    let query=admin.from(table).select(fields,{count:'exact'});
    if(f.stock)query=query.eq('security_id',f.stock);
    if(tab==='dividend') {
      query=query.eq('is_current',true);
      if(f.year)query=query.eq('fiscal_year',Number(f.year));
      if(f.year_from)query=query.gte('fiscal_year',Number(f.year_from));
      if(f.year_to)query=query.lte('fiscal_year',Number(f.year_to));
      if(f.stage)query=query.eq('event_stage',f.stage);
      if(f.status==='verified')query=query.eq('amount_status','verified').eq('total_status','verified');
      if(f.status==='candidate')query=query.or('amount_status.neq.verified,total_status.neq.verified');
      query=query.order('report_period',{ascending:false}).order('symbol').order('id');
    } else {
      if(f.category)query=query.eq('category',f.category);
      if(view==='overview') {
        if(f.status==='attention')query=query.or('error.not.is.null,consecutive_failures.gt.0,state.in.(failed,backoff,ready,paused)');
        else if(f.status)query=query.eq('state',f.status);
        query=query.order('symbol').order('category').order('security_id');
      } else {
        if(f.source)query=query.eq('source',f.source);
        if(f.start)query=query.gte('fetched_at',f.start+'T00:00:00+08:00');
        if(f.end)query=query.lt('fetched_at',new Date(Date.parse(f.end+'T00:00:00+08:00')+86400000).toISOString());
        query=query.order('fetched_at',{ascending:false}).order('id').order('category');
      }
    }
    const response=await query.range(page*50,page*50+49);required(response);
    result={items:response.data,total:response.count,page,page_size:50};
  }
  const {items,...pagination}=result;
  const out:any={...pagination,financial:[],dividends:[],annual:[],sources:[],overview:[],models:[]};
  out[tab==='financial'?'financial':tab==='dividend'?(view==='years'?'annual':'dividends'):view==='overview'?'overview':'sources']=result.items;
  if ((tab==='financial'&&view==='quarter')||(tab==='dividend'&&view==='years')) {
    const keys=[...new Map(result.items.map((r:any)=>{const period=r.report_period||r.fiscal_year+'-12-31';return [r.security_id+':'+period,{security_id:r.security_id,period}];})).values()];
    out.models=await pageModels(admin,keys);
  }
  return out;
}
async function complete(query: (offset:number)=>any) {
  const rows:any[]=[];
  for(let offset=0;;) {const page=required(await query(offset))||[];if(!page.length)return rows;rows.push(...page);offset+=page.length;}
}
export async function dataRecordDetail(admin:Admin,url:URL,kind:string) {
  const p=url.searchParams,id=p.get('id')||'',sid=p.get('security_id')||'',period=p.get('period')||'';
  if(kind==='source-record') {
    if(!uuid.test(id)||!categories.includes(p.get('category')||''))throw new FinancialQueryError('invalid_source_object');
    const item=required(await admin.from('data_source_records').select('*').eq('id',id).eq('category',p.get('category')!).maybeSingle());
    return {item:item?safeSource(item):null};
  }
  if(kind==='dividend') {
    if(!uuid.test(id))throw new FinancialQueryError('invalid_dividend_id');
    const item=required(await admin.from('data_dividend_records').select('*').eq('id',id).maybeSingle());
    if(!item)throw new FinancialQueryError('dividend_record_missing');
    const history=await complete(offset=>admin.from('data_dividend_records').select('*').eq('security_id',item.security_id).eq('plan_key',item.plan_key).order('version',{ascending:false}).order('id').range(offset,offset+499));
    const sources=await detailSources(admin,item.security_id,item.report_period);
    return {item,history,sources,models:await pageModels(admin,[{security_id:item.security_id,period:item.report_period}])};
  }
  if(!uuid.test(sid)||!/^\d{4}-\d{2}-\d{2}$/.test(period)||!Number.isFinite(Date.parse(period))||new Date(period).toISOString().slice(0,10)!==period||(kind!=='context'&&!period.endsWith('12-31')))throw new FinancialQueryError('invalid_data_query');
  const models=await pageModels(admin,[{security_id:sid,period}]);
  if(kind==='context')return {models};
  const result=required(await admin.rpc('data_annual_page',{p_filters:{stock:sid,year:period.slice(0,4)},p_page:0}));
  const financial=required(await admin.from('financial_data_records').select('*').eq('security_id',sid).eq('report_period',period).eq('metric_code','net_profit').eq('period_type','annual').eq('is_current',true));
  const dividends=await complete(offset=>admin.from('data_dividend_records').select('*').eq('security_id',sid).eq('fiscal_year',Number(period.slice(0,4))).eq('is_current',true).order('id').range(offset,offset+499));
  return {item:result.items[0],models,financial,dividends,sources:await detailSources(admin,sid,period)};
}
async function detailSources(admin:Admin,security:string,period:string) {
  return complete(offset=>admin.from('source_documents').select('source_document_id,title,source,document_type,report_period,document_url,content_hash,fetched_at,normalized_facts,evidence_scope').eq('security_id',security).eq('report_period',period).order('fetched_at',{ascending:false}).order('source_document_id').range(offset,offset+499));
}

function decodeModels(packet:any,keys:any[]) {
  if(!packet)return [];
  const models=packet.models||[];
  for(const key of keys) {
    let model=models.find((m:any)=>m.security_id===key.security_id);
    if(!model){model={security_id:key.security_id,single_rows:[],annual_rows:[],valid:{financial:false,amount:false,payout:false,market:false}};models.push(model);}
    if(model.single_rows.some((r:any)=>r.period===key.period))continue;
    const q=Number(key.period.slice(5,7))/3,year=key.period.slice(0,4);
    const cells=Object.fromEntries(financialMetrics.slice(0,6).map(metric=>[metric,{value:null,reason:metric==='roe'?'待补单季值':'待重算',inputs:metric==='roe'?[]:[
      {period:key.period,metric,period_types:[metric==='asset_liability_ratio'?'quarter_end':q===4?'annual':'year_to_date'],missing_reason:'本期缺失',unverified_reason:'待核实'},
      ...(q>1&&['revenue','net_profit','deducted_net_profit','operating_cashflow'].includes(metric)?[{period:year+'-'+['03-31','06-30','09-30'][q-2],metric,period_types:['year_to_date'],missing_reason:'缺前值',unverified_reason:'前期待核实'}]:[])]}]));
    model.single_rows.push({period:key.period,cells});
  }
  return validateModels(models,packet.financial||[],packet.sources||[],{});
}
export async function dataRevisions(admin:Admin,url:URL) {
  const ids=(url.searchParams.get('securities')||'').split(',').filter(Boolean);
  if(ids.length>50||ids.some(id=>!uuid.test(id)))throw new FinancialQueryError('invalid_data_query');
  return required(await admin.rpc('data_revisions_packet',{p_securities:ids.length?ids:null}));
}
export async function dataDetail(admin:Admin,url:URL) {
  const p=url.searchParams,kind=p.get('kind')||'',id=p.get('id'),sid=p.get('security_id'),period=p.get('period');
  if(!['financial','dividend','annual','context'].includes(kind)||(['financial','dividend'].includes(kind)?!id||!uuid.test(id):!sid||!uuid.test(sid)||!period||!/^\d{4}-\d{2}-\d{2}$/.test(period)||!Number.isFinite(Date.parse(period))||new Date(period).toISOString().slice(0,10)!==period))throw new FinancialQueryError('invalid_data_query');
  const navigation=p.get('navigation')==='true'?pageQuery(url).filters:null;
  const result=required(await admin.rpc('data_read_detail',{p_kind:kind,p_id:id||null,p_security:sid||null,p_period:period||null,p_navigation:navigation}));
  if(!result)return null;
  const {model_packet,...detail}=result;const r=detail.item;
  return {...detail,models:decodeModels(model_packet,[{security_id:r.security_id,period:r.report_period||r.fiscal_year+'-12-31'}])};
}
