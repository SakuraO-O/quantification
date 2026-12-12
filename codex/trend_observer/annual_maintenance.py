"""Annual maintenance values; never used by published dividend consumers."""
from decimal import Decimal
from .dividends import _number, dividend_field_verified

COVERAGE = ('quarterly', 'interim', 'year_end', 'special', 'changes')


def annual_maintenance(year, events, documents, profit, review=None):
    docs = [d for d in documents if str(d.get('report_period', '')) == f'{year}-12-31'
            and d.get('document_url') and d.get('content_hash')
            and not str(d.get('document_type', '')).startswith('structured_')]
    coverage = [d for d in docs if (d.get('evidence_scope') or {}).get('full_year') is True
                and ((d.get('evidence_scope') or {}).get('cash_dividend_conclusion') == 'zero'
                     or all((d.get('evidence_scope') or {}).get(k) is True for k in COVERAGE))]
    explicit_zero = any((d.get('evidence_scope') or {}).get('cash_dividend_conclusion') == 'zero' for d in coverage)
    current = [e for e in events if e.get('is_current') is not False and not e.get('superseded_by_plan_key')]
    relevant = [e for e in current if str(e.get('report_period', ''))[:4] == str(year)
                and e.get('event_stage') not in ('cancelled', 'canceled')]
    plans, duplicate = {}, False
    for e in relevant:
        key = e.get('plan_key')
        if not key:
            duplicate = True
            continue
        prior = plans.get(key)
        if prior and int(prior.get('version') or 1) == int(e.get('version') or 1):
            duplicate = True
        if prior is None or int(e.get('version') or 1) > int(prior.get('version') or 1):
            plans[key] = e
    issues = {k: [] for k in ('implemented', 'approved', 'per_share', 'cash_total', 'profit', 'payout')}
    def issue(keys, e, reason):
        detail = {'plan_id': e.get('dividend_event_id'), 'plan_key': e.get('plan_key'),
                  'period': str(e.get('report_period', '')), 'reason': reason}
        for k in keys:
            if detail not in issues[k]:
                issues[k].append(detail)
    sums = {k: Decimal(0) for k in ('implemented', 'approved', 'per_share', 'cash_total')}
    valid = {k: True for k in sums}
    if duplicate:
        for k in valid:
            valid[k] = False
        issue(tuple(valid), {}, '方案标识缺失或同版本重复')
    actions = []
    for e in current:
        if e.get('event_stage') != 'implemented' or not e.get('ex_date'):
            continue
        if str(e['ex_date'])[:10] < f'{year}-01-01':
            continue
        bonus, transfer = _number(e.get('bonus_shares_per_share')), _number(e.get('transfer_shares_per_share'))
        if bonus is None or transfer is None or bonus < 0 or transfer < 0:
            actions.append((str(e['ex_date'])[:10], None))
        elif bonus + transfer:
            actions.append((str(e['ex_date'])[:10], 1 + bonus + transfer))
    all_approved = bool(plans) and not duplicate
    participants = []
    for e in plans.values():
        stage = e.get('event_stage')
        approved = stage == 'implemented' or (stage == 'approved' and e.get('approval_date')
                    and e.get('approval_basis') in ('shareholder_resolution', 'shareholder_authorized_board'))
        all_approved = all_approved and bool(approved)
        keys = ['per_share', 'cash_total'] + (['implemented'] if stage == 'implemented' else ['approved'] if approved else [])
        if stage not in ('proposal', 'approved', 'implemented'):
            for k in keys: valid[k] = False
            issue(keys, e, '方案阶段不明确')
            continue
        participants.append({'id': e.get('dividend_event_id'), 'plan_key': e.get('plan_key'), 'version': e.get('version'), 'stage': stage})
        if not approved: issue(keys, e, '方案待批准')
        amount, total = _number(e.get('cash_dividend_per_share')), _number(e.get('cash_dividend_total'))
        amount_keys = [k for k in keys if k != 'cash_total']
        if amount is None or amount < 0:
            for k in amount_keys: valid[k] = False
            issue(amount_keys, e, '每股金额缺失或无效')
        else:
            basis = str(e.get('share_basis_date') or '')[:10]
            ex = str(e.get('ex_date') or '')[:10]
            for action_day, factor in actions:
                needs = (basis and basis < action_day) or (not basis and ex and ex <= action_day)
                if factor is None or (not basis and stage != 'implemented'):
                    for k in amount_keys: valid[k] = False
                    issue(amount_keys, e, '送转股份折算依据缺失')
                    break
                if needs: amount /= factor
            for k in amount_keys: sums[k] += amount
        if total is None or total < 0:
            valid['cash_total'] = False
            issue(('cash_total', 'payout'), e, '现金分红总额缺失或无效')
        else: sums['cash_total'] += total
        if not dividend_field_verified(e, 'amount'): issue(amount_keys, e, '含待核实每股金额')
        if not dividend_field_verified(e, 'total'): issue(('cash_total', 'payout'), e, '含待核实现金总额')
    if not plans:
        all_approved = explicit_zero and not relevant
        if not all_approved:
            for k in valid: valid[k] = False
            issue(tuple(valid), {}, '尚无具体方案，不能认定全年零分红')
    scope_complete = bool(coverage) and not (explicit_zero and bool(relevant))
    if not scope_complete:
        issue(('per_share', 'cash_total', 'payout'), {}, '年度范围尚未证实完整')
    profit_value = _number((profit or {}).get('value'))
    if profit_value is None: issue(('profit', 'payout'), {}, '完整年报归母净利润缺失')
    elif profit_value <= 0: issue(('payout',), {}, '归母净利润非正')
    if profit and profit.get('verification_status') != 'verified': issue(('profit', 'payout'), {}, '含待核实年报利润')
    if not all_approved: issue(('payout',), {}, '全年方案尚未全部批准或实施')
    payout = sums['cash_total'] / profit_value * 100 if (all_approved and scope_complete and valid['cash_total'] and profit_value is not None and profit_value > 0) else None
    numeric = lambda k: float(sums[k]) if valid[k] else None
    return {'year': year, 'implemented_dividend_per_share': numeric('implemented'),
            'approved_dividend_per_share': numeric('approved'), 'last_year_dividend': numeric('per_share'),
            'cash_dividend_total': numeric('cash_total'), 'profit_value': float(profit_value) if profit_value is not None else None,
            'payout_ratio': float(payout) if payout is not None else None,
            'scope_status': 'complete' if scope_complete else 'unknown',
            'scope_evidence_ids': [d['source_document_id'] for d in coverage],
            'approval_status': 'complete' if all_approved else 'pending',
            'manual_review_status': (review or {}).get('status', 'pending'),
            'quality': issues, 'plans': participants,
            'profit_id': (profit or {}).get('financial_fact_id'), 'profit_version': (profit or {}).get('version'),
            'payout_issue': '；'.join(dict.fromkeys(i['reason'] for i in issues['payout'])) or None}
