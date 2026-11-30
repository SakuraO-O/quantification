"""Published report periods and dividend reference year, independent of assessments."""
from datetime import date

REPORT_TYPES = {"annual_report", "quarterly_report", "semi_annual_report", "financial_report",
                "structured_financial_snapshot", "structured_cashflow_snapshot"}


def day(value):
    try:
        return date.fromisoformat(str(value)[:10])
    except (ValueError, TypeError):
        return None


def available_documents(facts, documents, as_of):
    cutoff = day(as_of)
    if cutoff is None:
        return []
    dated_facts = {str(f.get("source_document_id")) for f in facts
                   if f.get("is_current") and day(f.get("announcement_date"))
                   and day(f["announcement_date"]) <= cutoff}
    return [d for d in documents if (day(d.get("announcement_date")) and day(d["announcement_date"]) <= cutoff)
            or (not day(d.get("announcement_date")) and str(d.get("source_document_id")) in dated_facts)]


def reporting_metadata(facts, documents, as_of):
    cutoff = day(as_of)
    if cutoff is None:
        return {"latest_financial_report_period": None, "latest_financial_report_announcement_date": None,
                "dividend_reference_year": None, "dividend_reference_report_period": None}
    sources = {str(d.get("source_document_id")): d for d in available_documents(facts, documents, as_of)
               if d.get("document_type") in REPORT_TYPES}
    periods = {}
    annual = set()
    for d in sources.values():
        period = day(d.get("report_period"))
        if period and period <= cutoff and day(d.get("announcement_date")):
            periods[period] = max(periods.get(period, date.min), day(d["announcement_date"]))
            if period.month == 12 and period.day == 31:
                annual.add(period)
    for f in facts:
        source = sources.get(str(f.get("source_document_id")))
        period = day(f.get("report_period"))
        announced = day(f.get("announcement_date")) or day((source or {}).get("announcement_date"))
        if (source and f.get("is_current") and period and period <= cutoff
                and f.get("period_type") in {"annual", "year_to_date"}
                and announced and announced <= cutoff):
            periods[period] = max(periods.get(period, date.min), announced)
            if f.get("period_type") == "annual" and (period.month, period.day) == (12, 31):
                annual.add(period)
    latest = max(periods, default=None)
    annual_period = max(annual, default=None)
    return {"latest_financial_report_period": latest.isoformat() if latest else None,
            "latest_financial_report_announcement_date": periods[latest].isoformat() if latest else None,
            "dividend_reference_year": annual_period.year if annual_period else None,
            "dividend_reference_report_period": annual_period.isoformat() if annual_period else None}
