"""Strategy signal timeline & T-10 / T+1..T+10 return statistics."""
from __future__ import annotations

from collections import OrderedDict
import datetime as dt
import hashlib
import json
import math
import re
import statistics
import threading
import uuid

import numpy as np

from comparison_baseline_stats import calendar_dates
from csv_exports import csv_bytes
from market_data import ADJUSTMENTS, DataError, TZ, now, valid_factor
from quotes import DAILY, daily_date
from search_utils import matches_stock, normalize_search

ALGORITHM_VERSION = 1
HORIZONS = tuple(str(i) for i in range(1, 11))
STRATEGIES = {
    "ma60_up_ma5_pullback_ma10": {
        "id": "ma60_up_ma5_pullback_ma10",
        "name": "MA60向上 · 5日均线回踩10日线",
        "description": "60日均线向上，5日均线从上方回踩并贴近10日均线。",
    }
}
_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_CODE_RE = re.compile(r"^\d{6}$")


def is_st_or_delisting(name):
    """Return True if a stock name indicates ST, *ST or delisting risk."""
    text = str(name or "").strip().upper()
    return text.startswith(("ST", "*ST", "S*ST", "SST", "退市")) or text.endswith("退")


def _parse_iso_date(value, label):
    if value in (None, ""):
        return None
    if not isinstance(value, str) or not _DATE_RE.fullmatch(value):
        raise DataError(f"{label}须为 YYYY-MM-DD 格式。")
    try:
        dt.date.fromisoformat(value)
    except ValueError:
        raise DataError(f"{label}不是有效日期。") from None
    return value


def normalize_params(payload):
    """Validate and normalize strategy signal timeline scan parameters."""
    if not isinstance(payload, dict):
        raise DataError("请求参数必须为 JSON 对象。")
    strategy = payload.get("strategy", "ma60_up_ma5_pullback_ma10")
    if not isinstance(strategy, str) or strategy not in STRATEGIES:
        raise DataError("不支持的策略类型。")

    def _int(name, default, minimum, maximum, label):
        val = payload.get(name, default)
        if type(val) is not int or not minimum <= val <= maximum:
            raise DataError(f"{label}须为 {minimum}—{maximum} 的整数。")
        return val

    def _float(name, default, minimum, maximum, label):
        val = payload.get(name, default)
        if type(val) not in (int, float) or not math.isfinite(val) or not minimum <= float(val) <= maximum:
            raise DataError(f"{label}须为 {minimum}—{maximum} 的数值。")
        return float(val)

    def _bool(name, default, label):
        val = payload.get(name, default)
        if type(val) is not bool:
            raise DataError(f"{label}须为布尔值。")
        return val

    fast = _int("fast", 5, 1, 60, "快线周期")
    mid = _int("mid", 10, 2, 120, "回踩线周期")
    trend = _int("trend", 60, 3, 250, "趋势线周期")
    if not (fast < mid < trend):
        raise DataError("均线周期须满足快线＜回踩线＜趋势线。")
    slope_days = _int("slopeDays", 1, 1, 60, "趋势向上跨度")
    near_pct = _float("nearPct", 1.0, 0.0, 20.0, "贴近上沿容差%")
    below_pct = _float("belowPct", 0.0, 0.0, 20.0, "允许跌破下沿%")
    dedupe_consecutive = _bool("dedupeConsecutive", False, "连续日去重")
    days = _int("days", 120, 1, 480, "时间窗口天数")
    start_date = _parse_iso_date(payload.get("startDate"), "开始日期")
    end_date = _parse_iso_date(payload.get("endDate"), "结束日期")
    if start_date and end_date and start_date > end_date:
        raise DataError("开始日期不能晚于结束日期。")
    adjust = payload.get("adjust", "qfq")
    if not isinstance(adjust, str) or adjust not in ADJUSTMENTS:
        raise DataError("复权方式须为 qfq、hfq 或 none。")
    exclude_st = _bool("excludeSt", True, "排除ST/退市")
    exclude_bj = _bool("excludeBj", True, "排除北交所")
    raw_codes = payload.get("codes")
    codes = None
    if raw_codes is not None:
        if not isinstance(raw_codes, list):
            raise DataError("codes 须为6位股票代码数组。")
        seen = set()
        codes = []
        for item in raw_codes:
            key = item.get("key") if isinstance(item, dict) else item
            if not isinstance(key, str) or not _CODE_RE.fullmatch(key):
                raise DataError("codes 须包含有效的6位股票代码。")
            if key not in seen:
                seen.add(key)
                codes.append(key)
    return {
        "strategy": strategy,
        "fast": fast,
        "mid": mid,
        "trend": trend,
        "slopeDays": slope_days,
        "nearPct": near_pct,
        "belowPct": below_pct,
        "dedupeConsecutive": dedupe_consecutive,
        "days": days,
        "startDate": start_date,
        "endDate": end_date,
        "adjust": adjust,
        "excludeSt": exclude_st,
        "excludeBj": exclude_bj,
        "codes": codes,
    }


def rolling_sma(values, period):
    """Compute exact-window SMA without cumulative drift or bridging invalid bars."""
    out = [None] * len(values)
    if period <= 0 or len(values) < period:
        return out
    valid_run = 0
    for i, value in enumerate(values):
        if value is None or not math.isfinite(value) or value <= 0:
            valid_run = 0
            continue
        valid_run += 1
        if valid_run >= period:
            out[i] = math.fsum(values[i - period + 1:i + 1]) / period
    return out


def summarize_returns(items):
    """Aggregate return statistics over a list of outcome dicts."""
    valid_values = [
        item["returnPct"]
        for item in items
        if item.get("status") == "valid" and isinstance(item.get("returnPct"), (int, float)) and math.isfinite(item["returnPct"])
    ]
    valid = len(valid_values)
    up = sum(1 for v in valid_values if v > 0)
    down = sum(1 for v in valid_values if v < 0)
    flat = valid - up - down
    pending = sum(1 for item in items if item.get("status") == "pending")
    missing = sum(1 for item in items if item.get("status") == "missing")
    return {
        "total": len(items),
        "valid": valid,
        "pending": pending,
        "missing": missing,
        "up": up,
        "down": down,
        "flat": flat,
        "upRate": (up / valid * 100.0) if valid else None,
        "downRate": (down / valid * 100.0) if valid else None,
        "mean": (math.fsum(valid_values) / valid) if valid else None,
        "median": statistics.median(valid_values) if valid else None,
        "min": min(valid_values) if valid else None,
        "max": max(valid_values) if valid else None,
    }


def evaluate_stock_series(stock, ordered_bars, factors_by_day, params, calendar, calendar_pos, timeline_set):
    """Evaluate MA60-up & MA5-pullback-to-MA10 signals and T-10 / T+1..T+10 returns for one stock."""
    adjust = params["adjust"]
    days = [day for day, _ in ordered_bars]
    anchor_factor = 1.0
    if adjust == "qfq":
        for day, close_raw in reversed(ordered_bars):
            factor = factors_by_day.get(day)
            if close_raw is not None and valid_factor(day, factor):
                anchor_factor = factor
                break

    adj_closes = []
    for day, close_raw in ordered_bars:
        if close_raw is None or not math.isfinite(close_raw) or close_raw <= 0:
            adj_closes.append(None)
            continue
        if adjust == "none":
            adj_closes.append(float(close_raw))
            continue
        factor = factors_by_day.get(day)
        if not valid_factor(day, factor):
            # Never fall back to unadjusted prices when cached factors are missing.
            adj_closes.append(None)
            continue
        scale = factor / anchor_factor if adjust == "qfq" else factor
        adjusted = float(close_raw) * scale
        adj_closes.append(adjusted if math.isfinite(adjusted) and adjusted > 0 else None)

    adj_by_day = {day: val for day, val in zip(days, adj_closes) if val is not None}
    ma_fast = rolling_sma(adj_closes, params["fast"])
    ma_mid = rolling_sma(adj_closes, params["mid"])
    ma_trend = rolling_sma(adj_closes, params["trend"])
    slope_days = params["slopeDays"]
    min_index = max(1, slope_days)

    eligible_days = []
    events = []
    prev_hit = False

    for idx, day in enumerate(days):
        series_ready = (
            idx >= min_index
            and adj_closes[idx] is not None
            and ma_fast[idx] is not None
            and ma_mid[idx] is not None
            and ma_fast[idx - 1] is not None
            and ma_mid[idx - 1] is not None
            and ma_trend[idx] is not None
            and ma_trend[idx - slope_days] is not None
            and ma_mid[idx] > 0
            and ma_mid[idx - 1] > 0
        )
        raw_hit = False
        curr_gap = None
        if series_ready:
            ma_trend_up = ma_trend[idx] > ma_trend[idx - slope_days]
            prev_gap = (ma_fast[idx - 1] - ma_mid[idx - 1]) / ma_mid[idx - 1] * 100.0
            curr_gap = (ma_fast[idx] - ma_mid[idx]) / ma_mid[idx] * 100.0
            raw_hit = (
                ma_trend_up
                and ma_fast[idx - 1] > ma_mid[idx - 1]
                and curr_gap < prev_gap
                and -params["belowPct"] <= curr_gap <= params["nearPct"]
            )
        if day in timeline_set:
            if series_ready:
                eligible_days.append(day)
            if raw_hit and not (params["dedupeConsecutive"] and prev_hit):
                cal_pos = calendar_pos.get(day)
                anchor_close = adj_by_day.get(day)
                if cal_pos is None or anchor_close is None:
                    recent10 = {"status": "missing", "returnPct": None, "startDate": None, "endDate": day,
                                "reason": "信号日不在共同已收盘交易日历中或复权收盘价缺失。"}
                elif cal_pos < 10:
                    recent10 = {"status": "missing", "returnPct": None, "startDate": None, "endDate": day,
                                "reason": "共同交易日历不足10个交易日。"}
                else:
                    base_day = calendar[cal_pos - 10]
                    base_close = adj_by_day.get(base_day)
                    if base_close is None or base_close <= 0:
                        recent10 = {"status": "missing", "returnPct": None, "startDate": base_day, "endDate": day,
                                    "reason": "前10日基准交易日停牌、缺日线或复权因子缺失。"}
                    else:
                        ret = (anchor_close / base_close - 1.0) * 100.0
                        recent10 = {"status": "valid" if math.isfinite(ret) else "missing",
                                    "returnPct": ret if math.isfinite(ret) else None,
                                    "startDate": base_day, "endDate": day,
                                    "reason": "" if math.isfinite(ret) else "近10日涨跌幅结果无效。"}

                forward = {}
                for k in range(1, 11):
                    key = str(k)
                    if cal_pos is None or anchor_close is None:
                        forward[key] = {"days": k, "status": "missing", "returnPct": None, "targetDate": None,
                                        "reason": "信号日不在共同交易日历中或价格无效。"}
                    elif cal_pos + k >= len(calendar):
                        forward[key] = {"days": k, "status": "pending", "returnPct": None, "targetDate": None,
                                        "reason": f"T+{k} 尚未到期。"}
                    else:
                        target_day = calendar[cal_pos + k]
                        target_close = adj_by_day.get(target_day)
                        if target_close is None or target_close <= 0:
                            forward[key] = {"days": k, "status": "missing", "returnPct": None, "targetDate": target_day,
                                            "reason": "目标交易日停牌、缺日线或复权因子缺失，不顺延端点。"}
                        else:
                            ret = (target_close / anchor_close - 1.0) * 100.0
                            forward[key] = {"days": k,
                                            "status": "valid" if math.isfinite(ret) else "missing",
                                            "returnPct": ret if math.isfinite(ret) else None,
                                            "targetDate": target_day,
                                            "reason": "" if math.isfinite(ret) else f"T+{k} 涨跌幅计算无效。"}

                events.append({
                    "date": day,
                    "key": stock["key"],
                    "code": stock["code"],
                    "name": stock["name"],
                    "searchKeys": stock.get("searchKeys") or [],
                    "searchPinyin": stock.get("searchPinyin"),
                    "close": round(anchor_close, 4),
                    "maFast": round(ma_fast[idx], 4),
                    "maMid": round(ma_mid[idx], 4),
                    "maTrend": round(ma_trend[idx], 4),
                    "gapPct": round(curr_gap, 4),
                    "recent10": recent10,
                    "forward": forward,
                })
        prev_hit = raw_hit if series_ready else False

    return eligible_days, events


class StrategySignals:
    """Background scanner and query engine for strategy signal timelines and T+1..T+10 returns."""

    def __init__(self, provider, quotes, *, clock=now):
        self.provider = provider
        self.quotes = quotes
        self.clock = clock
        self._lock = threading.Lock()
        self._jobs = {}
        self._cache = OrderedDict()

    def _calendar(self, clock):
        cutoff = clock.date() - dt.timedelta(days=clock.hour < 15)
        sh_index = self.provider.home / "vipdoc" / "sh" / "lday" / "sh000001.day"
        dates = []
        if sh_index.is_file():
            try:
                dates = calendar_dates(sh_index, cutoff)
            except (OSError, DataError):
                dates = []
        if not dates:
            dates = [day for day in self.quotes.calendar(clock)["dates"] if day <= cutoff.isoformat()]
        if not dates:
            raise DataError("缺少本地已收盘交易日历数据，无法统计策略信号时间线。")
        return dates, cutoff

    def _load_stock_bars(self, stock, forward_limit, min_history_bars, min_keep_day):
        daily_path = self.provider.home / "vipdoc" / stock["exchange"] / "lday" / f"{stock['exchange']}{stock['key']}.day"
        raw_rows = self.quotes._read(daily_path, DAILY)
        if not len(raw_rows):
            return []
        limit_packed = int(forward_limit.replace("-", ""))
        up_to = raw_rows[raw_rows["date"] <= limit_packed]
        if not len(up_to):
            return []
        ordered = up_to[np.argsort(up_to["date"], kind="stable")]
        last_for_day = np.concatenate([ordered["date"][:-1] != ordered["date"][1:], [True]])
        deduped = ordered[last_for_day]
        # Preserve invalid OHLC days as (day, None) so SMA windows never bridge bad bars.
        bars = []
        for packed_day, opening, high, low, close, _, _, _ in deduped.tolist():
            parsed = daily_date(int(packed_day))
            if parsed is None:
                continue
            day_str = parsed.isoformat()
            valid_ohlc = low > 0 and close > 0 and low <= min(opening, close) and high >= max(opening, close)
            bars.append((day_str, (close / 100.0) if valid_ohlc else None))
        if not bars:
            return []
        split_at = 0
        while split_at < len(bars) and bars[split_at][0] < min_keep_day:
            split_at += 1
        # Retain enough earlier bars for MA(trend) + slopeDays, plus at least back to recent10 baseline.
        start_idx = max(0, split_at - min_history_bars)
        keep_from = min(start_idx, next((i for i, (day_str, _) in enumerate(bars) if day_str >= min_keep_day), len(bars)))
        return bars[keep_from:]

    def _build_result(self, params, timeline_dates, eligible_counts, all_events, scanned, excluded, errors):
        events_by_day = {day: [] for day in timeline_dates}
        for event in all_events:
            events_by_day.setdefault(event["date"], []).append(event)

        timeline_rows = []
        for day in timeline_dates:
            day_events = events_by_day.get(day, [])
            eligible = eligible_counts.get(day, 0)
            count = len(day_events)
            timeline_rows.append({
                "date": day,
                "count": count,
                "eligible": eligible,
                "ratePct": (count / eligible * 100.0) if eligible else None,
                "recent10": summarize_returns([ev["recent10"] for ev in day_events]),
                "forward": {k: summarize_returns([ev["forward"][k] for ev in day_events]) for k in HORIZONS},
            })

        overall = {
            "totalEvents": len(all_events),
            "uniqueStocks": len({ev["key"] for ev in all_events}),
            "tradingDays": len(timeline_dates),
            "activeDays": sum(1 for row in timeline_rows if row["count"] > 0),
            "recent10": summarize_returns([ev["recent10"] for ev in all_events]),
            "forward": {k: summarize_returns([ev["forward"][k] for ev in all_events]) for k in HORIZONS},
        }
        active_dates = [row["date"] for row in timeline_rows if row["count"] > 0]
        default_date = active_dates[-1] if active_dates else timeline_dates[-1]
        all_events.sort(key=lambda row: (-int(row["date"].replace("-", "")), row["gapPct"], row["key"]))
        meta = {
            "strategy": params["strategy"],
            "strategyName": STRATEGIES[params["strategy"]]["name"],
            "params": params,
            "startDate": timeline_dates[0],
            "endDate": timeline_dates[-1],
            "scanned": scanned,
            "excluded": excluded,
            "errors": errors,
        }
        return {
            "algorithmVersion": ALGORITHM_VERSION,
            "meta": meta,
            "overall": overall,
            "timeline": timeline_rows,
            "defaultDate": default_date,
            "events": all_events,
        }

    def start(self, payload):
        params = normalize_params(payload)
        clock = self.clock().astimezone(TZ)
        calendar, _ = self._calendar(clock)
        cal_pos = {day: i for i, day in enumerate(calendar)}

        if params["startDate"] or params["endDate"]:
            timeline_dates = [
                day for day in calendar
                if (not params["startDate"] or day >= params["startDate"])
                and (not params["endDate"] or day <= params["endDate"])
            ]
        else:
            timeline_dates = calendar[-params["days"]:]
        if not timeline_dates:
            raise DataError("所选日期范围内没有已收盘交易日。")

        catalog = self.provider.catalog()["stocks"]
        if params["codes"] is not None:
            by_key = {s["key"]: s for s in catalog}
            selected_stocks = [by_key[k] for k in params["codes"] if k in by_key]
        else:
            selected_stocks = list(catalog)

        target_stocks = []
        excluded = 0
        for stock in selected_stocks:
            if params["excludeBj"] and stock.get("exchange") == "bj":
                excluded += 1
                continue
            if params["excludeSt"] and is_st_or_delisting(stock.get("name")):
                excluded += 1
                continue
            target_stocks.append(stock)

        sig_payload = {
            "v": ALGORITHM_VERSION,
            "params": {k: v for k, v in params.items() if k != "codes"},
            "codes": [s["key"] for s in target_stocks],
            "timeline": [timeline_dates[0], timeline_dates[-1], len(timeline_dates)],
            "calendarEnd": calendar[-1],
        }
        signature = hashlib.sha256(json.dumps(sig_payload, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()
        refresh = payload.get("refresh") is True

        if not refresh:
            with self._lock:
                cached = self._cache.get(signature)
                if cached is not None:
                    self._cache.move_to_end(signature)
                    job_id = uuid.uuid4().hex[:12]
                    self._jobs[job_id] = {
                        "id": job_id,
                        "status": "complete",
                        "phase": "复用缓存结果",
                        "total": len(target_stocks),
                        "processed": len(target_stocks),
                        "hits": cached["overall"]["totalEvents"],
                        "excluded": excluded,
                        "cancel": threading.Event(),
                        "result": cached,
                        "error": None,
                    }
                    return {"id": job_id, "status": "complete", "total": len(target_stocks),
                            "processed": len(target_stocks), "hits": cached["overall"]["totalEvents"],
                            "phase": "复用缓存结果"}

        job_id = uuid.uuid4().hex[:12]
        cancel_event = threading.Event()
        job = {
            "id": job_id,
            "status": "running",
            "phase": "正在扫描本地日线",
            "total": len(target_stocks),
            "processed": 0,
            "hits": 0,
            "excluded": excluded,
            "cancel": cancel_event,
            "result": None,
            "error": None,
        }
        with self._lock:
            self._jobs[job_id] = job
            if len(self._jobs) > 24:
                oldest = next(iter(self._jobs))
                if oldest != job_id:
                    self._jobs.pop(oldest, None)

        thread = threading.Thread(
            target=self._run_job,
            args=(job_id, signature, params, target_stocks, excluded, calendar, cal_pos, timeline_dates),
            daemon=True,
        )
        thread.start()
        return {"id": job_id, "status": "running", "total": len(target_stocks),
                "processed": 0, "hits": 0, "phase": "正在扫描本地日线"}

    def _run_job(self, job_id, signature, params, target_stocks, excluded, calendar, cal_pos, timeline_dates):
        with self._lock:
            job = self._jobs.get(job_id)
        if not job:
            return
        cancel_event = job["cancel"]
        timeline_set = set(timeline_dates)
        first_cal_idx = cal_pos[timeline_dates[0]]
        last_cal_idx = cal_pos[timeline_dates[-1]]
        recent_keep_day = calendar[max(0, first_cal_idx - 10)]
        forward_limit = calendar[min(len(calendar) - 1, last_cal_idx + 10)]
        min_history_bars = params["trend"] + params["slopeDays"] + 15

        eligible_counts = {day: 0 for day in timeline_dates}
        all_events = []
        errors = 0
        chunk_size = 200

        try:
            for start_at in range(0, len(target_stocks), chunk_size):
                if cancel_event.is_set():
                    with self._lock:
                        job["status"] = "cancelled"
                        job["phase"] = "已取消"
                    return
                chunk = target_stocks[start_at:start_at + chunk_size]
                bars_by_key = {}
                needs = {}
                for stock in chunk:
                    try:
                        bars = self._load_stock_bars(stock, forward_limit, min_history_bars, recent_keep_day)
                    except (OSError, DataError):
                        errors += 1
                        bars = []
                    bars_by_key[stock["key"]] = bars
                    if bars and params["adjust"] != "none":
                        needs[stock["code"]] = {day for day, close_raw in bars if close_raw is not None}

                factors = self.quotes._factors(needs) if needs else {}
                if cancel_event.is_set():
                    with self._lock:
                        job["status"] = "cancelled"
                        job["phase"] = "已取消"
                    return

                for stock in chunk:
                    bars = bars_by_key.get(stock["key"]) or []
                    if not bars:
                        continue
                    code = stock["code"]
                    stock_factors = {day: factors[(code, day)] for day, _ in bars if (code, day) in factors}
                    eligible_days, events = evaluate_stock_series(
                        stock, bars, stock_factors, params, calendar, cal_pos, timeline_set
                    )
                    for day in eligible_days:
                        eligible_counts[day] = eligible_counts.get(day, 0) + 1
                    if events:
                        all_events.extend(events)

                with self._lock:
                    job["processed"] = min(len(target_stocks), start_at + len(chunk))
                    job["hits"] = len(all_events)

            result = self._build_result(
                params, timeline_dates, eligible_counts, all_events, len(target_stocks), excluded, errors
            )
            with self._lock:
                if cancel_event.is_set():
                    job["status"] = "cancelled"
                    job["phase"] = "已取消"
                    return
                job["result"] = result
                job["status"] = "complete"
                job["phase"] = "统计完成"
                job["processed"] = len(target_stocks)
                job["hits"] = result["overall"]["totalEvents"]
                self._cache[signature] = result
                self._cache.move_to_end(signature)
                while len(self._cache) > 6:
                    self._cache.popitem(last=False)
        except Exception as exc:
            with self._lock:
                job["status"] = "failed"
                job["phase"] = "统计失败"
                job["error"] = str(exc) if isinstance(exc, DataError) else "策略信号扫描失败，请重试。"

    def _get_job(self, job_id):
        with self._lock:
            job = self._jobs.get(job_id)
        if not job:
            raise KeyError(job_id)
        return job

    def status(self, job_id):
        job = self._get_job(job_id)
        with self._lock:
            base = {
                "id": job["id"],
                "status": job["status"],
                "phase": job["phase"],
                "total": job["total"],
                "processed": job["processed"],
                "hits": job["hits"],
                "error": job["error"],
            }
            result = job["result"]
        if base["status"] != "complete" or result is None:
            return base
        return {
            **base,
            "algorithmVersion": result["algorithmVersion"],
            "meta": result["meta"],
            "overall": result["overall"],
            "timeline": result["timeline"],
            "defaultDate": result["defaultDate"],
        }

    def cancel(self, job_id):
        job = self._get_job(job_id)
        job["cancel"].set()
        with self._lock:
            if job["status"] == "running":
                job["status"] = "cancelled"
                job["phase"] = "已取消"
        return self.status(job_id)

    def events(self, job_id, date=None, search="", offset=0, limit=200):
        job = self._get_job(job_id)
        with self._lock:
            status = job["status"]
            result = job["result"]
        if status != "complete" or result is None:
            raise DataError("策略信号扫描尚未完成。")
        rows = result["events"]
        target_date = date if date not in (None, "", "all") else None
        if target_date is not None:
            rows = [row for row in rows if row["date"] == target_date]
        query = normalize_search(search or "")
        if query:
            rows = [row for row in rows if matches_stock(row, query)]
        total = len(rows)
        offset = max(0, int(offset))
        limit = max(1, min(500, int(limit)))
        summary = {
            "totalEvents": total,
            "recent10": summarize_returns([row["recent10"] for row in rows]),
            "forward": {k: summarize_returns([row["forward"][k] for row in rows]) for k in HORIZONS},
        }
        sliced = [
            {k: v for k, v in row.items() if k not in ("searchKeys", "searchPinyin")}
            for row in rows[offset:offset + limit]
        ]
        return {"date": target_date, "total": total, "offset": offset, "limit": limit, "summary": summary, "rows": sliced}

    def export_csv(self, job_id, kind="timeline", date=None):
        job = self._get_job(job_id)
        with self._lock:
            status = job["status"]
            result = job["result"]
        if status != "complete" or result is None:
            raise DataError("策略信号扫描尚未完成。")
        if kind == "timeline":
            header = [
                "日期", "当日触发次数", "有效股票数", "触发占比%",
                "近10日有效数", "近10日上涨占比%", "近10日均值%", "近10日中位数%",
            ]
            for k in HORIZONS:
                header.extend([f"T+{k}有效数", f"T+{k}未到期", f"T+{k}缺失", f"T+{k}上涨占比%", f"T+{k}均值%", f"T+{k}中位数%"])
            rows = [header]
            for item in result["timeline"]:
                r10 = item["recent10"]
                row = [
                    item["date"], item["count"], item["eligible"],
                    round(item["ratePct"], 4) if item["ratePct"] is not None else "",
                    r10["valid"],
                    round(r10["upRate"], 2) if r10["upRate"] is not None else "",
                    round(r10["mean"], 4) if r10["mean"] is not None else "",
                    round(r10["median"], 4) if r10["median"] is not None else "",
                ]
                for k in HORIZONS:
                    fw = item["forward"][k]
                    row.extend([
                        fw["valid"], fw["pending"], fw["missing"],
                        round(fw["upRate"], 2) if fw["upRate"] is not None else "",
                        round(fw["mean"], 4) if fw["mean"] is not None else "",
                        round(fw["median"], 4) if fw["median"] is not None else "",
                    ])
                rows.append(row)
            return csv_bytes(rows)
        if kind == "events":
            target_date = date if date not in (None, "", "all") else None
            events = result["events"]
            if target_date is not None:
                events = [row for row in events if row["date"] == target_date]
            p = result["meta"]["params"]
            header = [
                "日期", "代码", "名称", "收盘价",
                f"MA{p['fast']}", f"MA{p['mid']}", f"MA{p['trend']}", "快线偏离%",
                "近10日%", *(f"T+{k}%" for k in HORIZONS),
            ]
            rows = [header]
            for ev in events:
                def _fmt(entry):
                    if entry["status"] == "valid" and entry["returnPct"] is not None:
                        return round(entry["returnPct"], 4)
                    return "未到期" if entry["status"] == "pending" else ""
                rows.append([
                    ev["date"], ev["code"], ev["name"], ev["close"],
                    ev["maFast"], ev["maMid"], ev["maTrend"], ev["gapPct"],
                    _fmt(ev["recent10"]), *(_fmt(ev["forward"][k]) for k in HORIZONS),
                ])
            return csv_bytes(rows)
        raise DataError("导出类型须为 timeline 或 events。")
