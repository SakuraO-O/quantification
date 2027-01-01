from datetime import date
import unittest

import pandas as pd

from codex.trend_observer.assets import configured_assets, security_id
from codex.trend_observer.stock_directory import normalize_directory
from codex.trend_observer.stock_ranges import dividend_scope, finance_scope, price_start


class StockObservationTest(unittest.TestCase):
    def test_exchange_directory_preserves_codes_and_unknown_fields(self):
        frame = pd.DataFrame([{"A股代码": 1, "A股简称": "平安银行", "A股上市日期": pd.NaT}])
        row, = normalize_directory(frame, "sz")
        self.assertEqual(row["symbol"], "sz000001")
        self.assertEqual(row["security_id"], security_id("sz000001", "CN"))
        self.assertIsNone(row["listing_date"])
        self.assertIsNone(row["industry"])
        with self.assertRaisesRegex(ValueError, "冲突"):
            normalize_directory(pd.concat([frame, frame.assign(A股简称="名称冲突")]), "sz")
        with self.assertRaises(ValueError):
            normalize_directory(pd.DataFrame(), "sh")

    def test_listing_date_and_calendar_year_bounds(self):
        self.assertEqual(price_start(date(2024, 2, 29), 1), date(2023, 2, 28))
        self.assertEqual(price_start(date(2026, 12, 31), 5, "2026-06-01"), date(2026, 6, 1))

    def test_financial_target_omits_older_history_but_keeps_comparison_base(self):
        frame = pd.DataFrame({"REPORT_DATE": ["2012-12-31", "2022-12-31", "2023-12-31",
                                              "2025-12-31", "2026-09-30", "2027-03-31"]})
        scoped, _, _, coverage = finance_scope(frame, None, {}, 3, date(2026, 12, 31))
        self.assertEqual(list(scoped.REPORT_DATE), ["2022-12-31", "2023-12-31", "2025-12-31", "2026-09-30"])
        self.assertEqual(coverage["missing_annual_years"], [2024])
        self.assertNotIn("2022-12-31", coverage["periods"])
        _, _, _, all_history = finance_scope(frame, None, {}, None, date(2026, 12, 31))
        self.assertIn("2012-12-31", all_history["periods"])

    def test_dividends_retain_late_ex_dates_without_proving_annual_completeness(self):
        frame = pd.DataFrame({"报告期": ["2019-12-31", "2020-12-31", "2025-12-31"],
                              "除权除息日": ["2020-07-01", "2025-07-01", None]})
        scoped, coverage = dividend_scope(frame, 3, date(2026, 12, 31))
        self.assertEqual(list(scoped["报告期"]), ["2020-12-31", "2025-12-31"])
        self.assertFalse(coverage["annual_coverage_confirmed"])

    def test_regular_sync_excludes_initializing_stock_and_keeps_existing_assets(self):
        class Store:
            def stock_observation_settings(self):
                return {"new": {"publish_ready": False, "enabled": ["market"]}}

            def select(self, *_args, **_kwargs):
                return [{"security_id": "new", "symbol": "sz000001", "market": "CN", "asset_type": "股票"}]

        self.assertNotIn("sz000001", {row["symbol"] for row in configured_assets(Store())})
        self.assertEqual(configured_assets(Store(), include_initializing=True)[-1]["enabled"], ["market"])
