"""Completed reference candles for causal strategy research; TDX files stay read-only."""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import unicodedata

from market_data import ADJUSTMENTS, CHART_PERIODS, DataError, TZ, now


def _name(value):
    return "".join(unicodedata.normalize("NFKC", value).lower().split()).replace("-", "")


def load_strategy_context(provider, boards, key, year, adjustment, period, anchor_date=None, refresh=False):
    if year != now().year or adjustment not in ADJUSTMENTS or period not in CHART_PERIODS:
        raise DataError("请选择今年的行情、有效复权方式与K线周期。")
    stock = next((row for row in provider.catalog()["stocks"] if row["key"] == key), None)
    if not stock:
        raise KeyError(key)
    try:
        anchor = dt.date.fromisoformat(anchor_date) if anchor_date else now().date()
        if anchor > now().date():
            raise ValueError
    except (ValueError, TypeError):
        raise DataError("策略参考行情的复权锚点日期无效。") from None
    result = {"version": 1, "key": key, "period": period, "adjustment": adjustment,
              "anchorDate": anchor.isoformat(), "stockDaily": {"bars": []}, "references": {}, "issues": []}
    issues = result["issues"]
    try:
        # Keep the actual clock cutoff; an intraday anchor is not a completed daily candle.
        daily, path = provider._daily_rows(stock, now(), history_days=960)
        stat = path.stat()
        rows = [row for row in daily if row["date"] <= anchor.isoformat()][-960:]
        effective_anchor = anchor.isoformat() if anchor_date else (rows[-1]["date"] if rows else anchor.isoformat())
        required = {row["date"] for row in rows} | ({effective_anchor} if adjustment == "qfq" else set())
        factors, details = ({}, {}) if adjustment == "none" or not rows else provider.factors(
            stock["code"], year, required, refresh)
        if adjustment != "none" and rows and any(day not in factors for day in required):
            raise DataError("本地复权因子缓存未覆盖策略参考日线，请先运行 03-refresh-factors.bat 刷新。")
        factor_anchor = factors[effective_anchor] if adjustment == "qfq" and rows else 1
        bars = [[row["date"], "15:00", *[round(row[field] / 100 * (factors[row["date"]] / factor_anchor if adjustment != "none" else 1), 6)
                  for field in ("open", "high", "low", "close")], row["volume"]] for row in rows]
        after = path.stat()
        if (stat.st_size, stat.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            raise DataError("个股参考日线正在更新，请稍后重试。")
        signature = [stat.st_size, stat.st_mtime_ns, adjustment, effective_anchor, sorted(factors.items())]
        result["stockDaily"] = {"bars": bars, "name": stock["name"], "factorAnchorDate": effective_anchor,
                                "signature": hashlib.sha256(repr(signature).encode()).hexdigest(), **details}
        if not bars:
            raise DataError("缺少已完成的个股参考日线，请在通达信下载日线。")
    except (OSError, DataError) as exc:
        message = str(exc) if isinstance(exc, DataError) else "缺少通达信个股日线，请下载日线后重试。"
        result["stockDaily"].update(error=message, bars=[])
        issues.append({"source": "daily", "reason": message})
    try:
        catalog = boards.catalog()["indices"]
    except (OSError, DataError, ValueError):
        catalog = []
    market_id = {"sh": "sh:000001", "sz": "sz:399001", "bj": "bj:899050"}[stock["exchange"]]
    market = next((row for row in catalog if row["id"] == market_id), {"id": market_id, "name": "对应大盘"})
    try:
        groups = provider.groups()["groups"]["industry"]
    except (OSError, DataError, ValueError):
        groups = []
    industries = sorted((row for row in groups if key in row["codes"] and row["id"] != "industry:unknown"),
                        key=lambda row: len(row["id"]), reverse=True)
    candidates = sorted((row for row in catalog if row.get("category", "").startswith("行业")),
                        key=lambda row: row.get("category") != "行业")
    industry = next((board for group in industries for board in candidates if _name(board["name"]) == _name(group["name"])), None)
    for source, board in (("market", market), ("industry", industry)):
        value = {"bars": [], "id": board["id"] if board else None, "name": board["name"] if board else "未匹配行业"}
        try:
            if board is None:
                raise DataError("未匹配到所属行业指数，请更新通达信行业分类与行业指数日线。")
            meta, rows = boards.daily(board["id"], history_days=960, cutoff_date=anchor)
            value.update(bars=[[row["date"], "15:00", *[row[field] / 100 for field in ("open", "high", "low", "close")], row["volume"]] for row in rows],
                         signature=meta["dailySignature"])
            if not rows:
                raise DataError("缺少" + board["name"] + "的已完成参考日线。")
        except (OSError, DataError) as exc:
            value.update(error=str(exc), bars=[])
            issues.append({"source": source, "reason": str(exc)})
        result["references"][source] = value
    result["calendar"] = sorted({row[0] for source in [result["stockDaily"], *result["references"].values()] for row in source["bars"]})
    result["signature"] = hashlib.sha256(json.dumps(result, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    return result
