"""Explicit release backfill; does not fetch prices, fundamentals, or send messages."""
from .assets import active_assets, configured_assets, security_id
from .ingestion import MarketSynchronizer
from .data_details import refresh_model


def upgrade_valuations(store):
    sync = MarketSynchronizer(store)
    assets = configured_assets(store)
    run = store.start_run("valuation_sync", "manual")
    failures = []
    changed = 0
    for asset in assets:
        if asset["asset_type"] != "股票" or "valuation" not in asset.get("enabled", ("valuation",)):
            continue
        result = sync.sync_stock_valuations(asset)
        changed += result.rows_changed
        store.add_run_item(run, dataset_key=result.dataset_key, status=result.status,
            rows_received=result.rows_received, rows_changed=result.rows_changed,
            first_affected_date=result.first_affected_date, message=result.message)
        print(f"{asset['symbol']} stock valuation: {result.status}, changed={result.rows_changed}, {result.message}", flush=True)
        if result.status not in ("succeeded", "skipped") or not result.rows_received:
            failures.append(asset["symbol"])
    store.finish_run(run, "partial" if failures else "succeeded", {"changed_rows": changed, "failed": failures})
    if failures:
        raise RuntimeError("估值尚未补齐，未升级信号与模型：" + ",".join(failures))
    failures = []
    for asset in assets:
        try:
            count = sync.recalculate_valuation_signals(asset, None)
            if not count:
                raise RuntimeError("缺少行情事实：" + asset["symbol"])
            if asset["asset_type"] == "股票":
                refresh_model(store, security_id(asset["symbol"], asset["market"]))
            print(f"{asset['symbol']} stored-fact signal rebuild: {count}", flush=True)
        except Exception as exc:
            failures.append(asset["symbol"])
            print(f"{asset['symbol']} rebuild failed: {type(exc).__name__}: {exc}", flush=True)
    if failures:
        raise RuntimeError("以下对象未完成升级，未发布快照：" + ",".join(failures))


def rebuild_index_signals(store):
    """Repair only daily-index windows from stored facts, without source calls."""
    sync, failures = MarketSynchronizer(store), []
    for asset in active_assets():
        if asset["asset_type"] != "指数" or asset["symbol"] in {"NDX100", "SPX"}:
            continue
        try:
            count = sync.recalculate_valuation_signals(asset, None)
            if not count:
                raise RuntimeError("缺少行情事实")
            print(f"{asset['symbol']} daily index window rebuilt: {count}", flush=True)
        except Exception as exc:
            failures.append(asset["symbol"])
            print(f"{asset['symbol']} rebuild failed: {exc}", flush=True)
    if failures:
        raise RuntimeError("指数窗口尚未完成重算：" + ",".join(failures))
