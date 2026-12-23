"""Bullish moving-average alignment and pullback combination timeline statistics."""
from __future__ import annotations

from collections import OrderedDict
import datetime as dt
import hashlib
import json
import math
import re
import threading
import uuid

import numpy as np

from comparison_baseline_stats import calendar_dates
from csv_exports import csv_bytes
from market_data import ADJUSTMENTS, DataError, TZ, now, valid_factor
from market_stats import StatsNotReady
from quotes import DAILY, daily_date, fingerprint
from search_utils import matches_stock, normalize_search
from strategy_signals import is_st_or_delisting

ALGORITHM_VERSION = 1

BIT_BULL_ELIGIBLE = 1
BIT_BULL_HIT = 2
BIT_PB_ELIGIBLE = 4
BIT_PB_HIT = 8
BIT_BULL_PB_HIT = 16
BIT_HAS_BAR = 32
BIT_MISSING_FACTOR = 64

VALID_PERIODS = ("day", "week", "month")
VALID_MA_TYPES = ("sma", "ema")
VALID_CLOSE_RULES = ("none", "shortest", "longest")
VALID_SLOPE_MODES = ("none", "longest", "all")
VALID_PB_KINDS = ("price_to_ma", "ma_to_ma")
VALID_PRICE_BASES = ("low_hold", "low", "close")
VALID_PB_LOGICS = ("any", "all")
VALID_SCOPE_TYPES = ("all", "board", "industry", "concept", "style", "list")
VALID_GROUP_CATEGORIES = ("board", "industry", "concept", "style")
VALID_BUCKETS = ("bull", "bull_pullback", "pullback", "unavailable")
VALID_BREAKDOWN_SORTS = (
    "bullCount", "bullRate", "bullDelta",
    "bullPullbackCount", "bullPullbackRate", "bullPullbackDelta",
    "pullbackCount", "pullbackRate", "eligible", "name",
)
VALID_STOCK_SORTS = ("changePct", "bullSpread", "pullbackGap", "close", "key")

CATEGORY_LABELS = {
    "all": "全部",
    "board": "板块",
    "industry": "行业",
    "concept": "概念",
    "style": "风格",
    "list": "当前列表",
}
PERIOD_LABELS = {"day": "日线", "week": "周线", "month": "月线"}
MA_TYPE_LABELS = {"sma": "MA", "ema": "EMA"}
PRICE_BASIS_LABELS = {
    "low_hold": "最低价回踩且收盘站上",
    "low": "最低价触及",
    "close": "收盘价贴近",
}

_DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
_CODE_RE = re.compile(r"^\d{6}$")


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


def _check_int(value, minimum, maximum, label):
    if type(value) is not int or not minimum <= value <= maximum:
        raise DataError(f"{label}须为 {minimum}—{maximum} 的整数。")
    return value


def _check_float(value, minimum, maximum, label):
    if type(value) not in (int, float) or not math.isfinite(value) or not minimum <= float(value) <= maximum:
        raise DataError(f"{label}须为 {minimum}—{maximum} 的数值。")
    return float(value)


def _check_bool(value, label):
    if type(value) is not bool:
        raise DataError(f"{label}须为布尔值。")
    return value


def format_pullback_label(rule, ma_type="sma"):
    prefix = MA_TYPE_LABELS.get(ma_type, "MA")
    if rule["kind"] == "ma_to_ma":
        return f"{prefix}{rule['fast']}回踩{prefix}{rule['target']}"
    basis = rule.get("priceBasis", "low_hold")
    if basis == "low_hold":
        return f"回踩{prefix}{rule['target']}站上"
    if basis == "low":
        return f"低点触及{prefix}{rule['target']}"
    return f"收盘贴近{prefix}{rule['target']}"


def normalize_params(payload):
    """Validate and normalize MA bullish + pullback combination statistics parameters."""
    if not isinstance(payload, dict):
        raise DataError("请求参数必须为 JSON 对象。")

    period = payload.get("period", "day")
    if not isinstance(period, str) or period not in VALID_PERIODS:
        raise DataError("周期须为 day（日线）、week（周线）或 month（月线）。")

    adjust = payload.get("adjust", "qfq")
    if not isinstance(adjust, str) or adjust not in ADJUSTMENTS:
        raise DataError("复权方式须为 qfq、hfq 或 none。")

    ma_type = payload.get("maType", "sma")
    if not isinstance(ma_type, str) or ma_type not in VALID_MA_TYPES:
        raise DataError("均线类型须为 sma（MA）或 ema（EMA）。")

    raw_periods = payload.get("maPeriods", [5, 10, 20, 60])
    if not isinstance(raw_periods, list) or not 1 <= len(raw_periods) <= 12:
        raise DataError("均线组合须包含 1—12 条均线周期。")
    ma_periods = sorted({_check_int(item, 1, 500, "均线周期") for item in raw_periods})
    if not ma_periods:
        raise DataError("请至少设置一条有效均线周期。")

    require_close = payload.get("requireCloseAbove", "none")
    if not isinstance(require_close, str) or require_close not in VALID_CLOSE_RULES:
        raise DataError("收盘价约束无效。")

    slope_mode = payload.get("slopeMode", "none")
    if not isinstance(slope_mode, str) or slope_mode not in VALID_SLOPE_MODES:
        raise DataError("均线向上约束无效。")
    slope_days = _check_int(payload.get("slopeDays", 1), 1, 60, "均线向上跨度")

    raw_pullbacks = payload.get("pullbacks", [])
    if raw_pullbacks is None:
        raw_pullbacks = []
    if not isinstance(raw_pullbacks, list) or len(raw_pullbacks) > 8:
        raise DataError("回踩组合最多支持 8 条条件。")

    pullbacks = []
    for idx, item in enumerate(raw_pullbacks):
        if not isinstance(item, dict):
            raise DataError(f"第 {idx + 1} 条回踩条件必须为对象。")
        kind = item.get("kind", "price_to_ma")
        if not isinstance(kind, str) or kind not in VALID_PB_KINDS:
            raise DataError(f"第 {idx + 1} 条回踩类型无效。")
        target = _check_int(item.get("target", 10), 1, 500, f"第 {idx + 1} 条回踩目标均线周期")
        from_above = _check_bool(item.get("fromAbove", True), f"第 {idx + 1} 条从上方回踩开关")
        if kind == "price_to_ma":
            basis = item.get("priceBasis", "low_hold")
            if not isinstance(basis, str) or basis not in VALID_PRICE_BASES:
                raise DataError(f"第 {idx + 1} 条价格回踩基准无效。")
            near_pct = _check_float(item.get("nearPct", 1.5), 0.0, 20.0, f"第 {idx + 1} 条上方贴近容差%")
            below_pct = _check_float(item.get("belowPct", 0.5), 0.0, 20.0, f"第 {idx + 1} 条允许跌破容差%")
            rule = {
                "kind": kind,
                "target": target,
                "priceBasis": basis,
                "nearPct": near_pct,
                "belowPct": below_pct,
                "fromAbove": from_above,
            }
        else:
            fast = _check_int(item.get("fast", 5), 1, 499, f"第 {idx + 1} 条回踩快线周期")
            if not fast < target:
                raise DataError(f"第 {idx + 1} 条均线回踩须满足快线周期＜目标均线周期。")
            near_pct = _check_float(item.get("nearPct", 1.0), 0.0, 20.0, f"第 {idx + 1} 条上方贴近容差%")
            below_pct = _check_float(item.get("belowPct", 0.0), 0.0, 20.0, f"第 {idx + 1} 条允许跌破容差%")
            rule = {
                "kind": kind,
                "fast": fast,
                "target": target,
                "nearPct": near_pct,
                "belowPct": below_pct,
                "fromAbove": from_above,
            }
        rule["label"] = format_pullback_label(rule, ma_type)
        pullbacks.append(rule)

    pullback_logic = payload.get("pullbackLogic", "any")
    if not isinstance(pullback_logic, str) or pullback_logic not in VALID_PB_LOGICS:
        raise DataError("回踩组合逻辑须为 any（任一满足）或 all（全部满足）。")
    pullback_require_bull = _check_bool(payload.get("pullbackRequireBull", True), "回踩须满足多头均线")

    days = _check_int(payload.get("days", 120), 1, 1000, "时间轴周期数")
    start_date = _parse_iso_date(payload.get("startDate"), "开始日期")
    end_date = _parse_iso_date(payload.get("endDate"), "结束日期")
    if start_date and end_date and start_date > end_date:
        raise DataError("开始日期不能晚于结束日期。")

    exclude_st = _check_bool(payload.get("excludeSt", False), "排除ST/退市")
    exclude_bj = _check_bool(payload.get("excludeBj", False), "排除北交所")

    scope_type = payload.get("scopeType", "all")
    if not isinstance(scope_type, str) or scope_type not in VALID_SCOPE_TYPES:
        raise DataError("统计范围须为全部、板块、行业、概念、风格或当前列表。")

    group_id = payload.get("groupId")
    if group_id in ("", None):
        group_id = None
    elif not isinstance(group_id, str) or len(group_id) > 200:
        raise DataError("分组 ID 无效。")

    raw_codes = payload.get("codes")
    codes = None
    if raw_codes is not None:
        if not isinstance(raw_codes, list) or len(raw_codes) > 20000:
            raise DataError("codes 须为有效的6位股票代码数组。")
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
        "period": period,
        "adjust": adjust,
        "maType": ma_type,
        "maPeriods": ma_periods,
        "requireCloseAbove": require_close,
        "slopeMode": slope_mode,
        "slopeDays": slope_days,
        "pullbacks": pullbacks,
        "pullbackLogic": pullback_logic,
        "pullbackRequireBull": pullback_require_bull,
        "days": days,
        "startDate": start_date,
        "endDate": end_date,
        "excludeSt": exclude_st,
        "excludeBj": exclude_bj,
        "scopeType": scope_type,
        "groupId": group_id,
        "codes": codes,
    }


def all_required_periods(params):
    """Collect every distinct MA period needed by both bullish alignment and pullback rules."""
    periods = set(params["maPeriods"])
    for rule in params["pullbacks"]:
        periods.add(rule["target"])
        if rule["kind"] == "ma_to_ma":
            periods.add(rule["fast"])
    return sorted(periods)


def bucket_key_for_day(day_str, period):
    if period == "day":
        return day_str
    if period == "month":
        return day_str[:7]
    iso_year, iso_week, _ = dt.date.fromisoformat(day_str).isocalendar()
    return f"{iso_year}-W{iso_week:02d}"


def build_calendar_buckets(daily_calendar, period):
    """Aggregate closed daily calendar into ordered (bucket_key, display_date) tuples."""
    if period == "day":
        return [(day, day) for day in daily_calendar]
    buckets = OrderedDict()
    for day in daily_calendar:
        buckets[bucket_key_for_day(day, period)] = day
    return list(buckets.items())


def compute_sma(values, period):
    """Exact-window rolling SMA using NumPy; never bridges invalid/NaN/non-positive values."""
    arr = np.asarray(values, dtype=np.float64)
    n = len(arr)
    out = np.full(n, np.nan, dtype=np.float64)
    if period <= 0 or n < period:
        return out
    valid = np.isfinite(arr) & (arr > 0.0)
    if period == 1:
        return np.where(valid, arr, np.nan)
    clean = np.where(valid, arr, 0.0)
    cs = np.empty(n + 1, dtype=np.float64)
    cs[0] = 0.0
    np.cumsum(clean, out=cs[1:])
    vc = np.empty(n + 1, dtype=np.int32)
    vc[0] = 0
    np.cumsum(valid, dtype=np.int32, out=vc[1:])
    win_valid = (vc[period:] - vc[:-period]) == period
    win_avg = (cs[period:] - cs[:-period]) / period
    out[period - 1:] = np.where(win_valid, win_avg, np.nan)
    return out


def compute_ema(values, period):
    """EMA matching chart-indicators.js: SMA-seeded, reset on invalid/missing bars."""
    arr = np.asarray(values, dtype=np.float64)
    n = len(arr)
    out = np.full(n, np.nan, dtype=np.float64)
    if period <= 0 or n < period:
        return out
    alpha = 2.0 / (period + 1.0)
    seed_sum = 0.0
    seed_count = 0
    prev = math.nan
    has_prev = False
    for i in range(n):
        v = float(arr[i])
        if not (math.isfinite(v) and v > 0.0):
            seed_sum = 0.0
            seed_count = 0
            has_prev = False
            continue
        if not has_prev:
            seed_sum += v
            seed_count += 1
            if seed_count < period:
                continue
            prev = seed_sum / period
            has_prev = True
        else:
            prev += alpha * (v - prev)
        out[i] = prev
    return out


def compute_ma(values, period, ma_type="sma"):
    return compute_ema(values, period) if ma_type == "ema" else compute_sma(values, period)


def adjust_and_aggregate_bars(raw_bars, factors_by_day, adjust, period):
    """Apply daily adjustment BEFORE week/month aggregation; never fall back on missing factors.

    raw_bars: list of (day_str, open, high, low, close) where invalid OHLC has None prices.
    Returns list of (bucket_key, end_day, open, high, low, close, missing_factor).
    """
    if not raw_bars:
        return []
    anchor_factor = 1.0
    if adjust == "qfq":
        for day, _o, _h, _l, close_raw in reversed(raw_bars):
            factor = factors_by_day.get(day)
            if close_raw is not None and valid_factor(day, factor):
                anchor_factor = factor
                break

    daily_adj = []
    for day, o, h, l, c in raw_bars:
        if o is None or h is None or l is None or c is None:
            daily_adj.append((day, None, None, None, None, False))
            continue
        if adjust == "none":
            daily_adj.append((day, float(o), float(h), float(l), float(c), False))
            continue
        factor = factors_by_day.get(day)
        if not valid_factor(day, factor):
            daily_adj.append((day, None, None, None, None, True))
            continue
        scale = (factor / anchor_factor) if adjust == "qfq" else factor
        ao, ah, al, ac = o * scale, h * scale, l * scale, c * scale
        if all(math.isfinite(v) and v > 0.0 for v in (ao, ah, al, ac)):
            daily_adj.append((day, ao, ah, al, ac, False))
        else:
            daily_adj.append((day, None, None, None, None, True))

    if period == "day":
        return [(day, day, o, h, l, c, mf) for day, o, h, l, c, mf in daily_adj]

    grouped = OrderedDict()
    for row in daily_adj:
        bkey = bucket_key_for_day(row[0], period)
        grouped.setdefault(bkey, []).append(row)

    aggregated = []
    for bkey, rows in grouped.items():
        end_day = rows[-1][0]
        any_missing_factor = any(r[5] for r in rows)
        if any(r[4] is None for r in rows):
            aggregated.append((bkey, end_day, None, None, None, None, any_missing_factor))
        else:
            aggregated.append((
                bkey,
                end_day,
                rows[0][1],
                max(r[2] for r in rows),
                min(r[3] for r in rows),
                rows[-1][4],
                False,
            ))
    return aggregated


def evaluate_stock_ma_series(period_bars, params, timeline_pos, *, collect_ma_values=True):
    """Evaluate bullish MA alignment and pullback combinations over one stock's period bars.

    period_bars: output of adjust_and_aggregate_bars.
    timeline_pos: dict {bucket_key: timeline_index} of length T.
    Returns dict of aligned numpy arrays of length T.
    """
    t_len = len(timeline_pos)
    mask = np.zeros(t_len, dtype=np.uint8)
    close_out = np.full(t_len, np.nan, dtype=np.float32)
    change_out = np.full(t_len, np.nan, dtype=np.float32)
    bull_spread_out = np.full(t_len, np.nan, dtype=np.float32)
    pb_gap_out = np.full(t_len, np.nan, dtype=np.float32)
    pb_bits_out = np.zeros(t_len, dtype=np.uint8)
    periods_needed = all_required_periods(params)
    ma_out = {p: np.full(t_len, np.nan, dtype=np.float32) for p in periods_needed} if collect_ma_values else None

    if not period_bars or t_len == 0:
        return {
            "mask": mask,
            "close": close_out,
            "change": change_out,
            "bullSpread": bull_spread_out,
            "pbGap": pb_gap_out,
            "pbBits": pb_bits_out,
            "maValues": ma_out,
        }

    n = len(period_bars)
    closes = np.array([math.nan if r[5] is None else r[5] for r in period_bars], dtype=np.float64)
    lows = np.array([math.nan if r[4] is None else r[4] for r in period_bars], dtype=np.float64)
    ma_type = params["maType"]
    ma_map = {p: compute_ma(closes, p, ma_type) for p in periods_needed}

    ma_periods = params["maPeriods"]
    require_close = params["requireCloseAbove"]
    slope_mode = params["slopeMode"]
    slope_days = params["slopeDays"]
    pullbacks = params["pullbacks"]
    pb_logic = params["pullbackLogic"]
    has_pb = bool(pullbacks)

    # Vectorized bullish eligibility & hit computation
    close_valid = np.isfinite(closes) & (closes > 0.0)
    low_valid = np.isfinite(lows) & (lows > 0.0)

    bull_eligible = close_valid.copy()
    for p in ma_periods:
        arr = ma_map[p]
        bull_eligible &= np.isfinite(arr) & (arr > 0.0)

    if slope_mode != "none":
        slope_targets = [ma_periods[-1]] if slope_mode == "longest" else ma_periods
        if n <= slope_days:
            bull_eligible[:] = False
        else:
            bull_eligible[:slope_days] = False
            for p in slope_targets:
                prev_arr = ma_map[p][:-slope_days]
                bull_eligible[slope_days:] &= np.isfinite(prev_arr) & (prev_arr > 0.0)

    bull_hit = bull_eligible.copy()
    if len(ma_periods) == 1:
        p0 = ma_periods[0]
        bull_hit &= closes > ma_map[p0]
    else:
        for i in range(len(ma_periods) - 1):
            bull_hit &= ma_map[ma_periods[i]] > ma_map[ma_periods[i + 1]]
        if require_close == "shortest":
            bull_hit &= closes >= ma_map[ma_periods[0]]
        elif require_close == "longest":
            bull_hit &= closes >= ma_map[ma_periods[-1]]

    if slope_mode != "none" and n > slope_days:
        slope_targets = [ma_periods[-1]] if slope_mode == "longest" else ma_periods
        for p in slope_targets:
            bull_hit[slope_days:] &= ma_map[p][slope_days:] > ma_map[p][:-slope_days]

    # Bullish spread %
    if len(ma_periods) == 1:
        p0 = ma_periods[0]
        spread_series = np.where(bull_eligible, (closes - ma_map[p0]) / ma_map[p0] * 100.0, np.nan)
    else:
        short_arr, long_arr = ma_map[ma_periods[0]], ma_map[ma_periods[-1]]
        spread_series = np.where(bull_eligible, (short_arr - long_arr) / long_arr * 100.0, np.nan)

    # Period return %
    change_series = np.full(n, np.nan, dtype=np.float64)
    if n > 1:
        pair_ok = close_valid[1:] & close_valid[:-1]
        change_series[1:] = np.where(pair_ok, (closes[1:] / closes[:-1] - 1.0) * 100.0, np.nan)

    # Vectorized pullback combination evaluation
    pb_eligible = np.zeros(n, dtype=bool)
    pb_hit = np.zeros(n, dtype=bool)
    pb_rule_bits = np.zeros(n, dtype=np.uint8)
    pb_best_gap = np.full(n, np.nan, dtype=np.float64)
    pb_any_best_gap = np.full(n, np.nan, dtype=np.float64)

    if has_pb:
        rule_eligibles = []
        rule_hits = []
        rule_gaps = []
        for r_idx, rule in enumerate(pullbacks):
            target_arr = ma_map[rule["target"]]
            target_valid = np.isfinite(target_arr) & (target_arr > 0.0)
            near_pct = rule["nearPct"]
            below_pct = rule["belowPct"]
            from_above = rule["fromAbove"]

            if rule["kind"] == "price_to_ma":
                r_elig = close_valid & low_valid & target_valid
                if from_above:
                    if n <= 1:
                        r_elig[:] = False
                    else:
                        r_elig[0] = False
                        r_elig[1:] &= close_valid[:-1] & target_valid[:-1]
                low_gap = np.where(r_elig, (lows - target_arr) / target_arr * 100.0, np.nan)
                close_gap = np.where(r_elig, (closes - target_arr) / target_arr * 100.0, np.nan)
                basis = rule["priceBasis"]
                if basis == "low_hold":
                    r_hit = r_elig & (low_gap >= -below_pct) & (low_gap <= near_pct) & (closes >= target_arr)
                    r_gap = low_gap
                elif basis == "low":
                    r_hit = r_elig & (low_gap >= -below_pct) & (low_gap <= near_pct)
                    r_gap = low_gap
                else:
                    r_hit = r_elig & (close_gap >= -below_pct) & (close_gap <= near_pct)
                    r_gap = close_gap
                if from_above and n > 1:
                    r_hit[1:] &= closes[:-1] > target_arr[:-1]
            else:
                fast_arr = ma_map[rule["fast"]]
                fast_valid = np.isfinite(fast_arr) & (fast_arr > 0.0)
                r_elig = fast_valid & target_valid
                if from_above:
                    if n <= 1:
                        r_elig[:] = False
                    else:
                        r_elig[0] = False
                        r_elig[1:] &= fast_valid[:-1] & target_valid[:-1]
                curr_gap = np.where(r_elig, (fast_arr - target_arr) / target_arr * 100.0, np.nan)
                r_hit = r_elig & (curr_gap >= -below_pct) & (curr_gap <= near_pct)
                if from_above and n > 1:
                    prev_gap = np.where(fast_valid[:-1] & target_valid[:-1],
                                        (fast_arr[:-1] - target_arr[:-1]) / target_arr[:-1] * 100.0, np.nan)
                    r_hit[1:] &= (fast_arr[:-1] > target_arr[:-1]) & (curr_gap[1:] < prev_gap)
                r_gap = curr_gap

            rule_eligibles.append(r_elig)
            rule_hits.append(r_hit)
            rule_gaps.append(r_gap)
            pb_rule_bits |= np.where(r_hit, np.uint8(1 << r_idx), np.uint8(0))

        # Combined pullback eligibility & hit
        if pb_logic == "all":
            pb_eligible = np.logical_and.reduce(rule_eligibles)
            pb_hit = pb_eligible & np.logical_and.reduce(rule_hits)
        else:
            pb_eligible = np.logical_or.reduce(rule_eligibles)
            pb_hit = np.logical_or.reduce(rule_hits)

        # Pick representative pullback gap (smallest abs gap among matched rules, else among eligible)
        for r_elig, r_hit, r_gap in zip(rule_eligibles, rule_hits, rule_gaps):
            take_hit = r_hit & (~np.isfinite(pb_best_gap) | (np.abs(r_gap) < np.abs(pb_best_gap)))
            pb_best_gap = np.where(take_hit, r_gap, pb_best_gap)
            take_any = r_elig & (~np.isfinite(pb_any_best_gap) | (np.abs(r_gap) < np.abs(pb_any_best_gap)))
            pb_any_best_gap = np.where(take_any, r_gap, pb_any_best_gap)
        pb_best_gap = np.where(np.isfinite(pb_best_gap), pb_best_gap, pb_any_best_gap)

    # Map stock bars onto timeline indices
    for idx, row in enumerate(period_bars):
        t_idx = timeline_pos.get(row[0])
        if t_idx is None:
            continue
        bits = BIT_HAS_BAR
        if row[6]:
            bits |= BIT_MISSING_FACTOR
        if bull_eligible[idx]:
            bits |= BIT_BULL_ELIGIBLE
        if bull_hit[idx]:
            bits |= BIT_BULL_HIT
        if has_pb:
            if pb_eligible[idx]:
                bits |= BIT_PB_ELIGIBLE
            if pb_hit[idx]:
                bits |= BIT_PB_HIT
                if bull_hit[idx]:
                    bits |= BIT_BULL_PB_HIT
        mask[t_idx] = bits
        if close_valid[idx]:
            close_out[t_idx] = float(closes[idx])
        if math.isfinite(change_series[idx]):
            change_out[t_idx] = float(change_series[idx])
        if math.isfinite(spread_series[idx]):
            bull_spread_out[t_idx] = float(spread_series[idx])
        if has_pb:
            if math.isfinite(pb_best_gap[idx]):
                pb_gap_out[t_idx] = float(pb_best_gap[idx])
            pb_bits_out[t_idx] = pb_rule_bits[idx]
        if ma_out is not None:
            for p in periods_needed:
                val = ma_map[p][idx]
                if math.isfinite(val):
                    ma_out[p][t_idx] = float(val)

    return {
        "mask": mask,
        "close": close_out,
        "change": change_out,
        "bullSpread": bull_spread_out,
        "pbGap": pb_gap_out,
        "pbBits": pb_bits_out,
        "maValues": ma_out,
    }


def _aggregate_timeline(mask_slice, dates, pullback_enabled, pullback_require_bull):
    """Vectorized timeline aggregation over a row-subset of the [N, T] uint8 bitmask."""
    total_stocks = mask_slice.shape[0]
    bull_elig = np.count_nonzero(mask_slice & BIT_BULL_ELIGIBLE, axis=0)
    bull_hit = np.count_nonzero(mask_slice & BIT_BULL_HIT, axis=0)
    if pullback_enabled:
        pb_elig = np.count_nonzero(mask_slice & BIT_PB_ELIGIBLE, axis=0)
        both_elig = np.count_nonzero((mask_slice & (BIT_BULL_ELIGIBLE | BIT_PB_ELIGIBLE)) == (BIT_BULL_ELIGIBLE | BIT_PB_ELIGIBLE), axis=0)
        pb_hit = np.count_nonzero(mask_slice & BIT_PB_HIT, axis=0)
        bull_pb_hit = np.count_nonzero(mask_slice & BIT_BULL_PB_HIT, axis=0)
    else:
        pb_elig = np.zeros(len(dates), dtype=np.int64)
        both_elig = np.zeros(len(dates), dtype=np.int64)
        pb_hit = np.zeros(len(dates), dtype=np.int64)
        bull_pb_hit = np.zeros(len(dates), dtype=np.int64)

    rows = []
    for t_idx, day in enumerate(dates):
        be = int(bull_elig[t_idx])
        bh = int(bull_hit[t_idx])
        pe = int(pb_elig[t_idx])
        bpe = int(both_elig[t_idx])
        ph = int(pb_hit[t_idx])
        bph = int(bull_pb_hit[t_idx])
        active_pb_count = bph if pullback_require_bull else ph
        active_pb_denom = bpe if pullback_require_bull else pe
        rows.append({
            "date": day,
            "scopeTotal": total_stocks,
            "eligible": be,
            "unavailable": total_stocks - be,
            "bullCount": bh,
            "bullRate": (bh / be * 100.0) if be else None,
            "pullbackEligible": pe,
            "bullPullbackEligible": bpe,
            "pullbackCount": ph,
            "pullbackRate": (ph / pe * 100.0) if pe else None,
            "bullPullbackCount": bph,
            "bullPullbackRate": (bph / bpe * 100.0) if bpe else None,
            "activePullbackCount": active_pb_count,
            "activePullbackRate": (active_pb_count / active_pb_denom * 100.0) if active_pb_denom else None,
        })
    return rows


class MaBullStats:
    """Background scanner and fast in-memory slice/query engine for bullish MA & pullback timelines."""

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
            raise DataError("缺少本地已收盘交易日历数据，无法统计多头均线时间轴。")
        return dates, cutoff

    def _load_groups_index(self):
        payload = self.provider.groups()
        raw_groups = payload.get("groups") or {}
        warnings = payload.get("meta", {}).get("warnings") or {}
        by_category = {}
        by_id = {}
        for category in VALID_GROUP_CATEGORIES:
            entries = []
            for row in raw_groups.get(category) or []:
                item = {
                    "id": row["id"],
                    "name": row["name"],
                    "category": category,
                    "section": row.get("section") or CATEGORY_LABELS[category],
                    "codes": list(row.get("codes") or []),
                    "searchKeys": list(row.get("searchKeys") or []),
                    "searchPinyin": row.get("searchPinyin"),
                }
                entries.append(item)
                by_id[item["id"]] = item
            by_category[category] = entries
        return by_category, by_id, warnings

    def _source_signature(self, target_stocks, adjust, clock):
        price_fps = [
            fingerprint(self.provider.home / "vipdoc" / s["exchange"] / "lday" / f"{s['exchange']}{s['key']}.day")
            for s in target_stocks
        ]
        factor_fp = None
        if adjust != "none":
            factor_path = getattr(self.quotes, "factor_path", None)
            cache_dir = getattr(self.provider, "cache_dir", None)
            year = clock.year
            stock_factor_fps = (
                [fingerprint(cache_dir / f"{s['code']}-{year}.json") for s in target_stocks]
                if cache_dir else None
            )
            days_dir = cache_dir / "days" if cache_dir else None
            day_files_fp = (
                sorted((p.name, fingerprint(p)) for p in days_dir.glob("*.json"))
                if days_dir and days_dir.is_dir() else None
            )
            factor_fp = {
                "db": fingerprint(factor_path) if factor_path else None,
                "dbWal": fingerprint(factor_path.parent / (factor_path.name + "-wal")) if factor_path else None,
                "stockYear": stock_factor_fps,
                "dayFiles": day_files_fp,
                "day": clock.date().isoformat(),
                "after15": clock.hour >= 15,
                "after18": clock.hour >= 18,
            }
        return hashlib.sha256(
            json.dumps([price_fps, factor_fp], separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        ).hexdigest()

    def _formula_signature(self, params, timeline_dates, calendar_end, target_keys, is_full_universe):
        core_params = {
            k: v for k, v in params.items()
            if k not in ("scopeType", "groupId", "codes")
        }
        sig_obj = {
            "v": ALGORITHM_VERSION,
            "home": str(self.provider.home.resolve()).casefold(),
            "params": core_params,
            "timeline": [timeline_dates[0], timeline_dates[-1], len(timeline_dates)],
            "calendarEnd": calendar_end,
            "full": is_full_universe,
            "codes": None if is_full_universe else target_keys,
        }
        return hashlib.sha256(
            json.dumps(sig_obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        ).hexdigest()

    def _filter_catalog(self, catalog, params):
        target = []
        excluded = 0
        for stock in catalog:
            if params["excludeBj"] and stock.get("exchange") == "bj":
                excluded += 1
                continue
            if params["excludeSt"] and is_st_or_delisting(stock.get("name")):
                excluded += 1
                continue
            target.append(stock)
        return target, excluded

    def _resolve_scope_codes(self, params, catalog_by_key, groups_by_id):
        scope_type = params["scopeType"]
        if scope_type == "all":
            return None, "全部", True
        if scope_type == "list":
            if not params["codes"]:
                raise DataError("当前列表范围没有可统计的股票。")
            codes = [k for k in params["codes"] if k in catalog_by_key]
            if not codes:
                raise DataError("当前列表范围没有有效的本地目录股票。")
            return codes, "当前列表范围", False
        group_id = params["groupId"]
        if not group_id:
            # Category selected without specific group -> full universe scan so all groups rank & compare.
            return None, f"全部（按{CATEGORY_LABELS[scope_type]}分布）", True
        group = groups_by_id.get(group_id)
        if not group or group["category"] != scope_type:
            raise DataError(f"所选{CATEGORY_LABELS[scope_type]}分类不存在，请刷新分类后重试。")
        codes = [k for k in group["codes"] if k in catalog_by_key]
        if not codes:
            raise DataError(f"所选{CATEGORY_LABELS[scope_type]}「{group['name']}」没有有效成份股。")
        return codes, f"{CATEGORY_LABELS[scope_type]} · {group['name']}", False

    def _load_stock_raw_bars(self, stock, cutoff_str, min_keep_day, min_history_daily, period="day"):
        daily_path = self.provider.home / "vipdoc" / stock["exchange"] / "lday" / f"{stock['exchange']}{stock['key']}.day"
        raw_rows = self.quotes._read(daily_path, DAILY)
        if not len(raw_rows):
            return []
        limit_packed = int(cutoff_str.replace("-", ""))
        up_to = raw_rows[raw_rows["date"] <= limit_packed]
        if not len(up_to):
            return []
        ordered = up_to[np.argsort(up_to["date"], kind="stable")]
        last_for_day = np.concatenate([ordered["date"][:-1] != ordered["date"][1:], [True]])
        deduped = ordered[last_for_day]

        dates_col = deduped["date"]
        min_keep_packed = int(min_keep_day.replace("-", ""))
        split_at = int(np.searchsorted(dates_col, min_keep_packed, side="left"))
        start_idx = max(0, split_at - min_history_daily)
        if start_idx > 0 and period in ("week", "month"):
            first_parsed = daily_date(int(dates_col[start_idx]))
            if first_parsed is not None:
                first_bucket = bucket_key_for_day(first_parsed.isoformat(), period)
                while start_idx > 0:
                    prev_parsed = daily_date(int(dates_col[start_idx - 1]))
                    if prev_parsed is None or bucket_key_for_day(prev_parsed.isoformat(), period) != first_bucket:
                        break
                    start_idx -= 1
        sliced = deduped[start_idx:]
        opening_col = sliced["open"]
        high_col = sliced["high"]
        low_col = sliced["low"]
        close_col = sliced["close"]
        valid_mask = (
            (opening_col > 0) & (high_col > 0) & (low_col > 0) & (close_col > 0)
            & (low_col <= np.minimum(opening_col, close_col))
            & (high_col >= np.maximum(opening_col, close_col))
        )

        bars = []
        for packed_day, o, h, l, c, ok in zip(
            sliced["date"].tolist(),
            opening_col.tolist(),
            high_col.tolist(),
            low_col.tolist(),
            close_col.tolist(),
            valid_mask.tolist(),
        ):
            parsed = daily_date(int(packed_day))
            if parsed is None:
                continue
            day_str = parsed.isoformat()
            if ok:
                bars.append((day_str, o / 100.0, h / 100.0, l / 100.0, c / 100.0))
            else:
                bars.append((day_str, None, None, None, None))
        return bars

    def start(self, payload):
        params = normalize_params(payload)
        clock = self.clock().astimezone(TZ)
        daily_calendar, cutoff = self._calendar(clock)
        all_buckets = build_calendar_buckets(daily_calendar, params["period"])

        if params["startDate"] or params["endDate"]:
            timeline_buckets = [
                pair for pair in all_buckets
                if (not params["startDate"] or pair[1] >= params["startDate"])
                and (not params["endDate"] or pair[1] <= params["endDate"])
            ]
        else:
            timeline_buckets = all_buckets[-params["days"]:]
        if not timeline_buckets:
            raise DataError("所选日期范围内没有已收盘交易周期。")

        timeline_dates = [pair[1] for pair in timeline_buckets]
        catalog = self.provider.catalog()["stocks"]
        catalog_by_key = {s["key"]: s for s in catalog}
        groups_by_cat, groups_by_id, group_warnings = self._load_groups_index()

        scope_codes, scope_label, is_full_request = self._resolve_scope_codes(params, catalog_by_key, groups_by_id)
        full_universe, full_excluded = self._filter_catalog(catalog, params)

        if scope_codes is None:
            target_stocks = full_universe
            excluded = full_excluded
            is_full_universe = True
        else:
            selected = [catalog_by_key[k] for k in scope_codes if k in catalog_by_key]
            target_stocks, excluded = self._filter_catalog(selected, params)
            is_full_universe = False
        if not target_stocks:
            raise DataError("过滤后没有符合条件的股票，请调整排除条件或统计范围。")

        refresh = payload.get("refresh") is True
        target_keys = [s["key"] for s in target_stocks]
        full_keys = [s["key"] for s in full_universe]
        full_sig = self._formula_signature(params, timeline_dates, daily_calendar[-1], full_keys, True)
        own_sig = full_sig if is_full_universe else self._formula_signature(params, timeline_dates, daily_calendar[-1], target_keys, False)

        # Check cache: either exact match, OR reuse cached full-universe scan for any group/list slice!
        if not refresh:
            reused = None
            with self._lock:
                candidate = self._cache.get(own_sig) or (self._cache.get(full_sig) if not is_full_universe else None)
                if candidate is not None:
                    reused = candidate
            if reused is not None:
                expected_src = self._source_signature(reused["stocks"], params["adjust"], clock)
                if reused["sourceSignature"] == expected_src:
                    with self._lock:
                        self._cache.move_to_end(reused["signature"])
                        job_id = uuid.uuid4().hex[:12]
                        self._jobs[job_id] = {
                            "id": job_id,
                            "status": "complete",
                            "phase": "复用缓存结果",
                            "total": len(reused["stocks"]),
                            "processed": len(reused["stocks"]),
                            "excluded": reused["excluded"],
                            "cancel": threading.Event(),
                            "snapshot": reused,
                            "error": None,
                            "defaultScopeType": params["scopeType"],
                            "defaultGroupId": params["groupId"],
                            "defaultCodes": params["codes"],
                        }
                        self._trim_jobs(keep=job_id)
                    return {
                        "id": job_id,
                        "status": "complete",
                        "phase": "复用缓存结果",
                        "total": len(reused["stocks"]),
                        "processed": len(reused["stocks"]),
                        "cacheHit": True,
                        "isFullUniverse": reused["isFullUniverse"],
                        "scopeLabel": scope_label,
                    }

        source_sig = self._source_signature(target_stocks, params["adjust"], clock)
        job_id = uuid.uuid4().hex[:12]
        cancel_event = threading.Event()
        job = {
            "id": job_id,
            "status": "running",
            "phase": "正在读取本地行情并计算均线",
            "total": len(target_stocks),
            "processed": 0,
            "excluded": excluded,
            "cancel": cancel_event,
            "snapshot": None,
            "error": None,
            "defaultScopeType": params["scopeType"],
            "defaultGroupId": params["groupId"],
            "defaultCodes": params["codes"],
        }
        with self._lock:
            self._jobs[job_id] = job
            self._trim_jobs(keep=job_id)

        worker = threading.Thread(
            target=self._run_job,
            args=(
                job_id, own_sig, source_sig, params, target_stocks, excluded,
                is_full_universe, timeline_buckets, cutoff.isoformat(),
                groups_by_cat, groups_by_id, group_warnings,
            ),
            daemon=True,
            name="ma-bull-stats",
        )
        worker.start()
        return {
            "id": job_id,
            "status": "running",
            "phase": job["phase"],
            "total": len(target_stocks),
            "processed": 0,
            "cacheHit": False,
            "isFullUniverse": is_full_universe,
            "scopeLabel": scope_label,
        }

    def _trim_jobs(self, keep=None):
        while len(self._jobs) > 24:
            oldest = next(iter(self._jobs))
            if oldest == keep:
                keys = list(self._jobs)
                if len(keys) < 2:
                    break
                oldest = keys[1]
            self._jobs.pop(oldest, None)

    def _run_job(
        self, job_id, signature, source_sig, params, target_stocks, excluded,
        is_full_universe, timeline_buckets, cutoff_str, groups_by_cat, groups_by_id, group_warnings,
    ):
        with self._lock:
            job = self._jobs.get(job_id)
        if not job:
            return
        cancel_event = job["cancel"]
        n_stocks = len(target_stocks)
        t_len = len(timeline_buckets)
        timeline_pos = {bkey: i for i, (bkey, _day) in enumerate(timeline_buckets)}
        timeline_dates = [day for _bkey, day in timeline_buckets]

        periods_needed = all_required_periods(params)
        max_period = max(periods_needed)
        # Keep sufficient lookback bars before first timeline bucket.
        if params["maType"] == "ema":
            needed_bars = max(max_period * 4, max_period + 120) + params["slopeDays"] + 5
        else:
            needed_bars = max_period + params["slopeDays"] + 5
        if params["period"] == "week":
            min_history_daily = needed_bars * 5 + 25
        elif params["period"] == "month":
            min_history_daily = needed_bars * 23 + 45
        else:
            min_history_daily = needed_bars + 5

        first_day_str = timeline_dates[0]
        if params["period"] == "week":
            d0 = dt.date.fromisoformat(first_day_str)
            min_keep_day = (d0 - dt.timedelta(days=d0.weekday())).isoformat()
        elif params["period"] == "month":
            min_keep_day = first_day_str[:7] + "-01"
        else:
            min_keep_day = first_day_str

        keep_ma_matrix = (t_len * len(periods_needed) <= 3200)

        mask_mat = np.zeros((n_stocks, t_len), dtype=np.uint8)
        close_mat = np.full((n_stocks, t_len), np.nan, dtype=np.float32)
        change_mat = np.full((n_stocks, t_len), np.nan, dtype=np.float32)
        spread_mat = np.full((n_stocks, t_len), np.nan, dtype=np.float32)
        pb_gap_mat = np.full((n_stocks, t_len), np.nan, dtype=np.float32)
        pb_bits_mat = np.zeros((n_stocks, t_len), dtype=np.uint8)
        ma_mats = {p: np.full((n_stocks, t_len), np.nan, dtype=np.float32) for p in periods_needed} if keep_ma_matrix else None

        errors = 0
        chunk_size = 250

        try:
            for start_at in range(0, n_stocks, chunk_size):
                if cancel_event.is_set():
                    with self._lock:
                        job["status"] = "cancelled"
                        job["phase"] = "已取消"
                    return
                chunk = target_stocks[start_at:start_at + chunk_size]
                raw_by_idx = {}
                needs = {}
                for offset, stock in enumerate(chunk):
                    s_idx = start_at + offset
                    try:
                        bars = self._load_stock_raw_bars(stock, cutoff_str, min_keep_day, min_history_daily, period=params["period"])
                    except (OSError, DataError):
                        errors += 1
                        bars = []
                    raw_by_idx[s_idx] = bars
                    if bars and params["adjust"] != "none":
                        needs[stock["code"]] = {row[0] for row in bars if row[4] is not None}

                factors = self.quotes._factors(needs) if needs else {}
                if cancel_event.is_set():
                    with self._lock:
                        job["status"] = "cancelled"
                        job["phase"] = "已取消"
                    return

                for offset, stock in enumerate(chunk):
                    s_idx = start_at + offset
                    bars = raw_by_idx.get(s_idx) or []
                    if not bars:
                        continue
                    code = stock["code"]
                    stock_factors = {row[0]: factors[(code, row[0])] for row in bars if (code, row[0]) in factors} if params["adjust"] != "none" else {}
                    period_bars = adjust_and_aggregate_bars(bars, stock_factors, params["adjust"], params["period"])
                    res = evaluate_stock_ma_series(period_bars, params, timeline_pos, collect_ma_values=keep_ma_matrix)
                    mask_mat[s_idx] = res["mask"]
                    close_mat[s_idx] = res["close"]
                    change_mat[s_idx] = res["change"]
                    spread_mat[s_idx] = res["bullSpread"]
                    pb_gap_mat[s_idx] = res["pbGap"]
                    pb_bits_mat[s_idx] = res["pbBits"]
                    if keep_ma_matrix and res["maValues"] is not None:
                        for p in periods_needed:
                            ma_mats[p][s_idx] = res["maValues"][p]

                with self._lock:
                    job["processed"] = min(n_stocks, start_at + len(chunk))

            key_to_idx = {stock["key"]: i for i, stock in enumerate(target_stocks)}
            # Pre-index group member row indices for ultra-fast breakdown & scope slicing
            group_row_indices = {}
            for gid, grp in groups_by_id.items():
                idxs = [key_to_idx[k] for k in grp["codes"] if k in key_to_idx]
                group_row_indices[gid] = np.array(idxs, dtype=np.int32)

            snapshot = {
                "signature": signature,
                "sourceSignature": source_sig,
                "algorithmVersion": ALGORITHM_VERSION,
                "params": params,
                "periodsNeeded": periods_needed,
                "stocks": target_stocks,
                "keyToIdx": key_to_idx,
                "excluded": excluded,
                "errors": errors,
                "isFullUniverse": is_full_universe,
                "cutoff": cutoff_str,
                "minKeepDay": min_keep_day,
                "minHistoryDaily": min_history_daily,
                "timelineBuckets": timeline_buckets,
                "timelineDates": timeline_dates,
                "dateToIdx": {day: i for i, day in enumerate(timeline_dates)},
                "mask": mask_mat,
                "close": close_mat,
                "change": change_mat,
                "bullSpread": spread_mat,
                "pbGap": pb_gap_mat,
                "pbBits": pb_bits_mat,
                "maMats": ma_mats,
                "groupsByCategory": groups_by_cat,
                "groupsById": groups_by_id,
                "groupRowIndices": group_row_indices,
                "groupWarnings": group_warnings,
            }

            with self._lock:
                if cancel_event.is_set():
                    job["status"] = "cancelled"
                    job["phase"] = "已取消"
                    return
                job["snapshot"] = snapshot
                job["status"] = "complete"
                job["phase"] = "统计完成"
                job["processed"] = n_stocks
                self._cache[signature] = snapshot
                self._cache.move_to_end(signature)
                while len(self._cache) > 4:
                    self._cache.popitem(last=False)
        except Exception as exc:
            with self._lock:
                job["status"] = "failed"
                job["phase"] = "统计失败"
                job["error"] = str(exc) if isinstance(exc, DataError) else "多头均线统计失败，请刷新重试。"

    def _get_job(self, job_id):
        with self._lock:
            job = self._jobs.get(job_id)
        if not job:
            raise KeyError(job_id)
        return job

    def _get_snapshot_and_defaults(self, version):
        if not isinstance(version, str) or not version:
            raise DataError("查询须提供已完成的版本 ID。")
        job = self._get_job(version)
        with self._lock:
            status = job["status"]
            snapshot = job["snapshot"]
            defaults = (job.get("defaultScopeType"), job.get("defaultGroupId"), job.get("defaultCodes"))
        if status != "complete" or snapshot is None:
            raise StatsNotReady("多头均线统计尚未完成，请稍候。")
        return snapshot, defaults

    def _get_snapshot(self, version):
        snapshot, _ = self._get_snapshot_and_defaults(version)
        return snapshot

    def status(self, job_id):
        job = self._get_job(job_id)
        with self._lock:
            snap = job["snapshot"]
            base = {
                "id": job["id"],
                "status": job["status"],
                "phase": job["phase"],
                "total": job["total"],
                "processed": job["processed"],
                "excluded": job["excluded"],
                "error": job["error"],
            }
        if base["status"] == "complete" and snap is not None:
            base.update(
                version=job["id"],
                isFullUniverse=snap["isFullUniverse"],
                startDate=snap["timelineDates"][0],
                endDate=snap["timelineDates"][-1],
                tradingPeriods=len(snap["timelineDates"]),
            )
        return base

    def cancel(self, job_id):
        job = self._get_job(job_id)
        job["cancel"].set()
        with self._lock:
            if job["status"] == "running":
                job["status"] = "cancelled"
                job["phase"] = "已取消"
        return self.status(job_id)

    def _resolve_slice(self, snapshot, scope_type=None, group_id=None, codes=None):
        """Resolve a requested scope into (row_indices_ndarray, label, resolved_scope_type, resolved_group_id)."""
        p = snapshot["params"]
        scope_type = scope_type if scope_type is not None else p["scopeType"]
        if scope_type not in VALID_SCOPE_TYPES:
            raise DataError("统计范围参数无效。")

        if group_id in ("", None):
            group_id = None

        n_all = len(snapshot["stocks"])
        if scope_type == "all":
            if not snapshot["isFullUniverse"]:
                raise StatsNotReady("当前缓存仅为局部范围，请重新扫描全市场。")
            return np.arange(n_all, dtype=np.int32), "全部", "all", None

        if scope_type == "list":
            if codes is None:
                if p["scopeType"] == "list":
                    return np.arange(n_all, dtype=np.int32), "当前列表范围", "list", None
                raise DataError("当前列表范围查询须提供股票代码列表。")
            key_to_idx = snapshot["keyToIdx"]
            idxs = [key_to_idx[k] for k in codes if isinstance(k, str) and k in key_to_idx]
            return np.array(idxs, dtype=np.int32), "当前列表范围", "list", None

        # board / industry / concept / style
        if group_id is None:
            if not snapshot["isFullUniverse"]:
                raise StatsNotReady("当前缓存仅为单一分组，请重新扫描全市场以查看全部板块/概念。")
            return np.arange(n_all, dtype=np.int32), f"全部（按{CATEGORY_LABELS[scope_type]}分布）", scope_type, None

        grp = snapshot["groupsById"].get(group_id)
        if not grp or grp["category"] != scope_type:
            raise DataError(f"所选{CATEGORY_LABELS[scope_type]}分类不存在。")
        if not snapshot["isFullUniverse"] and p.get("groupId") != group_id:
            raise StatsNotReady("切换到其他板块/概念需要重新计算。")
        idxs = snapshot["groupRowIndices"].get(group_id, np.empty(0, dtype=np.int32))
        return idxs, f"{CATEGORY_LABELS[scope_type]} · {grp['name']}", scope_type, group_id

    def _compute_breakdown(self, snapshot, category, t_idx, search="", sort_key="bullCount", order="desc"):
        if category not in VALID_GROUP_CATEGORIES:
            raise DataError("分组分布维度须为 board（板块）、industry（行业）、concept（概念）或 style（风格）。")
        if sort_key not in VALID_BREAKDOWN_SORTS:
            raise DataError("分组排序字段无效。")
        if order not in ("asc", "desc"):
            raise DataError("排序方向须为 asc 或 desc。")

        p = snapshot["params"]
        pb_enabled = bool(p["pullbacks"])
        pb_req_bull = p["pullbackRequireBull"]
        day_mask = snapshot["mask"][:, t_idx]
        prev_mask = snapshot["mask"][:, t_idx - 1] if t_idx > 0 else None
        q = normalize_search(search or "")

        rows = []
        for grp in snapshot["groupsByCategory"].get(category) or []:
            if q and not matches_stock({
                "key": grp["id"],
                "code": grp["section"],
                "name": grp["name"],
                "searchKeys": grp.get("searchKeys") or [],
                "searchPinyin": grp.get("searchPinyin"),
            }, q):
                continue
            idxs = snapshot["groupRowIndices"].get(grp["id"])
            if idxs is None or not len(idxs):
                continue
            m = day_mask[idxs]
            eligible = int(np.count_nonzero(m & BIT_BULL_ELIGIBLE))
            bull_count = int(np.count_nonzero(m & BIT_BULL_HIT))
            bull_rate = (bull_count / eligible * 100.0) if eligible else None

            if pb_enabled:
                pb_elig = int(np.count_nonzero(m & BIT_PB_ELIGIBLE))
                both_elig = int(np.count_nonzero((m & (BIT_BULL_ELIGIBLE | BIT_PB_ELIGIBLE)) == (BIT_BULL_ELIGIBLE | BIT_PB_ELIGIBLE)))
                pb_count = int(np.count_nonzero(m & BIT_PB_HIT))
                bull_pb_count = int(np.count_nonzero(m & BIT_BULL_PB_HIT))
                pb_rate = (pb_count / pb_elig * 100.0) if pb_elig else None
                bull_pb_rate = (bull_pb_count / both_elig * 100.0) if both_elig else None
            else:
                pb_count = bull_pb_count = 0
                pb_rate = bull_pb_rate = None

            if prev_mask is not None:
                pm = prev_mask[idxs]
                prev_bull = int(np.count_nonzero(pm & BIT_BULL_HIT))
                bull_delta = bull_count - prev_bull
                if pb_enabled:
                    prev_bpb = int(np.count_nonzero(pm & (BIT_BULL_PB_HIT if pb_req_bull else BIT_PB_HIT)))
                    active_pb = bull_pb_count if pb_req_bull else pb_count
                    bull_pb_delta = active_pb - prev_bpb
                else:
                    bull_pb_delta = 0
            else:
                bull_delta = None
                bull_pb_delta = None

            active_pb_count = bull_pb_count if pb_req_bull else pb_count
            active_pb_rate = bull_pb_rate if pb_req_bull else pb_rate
            rows.append({
                "id": grp["id"],
                "name": grp["name"],
                "category": category,
                "section": grp["section"],
                "totalMembers": len(idxs),
                "eligible": eligible,
                "bullCount": bull_count,
                "bullRate": bull_rate,
                "bullDelta": bull_delta,
                "pullbackCount": pb_count,
                "pullbackRate": pb_rate,
                "bullPullbackCount": bull_pb_count,
                "bullPullbackRate": bull_pb_rate,
                "bullPullbackDelta": bull_pb_delta,
                "activePullbackCount": active_pb_count,
                "activePullbackRate": active_pb_rate,
            })

        reverse = order == "desc"
        if sort_key == "name":
            rows.sort(key=lambda r: r["name"], reverse=reverse)
        else:
            def _key(r):
                v = r.get(sort_key)
                if v is None:
                    return (1, 0.0, r["name"])
                return (0, -v if reverse else v, -r["bullCount"], r["name"])
            rows.sort(key=_key)
        return rows

    def query(self, payload):
        if not isinstance(payload, dict):
            raise DataError("查询参数必须为 JSON 对象。")
        snapshot, (def_scope, def_group, def_codes) = self._get_snapshot_and_defaults(payload.get("version"))
        p = snapshot["params"]
        dates = snapshot["timelineDates"]
        pb_enabled = bool(p["pullbacks"])
        pb_req_bull = p["pullbackRequireBull"]

        req_scope = payload["scopeType"] if "scopeType" in payload else def_scope
        req_group = payload["groupId"] if "groupId" in payload else def_group
        req_codes = payload["codes"] if "codes" in payload else def_codes
        idxs, scope_label, scope_type, group_id = self._resolve_slice(
            snapshot,
            scope_type=req_scope,
            group_id=req_group,
            codes=req_codes,
        )
        timeline = _aggregate_timeline(snapshot["mask"][idxs], dates, pb_enabled, pb_req_bull)

        eligible_rows = [r for r in timeline if r["eligible"] > 0]
        default_date = eligible_rows[-1]["date"] if eligible_rows else dates[-1]
        trailing_unavail = [r["date"] for r in timeline[snapshot["dateToIdx"][default_date] + 1:] if r["eligible"] == 0]

        req_date = payload.get("date")
        if req_date in (None, ""):
            selected_date = default_date
        elif req_date in snapshot["dateToIdx"]:
            selected_date = req_date
        else:
            # Snap to nearest earlier available date if exact date is not in timeline
            earlier = [d for d in dates if d <= req_date]
            selected_date = earlier[-1] if earlier else default_date
        t_idx = snapshot["dateToIdx"][selected_date]

        cur = timeline[t_idx]
        prev = timeline[t_idx - 1] if t_idx > 0 else None
        stat_rows = eligible_rows if eligible_rows else timeline
        bull_counts = [r["bullCount"] for r in stat_rows]
        pb_counts = [r["activePullbackCount"] for r in stat_rows]
        max_bull_row = max(stat_rows, key=lambda r: (r["bullCount"], r["date"]))
        min_bull_row = min(stat_rows, key=lambda r: (r["bullCount"], r["date"]))
        max_pb_row = max(stat_rows, key=lambda r: (r["activePullbackCount"], r["date"]))

        snapshot_summary = {
            **cur,
            "bullDelta": (cur["bullCount"] - prev["bullCount"]) if prev is not None else None,
            "bullRateDelta": (cur["bullRate"] - prev["bullRate"]) if (prev is not None and cur["bullRate"] is not None and prev["bullRate"] is not None) else None,
            "activePullbackDelta": (cur["activePullbackCount"] - prev["activePullbackCount"]) if prev is not None else None,
            "pullbackDelta": (cur["pullbackCount"] - prev["pullbackCount"]) if prev is not None else None,
            "bullPullbackDelta": (cur["bullPullbackCount"] - prev["bullPullbackCount"]) if prev is not None else None,
            "avgBullCount": (math.fsum(bull_counts) / len(bull_counts)) if bull_counts else 0.0,
            "maxBullCount": max_bull_row["bullCount"],
            "maxBullDate": max_bull_row["date"],
            "minBullCount": min_bull_row["bullCount"],
            "minBullDate": min_bull_row["date"],
            "avgPullbackCount": (math.fsum(pb_counts) / len(pb_counts)) if pb_counts else 0.0,
            "maxPullbackCount": max_pb_row["activePullbackCount"],
            "maxPullbackDate": max_pb_row["date"],
        }

        # Multi-group comparison overlay on the same timeline
        compare_ids = payload.get("compareGroupIds") or []
        if not isinstance(compare_ids, list) or len(compare_ids) > 5:
            raise DataError("同轴对比分组最多选择 5 个。")
        compare_series = []
        if snapshot["isFullUniverse"] and compare_ids:
            seen_cmp = set()
            for cid in compare_ids:
                if not isinstance(cid, str) or cid in seen_cmp:
                    continue
                grp = snapshot["groupsById"].get(cid)
                if not grp:
                    continue
                seen_cmp.add(cid)
                c_idxs = snapshot["groupRowIndices"].get(cid, np.empty(0, dtype=np.int32))
                compare_series.append({
                    "id": grp["id"],
                    "name": grp["name"],
                    "category": grp["category"],
                    "section": grp["section"],
                    "totalMembers": len(c_idxs),
                    "timeline": _aggregate_timeline(snapshot["mask"][c_idxs], dates, pb_enabled, pb_req_bull),
                })

        # Category breakdown for selectedDate
        default_cat = scope_type if scope_type in VALID_GROUP_CATEGORIES else "board"
        breakdown_cat = payload.get("breakdownCategory", default_cat)
        if breakdown_cat not in VALID_GROUP_CATEGORIES:
            breakdown_cat = "board"
        breakdown = []
        if snapshot["isFullUniverse"]:
            breakdown = self._compute_breakdown(
                snapshot,
                breakdown_cat,
                t_idx,
                search=payload.get("breakdownSearch", ""),
                sort_key=payload.get("breakdownSort", "bullCount"),
                order=payload.get("breakdownOrder", "desc"),
            )

        return {
            "version": payload.get("version"),
            "algorithmVersion": ALGORITHM_VERSION,
            "meta": {
                "params": p,
                "periodLabel": PERIOD_LABELS[p["period"]],
                "adjustLabel": ADJUSTMENTS[p["adjust"]],
                "maTypeLabel": MA_TYPE_LABELS[p["maType"]],
                "pullbackEnabled": pb_enabled,
                "isFullUniverse": snapshot["isFullUniverse"],
                "startDate": dates[0],
                "endDate": dates[-1],
                "tradingPeriods": len(dates),
                "scanned": len(snapshot["stocks"]),
                "excluded": snapshot["excluded"],
                "errors": snapshot["errors"],
                "groupWarnings": snapshot["groupWarnings"],
                "groupCounts": {cat: len(snapshot["groupsByCategory"].get(cat) or []) for cat in VALID_GROUP_CATEGORIES},
            },
            "scopeType": scope_type,
            "groupId": group_id,
            "scopeLabel": scope_label,
            "scopeTotal": len(idxs),
            "date": selected_date,
            "defaultDate": default_date,
            "trailingUnavailableDates": trailing_unavail,
            "snapshot": snapshot_summary,
            "timeline": timeline,
            "compareSeries": compare_series,
            "breakdownCategory": breakdown_cat,
            "breakdown": breakdown,
        }

    def _compute_stock_ma_on_demand(self, snapshot, s_idx, t_idx):
        """Fallback MA value lookup when timeline*periods exceeded compact in-memory cap."""
        stock = snapshot["stocks"][s_idx]
        p = snapshot["params"]
        bars = self._load_stock_raw_bars(stock, snapshot["cutoff"], snapshot["minKeepDay"], snapshot["minHistoryDaily"], period=p["period"])
        if not bars:
            return {}
        stock_factors = {}
        if p["adjust"] != "none":
            needs = {stock["code"]: {row[0] for row in bars if row[4] is not None}}
            fetched = self.quotes._factors(needs)
            stock_factors = {row[0]: fetched[(stock["code"], row[0])] for row in bars if (stock["code"], row[0]) in fetched}
        period_bars = adjust_and_aggregate_bars(bars, stock_factors, p["adjust"], p["period"])
        bkey = snapshot["timelineBuckets"][t_idx][0]
        target_pos = next((i for i, row in enumerate(period_bars) if row[0] == bkey), None)
        if target_pos is None:
            return {}
        closes = np.array([math.nan if r[5] is None else r[5] for r in period_bars], dtype=np.float64)
        out = {}
        for period in snapshot["periodsNeeded"]:
            arr = compute_ma(closes, period, p["maType"])
            v = arr[target_pos]
            out[str(period)] = round(float(v), 4) if math.isfinite(v) else None
        return out

    def stocks(self, payload):
        if not isinstance(payload, dict):
            raise DataError("股票明细查询参数必须为 JSON 对象。")
        snapshot, (def_scope, def_group, def_codes) = self._get_snapshot_and_defaults(payload.get("version"))
        p = snapshot["params"]
        dates = snapshot["timelineDates"]

        req_scope = payload["scopeType"] if "scopeType" in payload else def_scope
        req_group = payload["groupId"] if "groupId" in payload else def_group
        req_codes = payload["codes"] if "codes" in payload else def_codes
        idxs, scope_label, scope_type, group_id = self._resolve_slice(
            snapshot,
            scope_type=req_scope,
            group_id=req_group,
            codes=req_codes,
        )
        req_date = payload.get("date") or dates[-1]
        if req_date not in snapshot["dateToIdx"]:
            raise DataError("所选日期不在当前统计时间轴范围内。")
        t_idx = snapshot["dateToIdx"][req_date]

        bucket = payload.get("bucket", "bull")
        if bucket not in VALID_BUCKETS:
            raise DataError("股票明细类别无效。")
        sort_key = payload.get("sort", "changePct")
        if sort_key not in VALID_STOCK_SORTS:
            raise DataError("排序字段无效。")
        order = payload.get("order", "desc")
        if order not in ("asc", "desc"):
            raise DataError("排序方向无效。")
        page = _check_int(payload.get("page", 1), 1, 100000, "页码")
        page_size = _check_int(payload.get("pageSize", 60), 1, 200, "每页条数")
        q = normalize_search(payload.get("search", "") or "")

        day_mask = snapshot["mask"][:, t_idx]
        close_col = snapshot["close"][:, t_idx]
        change_col = snapshot["change"][:, t_idx]
        spread_col = snapshot["bullSpread"][:, t_idx]
        pb_gap_col = snapshot["pbGap"][:, t_idx]
        pb_bits_col = snapshot["pbBits"][:, t_idx]
        ma_mats = snapshot["maMats"]
        pullbacks = p["pullbacks"]

        # Bucket counts for the scope on selected date
        scope_mask = day_mask[idxs]
        counts = {
            "bull": int(np.count_nonzero(scope_mask & BIT_BULL_HIT)),
            "bull_pullback": int(np.count_nonzero(scope_mask & BIT_BULL_PB_HIT)),
            "pullback": int(np.count_nonzero(scope_mask & BIT_PB_HIT)),
            "unavailable": int(np.count_nonzero((scope_mask & BIT_BULL_ELIGIBLE) == 0)),
        }

        if bucket == "bull":
            matched_idxs = idxs[(scope_mask & BIT_BULL_HIT) != 0]
        elif bucket == "bull_pullback":
            matched_idxs = idxs[(scope_mask & BIT_BULL_PB_HIT) != 0]
        elif bucket == "pullback":
            matched_idxs = idxs[(scope_mask & BIT_PB_HIT) != 0]
        else:
            matched_idxs = idxs[(scope_mask & BIT_BULL_ELIGIBLE) == 0]

        records = []
        stocks_list = snapshot["stocks"]
        for s_idx_np in matched_idxs:
            s_idx = int(s_idx_np)
            stock = stocks_list[s_idx]
            if q and not matches_stock(stock, q):
                continue
            m_val = int(day_mask[s_idx])
            c_val = float(close_col[s_idx])
            chg_val = float(change_col[s_idx])
            spr_val = float(spread_col[s_idx])
            pbg_val = float(pb_gap_col[s_idx])
            records.append((
                s_idx,
                stock,
                m_val,
                c_val if math.isfinite(c_val) else None,
                chg_val if math.isfinite(chg_val) else None,
                spr_val if math.isfinite(spr_val) else None,
                pbg_val if math.isfinite(pbg_val) else None,
                int(pb_bits_col[s_idx]),
            ))

        reverse = order == "desc"
        if sort_key == "key":
            records.sort(key=lambda r: r[1]["key"], reverse=reverse)
        else:
            col_idx = {"close": 3, "changePct": 4, "bullSpread": 5, "pullbackGap": 6}[sort_key]
            def _skey(r):
                v = r[col_idx]
                if v is None:
                    return (1, 0.0, r[1]["key"])
                return (0, -v if reverse else v, r[1]["key"])
            records.sort(key=_skey)

        total = len(records)
        pages = max(1, (total + page_size - 1) // page_size)
        page = min(page, pages)
        page_slice = records[(page - 1) * page_size:page * page_size]

        out_rows = []
        for s_idx, stock, m_val, c_val, chg_val, spr_val, pbg_val, pb_bits in page_slice:
            if ma_mats is not None:
                ma_vals = {}
                for period in snapshot["periodsNeeded"]:
                    v = float(ma_mats[period][s_idx, t_idx])
                    ma_vals[str(period)] = round(v, 4) if math.isfinite(v) else None
            else:
                ma_vals = self._compute_stock_ma_on_demand(snapshot, s_idx, t_idx)

            matched_pb = [
                pullbacks[i]["label"]
                for i in range(len(pullbacks))
                if pb_bits & (1 << i)
            ]
            reason = ""
            if not (m_val & BIT_BULL_ELIGIBLE):
                if not (m_val & BIT_HAS_BAR):
                    reason = "当日停牌或本地日线缺失"
                elif m_val & BIT_MISSING_FACTOR:
                    reason = "复权因子缺失（不回退不复权）"
                else:
                    reason = "历史K线不足或存在无效价格"

            out_rows.append({
                "key": stock["key"],
                "code": stock["code"],
                "name": stock["name"],
                "exchange": stock["exchange"],
                "close": round(c_val, 4) if c_val is not None else None,
                "changePct": round(chg_val, 2) if chg_val is not None else None,
                "bull": bool(m_val & BIT_BULL_HIT),
                "pullback": bool(m_val & BIT_PB_HIT),
                "bullPullback": bool(m_val & BIT_BULL_PB_HIT),
                "bullSpreadPct": round(spr_val, 2) if spr_val is not None else None,
                "pullbackGapPct": round(pbg_val, 2) if pbg_val is not None else None,
                "matchedPullbacks": matched_pb,
                "maValues": ma_vals,
                "reason": reason,
            })

        return {
            "version": payload.get("version"),
            "date": req_date,
            "scopeType": scope_type,
            "groupId": group_id,
            "scopeLabel": scope_label,
            "bucket": bucket,
            "counts": counts,
            "maTypeLabel": MA_TYPE_LABELS[p["maType"]],
            "maPeriods": p["maPeriods"],
            "periodsNeeded": snapshot["periodsNeeded"],
            "total": total,
            "page": page,
            "pageSize": page_size,
            "rows": out_rows,
        }

    def export_csv(self, payload):
        if not isinstance(payload, dict):
            raise DataError("导出参数必须为 JSON 对象。")
        kind = payload.get("kind", "timeline")
        if kind == "timeline":
            data = self.query(payload)
            p = data["meta"]["params"]
            prefix = MA_TYPE_LABELS[p["maType"]]
            combo = "/".join(str(x) for x in p["maPeriods"])
            header = [
                "日期", "统计范围", "均线组合", "有效样本", "不可计算",
                "多头均线数量", "多头占比%", "多头+回踩数量", "多头+回踩占比%",
                "纯回踩组合数量", "纯回踩占比%",
            ]
            rows = [header]
            for row in data["timeline"]:
                rows.append([
                    row["date"], data["scopeLabel"], f"{prefix}({combo})",
                    row["eligible"], row["unavailable"],
                    row["bullCount"], round(row["bullRate"], 2) if row["bullRate"] is not None else "",
                    row["bullPullbackCount"], round(row["bullPullbackRate"], 2) if row["bullPullbackRate"] is not None else "",
                    row["pullbackCount"], round(row["pullbackRate"], 2) if row["pullbackRate"] is not None else "",
                ])
            return csv_bytes(rows)

        if kind == "breakdown":
            data = self.query(payload)
            header = [
                "日期", "维度", "分类", "名称", "成份数", "有效样本",
                "多头均线数量", "多头占比%", "多头较前日",
                "多头+回踩数量", "多头+回踩占比%", "回踩较前日", "纯回踩数量",
            ]
            rows = [header]
            for row in data["breakdown"]:
                rows.append([
                    data["date"], CATEGORY_LABELS.get(row["category"], row["category"]),
                    row["section"], row["name"], row["totalMembers"], row["eligible"],
                    row["bullCount"], round(row["bullRate"], 2) if row["bullRate"] is not None else "",
                    row["bullDelta"] if row["bullDelta"] is not None else "",
                    row["bullPullbackCount"], round(row["bullPullbackRate"], 2) if row["bullPullbackRate"] is not None else "",
                    row["bullPullbackDelta"] if row["bullPullbackDelta"] is not None else "",
                    row["pullbackCount"],
                ])
            return csv_bytes(rows)

        if kind == "stocks":
            snapshot = self._get_snapshot(payload.get("version"))
            p = snapshot["params"]
            prefix = MA_TYPE_LABELS[p["maType"]]
            # Fetch up to all matched rows in batches of 200 (safe bounded cap 10000)
            first = self.stocks({**payload, "page": 1, "pageSize": 200})
            all_rows = list(first["rows"])
            pages = min(50, max(1, (first["total"] + 199) // 200))
            for pg in range(2, pages + 1):
                chunk = self.stocks({**payload, "page": pg, "pageSize": 200})
                all_rows.extend(chunk["rows"])
            ma_cols = [f"{prefix}{n}" for n in first["periodsNeeded"]]
            header = [
                "日期", "范围", "代码", "名称", "收盘价", "涨跌幅%",
                "多头均线", "命中回踩", "多头发散%", "回踩偏离%", "命中回踩规则",
                *ma_cols, "说明",
            ]
            rows = [header]
            for r in all_rows:
                rows.append([
                    first["date"], first["scopeLabel"], r["code"], r["name"],
                    r["close"] if r["close"] is not None else "",
                    r["changePct"] if r["changePct"] is not None else "",
                    "是" if r["bull"] else "否",
                    "是" if r["pullback"] else "否",
                    r["bullSpreadPct"] if r["bullSpreadPct"] is not None else "",
                    r["pullbackGapPct"] if r["pullbackGapPct"] is not None else "",
                    " / ".join(r["matchedPullbacks"]),
                    *(r["maValues"].get(str(n), "") if r["maValues"].get(str(n)) is not None else "" for n in first["periodsNeeded"]),
                    r["reason"],
                ])
            return csv_bytes(rows)

        raise DataError("导出类型须为 timeline、breakdown 或 stocks。")
