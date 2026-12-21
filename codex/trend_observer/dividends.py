"""Dividend yield and prior report-year aggregation."""

from datetime import date
from decimal import Decimal

import numpy as np
import pandas as pd


def _number(value):
    try:
        value = Decimal(str(value))
        return value if value.is_finite() else None
    except (ValueError, ArithmeticError):
        return None


def dividend_field_verified(event: dict, field: str) -> bool:
    key = 'amount_status' if field == 'amount' else 'total_status'
    recorded = (event.get('review_data') or {}).get(key) or event.get(key)
    return recorded == 'verified' if recorded is not None else event.get('verification_status') == 'verified'


def calculate_dividend_yield(dividend, close):
    if pd.isna(dividend) or pd.isna(close) or close <= 0:
        return np.nan
    return round(dividend / close * 100, 2)


def annual_dividend_summary(events: list[dict], trade_date: str | date, close, *, fiscal_year: int | None = None) -> dict:
    """Prior report-year dividends approved by the market date, counted once per plan."""
    day = date.fromisoformat(str(trade_date)[:10])
    result = {"dividend_fiscal_year": fiscal_year, "last_year_dividend": None,
              "dividend_yield": None, "dividend_yield_status": "数据不足",
              "dividend_yield_issue": "年报参考年度未找到已实施或已批准的分红",
              "implemented_dividend_per_share": None, "approved_dividend_per_share": None,
              "implemented_dividend_status": "待核对", "approved_dividend_status": "待核对"}
    if fiscal_year is None:
        result["dividend_yield_issue"] = "尚无可用完整年报，分红参考年度待核对"
        return result
    market_date = day.isoformat()
    current_plan_dates = {
        event["plan_key"]: str(event.get("announcement_date") or event.get("approval_date")
                               or event.get("ex_date") or "")[:10]
        for event in events
        if event.get("plan_key") and event.get("is_current") is not False
        and not event.get("superseded_by_plan_key")
    }
    # An inactive version only matters when replaying the same plan before
    # its current version was announced.
    events = [
        event for event in events
        if not event.get("superseded_by_plan_key")
        and (event.get("is_current") is not False
             or current_plan_dates.get(event.get("plan_key"), "") > market_date)
    ]
    reviewed_periods = {str(event.get("report_period")) for event in events
                        if str(event.get("report_period", ""))[:4] == str(fiscal_year)
                        and dividend_field_verified(event, "amount") and event.get("plan_key")
                        and event.get("is_current") is not False}
    ambiguous = any(str(event.get("report_period")) in reviewed_periods
                    and not dividend_field_verified(event, "amount")
                    and event.get("is_current") is not False for event in events)
    if ambiguous:
        result["dividend_yield_issue"] = "同一报告期候选与已核验方案关联待核对"
        return result
    # A reviewed stock action changes share count; cash-only factors must not
    # be used to translate per-share dividends to the quote-date share basis.
    actions = {}
    action_versions = {}
    for event in events:
        key = event.get("plan_key") or event.get("announcement_id")
        effective = str(event.get("announcement_date") or event.get("ex_date") or "")[:10]
        if effective > market_date:
            continue
        prior = action_versions.get(key)
        if prior is None or int(event.get("version") or 1) > int(prior.get("version") or 1):
            action_versions[key] = event
    for event in action_versions.values():
        ex = str(event.get("ex_date") or "")[:10]
        if event.get("event_stage") != "implemented" or not ex or ex > market_date:
            continue
        bonus, transfer = event.get("bonus_shares_per_share"), event.get("transfer_shares_per_share")
        if bonus is None or transfer is None:
            # Unknown actions can affect dividends from the reference year onward.
            if ex >= f"{fiscal_year}-01-01":
                result["dividend_yield_issue"] = "送转股比例待核对"
                return result
            continue
        bonus, transfer = _number(bonus), _number(transfer)
        if bonus is None or transfer is None or bonus < 0 or transfer < 0:
            result["dividend_yield_issue"] = "送转股比例无效"
            return result
        ratio = bonus + transfer
        if ratio and ex >= f"{fiscal_year}-01-01":
            if not dividend_field_verified(event, "amount"):
                result["dividend_yield_issue"] = "送转股事实尚未核验"
                return result
            key = event.get("plan_key") or event.get("announcement_id")
            if not key or key in actions:
                result["dividend_yield_issue"] = "送转股方案重复或标识缺失"
                return result
            actions[key] = (ex, 1 + ratio)
    eligible = {}
    for event in events:
        period = event.get("report_period")
        if not period or date.fromisoformat(str(period)[:10]).year != fiscal_year:
            continue
        stage = event.get("event_stage")
        if stage not in ("implemented", "approved"):
            continue
        approval = event.get("approval_date")
        ex_date = event.get("ex_date")
        implemented = stage == "implemented" and ex_date and str(ex_date)[:10] <= day.isoformat()
        approved = (approval and str(approval)[:10] <= day.isoformat()
                    and dividend_field_verified(event, "amount")
                    and event.get("approval_basis") in ("shareholder_resolution", "shareholder_authorized_board"))
        if not implemented and not approved:
            continue
        identity = event.get("plan_key") or event.get("announcement_id")
        if not identity:
            result["dividend_yield_issue"] = "分红方案标识缺失"
            return result
        effective = str(event.get("announcement_date") or approval or ex_date or "")[:10]
        if effective > market_date:
            continue
        eligible.setdefault(identity, []).append((int(event.get("version") or 1), event, bool(implemented)))
    plans = {}
    for identity, versions in eligible.items():
        version = max(item[0] for item in versions)
        effective_versions = [item for item in versions if item[0] == version]
        if len(effective_versions) != 1:
            result["dividend_yield_issue"] = "分红方案版本重复"
            return result
        _, event, implemented = effective_versions[0]
        ex_date = event.get("ex_date")
        if not dividend_field_verified(event, "amount"):
            result["dividend_yield_issue"] = "分红方案尚未核验"
            return result
        amount = event.get("cash_dividend_per_share")
        if _number(amount) is None or _number(amount) < 0:
            result["dividend_yield_issue"] = "分红金额缺失或无效"
            return result
        amount = Decimal(str(amount))
        # Implemented cash amounts are quoted per share immediately before their
        # own ex-date; approved plans need an explicit basis when actions exist.
        basis = str(event.get("share_basis_date") or "")[:10]
        if basis:
            try:
                if date.fromisoformat(basis) > day:
                    raise ValueError("future share basis")
            except ValueError:
                result["dividend_yield_issue"] = "每股基准日期无效或晚于行情日"
                return result
        if actions and not basis and not implemented:
            result["dividend_yield_issue"] = "待实施方案的每股基准日期待核对"
            return result
        for action_date, multiplier in actions.values():
            if (basis and basis < action_date) or (not basis and ex_date and str(ex_date)[:10] <= action_date):
                amount /= multiplier
        plans[identity] = (version, amount, bool(implemented))
    if not plans:
        relevant = [e for e in events if str(e.get("report_period", ""))[:4] == str(fiscal_year)
                    and e.get("is_current") is not False
                    and str(e.get("announcement_date") or e.get("approval_date") or e.get("ex_date") or "9999")[:10] <= day.isoformat()]
        undated = any(str(e.get("report_period", ""))[:4] == str(fiscal_year) and e.get("is_current") is not False
                      and not (e.get("announcement_date") or e.get("approval_date") or e.get("ex_date")) for e in events)
        if not relevant and not undated:
            result.update(implemented_dividend_status="暂无记录", approved_dividend_status="暂无记录")
        elif relevant and all(e.get("event_stage") == "proposal" and dividend_field_verified(e, "amount") for e in relevant):
            result.update(implemented_dividend_status="暂无记录", approved_dividend_status="方案待批准")
        return result
    implemented = sum((item[1] for item in plans.values() if item[2]), Decimal(0))
    approved = sum((item[1] for item in plans.values() if not item[2]), Decimal(0))
    total = implemented + approved
    proposed = any(e.get("event_stage") == "proposal" and e.get("is_current") is not False
                   and str(e.get("report_period", ""))[:4] == str(fiscal_year)
                   and str(e.get("announcement_date") or "9999")[:10] <= day.isoformat() for e in events)
    result.update(implemented_dividend_status="已核验" if any(p[2] for p in plans.values()) else "暂无记录",
                  approved_dividend_status="已核验" if any(not p[2] for p in plans.values()) else "方案待批准" if proposed else "暂无记录")
    valid_close = _number(close) is not None and _number(close) > 0
    result.update(last_year_dividend=float(total), dividend_yield=calculate_dividend_yield(float(total), close) if valid_close else None,
                  implemented_dividend_per_share=float(implemented), approved_dividend_per_share=float(approved),
                  dividend_yield_status="已计算" if valid_close else "数据不足", dividend_yield_issue=None if valid_close else "当日收盘价缺失或无效")
    return result


def reviewed_annual_dividend_summary(events, complete_year, annual, trade_date, close, fiscal_year):
    """Apply the shared complete-year gate after the existing share-basis aggregation."""
    result = annual_dividend_summary(events, trade_date, close, fiscal_year=fiscal_year)
    complete = bool(complete_year
                    and annual.get('per_share') is not None and annual.get('status') == '已核验')
    result['dividend_scope_status'] = '全年已核验' if complete else '年度待确认'
    if not complete:
        reason = ('分红方案待批准' if annual.get('status') == '方案待批准' else
                  '分红方案或每股金额待核对' if annual.get('status') == '待核对' else '全年分红事项待确认')
        result.update(last_year_dividend=None, dividend_yield=None, dividend_yield_status='数据不足',
                      dividend_yield_issue=result.get('dividend_yield_issue') or reason)
        if result.get('implemented_dividend_per_share') is not None or result.get('approved_dividend_per_share') is not None:
            result['dividend_detail_issue'] = '已核验部分，' + reason
    elif annual.get('per_share') == 0:
        result.update(last_year_dividend=0, implemented_dividend_per_share=0, approved_dividend_per_share=0,
                      implemented_dividend_status='暂无记录', approved_dividend_status='暂无记录',
                      dividend_detail_issue='全年已确认无现金分红')
        valid = _number(close)
        result.update(dividend_yield=0 if valid is not None and valid > 0 else None,
                      dividend_yield_status='已计算' if valid is not None and valid > 0 else '数据不足',
                      dividend_yield_issue=None if valid is not None and valid > 0 else '当日收盘价缺失或无效')
    return result
