import unittest

from codex.trend_observer.annual import build_annual


def document(year, key=None, scope=None):
    return {
        "source_document_id": key or str(year), "report_period": f"{year}-12-31",
        "announcement_date": f"{year+1}-04-01", "document_type": "annual_report",
        "document_url": "https://static.cninfo.com.cn/example.pdf", "content_hash": "1"*64,
        "evidence_scope": scope or {},
    }


def fact(year, metric, value, unit="CNY", period_type="annual", **kwargs):
    return {
        "financial_fact_id": f"{year}/{metric}", "report_period": f"{year}-12-31",
        "metric_code": metric, "value": value, "unit": unit, "period_type": period_type,
        "is_current": True, "verification_status": "verified", "version": 1,
        "source_document_id": str(year), **kwargs,
    }


class AnnualStockTest(unittest.TestCase):
    def setUp(self):
        self.asset = {"security_id": "s", "industry_template": "utility_concession", "listing_date": "2022-01-05"}

    def build(self, facts, documents, events=(), reviews=()):
        return build_annual(self.asset, facts, events, documents, reviews, "2026-12-19")

    def test_short_history_preserves_internal_missing_year_and_hidden_base_year(self):
        documents = [document(y) for y in (2021, 2022, 2024, 2025, 2026)]
        facts = [fact(2021,"revenue",80), fact(2022,"revenue",100), fact(2024,"revenue",120),
                 fact(2025,"revenue",150), fact(2024,"net_profit",-5), fact(2025,"net_profit",10),
                 fact(2025,"roe",9,"percent"), fact(2024,"roe",7,"percent")]
        data = self.build(facts,documents)
        self.assertEqual(data["years"], [2022,2023,2024,2025])
        self.assertNotIn(2021,data["disclosed_years"])
        self.assertEqual(data["rows"]["2022"]["revenue_yoy"]["value"],25)
        self.assertIsNone(data["rows"]["2023"]["revenue"]["value"])
        self.assertIsNone(data["rows"]["2025"]["net_profit_yoy"]["value"])
        self.assertEqual(data["statistics"]["revenue"]["median"]["value"],120)
        self.assertAlmostEqual(data["statistics"]["revenue"]["cagr"]["value"],(1.5**(1/3)-1)*100)
        self.assertEqual(data["comparison"]["roe"]["value"],2)

    def test_free_cashflow_uses_cashflow_and_capex_and_gross_margin_uses_one_statement(self):
        facts = [fact(2025,"revenue",200),fact(2025,"statement_revenue",200),fact(2025,"operating_cost",80),
                 fact(2025,"net_profit",60),fact(2025,"operating_cashflow",90),fact(2025,"capital_expenditure",30),
                 fact(2025,"free_cashflow",999),fact(2025,"monetary_funds",0,period_type="quarter_end")]
        row = self.build(facts,[document(2025)])["rows"]["2025"]
        self.assertEqual(row["free_cashflow"]["value"],60)
        self.assertEqual(row["free_cashflow_to_profit"]["value"],1)
        self.assertEqual(row["gross_margin"]["value"],60)
        self.assertEqual(row["monetary_funds"]["value"],0)
        self.assertEqual(len(row["free_cashflow"]["review_dependencies"]),2)
        facts[-1]["verification_status"] = "candidate"
        self.assertEqual(self.build(facts,[document(2025)])["rows"]["2025"]["monetary_funds"]["reason"],"候选值待核实")

    def test_bank_facts_prefer_explicit_year_end_and_ignore_legacy_first_tier(self):
        self.asset["industry_template"] = "bank"
        facts = [fact(2025,"capital_ratio",16.51,"percent","quarter_end"),
                 fact(2025,"core_tier1_capital_ratio",14,"percent"),
                 fact(2025,"core_tier1_capital_ratio",14.16,"percent","quarter_end"),
                 fact(2025,"net_interest_margin",1.87,"percent")]
        row = self.build(facts,[document(2025)])["rows"]["2025"]
        self.assertEqual(row["core_tier1_capital_ratio"]["value"],14.16)
        self.assertEqual(row["net_interest_margin"]["value"],1.87)
        self.assertNotIn("free_cashflow",row)
        self.asset["industry_template"] = "insurance"
        self.assertNotIn("net_interest_margin",self.build(facts,[document(2025)])["rows"]["2025"])

    def test_dividend_correction_partial_amount_and_zero(self):
        facts = [fact(2025,"net_profit",200)]
        documents = [document(2025), document(2025,"scope",{key: True for key in
                     ("full_year","quarterly","interim","year_end","special","changes")})]
        event = {"plan_key":"final","is_current":True,"report_period":"2025-12-31","event_stage":"implemented",
                 "ex_date":"2026-06-01","announcement_date":"2026-05-28","cash_dividend_per_share":"0.5",
                 "cash_dividend_total":"80","verification_status":"verified","source_document_id":"2025"}
        review = {"fiscal_year":2025,"status":"complete","source_document_id":"scope"}
        data = self.build(facts,documents,[event],[review])["rows"]["2025"]
        self.assertEqual(data["payout_ratio"]["value"],40)
        old = {**event,"is_current":False}
        corrected = {**event,"cash_dividend_per_share":"0.6","cash_dividend_total":None}
        data = self.build(facts,documents,[old,corrected],[review])["rows"]["2025"]
        self.assertEqual(data["dividend_per_share"]["value"],0.6)
        self.assertIsNone(data["payout_ratio"]["value"])
        data = self.build(facts,documents,[event])["rows"]["2025"]
        self.assertEqual(data["dividend_per_share"]["value"],0.5)
        self.assertIsNone(data["payout_ratio"]["value"])
        self.assertIsNone(self.build(facts,documents)["rows"]["2025"]["dividend_per_share"]["value"])
        documents[1]["evidence_scope"]["cash_dividend_conclusion"] = "zero"
        row = self.build(facts,documents,[],[{**review,"zero_confirmed":True}])["rows"]["2025"]
        self.assertEqual(row["dividend_per_share"]["value"],0)
        self.assertEqual(row["payout_ratio"]["value"],0)

    def test_comparison_dividend_total_respects_complete_review(self):
        facts = [fact(2025,"net_profit",200), fact(2025,"operating_cashflow",400), fact(2025,"capital_expenditure",100)]
        docs = [document(2025), document(2025,"scope",{"full_year":True,"cash_dividend_conclusion":"zero"})]
        review = {"fiscal_year":2025,"status":"complete","source_document_id":"scope","zero_confirmed":True}
        row = self.build(facts, docs, (), [review])["rows"]["2025"]
        self.assertEqual(row["cash_dividend_total"]["value"],0)
        self.assertEqual(row["dividend_to_fcf"]["value"],0)
        row = self.build(facts, docs)["rows"]["2025"]
        self.assertIsNone(row["cash_dividend_total"]["value"])
        self.assertIsNone(row["dividend_to_fcf"]["value"])

    def test_confirmed_zero_with_stock_only_distribution(self):
        facts = [fact(2025, "net_profit", 200)]
        docs = [document(2025), document(2025, "scope", {
            "full_year": True, "cash_dividend_conclusion": "zero",
        })]
        review = {"fiscal_year": 2025, "status": "complete", "source_document_id": "scope", "zero_confirmed": True}
        transfer = {
            "plan_key": "transfer", "is_current": True, "report_period": "2025-12-31",
            "event_stage": "implemented", "ex_date": "2026-06-01", "announcement_date": "2026-05-28",
            "cash_dividend_per_share": "0", "cash_dividend_total": "0", "transfer_shares_per_share": "0.3",
            "verification_status": "verified", "source_document_id": "2025",
        }
        row = self.build(facts, docs, [transfer], [review])["rows"]["2025"]
        for metric in ("dividend_per_share", "payout_ratio"):
            self.assertEqual(row[metric]["value"], 0)
            self.assertEqual({source["document_id"] for source in row[metric]["sources"]}, {"2025", "scope"})

        for change in ({"cash_dividend_total": None}, {"verification_status": "candidate"},
                       {"ex_date": "2026-12-30"}, {"transfer_shares_per_share": 0}):
            with self.subTest(change=change):
                row = self.build(facts, docs, [{**transfer, **change}], [review])["rows"]["2025"]
                self.assertIsNone(row["dividend_per_share"]["value"])
                self.assertIsNone(row["payout_ratio"]["value"])
        row = self.build(facts, docs, [transfer])["rows"]["2025"]
        self.assertIsNone(row["dividend_per_share"]["value"])

        combined = {**transfer, "cash_dividend_per_share": "0.1", "cash_dividend_total": "20"}
        row = self.build(facts, docs, [combined], [review])["rows"]["2025"]
        self.assertEqual(row["dividend_per_share"]["value"], 0.1)
        self.assertIsNone(row["payout_ratio"]["value"])

    def test_a_restated_period_requires_an_explicit_comparable_base(self):
        latest = fact(2025,"deducted_net_profit",130,
                      review_data={"revision_basis":"restated_comparative","comparability_key":"same-statements"})
        previous = fact(2024,"deducted_net_profit",100)
        docs = [document(2024),document(2025)]
        result = self.build([previous,latest],docs)["rows"]["2025"]["deducted_net_profit_yoy"]
        self.assertIsNone(result["value"])
        self.assertEqual(result["reason"],"两年口径不可比")
        previous["review_data"] = {"comparability_key":"same-statements"}
        result = self.build([previous,latest],docs)["rows"]["2025"]["deducted_net_profit_yoy"]
        self.assertEqual(result["value"],30)

    def test_dated_verified_facts_survive_older_source_documents_with_no_date(self):
        facts = [fact(2025,"revenue",200,announcement_date="2026-04-30"),
                 fact(2025,"net_profit",60,announcement_date="2026-04-30")]
        doc = document(2025)
        doc.update(announcement_date=None,document_type="structured_financial_snapshot")
        result = self.build(facts,[doc])
        self.assertEqual(result["latest_year"],2025)
        self.assertEqual(result["rows"]["2025"]["revenue"]["value"],200)
        self.assertEqual(result["rows"]["2025"]["revenue"]["sources"][0]["announcement_date"],"2026-04-30")
