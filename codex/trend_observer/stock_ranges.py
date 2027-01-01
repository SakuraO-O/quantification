"""Range selection for explicit stock backfills."""

from datetime import date

import pandas as pd


def price_start(end: date, years: int, listing_date: str | None = None) -> date:
    start = (pd.Timestamp(end) - pd.DateOffset(years=years)).date()
    return max(start, date.fromisoformat(listing_date)) if listing_date else start


def report_dates(frame, column):
    if column not in frame.columns:
        raise ValueError(f"来源缺少日期字段：{column}")
    return pd.to_datetime(frame[column], errors="coerce")


def finance_scope(finance, cashflow, statements, years, as_of, listing_date=None):
    periods = report_dates(finance, "REPORT_DATE")
    valid = periods[periods <= pd.Timestamp(as_of)]
    if valid.empty:
        raise ValueError("来源未返回有效财报日期")
    annual = valid[(valid.dt.month == 12) & (valid.dt.day == 31)]
    if years is None or annual.empty:
        start = pd.Timestamp(listing_date) if listing_date else valid.min()
    else:
        start = pd.Timestamp(year=annual.max().year - years + 1, month=1, day=1)
        if listing_date:
            start = max(start, pd.Timestamp(listing_date))
    # Include one earlier year for year-on-year comparisons and starting balances.
    dependency_start = max(start - pd.DateOffset(years=1), pd.Timestamp(listing_date)) if listing_date else start - pd.DateOffset(years=1)

    def retain(frame):
        if frame is None or frame.empty:
            return frame
        dates = report_dates(frame, "REPORT_DATE")
        return frame.loc[dates.between(dependency_start, pd.Timestamp(as_of))].copy()

    covered = sorted({p.date().isoformat() for p in valid[valid >= start]})
    annual_years = {p.year for p in annual[annual >= start]}
    missing_years = sorted(set(range(start.year, annual.max().year + 1)) - annual_years) if not annual.empty else []
    coverage = {"start": start.date().isoformat(), "periods": covered,
                "missing_annual_years": missing_years, "dependency_start": dependency_start.date().isoformat()}
    return retain(finance), retain(cashflow), {key: retain(frame) for key, frame in statements.items()}, coverage


def dividend_scope(frame, years, as_of):
    periods = report_dates(frame, "报告期")
    events = report_dates(frame, "除权除息日")
    if periods.isna().any():
        raise ValueError("分红来源存在无法确定报告期的记录")
    if years is None:
        selected = frame
        report_start = event_start = None
    else:
        report_start = date(as_of.year - years, 1, 1)
        event_start = price_start(as_of, years)
        selected = frame.loc[(periods >= pd.Timestamp(report_start)) | (events >= pd.Timestamp(event_start))].copy()
    valid_periods = sorted({p.date().isoformat() for p in periods.loc[selected.index]})
    valid_events = sorted({p.date().isoformat() for p in events.loc[selected.index].dropna()})
    return selected, {"report_start": report_start, "event_start": event_start,
                      "periods": valid_periods, "event_dates": valid_events, "annual_coverage_confirmed": False}
