"""Independent, source-scoped index valuation adapters.

The adapters return normalized observations only.  HTML/JSON responses are
parsed in memory and deliberately never persisted.  A source failure is an
asset-level condition: callers can keep the previous valuation observations
and continue publishing price/trend data.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
import time
import math
import re

from .data_sources import make_session, fetch_csindex
from .market_valuation import NASDAQ_PE_URL, SP500_PE_URL, fetch_text, parse_number, parse_worldperatio


CNI_QUERY_DAY_URL = "https://www.cnindex.com.cn/index/queryDay"
CNI_INDEX_LIST_URL = "https://www.cnindex.com.cn/index/indexList"
CNI_CHANNEL_CODES = {"sz399006": "100", "980092": "204"}


@dataclass(frozen=True)
class ValuationBatch:
    source: str
    source_url: str
    methodology: str
    observations: list[dict]


def index_pe_comparison_basis(source, methodology):
    """Normalize known labels for one source field; keep raw receipt remarks."""
    if source == "csindex" and methodology in {"provider_reported", "official_rolling_pe_daily"}:
        return "csindex:peg_daily"
    if source == "wind_manual" and (methodology == "wind_index_pe_ttm_manual_import" or re.fullmatch(
            r"Wind daily index valuation; generic headers crosschecked \d{4}-\d{2}-\d{2}", str(methodology))):
        return "wind_manual:index_pe_ttm_daily"
    return f"{source}:{methodology}"


def valuation_source_name(asset: dict) -> str | None:
    """Return the configured source identifier without making a request."""

    if asset.get("asset_type") == "股票" and asset.get("market") == "CN":
        return "eastmoney"
    if asset.get("asset_type") != "指数":
        return None
    if asset.get("provider") == "csindex":
        return "csindex"
    if asset.get("symbol") in {"sz399006", "980092", "hkHSTECH", "hkHSI"}:
        return "wind_manual"
    if asset.get("symbol") == "NDX100":
        return "worldperatio"
    if asset.get("symbol") == "SPX":
        return "worldperatio"
    return None


def fetch_csindex_pe(session, asset: dict) -> ValuationBatch:
    """Official daily rolling PE, independently requested by valuation sync.

    Reuse transport/normalization, not the market persistence path. Request the
    full supported history so a previously absent valuation adapter backfills
    its gap. Invalid/missing observations are never filled forward.
    """
    frame = fetch_csindex(session, asset["symbol"])
    observations = [
        {"trade_date": row.date.date().isoformat(), "value": float(row.pe)}
        for row in frame.itertuples(index=False)
        if math.isfinite(float(row.pe)) and float(row.pe) > 0
    ]
    if not observations:
        raise ValueError(f"中证未返回有效滚动PE: {asset['symbol']}")
    return ValuationBatch("csindex", "https://www.csindex.com.cn/csindex-home/perf/index-perf",
                          "official_rolling_pe_daily", observations)


def parse_cnindex_index_list(payload: dict, symbol: str) -> dict:
    """Read the published date and rolling PE from CNI's public JSON API."""

    timestamp = payload.get("query_day")
    if not isinstance(timestamp, (int, float)):
        raise ValueError("国证指数接口缺少公布日期")
    rows = (payload.get("index_list") or {}).get("data", {}).get("rows") or []
    canonical_symbol = symbol.removeprefix("sz")
    row = next((item for item in rows if str(item.get("indexcode") or "") == canonical_symbol), None)
    if row is None:
        raise ValueError(f"国证指数接口未找到 {symbol}")
    value = parse_number(row.get("peDynamic"))
    if value is None or value <= 0:
        raise ValueError(f"国证指数接口未公布 {symbol} 的有效PE(滚动)")
    trade_date = datetime.fromtimestamp(float(timestamp) / 1000, tz=timezone.utc).date().isoformat()
    return {"trade_date": trade_date, "value": value}


def fetch_json(session, url: str, *, params: dict | None = None) -> dict:
    """Read a small public JSON payload with bounded retry for transient CDN errors."""

    last_error = None
    for attempt in range(3):
        try:
            response = session.get(url, params=params, timeout=(5, 20))
            response.raise_for_status()
            payload = response.json()
            if not isinstance(payload, dict):
                raise ValueError("估值来源返回的 JSON 不是对象")
            return payload
        except Exception as exc:
            last_error = exc
            if attempt < 2:
                time.sleep(0.8 * (attempt + 1))
    raise ValueError(f"估值接口请求失败: {last_error}")


def fetch_cnindex_current_pe(session, asset: dict) -> ValuationBatch:
    channel_code = CNI_CHANNEL_CODES[asset["symbol"]]
    query_day = fetch_json(session, CNI_QUERY_DAY_URL)
    index_list = fetch_json(session, CNI_INDEX_LIST_URL, params={"channelCode": channel_code, "rows": 100, "pageNum": 1})
    observation = parse_cnindex_index_list(
        {"query_day": query_day.get("data"), "index_list": index_list},
        asset["symbol"],
    )
    return ValuationBatch(
        source="cnindex",
        source_url=CNI_INDEX_LIST_URL,
        methodology="official_rolling_pe_current",
        observations=[observation],
    )


def fetch_nasdaq_100_pe(session, _asset: dict) -> ValuationBatch:
    parsed = parse_worldperatio(fetch_text(session, NASDAQ_PE_URL))
    return ValuationBatch(
        source="worldperatio",
        source_url=NASDAQ_PE_URL,
        methodology="estimated_pe_monthly_10y",
        observations=[{"trade_date": point["date"], "value": point["value"]} for point in parsed["history"]],
    )


def fetch_sp500_pe(session, _asset: dict) -> ValuationBatch:
    parsed = parse_worldperatio(
        fetch_text(session, SP500_PE_URL), index_name="标普500", index_pattern=r"S\s*&\s*P\s*500",
    )
    return ValuationBatch(
        source="worldperatio",
        source_url=SP500_PE_URL,
        methodology="estimated_pe_monthly_10y",
        observations=[{"trade_date": point["date"], "value": point["value"]} for point in parsed["history"]],
    )


def fetch_valuation_batch(asset: dict, *, session=None, start_date=None, end_date=None) -> ValuationBatch | None:
    """Return a supported source batch, or ``None`` when no safe free source exists.

    We intentionally leave HSI empty for now: a current value without
    compatible history must not be turned into a made-up percentile.
    """

    source = valuation_source_name(asset)
    if source is None:
        return None
    owned_session = session is None
    session = session or make_session()
    try:
        if source == "eastmoney":
            return fetch_eastmoney_stock_valuations(session, asset, start_date, end_date)
        if source == "csindex":
            return fetch_csindex_pe(session, asset)
        if source == "cnindex":
            return fetch_cnindex_current_pe(session, asset)
        if source == "worldperatio":
            return fetch_nasdaq_100_pe(session, asset) if asset["symbol"] == "NDX100" else fetch_sp500_pe(session, asset)
        return None
    finally:
        if owned_session:
            session.close()


EASTMONEY_VALUE_URL = "https://datacenter-web.eastmoney.com/api/data/v1/get"
STOCK_METHODS = {"pe": "PE_TTM", "pb": "PB_MRQ", "market_cap": "TOTAL_MARKET_CAP"}


def source_number(value):
    """Source precision and legitimate zero/negative values are retained."""
    if isinstance(value, bool) or value is None or str(value).strip() in ("", "-", "--", "null"):
        return None
    try:
        number = float(value)
        return number if math.isfinite(number) else None
    except (ValueError, TypeError):
        return None


def stock_value(kind, value):
    """Market cap is source-reported CNY, not a price/share-count estimate."""
    number = source_number(value)
    return None if kind == "market_cap" and (number is None or number <= 0) else number


def fetch_eastmoney_stock_valuations(session, asset, start_date, end_date):
    from datetime import date
    code = asset["symbol"][-6:]
    end_date = str(end_date or date.today())
    if not start_date:
        raise ValueError("股票估值必须指定检查起点")
    observations, seen = [], set()
    page, pages = 1, 1
    while page <= pages:
        payload = fetch_json(session, EASTMONEY_VALUE_URL, params={
            "reportName": "RPT_VALUEANALYSIS_DET", "columns": "ALL",
            "sortColumns": "TRADE_DATE", "sortTypes": "-1", "pageSize": 300,
            "pageNumber": page, "source": "WEB", "client": "WEB",
            "filter": f'(SECURITY_CODE="{code}")(TRADE_DATE>=\'{start_date}\')(TRADE_DATE<=\'{end_date}\')',
        })
        result = payload.get("result")
        if payload.get("success") is False or not isinstance(result, dict):
            raise ValueError("东方财富估值接口未返回成功结果")
        pages = int(result.get("pages") or 0)
        records = result.get("data")
        if pages < 1 or pages > 1000 or not isinstance(records, list) or not records:
            raise ValueError("东方财富估值分页为空或无效")
        for row in records:
            day = str(row.get("TRADE_DATE") or "")[:10]
            date.fromisoformat(day)
            if str(row.get("SECURITY_CODE")) != code or not str(start_date) <= day <= end_date:
                raise ValueError("东方财富估值证券或日期与请求不符")
            if day in seen:
                raise ValueError("东方财富估值出现重复交易日")
            seen.add(day)
            for kind, field in STOCK_METHODS.items():
                value = stock_value(kind, row.get(field))
                observation = {"trade_date": day, "valuation_type": kind, "value": value,
                               "raw_field": field, "issue": None if value is not None else f"东方财富{field}未返回有效数值"}
                if kind == "market_cap":
                    observation["unit"] = "CNY"
                observations.append(observation)
        page += 1
    return ValuationBatch("eastmoney", EASTMONEY_VALUE_URL, "eastmoney_PE_TTM_PB_MRQ_TOTAL_MARKET_CAP_daily",
                          sorted(observations, key=lambda row: (row["trade_date"], row["valuation_type"])))


def stock_valuation_at(rows, quote_date, source_records=()):
    """Same-day values only; older facts remain visible as dated evidence."""
    records = {str(r.get("ingestion_source_record_id")): r for r in source_records}
    result = {}
    for kind, field in STOCK_METHODS.items():
        candidates = [r for r in rows if r.get("valuation_type") == kind
                      and str(r.get("trade_date")) <= str(quote_date)]
        row = max(candidates, key=lambda r: str(r["trade_date"]), default={})
        lineage = records.get(str(row.get("ingestion_source_record_id")), {})
        compatible = row.get("source") == "eastmoney" and row.get("methodology") == field
        same_day = str(row.get("trade_date")) == str(quote_date)
        value = stock_value(kind, row.get("value")) if compatible and same_day else None
        issue = None if value is not None else (row.get("issue") if same_day and compatible else None)
        if not issue and value is None:
            label = "总市值" if kind == "market_cap" else "估值"
            issue = label + "尚未更新至行情日" if row and not same_day else "缺少东方财富" + field + label
        result[kind] = {"value": value, "source": row.get("source"), "methodology": row.get("methodology"),
                        "raw_field": field, "trade_date": row.get("trade_date"),
                        "fetched_at": row.get("fetched_at") or lineage.get("fetched_at"),
                        "source_record_id": row.get("ingestion_source_record_id"), "issue": issue}
        if kind == "market_cap":
            result[kind]["unit"] = "CNY"
    return result
