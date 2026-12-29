"""Verified annual fundamentals for the stock detail snapshot."""

from collections import defaultdict
from decimal import Decimal
from statistics import median

from .dividends import _number, dividend_field_verified
from .reporting import available_documents, day

BANK_POINT_METRICS = {"core_tier1_capital_ratio", "non_performing_loan_ratio", "provision_coverage"}
POINT_METRICS = BANK_POINT_METRICS | {"asset_liability_ratio", "monetary_funds", "total_assets", "total_liabilities"}
NONFINANCIAL_METRICS = {
    "capital_expenditure", "monetary_funds", "gross_margin", "operating_cost",
    "total_assets", "total_liabilities", "statement_revenue",
}
ANNUAL_REVIEW_METRICS = NONFINANCIAL_METRICS | BANK_POINT_METRICS | {"net_interest_margin"}
ANNUAL_PERCENT = BANK_POINT_METRICS | {"net_interest_margin", "gross_margin"}
GROWTH_METRICS = ("revenue", "net_profit", "deducted_net_profit")
CAGR_METRICS = {*GROWTH_METRICS, "operating_cashflow", "capital_expenditure", "free_cashflow", "monetary_funds", "dividend_per_share"}
APPROVAL_BASES = {"shareholder_resolution", "shareholder_authorized_board"}


def _result(value=None, reason=None, sources=(), dependencies=()):
    return {"value": value, "reason": reason, "sources": list(sources),
            "review_dependencies": sorted(set(dependencies)), "review_values": ["value"]}


def _derived(value, inputs, reason=None):
    sources = {tuple(sorted(source.items())): source for cell in inputs for source in cell["sources"]}
    return _result(value, reason, sources.values(),
                   (key for cell in inputs for key in cell["review_dependencies"]))


def _source(document, **fields):
    return {**fields, "document_id": document.get("source_document_id"),
            "document_hash": document.get("content_hash"), "title": document.get("title"),
            "announcement_date": fields.get("announcement_date") or document.get("announcement_date"),
            "url": document.get("document_url")}


def _ratio(numerator, denominator, factor=100, *, growth=False):
    inputs = (numerator, denominator)
    x, y = (cell["value"] for cell in inputs)
    if x is None or y is None or y <= 0:
        return _derived(None, inputs, "基期缺失或非正" if growth else "数据缺失或分母非正")
    if not _comparable(*inputs):
        return _derived(None, inputs, "两项口径不可比")
    return _derived((x / y - int(growth)) * factor, inputs)


def _comparable(*cells):
    sources = [source for cell in cells for source in cell["sources"]]
    bases = {s["comparability_key"] for s in sources if s.get("comparability_key")}
    if len(bases) > 1 or any(s.get("revision_basis") == "not_comparable" for s in sources):
        return False
    if any(s.get("revision_basis") == "restated_comparative" for s in sources):
        return bool(bases) and all(any(s.get("comparability_key") in bases for s in cell["sources"]) for cell in cells)
    return True


def _annual_dividend(year, events, review, documents, profit, sid, cutoff):
    annual_key = f"annual:{sid}:{year}"
    plans = defaultdict(list)
    unresolved = False
    for event in events:
        period = day(event.get("report_period"))
        if not period or period.year != year or not event.get("is_current") or event.get("superseded_by_plan_key"):
            continue
        key = event.get("plan_key")
        if key:
            plans[key].append(event)
        else:
            unresolved = True

    dependencies = [annual_key, *(f"dividend:{sid}:{key}" for key in plans)]
    scope_doc = documents.get(str((review or {}).get("source_document_id")), {})
    scope = scope_doc.get("evidence_scope") or {}
    complete = bool(review and review.get("status") == "complete" and scope_doc.get("content_hash")
                    and scope_doc.get("document_url") and not str(scope_doc.get("document_type", "")).startswith("structured_")
                    and scope.get("full_year") is True
                    and (scope.get("cash_dividend_conclusion") == "zero" or
                         all(scope.get(key) is True for key in ("quarterly", "interim", "year_end", "special", "changes"))))
    explicit_zero = bool(complete and review.get("zero_confirmed") and scope.get("cash_dividend_conclusion") == "zero")
    per_share, total, amount_sources, total_sources = [], [], [], []
    all_approved, all_amounts, all_totals = True, True, True
    active = 0
    for versions in plans.values():
        # Ambiguous current rows require review, even if older versions exist in storage.
        if len(versions) != 1:
            unresolved = True
            continue
        event = versions[0]
        stage = event.get("event_stage")
        if stage in {"cancelled", "canceled"}:
            continue
        doc = documents.get(str((event.get("review_data") or {}).get("evidence_id")), {}) or documents.get(str(event.get("source_document_id")), {})
        announced = day(event.get("announcement_date")) or day(doc.get("announcement_date"))
        approval = day(event.get("approval_date"))
        ex_date = day(event.get("ex_date"))
        approved = (stage == "approved" and event.get("approval_basis") in APPROVAL_BASES
                    and approval and approval <= cutoff)
        implemented = stage == "implemented" and ex_date and ex_date <= cutoff
        if not announced or announced > cutoff or not (approved or implemented) or not doc:
            active += 1
            all_approved = False
            continue
        amount = _number(event.get("cash_dividend_per_share"))
        cash = _number(event.get("cash_dividend_total"))
        evidence = _source(doc, plan_key=event["plan_key"], event_id=event.get("dividend_event_id"),
                           event_version=event.get("version"), stage=stage,
                           report_period=str(event["report_period"]), announcement_date=event.get("announcement_date"),
                           approval_basis=event.get("approval_basis"), approval_date=event.get("approval_date"))
        amount_verified = dividend_field_verified(event, "amount")
        total_verified = dividend_field_verified(event, "total")
        stock_distribution = any(
            (_number(event.get(field)) or 0) > 0
            for field in ("bonus_shares_per_share", "transfer_shares_per_share")
        )
        if stock_distribution and amount == cash == 0 and amount_verified and total_verified:
            amount_sources.append({**evidence, "value": "0", "unit": "CNY/share"})
            total_sources.append({**evidence, "value": "0", "unit": "CNY"})
            continue

        active += 1
        if amount is not None and amount >= 0 and amount_verified:
            if amount > 0:
                per_share.append(amount)
            amount_sources.append({**evidence, "value": str(amount), "unit": "CNY/share"})
        else:
            all_amounts = False
        if cash is not None and cash >= 0 and total_verified:
            total.append(cash)
            total_sources.append({**evidence, "value": str(cash), "unit": "CNY"})
        else:
            all_totals = False

    zero = explicit_zero and not active and not unresolved
    scope_sources = [_source(scope_doc, report_period=f"{year}-12-31", review_version=review.get("version"))] if complete else []
    final_scope = complete and all_approved and not unresolved and (zero or (bool(active) and not explicit_zero))
    dps = _result(sum(per_share, Decimal(0)) if per_share or zero else None,
                  None if final_scope and (zero or all_amounts) else
                  "仅含符合条件的已核实方案" if per_share else "暂无符合条件的已核实方案",
                  amount_sources + scope_sources, dependencies)
    cash_sum = sum(total, Decimal(0))
    cash = _result(cash_sum if final_scope and (zero or (all_totals and cash_sum > 0)) else None,
                   None, total_sources + scope_sources, dependencies)
    payout = _ratio(cash, profit)
    if not final_scope:
        payout["reason"] = "全年分红方案或查全依据尚未齐备"
    elif cash["value"] is None:
        payout["reason"] = "现金分红总额尚未核实齐备"
    cash["reason"] = payout["reason"] if cash["value"] is None else None
    return dps, payout, cash


def build_annual(asset, facts, events, documents, reviews, as_of):
    cutoff = day(as_of)
    if cutoff is None:
        raise ValueError("年度计算需要明确的披露截止日")
    sid = asset["security_id"]
    template = asset.get("industry_template")
    layout = "bank" if template == "bank" else "public" if template in {"insurance", "financial"} else "nonfinancial"
    docs = {str(d["source_document_id"]): d for d in available_documents([*facts, *events], documents, cutoff)
            if d.get("source_document_id")}
    disclosed_years = set()
    for doc in docs.values():
        period = day(doc.get("report_period"))
        if period and period <= cutoff and (period.month, period.day) == (12, 31) and doc.get("document_type") == "annual_report":
            disclosed_years.add(period.year)

    indexed = defaultdict(list)
    for fact in facts:
        period = day(fact.get("report_period"))
        doc = docs.get(str((fact.get("review_data") or {}).get("evidence_id"))) or docs.get(str(fact.get("source_document_id")))
        if (not period or (period.month, period.day) != (12, 31) or period > cutoff
                or not fact.get("is_current") or not doc):
            continue
        announced = day(fact.get("announcement_date")) or day(doc["announcement_date"])
        if announced is None or announced > cutoff:
            continue
        metric = fact["metric_code"]
        kind = fact.get("period_type")
        if kind == "annual" and doc.get("document_type") in {"annual_report", "financial_report", "structured_financial_snapshot"}:
            disclosed_years.add(period.year)
        if kind == "annual" or (kind == "quarter_end" and metric in POINT_METRICS):
            indexed[period.year, metric].append((fact, doc))

    payload = {"schema_version": 1, "as_of": cutoff.isoformat(), "layout": layout, "years": [],
               "rows": {}, "comparison": {}, "statistics": {}, "status": "暂无已披露完整年报"}
    if not disclosed_years:
        return payload
    end = max(disclosed_years)
    listed = day(asset.get("listing_date"))
    start = max(end - 9, listed.year) if listed else end - 9
    if start > end:
        return payload

    def direct(year, metric):
        dependencies = [f"financial:{sid}:{year}-12-31:{metric}"]
        if metric in POINT_METRICS:
            dependencies.append(dependencies[0] + ":quarter_end")
        candidates = indexed[year, metric]
        verified = [(f, d) for f, d in candidates if f.get("verification_status") == "verified"]
        point = [(f, d) for f, d in verified if f["period_type"] == "quarter_end"]
        usable = point or verified
        if len(usable) != 1:
            reason = "存在多条已核实记录" if usable else "候选值待核实" if candidates else "未取得来源数据"
            return _result(reason=reason, dependencies=dependencies)
        fact, doc = usable[0]
        expected_unit = "percent" if metric in ANNUAL_PERCENT | {"roe", "asset_liability_ratio"} else "CNY"
        value = _number(fact.get("value"))
        if value is None or fact.get("unit") != expected_unit:
            return _result(reason="数值或单位无效", dependencies=dependencies)
        meta = fact.get("review_data") or {}
        return _result(value, sources=[_source(
            doc, fact_id=fact.get("financial_fact_id"), fact_version=fact.get("version"),
            announcement_date=fact.get("announcement_date"),
            report_period=str(fact["report_period"]), period_type=fact["period_type"],
            source_report_period=str(doc["report_period"]) if doc.get("report_period") else None,
            revision_basis=meta.get("revision_basis"), comparability_key=meta.get("comparability_key"),
            unit=expected_unit, value=str(value),
        )], dependencies=dependencies)

    years = list(range(start, end + 1))
    review_map = {int(r["fiscal_year"]): r for r in reviews}
    rows = {}
    previous = {key: direct(start - 1, key) for key in (*GROWTH_METRICS, "roe", "core_tier1_capital_ratio")}
    for year in years:
        row = {key: direct(year, key) for key in (*GROWTH_METRICS, "roe")}
        if layout == "bank":
            row.update({key: direct(year, key) for key in BANK_POINT_METRICS | {"net_interest_margin"}})
        elif layout == "nonfinancial":
            row.update({key: direct(year, key) for key in (
                "gross_margin", "asset_liability_ratio", "operating_cashflow",
                "capital_expenditure", "monetary_funds",
            )})
            cfo, capex = row["operating_cashflow"], row["capital_expenditure"]
            cfo_value, capex_value = cfo["value"], capex["value"]
            row["free_cashflow"] = _derived(
                cfo_value - capex_value if cfo_value is not None and capex_value is not None and capex_value >= 0 else None,
                (cfo, capex), "经营现金流或资本开支缺失或无效" if cfo_value is None or capex_value is None or capex_value < 0 else None,
            )
            for key in ("operating_cashflow", "free_cashflow"):
                row[key + "_to_profit"] = _ratio(row[key], row["net_profit"], 1)
            gross = row["gross_margin"]
            if gross["value"] is None and not indexed[year, "gross_margin"]:
                revenue, cost = direct(year, "statement_revenue"), direct(year, "operating_cost")
                if (revenue["value"] is not None and revenue["value"] > 0 and cost["value"] is not None
                        and revenue["sources"][0]["document_id"] == cost["sources"][0]["document_id"]):
                    row["gross_margin"] = _derived((1 - cost["value"] / revenue["value"]) * 100, (gross, revenue, cost))
                else:
                    row["gross_margin"] = _derived(None, (gross, revenue, cost), "缺少同口径营业收入或营业成本")
            ratio = row["asset_liability_ratio"]
            if ratio["value"] is None and not indexed[year, "asset_liability_ratio"]:
                assets, liabilities = direct(year, "total_assets"), direct(year, "total_liabilities")
                if (assets["value"] is not None and liabilities["value"] is not None
                        and assets["sources"][0]["document_id"] == liabilities["sources"][0]["document_id"]):
                    row["asset_liability_ratio"] = _derived(
                        _ratio(liabilities, assets)["value"], (ratio, liabilities, assets), "年末资产无效" if assets["value"] <= 0 else None)
        row["net_margin"] = _ratio(row["net_profit"], row["revenue"])
        row["deducted_to_profit"] = _ratio(row["deducted_net_profit"], row["net_profit"])
        for key in GROWTH_METRICS:
            inputs = (row[key], previous[key])
            row[key + "_yoy"] = _ratio(*inputs, growth=True) if _comparable(*inputs) else _derived(None, inputs, "两年口径不可比")
        row["dividend_per_share"], row["payout_ratio"], row["cash_dividend_total"] = _annual_dividend(
            year, events, review_map.get(year), docs, row["net_profit"], sid, cutoff)
        rows[str(year)] = row
        if year == end:
            for key in ("roe", "core_tier1_capital_ratio"):
                if key in row:
                    current, prior = row[key], previous[key]
                    valid = current["value"] is not None and prior["value"] is not None and _comparable(current, prior)
                    payload["comparison"][key] = _derived(
                        current["value"] - prior["value"] if valid else None, (current, prior),
                        None if valid else "基期缺失或不可比",
                    )
        if layout != "bank" and "free_cashflow" in row:
            row["dividend_to_fcf"] = _ratio(row["cash_dividend_total"], row["free_cashflow"])
        previous = row

    for key in rows[str(end)]:
        cells = [row[key] for row in rows.values()]
        values = [cell["value"] for cell in cells if cell["value"] is not None]
        first, last = cells[0], cells[-1]
        x, y = first["value"], last["value"]
        rate = ((y / x) ** (Decimal(1) / (end - start)) - 1) * 100 if (
            key in CAGR_METRICS and end > start and x is not None and y is not None and x > 0 and y > 0
            and _comparable(first, last)) else None
        payload["statistics"][key] = {
            "median": _derived(median(values) if values else None, cells),
            "cagr": _derived(rate, (first, last)),
        }
    payload.update(disclosed_years=sorted(y for y in disclosed_years if start <= y <= end), years=years, rows=rows, latest_year=end, status="已计算")
    for row in [*rows.values(), payload["comparison"], *payload["statistics"].values()]:
        for cell in row.values():
            if cell["value"] is not None:
                cell["value"] = float(cell["value"])
    return payload
