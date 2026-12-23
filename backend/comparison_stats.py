"""Comparison distributions and conditional returns from read-only price history."""
from __future__ import annotations

from bisect import bisect_left, bisect_right
from collections import OrderedDict
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
import copy
import datetime as dt
from decimal import Decimal
import json
import logging
import math
from pathlib import Path
import threading
import time
import uuid

from comparison_baseline_stats import calendar_dates
from comparison_inputs import ComparisonInputCache, LoadedComparisonInput
from comparison_filter import daily_records, period_start
from factor_cache import historical_factor_fingerprints
from list_breadth import PriceRanges, price_chart_rows
from market_data import CHART_PERIODS, DataError, TZ, read_minute_bars, valid_factor
from market_stats import StatsNotReady
from runtime_support import file_fingerprints, redact
from stock_comparison import StockComparison

ALGORITHM_VERSION = 3
DEFAULT_BINS = {"change": [-10, -5, -3, 0, 3, 5, 10], "amplitude": [3, 5, 7, 10, 15]}
DEFAULT_THRESHOLDS = {"change": {"greater": 5, "less": -5}, "amplitude": {"greater": 7, "less": 7}}
DISTRIBUTION_WORKERS = 4


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def timestamp(value, clock):
    try:
        parsed = dt.datetime.strptime(value, "%Y-%m-%d %H:%M").replace(tzinfo=TZ)
        if parsed.strftime("%Y-%m-%d %H:%M") != value or parsed > clock:
            raise ValueError()
        return value
    except (TypeError, ValueError):
        raise DataError("统计时间须为已收盘的北京时间（YYYY-MM-DD HH:MM）。") from None


def validate(payload, clock):
    codes = payload.get("codes")
    if not isinstance(codes, list) or len(codes) > 20000 or any(not StockComparison._valid_key(key) for key in codes):
        raise DataError("统计副图须提交有效的股票代码或指数标识数组。")
    period, adjust, metric = payload.get("period"), payload.get("adjust", "qfq"), payload.get("metric", "change")
    if (not isinstance(period, str) or period not in CHART_PERIODS | {"cycle"}
            or adjust not in ("none", "qfq", "hfq") or not isinstance(metric, str) or metric not in DEFAULT_BINS):
        raise DataError("统计副图的周期、复权方式或指标无效。")
    if not StockComparison._valid_key(payload.get("reference")):
        raise DataError("统计副图须提供有效的参考对象。")
    timeline = payload.get("timeline")
    if not isinstance(timeline, list) or not 1 <= len(timeline) <= 20000:
        raise DataError("统计副图须提供完整参考时间轴。")
    timeline = [timestamp(at, clock) for at in timeline]
    if timeline != sorted(set(timeline)):
        raise DataError("统计副图时间轴须严格递增且不能重复。")
    analysis = payload.get("analysis", "distribution")
    if analysis not in ("distribution", "transition", "records"):
        raise DataError("统计分析类型无效。")
    if analysis == "records":
        windows = payload.get("windows", [5, 20, 60])
        if (not isinstance(windows, list) or not windows
                or any(type(n) is not int or not 1 <= n <= 3840 for n in windows) or len(set(windows)) > 8
                or type(payload.get("refresh", False)) is not bool):
            raise DataError("新高新低须选择1—8个1—3840根K线窗口。")
        return dict(analysis=analysis, codes=sorted(set(codes)), reference=payload["reference"], period=period,
                    adjust=adjust, timeline=timeline, windows=sorted(set(windows)), baselineDate=payload.get("baselineDate"),
                    cycleContext=payload.get("cycleContext"), comparisonMode="relative", metric="amplitude", amplitudeAlgorithm="span")
    if analysis == "transition":
        before, after = payload.get("beforeDays", 5), payload.get("afterWindows", [1, 3, 5, 10, 20])
        if (type(before) is not int or not 1 <= before <= 3840 or not isinstance(after, list)
                or not after or any(type(n) is not int or not 1 <= n <= 3840 for n in after) or len(set(after)) > 8):
            raise DataError("前N日须为1—3840整数，后M日须为1—8个1—3840整数窗口。")
        if type(payload.get("refresh", False)) is not bool:
            raise DataError("刷新标志无效。")
        return dict(analysis=analysis, codes=sorted(set(codes)), reference=payload["reference"], period=period,
                    adjust=adjust, timeline=timeline, baselineAt=timestamp(payload.get("baselineAt", timeline[0]), clock),
                    beforeDays=before, afterWindows=sorted(set(after)), baselineDate=payload.get("baselineDate"),
                    cycleContext=payload.get("cycleContext"), comparisonMode="fixed", metric="change", amplitudeAlgorithm="span")
    mode, windows = payload.get("comparisonMode", "fixed"), payload.get("windows", [1, 3, 5, 10, 20])
    if (mode not in ("fixed", "relative") or not isinstance(windows, list) or not 1 <= len(windows) <= 8
            or any(type(n) is not int or not 1 <= n <= 3840 for n in windows) or len(set(windows)) != len(windows)):
        raise DataError("请选择1—8个不同的1—3840交易日窗口。")
    thresholds, bins = payload.get("thresholds", DEFAULT_THRESHOLDS[metric]), payload.get("bins", DEFAULT_BINS[metric])
    if (not isinstance(thresholds, dict) or set(thresholds) != {"greater", "less"}
            or any(not finite(n) for n in thresholds.values())
            or metric == "amplitude" and any(n < 0 for n in thresholds.values())):
        raise DataError("阈值须为有限数，振幅阈值须非负。")
    if (not isinstance(bins, list) or not 1 <= len(bins) <= 15 or any(not finite(n) for n in bins)
            or any(a >= b for a, b in zip(bins, bins[1:])) or metric == "amplitude" and bins[0] <= 0):
        raise DataError("分档须有1—15个有限、严格递增边界，振幅边界须大于零。")
    algorithm = payload.get("amplitudeAlgorithm", "span")
    if algorithm not in ("span", "max", "mean") or type(payload.get("refresh", False)) is not bool:
        raise DataError("振幅算法或刷新标志无效。")
    config = dict(analysis=analysis, codes=sorted(set(codes)), reference=payload["reference"], period=period, adjust=adjust,
                  timeline=timeline, metric=metric, comparisonMode=mode, windows=sorted(windows) if mode == "relative" else [],
                  thresholds=thresholds, bins=bins, amplitudeAlgorithm=algorithm,
                  baselineDate=payload.get("baselineDate"), cycleContext=payload.get("cycleContext"))
    if mode == "fixed":
        config["baselineAt"] = timestamp(payload.get("baselineAt", timeline[0]), clock)
    return config


class MetricIndex:
    """Prefix sums and a max tree for single-candle metrics (O(log n) queries)."""
    def __init__(self, values):
        self.bad, self.sums = [0], [Decimal(0)]
        self.size = 1 << max(0, (len(values) - 1).bit_length())
        self.tree = [Decimal(0)] * (self.size * 2)
        for i, value in enumerate(values):
            self.bad.append(self.bad[-1] + (value is None))
            self.sums.append(self.sums[-1] + (value or 0))
            self.tree[self.size + i] = value or Decimal(0)
        for i in range(self.size - 1, 0, -1):
            self.tree[i] = max(self.tree[i * 2:i * 2 + 2])

    def query(self, left, right):
        if self.bad[right] != self.bad[left]:
            return None
        total, maximum = self.sums[right] - self.sums[left], Decimal(0)
        lo, hi = left + self.size, right + self.size
        while lo < hi:
            if lo & 1:
                maximum = max(maximum, self.tree[lo]); lo += 1
            if hi & 1:
                hi -= 1; maximum = max(maximum, self.tree[hi])
            lo //= 2; hi //= 2
        return total, maximum


class Instrument:
    def __init__(self, rows, daily, factors, adjust, calendar, period, ranges, single=True):
        self.raw = PriceRanges(rows, factors, adjust, calendar, minute=period.isdigit())
        self.calendar, self.period = calendar, period
        self.daily = {row[0] + " 15:00": Decimal(str(row[5])) * Decimal(str(1 if adjust == "none" else factors[row[0]]))
                      for row in daily if adjust == "none" or valid_factor(row[0], factors.get(row[0]))}
        self.closes = {**self.daily, **self.raw.closes}
        self.endpoints = ({row[0] + " " + row[1] for row in price_chart_rows(rows, {"period": period})}
                          if period.isdigit() else set(self.raw.times))
        self.groups = []
        if not single:
            return
        if ranges is not None:
            for interval in ranges:
                start = interval.get("labelStart", interval["start"])
                if period.isdigit():
                    start = (dt.datetime.fromisoformat(start) - dt.timedelta(minutes=int(period) - 5)).strftime("%Y-%m-%d %H:%M")
                left = bisect_left(self.raw.times, start)
                right = bisect_right(self.raw.times, interval["end"])
                if left < right:
                    self.groups.append((self.raw.times[left], interval["end"], self.previous(start)))
        else:
            grouped = OrderedDict()
            for at in self.raw.times:
                day = dt.date.fromisoformat(at[:10])
                if period in ("week", "month"):
                    key = period_start(day, period).isoformat()
                elif period.isdigit():
                    minute = int(at[11:13]) * 60 + int(at[14:])
                    opening = 570 if minute <= 690 else 780
                    end = opening + ((minute - opening - 1) // int(period) + 1) * int(period)
                    key = f"{at[:10]} {end // 60:02}:{end % 60:02}"
                else:
                    key = at[:10]
                grouped.setdefault(key, []).append(at)
            for key, times in grouped.items():
                start = key + " 00:00" if len(key) == 10 else times[0]
                self.groups.append((times[0], times[-1], self.previous(start)))
        self.ends = [group[1] for group in self.groups]
        self.starts = [group[0] for group in self.groups]
        self.metrics = MetricIndex([self.candle(a, b, previous) for a, b, previous in self.groups])

    def previous(self, start):
        if self.period.isdigit():
            hour = int(start[11:13]) if start[11:13].isdigit() else 0
            minute = int(start[14:]) if start[14:].isdigit() else 0
            slot = hour * 60 + minute
            if slot not in (0, 575):
                prior = (slot - 5) if slot != 785 else 690
                return self.raw.closes.get(f"{start[:10]} {prior // 60:02}:{prior % 60:02}")
        position = bisect_left(self.calendar, start[:10]) - 1
        return self.daily.get(self.calendar[position] + " 15:00") if position >= 0 else None

    def candle(self, start, end, previous):
        if previous is None or previous <= 0:
            return None
        # Include the first raw bar; PriceRanges deliberately excludes its left endpoint.
        first = self.raw.ordinal(start)
        last = self.raw.ordinal(end)
        lo, hi = bisect_left(self.raw.times, start), bisect_right(self.raw.times, end)
        if first is None or last is None or hi - lo != last - first + 1 or self.raw.bad[hi] != self.raw.bad[lo]:
            return None
        # Reuse the range tree without scanning candles.
        low, high = None, None
        lo += self.raw.size; hi += self.raw.size
        while lo < hi:
            for node in ([lo] if lo & 1 else []) + ([hi - 1] if hi & 1 else []):
                h, l = self.raw.high[node], self.raw.low[node]
                if h is not None:
                    high = h if high is None else max(high, h)
                    low = l if low is None else min(low, l)
            lo = (lo + (lo & 1)) // 2; hi = (hi - (hi & 1)) // 2
        return (high - low) * 100 / previous if high is not None else None

    def value(self, baseline, target, metric, algorithm, relative=False):
        base = self.closes.get(baseline) if relative or baseline in self.endpoints else None
        close = self.raw.closes.get(target) if target in self.endpoints else None
        if base is None or close is None:
            return None, "端点收盘或复权因子缺失。"
        if metric == "change":
            return (close / base - 1) * 100, ""
        if baseline == target:
            return Decimal(0), ""
        before, after = sorted((baseline, target))
        value = self.raw.amplitude(before, after, base)
        if value is None:
            return None, "区间行情不完整或复权因子缺失。"
        if algorithm == "span":
            return value, ""
        left, right = bisect_right(self.ends, before), bisect_right(self.starts, after)
        if left >= right:
            return None, "区间没有完整周期行情。"
        total, maximum, count = Decimal(0), Decimal(0), right - left
        interior = self.metrics.query(left + 1, right - 1) if count > 2 else (Decimal(0), Decimal(0))
        if interior is None:
            return None, "单根振幅所需前收盘、因子或行情缺失。"
        total, maximum = interior
        for index in sorted({left, right - 1}):
            start, end, previous = self.groups[index]
            lo = bisect_right(self.raw.times, before)
            start = max(start, self.raw.times[lo])
            part = self.candle(start, min(end, after), previous)
            if part is None:
                return None, "单根振幅所需前收盘、因子或行情缺失。"
            total += part; maximum = max(maximum, part)
        return (maximum if algorithm == "max" else total / count), ""

    def transition_close(self, at, *, daily=False):
        # N/M endpoints always use daily closes, even on minute/cycle charts.
        # The actual zero-axis and cursor endpoints retain chart minute precision.
        if at is None:
            return None
        value = self.daily.get(at) if daily else self.raw.closes.get(at) if at in self.endpoints else None
        return value if value is not None and value.is_finite() and value > 0 else None


def record_spans(config, calendar):
    """Expected raw coverage for each current-period candle, including hidden history."""
    cutoff, period = config["timeline"][-1], config["period"]
    minute = config["basePeriod"].isdigit()
    if period == "cycle":
        spans = []
        for row in config["cycleRanges"]:
            if row["end"] > cutoff:
                continue
            start = row.get("labelStart", row["start"])
            if minute:
                start = (dt.datetime.fromisoformat(start) - dt.timedelta(minutes=int(config["basePeriod"]) - 5)).strftime("%Y-%m-%d %H:%M")
            spans.append((start, row["end"]))
        return spans
    grouped = OrderedDict()
    for day in calendar:
        if day > cutoff[:10]:
            break
        if minute:
            for opening in (570, 780):
                for end in range(opening + int(period), opening + 121, int(period)):
                    at = f"{day} {end // 60:02}:{end % 60:02}"
                    if at <= cutoff:
                        start = end - int(period) + 5
                        grouped[at] = [f"{day} {start // 60:02}:{start % 60:02}", at]
        else:
            at = day + " 15:00"
            if at <= cutoff:
                key = period_start(dt.date.fromisoformat(day), period).isoformat()
                if key not in grouped:
                    grouped[key] = [at, at]
                grouped[key][1] = at
    return list(grouped.values())


class RecordInstrument:
    """Two range trees: raw coverage/extrema and aggregated prior-candle extrema."""
    def __init__(self, rows, factors, adjust, calendar, minute, spans):
        self.raw = PriceRanges(rows, factors, adjust, calendar, minute)
        self.spans = spans
        self.starts = [span[0] for span in spans]
        self.factor_bad = [0]
        for row in rows:
            self.factor_bad.append(self.factor_bad[-1] + (adjust != "none" and not valid_factor(row[0], factors.get(row[0]))))
        self.size = 1 << max(0, (len(spans) - 1).bit_length())
        self.high, self.low, self.bad = [None] * (2 * self.size), [None] * (2 * self.size), [0]
        for i, (start, end) in enumerate(spans):
            values, _ = self.extremes(start, end)
            self.bad.append(self.bad[-1] + (values is None))
            if values:
                self.high[self.size + i], self.low[self.size + i] = values
        for i in range(self.size - 1, 0, -1):
            self.high[i] = max((v for v in self.high[2*i:2*i+2] if v is not None), default=None)
            self.low[i] = min((v for v in self.low[2*i:2*i+2] if v is not None), default=None)

    @staticmethod
    def query(high, low, size, left, right):
        h, l = None, None
        left += size; right += size
        while left < right:
            for node in ([left] if left & 1 else []) + ([right - 1] if right & 1 else []):
                if high[node] is not None:
                    h = high[node] if h is None else max(h, high[node])
                    l = low[node] if l is None else min(l, low[node])
            left = (left + (left & 1)) // 2; right = (right - (right & 1)) // 2
        return h, l

    def extremes(self, start, end):
        left, right = bisect_left(self.raw.times, start), bisect_right(self.raw.times, end)
        first, last = self.raw.ordinal(start), self.raw.ordinal(end)
        if first is None or last is None or right - left != last - first + 1 or left == right:
            return None, "所需周期行情不完整。"
        if self.factor_bad[right] != self.factor_bad[left]:
            return None, "所需周期复权因子缺失。"
        if self.raw.bad[right] != self.raw.bad[left]:
            return None, "所需周期最高价或最低价无效。"
        return self.query(self.raw.high, self.raw.low, self.raw.size, left, right), ""

    def value(self, at, window):
        position = bisect_right(self.starts, at) - 1
        if position < window or position < 0 or at > self.spans[position][1]:
            return None, "此前N根当前周期K线历史不足。"
        if not self.raw.times or self.raw.times[0] > self.spans[position - window][0]:
            return None, "此前N根当前周期K线历史不足。"
        current, reason = self.extremes(self.spans[position][0], at)
        if current is None:
            return None, reason
        if self.bad[position] != self.bad[position - window]:
            return None, "此前N根所需行情、价格或复权因子缺失。"
        high, low = self.query(self.high, self.low, self.size, position - window, position)
        return dict(high=current[0] > high, low=current[1] < low), ""


class ComparisonStats:
    def __init__(self, owner):
        from board_indices import BoardIndices
        self.owner = owner
        self.manager = StockComparison(owner.provider, clock=owner.clock, boards=BoardIndices(
            owner.provider.home, clock=owner.clock, industry=owner.industry_indices,
            provider=owner.provider, bank_resonance=getattr(owner, "bank_resonance", None)))
        self.snapshots = OrderedDict()
        self.build_lock = threading.Lock()
        self.input_cache = ComparisonInputCache()
        self.timings = OrderedDict()

    def dependency_state(self, config, catalog, clock):
        paths = [self.manager._path(stock) for stock in catalog.values() if not stock.get("synthetic")]
        if config["basePeriod"].isdigit():
            paths.extend(self.manager._path(stock, "fzline", "lc5") for stock in catalog.values() if not stock.get("synthetic"))
        paths.append(config["calendarPath"])
        codes = [stock["code"] for stock in catalog.values() if not stock.get("instrumentType")]
        factors = historical_factor_fingerprints(getattr(self.owner.provider, "cache_dir", self.owner.path.parent / "factors"), codes)
        synthetic = {}
        if any(stock.get("synthetic") for stock in catalog.values()):
            for stock in catalog.values():
                if stock.get("synthetic"):
                    synthetic[stock["key"]] = self.synthetic_dependency(stock)
        return dict(prices=file_fingerprints(paths), factors=factors, synthetic=synthetic,
                    clock=(clock.date().isoformat(), clock.hour < 15, clock.hour >= 18))

    def synthetic_dependency(self, stock):
        from bank_resonance import is_custom_key
        if is_custom_key(stock["key"]):
            snapshot = self.manager.boards.bank_resonance.latest_snapshot() if self.manager.boards.bank_resonance else None
            return snapshot["version"] if snapshot else None
        reader = self.manager.boards.synthetic_reader()
        spec, groups = reader._config({"industryIds": ["industry:" + stock["key"].rsplit("-", 1)[1]],
                                       "baselineDate": stock.get("baselineDate")})
        return reader._dependencies(spec, groups)[0]

    def dependencies(self, config, catalog, clock, state=None):
        from indicator_stats import digest
        return digest([ALGORITHM_VERSION, state if state is not None else self.dependency_state(config, catalog, clock)])

    def price_files(self, config, catalog):
        paths = [config["calendarPath"]]
        for stock in catalog.values():
            if not stock.get("synthetic"):
                paths.append(self.manager._path(stock))
                if config["basePeriod"].isdigit():
                    paths.append(self.manager._path(stock, "fzline", "lc5"))
        return file_fingerprints(paths)

    def prepare(self, payload):
        clock = self.owner.clock()
        config = validate(payload, clock)
        catalog = self.manager._catalog([*config["codes"], config["reference"]], config.get("baselineDate"))
        if any(key not in catalog for key in [*config["codes"], config["reference"]]):
            raise DataError("统计副图包含不存在的对象或参考。")
        catalog = {key: catalog[key] for key in {*config["codes"], config["reference"]}}
        config["basePeriod"] = config["period"]
        if config["period"] == "cycle":
            from cycle_periods import resolve
            _, ranges, context = resolve(self.owner.provider, config["cycleContext"], config["adjust"],
                                          boards=self.manager.boards, clock=clock)
            config.update(cycleRanges=ranges, cycleContext=context, basePeriod=context["basePeriod"])
            allowed = {row["end"] for row in ranges}
            if any(at not in allowed for at in config["timeline"] + ([config["baselineAt"]] if config["comparisonMode"] == "fixed" else [])):
                raise DataError("涨跌段统计时间须为参考对象既有分段终点。")
        base = config["basePeriod"]
        slots = {"15:00"} if not base.isdigit() else {f"{n // 60:02}:{n % 60:02}" for start in (570, 780) for n in range(start + int(base), start + 121, int(base))}
        if any(at[11:] not in slots for at in config["timeline"] + ([config["baselineAt"]] if config["comparisonMode"] == "fixed" else [])):
            raise DataError("统计时间须为对应周期已收盘终点。")
        path = self.owner.provider.home / "vipdoc/sh/lday/sh000001.day"
        if not path.is_file():
            reference = catalog[config["reference"]]
            path = self.manager.boards.synthetic_reader().calendar()[2] if reference.get("synthetic") else self.manager._path(reference)
        if not path.is_file():
            raise DataError("缺少交易日历日线文件，请在通达信下载日线后重试。")
        config["calendarPath"] = str(path)
        calendar = calendar_dates(path, clock.date())
        today = clock.date().isoformat()
        requested = config["timeline"] + ([config["baselineAt"]] if config["comparisonMode"] == "fixed" else [])
        # Today's completed minute candles may precede the first daily download.
        # Admit that day only when the reference actually has a completed candle.
        if base.isdigit() and today not in calendar and any(at[:10] == today for at in requested):
            reference = catalog[config["reference"]]
            if not reference.get("synthetic"):
                observed, _ = read_minute_bars(self.manager._path(reference, "fzline", "lc5"), clock.year,
                                              clock, minutes=int(base), start_date=clock.date())
                if any(row[0] == today for row in observed):
                    calendar = sorted([*calendar, today])
        if config["analysis"] == "records":
            if any(at[:10] not in calendar for at in requested):
                raise DataError("统计时间不在共同交易日历中。")
            config["recordSpans"] = record_spans(config, calendar)
            return config, catalog, calendar, clock
        if config["analysis"] == "transition":
            if any(at[:10] not in calendar for at in requested):
                raise DataError("0轴或统计时间不在共同交易日历中。")
            position = calendar.index(config["baselineAt"][:10])
            config["beforeAt"] = calendar[position - config["beforeDays"]] + " 15:00" if position >= config["beforeDays"] else None
            config["horizons"] = [dict(days=n, at=calendar[position + n] + " 15:00" if position + n < len(calendar) else None)
                                  for n in config["afterWindows"]]
            config["stamps"] = sorted({config["baselineAt"], *([config["beforeAt"]] if config["beforeAt"] else []),
                *(at for at in config["timeline"] if at > config["baselineAt"]),
                *(row["at"] for row in config["horizons"] if row["at"] and row["at"] <= clock.strftime("%Y-%m-%d %H:%M"))})
            return config, catalog, calendar, clock
        baselines = {}
        for at in config["timeline"]:
            position = bisect_left(calendar, at[:10])
            if position >= len(calendar) or calendar[position] != at[:10]:
                raise DataError("统计时间不在共同交易日历中。")
            baselines[at] = [config["baselineAt"]] if config["comparisonMode"] == "fixed" else [calendar[position - n] + " 15:00" if position >= n else None for n in config["windows"]]
        if config["comparisonMode"] == "fixed" and config["baselineAt"][:10] not in calendar:
            raise DataError("0轴时间不在共同交易日历中。")
        config["baselines"] = baselines
        return config, catalog, calendar, clock

    def start(self, payload):
        from indicator_stats import digest
        config, catalog, calendar, clock = self.prepare(payload)
        identity = digest([str(self.owner.provider.home.resolve()), config, ALGORITHM_VERSION])
        sources = self.dependency_state(config, catalog, clock)
        signature = self.dependencies(config, catalog, clock, sources)
        owner = self.owner
        with owner.lock:
            old = owner.jobs.get(owner.latest.get(identity))
            if not payload.get("refresh") and old and old.get("sourceSignature") == signature and (
                    old["status"] in ("queued", "running") or old["status"] == "complete" and old["id"] in self.snapshots):
                return owner.status(old["id"])
            job_id = uuid.uuid4().hex
            owner.jobs[job_id] = dict(id=job_id, status="queued", phase="等待对比统计", processed=0, total=len(config["codes"]),
                cached=0, success=0, excluded=0, warnings=[], consumer="comparison-stats", identity=identity, spec=identity,
                sourceSignature=signature, startedAt=clock.isoformat())
            owner.latest[identity] = job_id
            worker = threading.Thread(target=self.build, args=(job_id, config, catalog, calendar, clock, payload.get("refresh", False)), daemon=True)
            owner.workers = [thread for thread in owner.workers if thread.is_alive()] + [worker]
            worker.start()
        return owner.status(job_id)

    @staticmethod
    def load_range(config):
        records_analysis = config["analysis"] == "records"
        stamps = config["stamps"] if config["analysis"] == "transition" else config["timeline"] if records_analysis else config["timeline"] + [at for values in config["baselines"].values() for at in values if at]
        first, last = min(stamps), max(stamps)
        # Include preceding whole periods for single-candle previous closes.
        since = dt.date.fromisoformat(first[:10]) - dt.timedelta(days=70)
        if records_analysis:
            since = dt.date(1990, 1, 1)
        if config["period"] == "cycle":
            since = min(since, dt.date.fromisoformat(config["cycleRanges"][0].get("labelStart", config["cycleRanges"][0]["start"])[:10]) - dt.timedelta(days=70))
        end = dt.date.fromisoformat(last[:10]) - dt.timedelta(days=last[11:] < "15:00")
        return dict(stamps=stamps, since=since, last=last, end=end,
                    endpointDays={at[:10] for at in stamps})

    def distribution_context(self, job_id, config, catalog, calendar, clock, sources):
        from indicator_stats import digest
        files = {}
        directory = getattr(self.owner.provider, "cache_dir", self.owner.path.parent / "factors")
        for path, fingerprint in sources["factors"].items():
            files.setdefault(Path(path).name.split("-", 1)[0], {})[path] = fingerprint
        for stock in catalog.values():
            if not stock.get("instrumentType"):
                path = str(directory / f"{stock['code']}-{clock.year}.json")
                files.setdefault(stock["code"], {}).setdefault(path, None)
        scope = self.load_range(config)
        instrument_key = digest([scope["since"].isoformat(), scope["last"], config["basePeriod"],
            config.get("cycleRanges"), config["metric"] == "amplitude" and config["amplitudeAlgorithm"] != "span",
            sorted(scope["endpointDays"]) if config["metric"] == "change" else "all"])
        input_calendar = calendar[bisect_left(calendar, scope["since"].isoformat()):bisect_right(calendar, scope["last"][:10])]
        return dict(**scope, sources=sources, factorFiles=files, instrumentKey=instrument_key, inputCalendar=input_calendar,
                    common=digest([calendar, sources["prices"].get(config["calendarPath"]), sources["clock"]]),
                    jobId=job_id, activeFactors=0)

    def input_identity(self, stock, config, context, factors=None, synthetic=None):
        from indicator_stats import digest
        minute = config["basePeriod"].isdigit()
        adjust = "none" if stock.get("instrumentType") else config["adjust"]
        paths = [] if stock.get("synthetic") else [str(self.manager._path(stock))]
        if minute and paths:
            paths.append(str(self.manager._path(stock, "fzline", "lc5")))
        signature = digest([context["common"], {path: context["sources"]["prices"].get(path) for path in paths},
            context["factorFiles"].get(stock["code"], {}) if factors is None else factors,
            context["sources"]["synthetic"].get(stock["key"]) if synthetic is None else synthetic])
        return (stock["key"], stock["code"], adjust, minute, stock.get("baselineDate")), signature

    def loading_phase(self, context, delta):
        with self.owner.lock:
            if self.owner.jobs[context["jobId"]]["status"] == "cancelled":
                return
            context["activeFactors"] += delta
            self.owner._progress(context["jobId"], phase="准备复权因子" if context["activeFactors"] else "准备对比行情")

    def read_inputs(self, stock, config, clock, refresh, scope):
        records_analysis = config["analysis"] == "records"
        since, last, end = (scope[key] for key in ("since", "last", "end"))
        base = config["basePeriod"]
        if stock.get("synthetic"):
            if base.isdigit():
                raise DataError("合成指数不支持分钟统计。")
            _, records, _, _ = self.manager.boards.read_synthetic(stock["key"], stock.get("baselineDate"), refresh=refresh, end=end.isoformat())
            daily = [[row["date"], "15:00", *[row[field] for field in ("open", "high", "low", "close")], row.get("volume")] for row in records if since.isoformat() <= row["date"] <= end.isoformat()]
        else:
            try:
                records, _ = daily_records(self.manager._path(stock), since, end)
            except (DataError, OSError):
                if not base.isdigit():
                    raise
                records = {}
            daily = [[day, "15:00", *[row[field] / 100 for field in ("open", "high", "low", "close")], row.get("volume")] for day, row in records.items() if row]
        rows = daily
        if base.isdigit():
            rows = []
            path = self.manager._path(stock, "fzline", "lc5")
            before = file_fingerprints([path])
            for year in ([None] if records_analysis else range(since.year, int(last[:4]) + 1)):
                rows.extend(read_minute_bars(path, year, min(clock, dt.datetime.fromisoformat(last).replace(tzinfo=TZ)), minutes=5, start_date=since)[0])
            if before != file_fingerprints([path]):
                raise DataError("分钟行情读取期间更新，请刷新统计。")
        return rows, daily

    @staticmethod
    def factor_dates(config, scope, rows, daily):
        needed = {row[0] for row in rows + daily}
        if config["metric"] == "change" and config["analysis"] != "records":
            needed &= scope["endpointDays"]
        return needed

    def factor_cache_may_be_incomplete(self, stock, config, calendar, clock, scope):
        path = getattr(self.owner.provider, "cache_dir", self.owner.path.parent / "factors") / f"{stock['code']}-{clock.year}.json"
        try:
            cached = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return True
        if not isinstance(cached, dict) or cached.get("source") != "Tushare" or cached.get("code") != stock["code"]:
            return True
        raw = cached.get("factors")
        factors = {day: value for day, value in raw.items() if valid_factor(day, value)} if isinstance(raw, dict) else {}
        if config["metric"] == "change" and config["analysis"] != "records":
            needed = scope["endpointDays"]
        else:
            needed = {day for day in calendar if scope["since"].isoformat() <= day <= scope["last"][:10]}
        return any(not valid_factor(day, factors.get(day)) for day in needed)

    def prepare_factors(self, job_id, config, catalog, calendar, clock, refresh, context=None):
        if config["adjust"] == "none":
            return {}, {}, {}
        scope = self.load_range(config)
        prepared, seconds, factor_files = {}, {}, {}
        announced = False
        for key in config["codes"]:
            self.owner._check(job_id)
            stock = catalog[key]
            if stock.get("instrumentType") or stock.get("synthetic"):
                continue
            saved = None
            reuse_saved = False
            if context is not None:
                input_key, signature = self.input_identity(stock, config, context)
                saved = self.input_cache.get(input_key, signature)
                if saved is not None and saved["since"] <= scope["since"] and saved["last"] >= scope["last"]:
                    if config["metric"] == "change" and config["analysis"] != "records":
                        covered = all(valid_factor(day, saved["factors"].get(day)) for day in scope["endpointDays"])
                    else:
                        covered = all(valid_factor(day, saved["factors"].get(day))
                                      for day in calendar if scope["since"].isoformat() <= day <= scope["last"][:10])
                    if covered:
                        continue
                    daily = [row for row in saved["daily"] if scope["since"].isoformat() <= row[0] <= scope["end"].isoformat()]
                    rows = ([row for row in saved["rows"] if row[0] >= scope["since"].isoformat() and row[0] + " " + row[1] <= scope["last"]]
                            if config["basePeriod"].isdigit() else daily)
                    reuse_saved = True
            if not reuse_saved:
                if not self.factor_cache_may_be_incomplete(stock, config, calendar, clock, scope):
                    continue
                try:
                    rows, daily = self.read_inputs(stock, config, clock, refresh, scope)
                except (DataError, OSError):
                    continue
            needed = self.factor_dates(config, scope, rows, daily)
            if not needed:
                continue
            if not announced:
                with self.owner.lock:
                    self.owner._progress(job_id, phase="准备复权因子")
                announced = True
            started = time.perf_counter()
            factors, meta = {}, {}
            try:
                factors, meta = self.owner.provider.factors(stock["code"], clock.year, needed, refresh,
                    as_of=clock, fill_missing=True, cache_only=True)
                if (getattr(self.owner.provider, "allow_factor_network", True)
                        and any(not valid_factor(day, factors.get(day)) for day in needed)):
                    try:
                        factors, meta = self.owner.provider.factors(stock["code"], clock.year, needed, refresh,
                            as_of=clock, fill_missing=True)
                    except (DataError, OSError) as exc:
                        if hasattr(exc, "factorCacheFingerprint"):
                            meta["factorCacheFingerprint"] = exc.factorCacheFingerprint
            except (DataError, OSError):
                factors = {}
            prepared[stock["code"]] = factors
            if "factorCacheFingerprint" in meta:
                factor_files[stock["code"]] = meta["factorCacheFingerprint"]
            seconds[stock["code"]] = time.perf_counter() - started
        if announced:
            with self.owner.lock:
                self.owner._progress(job_id, phase="准备对比行情")
        return prepared, seconds, factor_files

    def load(self, stock, config, calendar, clock, refresh, prepared=None, prepared_factors=None):
        records_analysis = config["analysis"] == "records"
        scope = prepared if prepared is not None else self.load_range(config)
        since, last, end = (scope[key] for key in ("since", "last", "end"))
        base = config["basePeriod"]
        saved = prepared.get("saved") if prepared else None
        if saved is not None:
            daily = [row for row in saved["daily"] if since.isoformat() <= row[0] <= end.isoformat()]
            rows = ([row for row in saved["rows"] if row[0] >= since.isoformat() and row[0] + " " + row[1] <= last]
                    if base.isdigit() else daily)
        else:
            rows, daily = self.read_inputs(stock, config, clock, refresh, scope)
        adjust = "none" if stock.get("instrumentType") else config["adjust"]
        factors = {}
        cacheable = True
        if adjust != "none":
            needed = self.factor_dates(config, scope, rows, daily)
            factor_started = time.perf_counter()
            if prepared is not None:
                self.owner._check(prepared["jobId"])
                self.loading_phase(prepared["shared"], 1)
            try:
                if prepared_factors is not None and stock["code"] in prepared_factors:
                    factors = prepared_factors[stock["code"]]
                elif saved is not None and all(valid_factor(day, saved["factors"].get(day)) for day in needed):
                    factors = saved["factors"]
                else:
                    factors = self.owner.provider.factors(stock["code"], clock.year, needed, refresh,
                                                          as_of=clock, fill_missing=True, cache_only=True)[0]
                cacheable = all(valid_factor(day, factors.get(day)) for day in needed)
            finally:
                if prepared is not None:
                    prepared["factorSeconds"] = time.perf_counter() - factor_started + prepared.get("preparedFactorSeconds", {}).get(stock["code"], 0.)
                    self.loading_phase(prepared["shared"], -1)
        if records_analysis:
            # A fallback reference calendar can be shorter than this object's
            # history. Retain observed older candles rather than truncating N.
            history_calendar = sorted(set(calendar) | {row[0] for row in rows})
            spans = config["recordSpans"] if config["period"] == "cycle" or history_calendar == calendar else record_spans(config, history_calendar)
            return RecordInstrument(rows, factors, adjust, history_calendar, base.isdigit(), spans)
        period = base if config["period"] != "cycle" else (base if base.isdigit() else "day")
        instrument_calendar = prepared["inputCalendar"] if prepared is not None else calendar
        instrument = Instrument(rows, daily, factors, adjust, instrument_calendar, period, config.get("cycleRanges"),
                                single=config["metric"] == "amplitude" and config["amplitudeAlgorithm"] != "span")
        if prepared is not None:
            synthetic = self.synthetic_dependency(stock) if stock.get("synthetic") else None
            factor_files = {}
            for path in prepared["factorFiles"].get(stock["code"], {}):
                try:
                    stat = Path(path).stat()
                    factor_files[path] = [stat.st_size, stat.st_mtime_ns]
                except FileNotFoundError:
                    factor_files[path] = None
            retained_dates = {row[0] for row in rows + daily}
            retained_factors = {day: factors[day] for day in retained_dates if day in factors}
            prepared["loaded"] = dict(rows=rows, daily=daily, factors=retained_factors, since=since, last=last,
                signature=self.input_identity(stock, config, prepared, factor_files, synthetic)[1], instruments={}) if cacheable else None
            prepared["loadedFactorFiles"] = factor_files
            prepared["loadedSynthetic"] = synthetic
        return instrument

    def build(self, job_id, config, catalog, calendar, clock, refresh):
        from indicator_stats import Cancelled
        owner = self.owner
        try:
            with self.build_lock:
                owner._check(job_id)
                prices = self.price_files(config, catalog)
                if refresh:
                    self.input_cache.invalidate(set(config["codes"]))
                with owner.lock:
                    owner._check(job_id)
                    owner._progress(job_id, status="running", phase={"transition": "计算0轴前后概率", "records": "计算新高新低"}.get(config["analysis"], "计算对比对象分布"))
                if config["analysis"] == "distribution":
                    # Prepare factors before fingerprinting so parallel readers see a stable snapshot.
                    sources = self.dependency_state(config, catalog, clock)
                    context = self.distribution_context(job_id, config, catalog, calendar, clock, sources)
                    prepared_factors, prepared_factor_seconds, prepared_factor_files = self.prepare_factors(
                        job_id, config, catalog, calendar, clock, refresh, context)
                    if prepared_factors:
                        sources = self.dependency_state(config, catalog, clock)
                        context = self.distribution_context(job_id, config, catalog, calendar, clock, sources)
                        context["preparedFactors"] = prepared_factors
                        context["preparedFactorSeconds"] = prepared_factor_seconds
                    result = self.build_distribution(job_id, config, catalog, calendar, clock, refresh, context)
                else:
                    prepared_factors, _, prepared_factor_files = self.prepare_factors(
                        job_id, config, catalog, calendar, clock, refresh)
                    sources = self.dependency_state(config, catalog, clock)
                    if config["analysis"] == "transition":
                        result = self.build_transition(job_id, config, catalog, calendar, clock, refresh, prepared_factors, sources)
                    else:
                        result = self.build_records(job_id, config, catalog, calendar, clock, refresh, prepared_factors, sources)
                expected_factors = dict(sources["factors"])
                directory = getattr(owner.provider, "cache_dir", owner.path.parent / "factors")
                for code, fingerprint in prepared_factor_files.items():
                    expected_factors[str(directory / f"{code}-{clock.year}.json")] = fingerprint
                final_sources = self.dependency_state(config, catalog, clock)
                signature = self.dependencies(config, catalog, clock, final_sources)
                if prices != self.price_files(config, catalog):
                    raise DataError("行情或共同日历在统计期间更新，请刷新重试。")
                factors_changed = (any(final_sources["factors"].get(path) != fingerprint
                                       for path, fingerprint in expected_factors.items())
                                   or any(path not in expected_factors for path in final_sources["factors"]))
                if factors_changed or final_sources["synthetic"] != sources["synthetic"]:
                    raise DataError("复权因子或合成指数依赖在统计期间更新，请刷新重试。")
                with owner.lock:
                    owner._check(job_id)
                    self.snapshots[job_id] = {"result": result, "config": config, "signature": signature}
                    while len(self.snapshots) > 8:
                        self.snapshots.popitem(last=False)
                    owner._progress(job_id, status="complete", phase="对比统计完成", version=job_id, sourceSignature=signature)
        except Cancelled:
            self.input_cache.invalidate(set(config["codes"]))
        except Exception as exc:
            self.input_cache.invalidate(set(config["codes"]))
            with owner.lock:
                if owner.jobs[job_id]["status"] != "cancelled":
                    owner._progress(job_id, status="failed", phase="对比统计失败", error=redact(str(exc)))

    def load_distribution(self, stock, config, calendar, clock, refresh, context):
        self.owner._check(context["jobId"])
        started = time.perf_counter()
        key, signature = self.input_identity(stock, config, context)
        saved = None if refresh else self.input_cache.get(key, signature)
        covered = saved is not None and saved["since"] <= context["since"] and saved["last"] >= context["last"]
        instrument_key = context["instrumentKey"]
        if covered and instrument_key in saved["instruments"]:
            return LoadedComparisonInput(key, saved["instruments"][instrument_key], "", None, True,
                time.perf_counter() - started, 0., context["factorFiles"].get(stock["code"], {}),
                context["sources"]["synthetic"].get(stock["key"]))
        prepared = dict(context, shared=context, saved=saved if covered else None)
        try:
            instrument = self.load(stock, config, calendar, clock, refresh, prepared,
                context.get("preparedFactors"))
            entry = prepared["loaded"]
            if entry is not None:
                if covered:
                    # Keep the wider raw coverage; instruments use clipped input.
                    retained_factors = {**saved["factors"], **entry["factors"]}
                    entry = {**saved, "factors": retained_factors, "signature": entry["signature"],
                             "instruments": dict(saved["instruments"]) if saved["signature"] == entry["signature"] and saved["factors"] == retained_factors else {}}
                entry["instruments"][instrument_key] = instrument
            error = ""
        except (DataError, OSError) as exc:
            instrument, error, entry = None, redact(str(exc)), None
        factor_files = prepared.get("loadedFactorFiles")
        if factor_files is None:
            factor_files = {}
            for path in context["factorFiles"].get(stock["code"], {}):
                try:
                    stat = Path(path).stat()
                    factor_files[path] = [stat.st_size, stat.st_mtime_ns]
                except FileNotFoundError:
                    factor_files[path] = None
        return LoadedComparisonInput(key, instrument, error, entry, covered, time.perf_counter() - started,
            prepared.get("factorSeconds", 0.), factor_files, prepared.get("loadedSynthetic"))

    def build_distribution(self, job_id, config, catalog, calendar, clock, refresh, context=None):
        owner = self.owner
        if context is None:
            context = self.distribution_context(job_id, config, catalog, calendar, clock,
                self.dependency_state(config, catalog, clock))
        series = [{"at": at, "windows": [dict(window=n, baselineAt=baseline, eligible=0, missing=0, flat=0,
            direction=dict(up=0, down=0, flat=0), thresholds=dict(greater=0, less=0), bins=[0] * (len(config["bins"]) + 1), reasons={})
            for n, baseline in zip(config["windows"] or [None], config["baselines"][at])]} for at in config["timeline"]]
        bins = [Decimal(str(n)) for n in config["bins"]]
        thresholds = {key: Decimal(str(n)) for key, n in config["thresholds"].items()}
        success, processed, cached = 0, 0, 0
        timing = dict(loadSeconds=0., factorSeconds=0., aggregateSeconds=0., cached=0)
        started = time.perf_counter()
        with owner.lock:
            owner._check(job_id)
            owner._progress(job_id, phase="准备对比行情")

        def aggregate(instrument, error):
            participated = False
            for point in series:
                owner._check(job_id)
                for row in point["windows"]:
                    value, reason = (None, "共同交易日历史不足。") if row["baselineAt"] is None else ((None, error) if instrument is None else instrument.value(row["baselineAt"], point["at"], config["metric"], config["amplitudeAlgorithm"], relative=config["comparisonMode"] == "relative"))
                    if value is None:
                        row["missing"] += 1
                        row["reasons"][reason] = row["reasons"].get(reason, 0) + 1
                        continue
                    row["eligible"] += 1
                    participated = True
                    row["flat"] += value == 0
                    row["direction"]["up" if value > 0 else "down" if value < 0 else "flat"] += 1
                    row["thresholds"]["greater"] += value > thresholds["greater"]
                    row["thresholds"]["less"] += value < thresholds["less"]
                    row["bins"][bisect_right(bins, value)] += 1
            return participated

        pending = {}
        keys = iter(config["codes"])
        pool = ThreadPoolExecutor(max_workers=DISTRIBUTION_WORKERS, thread_name_prefix="comparison-load")
        try:
            while True:
                while len(pending) < DISTRIBUTION_WORKERS:
                    with owner.lock:
                        owner._check(job_id)
                        key = next(keys, None)
                        if key is None:
                            break
                        pending[pool.submit(self.load_distribution, catalog[key], config, calendar, clock, refresh, context)] = key
                if not pending:
                    break
                done, _ = wait(pending, return_when=FIRST_COMPLETED)
                for future in done:
                    stock = catalog[pending.pop(future)]
                    owner._check(job_id)
                    loaded = future.result()
                    timing["loadSeconds"] += loaded.load_seconds
                    timing["factorSeconds"] += loaded.factor_seconds
                    aggregate_started = time.perf_counter()
                    success += aggregate(loaded.instrument, loaded.error)
                    timing["aggregateSeconds"] += time.perf_counter() - aggregate_started
                    with owner.lock:
                        owner._check(job_id)
                        context["factorFiles"][stock["code"]] = loaded.factor_files
                        if loaded.synthetic_signature is not None:
                            context["sources"]["synthetic"][stock["key"]] = loaded.synthetic_signature
                        if loaded.entry is not None:
                            # Raw input reuse may have added a period index.
                            self.input_cache.put(loaded.key, loaded.entry)
                        processed += 1
                        cached += loaded.cached
                        owner._progress(job_id, processed=processed, success=success, excluded=processed - success,
                            cached=cached, phase="准备复权因子" if context["activeFactors"] else "汇总对比分布")
                    del loaded
                del done, future
        finally:
            for future in pending:
                future.cancel()
            pool.shutdown(wait=True, cancel_futures=True)
            timing.update(wallSeconds=time.perf_counter() - started, cached=cached)
            self.timings[job_id] = timing
            while len(self.timings) > 8:
                self.timings.popitem(last=False)
            logging.getLogger("kline30").info("comparison distribution job=%s workers=%d load=%.4fs factor_wait=%.4fs aggregate=%.4fs wall=%.4fs cached=%d/%d",
                job_id, DISTRIBUTION_WORKERS, timing["loadSeconds"], timing["factorSeconds"], timing["aggregateSeconds"],
                timing["wallSeconds"], cached, len(config["codes"]))
        for point in series:
            for row in point["windows"]:
                row["rates"] = {field: ({key: count / row["eligible"] * 100 if row["eligible"] else None for key, count in row[field].items()}
                    if isinstance(row[field], dict) else [count / row["eligible"] * 100 if row["eligible"] else None for count in row[field]]) for field in ("direction", "thresholds", "bins")}
        result = {key: config[key] for key in ("period", "adjust", "metric", "comparisonMode", "windows", "thresholds", "bins", "amplitudeAlgorithm")}
        result.update(algorithmVersion=ALGORITHM_VERSION, scopeTotal=len(config["codes"]), series=series, calendar=str(config["calendarPath"]).replace("\\", "/").split("/")[-1])
        return result

    def build_records(self, job_id, config, catalog, calendar, clock, refresh, prepared_factors=None, sources=None):
        series = [dict(at=at, windows=[dict(window=n, eligible=0, missing=0, counts=dict(high=0, low=0), reasons={})
                                      for n in config["windows"]]) for at in config["timeline"]]
        success = 0
        for i, key in enumerate(config["codes"]):
            self.owner._check(job_id)
            try:
                instrument, error = self.load(catalog[key], config, calendar, clock, refresh,
                    prepared_factors=prepared_factors), ""
                if sources is not None and catalog[key].get("synthetic"):
                    sources["synthetic"][key] = self.synthetic_dependency(catalog[key])
            except (DataError, OSError) as exc:
                instrument, error = None, redact(str(exc))
            participated = False
            for point in series:
                self.owner._check(job_id)
                for row in point["windows"]:
                    hits, reason = instrument.value(point["at"], row["window"]) if instrument else (None, error)
                    if hits is None:
                        row["missing"] += 1
                        row["reasons"][reason] = row["reasons"].get(reason, 0) + 1
                    else:
                        participated = True
                        row["eligible"] += 1
                        for side in ("high", "low"):
                            row["counts"][side] += hits[side]
            success += participated
            self.owner._progress(job_id, processed=i + 1, success=success, excluded=i + 1 - success)
        for point in series:
            for row in point["windows"]:
                row["rates"] = {side: count / row["eligible"] * 100 if row["eligible"] else None for side, count in row["counts"].items()}
        return dict(analysis="records", algorithmVersion=ALGORITHM_VERSION, codes=config["codes"], reference=config["reference"],
                    period=config["period"], adjust=config["adjust"], baselineDate=config["baselineDate"], cycleContext=config["cycleContext"],
                    windows=config["windows"], scopeTotal=len(config["codes"]), series=series)

    def build_transition(self, job_id, config, catalog, calendar, clock, refresh, prepared_factors=None, sources=None):
        def groups():
            return {side: dict(cohortTotal=0, eligible=0, missing=0, counts=dict(up=0, down=0, flat=0), reasons={})
                    for side in ("up", "down")}

        def missing(row, reason):
            row["missing"] += 1
            row["reasons"][reason] = row["reasons"].get(reason, 0) + 1

        before = dict(up=0, down=0, flat=0, missing=0, reasons={})
        series = [dict(at=at, groups=groups() if at > config["baselineAt"] else None) for at in config["timeline"]]
        horizons = [dict(**row, groups=groups()) for row in config["horizons"]]
        targets = [(point, False) for point in series if point["groups"] is not None] + [(row, True) for row in horizons]
        cutoff = clock.strftime("%Y-%m-%d %H:%M")
        success = 0
        for i, key in enumerate(config["codes"]):
            self.owner._check(job_id)
            try:
                instrument, error = self.load(catalog[key], config, calendar, clock, refresh,
                    prepared_factors=prepared_factors), ""
                if sources is not None and catalog[key].get("synthetic"):
                    sources["synthetic"][key] = self.synthetic_dependency(catalog[key])
            except (DataError, OSError) as exc:
                instrument, error = None, redact(str(exc))
            base = instrument.transition_close(config["baselineAt"]) if instrument else None
            prior = instrument.transition_close(config["beforeAt"], daily=True) if instrument else None
            if base is None or prior is None:
                missing(before, "共同交易日前期历史不足。" if config["beforeAt"] is None else error or "前期端点收盘或复权因子缺失。")
            else:
                # Positive prices make comparison identical to the raw return sign;
                # avoid rounding tiny moves or comparing displayed percentages.
                side = "up" if base > prior else "down" if base < prior else "flat"
                before[side] += 1
                success += 1
                if side != "flat":
                    for point, daily in targets:
                        self.owner._check(job_id)
                        row = point["groups"][side]
                        row["cohortTotal"] += 1
                        if point["at"] is None or point["at"] > cutoff:
                            missing(row, "后期窗口未到期（共同交易日历尚无完整收盘终点）。")
                            continue
                        close = instrument.transition_close(point["at"], daily=daily)
                        if close is None:
                            missing(row, "后期端点收盘或复权因子缺失。")
                            continue
                        row["eligible"] += 1
                        row["counts"]["up" if close > base else "down" if close < base else "flat"] += 1
            self.owner._progress(job_id, processed=i + 1, success=success, excluded=i + 1 - success)
        for point in series + horizons:
            for row in (point["groups"] or {}).values():
                row["rates"] = {side: count / row["eligible"] * 100 if row["eligible"] else None for side, count in row["counts"].items()}
        return dict(analysis="transition", algorithmVersion=ALGORITHM_VERSION, codes=config["codes"], reference=config["reference"],
                    period=config["period"], adjust=config["adjust"], baselineDate=config["baselineDate"], cycleContext=config["cycleContext"],
                    baselineAt=config["baselineAt"], beforeDays=config["beforeDays"], afterWindows=config["afterWindows"],
                    scopeTotal=len(config["codes"]), beforeAt=config["beforeAt"], beforeGroups=before, series=series, horizons=horizons)

    def query(self, payload):
        version = payload.get("version")
        with self.owner.lock:
            job = self.owner.jobs.get(version) if isinstance(version, str) else None
            snapshot = self.snapshots.get(version) if isinstance(version, str) else None
            if (not job or not snapshot or job["status"] != "complete"
                    or self.owner.latest.get(job["identity"]) != version):
                raise StatsNotReady("对比统计尚未完成或已失效，请重新计算。")
        config = snapshot["config"]
        keys = {*config["codes"], config["reference"]}
        try:
            catalog = self.manager._catalog(list(keys), config.get("baselineDate"))
            if not keys <= catalog.keys() or self.dependencies(config, {key: catalog[key] for key in keys}, self.owner.clock()) != snapshot["signature"]:
                raise StatsNotReady("对比统计的行情、日历、因子或合成指数依赖已变化，请重新计算。")
        except (DataError, OSError) as exc:
            raise StatsNotReady("对比统计依赖已变化，请重新计算。") from exc
        with self.owner.lock:
            if self.owner.latest.get(job["identity"]) != version:
                raise StatsNotReady("对比统计版本已过期，请重新计算。")
            return copy.deepcopy({**snapshot["result"], "version": version})
