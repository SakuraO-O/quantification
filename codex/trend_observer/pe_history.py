"""Calendar-window PE ranks. Legacy US monthly paths are intentionally excluded."""
from bisect import bisect_left
from functools import lru_cache
import numpy as np
import pandas as pd


@lru_cache(maxsize=16)
def exchange_sessions(market, start, end):
    import exchange_calendars as calendars
    name = {"CN": "XSHG", "HK": "XHKG"}[market]
    calendar = calendars.get_calendar(name, start=start, end=end)
    return calendar.sessions.tz_localize(None)


def calculate_pe_history(frame, market, *, sessions=None, suspended_dates=()):
    dates = pd.DatetimeIndex(frame["date"])
    if not len(dates):
        return [], []
    # Caller-supplied exclusions must come from verified full-day evidence.
    excluded = set(pd.to_datetime(suspended_dates))
    try:
        if sessions is None:
            sessions = exchange_sessions(market, str((dates[0] - pd.DateOffset(years=1)).date()), str(dates[-1].date()))
        sessions = pd.DatetimeIndex(sessions).difference(pd.DatetimeIndex(list(excluded)))
    except (ValueError, KeyError, ImportError) as exc:
        return [np.nan] * len(dates), [{"status": "unknown", "reason": "交易日历不可用", "detail": str(exc)} for _ in dates]
    values = pd.to_numeric(frame["pe"], errors="coerce").to_numpy(dtype=float)
    finite = np.isfinite(values) & dates.isin(sessions)
    valid_dates = dates[finite]
    valid_values = values[finite]
    available = set(valid_dates)
    basis_by_date = dict(zip(dates, frame.get("pe_comparison_basis", pd.Series("", index=frame.index))))
    previous_basis = None
    # Track the last break as it becomes known, without future observations.
    segment_by_date, run, segment = {}, 0, dates[0]
    for day in sessions:
        if day < dates[0]:
            continue
        if day in available:
            basis = basis_by_date.get(day, "")
            if previous_basis is not None and basis != previous_basis:
                segment = day
            previous_basis = basis
            run = 0
        else:
            run += 1
            if run > 10:
                segment = day + pd.Timedelta(days=1)
        segment_by_date[day] = segment
    ranks, metadata = [], []
    for position, day in enumerate(dates):
        cutoff = day - pd.DateOffset(years=10)
        segment = segment_by_date.get(day, day)
        start_bound = max(cutoff, segment)
        left = bisect_left(valid_dates, start_bound)
        right = valid_dates.searchsorted(day, side="right")
        sample = valid_values[left:right]
        first = valid_dates[left] if right > left else None
        one_year = day - pd.DateOffset(years=1)
        anniversary_session = sessions[sessions >= one_year]
        anniversary = anniversary_session[0] if len(anniversary_session) else day
        ten_year_sessions = sessions[sessions >= cutoff]
        ten_year_first = ten_year_sessions[0] if len(ten_year_sessions) else day
        # A calendar truncated to the available history cannot prove ten years.
        full = first is not None and dates[0] <= cutoff and first <= ten_year_first and segment <= cutoff
        reason = None
        if not finite[position]:
            reason = "当日PE缺失"
        elif first is None or first > anniversary or sessions[0] > one_year:
            reason = "有效PE历史数据不足1年"
        elif len(sample) < 240:
            reason = "有效PE样本不足240个"
        rank = np.nan if reason else float(((sample < values[position]).sum() + .5 * (sample == values[position]).sum()) / len(sample) * 100)
        info = {"start": str(first.date()) if first is not None else None, "end": str(valid_dates[right - 1].date()) if right > left else None, "as_of": str(day.date()),
                "sample_count": len(sample), "frequency": "daily", "algorithm": "calendar-midrank-v1",
                "status": "insufficient" if reason else "full" if full else "partial", "reason": reason,
                "break_start": str(segment.date()) if segment > dates[0] else None,
                "calendar": {"CN":"XSHG", "HK":"XHKG"}.get(market)}
        ranks.append(rank)
        metadata.append(info)
    return ranks, metadata
