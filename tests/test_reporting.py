import unittest

from codex.trend_observer.reporting import reporting_metadata
from codex.trend_observer.dashboard_versions import DashboardPublisher


class ReportingTest(unittest.TestCase):
    def setUp(self):
        self.documents = [
            {"source_document_id": "2024", "document_type": "annual_report", "report_period": "2024-12-31", "announcement_date": "2025-03-28"},
            {"source_document_id": "2025", "document_type": "annual_report", "report_period": "2025-12-31", "announcement_date": "2026-04-28"},
            {"source_document_id": "q3", "document_type": "quarterly_report", "report_period": "2026-09-30", "announcement_date": "2026-10-28"},
            {"source_document_id": "proposal", "document_type": "dividend_proposal", "report_period": "2026-12-31", "announcement_date": "2026-11-20"},
        ]

    def test_reference_year_changes_only_after_annual_report_is_disclosed(self):
        before = reporting_metadata([], self.documents, "2026-04-27")
        after = reporting_metadata([], self.documents, "2026-04-28")
        self.assertEqual(before["dividend_reference_year"], 2024)
        self.assertEqual(before["latest_financial_report_period"], "2024-12-31")
        self.assertEqual(after["dividend_reference_year"], 2025)

    def test_latest_quarter_is_independent_of_dividend_and_assessment_year(self):
        result = reporting_metadata([], self.documents, "2026-11-27")
        self.assertEqual(result["latest_financial_report_period"], "2026-09-30")
        self.assertEqual(result["latest_financial_report_announcement_date"], "2026-10-28")
        self.assertEqual(result["dividend_reference_year"], 2025)

    def test_unknown_announcement_and_missing_report_do_not_invent_a_year(self):
        invalid = [{"source_document_id": "unknown", "document_type": "annual_report", "report_period": "2025-12-31"}]
        for cutoff in ("2026-11-27", None, "bad-date"):
            result = reporting_metadata([], invalid, cutoff)
            self.assertIsNone(result["dividend_reference_year"])
            self.assertIsNone(result["latest_financial_report_period"])

    def test_structured_regular_report_counts_but_future_fact_does_not(self):
        documents = [{"source_document_id": "structured", "document_type": "structured_financial_snapshot",
                      "announcement_date": "2026-10-28"}]
        facts = [{"source_document_id": "structured", "report_period": "2026-09-30", "is_current": True,
                  "period_type": "year_to_date", "announcement_date": "2026-10-28"}]
        self.assertEqual(reporting_metadata(facts, documents, "2026-11-27")["latest_financial_report_period"], "2026-09-30")
        facts[0]["announcement_date"] = "2026-12-01"
        self.assertIsNone(reporting_metadata(facts, documents, "2026-11-27")["latest_financial_report_period"])

    def test_fact_announcement_date_survives_missing_document_date(self):
        from codex.trend_observer.reporting import available_documents
        docs = [{"source_document_id":"wind", "document_type":"structured_financial_snapshot", "announcement_date":None}]
        facts = [{"source_document_id":"wind", "report_period":"2026-09-30", "is_current":True,
                  "period_type":"year_to_date", "announcement_date":"2026-10-31"}]
        self.assertEqual(reporting_metadata(facts, docs, "2026-11-27")["latest_financial_report_period"], "2026-09-30")
        self.assertEqual(len(available_documents(facts, docs, "2026-11-27")), 1)
        self.assertEqual(available_documents(facts, docs, "2026-10-30"), [])
        docs[0]["announcement_date"]="2026-12-01"
        self.assertEqual(available_documents(facts, docs, "2026-11-27"), [])


class PublishedDividendCompletenessTest(unittest.TestCase):
    def setUp(self):
        self.tables = {
            "source_documents": [{"source_document_id":"annual", "document_type":"annual_report", "report_period":"2025-12-31", "announcement_date":"2026-03-28"},
                                 {"source_document_id":"complete", "document_type":"dividend_approval", "report_period":"2025-12-31", "announcement_date":"2026-06-20"}],
            "financial_facts": [],
            "dividend_events": [],
            "dividend_year_reviews": [{"fiscal_year":2025,"status":"complete","source_document_id":"complete"}],
        }
        tables = self.tables
        class Store:
            def select(self, table, **kwargs): return tables[table]
            def get_watermark(self, key): return {"status":"normal", "last_success_at":"2026-11-27T19:00:00+08:00"}
        self.publisher = DashboardPublisher(Store())

    def publish_dividend(self, as_of="2026-11-27"):
        quarterly = self.publisher._quarterly("stock", as_of=as_of)
        record = {"quarterly":quarterly, **quarterly["reporting"]}
        return self.publisher._published_dividends({"security_id":"stock", "symbol":"sh600900"}, record, {"trade_date":as_of,"close":10})

    def test_year_completion_is_not_inferred_from_equality_or_missing_events(self):
        self.tables["dividend_year_reviews"][0]["status"] = "pending"
        self.assertIsNone(self.publish_dividend()["last_year_dividend"])
        self.assertIsNone(self.publish_dividend()["dividend_yield"])

    def test_explicit_complete_zero_year_does_not_require_a_profit_metric(self):
        self.tables["dividend_year_reviews"][0].update(zero_confirmed=True, evidence_scope={"full_year":True,"cash_dividend_conclusion":"zero"})
        result = self.publish_dividend()
        self.assertEqual(result["last_year_dividend"], 0)
        self.assertEqual(result["dividend_yield"], 0)
        self.assertEqual(result["dividend_fiscal_year"], 2025)

    def test_future_year_completion_cannot_turn_missing_dividends_into_zero(self):
        self.assertIsNone(self.publish_dividend("2026-05-01")["dividend_yield"])

    def test_new_proposal_invalidates_a_previously_complete_year(self):
        self.tables["dividend_events"] = [{"fiscal_year":2025,"report_period":"2025-12-31", "plan_key":"new",
                                          "event_stage":"proposal","announcement_date":"2026-10-28",
                                          "is_current":True,"verification_status":"verified", "cash_dividend_per_share":2}]
        result = self.publish_dividend()
        self.assertIsNone(result["last_year_dividend"])
        self.assertIsNone(result["dividend_yield"])

    def test_approved_components_do_not_depend_on_profit_availability(self):
        self.tables["dividend_events"] = [{"fiscal_year":2025,"report_period":"2025-12-31", "plan_key":"approved",
                                          "event_stage":"approved","announcement_date":"2026-06-10","approval_date":"2026-06-10",
                                          "approval_basis":"shareholder_resolution", "is_current":True,"verification_status":"verified",
                                          "cash_dividend_per_share":2,"cash_dividend_total":200}]
        result = self.publish_dividend()
        self.assertEqual(result["approved_dividend_per_share"], 2)
        self.assertEqual(result["dividend_yield"], 20)

    def test_missing_cash_total_only_blocks_payout_not_dps_or_yield(self):
        self.tables["dividend_events"] = [{"fiscal_year":2025,"report_period":"2025-12-31", "plan_key":"cash",
            "event_stage":"implemented","announcement_date":"2026-06-18","ex_date":"2026-06-26",
            "is_current":True,"verification_status":"verified", "cash_dividend_per_share":1,
            "cash_dividend_total":None,"bonus_shares_per_share":0,"transfer_shares_per_share":0}]
        result = self.publish_dividend()
        self.assertEqual(result["last_year_dividend"],1)
        self.assertEqual(result["dividend_yield"],10)
        self.assertEqual(result["approved_dividend_status"],"暂无记录")
        q=self.publisher._quarterly("stock",as_of="2026-11-27")["dividends"]["2025"]
        self.assertEqual(q["per_share"],1)
        self.assertIsNone(q["payout_ratio"])
        self.assertEqual(q["payout_issue"],"现金分红总额缺失")
        self.tables["dividend_year_reviews"]=[]
        partial=self.publish_dividend()
        self.assertIsNone(partial["last_year_dividend"])
        self.assertIsNone(partial["dividend_yield"])
        self.assertEqual(partial["implemented_dividend_per_share"],1)
        self.assertEqual(partial["dividend_detail_issue"],"已核验部分，全年分红事项待确认")

    def test_source_failure_or_newer_source_period_is_not_labeled_as_undisclosed(self):
        self.publisher.store.get_watermark = lambda key: {"status":"failed", "last_success_at":"2026-11-26"}
        result = self.publisher._reporting_issues({"symbol":"sh600900"}, {"latest_financial_report_period":"2026-09-30", "dividend_reference_year":2025}, "2026-11-27")
        self.assertIn("检查失败", result["latest_financial_report_issue"])
        self.assertNotIn("尚未披露", str(result))
        self.publisher.store.get_watermark = lambda key: {"status":"normal", "last_success_at":"2026-11-27", "source_latest_date":"2025-12-31"}
        result = self.publisher._reporting_issues({"symbol":"sh600900"}, {"latest_financial_report_period":"2025-09-30", "dividend_reference_year":2024}, "2026-11-27")
        self.assertIn("较新报告期", result["latest_financial_report_issue"])
        self.assertIn("暂沿用", result["dividend_reference_issue"])


if __name__ == "__main__":
    unittest.main()
