"""Market data fetching and source routing."""

import time
from datetime import datetime, timedelta
from io import StringIO
from urllib.parse import quote

import numpy as np
import pandas as pd
import requests

from .config import HTTP_TIMEOUT, MARKET_TIMEZONE, MIN_HISTORY_ROWS, TENCENT_LOOKBACK_DAYS, TENCENT_LOOKBACK_ROWS
from .freshness import completed_history, history_is_current


def make_session():
    session = requests.Session()
    session.trust_env = True
    session.headers.update(
        {
            "User-Agent": (
                "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
                "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"
            ),
            "Referer": "https://www.csindex.com.cn/",
            "Accept": "application/json,text/plain,*/*",
        }
    )
    return session


def normalize_frame(rows):
    frame = pd.DataFrame(rows)
    if frame.empty:
        return pd.DataFrame(columns=["date", "open", "high", "low", "close", "volume", "pe"])
    frame["date"] = pd.to_datetime(frame["date"])
    for column in ["open", "high", "low", "close", "volume", "pe"]:
        if column not in frame:
            frame[column] = np.nan
        frame[column] = pd.to_numeric(frame[column], errors="coerce")
    frame = frame.dropna(subset=["date", "high", "low", "close"])
    return frame[["date", "open", "high", "low", "close", "volume", "pe"]].sort_values("date").drop_duplicates("date").reset_index(drop=True)


def trading_weekdays_only(frame):
    """Remove Saturday/Sunday rows returned by an upstream market endpoint.

    Chinese public index endpoints can occasionally return repeated Friday
    closes for calendar weekends. They are not market observations and must
    not enter moving-average, trend, or valuation-percentile calculations.
    Public-holiday handling remains in the database market calendar layer.
    """

    if frame.empty:
        return frame
    return frame.loc[frame["date"].dt.weekday < 5].reset_index(drop=True)


def with_source(frame, provider):
    frame.attrs["source_provider"] = provider
    return frame


def array_value(values, index):
    if not values or index >= len(values):
        return np.nan
    return values[index]


def parse_market_number(value):
    if value in (None, "", "--"):
        return np.nan
    return str(value).replace(",", "").replace("$", "")


def _start_date(start_date, default_days):
    if start_date is None:
        return datetime.now(MARKET_TIMEZONE).date() - timedelta(days=default_days)
    return pd.Timestamp(start_date).date()


def fetch_tencent(session, symbol, start_date=None):
    url = "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get"
    today = datetime.now(MARKET_TIMEZONE).date()
    start = _start_date(start_date, TENCENT_LOOKBACK_DAYS)
    def page(end):
        params = {"param": f"{symbol},day,{start:%Y-%m-%d},{end:%Y-%m-%d},{TENCENT_LOOKBACK_ROWS},qfq"}
        response = session.get(url, params=params, timeout=HTTP_TIMEOUT)
        response.raise_for_status()
        payload = response.json()
        if payload.get("code") not in (None, 0):
            raise ValueError(f"腾讯前复权行情返回错误: {payload.get('code')}")
        return payload.get("data", {}).get(symbol, {})

    symbol_data = page(today)
    adjusted_rows = symbol_data.get("qfqday") or []
    raw_rows = adjusted_rows or symbol_data.get("day") or []
    if adjusted_rows and start_date is None:
        # The fqkline endpoint caps a response at roughly 640 sessions even
        # when its requested row limit is larger. Page backwards with overlap
        # and reject differently rebased qfq windows rather than mixing them.
        by_date = {row[0]: row for row in adjusted_rows}
        for _ in range(6):
            first = pd.Timestamp(min(by_date)).date()
            if first <= start:
                break
            older = page(first + timedelta(days=35)).get("qfqday") or []
            overlap = [row for row in older if row[0] in by_date]
            if not overlap:
                raise ValueError("腾讯前复权历史分页缺少重叠交易日")
            for row in overlap:
                current = by_date[row[0]]
                if abs(float(row[2]) - float(current[2])) > max(.005, abs(float(current[2])) * .0001):
                    raise ValueError("腾讯前复权历史分页口径不一致")
            new_rows = [row for row in older if row[0] < first.isoformat()]
            if not new_rows:
                break  # Already at the first trading day of this security.
            by_date.update((row[0], row) for row in new_rows)
        raw_rows = [by_date[day] for day in sorted(by_date)]
    rows = [
        {
            "date": row[0],
            "open": row[1],
            "close": row[2],
            "high": row[3],
            "low": row[4],
            "volume": row[5] if len(row) > 5 else np.nan,
            "pe": np.nan,
        }
        for row in raw_rows
    ]
    frame = normalize_frame(rows)
    frame.attrs["adjustment_method"] = "qfq" if adjusted_rows else "raw"
    return frame


def fetch_tencent_unadjusted_stock(session, symbol, start_date=None):
    """Independent unadjusted daily closes from Tencent's raw kline path."""

    today = datetime.now(MARKET_TIMEZONE).date()
    start = _start_date(start_date, TENCENT_LOOKBACK_DAYS)
    response = session.get(
        "https://web.ifzq.gtimg.cn/appstock/app/kline/kline",
        params={"param": f"{symbol},day,{start:%Y-%m-%d},{today:%Y-%m-%d},{TENCENT_LOOKBACK_ROWS}"},
        timeout=HTTP_TIMEOUT,
    )
    response.raise_for_status()
    payload = response.json()
    if payload.get("code") not in (None, 0):
        raise ValueError(f"腾讯未复权行情返回错误: {payload.get('code')}")
    raw_rows = payload.get("data", {}).get(symbol, {}).get("day") or []
    frame = normalize_frame([
        {"date": row[0], "open": row[1], "close": row[2], "high": row[3], "low": row[4],
         "volume": row[5] if len(row) > 5 else np.nan, "pe": np.nan}
        for row in raw_rows
    ])
    frame.attrs.update({"adjustment_method": "raw", "source_provider": "tencent"})
    return frame


def eastmoney_secid(symbol):
    code = symbol[2:] if symbol[:2] in {"sh", "sz"} else symbol
    if symbol.startswith("sh"):
        return f"1.{code}"
    if symbol.startswith("sz"):
        return f"0.{code}"
    raise ValueError(f"东方财富暂不支持该代码: {symbol}")


def fetch_eastmoney_stock(session, symbol, start_date=None, *, adjustment="1"):
    url = "https://push2his.eastmoney.com/api/qt/stock/kline/get"
    today = datetime.now(MARKET_TIMEZONE).date()
    start = _start_date(start_date, TENCENT_LOOKBACK_DAYS)
    params = {
        "secid": eastmoney_secid(symbol),
        "klt": "101",
        "fqt": adjustment,
        "beg": start.strftime("%Y%m%d"),
        "end": today.strftime("%Y%m%d"),
        "lmt": TENCENT_LOOKBACK_ROWS,
        "fields1": "f1,f2,f3,f4,f5,f6",
        "fields2": "f51,f52,f53,f54,f55,f56",
    }
    response = session.get(url, params=params, timeout=HTTP_TIMEOUT)
    response.raise_for_status()
    payload = response.json()
    raw_rows = payload.get("data", {}).get("klines") or []
    rows = []
    for raw in raw_rows:
        parts = raw.split(",")
        if len(parts) < 6:
            continue
        rows.append(
            {
                "date": parts[0],
                "open": parts[1],
                "close": parts[2],
                "high": parts[3],
                "low": parts[4],
                "volume": parts[5],
                "pe": np.nan,
            }
        )
    frame = normalize_frame(rows)
    frame.attrs["adjustment_method"] = "qfq" if adjustment == "1" else "raw"
    return frame


def fetch_unadjusted_stock_history(session, symbol, start_date=None):
    """Independent raw-price series; never derive dividends from qfq closes."""
    eastmoney_error = "来源未返回行情"
    try:
        result = fetch_eastmoney_stock(session, symbol, start_date, adjustment="0")
        if not result.empty:
            return with_source(result, "eastmoney")
    except Exception as exc:
        eastmoney_error = f"{type(exc).__name__}: {exc}"
    try:
        result = fetch_tencent_unadjusted_stock(session, symbol, start_date)
    except Exception as exc:
        raise ValueError(f"未复权行情双源失败：东方财富 {eastmoney_error}；腾讯 {type(exc).__name__}: {exc}") from exc
    if result.empty:
        raise ValueError(f"未复权行情双源失败：东方财富 {eastmoney_error}；腾讯来源未返回行情")
    return result


def fetch_eastmoney_global_index(session, symbol, start_date=None):
    url = "https://push2his.eastmoney.com/api/qt/stock/kline/get"
    today = datetime.now(MARKET_TIMEZONE).date()
    start = _start_date(start_date, TENCENT_LOOKBACK_DAYS)
    params = {
        "secid": symbol,
        "klt": "101",
        "fqt": "0",
        "beg": start.strftime("%Y%m%d"),
        "end": today.strftime("%Y%m%d"),
        "lmt": TENCENT_LOOKBACK_ROWS,
        "fields1": "f1,f2,f3,f4,f5,f6",
        "fields2": "f51,f52,f53,f54,f55,f56",
    }
    last_error = None
    for attempt in range(3):
        try:
            response = session.get(url, params=params, headers={"Referer": "https://quote.eastmoney.com/"}, timeout=HTTP_TIMEOUT)
            response.raise_for_status()
            payload = response.json()
            raw_rows = (payload.get("data") or {}).get("klines") or []
            if not raw_rows:
                raise ValueError(f"东方财富全球指数未返回行情: {symbol}")
            break
        except Exception as exc:
            last_error = exc
            if attempt == 2:
                raise last_error
            time.sleep(0.8 * (attempt + 1))
    rows = []
    for raw in raw_rows:
        parts = raw.split(",")
        if len(parts) < 6:
            continue
        rows.append(
            {
                "date": parts[0],
                "open": parts[1],
                "close": parts[2],
                "high": parts[3],
                "low": parts[4],
                "volume": parts[5],
                "pe": np.nan,
            }
        )
    return normalize_frame(rows)


def fetch_yahoo_index(session, symbol, start_date=None):
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{quote(symbol, safe='')}"
    today = datetime.now(MARKET_TIMEZONE)
    start = _start_date(start_date, TENCENT_LOOKBACK_DAYS)
    params = {
        "period1": int(datetime.combine(start, datetime.min.time(), tzinfo=MARKET_TIMEZONE).timestamp()),
        "period2": int(today.timestamp()),
        "interval": "1d",
        "events": "history",
    }
    last_error = None
    for attempt in range(3):
        try:
            response = session.get(url, params=params, headers={"Referer": "https://finance.yahoo.com/"}, timeout=HTTP_TIMEOUT)
            response.raise_for_status()
            payload = response.json()
            chart = payload.get("chart") or {}
            error = chart.get("error")
            if error:
                raise ValueError(f"Yahoo Finance 返回异常: {error}")
            results = chart.get("result") or []
            if not results:
                raise ValueError(f"Yahoo Finance 未返回行情: {symbol}")
            result = results[0]
            timestamps = result.get("timestamp") or []
            quote_data = ((result.get("indicators") or {}).get("quote") or [{}])[0]
            if not timestamps:
                raise ValueError(f"Yahoo Finance 未返回行情: {symbol}")
            break
        except Exception as exc:
            last_error = exc
            if attempt == 2:
                raise last_error
            time.sleep(0.8 * (attempt + 1))
    rows = []
    for index, timestamp in enumerate(timestamps):
        rows.append(
            {
                "date": datetime.fromtimestamp(timestamp, MARKET_TIMEZONE).strftime("%Y-%m-%d"),
                "open": array_value(quote_data.get("open"), index),
                "close": array_value(quote_data.get("close"), index),
                "high": array_value(quote_data.get("high"), index),
                "low": array_value(quote_data.get("low"), index),
                "volume": array_value(quote_data.get("volume"), index),
                "pe": np.nan,
            }
        )
    return normalize_frame(rows)


def fetch_fred_close_series(session, series_id, start_date=None):
    """Fetch a public daily close series from FRED as a resilient last-resort source.

    FRED's SP500 series contains closing prices rather than OHLCV.  For trend
    calculations a close is sufficient, so the close is mirrored into the OHLC
    fields and the record remains explicitly labelled as ``fred`` downstream.
    """
    url = "https://fred.stlouisfed.org/graph/fredgraph.csv"
    last_error = None
    for attempt in range(3):
        try:
            response = session.get(url, params={"id": series_id}, timeout=HTTP_TIMEOUT)
            response.raise_for_status()
            raw = pd.read_csv(StringIO(response.text))
            if "observation_date" not in raw or series_id not in raw:
                raise ValueError(f"FRED 返回格式异常: {series_id}")
            raw = raw.rename(columns={"observation_date": "date", series_id: "close"})
            raw["close"] = pd.to_numeric(raw["close"], errors="coerce")
            raw = raw.dropna(subset=["close"])
            if start_date is not None:
                raw = raw[pd.to_datetime(raw["date"]) >= pd.Timestamp(start_date)]
            if raw.empty:
                raise ValueError(f"FRED 未返回行情: {series_id}")
            rows = [
                {"date": row.date, "open": row.close, "high": row.close, "low": row.close,
                 "close": row.close, "volume": np.nan, "pe": np.nan}
                for row in raw.itertuples(index=False)
            ]
            return normalize_frame(rows)
        except Exception as exc:
            last_error = exc
            if attempt == 2:
                raise last_error
            time.sleep(0.8 * (attempt + 1))


def fetch_nasdaq_index(session, symbol, start_date=None):
    url = f"https://api.nasdaq.com/api/quote/{symbol}/historical"
    today = datetime.now(MARKET_TIMEZONE).date()
    start = _start_date(start_date, TENCENT_LOOKBACK_DAYS)
    params = {
        "assetclass": "index",
        "fromdate": start.isoformat(),
        "todate": today.isoformat(),
        "limit": TENCENT_LOOKBACK_ROWS,
    }
    headers = {
        "Accept": "application/json, text/plain, */*",
        "Origin": "https://www.nasdaq.com",
        "Referer": f"https://www.nasdaq.com/market-activity/index/{symbol.lower()}/historical",
    }
    last_error = None
    for attempt in range(3):
        try:
            response = session.get(url, params=params, headers=headers, timeout=HTTP_TIMEOUT)
            response.raise_for_status()
            payload = response.json()
            status = payload.get("status") or {}
            if status.get("rCode") not in (None, 200):
                raise ValueError(f"Nasdaq 返回异常: {status}")
            rows = (((payload.get("data") or {}).get("tradesTable") or {}).get("rows")) or []
            if not rows:
                raise ValueError(f"Nasdaq 未返回行情: {symbol}")
            break
        except Exception as exc:
            last_error = exc
            if attempt == 2:
                raise last_error
            time.sleep(0.8 * (attempt + 1))
    return normalize_frame(
        [
            {
                "date": datetime.strptime(row.get("date"), "%m/%d/%Y").strftime("%Y-%m-%d"),
                "open": parse_market_number(row.get("open")),
                "close": parse_market_number(row.get("close")),
                "high": parse_market_number(row.get("high")),
                "low": parse_market_number(row.get("low")),
                "volume": parse_market_number(row.get("volume")),
                "pe": np.nan,
            }
            for row in rows
        ]
    )


def fetch_global_index(session, asset, start_date=None, expected_date=None):
    errors = []
    candidates = [
        ("东方财富全球指数", "eastmoney", fetch_eastmoney_global_index, asset.get("eastmoney_symbol")),
        ("Nasdaq", "nasdaq", fetch_nasdaq_index, asset.get("nasdaq_symbol")),
        ("Yahoo Finance", "yahoo", fetch_yahoo_index, asset.get("yahoo_symbol")),
        ("FRED", "fred", fetch_fred_close_series, asset.get("fred_series")),
    ]
    for label, provider, fetcher, symbol in candidates:
        if not symbol:
            continue
        try:
            history = completed_history(fetcher(session, symbol, start_date=start_date), expected_date)
            if history_is_current(history, expected_date) and (start_date is not None or len(history) >= MIN_HISTORY_ROWS):
                result = with_source(history, provider)
                result.attrs["source_diagnostics"] = errors.copy()
                return result
            latest = None if history.empty else history['date'].max().date()
            errors.append(f"{label} 返回 {len(history)} 个交易日，最新 {latest}，应有 {expected_date}")
        except Exception as exc:
            errors.append(f"{label}: {exc}")
    raise ValueError(f"全球指数行情获取失败: {'; '.join(errors)}")


def fetch_csindex(session, symbol, start_date=None):
    url = "https://www.csindex.com.cn/csindex-home/perf/index-perf"
    today = datetime.now(MARKET_TIMEZONE).date()
    start = _start_date(start_date, 365 * 11)
    params = {"indexCode": symbol, "startDate": start.strftime("%Y%m%d"), "endDate": today.strftime("%Y%m%d")}
    last_error = None
    for attempt in range(3):
        try:
            response = session.get(url, params=params, timeout=HTTP_TIMEOUT)
            response.raise_for_status()
            payload = response.json()
            if str(payload.get("code")) != "200":
                raise ValueError(f"中证指数官网返回异常: {payload}")
            rows = payload.get("data") or []
            if not rows:
                raise ValueError(f"中证指数官网未返回行情: {symbol}")
            break
        except Exception as exc:
            last_error = exc
            if attempt == 2:
                raise last_error
            time.sleep(0.8 * (attempt + 1))
    return trading_weekdays_only(normalize_frame(
        [
            {
                "date": row.get("tradeDate"),
                "open": row.get("open"),
                "high": row.get("high"),
                "low": row.get("low"),
                "close": row.get("close"),
                "volume": row.get("tradingVol", np.nan),
                "pe": row.get("peg", np.nan),
            }
            for row in rows
        ]
    ))


def fetch_cnindex(session, symbol, start_date=None):
    url = "https://hq.cnindex.com.cn/market/market/getIndexDailyData"
    response = session.get(url, params={"indexCode": symbol}, timeout=HTTP_TIMEOUT)
    response.raise_for_status()
    payload = response.json()
    if payload.get("code") != 200:
        raise ValueError(f"国证指数官网返回异常: {payload}")
    data = payload.get("data") or {}
    column_index = {name: index for index, name in enumerate(data.get("item") or [])}
    required = {"timestamp", "open", "close", "high", "low"}
    if not required.issubset(column_index):
        raise ValueError(f"国证指数官网返回字段缺失: {symbol}")
    rows = []
    for row in data.get("data") or []:
        rows.append(
            {
                "date": datetime.fromtimestamp(row[column_index["timestamp"]] / 1000, MARKET_TIMEZONE).strftime("%Y-%m-%d"),
                "open": row[column_index["open"]],
                "close": row[column_index["close"]],
                "high": row[column_index["high"]],
                "low": row[column_index["low"]],
                "volume": row[column_index["volume"]] if "volume" in column_index else np.nan,
                "pe": np.nan,
            }
        )
    frame = normalize_frame(rows)
    if start_date is not None:
        frame = frame[frame["date"] >= pd.Timestamp(start_date)].reset_index(drop=True)
    return frame


def fetch_history(session, asset, start_date=None, expected_date=None, *, allow_older=False):
    provider = asset["provider"]
    if provider == "tencent" and asset["asset_type"] == "股票":
        errors = []
        fallback = None
        for source, fetcher in [("eastmoney", fetch_eastmoney_stock), ("tencent", fetch_tencent)]:
            try:
                history = completed_history(fetcher(session, asset["symbol"], start_date=start_date), expected_date)
                if history_is_current(history, expected_date) and (start_date is not None or len(history) >= MIN_HISTORY_ROWS):
                    result = with_source(history, source)
                    result.attrs["source_diagnostics"] = errors
                    return result
                if allow_older and not history.empty and (fallback is None or history["date"].max() > fallback["date"].max()):
                    fallback = with_source(history, source)
                latest = None if history.empty else history['date'].max().date()
                errors.append(f"{source}: 最新 {latest}，应有 {expected_date}，行数 {len(history)}")
            except Exception as exc:
                errors.append(f"{source}: {exc}")
        if fallback is not None:
            fallback.attrs["source_diagnostics"] = errors
            return fallback
        raise ValueError("股票行情未达到完整性要求: " + "; ".join(errors))
    if provider == "tencent":
        return with_source(fetch_tencent(session, asset["symbol"], start_date=start_date), "tencent")
    if provider == "csindex":
        return with_source(fetch_csindex(session, asset["symbol"], start_date=start_date), "csindex")
    if provider == "cnindex":
        return with_source(fetch_cnindex(session, asset["symbol"], start_date=start_date), "cnindex")
    if provider == "global_index":
        return fetch_global_index(session, asset, start_date=start_date, expected_date=expected_date)
    raise ValueError(f"不支持的数据源: {provider}")
