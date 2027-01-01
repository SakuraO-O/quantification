import unittest
from unittest.mock import patch
import numpy as np
import pandas as pd
from codex.trend_observer.pe_history import calculate_pe_history, exchange_sessions
from codex.trend_observer.valuation_sources import fetch_eastmoney_stock_valuations, stock_valuation_at


class DailyValuationTest(unittest.TestCase):
    def frame(self, end="2026-12-11"):
        dates = pd.bdate_range("2025-01-01", end)
        return pd.DataFrame({"date":dates,"pe":np.full(len(dates),20.)})

    def compute(self, frame, **kwargs):
        sessions=pd.bdate_range("2015-01-01",frame.date.iloc[-1])
        return calculate_pe_history(frame,"CN",sessions=sessions,**kwargs)

    def test_midrank_current_included_and_calendar_year(self):
        frame=self.frame()
        values,info=self.compute(frame)
        self.assertTrue(np.isnan(values[239]))
        self.assertEqual(values[-1],50)
        self.assertEqual(info[-1]["status"],"partial")
        frame.loc[frame.index[-1],"pe"]=21
        values,info=self.compute(frame)
        self.assertAlmostEqual(values[-1],(len(frame)-.5)/len(frame)*100)
        frame.loc[frame.index[-1],"pe"]=np.nan
        self.assertEqual(self.compute(frame)[1][-1]["reason"],"当日PE缺失")

    def test_ten_vs_eleven_missing_and_suspension(self):
        frame=self.frame()
        frame.loc[30:39,"pe"]=np.nan
        self.assertIsNone(self.compute(frame)[1][-1]["break_start"])
        frame.loc[40,"pe"]=np.nan
        rank,meta=self.compute(frame)
        self.assertEqual(meta[-1]["start"],str(frame.date.iloc[41].date()))
        self.assertEqual(rank[-1],50)
        rank,meta=self.compute(frame,suspended_dates=[frame.date.iloc[35]])
        self.assertIsNone(meta[-1]["break_start"])
        frame.loc[len(frame)-20:len(frame)-1,"pe"]=np.nan
        self.assertEqual(self.compute(frame)[1][-1]["sample_count"],0)

    def test_240_samples_and_real_holidays(self):
        sessions=exchange_sessions("CN","2025-01-01","2026-12-11")
        self.assertNotIn(pd.Timestamp("2026-10-01"),sessions)
        self.assertIn(pd.Timestamp("2026-12-11"),sessions)
        frame=self.frame()
        # Dispersed missing samples do not constitute a break.
        frame.loc[frame.index[:-239],"pe"]=np.nan
        self.assertIsNotNone(self.compute(frame)[1][-1]["reason"])
        dates=pd.bdate_range("2015-12-10","2026-12-11")
        rank,meta=self.compute(pd.DataFrame({"date":dates,"pe":20.}))
        self.assertEqual(meta[-1]["status"],"full")
        self.assertGreaterEqual(meta[-1]["start"],"2016-12-11")

    def test_exact_sample_gate_and_no_future_inputs(self):
        frame=self.frame()
        frame.loc[:,"pe"]=np.nan
        selected=list(np.linspace(0,len(frame)-1,239,dtype=int))
        frame.loc[selected,"pe"]=20.
        self.assertEqual(self.compute(frame)[1][-1]["reason"],"有效PE样本不足240个")
        frame.loc[1,"pe"]=20.
        self.assertEqual(self.compute(frame)[0][-1],50)
        prefix=frame.iloc[:-10].copy()
        before=self.compute(prefix)[0]
        after=self.compute(frame)[0][:len(prefix)]
        np.testing.assert_allclose(before,after,equal_nan=True)

    def test_stock_valuations_do_not_add_an_unapproved_stock_percentile(self):
        from codex.trend_observer.analysis import enrich_history
        frame=self.frame();frame["close"]=20.
        result=enrich_history(frame,{"symbol":"sh600900","name":"stock","market":"CN","asset_type":"股票"})
        self.assertTrue(result.pe_percentile.isna().all())
        self.assertEqual(result.iloc[-1].pe,20.)

    def test_legacy_us_calculations_are_preserved(self):
        from codex.trend_observer.analysis import add_indicators,enrich_history
        frame=self.frame();frame["close"]=20.;frame["pe_percentile_override"]=75.
        for symbol in ["NDX100","SPX"]:
            result=enrich_history(frame,{"symbol":symbol,"name":symbol,"market":"US","asset_type":"指数"})
            np.testing.assert_allclose(result.pe_percentile,add_indicators(frame).pe_percentile,equal_nan=True)
            self.assertNotIn("pe_history",result)

    def test_source_pagination_and_nulls(self):
        class Response:
            def __init__(self,data):self.data=data
            def raise_for_status(self):pass
            def json(self):return self.data
        class Session:
            def __init__(self):self.calls=[]
            def get(self,url,**kwargs):
                self.calls.append(kwargs["params"])
                page=kwargs["params"]["pageNumber"]
                return Response({"success":True,"result":{"pages":2,"data":[{
                    "SECURITY_CODE":"600900","TRADE_DATE":f"2026-12-{12-page:02d}",
                    "PE_TTM":-2.345678 if page==1 else "--","PB_MRQ":0,
                    "TOTAL_MARKET_CAP":756312609601.56 if page==1 else 0}]}})
        session=Session()
        batch=fetch_eastmoney_stock_valuations(session,{"symbol":"sh600900"},"2025-12-11","2026-12-11")
        self.assertEqual(len(batch.observations),6)
        self.assertEqual(len(session.calls),2)
        self.assertIn(-2.345678,[r["value"] for r in batch.observations])
        self.assertIn(None,[r["value"] for r in batch.observations])
        self.assertIn(0,[r["value"] for r in batch.observations])
        caps = [r for r in batch.observations if r["valuation_type"] == "market_cap"]
        self.assertEqual([r["value"] for r in caps], [None, 756312609601.56])
        self.assertTrue(all(r["raw_field"] == "TOTAL_MARKET_CAP" for r in caps))

    def test_stock_exact_date_and_methods(self):
        rows=[{"trade_date":"2026-12-10","valuation_type":"pe","value":12,"source":"eastmoney","methodology":"PE_TTM"},
              {"trade_date":"2026-12-11","valuation_type":"pb","value":-1.2,"source":"eastmoney","methodology":"PB_MRQ"}]
        result=stock_valuation_at(rows,"2026-12-11")
        self.assertIsNone(result["pe"]["value"])
        self.assertEqual(result["pe"]["trade_date"],"2026-12-10")
        self.assertEqual(result["pb"]["value"],-1.2)
        rows[1]["methodology"]="PB_LF"
        self.assertIsNone(stock_valuation_at(rows,"2026-12-11")["pb"]["value"])

    def test_market_cap_requires_same_day_source_method_and_positive_cny_value(self):
        row = {"trade_date":"2026-12-11", "valuation_type":"market_cap",
               "value":756312609601.56,"source":"eastmoney","methodology":"TOTAL_MARKET_CAP",
               "fetched_at":"2026-12-11T11:00:00Z"}
        result = stock_valuation_at([row], "2026-12-11")["market_cap"]
        self.assertEqual(result["value"], row["value"])
        self.assertEqual(result["unit"], "CNY")
        for change in [{"trade_date":"2026-12-10"}, {"trade_date":"2026-12-12"},
                       {"source":"unknown"}, {"methodology":"NOTLIMITED_MARKETCAP_A"},
                       *({"value":v} for v in [None, 0, -1, float("nan"), float("inf")])]:
            with self.subTest(change=change):
                cap = stock_valuation_at([row | change], "2026-12-11")["market_cap"]
                self.assertIsNone(cap["value"])
                self.assertTrue(cap["issue"])


class StockStore:
    def __init__(self, prices):
        self.prices=prices
        self.rows={}
        self.watermark={}
        self.writes=0
        self.issues=[]
    def get_watermark(self,key):return self.watermark
    def save_watermark(self,row):self.watermark.update(row)
    def history(self,sid):return self.prices
    def select(self,*args,**kwargs):return list(self.rows.values())
    def save_ingestion_source_record(self,row):return "source-record"
    def save_valuation_rows(self,rows):
        self.writes+=len(rows)
        for row in rows:self.rows[(row["trade_date"],row["valuation_type"])]=row
    def record_quality_issue(self,*args):self.issues.append(args)


class StockIngestionTest(unittest.TestCase):
    def test_dynamic_daily_valuation_preserves_explicit_latest_day_scope(self):
        from datetime import datetime
        from zoneinfo import ZoneInfo
        from codex.trend_observer.ingestion import MarketSynchronizer
        from codex.trend_observer.valuation_sources import STOCK_METHODS, ValuationBatch

        dates = ["2025-12-11", "2026-12-10", "2026-12-11"]
        store = StockStore([{"trade_date":day, "close":20} for day in dates])
        for kind, field in STOCK_METHODS.items():
            store.rows[(dates[-2],kind)] = {"trade_date":dates[-2], "valuation_type":kind, "source":"eastmoney",
                                           "methodology":field, "value":10, "issue":None}
        observations = [{"trade_date":day,"valuation_type":kind,"raw_field":field,"value":10,"issue":None}
                        for day in dates[-2:] for kind, field in STOCK_METHODS.items()]
        asset = {"symbol":"sz000001", "market":"CN", "asset_type":"股票", "dynamic_observation":True}
        with patch("codex.trend_observer.ingestion.fetch_valuation_batch",return_value=
                   ValuationBatch("eastmoney","https://datacenter-web.eastmoney.com","test",observations)) as fetch:
            result = MarketSynchronizer(store).sync_stock_valuations(
                asset,now=datetime(2026,12,13,12,tzinfo=ZoneInfo("Asia/Shanghai")),force=True)
        self.assertEqual(result.status,"succeeded",result.message)
        self.assertEqual(fetch.call_args.kwargs["start_date"],dates[-2])
        self.assertEqual(fetch.call_args.kwargs["end_date"],dates[-1])
        self.assertEqual({row["trade_date"] for row in store.rows.values()},set(dates[-2:]))

    def test_independent_metrics_repair_and_repeat_are_idempotent(self):
        from datetime import datetime
        from zoneinfo import ZoneInfo
        from codex.trend_observer.ingestion import MarketSynchronizer
        from codex.trend_observer.valuation_sources import ValuationBatch
        asset={"symbol":"sh600900","market":"CN","asset_type":"股票"}
        prices=[{"trade_date":d.date().isoformat(),"close":20} for d in pd.bdate_range("2025-12-11","2026-12-11")]
        store=StockStore(prices)
        observations=[{"trade_date":p["trade_date"],"valuation_type":k,"raw_field":field,"value":10 if k=="pe" else 2,"issue":None}
            for p in prices for k,field in (("pe","PE_TTM"),("pb","PB_MRQ"),("market_cap","TOTAL_MARKET_CAP"))]
        missing=next(row for row in observations if row["valuation_type"]=="pb")
        missing.update(value=None,issue="PB缺失")
        starts=[]
        def fetch(asset,**kwargs):
            starts.append(kwargs["start_date"])
            return ValuationBatch("eastmoney","https://datacenter-web.eastmoney.com","test",[dict(row) for row in observations if row["trade_date"]>=kwargs["start_date"]])
        now=datetime(2026,12,13,12,tzinfo=ZoneInfo("Asia/Shanghai"))
        with patch("codex.trend_observer.ingestion.fetch_valuation_batch",side_effect=fetch):
            sync=MarketSynchronizer(store)
            first=sync.sync_stock_valuations(asset,now=now)
            self.assertEqual(first.status,"partial")
            self.assertIsNone(store.watermark["database_latest_date"])
            missing.update(value=2,issue=None)
            repaired=sync.sync_stock_valuations(asset,now=now)
            self.assertEqual(repaired.status,"succeeded")
            self.assertEqual(repaired.rows_changed,1)
            self.assertEqual(starts[1],"2025-12-11")
            repeated=sync.sync_stock_valuations(asset,now=now)
            self.assertEqual(repeated.rows_changed,0)
            self.assertEqual(starts[2],prices[-2]["trade_date"])
            self.assertEqual(store.watermark["database_latest_date"],"2026-12-11")

    def test_existing_pe_pb_watermark_does_not_skip_missing_market_cap_backfill(self):
        from datetime import datetime
        from zoneinfo import ZoneInfo
        from codex.trend_observer.ingestion import MarketSynchronizer
        from codex.trend_observer.valuation_sources import ValuationBatch
        prices=[{"trade_date":d,"close":20} for d in ["2025-12-11","2026-12-10","2026-12-11"]]
        store=StockStore(prices)
        for p in prices:
            for kind, field in (("pe","PE_TTM"),("pb","PB_MRQ")):
                store.rows[p["trade_date"],kind]={"trade_date":p["trade_date"],"valuation_type":kind,
                    "source":"eastmoney","methodology":field,"value":10,"issue":None}
        store.watermark={"database_latest_date":"2026-12-11","status":"normal"}
        observations=[{"trade_date":p["trade_date"],"valuation_type":kind,"raw_field":field,
                       "value":100000000 if kind=="market_cap" else 10,"issue":None}
            for p in prices for kind,field in (("pe","PE_TTM"),("pb","PB_MRQ"),("market_cap","TOTAL_MARKET_CAP"))]
        with patch("codex.trend_observer.ingestion.fetch_valuation_batch",return_value=
                   ValuationBatch("eastmoney","https://datacenter-web.eastmoney.com","test",observations)) as fetch:
            result=MarketSynchronizer(store).sync_stock_valuations({"symbol":"sh600900","market":"CN","asset_type":"股票"},
                now=datetime(2026,12,13,12,tzinfo=ZoneInfo("Asia/Shanghai")))
        self.assertEqual(fetch.call_args.kwargs["start_date"],"2025-12-11")
        self.assertEqual(result.status,"succeeded")
        self.assertEqual(result.rows_changed,3)
        self.assertEqual(len(store.rows),9)


class ValuationUpgradeTest(unittest.TestCase):
    def test_incomplete_backfill_never_relabels_signals_or_models(self):
        from unittest.mock import Mock
        from codex.trend_observer.valuation_upgrade import upgrade_valuations
        from codex.trend_observer.ingestion import SyncResult
        stock={"symbol":"sh600900","asset_type":"股票","market":"CN"}
        store=Mock()
        with patch("codex.trend_observer.valuation_upgrade.configured_assets",return_value=[stock]), \
             patch("codex.trend_observer.valuation_upgrade.MarketSynchronizer") as synchronizer, \
             patch("codex.trend_observer.valuation_upgrade.refresh_model") as refresh:
            synchronizer.return_value.sync_stock_valuations.return_value=SyncResult("sh600900","v","partial",10,5,message="PB缺失")
            with self.assertRaisesRegex(RuntimeError,"估值尚未补齐"):
                upgrade_valuations(store)
            synchronizer.return_value.recalculate_valuation_signals.assert_not_called()
            refresh.assert_not_called()
            store.finish_run.assert_called_once()


    def test_one_model_failure_does_not_block_other_assets_or_report_complete(self):
        from unittest.mock import Mock
        from codex.trend_observer.valuation_upgrade import upgrade_valuations
        from codex.trend_observer.ingestion import SyncResult
        assets=[{"symbol":"sh600900","asset_type":"股票","market":"CN"},
                {"symbol":"sh600036","asset_type":"股票","market":"CN"}]
        with patch("codex.trend_observer.valuation_upgrade.configured_assets",return_value=assets), \
             patch("codex.trend_observer.valuation_upgrade.MarketSynchronizer") as synchronizer, \
             patch("codex.trend_observer.valuation_upgrade.refresh_model",side_effect=[RuntimeError("timeout"),{}]) as refresh:
            synchronizer.return_value.sync_stock_valuations.return_value=SyncResult("stock","v","succeeded",10,0)
            synchronizer.return_value.recalculate_valuation_signals.return_value=100
            with self.assertRaisesRegex(RuntimeError,"sh600900"):
                upgrade_valuations(Mock())
            self.assertEqual(synchronizer.return_value.recalculate_valuation_signals.call_count,2)
            self.assertEqual(refresh.call_count,2)


class IndexBasisTest(unittest.TestCase):
    def test_receipt_dates_and_writer_label_aliases_do_not_reset_identical_pe_history(self):
        from codex.trend_observer.ingestion import _merge_valuation_history
        from codex.trend_observer.analysis import enrich_history
        from codex.trend_observer.valuation_sources import index_pe_comparison_basis
        for source,first,second in [("wind_manual","wind_index_pe_ttm_manual_import","Wind daily index valuation; generic headers crosschecked 2026-12-10"),
                                    ("csindex","provider_reported","official_rolling_pe_daily")]:
            self.assertEqual(index_pe_comparison_basis(source,first),index_pe_comparison_basis(source,second))
            dates=pd.bdate_range("2025-01-01","2026-12-11")
            rows=[{"trade_date":day.date().isoformat(),"source":source,"methodology":first if i<300 else second,"value":20.} for i,day in enumerate(dates)]
            frame=_merge_valuation_history(pd.DataFrame({"date":dates,"close":20.}),rows)
            frame.attrs['trading_sessions']=list(pd.bdate_range("2014-01-01","2026-12-11"))
            result=enrich_history(frame,{"name":"index","symbol":"test","asset_type":"指数","market":"CN"})
            self.assertEqual(result.iloc[-1].pe_percentile,50)
            self.assertEqual(result.iloc[-1].pe_history['sample_count'],len(dates))
            self.assertIsNone(result.iloc[-1].pe_history['break_start'])
        self.assertNotEqual(index_pe_comparison_basis("wind_manual","wind_index_pe_ttm_manual_import"),index_pe_comparison_basis("wind_manual","PE_LF"))

    def test_index_window_repair_never_fetches_or_touches_legacy_us_or_stocks(self):
        from unittest.mock import Mock
        from codex.trend_observer.valuation_upgrade import rebuild_index_signals
        assets=[{"symbol":s,"asset_type":t,"market":"CN"} for s,t in [("000300","指数"),("NDX100","指数"),("SPX","指数"),("sh600900","股票")]]
        with patch("codex.trend_observer.valuation_upgrade.active_assets",return_value=assets),patch("codex.trend_observer.valuation_upgrade.MarketSynchronizer") as sync:
            sync.return_value.recalculate_valuation_signals.return_value=500
            rebuild_index_signals(Mock())
            sync.return_value.recalculate_valuation_signals.assert_called_once_with(assets[0],None)
            sync.return_value.sync_stock_valuations.assert_not_called()
