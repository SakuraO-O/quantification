import copy
import unittest
from contextlib import nullcontext
from datetime import datetime
from unittest.mock import Mock, patch
from zoneinfo import ZoneInfo

import pandas as pd
from codex.trend_observer.assets import active_assets, security_id
from codex.trend_observer.data_details import build_detail_model, execute_job, independent_roe, refresh_model, drain_jobs
from codex.trend_observer.ingestion import MarketSynchronizer
from codex.trend_observer.supabase_store import SupabaseStore
from test_quarterly import fact, event
from test_v2_regressions import RepairStore


class DataDetailsTest(unittest.TestCase):
    def roe(self, period="2026-06-30", basis="single_quarter"):
        row = dict(fact(period, "roe", "5.123456"), financial_fact_id="roe-id", unit="percent", period_type=basis,
                   review_data={"revision_basis":"original_report"})
        source = {"metric_code":"roe", "report_period":period, "period_type":basis, "value":"5.123456", "unit":"percent",
                  "period_start":"2026-04-01", "period_end":period, "annualized":False, "roe_method":"weighted", "revision_basis":"original_report"}
        return row, {"report":{"source_document_id":"report", "normalized_facts":[source]}}

    def test_independent_roe_requires_exact_value_full_period_and_comparable_revision(self):
        row, docs = self.roe()
        self.assertTrue(independent_roe(row, docs))
        for field, value in [("value","5.1"),("annualized",True),("period_start","2026-01-01"),
                             ("roe_method","simple"),("revision_basis","latest_available"),("unit","ratio")]:
            changed = copy.deepcopy(docs);changed["report"]["normalized_facts"][0][field] = value
            self.assertFalse(independent_roe(row, changed), field)

    def test_single_roe_never_subtracts_cumulative_percentage_and_q1_needs_metadata(self):
        cumulative = [fact("2026-03-31","roe",5), fact("2026-06-30","roe",12)]
        result = build_detail_model(cumulative, [], [], [], [], [])
        self.assertTrue(all(row["cells"]["roe"]["value"] is None for row in result["single_rows"]))
        row, docs = self.roe()
        result = build_detail_model(cumulative + [row], [], list(docs.values()), [], [], [])
        self.assertEqual(next(r for r in result["single_rows"] if r["quarter"] == 2)["cells"]["roe"]["value"], "5.123456")
        q1, docs = self.roe("2026-03-31", "year_to_date")
        docs["report"]["normalized_facts"][0]["period_start"] = "2026-01-01"
        self.assertTrue(independent_roe(q1, docs))
        only = build_detail_model([q1], [], list(docs.values()), [], [], [])
        self.assertEqual(only['single_rows'][0]['cells']['roe']['value'], "5.123456")

    def test_per_share_annual_result_survives_missing_total_and_unverified_profit(self):
        plan = event(2025,"plan","implemented",0.5,None)
        plan.update(bonus_shares_per_share=0,transfer_shares_per_share=0,ex_date="2026-06-01", approval_basis="implementation_notice", dividend_event_id="plan-id",
                    verification_status="candidate",review_data={"amount_status":"verified","total_status":"candidate"})
        reviews = [{"fiscal_year":2025,"status":"complete","source_document_id":"annual","scope_checked":True}]
        result = build_detail_model([fact("2025-12-31","net_profit",100,verified=False)], [plan], [], reviews,
                                    [{"trade_date":"2026-12-01","raw_close":10}], [])
        annual = result["annual_rows"][0]
        self.assertEqual(annual["last_year_dividend"], 0.5)
        self.assertIsNone(annual["payout_ratio"])

    def test_new_maintenance_payload_preserves_legacy_annual_gates(self):
        plan = event(2025,'proposal','proposal',1,100)
        plan.update(bonus_shares_per_share=0,transfer_shares_per_share=0,verification_status='candidate',dividend_event_id='candidate')
        model=build_detail_model([fact('2025-12-31','net_profit',100,verified=False)],[plan],[],[],[],[])
        annual=model['annual_rows'][0]
        self.assertIsNone(annual['last_year_dividend'])
        self.assertIsNone(annual['payout_ratio'])
        self.assertEqual(annual['maintenance']['last_year_dividend'],1)
        self.assertEqual(annual['maintenance']['profit_value'],100)
        self.assertIsNone(annual['maintenance']['payout_ratio'])

    def test_single_result_reasons_follow_current_then_previous_input_priority(self):
        q1 = fact("2026-03-31","net_profit",100,verified=False)
        q2 = fact("2026-06-30","net_profit",300,verified=False)
        def cell(rows):
            return next(r for r in build_detail_model(rows,[],[],[],[],[])["single_rows"] if r["quarter"] == 2)["cells"]["net_profit"]
        self.assertEqual(cell([q2])["reason"],"待核实")
        q2["verification_status"]="verified"
        self.assertEqual(cell([q2])["reason"],"缺前值")
        self.assertEqual(cell([q1,q2])["reason"],"前期待核实")
        q2["value"]=None
        self.assertEqual(cell([q1,q2])["reason"],"本期缺失")

    def test_no_record_or_legacy_year_completion_cannot_prove_zero(self):
        reviews = [{"fiscal_year":2025,"status":"complete","source_document_id":"annual","scope_checked":True}]
        result = build_detail_model([], [], [], reviews, [], [])
        self.assertIsNone(result["annual_rows"][0]["last_year_dividend"])
        self.assertIsNone(result["annual_rows"][0]["quote_day"])

    def test_calculation_uses_atomic_inputs_and_rejects_changed_snapshot(self):
        store = Mock()
        inputs = dict(input_hash="before", input_revisions={"financial":1,"amount":1,"payout":1,"market":1}, facts=[], events=[], documents=[], reviews=[], prices=[], signals=[])
        store.rpc.side_effect = [inputs, False]
        with self.assertRaisesRegex(RuntimeError,"输入发生变化"):
            refresh_model(store,"sid")
        self.assertEqual(store.rpc.call_args_list[1].args[1]["p_hash"], "before")

    def test_category_execution_only_fetches_requested_source_and_restores_context(self):
        asset = next(a for a in active_assets() if a["asset_type"] == "股票")
        sid = security_id(asset["symbol"],asset["market"])
        job = dict(job_id="job",lease_token="lease",security_id=sid,category="financial",operation="fetch")
        store = Mock();store.data_job_context = ("outer","lease")
        store.rpc.side_effect = lambda name, args: "before" if name == "data_input_hash" else args
        with patch("codex.trend_observer.fundamental_sources.FundamentalSynchronizer") as sync, patch("codex.trend_observer.data_details.refresh_model") as calculate:
            sync.return_value.sync_category.return_value = {"status":"succeeded"}
            execute_job(store,job)
            sync.return_value.sync_category.assert_called_once_with(asset,"financial")
            calculate.assert_called_once_with(store,sid)
        self.assertEqual(store.data_job_context,("outer","lease"))
        self.assertEqual(store.rpc.call_args.args[1]["p_result"]["status"],"succeeded")

    def test_fetch_failure_after_changed_inputs_is_partial_and_not_success(self):
        asset = next(a for a in active_assets() if a["asset_type"] == "股票")
        job = dict(job_id="job",lease_token="lease",security_id=security_id(asset["symbol"],asset["market"]),category="dividend",operation="fetch")
        store = Mock();store.data_job_context = None;store.rpc.side_effect = ["before", "after", {}]
        with patch("codex.trend_observer.fundamental_sources.FundamentalSynchronizer") as sync:
            sync.return_value.sync_category.side_effect = RuntimeError("upstream timeout")
            execute_job(store,job)
        self.assertEqual(store.rpc.call_args.args[1]["p_result"]["status"],"partial")
        self.assertIsNone(store.data_job_context)

    def test_connection_check_does_not_write_or_recalculate(self):
        asset = next(a for a in active_assets() if a["asset_type"] == "股票")
        job = dict(job_id="job",lease_token="lease",security_id=security_id(asset["symbol"],asset["market"]),category="financial",operation="check")
        store = Mock();store.data_job_context = None
        with patch("codex.trend_observer.fundamental_sources.FundamentalSource.public") as source, patch("codex.trend_observer.data_details.refresh_model") as calculate:
            execute_job(store,job)
            source.return_value.finance.assert_called_once()
            calculate.assert_not_called()
            store.upsert.assert_not_called()

    def test_scheduled_sources_keep_partial_failure_visible_to_existing_batch_consumers(self):
        from codex.trend_observer.data_details import scheduled_source
        asset = next(a for a in active_assets() if a["asset_type"] == "股票")
        store=Mock();store.rpc.side_effect=[{"job_id":"j"},{"job_id":"j"}]
        store.select.return_value=[{"state":"partial","result":{"error":"partial write"}}]
        with patch("codex.trend_observer.data_details.execute_job"):
            self.assertEqual(scheduled_source(store,asset,"financial").status,"failed")

    def test_scheduled_fundamentals_isolates_objects_and_preserves_existing_cadence(self):
        from codex.trend_observer.fundamental_sources import FundamentalSynchronizer
        from codex.trend_observer.ingestion import SyncResult
        asset = next(a for a in active_assets() if a["asset_type"] == "股票")
        store=Mock(spec=SupabaseStore);store.start_run.return_value="run"
        with patch("codex.trend_observer.data_details.scheduled_source") as source, patch("codex.trend_observer.fundamental_sources._window_is_due",return_value=False):
            result=FundamentalSynchronizer(store).sync_assets([asset])
            source.assert_not_called();self.assertEqual(result[0].status,"skipped")
        with patch("codex.trend_observer.data_details.scheduled_source",side_effect=[TimeoutError("db"),SyncResult(asset['symbol'],"dividend","succeeded")]):
            result=FundamentalSynchronizer(store).sync_assets([asset],force=True)
            self.assertEqual([r.status for r in result],["failed","succeeded"])
            self.assertEqual(store.finish_run.call_args.args[1],"partial")

    def test_single_job_drain_does_not_run_other_objects(self):
        store=Mock();store.rpc.return_value={"job_id":"chosen"}
        with patch("codex.trend_observer.data_details.execute_job") as run:
            drain_jobs(store,"chosen")
            run.assert_called_once()
            store.rpc.assert_called_once_with("data_claim",{"p_job":"chosen"})

    def test_raw_fetch_failure_keeps_old_provenance_when_adjusted_prices_change(self):
        asset = next(a for a in active_assets() if a["asset_type"] == "股票")
        dates = pd.bdate_range(end="2026-09-11",periods=280)
        frame = pd.DataFrame({"date":dates,"open":10.,"high":10.,"low":10.,"close":10.,"volume":101.,"pe":float("nan")})
        frame.attrs.update(source_provider="eastmoney",adjustment_method="qfq")
        class Store(RepairStore, SupabaseStore):
            def __init__(self):
                RepairStore.__init__(self,asset,frame);self.snapshots=[]
            def history(self,sid):
                return [dict(row, volume=100.,raw_close=10.,raw_close_source="old-provider",raw_close_source_record_id="old-id") for row in super().history(sid)]
            def save_ingestion_source_record(self,row):
                self.snapshots.append(row);return "fresh-qfq"
        store = Store()
        with patch("codex.trend_observer.ingestion.make_session",return_value=nullcontext(object())), patch("codex.trend_observer.ingestion.fetch_history",return_value=frame), patch("codex.trend_observer.ingestion.fetch_unadjusted_stock_history",side_effect=TimeoutError("unavailable")):
            result=MarketSynchronizer(store).sync_asset(asset,now=datetime(2026,9,11,18,tzinfo=ZoneInfo("Asia/Shanghai")),force=True)
        self.assertEqual(result.status,"succeeded")
        self.assertEqual([s["data_type"] for s in store.snapshots],["market_daily"])
        self.assertTrue(all(r["raw_close_source_record_id"] == "old-id" for r in store.saved_market))
        self.assertTrue(all(r["volume_unit"] is None for r in store.saved_market))


class SavedProjectionTest(unittest.TestCase):
    def test_single_saved_result_can_be_initialized_without_source_fetch_or_recalculation(self):
        from codex.trend_observer.data_details import project_saved_model
        store = Mock();store.rpc.side_effect=[{'input_hash':'same','input_revisions':{'financial':1}},True]
        store.select.return_value=[{'input_hash':'same','payload':{'single_rows':[]},'calculation_version':'existing'}]
        self.assertTrue(project_saved_model(store,'sid'))
        self.assertEqual(store.rpc.call_args.args[0],'data_store_result_v2')
        self.assertEqual(store.rpc.call_args.args[1]['p_version'],'existing')
        store=Mock();store.rpc.return_value={'input_hash':'new','input_revisions':{}}
        store.select.return_value=[{'input_hash':'old'}]
        self.assertFalse(project_saved_model(store,'sid'));self.assertEqual(store.rpc.call_count,1)

    def test_projection_cli_accepts_only_one_valid_stock(self):
        from codex.trend_observer.cli import parse_args
        self.assertEqual(parse_args(['data-project','--symbol','sh600900']).symbol,'sh600900')
        with self.assertRaises(SystemExit):parse_args(['data-project'])
