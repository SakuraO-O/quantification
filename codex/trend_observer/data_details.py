"""Data-maintenance read models and leased, single-object source execution."""
from __future__ import annotations

from datetime import datetime, timezone, date
from decimal import Decimal
import json
import os

from .assets import active_assets, security_id
from .quarterly import build_quarterly, _dividend_year, _decimal, _source, METRICS
from .annual_maintenance import annual_maintenance
from .dividends import reviewed_annual_dividend_summary
from .ingestion import CALCULATION_VERSION

DATA_VERSION = 'data-details-v2'


def period_evidence(fact, documents):
    document = documents.get(str(fact.get('source_document_id')), {})
    return next((row for row in document.get('normalized_facts', [])
                 if row.get('metric_code') == fact.get('metric_code')
                 and row.get('period_type') == fact.get('period_type')
                 and str(row.get('report_period')) == str(fact.get('report_period'))), {})


def independent_roe(fact, documents):
    evidence = period_evidence(fact, documents)
    period = str(fact.get('report_period', ''))
    q = (int(period[5:7]) - 1) // 3 + 1 if len(period) == 10 else 0
    starts = {1: '01-01', 2: '04-01', 3: '07-01', 4: '10-01'}
    return bool(q and evidence.get('period_start') == period[:4] + '-' + starts[q]
                and evidence.get('period_end') == period and evidence.get('annualized') is False
                and evidence.get('roe_method') == 'weighted'
                and evidence.get('unit') == 'percent'
                and _decimal(evidence.get('value')) is not None
                and _decimal(evidence.get('value')) == _decimal(fact.get('value'))
                and evidence.get('revision_basis') in ('original_report', 'latest_available')
                and evidence.get('revision_basis') == (fact.get('review_data') or {}).get('revision_basis'))


def build_detail_model(facts, events, documents, reviews, prices, signals, valuations=(), valuation_sources=()):
    current = [row for row in facts if row.get('is_current')]
    docs = {str(row['source_document_id']): row for row in documents}
    quarterly = build_quarterly(current, events, documents, reviews)
    single_rows = []
    for year in sorted({int(str(f['report_period'])[:4]) for f in current}):
        yi = quarterly.get('years', []).index(year) if year in quarterly.get('years', []) else None
        for q, suffix in enumerate(('03-31', '06-30', '09-30', '12-31'), 1):
            period = f'{year}-{suffix}'
            if not any(str(row['report_period']) == period for row in current):
                continue
            cells = {}
            for metric in METRICS:
                series = quarterly.get('metrics', {}).get(metric)
                cell = dict(series['years'][yi]['quarters'][q - 1]) if series and yi is not None else {'value':None, 'reason':'本期缺失'}
                if metric == 'roe':
                    roe = next((row for row in current if str(row['report_period']) == period
                                and row['metric_code'] == 'roe' and row['period_type'] == 'single_quarter'), None)
                    if roe is None and q == 1:
                        roe = next((row for row in current if str(row['report_period']) == period
                                    and row['metric_code'] == 'roe' and row['period_type'] == 'year_to_date'), None)
                    cell = {'value': None, 'reason': '待补单季值'}
                    if roe and independent_roe(roe, docs):
                        cell = {'value': roe.get('value') if roe.get('verification_status') == 'verified' else None,
                                'reason': None if roe.get('verification_status') == 'verified' else '待核实',
                                'source': {**_source(roe, docs), 'period_proof': period_evidence(roe, docs)}}
                if metric != 'roe':
                    cell['inputs'] = [{'period': period, 'metric': metric,
                                       'missing_reason': '本期缺失', 'unverified_reason': '待核实',
                                       'period_types': ['quarter_end'] if metric == 'asset_liability_ratio' else ['annual' if q == 4 else 'year_to_date']}]
                    if metric in ('revenue', 'net_profit', 'deducted_net_profit', 'operating_cashflow') and q > 1:
                        previous = f'{year}-' + ('03-31', '06-30', '09-30')[q - 2]
                        cell['inputs'].append({'period': previous, 'metric': metric,
                                               'missing_reason': '缺前值', 'unverified_reason': '前期待核实', 'period_types':['year_to_date']})
                if metric != 'roe':
                    for descriptor in cell['inputs']:
                        candidates = [f for f in current if str(f['report_period']) == descriptor['period']
                                      and f['metric_code'] == metric and f['period_type'] in descriptor['period_types']]
                        input_fact = next((f for f in candidates if f['period_type'] == 'quarter_end'), candidates[0] if candidates else None)
                        if not input_fact or _decimal(input_fact.get('value')) is None:
                            cell.update(value=None, reason=descriptor['missing_reason']);break
                        if input_fact.get('verification_status') != 'verified':
                            cell.update(value=None, reason=descriptor['unverified_reason']);break
                cells[metric] = cell
            single_rows.append({'period': period, 'year': year, 'quarter': q, 'cells': cells})
    review_map = {int(row['fiscal_year']): row for row in reviews}
    years = sorted(set(review_map) | {int(row['fiscal_year']) for row in events}
                   | {int(str(row['report_period'])[:4]) for row in current if row.get('period_type') == 'annual'}, reverse=True)
    latest = max(prices, key=lambda row: str(row['trade_date']), default={})
    quote_day = str(latest['trade_date']) if latest.get('trade_date') else None
    close = latest.get('raw_close')
    annual_rows = []
    for year in years:
        profit = next((row for row in current if str(row['report_period']) == f'{year}-12-31'
                       and row['metric_code'] == 'net_profit' and row['period_type'] == 'annual'), None)
        verified_profit = _decimal(profit.get('value')) if profit and profit.get('verification_status') == 'verified' else None
        legacy_annual = _dividend_year(year, events, review_map.get(year), verified_profit)
        review = review_map.get(year) or {}
        legacy = reviewed_annual_dividend_summary(events, review.get('status') == 'complete' and bool(review.get('source_document_id')),
                                                 legacy_annual, quote_day or str(datetime.now(timezone.utc).date()), close, year)
        maintenance = annual_maintenance(year, events, documents, profit, review)
        annual_rows.append({'year': year, **legacy, 'payout_ratio': legacy_annual.get('payout_ratio'),
                            'payout_issue': legacy_annual.get('payout_issue'),
                            'profit_id': profit.get('financial_fact_id') if profit else None,
                            'profit_value': profit.get('value') if profit else None,
                            'profit_version': profit.get('version') if profit else None,
                            'quote_day': quote_day, 'close': close,
                            'maintenance': {**maintenance, 'quote_day': quote_day, 'close': close}})
    from .valuation_sources import stock_valuation_at
    signal_map = {str(row['trade_date']): row for row in signals}
    market = []
    for price in prices:
        signal = signal_map.get(str(price['trade_date']), {})
        current_signal = signal.get('calculation_version') == CALCULATION_VERSION
        market.append({**price, 'signal': signal if current_signal else {},
                       'signal_reason': None if current_signal else '待重算',
                       'valuation': stock_valuation_at(valuations, str(price['trade_date']), valuation_sources)})
    return {'single_rows': single_rows, 'annual_rows': annual_rows, 'market': market, 'market_calculation_version': 'market-valuation-v1'}


def refresh_model(store, sid):
    v2 = os.environ.get('DATA_DETAILS_WRITE_MODE', 'v2') != 'v1'
    inputs = store.rpc('data_detail_inputs_v2' if v2 else 'data_detail_inputs', {'p_security': sid})
    before = inputs['input_hash']
    facts, events, docs, reviews, prices, signals = (inputs[key] for key in ('facts','events','documents','reviews','prices','signals'))
    payload = build_detail_model(facts, events, docs, reviews, prices, signals, inputs.get("valuations", []), inputs.get("valuation_sources", []))
    args = {'p_security': sid, 'p_hash': before, 'p_payload': payload, 'p_version': DATA_VERSION}
    if v2:
        if inputs.get('input_revisions') is None:
            raise RuntimeError('数据读取协议尚未初始化')
        args['p_revisions'] = inputs['input_revisions']
    saved = store.rpc('data_store_result_v2' if v2 else 'data_store_result', args)
    if not saved:
        raise RuntimeError('计算期间输入发生变化，请重试')
    return payload


def execute_job(store, job):
    from .fundamental_sources import FundamentalSynchronizer, FundamentalSource, _stock_code, _market_suffix, _source_timeout, SOURCE_TIMEOUT_SECONDS
    from .ingestion import MarketSynchronizer
    from .assets import configured_assets
    if job['category'] == 'observation':
        from .stock_tasks import execute_stock_task
        return execute_stock_task(store, job)
    sid = job['security_id']
    asset = next((row for row in configured_assets(store, include_initializing=True)
                  if security_id(row['symbol'], row['market']) == sid), None)
    previous = getattr(store, 'data_job_context', None)
    store.data_job_context = (job['job_id'], job['lease_token'])
    before_hash = None
    try:
        before_hash = store.rpc('data_input_hash', {'p_security': sid})
        if job['operation'] != 'calculate' and asset is None:
            raise RuntimeError('股票尚未配置实际来源适配器')
        if job['operation'] == 'calculate':
            refresh_model(store, sid)
            result = {'status': 'succeeded', 'message': '计算已按当前输入完成'}
        elif job['operation'] == 'check':
            source = FundamentalSource.public()
            code = _stock_code(asset)
            with _source_timeout(SOURCE_TIMEOUT_SECONDS):
                if job['category'] == 'financial':
                    source.finance(f'{code}.{_market_suffix(asset)}')
                elif job['category'] == 'dividend':
                    source.dividends(code)
                else:
                    from .data_sources import fetch_history, make_session
                    with make_session() as session:
                        frame = fetch_history(session, asset)
                        from .valuation_sources import fetch_valuation_batch
                        day = str(frame['date'].max().date())
                        fetch_valuation_batch(asset, session=session, start_date=day, end_date=day)
            result = {'status': 'succeeded', 'message': '来源连接恢复，尚未重新获取并入库'}
        elif job['category'] == 'market':
            outcome = MarketSynchronizer(store).sync_asset(asset, retry=True)
            if 'valuation' in asset.get('enabled', ('valuation',)):
                valuation = MarketSynchronizer(store).sync_stock_valuations(asset)
            else:
                from .ingestion import SyncResult
                valuation = SyncResult(asset['symbol'], 'valuation', 'skipped', message='未启用估值更新')
            refresh_model(store, sid)
            result = {'status': ('failed' if outcome.status == 'failed' and valuation.status == 'failed' else 'partial') if outcome.status == 'failed' or valuation.status in ('partial','failed') else outcome.status, 'rows_received': outcome.rows_received,
                      'rows_changed': outcome.rows_changed, 'first_affected_date': outcome.first_affected_date,
                      'message': '；'.join(filter(None, (outcome.message, valuation.message)))}
            result['valuation_status'] = valuation.status
            result['valuation_rows_received'] = valuation.rows_received
            result['valuation_rows_changed'] = valuation.rows_changed
            if result['status'] in ('partial','failed'):
                result['error'] = result['message']
            latest = store.select('market_daily', select='ingestion_source_record_id,raw_close_source_record_id', filters={'security_id': f'eq.{sid}'}, order='trade_date.desc', limit=1)
            result['source_ids'] = [value for value in (latest[0].get('ingestion_source_record_id'),latest[0].get('raw_close_source_record_id')) if value] if latest else []
            valuation_rows = store.select('valuation_daily', select='ingestion_source_record_id', filters={'security_id': f'eq.{sid}'}, order='trade_date.desc', limit=2)
            result['source_ids'] += [row['ingestion_source_record_id'] for row in valuation_rows if row.get('ingestion_source_record_id')]
        else:
            sync = FundamentalSynchronizer(store)
            if asset.get('dynamic_observation'):
                # Refresh the latest reports and calculation dependencies.
                # Older windows are extended through explicit stock tasks.
                from datetime import datetime
                from .config import MARKET_TIMEZONE
                current = store.last_completed_trading_date("CN", datetime.now(MARKET_TIMEZONE))
                outcome = sync.sync_category(asset, job['category'], scope=(1, current))
            else:
                outcome = sync.sync_category(asset, job['category'])
            refresh_model(store, sid)
            result = outcome
    except Exception as exc:
        message = f'{type(exc).__name__}: {exc}'[:1500]
        partial = False
        try:
            partial = job['operation'] == 'fetch' and before_hash is not None and store.rpc('data_input_hash', {'p_security': sid}) != before_hash
        except Exception:
            message += '；入库结果暂无法确认，请查看任务和已保存记录'
        result = {'status': 'partial' if partial else 'failed', 'error': ('部分数据已入库；' if partial else '') + message,
                  'configuration_error': '尚未配置' in message,
                  'account_error': any(word in message.lower() for word in ('unauthorized', 'forbidden', '登录失效', '授权过期', '401', '403'))}
    finally:
        store.data_job_context = previous
    return store.rpc('data_finish', {'p_job': job['job_id'], 'p_lease': job['lease_token'], 'p_result': result})


def drain_jobs(store, job_id=None, limit=5):
    for _ in range(limit):
        job = store.rpc('data_claim', {'p_job': job_id})
        if not job:
            break
        execute_job(store, job)
        if job_id:
            break


def scheduled_source(store, asset, category, trigger_type="schedule"):
    from .ingestion import SyncResult
    sid = security_id(asset['symbol'], asset['market'])
    queued = store.rpc('data_enqueue', {'p_security': sid, 'p_category': category, 'p_operation': 'fetch', 'p_trigger': trigger_type})
    job = store.rpc('data_claim', {'p_job': queued['job_id']})
    if not job:
        return SyncResult(asset['symbol'], f'{category}:{asset["symbol"]}', 'skipped', message='同对象任务已受理或尚未到重试时间')
    execute_job(store, job)
    completed = store.select('data_jobs', filters={'job_id': f'eq.{job["job_id"]}'}, limit=1)[0]
    result = completed.get('result') or {}
    return SyncResult(asset['symbol'], f'{category}:{asset["symbol"]}',
                      'failed' if completed['state'] in ('partial','expired','failed') else completed['state'],
                      rows_received=result.get('rows_received', 0), rows_changed=result.get('rows_changed', 0),
                      first_affected_date=result.get('first_affected_date'), message=result.get('error') or result.get('message') or '')


def project_saved_model(store, sid):
    """Initialize one matching saved result. No source fetch, enqueue or recalculation."""
    inputs = store.rpc('data_detail_inputs_v2', {'p_security': sid})
    records = store.select('data_detail_results', select='input_hash,payload,calculation_version', filters={'security_id': f'eq.{sid}'}, limit=1)
    if not records or inputs.get('input_revisions') is None or records[0]['input_hash'] != inputs['input_hash']:
        return False
    row = records[0]
    return store.rpc('data_store_result_v2', {'p_security':sid,'p_hash':inputs['input_hash'],'p_payload':row['payload'],
                                            'p_version':row['calculation_version'],'p_revisions':inputs['input_revisions']})
