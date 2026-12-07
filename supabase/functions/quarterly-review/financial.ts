import type { supabaseClients } from '../_shared/supabase.ts';

type Admin = ReturnType<typeof supabaseClients>['admin'];
export const financialMetrics = [
  'revenue', 'net_profit', 'deducted_net_profit', 'operating_cashflow',
  'roe', 'asset_liability_ratio', 'earnings_per_share', 'free_cashflow',
  'interest_debt_ratio', 'operating_cashflow_per_share', 'capital_ratio',
  'net_interest_margin', 'non_performing_loan_ratio', 'provision_coverage',
];
const periodTypes = ['year_to_date', 'annual', 'single_quarter', 'quarter_end', 'ttm'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export class FinancialQueryError extends Error {}

function queryParameters(url: URL) {
  const params = url.searchParams;
  const security = params.get('security_id');
  const year = params.get('year');
  const metric = params.get('metric');
  const period = params.get('period_type');
  const status = params.get('verification_status');
  const history = params.get('include_history');
  const page = params.get('page') ?? '0';
  if ((security && !uuid.test(security)) || (year && (!/^\d{4}$/.test(year) || Number(year) < 1))
    || (metric && !financialMetrics.includes(metric))
    || (period && !periodTypes.includes(period))
    || (status && !['candidate', 'verified'].includes(status))
    || (history !== null && !['true', 'false'].includes(history))
    || !/^\d+$/.test(page) || !Number.isSafeInteger(Number(page)) || Number(page) > Math.floor(Number.MAX_SAFE_INTEGER / 50) - 1) {
    throw new FinancialQueryError('invalid_financial_query');
  }
  return {security, year, metric, period, status, history: history === 'true', page: Number(page)};
}

export async function financialRecords(admin: Admin, url: URL) {
  const filters = queryParameters(url);
  let query = admin.from('financial_data_records').select('*', {count: 'exact'});
  if (filters.security) query = query.eq('security_id', filters.security);
  if (filters.year) query = query.eq('report_year', Number(filters.year));
  if (filters.metric) query = query.eq('metric_code', filters.metric);
  if (filters.period) query = query.eq('period_type', filters.period);
  if (filters.status) query = query.eq('verification_status', filters.status);
  if (!filters.history) query = query.eq('is_current', true);
  const pageSize = 50;
  const result = await query.order('report_period', {ascending: false})
    .order('symbol').order('metric_order').order('version', {ascending: false})
    .order('id').range(filters.page * pageSize, filters.page * pageSize + pageSize - 1);
  if (result.error) throw new Error('financial_records_failed');
  return {items: result.data, total: result.count, page: filters.page, page_size: pageSize};
}

export async function financialFilters(admin: Admin) {
  const stocks = new Map<string, {security_id: string; symbol: string; name: string}>();
  const years = new Set<number>();
  for (let offset = 0; ; offset += 500) {
    const result = await admin.from('financial_data_records')
      .select('id,security_id,symbol,name,report_year')
      .order('id').range(offset, offset + 499);
    if (result.error) throw new Error('financial_filters_failed');
    const rows = result.data ?? [];
    for (const row of rows) {
      stocks.set(row.security_id, {security_id: row.security_id, symbol: row.symbol, name: row.name});
      years.add(row.report_year);
    }
    if (rows.length < 500) break;
  }
  return {
    stocks: [...stocks.values()].sort((a, b) => a.symbol.localeCompare(b.symbol)),
    years: [...years].sort((a, b) => b - a),
    metrics: financialMetrics,
  };
}


export async function financialDetail(admin: Admin, id: string) {
  if (!uuid.test(id)) throw new FinancialQueryError('invalid_financial_id');
  const record = await admin.from('financial_data_records').select('*').eq('id', id).maybeSingle();
  if (record.error) throw new Error('financial_detail_failed');
  if (!record.data) return null;
  const item = record.data;
  const history: Array<Record<string, unknown>> = [];
  const sources: Array<Record<string, unknown>> = [];
  for (let offset = 0; ; offset += 500) {
    const result = await admin.from('financial_data_records').select('*')
      .eq('security_id', item.security_id).eq('report_period', item.report_period)
      .eq('metric_code', item.metric_code).eq('period_type', item.period_type)
      .order('version', {ascending: false}).order('id').range(offset, offset + 499);
    if (result.error) throw new Error('financial_history_failed');
    const rows = result.data ?? [];
    history.push(...rows);
    if (rows.length < 500) break;
  }
  for (let offset = 0; ; offset += 500) {
    const result = await admin.from('source_documents')
      .select('source_document_id,title,source,document_type,report_period,document_url,content_hash,fetched_at,normalized_facts')
      .eq('security_id', item.security_id).eq('report_period', item.report_period)
      .order('fetched_at', {ascending: false}).order('source_document_id').range(offset, offset + 499);
    if (result.error) throw new Error('financial_sources_failed');
    const rows = result.data ?? [];
    sources.push(...rows);
    if (rows.length < 500) break;
  }
  return {item, history, sources};
}
