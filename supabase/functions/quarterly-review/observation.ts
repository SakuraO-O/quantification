import type {supabaseClients} from '../_shared/supabase.ts';
import {dispatchDataJob} from './data.ts';
import {FinancialQueryError} from './financial.ts';

type Admin = ReturnType<typeof supabaseClients>['admin'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseStockCode(value: string) {
  const input = value.trim().toLowerCase();
  const match = input.match(/^(?:(sh|sz)[.:-]?)?([0-9]{6})(?:[.:-]?(sh|sz))?$/);
  if (!match || (match[1] && match[3])) {
    throw new FinancialQueryError(/^(bj|hk)|[.](bj|hk|us)$|^[489][0-9]{5}$/.test(input)
      ? 'stock_market_unsupported' : 'stock_code_invalid');
  }
  return {code:match[2], exchange:match[1] || match[3]};
}

const confirmed = <T>(result: {data:T,error?:{message:string}|null}):T => {
  if (result.error) {
    const reason = result.error.message;
    if (/^stock_[a-z_]+$/.test(reason)) throw new FinancialQueryError(reason);
    throw new Error('data_stock_observation_failed');
  }
  return result.data;
};

export async function stockTaskList(admin:Admin) {
  return {items: confirmed(await admin.rpc('stock_task_list'))};
}

export async function identifyStock(admin:Admin, value:string) {
  const {code,exchange} = parseStockCode(value);
  const symbols = exchange ? [exchange+code] : ['sh'+code,'sz'+code];
  const rows = confirmed(await admin.from('stock_directory').select('symbol,name,industry,listing_date,fetched_at').in('symbol',symbols)) || [];
  const registered = confirmed(await admin.from('securities')
    .select('security_id,symbol,name,industry_template,listing_date').in('symbol',symbols)
    .eq('market','CN').eq('asset_type','股票').eq('is_active',true)) || [];
  const candidates = [...new Set([...rows,...registered].map(row=>row.symbol))];
  if (!candidates.length) {
    if (/^[489]/.test(code)) throw new FinancialQueryError('stock_market_unsupported');
    const boards=confirmed(await admin.from('stock_directory').select('board,fetched_at').order('fetched_at',{ascending:false}).limit(1));
    throw new FinancialQueryError(boards?.length ? 'stock_not_in_a_share_directory' : 'stock_identity_unavailable');
  }
  if (candidates.length !== 1) throw new FinancialQueryError('stock_exchange_required');
  const symbol = candidates[0];
  const record = registered.find(row=>row.symbol===symbol);
  const source = rows.find(row=>row.symbol===symbol);
  const tasks = record ? confirmed(await admin.rpc('stock_task_list',{p_symbol:symbol})) : [];
  const coverage = record ? confirmed(await admin.rpc('stock_effective_coverage',{p_security:record.security_id})) : {};
  return {stock:{...source,...record,symbol}, registered: Boolean(record), tasks, coverage};
}

export async function changeStockTask(admin:Admin, path:string, body:Record<string,unknown>, actor:string) {
  let task;
  if (path === '/observation/retry') {
    if (typeof body.task_id!=='string' || !uuid.test(body.task_id) || typeof body.step!=='string') {
      throw new FinancialQueryError('stock_invalid_request');
    }
    task = confirmed(await admin.rpc('stock_task_retry',{p_task:body.task_id,p_step:body.step}));
  } else {
    if (typeof body.symbol!=='string' || typeof body.request_id!=='string' || !uuid.test(body.request_id)
      || !['add','supplement'].includes(String(body.kind))) throw new FinancialQueryError('stock_invalid_request');
    const {exchange,code}=parseStockCode(body.symbol);
    if (!exchange) throw new FinancialQueryError('stock_exchange_required');
    task = confirmed(await admin.rpc('stock_observation_enqueue',{p_symbol:exchange+code,p_kind:body.kind,
      p_ranges:body.ranges,p_template:body.template ?? null,p_request:body.request_id,p_actor:actor}));
  }
  await dispatchDataJob(admin, {job_id:task.job_id});
  return {task_id: task.task_id};
}
