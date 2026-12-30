"""Import human-reviewed figures from exact official disclosure files.

The manifest is a reviewed transcription, not a scraper's claim of accuracy.
Each source file is fetched and SHA-256 checked before any database write.
"""

from __future__ import annotations

from datetime import date, datetime, timezone
from decimal import Decimal
import hashlib
import re
from uuid import NAMESPACE_URL, uuid5
from urllib.parse import urlparse

import requests

from .annual import ANNUAL_PERCENT, ANNUAL_REVIEW_METRICS, POINT_METRICS
from .assets import security_id
from .quarterly import METRICS, _quarter
from .supabase_store import SupabaseStore


OFFICIAL_HOSTS = {
    "static.cninfo.com.cn", "dataclouds.cninfo.com.cn", "www.cninfo.com.cn", "www.sse.com.cn",
    "www.szse.cn", "disc.static.szse.cn",
}
ROLES = {"proposal", "authorization", "approval", "implementation", "correction"}


def _checked_date(value: str) -> str:
    return date.fromisoformat(str(value)).isoformat()


def _checked_amount(value: object) -> str:
    amount = Decimal(str(value))
    if not amount.is_finite():
        raise ValueError("金额必须是有限数字")
    return str(amount)


def _optional_amount(value: object) -> Decimal | None:
    return None if value is None else Decimal(str(value))


def _fetch_document(url: str) -> bytes:
    response = requests.get(url, timeout=(5, 30))
    response.raise_for_status()
    if urlparse(response.url).hostname not in OFFICIAL_HOSTS:
        raise ValueError("正式公告链接重定向到了非官方站点")
    if len(response.content) > 30_000_000:
        raise ValueError("正式公告超过30MB，请单独核对")
    return response.content


def import_quarterly_evidence(store: SupabaseStore, manifest: dict, fetch_document=_fetch_document) -> dict:
    """Verify the whole manifest first, then idempotently persist reviewed facts."""
    symbol, market = str(manifest["symbol"]), str(manifest["market"])
    sid = security_id(symbol, market)
    reviewer = str(manifest["reviewed_by"]).strip()
    if not reviewer:
        raise ValueError("缺少核验人")
    checked_at = datetime.now(timezone.utc).isoformat()
    documents = {}
    for item in manifest.get("documents", []):
        key, url = str(item["key"]), str(item["url"])
        parsed = urlparse(url)
        if parsed.scheme != "https" or parsed.hostname not in OFFICIAL_HOSTS:
            raise ValueError(f"非正式公告直达链接：{url}")
        digest = str(item["sha256"]).lower()
        if not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError(f"公告哈希格式错误：{key}")
        if hashlib.sha256(fetch_document(url)).hexdigest() != digest:
            raise ValueError(f"公告文件已变化或哈希不符：{key}")
        if key in documents:
            raise ValueError(f"重复公告键：{key}")
        documents[key] = {
            "security_id": sid, "source": parsed.hostname,
            "source_record_id": str(item["announcement_id"]),
            "title": str(item["title"]), "document_type": str(item["document_type"]),
            "report_period": _checked_date(item["report_period"]),
            "announcement_date": _checked_date(item["announcement_date"]),
            "document_url": url, "content_hash": digest,
            "evidence_scope": item.get("evidence_scope", {}),
            "normalized_facts": [],
        }
    facts = []
    for item in manifest.get("facts", []):
        metric, period = str(item["metric_code"]), _checked_date(item["report_period"])
        if (metric not in METRICS and metric not in ANNUAL_REVIEW_METRICS) or item["document"] not in documents:
            raise ValueError("财报指标或公告键无效")
        q = _quarter(period)
        independent = metric == "roe" and item["period_type"] == "single_quarter"
        point = metric in POINT_METRICS and item["period_type"] == "quarter_end"
        if metric in ANNUAL_REVIEW_METRICS and (q != 4 or item["period_type"] !=
                                               ("quarter_end" if metric in POINT_METRICS else "annual")):
            raise ValueError("年度新增指标必须使用完整年报或年末期间")
        unit = METRICS[metric][1] if metric in METRICS else "percent" if metric in ANNUAL_PERCENT else "CNY"
        if q is None or (not independent and not point and item["period_type"] != ("annual" if q == 4 else "year_to_date")):
            raise ValueError("财报报告期与累计/年度口径不一致")
        if metric == "asset_liability_ratio":
            item = dict(item, period_type="quarter_end")
        metadata = item.get("period_metadata") or {}
        if independent:
            from .data_details import independent_roe
            evidence = {**metadata, "metric_code": metric, "period_type": "single_quarter", "report_period": period, "unit": "percent", "value": _checked_amount(item["value"])}
            probe = {"report_period": period, "metric_code": metric, "period_type": "single_quarter", "source_document_id": item["document"],
                     "value": _checked_amount(item["value"]), "review_data": {"revision_basis": metadata.get("revision_basis")}}
            if not independent_roe(probe, {item["document"]: {"normalized_facts": [evidence]}}):
                raise ValueError("单季ROE缺少期间、未年化、加权或修订依据")
        if metric in ANNUAL_REVIEW_METRICS and not (documents[item["document"]]["document_type"] in
                                                  ("annual_report", "financial_report")):
            raise ValueError("年度新增指标需正式年报或审计财报")
        if metric == "capital_expenditure" and Decimal(_checked_amount(item["value"])) < 0:
            raise ValueError("资本开支使用正向支出额")
        document = documents[item["document"]]
        comparative = metadata.get("revision_basis") in ("reported_comparative", "restated_comparative")
        if comparative and (q != 4 or document["document_type"] != "annual_report"
                            or document["report_period"] <= period or item["period_type"] not in ("annual", "quarter_end")
                            or (metadata["revision_basis"] == "restated_comparative" and not metadata.get("comparability_key"))):
            raise ValueError("年报比较数据缺少明确的比较期间或修订口径")
        if not comparative and document["report_period"] != period:
            raise ValueError("财报数值的报告期与正式公告不一致")
        facts.append({**item, "report_period": period, "unit": unit, "value": _checked_amount(item["value"])})
        documents[item["document"]]["normalized_facts"].append({**metadata, "metric_code": metric,
          "report_period": period,"period_type": item["period_type"],"value": _checked_amount(item["value"]),"unit": unit})
    events = []
    for item in manifest.get("dividends", []):
        period = _checked_date(item["report_period"])
        refs = item["documents"]
        roles = {ref["role"] for ref in refs}
        if not refs or any(ref["key"] not in documents or ref["role"] not in ROLES for ref in refs):
            raise ValueError("分红公告依据不完整")
        stage = item["event_stage"]
        if stage not in ("proposal", "approved", "implemented"):
            raise ValueError("未知分红阶段")
        if not str(item.get("plan_key") or "").strip():
            raise ValueError("分红方案缺少稳定键")
        if not isinstance(item.get("supersedes_candidates"), list):
            raise ValueError("须列明本方案替代的候选公告编号；没有时填写空列表")
        per_share = Decimal(_checked_amount(item["cash_dividend_per_share"]))
        raw_total = item.get("cash_dividend_total")
        total_basis = {"method": "disclosed_total"}
        if raw_total is None:
            shares = Decimal(_checked_amount(item.get("participating_shares")))
            share_document = item.get("participating_shares_document")
            if shares <= 0 or shares != shares.to_integral_value() or not any(
                    r["key"] == share_document and r["role"] in {"approval", "implementation", "correction"} for r in refs):
                raise ValueError("缺少同方案实际参与分配股数及正式依据")
            if documents[share_document]["report_period"] != period:
                raise ValueError("参与分配股数的公告所属报告期不符")
            raw_total = per_share * shares
            total_basis = {"method": "participating_shares", "participating_shares": str(shares),
                           "participating_shares_document": share_document}
        cash_total = Decimal(_checked_amount(raw_total))
        if per_share < 0 or cash_total < 0:
            raise ValueError("分红金额不能为负")
        if stage == "approved" and item.get("approval_basis") not in (
            "shareholder_resolution", "shareholder_authorized_board"
        ):
            raise ValueError("已批准方案缺少批准方式")
        if stage == "approved" and (
            "approval" not in roles or
            (item.get("approval_basis") == "shareholder_authorized_board" and "authorization" not in roles)
        ):
            raise ValueError("已批准方案缺少批准或授权依据")
        if stage == "implemented" and "implementation" not in roles:
            raise ValueError("已实施方案缺少实施公告")
        if item.get("share_basis_date"):
            _checked_date(item["share_basis_date"])
        if stage == "implemented":
            _checked_date(item["ex_date"])
            for field in ("bonus_shares_per_share", "transfer_shares_per_share"):
                if Decimal(_checked_amount(item[field])) < 0:
                    raise ValueError("送转股比例不能为负")
        if int(item["fiscal_year"]) != date.fromisoformat(period).year:
            raise ValueError("分红所属年度与报告期不一致")
        approval_date = item.get("approval_date")
        if approval_date:
            approval_date = _checked_date(approval_date)
        elif stage == "approved":
            approval_date = max(documents[ref["key"]]["announcement_date"] for ref in refs if ref["role"] == "approval")
        events.append({**item, "cash_dividend_total": str(cash_total), "report_period": period,
                       "cash_total_basis": total_basis, "approval_date": approval_date})
    reviews = []
    for item in manifest.get("year_reviews", []):
        if item["document"] not in documents or item["status"] not in ("pending", "authorization_only", "complete"):
            raise ValueError("年度分红核验依据无效")
        reviews.append(item)

    fact_keys = [(item["report_period"], item["metric_code"], item["period_type"]) for item in facts]
    plan_keys = [str(item["plan_key"]) for item in events]
    if len(fact_keys) != len(set(fact_keys)) or len(plan_keys) != len(set(plan_keys)):
        raise ValueError("核验清单含重复的财报指标或分红方案")

    # Fetch histories once. A ten-year review can contain hundreds of facts;
    # one REST query per fact made a normal import unnecessarily slow.
    fact_history: dict[tuple[str, str], list[dict]] = {}
    for row in store.select("financial_facts",
                            select="financial_fact_id,report_period,metric_code,period_type,value,version,source_document_id,verification_status,is_current",
                            filters={"security_id": f"eq.{sid}"}, order="report_period.asc,metric_code.asc,version.asc"):
        fact_history.setdefault((str(row["report_period"]), row["metric_code"]), []).append(row)
    event_history: dict[str, list[dict]] = {}
    candidates: dict[str, list[dict]] = {}
    for row in store.select("dividend_events",
                            select="dividend_event_id,announcement_id,fiscal_year,plan_key,version,event_stage,report_period,approval_basis,approval_date,review_data,cash_dividend_per_share,cash_dividend_total,source_document_id,ex_date,bonus_shares_per_share,transfer_shares_per_share,share_basis_date,is_current,verification_status",
                            filters={"security_id": f"eq.{sid}"}, order="dividend_event_id.asc"):
        if row.get("plan_key"):
            event_history.setdefault(str(row["plan_key"]), []).append(row)
        if row.get("verification_status") == "candidate":
            candidates.setdefault(str(row["announcement_id"]), []).append(row)
    superseded = set()
    for item in events:
        for announcement_id in item["supersedes_candidates"]:
            rows = candidates.get(str(announcement_id), [])
            if not rows or any(int(row["fiscal_year"]) != int(item["fiscal_year"]) for row in rows):
                raise ValueError(f"待关联候选分红不存在或所属年度不符：{announcement_id}")
            superseded.add(str(announcement_id))
    for item in reviews:
        if item["status"] == "complete" and any(
            row.get("is_current") and str(row["announcement_id"]) not in superseded
            for rows in candidates.values() for row in rows
            if int(row["fiscal_year"]) == int(item["fiscal_year"])
        ):
            raise ValueError(f"{item['fiscal_year']}年仍有未关联的候选分红，不能标记核验完成")

    saved = store.upsert("source_documents", list(documents.values()), "source,source_record_id,content_hash")
    ids = {(row["source_record_id"], row["content_hash"]): row["source_document_id"] for row in saved}
    document_ids = {key: ids[(row["source_record_id"], row["content_hash"])] for key, row in documents.items()}
    written = {"facts": 0, "dividends": 0, "reviews": 0}
    for item in facts:
        history = fact_history.get((item["report_period"], item["metric_code"]), [])
        prior = next((row for row in history if row.get("is_current") and row.get("period_type") == item["period_type"]), None)
        document_id = document_ids[item["document"]]
        if (prior and Decimal(str(prior["value"])) == Decimal(item["value"])
                and prior["source_document_id"] == document_id
                and prior.get("verification_status") == "verified"):
            continue
        comparative = (item.get("period_metadata") or {}).get("revision_basis") in ("reported_comparative", "restated_comparative")
        if (item["metric_code"] in ANNUAL_REVIEW_METRICS or comparative) and hasattr(store, "rpc"):
            if prior is None:
                observed = store.observe_review_fact("financial", sid, {
                    "report_period": item["report_period"], "metric_code": item["metric_code"],
                    "period_type": item["period_type"], "unit": item["unit"], "value": item["value"],
                    "announcement_date": documents[item["document"]]["announcement_date"],
                }, document_id)
                prior = store.select("financial_facts", filters={"financial_fact_id": f"eq.{observed['id']}"}, limit=1)[0]
            request_id = str(uuid5(NAMESPACE_URL, f"{prior['financial_fact_id']}:{document_id}:{item['value']}"))
            result = store.rpc("financial_save", {"p_payload": {
                "request_id": request_id, "id": prior["financial_fact_id"], "version": prior["version"],
                "mode": "edit", "value": item["value"], "evidence_id": document_id,
            }, "p_actor": reviewer})
            written["facts"] += not result.get("replayed", False)
            continue
        created = store.insert("financial_facts", {
            "security_id": sid, "report_period": item["report_period"], "metric_code": item["metric_code"],
            "value": item["value"], "unit": item["unit"],
            "period_type": item["period_type"], "announcement_date": documents[item["document"]]["announcement_date"],
            "source_document_id": document_id, "version": max((int(row["version"]) for row in history), default=0) + 1,
            "verification_status": "verified", "verified_by": reviewer, "verified_at": checked_at,
            "is_current": False,
            "review_data": {key: (item.get("period_metadata") or {}).get(key)
                            for key in ("revision_basis", "comparability_key")},
        })[0]
        try:
            if prior:
                store.patch("financial_facts", {"financial_fact_id": f"eq.{prior['financial_fact_id']}"}, {"is_current": False})
            store.patch("financial_facts", {"financial_fact_id": f"eq.{created['financial_fact_id']}"}, {"is_current": True})
        except Exception:
            if prior:
                store.patch("financial_facts", {"financial_fact_id": f"eq.{prior['financial_fact_id']}"}, {"is_current": True})
            raise
        written["facts"] += 1
    for item in events:
        key = str(item["plan_key"])
        def retire_candidates() -> None:
            for announcement_id in item["supersedes_candidates"]:
                store.patch("dividend_events",
                    {"security_id": f"eq.{sid}", "announcement_id": f"eq.{announcement_id}"},
                    {"is_current": False, "superseded_by_plan_key": key})
        history = event_history.get(key, [])
        prior = next((row for row in history if row.get("is_current")), None)
        refs = item["documents"]
        main_id = document_ids[refs[-1]["key"]]
        amount = _checked_amount(item["cash_dividend_per_share"])
        total = _checked_amount(item["cash_dividend_total"])
        total_basis = dict(item["cash_total_basis"])
        if total_basis.get("participating_shares_document"):
            total_basis["participating_shares_document"] = document_ids[total_basis["participating_shares_document"]]
        if (prior and prior["verification_status"] == "verified"
                and prior["event_stage"] == item["event_stage"]
                and Decimal(str(prior["cash_dividend_per_share"])) == Decimal(amount)
                and prior["cash_dividend_total"] is not None
                and Decimal(str(prior["cash_dividend_total"])) == Decimal(total)
                and prior["report_period"] == item["report_period"]
                and prior.get("approval_basis") == item.get("approval_basis")
                and prior.get("approval_date") == item.get("approval_date")
                and (item["cash_total_basis"]["method"] == "disclosed_total" or
                     (prior.get("review_data") or {}).get("cash_total_basis") == total_basis)
                and prior.get("ex_date") == item.get("ex_date")
                and prior.get("share_basis_date") == item.get("share_basis_date")
                and _optional_amount(prior.get("bonus_shares_per_share"))
                    == _optional_amount(item.get("bonus_shares_per_share"))
                and _optional_amount(prior.get("transfer_shares_per_share"))
                    == _optional_amount(item.get("transfer_shares_per_share"))
                and prior["source_document_id"] == main_id):
            retire_candidates()
            continue
        created = store.insert("dividend_events", {
            "security_id": sid, "fiscal_year": int(item["fiscal_year"]), "report_period": item["report_period"],
            "plan_key": key, "version": max((int(row["version"]) for row in history), default=0) + 1,
            "event_stage": item["event_stage"], "announcement_id": documents[refs[-1]["key"]]["source_record_id"],
            "cash_dividend_per_share": amount, "cash_dividend_total": total,
            "approval_basis": item.get("approval_basis"), "approval_date": item.get("approval_date"),
            "review_data": {"cash_total_basis": total_basis}, "ex_date": item.get("ex_date"),
            "bonus_shares_per_share": item.get("bonus_shares_per_share"),
            "transfer_shares_per_share": item.get("transfer_shares_per_share"),
            "share_basis_date": item.get("share_basis_date"),
            "announcement_date": documents[refs[-1]["key"]]["announcement_date"],
            "source_document_id": main_id, "verification_status": "verified",
            "verified_by": reviewer, "verified_at": checked_at, "is_current": False,
        })[0]
        store.insert("dividend_event_sources", [
            {"dividend_event_id": created["dividend_event_id"],
             "source_document_id": document_ids[ref["key"]], "evidence_role": ref["role"]}
            for ref in refs
        ])
        try:
            if prior:
                store.patch("dividend_events", {"dividend_event_id": f"eq.{prior['dividend_event_id']}"}, {"is_current": False})
            store.patch("dividend_events", {"dividend_event_id": f"eq.{created['dividend_event_id']}"}, {"is_current": True})
        except Exception:
            if prior:
                store.patch("dividend_events", {"dividend_event_id": f"eq.{prior['dividend_event_id']}"}, {"is_current": True})
            raise
        retire_candidates()
        written["dividends"] += 1
    for item in reviews:
        store.upsert("dividend_year_reviews", {
            "security_id": sid, "fiscal_year": int(item["fiscal_year"]), "status": item["status"],
            "source_document_id": document_ids[item["document"]],
            "reviewed_by": reviewer, "reviewed_at": checked_at,
            "zero_confirmed": documents[item["document"]].get("evidence_scope", {}).get("cash_dividend_conclusion") == "zero",
            "evidence_scope": documents[item["document"]].get("evidence_scope", {}),
        }, "security_id,fiscal_year")
        written["reviews"] += 1
    return written
