"""Durable stock backfills on the existing leased data worker."""

from dataclasses import asdict
from datetime import date, datetime, timedelta

from .config import MARKET_TIMEZONE
from .dashboard_versions import DashboardPublisher
from .fundamental_sources import FundamentalSynchronizer
from .freshness import expected_market_date
from .ingestion import MarketSynchronizer
from .pe_history import exchange_sessions
from .stock_ranges import price_start
from .valuation_sources import STOCK_METHODS, stock_value


def _market_coverage(store, asset, as_of, years):
    first = price_start(as_of, years, asset.get("listing_date")).isoformat()
    rows = store.history(asset["security_id"], first)
    qfq = {r["trade_date"] for r in rows if r["close"] and r["close"] > 0
           and r["adjustment_method"] == "qfq" and r["trade_date"] <= as_of.isoformat()}
    raw = {r["trade_date"] for r in rows if r.get("raw_close") and r["raw_close"] > 0}
    calendar = store.select("market_calendars", filters={
        "market": "eq.CN", "and": f"(trade_date.gte.{first},trade_date.lte.{as_of.isoformat()})",
    }, order="trade_date.asc")
    try:
        calendar_start = (date.fromisoformat(first) - timedelta(days=1)).isoformat()
        sessions = {day.date().isoformat() for day in exchange_sessions("CN", calendar_start, as_of.isoformat())
                    if day.date().isoformat() >= first}
        calendar_complete = True
    except (ValueError, ImportError):
        sessions = set()
        calendar_complete = len(calendar) == (as_of - datetime.fromisoformat(first).date()).days + 1
    for row in calendar:
        if row["is_trading_day"]:
            sessions.add(row["trade_date"])
        else:
            sessions.discard(row["trade_date"])
    missing = sorted((qfq | sessions) - (qfq & raw))
    return {"first": min(qfq, default=None), "last": max(qfq, default=None), "qfq_count": len(qfq),
            "paired_count": len(qfq & raw), "missing_dates": missing,
            "calendar_complete": calendar_complete}


def _run_source(store, asset, step, scope, now, as_of):
    if step in ("financial", "dividend"):
        return FundamentalSynchronizer(store).sync_category(asset, step, scope=(scope, as_of))
    sid = asset["security_id"]
    sync = MarketSynchronizer(store)
    if step == "market":
        result = asdict(sync.sync_asset(asset, now=now, retry=True, history_years=scope, cutoff=as_of))
        coverage = _market_coverage(store, asset, as_of, scope)
        if result["status"] != "failed" and (coverage["missing_dates"] or not coverage["calendar_complete"]):
            result.update(status="partial", message="行情覆盖有待补齐或缺少交易日历证据")
    else:
        rows = store.history(sid)
        dates = {r["trade_date"] for r in rows if r["close"] and r["close"] > 0 and r["trade_date"] <= as_of.isoformat()}
        if not dates:
            return {"status": "blocked", "message": "缺少对应的有效行情"}
        cutoff = max(dates)
        first = cutoff if scope == 0 else price_start(as_of, 1, asset.get("listing_date")).isoformat()
        result = asdict(sync.sync_stock_valuations(asset, now=now, latest_only=scope == 0, cutoff=as_of))
        values = store.select("valuation_daily", filters={"security_id": f"eq.{sid}", "trade_date": f"gte.{first}"})
        expected = {(day, key) for day in dates if day >= first for key in STOCK_METHODS}
        valid = {(r["trade_date"], r["valuation_type"]) for r in values
                 if r["valuation_type"] in STOCK_METHODS and r["methodology"] == STOCK_METHODS[r["valuation_type"]]
                 and stock_value(r["valuation_type"], r["value"]) is not None} & expected
        missing = expected - valid
        coverage = {"first": min((day for day, _ in valid), default=None),
                    "last": max((day for day, _ in valid), default=None), "observation_count": len(valid),
                    "missing_observation_count": len(missing)}
        if result["status"] != "failed" and (missing or (scope == 1 and min(dates) > first)):
            result.update(status="partial", message="估值或对应行情覆盖不足")
    return result | {"coverage": coverage}


def execute_stock_task(store, job):
    from .data_details import refresh_model
    sid = job["security_id"]
    lease = {"p_job": job["job_id"], "p_lease": job["lease_token"]}
    task = store.select("stock_observation_tasks", filters={"job_id": f"eq.{job['job_id']}"}, limit=1)[0]
    asset = store.select("securities", filters={"security_id": f"eq.{sid}"}, limit=1)[0] | {"provider": "tencent"}
    previous = getattr(store, "data_job_context", None)
    now = datetime.now(MARKET_TIMEZONE)
    def calendar(market, day):
        stored = store.calendar_is_trading_day(market, day)
        if stored is not None:
            return stored
        try:
            sessions = exchange_sessions(market, (day-timedelta(days=7)).isoformat(), day.isoformat())
            return day in {session.date() for session in sessions}
        except ValueError:
            return None

    as_of = date.fromisoformat(task["as_of"]) if task["as_of"] else expected_market_date("CN", now, calendar)
    steps = dict(task["steps"])

    def checkpoint(step, result):
        store.rpc("stock_task_checkpoint", lease | {"p_step": step, "p_result": result})
        steps[step] = result

    try:
        if not task["as_of"]:
            store.rpc("stock_task_checkpoint", lease | {"p_step": "anchor", "p_result": {"day": as_of}})
        for step in ("market", "valuation", "financial", "dividend"):
            if step not in task["ranges"] or (step in steps and steps[step]["status"] != "running"):
                continue
            child = None
            try:
                child = store.rpc("stock_task_begin_step", lease | {"p_step": step})
                checkpoint(step, {"status": "running"})
                store.data_job_context = (child["job_id"], child["lease_token"])
                result = _run_source(store, asset, step, task["ranges"][step], now, as_of)
            except Exception as exc:
                result = {"status": "failed", "error": str(exc)[:1200]}
            finally:
                store.data_job_context = previous
            if child:
                outcome = result if result["status"] != "blocked" else result | {"status": "skipped"}
                store.rpc("stock_task_finish_source", {"p_job": child["job_id"], "p_lease": child["lease_token"], "p_result": outcome})
            checkpoint(step, result)

        if "publish" not in steps or steps["publish"]["status"] == "running":
            try:
                checkpoint("ready", {})
            except Exception:
                checkpoint("publish", {"status": "blocked", "message": "等待有效行情"})
            else:
                try:
                    checkpoint("publish", {"status": "running"})
                    store.data_job_context = (job["job_id"], job["lease_token"])
                    refresh_model(store, sid)
                    version = DashboardPublisher(store).publish()
                    current = store.latest_complete_dashboard_version()
                    version_id = version["dashboard_version_id"]
                    if not current or current["dashboard_version_id"] != version_id or not any(
                        row["security_id"] == sid for row in current["payload"]["assets"]
                    ):
                        raise RuntimeError("当前正式快照未回读到目标股票或版本")
                    checkpoint("publish", {"status": "succeeded", "version_id": version_id})
                except Exception as exc:
                    checkpoint("publish", {"status": "failed", "error": str(exc)[:1200]})
        status = "failed" if steps["publish"]["status"] != "succeeded" else (
            "partial" if any(item.get("status") in ("failed", "partial", "blocked") for item in steps.values()) else "succeeded")
        return store.rpc("data_finish", lease | {"p_result": {"status": status}})
    finally:
        store.data_job_context = previous
