"""Create immutable dashboard versions from normalized Supabase facts."""

from __future__ import annotations

from datetime import datetime, timedelta
from contextlib import nullcontext

import pandas as pd

from .annual import build_annual
from .config import ASSETS, MARKET_TIMEZONE, STYLE_COMPASS_PAIRS
from .dividends import annual_dividend_summary, reviewed_annual_dividend_summary
from .ingestion import CALCULATION_VERSION
from .quarterly import build_quarterly
from .reporting import reporting_metadata, available_documents, day
from .review_dependencies import bind_dependencies
from .style_compass import calculate_style_compass, style_recommendation_details
from .supabase_store import SupabaseStore
from .total_return import stock_three_year_returns


PUBLICATION_CALCULATION_VERSION = CALCULATION_VERSION + ":publication-20261123:review-v1:dividend-v2:data-details-v1:priced-date-v2:stock-valuation-v1:pe-calendar-v2"


CURRENT_SIGNAL_FIELDS = (
    "close", "daily_return", "return_ytd", "return_1w", "return_1m", "return_1y", "return_3y",
    "ma20", "ma60", "ma120", "ma200", "ma20_slope_5d", "ma60_slope_10d",
    "ma120_slope_20d", "ma200_slope_40d", "short_trend", "mid_trend", "long_trend",
    "overall_status", "investment_advice", "pe", "pe_percentile", "pe_percentile_period",
    "valuation_status", "dividend_yield", "pe_history",
)


class DashboardPublisher:
    def __init__(self, store: SupabaseStore):
        self.store = store

    def _active_assets(self) -> list[dict]:
        return self.store.select("securities", filters={"is_active": "eq.true"}, order="asset_type.asc,name.asc")

    def _latest_signal(self, sid: str) -> dict | None:
        rows = self.store.select("asset_daily_signals", filters={"security_id": f"eq.{sid}", "close": "gt.0"}, order="trade_date.desc", limit=1)
        return rows[0] if rows else None

    @staticmethod
    def _is_current_calculation(signal: dict | None) -> bool:
        """Only publish conclusions produced by the active calculation rules."""

        return bool(signal and signal.get("calculation_version") == CALCULATION_VERSION)

    def _dividend_events(self, sid: str) -> list[dict]:
        return self.store.select(
            "dividend_events",
            select="fiscal_year,report_period,cash_dividend_per_share,announcement_date,announcement_id,event_stage,ex_date,bonus_shares_per_share,transfer_shares_per_share,verification_status",
            filters={"security_id": f"eq.{sid}", "report_period": "not.is.null", "is_current": "eq.true"},
        )

    def _fundamental_inputs(self, sid: str):
        filters = {"security_id": f"eq.{sid}"}
        facts = self.store.select(
            "financial_facts",
            select="financial_fact_id,report_period,metric_code,value,unit,period_type,version,review_data,announcement_date,source_document_id,is_current,verification_status",
            filters=filters | {"is_current": "eq.true"},
            order="report_period.asc,metric_code.asc,financial_fact_id.asc",
        )
        events = self.store.select(
            "dividend_events",
            select="dividend_event_id,version,superseded_by_plan_key,report_period,fiscal_year,announcement_id,plan_key,event_stage,cash_dividend_per_share,cash_dividend_total,bonus_shares_per_share,transfer_shares_per_share,approval_basis,approval_date,ex_date,announcement_date,source_document_id,is_current,verification_status,review_data",
            filters=filters | {"is_current": "eq.true"},
            order="dividend_event_id.asc",
        )
        documents = self.store.select(
            "source_documents",
            select="source_document_id,source,announcement_date,document_url,document_type,report_period,title,content_hash,evidence_scope",
            filters=filters, order="source_document_id.asc",
        )
        reviews = self.store.select(
            "dividend_year_reviews",
            select="fiscal_year,status,source_document_id,zero_confirmed,evidence_scope,version",
            filters=filters, order="fiscal_year.asc",
        )
        return facts, events, documents, reviews

    def _quarterly(self, sid: str, listing_date: str | None = None, as_of: str | None = None, *, inputs=None) -> dict:
        facts, events, documents, reviews = inputs if inputs is not None else self._fundamental_inputs(sid)
        metadata = reporting_metadata(facts, documents, as_of) if as_of else {}
        if as_of:
            documents = available_documents(facts, documents, as_of)
            sources = {str(d.get("source_document_id")): d for d in documents}
            facts = [f for f in facts if str(f.get("source_document_id")) in sources
                     and (day(f.get("announcement_date")) or day(sources[str(f["source_document_id"])].get("announcement_date")))
                     and (day(f.get("announcement_date")) or day(sources[str(f["source_document_id"])].get("announcement_date"))) <= day(as_of)]
            reviews = [r for r in reviews if str(r.get("source_document_id")) in sources]
            # A later approval, implementation or year-completion document
            # cannot make an older quote-date dividend total appear complete.
            dated_events = []
            for event in events:
                announced = day(event.get("announcement_date"))
                if announced and announced > day(as_of):
                    continue
                event = dict(event)
                if not announced and str(event.get("source_document_id")) not in sources:
                    event["verification_status"] = "candidate"
                if event.get("event_stage") == "implemented" and (not day(event.get("ex_date")) or day(event["ex_date"]) > day(as_of)):
                    event["event_stage"] = "approved"
                if event.get("event_stage") == "approved" and (not day(event.get("approval_date")) or day(event["approval_date"]) > day(as_of)):
                    event["event_stage"] = "proposal"
                dated_events.append(event)
            events = dated_events
        result = bind_dependencies(build_quarterly(facts, events, documents, reviews, listing_date), sid, events)
        result["reporting"] = metadata
        if result.get("top"):
            year = metadata.get("dividend_reference_year")
            result["top"].update(dividend_year=year, payout_year=year,
                                 dividend=result.get("dividends", {}).get(str(year)),
                                 payout=result.get("dividends", {}).get(str(year)))
        return result

    def _published_dividends(self, asset: dict, record: dict, signal: dict) -> dict:
        year = record.get("dividend_reference_year")
        result = {"dividend_fiscal_year": year, "last_year_dividend": None,
                  "dividend_yield": None, "implemented_dividend_per_share": None,
                  "approved_dividend_per_share": None, "dividend_yield_status": "数据不足",
                  "dividend_yield_issue": "分红来源尚未完成近期核验"}
        if not self._dividend_history_current(asset, signal["trade_date"]):
            return result
        events = self.store.select("dividend_events",
            select="fiscal_year,report_period,plan_key,version,event_stage,cash_dividend_per_share,announcement_id,announcement_date,approval_date,approval_basis,ex_date,bonus_shares_per_share,transfer_shares_per_share,share_basis_date,verification_status,review_data,superseded_by_plan_key,is_current",
            filters={"security_id": f"eq.{asset['security_id']}", "report_period": "not.is.null"})
        annual = record["quarterly"].get("dividends", {}).get(str(year), {})
        complete_year = bool(record["quarterly"].get("dividend_year_complete", {}).get(str(year)))
        return reviewed_annual_dividend_summary(events, complete_year, annual, signal["trade_date"], signal.get("close"), year)

    def _dividend_history_current(self, asset: dict, trade_date: str) -> bool:
        watermark = getattr(self.store, "get_watermark", lambda _key: None)(
            f"fundamentals:CN:{asset['symbol']}:eastmoney"
        )
        lookup = getattr(self.store, "data_source_state", None)
        if callable(lookup):
            category_state = lookup(asset["security_id"], "dividend")
            if category_state:
                watermark = category_state | {"status": "normal" if category_state["state"] == "normal" else category_state["state"]}
        last_success = (watermark or {}).get("last_success_at")
        return bool(
            watermark and watermark.get("status") == "normal" and last_success
            and pd.Timestamp(last_success).date() >= pd.Timestamp(trade_date).date() - timedelta(days=14)
        )

    def _reporting_issues(self, asset: dict, metadata: dict, trade_date: str) -> dict:
        watermark = getattr(self.store, "get_watermark", lambda _key: None)(
            f"fundamentals:CN:{asset['symbol']}:eastmoney") or {}
        lookup = getattr(self.store, "data_source_state", None)
        if callable(lookup) and asset.get("security_id"):
            category_state = lookup(asset["security_id"], "financial")
            if category_state:
                watermark = category_state | {"status":category_state["state"]}
        latest = day(metadata.get("latest_financial_report_period"))
        source_latest = day(watermark.get("source_latest_date"))
        cutoff = day(trade_date)
        issue = None
        reference_issue = None
        if watermark.get("status") in {"failed", "backoff"}:
            issue = "财报来源最近检查失败；报告期仅代表已入库报告，是否有更新待核对。"
            reference_issue = "年报来源检查失败，暂沿用已入库年报年度。" if metadata.get("dividend_reference_year") else "年报来源检查失败，尚无可用参考年度。"
        elif not watermark.get("last_success_at"):
            issue = "财报来源检查记录缺失，是否有更新待核对。"
        elif source_latest and cutoff and source_latest <= cutoff and (not latest or source_latest > latest):
            issue = "来源存在较新报告期，报告入库及公告日期待核对。"
            year = metadata.get("dividend_reference_year")
            if (source_latest.month, source_latest.day) == (12, 31) and (not year or source_latest.year > year):
                reference_issue = "来源年报记录与已入库年报不一致，暂沿用现有参考年度。"
        return {"latest_financial_report_issue": issue, "dividend_reference_issue": reference_issue}

    def _latest_fundamental_assessment(self, sid: str) -> dict | None:
        rows = self.store.select(
            "fundamental_assessments",
            select=(
                "report_period,dividend_safety_status,operating_quality_status,"
                "cash_reinvestment_status,capital_structure_status,fundamental_status,"
                "evidence,main_risk,calculation_version,created_at"
            ),
            filters={"security_id": f"eq.{sid}"},
            order="report_period.desc,created_at.desc",
            limit=1,
        )
        return rows[0] if rows else None

    def _allocation(self) -> dict | None:
        """Read the database-owned allocation result; never recalculate it in Python."""

        return self.store.rpc("compute_portfolio_allocation")

    def _style_compass(self, assets_by_name: dict[str, dict]) -> list[dict]:
        result: list[dict] = []
        for left_name, right_name in STYLE_COMPASS_PAIRS:
            left_asset, right_asset = assets_by_name.get(left_name), assets_by_name.get(right_name)
            left_signal = self._latest_signal(left_asset["security_id"]) if left_asset else None
            right_signal = self._latest_signal(right_asset["security_id"]) if right_asset else None
            # A calculation-version migration may run before signal rebuild.
            # Do not let stale PE/advice values influence a new compass payload.
            left_signal = left_signal if self._is_current_calculation(left_signal) else None
            right_signal = right_signal if self._is_current_calculation(right_signal) else None
            left_history = pd.DataFrame(self.store.history(left_asset["security_id"])) if left_asset else pd.DataFrame()
            right_history = pd.DataFrame(self.store.history(right_asset["security_id"])) if right_asset else pd.DataFrame()
            left_history = left_history.rename(columns={"trade_date": "date"}).reindex(columns=["date", "close"])
            right_history = right_history.rename(columns={"trade_date": "date"}).reindex(columns=["date", "close"])
            compass = calculate_style_compass(left_history, right_history)
            if not left_history.empty and not right_history.empty:
                # The compass is only comparable through the latest date both assets can support.
                compass["as_of_date"] = min(
                    pd.Timestamp(left_history["date"].max()).date().isoformat(),
                    pd.Timestamp(right_history["date"].max()).date().isoformat(),
                )
            else:
                compass["as_of_date"] = None
            compass |= {
                "left": {"name": left_name, "pe_percentile": (left_signal or {}).get("pe_percentile"), "investment_advice": (left_signal or {}).get("investment_advice")},
                "right": {"name": right_name, "pe_percentile": (right_signal or {}).get("pe_percentile"), "investment_advice": (right_signal or {}).get("investment_advice")},
            }
            compass |= style_recommendation_details(
                str(compass["direction"]),
                (left_signal or {}).get("investment_advice"),
                (left_signal or {}).get("pe_percentile"),
                (right_signal or {}).get("investment_advice"),
                (right_signal or {}).get("pe_percentile"),
            )
            result.append(compass)
        return result

    @staticmethod
    def _unavailable_current_signal(expected_date, reason: str, last_valid_date: str | None = None) -> dict:
        """Keep a failed asset visible without presenting stale values as current."""
        return {
            "trade_date": expected_date.isoformat() if expected_date else None,
            "data_status": "delayed",
            "data_issue": reason,
            "last_valid_trade_date": last_valid_date,
        } | {field: None for field in CURRENT_SIGNAL_FIELDS}

    def publish(self, source_run_id: str | None = None, batch_id: str | None = None) -> dict:
        publication = getattr(self.store, "publication", lambda _batch: nullcontext())
        with publication(batch_id):
            return self._publish(source_run_id)

    def _publish(self, source_run_id: str | None) -> dict:
        assets = self._active_assets()
        records = []
        asset_issues = []
        valid_dates = []
        now = datetime.now(MARKET_TIMEZONE)
        expected_symbols = {asset["symbol"] for asset in ASSETS}
        actual_symbols = {asset["symbol"] for asset in assets}
        catalog_valid = actual_symbols == expected_symbols and len(assets) == len(ASSETS)
        if not catalog_valid:
            asset_issues.append(
                {
                    "reason": "资产清单不一致",
                    "missing": sorted(expected_symbols - actual_symbols),
                    "unexpected": sorted(actual_symbols - expected_symbols),
                }
            )
        for asset in assets:
            signal = self._latest_signal(asset["security_id"])
            original_signal = signal
            expected_date = (self.store.last_completed_trading_date(asset["market"], now)
                             if hasattr(self.store, "last_completed_trading_date")
                             else self.store.previous_trading_date(asset["market"], now.date()))
            if not signal:
                issue = {"symbol": asset["symbol"], "reason": "缺少派生信号", "expected": expected_date.isoformat()}
                asset_issues.append(issue)
                signal = self._unavailable_current_signal(expected_date, issue["reason"])
            elif not self._is_current_calculation(signal):
                actual_date = pd.Timestamp(signal["trade_date"]).date()
                issue = {
                    "symbol": asset["symbol"], "reason": "信号版本待重算", "expected": expected_date.isoformat(),
                    "actual": actual_date.isoformat(), "calculation_version": signal.get("calculation_version"),
                }
                asset_issues.append(issue)
                signal = self._unavailable_current_signal(expected_date, issue["reason"], actual_date.isoformat())
                if original_signal.get("close") is not None:
                    signal |= {"trade_date": actual_date.isoformat(), "close": original_signal["close"],
                               "price_available": True}
                    valid_dates.append(actual_date.isoformat())
            else:
                actual_date = pd.Timestamp(signal["trade_date"]).date()
                if actual_date < expected_date:
                    issue = {
                        "symbol": asset["symbol"], "reason": "行情日期滞后",
                        "expected": expected_date.isoformat(), "actual": actual_date.isoformat(),
                    }
                    asset_issues.append(issue)
                    signal = signal | {"data_status": "delayed", "data_issue": issue["reason"],
                                       "expected_trade_date": expected_date.isoformat(),
                                       "last_valid_trade_date": actual_date.isoformat(),
                                       "price_available": signal.get("close") is not None}
                    valid_dates.append(actual_date.isoformat())
                else:
                    valid_dates.append(actual_date.isoformat())
                    signal = signal | {
                        "data_status": "current",
                        "data_issue": None,
                        "last_valid_trade_date": actual_date.isoformat(),
                    }
            signal["expected_trade_date"] = expected_date.isoformat()
            signal = {key: value for key, value in signal.items() if key != "updated_at"}
            record = {
                "security_id": asset["security_id"], "name": asset["name"], "symbol": asset["symbol"], "market": asset["market"], "asset_type": asset["asset_type"],
                "industry_template": asset.get("industry_template"),
            } | signal
            if asset["asset_type"] == "股票":
                from .valuation_sources import stock_valuation_at
                valuation_rows = self.store.select("valuation_daily", filters={"security_id": f"eq.{asset['security_id']}"})
                record["valuation"] = stock_valuation_at(valuation_rows, signal["trade_date"])
                record["pe"] = record["valuation"]["pe"]["value"]
                record["pb"] = record["valuation"]["pb"]["value"]
                dividends = self._dividend_events(asset["security_id"])
                # Review edits must not reuse an assessment computed before the
                # fact change. Reuse the existing Python calculation at publish.
                if callable(getattr(self.store, "observe_review_fact", None)):
                    from .fundamental_sources import FundamentalSynchronizer
                    assessment = FundamentalSynchronizer(self.store).current_assessment(asset)
                else:
                    assessment = self._latest_fundamental_assessment(asset["security_id"])
                inputs = self._fundamental_inputs(asset["security_id"])
                record |= {
                    "latest_announcement_date": max((row.get("announcement_date") for row in dividends if row.get("announcement_date")), default=None),
                    "fundamental_assessment": assessment,
                    "fundamental_status": (assessment or {}).get("fundamental_status", "数据不足"),
                    "dividend_safety_status": (assessment or {}).get("dividend_safety_status", "数据不足"),
                    "quarterly": self._quarterly(asset["security_id"], asset.get("listing_date"), signal.get("trade_date"),
                                                 inputs=inputs),
                    "annual": build_annual(asset, *inputs, now.date()),
                }
                record |= record["quarterly"].get("reporting", {})
                record |= self._reporting_issues(asset, record, signal["trade_date"])
                record["price_adjustment"] = "qfq" if self._is_current_calculation(original_signal) else None
                record["history_calculation_version"] = (original_signal or {}).get("calculation_version")
                record["price_basis_date"] = record.get("last_valid_trade_date")
                record["price_reference_close"] = (original_signal or {}).get("close")
                if signal.get("data_status") == "current" or signal.get("price_available"):
                    verified = self._dividend_history_current(asset, signal["trade_date"])
                    by_year: dict[int, set[str]] = {}
                    for event in dividends:
                        by_year.setdefault(int(event["fiscal_year"]), set()).add(event.get("verification_status") or "candidate")
                    if any(len(statuses) > 1 for statuses in by_year.values()):
                        verified = False
                    record |= self._published_dividends(asset, record, signal)
                    record |= stock_three_year_returns(
                        self.store.history(asset["security_id"]), dividends, signal["trade_date"],
                        dividend_history_current=verified,
                    )
                else:
                    record |= self._published_dividends(asset, record, signal)
                    record["dividend_yield"] = None
                    record["dividend_yield_status"] = "数据延迟"
                    record["dividend_yield_issue"] = signal.get("data_issue")
                    record |= {
                        "price_return_3y": None, "total_return_3y": None,
                        "total_return_3y_status": "数据延迟", "total_return_3y_issue": signal.get("data_issue"),
                        "total_return_3y_start_date": None, "total_return_3y_end_date": signal.get("trade_date"),
                        "total_return_3y_method": "tax_before_dividend_reinvested_on_ex_date",
                    }
                top = record["quarterly"].get("top")
                if top:
                    # The current-reference summary shares the list's quote-date
                    # per-share basis. Historical annual rows retain source facts.
                    top["dividend"] = dict(top.get("dividend") or {},
                        per_share=record.get("last_year_dividend"),
                        dividend_yield=record.get("dividend_yield"),
                        implemented_per_share=record.get("implemented_dividend_per_share"),
                        approved_per_share=record.get("approved_dividend_per_share"),
                        implemented_status=record.get("implemented_dividend_status"),
                        approved_status=record.get("approved_dividend_status"),
                        detail_issue=record.get("dividend_detail_issue"),
                        status=record.get("dividend_yield_issue") or record.get("dividend_scope_status") or "待核对")
            if asset["asset_type"] == "股票":
                year = record.get("dividend_reference_year")
                dividend = record.get("quarterly", {}).get("dividends", {}).get(str(year), {})
                amount_dependencies = dividend.get("review_field_dependencies", {}).get("per_share", [])
                all_dividends = sorted({dependency for row in record.get("quarterly", {}).get("dividends", {}).values()
                                        for dependency in row.get("review_dependencies", []) if dependency.startswith("dividend:")})
                record["review_field_dependencies"] = {
                    **{key: amount_dependencies for key in ("last_year_dividend", "dividend_yield", "implemented_dividend_per_share", "approved_dividend_per_share")},
                    "total_return_3y": all_dividends,
                }
            if asset["asset_type"] == "股票" and callable(getattr(self.store, "data_detail_hashes", None)):
                record["data_detail_hashes"] = self.store.data_detail_hashes(asset["security_id"])
            records.append(record)
        assets_by_name = {asset["name"]: asset for asset in assets}
        allocation = self._allocation()
        payload = {
            "schema_version": 2,
            "review_revision": getattr(self.store, "review_revision", lambda: 0)(),
            "latest_market_date": max(valid_dates) if valid_dates else None,
            "assets": records,
            "allocation": allocation,
            "style_compass": self._style_compass(assets_by_name),
        }
        completeness = {
            "asset_issues": asset_issues,
            # Kept for consumers that already read the V2 field name.
            "missing_asset_signals": asset_issues,
            "asset_catalog_valid": catalog_valid,
            "allocation_configured": bool(allocation) and allocation.get("status", "ready") == "ready",
            "data_status": "degraded" if asset_issues else "current",
        }
        # A temporary source failure never blocks the other assets or their history.
        # Only an invalid asset catalogue is a release blocker.
        # Do not replace the API's last complete version while a rule-version
        # upgrade is waiting for its signal rebuild.  Other per-asset source
        # delays remain publishable by design.
        has_stale_calculation = any(issue.get("reason") == "信号版本待重算" for issue in asset_issues)
        is_complete = catalog_valid and not has_stale_calculation
        return self.store.publish_dashboard_version(
            payload, is_complete=is_complete, completeness=completeness, calculation_version=PUBLICATION_CALCULATION_VERSION, source_run_id=source_run_id
        )
