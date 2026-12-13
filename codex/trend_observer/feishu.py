"""Feishu message rendering and webhook delivery."""

import base64
import hashlib
import hmac
import os
import time
from datetime import datetime

import pandas as pd
import requests

from .config import DISCLAIMER, FEISHU_KEYWORD, HTTP_TIMEOUT
from .config import MARKET_TIMEZONE


def format_overall_status(value):
    if value in {"强趋势", "健康上升"}:
        return f"✅{value}"
    if value == "下跌通道":
        return f"❌{value}"
    return value or "--"


def _dashboard_assets(payload, asset_type):
    return [row for row in payload.get("assets", []) if row.get("asset_type") == asset_type]


def format_dashboard_version_message(version):
    """Render the V2 morning report from a completed dashboard version only."""

    payload = version.get("payload", version)
    latest_date = payload.get("latest_market_date") or "--"
    business_date = version.get("business_date") or latest_date
    lines = [f"{FEISHU_KEYWORD} | 趋势观察晨报 | {business_date}", ""]
    for label, timestamp in (("本页发布于", version.get("generated_at")), ("最近成功检查", version.get("checked_at"))):
        if timestamp:
            shown = pd.Timestamp(timestamp).tz_convert(MARKET_TIMEZONE).strftime("%Y-%m-%d %H:%M")
            lines.append(f"{label} {shown}（北京时间）")
    for market in ("CN", "HK", "US"):
        dates = sorted({str(row.get("last_valid_trade_date") or row.get("trade_date"))[:10]
                        for row in payload.get("assets", []) if row.get("market") == market
                        and (row.get("last_valid_trade_date") or row.get("trade_date"))})
        if dates:
            label = {"CN":"A股", "HK":"港股", "US":"美股"}[market]
            lines.append(f"{label}行情截至 {dates[0] if len(dates) == 1 else dates[0] + '～' + dates[-1]}")
    lines.append("")
    issues = (version.get("completeness") or {}).get("asset_issues") or []
    if issues:
        labels = "、".join(
            f"{item.get('symbol', '--')}（{item.get('reason', '数据延迟')}）"
            for item in issues if isinstance(item, dict)
        )
        lines.extend([f"⚠️ 数据延迟：{labels or '部分资产'}。延迟资产的最新指标已置空，历史数据仍可查看。", ""])
    for row in _dashboard_assets(payload, "指数"):
        if row.get("data_status") == "delayed":
            lines.extend([f"{row['name']}（{row['symbol']}）｜最新数据延迟｜历史截至 {row.get('last_valid_trade_date') or '--'}", ""])
            continue
        close = "--" if pd.isna(row.get("close")) else f"{float(row['close']):.2f}"
        daily_return = "--" if pd.isna(row.get("daily_return")) else f"{float(row['daily_return']) * 100:+.2f}%"
        pe = "--" if pd.isna(row.get("pe")) else f"{float(row['pe']):.2f}"
        pe_pct = "--" if pd.isna(row.get("pe_percentile")) else f"{float(row['pe_percentile']):.2f}%"
        coverage = row.get("pe_history") or {}
        if coverage.get("status") == "partial":
            pe_pct += f"（历史不足10年，{coverage.get('start')}～{coverage.get('end')}）"
        elif coverage.get("reason"):
            pe_pct += f"（{coverage['reason']}）"
        lines.extend(
            [
                f"{row['name']}（{row['symbol']}）｜{row.get('trade_date') or row.get('date') or '--'}｜收盘 {close}｜涨幅 {daily_return}",
                f"趋势：{row.get('short_trend') or '--'}｜{row.get('mid_trend') or '--'}｜{row.get('long_trend') or '--'}",
                f"综合：{format_overall_status(row.get('overall_status'))}｜建议：{row.get('investment_advice') or '--'}",
                f"估值：PE {pe}｜百分位 {pe_pct}｜{row.get('valuation_status') or '--'}",
                "",
            ]
        )
    for row in _dashboard_assets(payload, "股票"):
        if row.get("data_status") == "delayed":
            lines.append(f"{row['name']}（{row['symbol']}）｜最新数据延迟｜历史截至 {row.get('last_valid_trade_date') or '--'}")
            continue
        dividend_yield = row.get("dividend_yield")
        if pd.isna(dividend_yield) or not (float(dividend_yield) < 3 or float(dividend_yield) > 5):
            continue
        close = "--" if pd.isna(row.get("close")) else f"{float(row['close']):.2f}"
        daily_return = "--" if pd.isna(row.get("daily_return")) else f"{float(row['daily_return']) * 100:+.2f}%"
        lines.extend(
            [
                f"{row['name']}（{row['symbol']}）｜{row.get('trade_date') or row.get('date') or '--'}｜收盘 {close}｜涨幅 {daily_return}",
                f"趋势：{row.get('short_trend') or '--'}｜{row.get('mid_trend') or '--'}｜{row.get('long_trend') or '--'}",
                f"综合：{format_overall_status(row.get('overall_status'))}｜股息率：{float(dividend_yield):.2f}%",
                "",
            ]
        )
    lines.extend(["", DISCLAIMER])
    return "\n".join(lines)


def format_delay_message(missing_datasets, now=None):
    now = now or datetime.now(MARKET_TIMEZONE)
    details = "、".join(missing_datasets) if missing_datasets else "必要行情或计算结果"
    return f"{FEISHU_KEYWORD} | 趋势观察数据延迟 | {now:%Y-%m-%d}\n\n{details}尚未形成完整数据版本，完整晨报将在数据就绪后补发。"


def send_text_message(text):
    """Send a text payload and return its HTTP status for dispatch recording."""

    webhook_url = os.getenv("FEISHU_WEBHOOK_URL", "").strip()
    if not webhook_url:
        raise RuntimeError("未设置 FEISHU_WEBHOOK_URL，无法发送飞书通知。")
    payload = {"msg_type": "text", "content": {"text": text}}
    secret = os.getenv("FEISHU_SECRET", "").strip()
    if secret:
        timestamp = str(int(time.time()))
        key = f"{timestamp}\n{secret}".encode("utf-8")
        payload.update({"timestamp": timestamp, "sign": base64.b64encode(hmac.new(key, digestmod=hashlib.sha256).digest()).decode("utf-8")})
    response = requests.post(webhook_url, json=payload, timeout=HTTP_TIMEOUT)
    response.raise_for_status()
    result = response.json()
    if result.get("code", result.get("StatusCode", 0)) != 0:
        raise RuntimeError(f"飞书通知发送失败: {result}")
    return response.status_code
