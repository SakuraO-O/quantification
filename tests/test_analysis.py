import unittest

import numpy as np
import pandas as pd

from codex.trend_observer.analysis import add_indicators, daily_pe_percentile_periods, percentile_last, enrich_history, determine_mid_trend, determine_long_trend, determine_index_investment_advice, determine_overall_status, determine_short_trend, valuation_status
from codex.trend_observer.config import PE_MIN_PERIODS
from codex.trend_observer.dividends import calculate_dividend_yield


class AnalysisTest(unittest.TestCase):
    def test_daily_pe_period_uses_each_observation_window(self):
        frame = pd.DataFrame({
            "date": pd.date_range("2010-01-01", periods=300, freq="B"),
            "close": 10.0,
            "pe": [20.0] * 299 + [np.nan],
        })
        enriched = add_indicators(frame)
        labels = daily_pe_percentile_periods(enriched)
        self.assertEqual(labels[251], "近1年（历史不足10年）")
        self.assertEqual(labels[-1], "")

    def test_missing_current_pe_never_reuses_historical_percentile(self):
        values = np.arange(1, PE_MIN_PERIODS + 1, dtype=float)
        self.assertEqual(percentile_last(values), 100.0)
        self.assertTrue(np.isnan(percentile_last(np.append(values, np.nan))))
        frame = pd.DataFrame({
            "date": pd.date_range("2024-01-01", periods=len(values) + 1),
            "close": 10.0,
            "pe": np.append(values, np.nan),
        })
        self.assertTrue(np.isnan(add_indicators(frame).iloc[-1].pe_percentile))
        frame["pe_percentile_override"] = 75.0
        self.assertTrue(np.isnan(add_indicators(frame).iloc[-1].pe_percentile))

    def test_overall_statuses(self):
        cases = [
            ({"short_trend": "短期强势", "mid_trend": "中期上升", "long_trend": "长期上升"}, "强趋势"),
            ({"short_trend": "短期震荡", "mid_trend": "中期上升", "long_trend": "长期上升"}, "健康上升"),
            ({"short_trend": "短期震荡", "mid_trend": "中期修复", "long_trend": "长期上升"}, "趋势修复"),
            ({"short_trend": "短期震荡", "mid_trend": "中期上升", "long_trend": "长期修复"}, "趋势分歧"),
            ({"short_trend": "短期震荡", "mid_trend": "中期转弱", "long_trend": "长期上升"}, "趋势转弱"),
            ({"short_trend": "短期下跌", "mid_trend": "中期下跌", "long_trend": "长期下跌"}, "下跌通道"),
        ]
        for row, expected in cases:
            with self.subTest(expected=expected):
                self.assertEqual(determine_overall_status(pd.Series(row)), expected)

    def test_valuation_boundaries(self):
        cases = [
            (np.nan, "估值数据缺失"),
            (14.99, "极低估"),
            (15, "极低估"),
            (34.99, "低估"),
            (35, "低估"),
            (69.99, "合理"),
            (70, "合理"),
            (89.99, "高估"),
            (90, "高估"),
        ]
        for value, expected in cases:
            with self.subTest(value=value):
                self.assertEqual(valuation_status(value), expected)

    def test_short_trend_uses_dashboard_label(self):
        row = pd.Series({"close": 9.9, "MA20": 10.0, "ma20_slope_5d": -0.0101})
        self.assertEqual(determine_short_trend(row), "短期下跌")

    def test_mid_and_long_rules_follow_document_thresholds(self):
        for function, base, fast, slope_key, prefix, weak_limit in [
            (determine_mid_trend, "MA120", "MA60", "ma120_slope_20d", "中期", 0.005),
            (determine_long_trend, "MA200", "MA120", "ma200_slope_40d", "长期", -0.005),
        ]:
            # A rising fast MA excludes the separate full-downtrend condition.
            for slope, expected in [(weak_limit - 1e-8, "转弱"), (weak_limit, "修复"), (weak_limit + 1e-8, "修复")]:
                with self.subTest(prefix=prefix, slope=slope):
                    self.assertEqual(function({"close": 99, base: 100, fast: 101, slope_key: slope}), prefix + expected)
            self.assertEqual(function({"close": 99, base: 100, fast: 99, slope_key: -0.005001}), prefix + "下跌")
            self.assertEqual(function({"close": 101, base: 100, fast: 101, slope_key: 0.005001}), prefix + "上升")
            self.assertEqual(function({"close": 100, base: 100, fast: 101, slope_key: -0.01}), prefix + "修复")
            for key in ["close", base, fast, slope_key]:
                row = {"close": 99, base: 100, fast: 101, slope_key: -0.01}
                for invalid in [None, np.nan, np.inf]:
                    row[key] = invalid
                    self.assertEqual(function(row), "数据不足")
        for slope in [-0.01, 0.01]:
            self.assertEqual(determine_short_trend({"close": 101, "MA20": 100, "ma20_slope_5d": slope}), "短期震荡")
        self.assertEqual(determine_short_trend({"close": 100, "MA20": np.nan, "ma20_slope_5d": 0.01}), "数据不足")

    def test_year_to_date_uses_previous_calendar_year_last_close(self):
        frame = pd.DataFrame({"date": pd.to_datetime(["2023-12-28", "2023-12-29", "2024-01-02", "2024-12-31", "2025-01-02", "2027-01-04"]), "close": [75,80,100,110,121,150], "pe": 20.0})
        result = add_indicators(frame)
        self.assertTrue(np.isnan(result.iloc[0].return_ytd))
        self.assertEqual(result.iloc[2].return_ytd, 0.25)
        self.assertAlmostEqual(result.iloc[4].return_ytd, 0.1)
        self.assertTrue(np.isnan(result.iloc[5].return_ytd))
        stock_result = add_indicators(frame, use_previous_year_close=False)
        self.assertEqual(stock_result.iloc[2].return_ytd, 0)
        self.assertAlmostEqual(stock_result.iloc[3].return_ytd, 0.1)
        stock = {"name": "测试股票", "symbol": "stock", "market": "CN", "asset_type": "股票"}
        self.assertEqual(enrich_history(frame, stock).iloc[2].return_ytd, 0.25)
        frame.loc[1, "close"] = np.nan
        self.assertTrue(np.isnan(add_indicators(frame).iloc[2].return_ytd))

    def test_independent_trend_warmup_and_260_day_advice_gate(self):
        frame = pd.DataFrame({"date": pd.date_range("2025-01-01", periods=270, freq="B"), "close": np.linspace(100,200,270), "pe": 20.0, "pe_percentile_override": 40.0})
        asset = {"name": "测试指数", "symbol": "NDX100", "market": "US", "asset_type": "指数"}
        result = enrich_history(frame, asset)
        self.assertEqual(result.iloc[23].short_trend, "数据不足")
        self.assertNotEqual(result.iloc[24].short_trend, "数据不足")
        self.assertNotEqual(result.iloc[139].mid_trend, "数据不足")
        self.assertEqual(result.iloc[139].long_trend, "数据不足")
        self.assertEqual(result.iloc[239].investment_advice, "数据不足")
        self.assertEqual(result.iloc[258].investment_advice, "数据不足")
        self.assertEqual(result.iloc[259].investment_advice, "可新增")
        frame["pe"] = np.nan
        missing_pe = enrich_history(frame, asset)
        self.assertEqual(missing_pe.iloc[-1].investment_advice, "仅持有")
        self.assertEqual(missing_pe.iloc[-1].valuation_status, "估值数据缺失")

    def test_valuation_and_advice_have_separate_boundaries(self):
        for value, status in [(0,"极低估"),(15,"极低估"),(15.0001,"低估"),(35,"低估"),(35.0001,"合理"),(70,"合理"),(70.0001,"高估"),(90,"高估"),(90.0001,"极高估"),(100,"极高估")]:
            self.assertEqual(valuation_status(value), status)
        for value in [None, np.nan, np.inf, -1, 101]:
            self.assertEqual(valuation_status(value), "估值数据缺失")
        for value, advice in [(34.999,"优先新增"),(35,"可新增"),(59.999,"可新增"),(60,"仅持有")]:
            self.assertEqual(determine_index_investment_advice({"long_trend":"长期上升","mid_trend":"中期上升","pe_percentile":value}), advice)

    def test_dividend_yield(self):
        self.assertTrue(np.isnan(calculate_dividend_yield(np.nan, 10)))
        self.assertTrue(np.isnan(calculate_dividend_yield(1, 0)))
        self.assertEqual(calculate_dividend_yield(0.3, 10), 3.0)
        self.assertEqual(calculate_dividend_yield(0.51, 10), 5.1)


if __name__ == "__main__":
    unittest.main()
