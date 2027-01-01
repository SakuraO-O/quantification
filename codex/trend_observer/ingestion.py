"""Incremental market/valuation ingestion with watermarks and overlap windows."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, timedelta
import math
from typing import Callable

import pandas as pd

from .analysis import enrich_history
from .assets import security_id
from .config import MARKET_TIMEZONE
from .data_sources import fetch_history, fetch_unadjusted_stock_history, make_session
from .freshness import completed_history, expected_market_date, history_is_current
from .supabase_store import SupabaseStore, payload_hash
from .valuation_sources import fetch_valuation_batch, valuation_source_name, index_pe_comparison_basis


# v2.2 also clears percentiles when the current PE is missing. Rebuild all
# historical signals on version changes, even when new market rows arrive.
CALCULATION_VERSION = "trend-v2.5.0"


def _as_date(value: str | date | None) -> date | None:
    return pd.Timestamp(value).date() if value else None


def default_is_trading_day(market: str, value: date) -> bool:
    """Safe fallback only; production calendar rows override public holidays."""

    return value.weekday() < 5


def _finite(value):
    return None if value is None or (isinstance(value, float) and math.isnan(value)) else value


def _same_number(left, right) -> bool:
    left, right = _finite(left), _finite(right)
    if left is None and right is None:
        return True
    if left is None or right is None:
        return False
    return abs(float(left) - float(right)) < 1e-10


def _merge_valuation_history(market: pd.DataFrame, valuation_rows: list[dict]) -> pd.DataFrame:
    """Join valuation facts to the *same* market date only.

    A missing valuation observation must remain missing. Carrying a PE forward
    makes a stale figure look like today's valuation and can alter a percentile
    without any new source fact. Monthly histories still calculate their
    percentile from source observations, but are exposed only on their actual
    observation dates.
    """

    result = market.sort_values("date").copy()
    if not valuation_rows:
        result["pe"] = math.nan
        return result
    valuation = pd.DataFrame(valuation_rows).copy()
    valuation["date"] = pd.to_datetime(valuation.pop("trade_date"))
    valuation["pe"] = pd.to_numeric(valuation.pop("value"), errors="coerce")
    valuation = valuation.dropna(subset=["pe"]).sort_values("date").drop_duplicates("date", keep="last")
    if valuation.empty:
        result["pe"] = math.nan
        return result
    methodology = valuation.get("methodology", pd.Series("", index=valuation.index)).fillna("")
    sources = valuation.get("source", pd.Series("", index=valuation.index)).fillna("")
    valuation["pe_comparison_basis"] = [index_pe_comparison_basis(source, method) for source, method in zip(sources, methodology)]
    columns = ["date", "pe", "pe_comparison_basis"]
    if len(valuation) >= 120 and methodology.astype(str).str.contains("monthly_10y").any():
        values = valuation["pe"].to_numpy(dtype=float)
        valuation.loc[:, "pe_percentile_override"] = [
            math.nan if index < 119 else float((values[index - 119:index + 1] <= values[index]).mean() * 100)
            for index in range(len(values))
        ]
        valuation.loc[valuation["pe_percentile_override"].notna(), "pe_percentile_period_override"] = "近10年"
        columns.extend(["pe_percentile_override", "pe_percentile_period_override"])
    return result.merge(valuation[columns], on="date", how="left", validate="one_to_one")


@dataclass
class SyncResult:
    asset: str
    dataset_key: str
    status: str
    rows_received: int = 0
    rows_changed: int = 0
    first_affected_date: str | None = None
    message: str = ""


class MarketSynchronizer:
    """Writes only changed rows and recalculates signals from an overlap point."""

    def __init__(self, store: SupabaseStore, *, is_trading_day: Callable[[str, date], bool] = default_is_trading_day):
        self.store = store
        self.is_trading_day = is_trading_day

    @staticmethod
    def dataset_key(asset: dict) -> str:
        return f"market_daily:{asset['market']}:{asset['symbol']}:{asset['provider']}"

    @staticmethod
    def valuation_dataset_key(asset: dict, source: str = "unresolved") -> str:
        return f"valuation_daily:{asset['market']}:{asset['symbol']}:{source}"

    def sync_valuation_asset(self, asset: dict, *, now: datetime | None = None, force: bool = False, run_id: str | None = None) -> SyncResult:
        """Persist valuation facts independently; never fail price/trend sync."""

        if asset.get("asset_type") == "股票":
            return self.sync_stock_valuations(asset, now=now, force=force)
        now = now or datetime.now(MARKET_TIMEZONE)
        configured_source = valuation_source_name(asset)
        key = self.valuation_dataset_key(asset, configured_source or "unavailable")
        try:
            watermark = self.store.get_watermark(key)
        except Exception:
            watermark = None
        def record_issue(key: str, issue_type: str, message: str) -> None:
            # Observability is best effort.  A temporary database/API failure
            # while recording an estimate-source issue must not stop prices.
            try:
                self.store.record_quality_issue(key, "warning", issue_type, {"asset": asset["symbol"], "message": message})
            except Exception:
                pass
        def record_run_item(result: SyncResult) -> SyncResult:
            if run_id:
                try:
                    self.store.add_run_item(
                        run_id, dataset_key=result.dataset_key, status=result.status, rows_received=result.rows_received,
                        rows_changed=result.rows_changed, first_affected_date=result.first_affected_date, message=result.message,
                    )
                except Exception:
                    pass
            return result
        if configured_source == "wind_manual":
            return record_run_item(SyncResult(
                asset["symbol"], key, "skipped", message="PE由手动导入的Wind历史数据维护",
            ))
        if watermark and watermark.get("status") == "backoff" and watermark.get("next_retry_at") and pd.Timestamp(watermark["next_retry_at"]) > pd.Timestamp(now):
            return record_run_item(SyncResult(asset["symbol"], key, "skipped", message="估值源退避中"))
        try:
            with make_session() as session:
                batch = fetch_valuation_batch(asset, session=session)
            if batch is None:
                record_issue(key, "valuation_source_unavailable", "暂无可验证的免费同源PE历史；保留PE百分位为空。")
                self.store.save_watermark({"dataset_key": key, "last_attempt_at": now.isoformat(), "status": "paused", "last_error": "暂无可验证估值源"})
                return record_run_item(SyncResult(asset["symbol"], key, "skipped", message="暂无可验证估值源"))
            key = self.valuation_dataset_key(asset, batch.source)
            watermark = self.store.get_watermark(key)
            source_latest_date = max(row["trade_date"] for row in batch.observations)
            digest = payload_hash(batch.observations)
            if not force and watermark and watermark.get("content_hash") == digest and watermark.get("source_latest_date") == source_latest_date:
                self.store.save_watermark({"dataset_key": key, "last_attempt_at": now.isoformat(), "status": "normal", "consecutive_failures": 0})
                return record_run_item(SyncResult(asset["symbol"], key, "skipped", len(batch.observations), message="估值来源未更新"))
            sid = security_id(asset["symbol"], asset["market"])
            existing_rows = self.store.valuation_history(sid)
            existing_sources = {row.get("source") for row in existing_rows if row.get("source")}
            if existing_sources and existing_sources != {batch.source}:
                raise ValueError(
                    f"估值来源切换待人工迁移：现有 {sorted(existing_sources)}，新来源 {batch.source}；"
                    "为避免混合计算PE百分位，本次不覆盖历史。"
                )
            source_record_id = self.store.save_ingestion_source_record({
                "dataset_key": key, "data_type": "valuation_daily", "source": batch.source, "provider": batch.source,
                "request_params": {"symbol": asset["symbol"], "market": asset["market"], "valuation_type": "pe"},
                "source_date": source_latest_date, "source_record_id": f"{asset['symbol']}:{source_latest_date}",
                "content_hash": digest,
                "metadata": {"source_url": batch.source_url, "methodology": batch.methodology, "observation_count": len(batch.observations)},
                "fetched_at": now.isoformat(),
            })
            existing = {row["trade_date"]: row for row in existing_rows}
            rows = [
                {
                    "security_id": sid, "trade_date": observation["trade_date"], "valuation_type": "pe",
                    "value": observation["value"], "source": batch.source, "methodology": batch.methodology,
                    "ingestion_source_record_id": source_record_id,
                }
                for observation in batch.observations
                if observation["trade_date"] not in existing or not _same_number(observation["value"], existing[observation["trade_date"]].get("value"))
            ]
            if rows:
                self.store.save_valuation_rows(rows)
            self.store.save_watermark({
                "dataset_key": key, "last_attempt_at": now.isoformat(), "last_success_at": now.isoformat(),
                "source_latest_date": source_latest_date, "database_latest_date": source_latest_date,
                "content_hash": digest, "status": "normal", "consecutive_failures": 0, "next_retry_at": None, "last_error": None,
            })
            result = SyncResult(asset["symbol"], key, "succeeded", len(batch.observations), len(rows), min((row["trade_date"] for row in rows), default=None))
            return record_run_item(result)
        except Exception as exc:
            failures = int((watermark or {}).get("consecutive_failures") or 0) + 1
            backoff_minutes = min(240, 10 * 2 ** max(0, failures - 1))
            try:
                self.store.save_watermark({
                    "dataset_key": key, "last_attempt_at": now.isoformat(), "status": "backoff" if failures >= 3 else "failed",
                    "consecutive_failures": failures, "next_retry_at": (now + timedelta(minutes=backoff_minutes)).isoformat(), "last_error": str(exc),
                })
            except Exception:
                pass
            record_issue(key, "valuation_ingestion_failed", str(exc))
            return record_run_item(SyncResult(asset["symbol"], key, "failed", message=str(exc)))

    def sync_stock_valuations(self, asset, *, now=None, force=False, latest_only=False, cutoff=None):
        from .valuation_sources import STOCK_METHODS, stock_value
        now = now or datetime.now(MARKET_TIMEZONE)
        sid = security_id(asset["symbol"], asset["market"])
        key = self.valuation_dataset_key(asset, "eastmoney")
        watermark = self.store.get_watermark(key) or {}
        try:
            prices = self.store.history(sid)
            if not prices:
                return SyncResult(asset["symbol"], key, "skipped", message="缺少已结束的行情日")
            completed = cutoff or expected_market_date(asset["market"], now, self.is_trading_day)
            prices = [row for row in prices if str(row["trade_date"]) <= completed.isoformat()
                      and row.get("close") is not None and math.isfinite(float(row["close"])) and float(row["close"]) > 0]
            if not prices:
                return SyncResult(asset["symbol"], key, "skipped", message="缺少已结束的有效行情日")
            end = max(str(row["trade_date"]) for row in prices)
            floor = end if latest_only else (pd.Timestamp(end) - pd.DateOffset(years=1)).date().isoformat()
            existing_rows = self.store.select("valuation_daily", filters={"security_id": f"eq.{sid}"}, order="trade_date.asc")
            if asset.get("dynamic_observation") and cutoff is None:
                # Day-to-day updates advance from the range already admitted
                # by a task. An explicit historical request owns widening it.
                floor = max(floor, min((str(row["trade_date"]) for row in existing_rows
                                        if str(row["trade_date"]) <= end), default=end))
            expected = sorted({str(row["trade_date"]) for row in prices if floor <= str(row["trade_date"]) <= end})
            if any(row.get("source") != "eastmoney" for row in existing_rows):
                raise ValueError("股票估值来源切换须先人工迁移，禁止混合口径")
            existing = {(str(row["trade_date"]), row["valuation_type"]): row for row in existing_rows}
            incomplete = [day for day in expected if any(
                stock_value(kind, existing.get((day, kind), {}).get("value")) is None
                or existing.get((day, kind), {}).get("methodology") != field
                for kind, field in STOCK_METHODS.items())]
            overlap = expected[-2] if len(expected) > 1 else expected[0]
            start = floor if force or not existing_rows else min(overlap, min(incomplete, default=overlap))
            with make_session() as session:
                batch = fetch_valuation_batch(asset, session=session, start_date=start, end_date=end)
            digest = payload_hash(batch.observations)
            source_id = self.store.save_ingestion_source_record({
                "dataset_key": key, "data_type": "valuation_daily", "source": "eastmoney", "provider": "eastmoney",
                "request_params": {"symbol": asset["symbol"], "start": start, "end": end, "fields": list(STOCK_METHODS.values())},
                "source_date": max(row["trade_date"] for row in batch.observations),
                "source_record_id": f"{asset['symbol']}:{start}:{end}", "content_hash": digest,
                "metadata": {"source_url": batch.source_url, "methodology": batch.methodology,
                             "observation_count": len(batch.observations), "values": batch.observations}, "fetched_at": now.isoformat(),
            })
            rows = []
            for observation in batch.observations:
                day, kind = observation["trade_date"], observation["valuation_type"]
                old = existing.get((day, kind), {})
                if not old or (None if old.get("value") is None else float(old["value"])) != observation["value"] or old.get("methodology") != observation["raw_field"] or old.get("issue") != observation["issue"]:
                    row = {"security_id": sid, "trade_date": day, "valuation_type": kind,
                           "value": observation["value"], "source": "eastmoney", "methodology": observation["raw_field"],
                           "issue": observation["issue"], "fetched_at": now.isoformat(), "ingestion_source_record_id": source_id}
                    rows.append(row)
                    existing[(day, kind)] = row
            if rows:
                self.store.save_valuation_rows(rows)
            missing = {kind: [day for day in expected if stock_value(kind, existing.get((day, kind), {}).get("value")) is None
                             or existing.get((day, kind), {}).get("methodology") != field]
                       for kind, field in STOCK_METHODS.items()}
            partial = any(missing.values())
            message = "；".join(f"{STOCK_METHODS[kind]}缺{len(days)}日" for kind, days in missing.items() if days)
            if partial:
                self.store.record_quality_issue(key, "warning", "stock_valuation_incomplete", {"missing": missing, "start": floor, "end": end})
            self.store.save_watermark({"dataset_key": key, "last_attempt_at": now.isoformat(),
                "last_success_at": now.isoformat(), "source_latest_date": max(row["trade_date"] for row in batch.observations),
                "database_latest_date": end if not partial else None, "content_hash": digest,
                "status": "failed" if partial else "normal", "last_error": message or None, "consecutive_failures": 0})
            return SyncResult(asset["symbol"], key, "partial" if partial else "succeeded", len(batch.observations),
                              len(rows), min((row["trade_date"] for row in rows), default=None), message)
        except Exception as exc:
            self.store.save_watermark({"dataset_key": key, "last_attempt_at": now.isoformat(),
                "status": "failed", "last_error": str(exc), "consecutive_failures": int(watermark.get("consecutive_failures") or 0) + 1})
            return SyncResult(asset["symbol"], key, "failed", message=str(exc))

    def sync_valuations(self, assets: list[dict], *, trigger_type: str = "schedule", now: datetime | None = None, force: bool = False) -> list[SyncResult]:
        run_id = self.store.start_run("valuation_sync", trigger_type)
        results = []
        for asset in assets:
            if asset.get("asset_type") != "指数":
                continue
            # Persist one final asset result after calculation, not an early
            # success that could contradict a later calculation failure.
            result = self.sync_valuation_asset(asset, now=now, force=force)
            results.append(result)
            # Unchanged source facts may still need repair after a previous
            # calculation failure. Replaying calculations is idempotent.
            if result.status in {"succeeded", "skipped"} and result.rows_received:
                try:
                    self.recalculate_valuation_signals(asset, result.first_affected_date)
                except Exception as exc:
                    result.status = "failed"
                    result.message = f"估值事实已接收，但信号重算失败: {exc}"
                    try:
                        self.store.record_quality_issue(result.dataset_key, "warning", "valuation_recalculation_failed", {
                            "asset": asset["symbol"], "message": str(exc),
                        })
                    except Exception:
                        pass
            try:
                self.store.add_run_item(run_id, dataset_key=result.dataset_key, status=result.status,
                                        rows_received=result.rows_received, rows_changed=result.rows_changed,
                                        first_affected_date=result.first_affected_date, message=result.message)
            except Exception as exc:
                result.status = "failed"
                result.message += f"；估值日志写入失败: {exc}"
        failed = [result for result in results if result.status == "failed"]
        self.store.finish_run(run_id, "partial" if failed else "succeeded", {"assets": len(results), "changed_rows": sum(result.rows_changed for result in results), "failed": len(failed)})
        return results

    def recalculate_valuation_signals(self, asset: dict, first_affected_date: str | None) -> int:
        """Rebuild signals from stored facts after a valuation-only update.

        This avoids a second market request and, importantly, prevents a price
        watermark from hiding a same-day PE revision.
        """

        sid = security_id(asset["symbol"], asset["market"])
        stored = pd.DataFrame(self.store.history(sid))
        if stored.empty:
            return 0
        stored["date"] = pd.to_datetime(stored.pop("trade_date"))
        for column in ["open", "high", "low", "close", "volume"]:
            stored[column] = pd.to_numeric(stored[column], errors="coerce")
        history = _merge_valuation_history(stored[["date", "open", "high", "low", "close", "volume"]], self.store.valuation_history(sid))
        enriched = enrich_history(history, asset)
        state = self.store.latest_signal_state(sid)
        current_version = state and state.get("calculation_version") == CALCULATION_VERSION
        start = pd.Timestamp(first_affected_date) if first_affected_date and current_version else enriched.iloc[0]["date"]
        rows = []
        for row in enriched[enriched["date"] >= start].itertuples(index=False):
            rows.append({
                "security_id": sid, "trade_date": row.date.date().isoformat(), "close": _finite(row.close),
                "daily_return": _finite(row.daily_return), "return_ytd": _finite(row.return_ytd), "return_1w": _finite(row.return_1w),
                "return_1m": _finite(row.return_1m), "return_1y": _finite(row.return_1y), "return_3y": _finite(row.return_3y),
                "ma20": _finite(row.MA20), "ma60": _finite(row.MA60), "ma120": _finite(row.MA120), "ma200": _finite(row.MA200),
                "ma20_slope_5d": _finite(row.ma20_slope_5d), "ma60_slope_10d": _finite(row.ma60_slope_10d),
                "ma120_slope_20d": _finite(row.ma120_slope_20d), "ma200_slope_40d": _finite(row.ma200_slope_40d),
                "short_trend": row.short_trend or None, "mid_trend": row.mid_trend or None, "long_trend": row.long_trend or None,
                "overall_status": row.overall_status or None, "investment_advice": row.investment_advice or None,
                "pe": _finite(row.pe), "pe_percentile": _finite(row.pe_percentile),
                "pe_percentile_period": row.pe_percentile_period or None, "pe_history": getattr(row, "pe_history", None), "valuation_status": row.valuation_status or None,
                "dividend_yield": _finite(row.dividend_yield), "calculation_version": CALCULATION_VERSION,
            })
        if rows:
            self.store.save_signal_rows(rows)
        return len(rows)

    def _start_date(self, watermark: dict | None) -> date | None:
        latest = _as_date((watermark or {}).get("database_latest_date"))
        # Two overlapping trading days are approximated by four calendar days;
        # market_calendars can later provide exact dates without changing the API.
        return latest - timedelta(days=4) if latest else None

    def sync_asset(self, asset: dict, *, now: datetime | None = None, force: bool = False, run_id: str | None = None,
                   retry: bool = False, history_years: int | None = None, cutoff: date | None = None) -> SyncResult:
        now = now or datetime.now(MARKET_TIMEZONE)
        key = self.dataset_key(asset)
        def calendar(market, day):
            value = self.store.calendar_is_trading_day(market, day)
            return self.is_trading_day(market, day) if value is None else value

        expected_date = cutoff or expected_market_date(asset["market"], now, calendar)
        watermark = self.store.get_watermark(key)
        sid = security_id(asset["symbol"], asset["market"])
        signal_state = self.store.latest_signal_state(sid)

        def signals_current(latest_date: str | None) -> bool:
            return bool(
                latest_date
                and signal_state
                and signal_state.get("calculation_version") == CALCULATION_VERSION
                and signal_state.get("trade_date")
                and _as_date(signal_state["trade_date"]) >= _as_date(latest_date)
            )

        if history_years is None and not retry and watermark and watermark.get("status") == "backoff" and watermark.get("next_retry_at") and pd.Timestamp(watermark["next_retry_at"]) > pd.Timestamp(now):
            return SyncResult(asset["symbol"], key, "skipped", message="退避中")
        if (
            history_years is None and not force and not retry
            and watermark
            and watermark.get("database_latest_date") == expected_date.isoformat()
            and watermark.get("status") == "normal"
            and signals_current(watermark.get("database_latest_date"))
        ):
            return SyncResult(asset["symbol"], key, "skipped", message="当日数据已入库")

        # A manual force run is the one-time, full-history repair path for the
        # stock three-year window.  Normal scheduled runs remain incremental.
        start_date = None if force and asset["asset_type"] == "股票" else self._start_date(watermark)
        existing_records = None
        if history_years is None and asset.get("dynamic_observation"):
            existing_records = self.store.history(sid)
            if existing_records:
                stored_start = date.fromisoformat(min(row["trade_date"] for row in existing_records))
                start_date = max(start_date or stored_start, stored_start)
        if history_years is not None:
            from .stock_ranges import price_start
            if asset["asset_type"] != "股票" or history_years not in (1, 3, 5):
                raise ValueError("无效的股票行情范围")
            start_date = price_start(expected_date, history_years, asset.get("listing_date"))
        try:
            existing_by_date = {}
            with make_session() as session:
                incoming = fetch_history(session, asset, start_date=start_date, expected_date=expected_date,
                                         **({"allow_older": True} if history_years is not None else {}))
                if asset["asset_type"] == "股票" and start_date is not None and not incoming.empty:
                    if existing_records is None:
                        existing_records = self.store.history(sid)
                    existing_by_date = {row["trade_date"]: row for row in existing_records}
                    # A new ex-date revises *all* older qfq closes.  An
                    # overlap revision is the signal to refresh the entire
                    # adjusted history, not just the last few days.
                    revised_overlap = any(
                        row.date.date().isoformat() in existing_by_date
                        and not _same_number(row.close, existing_by_date[row.date.date().isoformat()].get("close"))
                        for row in incoming.itertuples(index=False)
                    )
                    unknown_basis = any(row.get("adjustment_method") != "qfq" for row in existing_records)
                    if revised_overlap or unknown_basis:
                        try:
                            repair_start = None if history_years is None and not asset.get("dynamic_observation") else min(
                                start_date, date.fromisoformat(min(existing_by_date, default=start_date.isoformat()))
                            )
                            full = fetch_history(session, asset, start_date=repair_start, expected_date=expected_date)
                            if not history_is_current(completed_history(full, expected_date), expected_date):
                                raise ValueError("完整复权历史未覆盖最新已完成交易日")
                            incoming = full
                            start_date = repair_start
                        except Exception as exc:
                            # Persisting only the overlap would mix old and
                            # newly rebased qfq closes in the signal history.
                            raise ValueError(f"完整复权历史补抓失败: {type(exc).__name__}: {exc}") from exc
                raw_prices = None
                raw_error = None
                if asset["asset_type"] == "股票":
                    try:
                        raw_prices = completed_history(
                            fetch_unadjusted_stock_history(session, asset["symbol"], start_date), expected_date
                        )
                    except Exception as exc:
                        # Market/trend synchronization must not fail solely
                        # because the optional total-return fact is missing.
                        raw_error = f"未复权行情不可用: {type(exc).__name__}: {exc}"
            incoming = completed_history(incoming, expected_date)
            if incoming.empty:
                raise ValueError("来源未返回有效行情")
            if history_years is None and not history_is_current(incoming, expected_date):
                raise ValueError(f"行情日期滞后: 应有 {expected_date}，来源最新 {incoming['date'].max().date()}")
            actual_source = incoming.attrs.get("source_provider", asset["provider"])
            adjustment_method = incoming.attrs.get("adjustment_method", "source")
            listing_session_basis = False
            if asset["asset_type"] == "股票" and adjustment_method != "qfq":
                # The first and only completed listing session has an identity
                # forward-adjustment factor at its own cutoff. Require the
                # exchange listing date and matching closes from both paths.
                listing_session_basis = (
                    history_years is not None and adjustment_method == "raw"
                    and asset.get("listing_date") == expected_date.isoformat()
                    and len(incoming) == 1 and incoming.iloc[0]["date"].date() == expected_date
                    and raw_prices is not None and len(raw_prices) == 1
                    and raw_prices.iloc[0]["date"].date() == expected_date
                    and (_finite(incoming.iloc[0]["close"]) or 0) > 0
                    and _same_number(incoming.iloc[0]["close"], raw_prices.iloc[0]["close"])
                )
                if not listing_session_basis:
                    raise ValueError("股票前复权行情不可用，不能用未复权价格生成趋势")
                adjustment_method = "qfq"
            diagnostics = list(incoming.attrs.get("source_diagnostics", []))
            if listing_session_basis:
                diagnostics.append("上市首日为唯一已结束交易日，双接口收盘一致，按当日基准计算")
            if raw_error:
                diagnostics.append(raw_error)
            incoming = incoming.sort_values("date").drop_duplicates("date", keep="last").reset_index(drop=True)
            if existing_records is None:
                existing_records = self.store.history(sid)
            existing_by_date = {row["trade_date"]: row for row in existing_records}
            if asset["asset_type"] == "股票":
                raw_by_date = {} if raw_prices is None else dict(zip(raw_prices["date"], raw_prices["close"]))
                incoming["raw_close"] = incoming["date"].map(raw_by_date)
                latest = incoming.iloc[-1]
                raw_latest = raw_by_date.get(latest["date"])
                if raw_latest is not None and pd.notna(raw_latest) and abs(float(latest["close"]) - float(raw_latest)) > 0.005:
                    # A vendor may already rebase yesterday for today's ex-date
                    # while our cutoff is still yesterday. Never publish that
                    # future-adjusted basis as the completed-session quote.
                    raise ValueError("前复权基准日价格与当日实际收盘价不一致，复权口径待核对")
                raw_provider = raw_prices.attrs.get("source_provider", "eastmoney") if raw_prices is not None else None
                incoming["raw_close_source"] = [
                    raw_provider if pd.notna(raw_by_date.get(day))
                    else existing_by_date.get(day.strftime("%Y-%m-%d"), {}).get("raw_close_source")
                    for day in incoming["date"]
                ]
            source_latest_date = incoming.iloc[-1]["date"].date().isoformat()
            if asset["asset_type"] == "股票":
                # A temporary raw-provider failure must not erase previously
                # verified unadjusted closes in the overlap window.
                incoming["raw_close"] = [
                    value if pd.notna(value) else (existing_by_date.get(day, {}).get("raw_close") or float("nan"))
                    for day, value in zip(incoming["date"].dt.strftime("%Y-%m-%d"), incoming["raw_close"])
                ]
            incoming_hash = payload_hash(incoming.to_dict("records"))
            if (
                watermark
                and watermark.get("content_hash") == incoming_hash
                and watermark.get("source_latest_date") == source_latest_date
                and signals_current(source_latest_date)
            ):
                self.store.save_watermark(
                    {"dataset_key": key, "last_attempt_at": now.isoformat(), "status": "normal", "consecutive_failures": 0}
                )
                return SyncResult(asset["symbol"], key, "skipped", len(incoming), message="来源未更新")

            all_market_rows = [
                {
                    "security_id": sid,
                    "trade_date": row.date.date().isoformat(),
                    "open": _finite(row.open), "high": _finite(row.high), "low": _finite(row.low), "close": _finite(row.close),
                    "volume": _finite(row.volume), "source": actual_source, "adjustment_method": adjustment_method,
                    **({"raw_close": _finite(row.raw_close), "raw_close_source": row.raw_close_source if pd.notna(row.raw_close) else None}
                       if asset["asset_type"] == "股票" else {}),
                }
                for row in incoming.itertuples(index=False)
            ]
            market_rows = [
                row for row in all_market_rows
                if row["trade_date"] not in existing_by_date
                or any(not _same_number(row.get(field), existing_by_date[row["trade_date"]].get(field))
                       for field in ("open", "high", "low", "close", "volume", "raw_close"))
                or row["adjustment_method"] != existing_by_date[row["trade_date"]].get("adjustment_method")
                or (asset["asset_type"] == "股票" and row["raw_close_source"] != existing_by_date[row["trade_date"]].get("raw_close_source"))
            ]
            # Price adapters may expose a loosely defined PE field.  Do not
            # persist it here: valuation facts must enter through the dedicated
            # source adapter so a same-source history and methodology remain
            # provable.
            if not market_rows and signals_current(source_latest_date):
                self.store.save_watermark(
                    {"dataset_key": key, "last_attempt_at": now.isoformat(), "source_latest_date": source_latest_date,
                     "database_latest_date": source_latest_date, "content_hash": incoming_hash, "status": "normal", "consecutive_failures": 0}
                )
                return SyncResult(asset["symbol"], key, "skipped", len(incoming), message="来源数据无变化")
            if market_rows:
                if isinstance(self.store, SupabaseStore):
                    source_id = self.store.save_ingestion_source_record({
                        "dataset_key": key, "data_type": "market_daily", "source": actual_source,
                        "provider": actual_source, "source_date": source_latest_date,
                        "source_record_id": f"{asset['symbol']}:{source_latest_date}:qfq",
                        "content_hash": incoming_hash,
                        "request_params": {"symbol": asset["symbol"], "adjustment": adjustment_method,
                                           "start": str(incoming.iloc[0]["date"].date()), "end": source_latest_date},
                        "metadata": {"title": "前复权行情快照", "volume_unit": incoming.attrs.get("volume_unit"),
                                     **({"adjustment_basis": "first_listing_session_identity"} if listing_session_basis else {})},
                    })
                    raw_ids = {}
                    fetched_raw_dates = set() if raw_prices is None else {day.date().isoformat() for day, value in raw_by_date.items() if pd.notna(value)}
                    for provider in {row.get("raw_close_source") for row in market_rows if row["trade_date"] in fetched_raw_dates and row.get("raw_close_source")}:
                        raw_values = [{"trade_date": row["trade_date"], "raw_close": row.get("raw_close")}
                                      for row in market_rows if row["trade_date"] in fetched_raw_dates and row.get("raw_close_source") == provider]
                        raw_ids[provider] = self.store.save_ingestion_source_record({
                            "dataset_key": key, "data_type": "market_raw_close", "source": provider,
                            "provider": provider, "source_date": source_latest_date,
                            "source_record_id": f"{asset['symbol']}:{source_latest_date}:raw:{provider}",
                            "content_hash": payload_hash(raw_values),
                            "request_params": {"symbol": asset["symbol"], "adjustment": "raw"},
                            "metadata": {"title": "实际收盘价快照", "values": raw_values},
                        })
                    for row in market_rows:
                        row["ingestion_source_record_id"] = source_id
                        row["raw_close_source_record_id"] = (raw_ids.get(row.get("raw_close_source")) if row["trade_date"] in fetched_raw_dates
                                                             else existing_by_date.get(row["trade_date"], {}).get("raw_close_source_record_id"))
                        row["volume_unit"] = incoming.attrs.get("volume_unit")
                self.store.save_market_rows(market_rows)

            stored = pd.DataFrame(existing_records)
            if not stored.empty:
                stored["date"] = pd.to_datetime(stored.pop("trade_date"))
                for column in ["open", "high", "low", "close", "volume"]:
                    stored[column] = pd.to_numeric(stored[column], errors="coerce")
                history = pd.concat([stored[["date", "open", "high", "low", "close", "volume"]], incoming.drop(columns=["pe"], errors="ignore")], ignore_index=True)
                history = history.sort_values("date").drop_duplicates("date", keep="last").reset_index(drop=True)
            else:
                history = incoming.drop(columns=["pe"], errors="ignore")
            history = _merge_valuation_history(history, self.store.valuation_history(sid))
            enriched = enrich_history(history, asset)
            changed_dates = [row["trade_date"] for row in market_rows]
            if not signal_state or signal_state.get("calculation_version") != CALCULATION_VERSION:
                affected_start = pd.Timestamp(enriched.iloc[0]["date"])
            elif changed_dates:
                affected_start = pd.Timestamp(min(changed_dates))
            else:
                affected_start = pd.Timestamp(signal_state["trade_date"]) + pd.Timedelta(days=1)
            signal_rows = []
            for row in enriched[enriched["date"] >= affected_start].itertuples(index=False):
                signal_rows.append(
                    {
                        "security_id": sid, "trade_date": row.date.date().isoformat(), "close": _finite(row.close),
                        "daily_return": _finite(row.daily_return), "return_ytd": _finite(row.return_ytd), "return_1w": _finite(row.return_1w),
                        "return_1m": _finite(row.return_1m), "return_1y": _finite(row.return_1y), "return_3y": _finite(row.return_3y),
                        "ma20": _finite(row.MA20), "ma60": _finite(row.MA60), "ma120": _finite(row.MA120), "ma200": _finite(row.MA200),
                        "ma20_slope_5d": _finite(row.ma20_slope_5d), "ma60_slope_10d": _finite(row.ma60_slope_10d),
                        "ma120_slope_20d": _finite(row.ma120_slope_20d), "ma200_slope_40d": _finite(row.ma200_slope_40d),
                        "short_trend": row.short_trend or None, "mid_trend": row.mid_trend or None, "long_trend": row.long_trend or None,
                        "overall_status": row.overall_status or None, "investment_advice": row.investment_advice or None,
                        "pe": _finite(row.pe), "pe_percentile": _finite(row.pe_percentile),
                        "pe_percentile_period": row.pe_percentile_period or None, "pe_history": getattr(row, "pe_history", None), "valuation_status": row.valuation_status or None,
                        "dividend_yield": _finite(row.dividend_yield), "calculation_version": CALCULATION_VERSION,
                    }
                )
            if signal_rows:
                self.store.save_signal_rows(signal_rows)
            self.store.save_watermark(
                {
                    "dataset_key": key, "last_attempt_at": now.isoformat(), "last_success_at": now.isoformat(),
                    "source_latest_date": source_latest_date, "database_latest_date": source_latest_date,
                    "content_hash": incoming_hash, "status": "normal", "consecutive_failures": 0,
                    "next_retry_at": None, "last_error": None,
                }
            )
            result = SyncResult(asset["symbol"], key, "succeeded", len(incoming), len(market_rows), affected_start.date().isoformat(),
                                message=f"应有 {expected_date}；实际 {source_latest_date}；来源 {actual_source}；备用源诊断 {diagnostics}")
            return result
        except Exception as exc:
            failures = int((watermark or {}).get("consecutive_failures") or 0) + 1
            backoff_minutes = min(240, 10 * 2 ** max(0, failures - 1))
            status = "backoff" if failures >= 3 else "failed"
            self.store.save_watermark(
                {
                    "dataset_key": key, "last_attempt_at": now.isoformat(), "status": status,
                    "consecutive_failures": failures,
                    "next_retry_at": (now + timedelta(minutes=backoff_minutes)).isoformat(), "last_error": str(exc),
                }
            )
            result = SyncResult(asset["symbol"], key, "failed", message=str(exc))
            return result

    def sync_assets(self, assets: list[dict], *, trigger_type: str = "schedule", now: datetime | None = None, force: bool = False) -> list[SyncResult]:
        run_id = self.store.start_run("market_sync", trigger_type)
        results = []
        for asset in assets:
            try:
                if isinstance(self.store, SupabaseStore) and asset.get("asset_type") == "股票" and not force:
                    from .data_details import scheduled_source
                    result = scheduled_source(self.store, asset, "market", trigger_type)
                else:
                    result = self.sync_asset(asset, now=now, force=force, run_id=run_id)
                    if asset.get("asset_type") == "股票" and "valuation" in asset.get("enabled", ("valuation",)):
                        valuation = self.sync_stock_valuations(asset, now=now, force=force)
                        results.append(valuation)
                        self.store.add_run_item(run_id, dataset_key=valuation.dataset_key, status=valuation.status,
                            rows_received=valuation.rows_received, rows_changed=valuation.rows_changed,
                            first_affected_date=valuation.first_affected_date, message=valuation.message)
            except Exception as exc:
                # Calendar/store failures before the source request must not
                # prevent unrelated assets from being processed.
                result = SyncResult(asset["symbol"], self.dataset_key(asset), "failed", message=str(exc))
            results.append(result)
            try:
                self.store.add_run_item(run_id, dataset_key=result.dataset_key, status=result.status,
                                        rows_received=result.rows_received, rows_changed=result.rows_changed,
                                        first_affected_date=result.first_affected_date, message=result.message)
            except Exception as exc:
                result.status = "failed"
                result.message += f"；同步日志写入失败: {exc}"
        failed = [item for item in results if item.status == "failed"]
        for item in failed:
            try:
                self.store.record_quality_issue(item.dataset_key, "error", "ingestion_failed", {"asset": item.asset, "message": item.message})
            except Exception as exc:
                item.message += f"；质量告警写入失败: {exc}"
        changed = sum(item.rows_changed for item in results)
        self.store.finish_run(run_id, "partial" if failed else "succeeded", {"assets": len(results), "changed_rows": changed, "failed": len(failed)})
        return results
