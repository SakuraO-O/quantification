import type {supabaseClients} from '../_shared/supabase.ts';
import {FinancialQueryError} from './financial.ts';
type Admin = ReturnType<typeof supabaseClients>['admin'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const categories = ['financial', 'dividend', 'market'];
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
  const state = models.map(model => {
    const actual = hashes[model.security_id] || {};
    const matches = (source: Record<string,any> | undefined) => {
      if (!source?.fact_id) return false;
      const row = financial.find(f => f.id === source.fact_id);
      const document = sources.find(s => s.id === row?.source_document_id && s.category === 'financial');
      return Boolean(row?.is_current && row.verification_status === 'verified' && row.version === source.fact_version
        && String(row.value) === String(source.value) && row.unit === source.unit
        && (row.revision_basis || null) === (source.revision_basis || null)
        && row.source_document_id === source.document_id && (row.content_hash || null) === (source.document_hash || null)
        && (!source.period_proof || (document?.associated_data || []).some((proof: any) => stable(proof) === stable(source.period_proof))));
    };
    model.single_rows = (model.single_rows || []).map((row: Record<string,any>) => ({...row,
      cells: Object.fromEntries(Object.entries(row.cells).map(([key,value]) => {
        const cell = value as Record<string,any>;
        const current = Boolean(cell.source && matches(cell.source) && (!cell.minus_source || matches(cell.minus_source)));
        if (model.input_hashes?.financial !== actual.financial && !current) {
          let reason = key === 'roe' ? cell.reason || '待补单季值' : '待重算';
          for (const input of cell.inputs || []) {
            const candidates = financial.filter(f => f.security_id === model.security_id && f.is_current
              && f.report_period === input.period && f.metric_code === input.metric
              && (input.period_types ? input.period_types.includes(f.period_type) : f.period_type !== 'single_quarter'));
            const fact = candidates.find(f => f.period_type === 'quarter_end') || candidates[0];
            if (!fact || fact.value == null) {reason = input.missing_reason;break;}
            if (fact.verification_status !== 'verified') {reason = input.unverified_reason;break;}
          }
          return [key,{...cell,value:null,reason,current:false}];
        }
        return [key,{...cell,current}];
      }))}));
    return {...model, valid: Object.fromEntries(['financial','amount','payout','market'].map(key => [key, Boolean(model.input_hashes?.[key] && model.input_hashes[key] === actual[key])]))};
  });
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
  return {jobs};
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
  const result = await admin.rpc('data_market_records',{p_security:security || null,p_start:start || null,p_end:end || null,p_page:Number(page),p_source:p.get('source') || null});
  if (result.error) throw new Error('data_market_failed');
  return result.data;
}
