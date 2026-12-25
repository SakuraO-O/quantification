import unittest
from datetime import date

from codex.trend_observer.dashboard_versions import DashboardPublisher
from codex.trend_observer.dividends import annual_dividend_summary
from codex.trend_observer.ingestion import CALCULATION_VERSION


class DividendYieldV2Test(unittest.TestCase):
    def test_undated_proposal_is_not_an_empty_stage_or_a_confirmed_zero(self):
        event = {"report_period":"2025-12-31", "event_stage":"proposal", "plan_key":"unknown", "is_current":True,"verification_status":"candidate"}
        result=annual_dividend_summary([event],"2026-11-27",10,fiscal_year=2025)
        self.assertIsNone(result["approved_dividend_per_share"])
        self.assertEqual(result["approved_dividend_status"],"待核对")
    @staticmethod
    def reviewed(events):
        return [dict(event, verification_status="verified", bonus_shares_per_share=0,
                     transfer_shares_per_share=0) for event in events]

    def test_sums_interim_quarterly_and_annual_from_report_year(self):
        events = [
            {"fiscal_year": 2025, "report_period": "2025-03-31", "event_stage": "implemented",
             "announcement_id": "q1", "ex_date": "2025-05-10", "cash_dividend_per_share": 0.2},
            {"fiscal_year": 2025, "report_period": "2025-06-30", "event_stage": "implemented",
             "announcement_id": "interim", "ex_date": "2025-09-10", "cash_dividend_per_share": 0.3},
            {"fiscal_year": 2025, "report_period": "2025-12-31", "event_stage": "implemented",
             "announcement_id": "annual", "ex_date": "2026-06-10", "cash_dividend_per_share": 0.5},
            {"fiscal_year": 2024, "report_period": "2024-12-31", "event_stage": "implemented",
             "announcement_id": "older", "ex_date": "2025-06-10", "cash_dividend_per_share": 10},
        ]
        result = annual_dividend_summary(self.reviewed(events), "2026-10-12", 50, fiscal_year=2025)
        self.assertEqual(result["dividend_fiscal_year"], 2025)
        self.assertEqual(result["last_year_dividend"], 1)
        self.assertEqual(result["dividend_yield"], 2)
        self.assertEqual(result["dividend_yield_status"], "已计算")

    def test_ignores_proposals_future_events_and_unverified_legacy_years(self):
        events = [
            {"fiscal_year": 2025, "report_period": "2025-12-31", "event_stage": "proposal",
             "announcement_id": "pending", "ex_date": "2026-05-01", "cash_dividend_per_share": 1},
            {"fiscal_year": 2025, "report_period": "2025-12-31", "event_stage": "implemented",
             "announcement_id": "future", "ex_date": "2026-11-01", "cash_dividend_per_share": 1},
            {"fiscal_year": 2025, "report_period": None, "event_stage": "implemented",
             "announcement_id": "legacy", "ex_date": "2026-05-01", "cash_dividend_per_share": 1},
        ]
        result = annual_dividend_summary(self.reviewed(events), "2026-10-12", 50, fiscal_year=2025)
        self.assertIsNone(result["last_year_dividend"])
        self.assertIsNone(result["dividend_yield"])
        self.assertEqual(result["dividend_yield_status"], "数据不足")

    def test_approved_plan_is_counted_once_and_respects_approval_and_correction_dates(self):
        base = {"report_period": "2025-12-31", "plan_key": "annual", "version": 1,
                "announcement_id": "approved", "announcement_date": "2026-05-01", "approval_date": "2026-05-01",
                "event_stage": "approved", "cash_dividend_per_share": 0.5,
                "approval_basis": "shareholder_resolution", "verification_status": "verified", "is_current": False,
                "bonus_shares_per_share": 0, "transfer_shares_per_share": 0}
        implementation = dict(base, version=2, event_stage="implemented", announcement_id="implementation",
                              announcement_date="2026-06-01", ex_date="2026-06-10", is_current=True)
        self.assertIsNone(annual_dividend_summary([base, implementation], "2026-04-30", 10, fiscal_year=2025)["dividend_yield"])
        approved = annual_dividend_summary([base, implementation], "2026-05-10", 10, fiscal_year=2025)
        self.assertEqual(approved["last_year_dividend"], 0.5)
        self.assertEqual(approved["approved_dividend_per_share"], 0.5)
        self.assertEqual(approved["implemented_dividend_per_share"], 0)
        done = annual_dividend_summary([base, implementation], "2026-06-11", 10, fiscal_year=2025)
        self.assertEqual(done["last_year_dividend"], 0.5)
        self.assertEqual(done["implemented_dividend_per_share"], 0.5)
        correction = dict(implementation, version=3, cash_dividend_per_share=0.6, announcement_date="2026-07-01")
        self.assertEqual(annual_dividend_summary([base, implementation, correction], "2026-06-11", 10, fiscal_year=2025)["last_year_dividend"], 0.5)
        self.assertEqual(annual_dividend_summary([base, implementation, correction], "2026-07-02", 10, fiscal_year=2025)["last_year_dividend"], 0.6)

    def test_ignores_inactive_candidates_before_verifying_current_plan(self):
        current, = self.reviewed([{
            "report_period": "2025-06-30", "plan_key": "interim", "version": 4,
            "event_stage": "implemented", "announcement_date": "2025-10-10",
            "ex_date": "2025-10-17", "cash_dividend_per_share": 0.66612,
            "is_current": True,
        }])
        stale = dict(current, version=3, is_current=False, verification_status="candidate")
        replaced = dict(stale, is_current=True, plan_key="duplicate", superseded_by_plan_key="interim")
        for events in ([stale, replaced, current], [current, stale, replaced]):
            result = annual_dividend_summary(events, "2026-12-18", 10, fiscal_year=2025)
            self.assertEqual(result["implemented_dividend_per_share"], 0.66612)
            self.assertEqual(result["dividend_yield"], 6.66)
        blocked = annual_dividend_summary(
            [stale, dict(current, verification_status="candidate")], "2026-12-18", 10, fiscal_year=2025)
        self.assertIsNone(blocked["dividend_yield"])
        self.assertEqual(blocked["dividend_yield_issue"], "分红方案尚未核验")

    def test_publisher_preserves_reviewed_dividends_when_recent_fetch_fails(self):
        class Store:
            def select(self, table, **_kwargs):
                if table == "securities":
                    return [{"security_id": "stock-1", "symbol": "sh601318", "name": "中国平安",
                             "market": "CN", "asset_type": "股票", "is_active": True}]
                if table == "asset_daily_signals":
                    return [{"trade_date": "2026-10-12", "close": 50,
                             "dividend_yield": 99, "calculation_version": CALCULATION_VERSION}]
                if table == "source_documents":
                    return [{"source_document_id": "annual", "report_period": "2025-12-31",
                             "document_type": "annual_report", "announcement_date": "2026-03-31"}]
                if table == "financial_facts":
                    return [{"report_period": "2025-12-31", "period_type": "annual", "metric_code": "net_profit",
                             "value": 100, "verification_status": "verified", "is_current": True,
                             "source_document_id": "annual", "announcement_date": "2026-03-31"}]
                if table == "dividend_year_reviews":
                    return [{"fiscal_year": 2025, "status": "complete", "source_document_id": "annual"}]
                if table == "dividend_events":
                    events = [{"fiscal_year": 2025, "report_period": "2025-06-30",
                             "event_stage": "implemented", "announcement_id": "interim",
                             "ex_date": "2025-09-10", "cash_dividend_per_share": 0.5},
                            {"fiscal_year": 2025, "report_period": "2025-12-31",
                             "event_stage": "implemented", "announcement_id": "final",
                             "ex_date": "2026-06-10", "cash_dividend_per_share": 1}]
                    return [dict(event, plan_key=event["announcement_id"], is_current=True, version=1,
                                 announcement_date=event["ex_date"], cash_dividend_total=1,
                                 bonus_shares_per_share=0, transfer_shares_per_share=0,
                                 verification_status="verified") for event in events]
                return []

            def previous_trading_date(self, _market, _today): return date(2026, 10, 12)
            def get_watermark(self, _key):
                return {"status": "failed", "last_success_at": None, "error": "来源未提供现金金额"}
            def history(self, _sid): return []
            def rpc(self, _function): return None
            def publish_dashboard_version(self, payload, **kwargs):
                return {"payload": payload} | kwargs

        asset = DashboardPublisher(Store()).publish()["payload"]["assets"][0]
        self.assertEqual(asset["last_year_dividend"], 1.5)
        self.assertEqual(asset["dividend_yield"], 3)
        self.assertEqual(asset["dividend_fiscal_year"], 2025)
        self.assertEqual(asset["quarterly"]["top"]["dividend"]["implemented_per_share"], 1.5)

    def test_share_bonus_translates_source_dps_to_quote_share_basis(self):
        cash = {"report_period": "2025-12-31", "event_stage": "implemented", "plan_key": "cash",
                "ex_date": "2026-05-10", "cash_dividend_per_share": 2,
                "verification_status": "verified", "bonus_shares_per_share": 0, "transfer_shares_per_share": 0}
        split = dict(cash, plan_key="split", report_period="2026-06-30", ex_date="2026-09-01",
                     cash_dividend_per_share=0, bonus_shares_per_share=1)
        result = annual_dividend_summary([cash, split], "2026-11-27", 10, fiscal_year=2025)
        self.assertEqual(result["last_year_dividend"], 1)
        self.assertEqual(result["dividend_yield"], 10)
        self.assertEqual(cash["cash_dividend_per_share"], 2)  # original fact is retained
        combined = dict(cash, bonus_shares_per_share=1)
        self.assertEqual(annual_dividend_summary([combined], "2026-11-27", 10, fiscal_year=2025)["last_year_dividend"], 1)

    def test_pending_plan_with_share_action_needs_verified_share_basis(self):
        base = {"report_period": "2025-12-31", "event_stage": "approved", "plan_key": "cash",
                "approval_date": "2026-05-10", "approval_basis": "shareholder_resolution",
                "cash_dividend_per_share": 2, "verification_status": "verified"}
        action = {"report_period": "2026-06-30", "event_stage": "implemented", "plan_key": "split",
                  "ex_date": "2026-09-01", "verification_status": "verified",
                  "bonus_shares_per_share": 1, "transfer_shares_per_share": 0}
        missing = annual_dividend_summary([base, action], "2026-11-27", 10, fiscal_year=2025)
        self.assertIsNone(missing["dividend_yield"])
        self.assertIn("基准日期待核对", missing["dividend_yield_issue"])
        for basis, expected in [("2026-05-10", 1), ("2026-09-01", 2)]:
            result = annual_dividend_summary([dict(base, share_basis_date=basis), action], "2026-11-27", 10, fiscal_year=2025)
            self.assertEqual(result["last_year_dividend"], expected)

    def test_unknown_or_unverified_bonus_does_not_publish_an_invented_yield(self):
        base = {"report_period": "2025-12-31", "event_stage": "implemented", "plan_key": "cash",
                "ex_date": "2026-05-10", "cash_dividend_per_share": 2, "verification_status": "verified"}
        for ratio in (None, "bad", -1):
            event = dict(base, bonus_shares_per_share=ratio, transfer_shares_per_share=0)
            self.assertIsNone(annual_dividend_summary([event], "2026-11-27", 10, fiscal_year=2025)["dividend_yield"])
        event = dict(base, bonus_shares_per_share=1, transfer_shares_per_share=0, verification_status="candidate")
        self.assertIsNone(annual_dividend_summary([event], "2026-11-27", 10, fiscal_year=2025)["dividend_yield"])

    def test_invalid_close_keeps_components_but_not_yield_and_year_never_falls_back(self):
        event = self.reviewed([{"report_period": "2025-12-31", "event_stage": "implemented",
                                "announcement_id": "cash", "ex_date": "2026-05-10", "cash_dividend_per_share": 2}])[0]
        self.assertIsNone(annual_dividend_summary([event], "2026-11-27", 10)["dividend_fiscal_year"])
        for close in (None, 0, -1, float("nan"), float("inf")):
            result = annual_dividend_summary([event], "2026-11-27", close, fiscal_year=2025)
            self.assertEqual(result["implemented_dividend_per_share"], 2)
            self.assertIsNone(result["dividend_yield"])


if __name__ == "__main__":
    unittest.main()
