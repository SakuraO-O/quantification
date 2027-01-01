"""Normalize the official Shanghai and Shenzhen A-share directories."""

from __future__ import annotations

from datetime import date
from functools import lru_cache

import pandas as pd

from .assets import security_id


def _text(value) -> str | None:
    return None if pd.isna(value) else str(value).strip() or None


def _listing_date(value) -> str | None:
    try:
        return date.fromisoformat(str(value)[:10]).isoformat()
    except ValueError:
        return None


def normalize_directory(frame: pd.DataFrame, exchange: str) -> list[dict]:
    if exchange == "sh":
        code, name, listed = "证券代码", "证券简称", "上市日期"
    elif exchange == "sz":
        code, name, listed = "A股代码", "A股简称", "A股上市日期"
    else:
        raise ValueError("仅支持沪深交易所 A 股名录")
    if frame.empty or not {code, name}.issubset(frame.columns):
        raise ValueError("交易所未返回可识别的 A 股名录")

    rows = {}
    for item in frame.to_dict("records"):
        raw_code = _text(item[code])
        stock_name = _text(item[name])
        if raw_code is None or not raw_code.isascii() or not raw_code.isdecimal() or len(raw_code) > 6 or not stock_name:
            raise ValueError("交易所 A 股名录存在无效证券记录")
        symbol = exchange + raw_code.zfill(6)
        row = {
            "security_id": security_id(symbol, "CN"),
            "symbol": symbol,
            "name": stock_name,
            "listing_date": _listing_date(item.get(listed)),
            "industry": _text(item.get("所属行业")),
        }
        if symbol in rows and rows[symbol] != row:
            raise ValueError(f"交易所 A 股名录存在冲突记录：{symbol}")
        rows[symbol] = row
    return list(rows.values())


@lru_cache(maxsize=3)
def exchange_directory(board: str) -> tuple[dict, ...]:
    import akshare as ak

    if board == "深圳A股":
        return tuple(normalize_directory(ak.stock_info_sz_name_code(), "sz"))
    if board in ("主板A股", "科创板"):
        return tuple(normalize_directory(ak.stock_info_sh_name_code(board), "sh"))
    raise ValueError("不支持的 A 股名录")


def refresh_stock_directory(store) -> dict[str, int]:
    """Replace each board atomically after fetching and validating its directory."""
    updated, failures = {}, {}
    for board in ("主板A股", "科创板", "深圳A股"):
        try:
            updated[board] = store.rpc("stock_directory_replace", {"p_board": board, "p_items": exchange_directory(board)})
        except Exception as error:
            failures[board] = type(error).__name__
    if failures:
        raise RuntimeError(f"部分证券名录未更新：{failures}，已更新 {updated}")
    return updated
