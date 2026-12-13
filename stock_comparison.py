"""Common-time close comparisons; missing observations never become prices."""
from __future__ import annotations

import datetime as dt
import math
import re
import statistics
import struct
from board_indices import BoardIndices, CHART_INDEX_CATEGORIES, index_instrument_type, parse_daily
from market_data import ADJUSTMENTS, CHART_PERIODS, DataError, TZ, now, read_minute_bars, valid_factor
from runtime_support import redact
from market_cap import MarketCaps
from rounding_bottom import classify_rounding_bottom
from turning_patterns import classify_turning_pattern

RETURN_RANGES = {"recent3": (3, 0), "recent6": (6, 0), "recent10": (10, 0), "recent20": (20, 0),
                 "days6to10": (10, 5), "days11to20": (20, 10)}
FORWARD_RANGES = {"future1": 1, "future3": 3, "future5": 5, "future10": 10, "future20": 20}


def sample_segments(segments, target, anchor_index=None):
    """Keep first/last and chronological min/max per bucket, preserving gaps.

    The target is approximate: each disconnected segment retains its endpoints.
    A zero target returns every observation for the highlighted stock.
    """
    total = sum(map(len, segments))
    if not target or total <= target:
        return segments
    result = []
    for segment in segments:
        budget = max(4, round(target * len(segment) / total))
        if len(segment) <= budget:
            result.append(segment)
            continue
        buckets = max(1, budget // 4)
        kept = {}
        for bucket in range(buckets):
            rows = segment[len(segment) * bucket // buckets:len(segment) * (bucket + 1) // buckets]
            for row in (rows[0], min(rows, key=lambda p: p[1]), max(rows, key=lambda p: p[1]), rows[-1]):
                kept[row[0]] = row
        if anchor_index is not None and anchor_index not in kept:
            for row in segment:
                if row[0] == anchor_index:
                    kept[row[0]] = row
                    break
        result.append([kept[index] for index in sorted(kept)])
    return result


def shape_metrics(timeline, closes, window):
    bottom = classify_rounding_bottom(timeline, closes, window)
    return {"roundingBottom": bottom, "turningPattern": classify_turning_pattern(timeline, closes, window, bottom)}


def build_curve(timeline, closes, baseline_at, target, missing_label, *, rounding_timeline=None, rounding_window=60):
    """Cumulative percent versus one close. The anchor may sit outside the timeline."""
    if baseline_at not in closes:
        kind = "统一起点" if baseline_at == timeline[0] else "0轴"
        raise DataError(f"缺少{kind} {baseline_at} 的{missing_label}。")
    baseline = closes[baseline_at]
    segments, segment, last = [], [], -1
    returns, previous_close = [], None
    for index, stamp in enumerate(timeline):
        if stamp not in closes:
            if segment:
                segments.append(segment)
                segment = []
            previous_close = None
            continue
        value = 0.0 if stamp == baseline_at else (closes[stamp] / baseline - 1) * 100
        if not math.isfinite(value):
            raise DataError("累计涨跌幅计算结果无效。")
        if previous_close is not None:
            change = (closes[stamp] / previous_close - 1) * 100
            if not math.isfinite(change):
                raise DataError("收盘收益率计算结果无效。")
            returns.append(change)
        previous_close = closes[stamp]
        if index != last + 1 and segment:
            segments.append(segment)
            segment = []
        segment.append([index, value])
        last = index
    if segment:
        segments.append(segment)
    if not segments:
        raise DataError("参考时间轴内没有可用收盘。")
    minimum = min(point[1] for segment in segments for point in segment)
    maximum = max(point[1] for segment in segments for point in segment)
    draw_metrics = {"maxAbsPct": max(abs(minimum), abs(maximum)), "rangePct": maximum - minimum,
                    "returnStdPct": statistics.pstdev(returns) if len(returns) >= 2 else None}
    anchor_index = timeline.index(baseline_at) if baseline_at in timeline else None
    sampled = sample_segments(segments, target, anchor_index=anchor_index)
    observed = sum(map(len, segments))
    return {"segments": sampled, "count": observed, "missing": len(timeline) - observed,
            "lastAt": timeline[last], "lastPct": segments[-1][-1][1],
            "sampled": sum(map(len, sampled)) < observed, "drawMetrics": draw_metrics,
            **shape_metrics(timeline[-rounding_window:] if rounding_timeline is None else rounding_timeline, closes, rounding_window)}


def curve_options(payload):
    mode, lookback = payload.get("curveMode", "cumulative"), payload.get("lookback", 20)
    if not isinstance(mode, str) or mode not in ("cumulative", "rolling"):
        raise DataError("对比曲线模式须为cumulative或rolling。")
    if type(lookback) is not int or not 1 <= lookback <= 3840:
        raise DataError("相对上涨跨度须为1—3840的整数。")
    return mode, lookback


def calculation_timeline(payload, timeline, validate):
    points = payload.get("calculationTimeline")
    if not isinstance(points, list) or not 1 <= len(points) <= 366 * 48 + 3840:
        raise DataError("相对上涨须提供包含可见点及所需历史的计算时间轴。")
    validate(points)
    if not set(timeline) <= set(points):
        raise DataError("计算时间轴须包含全部可见参考时间点及隐藏时段。")
    return points


def rounding_options(payload, timeline, validate):
    window = payload.get("roundingWindow", 60)
    if type(window) is not int or not 20 <= window <= 3840:
        raise DataError("弧形底部根数须为20—3840的整数。")
    points = payload.get("roundingTimeline", timeline[-window:])
    if not isinstance(points, list) or not 1 <= len(points) <= window:
        raise DataError("弧形底部须提供不超过设定根数的参考时间轴。")
    validate(points)
    if points[-1] != timeline[-1]:
        raise DataError("弧形底部判断须截止当前窗口末点，不能使用未来行情。")
    return window, points


def build_rolling_curve(timeline, calculation, closes, lookback, target, *, rounding_timeline=None, rounding_window=60):
    """Count reference bars, never stock observations; project only after calculation."""
    visible = {stamp: index for index, stamp in enumerate(timeline)}
    segments, segment = [], []
    for offset, stamp in enumerate(calculation):
        before = calculation[offset - lookback] if offset >= lookback else None
        if before not in closes or stamp not in closes:
            if segment:
                segments.append(segment)
                segment = []
            continue
        value = (closes[stamp] / closes[before] - 1) * 100
        if not math.isfinite(value):
            raise DataError("相对上涨计算结果无效。")
        if stamp in visible:
            segment.append([visible[stamp], value])
    if segment:
        segments.append(segment)
    if not segments:
        raise DataError(f"相对上涨没有有效点：需往前{lookback}根参考K线，且两端收盘行情及必要复权因子完整；历史不足或端点缺失。")
    # Keep the existing real-close volatility definition, independent of rolling values.
    returns, previous = [], None
    for stamp in timeline:
        close = closes.get(stamp)
        if close is not None and previous is not None:
            returns.append((close / previous - 1) * 100)
        previous = close
    minimum = min(point[1] for part in segments for point in part)
    maximum = max(point[1] for part in segments for point in part)
    sampled = sample_segments(segments, target)
    count = sum(map(len, segments))
    return {"segments": sampled, "count": count, "missing": len(timeline) - count,
            "lastAt": timeline[segments[-1][-1][0]], "lastPct": segments[-1][-1][1],
            "sampled": sum(map(len, sampled)) < count,
            "drawMetrics": {"maxAbsPct": max(abs(minimum), abs(maximum)), "rangePct": maximum - minimum,
                            "returnStdPct": statistics.pstdev(returns) if len(returns) >= 2 else None},
            **shape_metrics(timeline[-rounding_window:] if rounding_timeline is None else rounding_timeline, closes, rounding_window)}


class StockComparison:
    def __init__(self, provider, clock=now, boards=None):
        self.provider = provider
        self.clock = clock
        self.boards = boards or BoardIndices(provider.home, clock=clock, provider=provider)
        self.market_caps = MarketCaps(provider.home)

    @staticmethod
    def _valid_key(key):
        from bank_resonance import is_custom_key
        from industry_indices import is_synthetic
        return is_synthetic(key) or is_custom_key(key) or isinstance(key, str) and re.fullmatch(r"(?:[0-9]{6}|index-(?:sh|sz|bj)-[0-9]{6})", key) is not None

    def _catalog(self, keys, baseline_date=None):
        catalog = {row["key"]: row for row in self.provider.catalog()["stocks"]}
        if any(isinstance(key, str) and key.startswith("index-") for key in keys):
            from bank_resonance import is_custom_key
            from industry_indices import is_synthetic
            rows = self.boards.chart_catalog()["indices"] if any(is_synthetic(key) or is_custom_key(key) for key in keys) else self.boards.catalog()["indices"]
            for row in rows:
                if row["category"] in CHART_INDEX_CATEGORIES:
                    key = row["id"] if row.get("synthetic") else "index-" + row["id"].replace(":", "-")
                    catalog[key] = {**row, "key": key, "baselineDate": baseline_date, "instrumentType": index_instrument_type(row["category"])}
        return catalog

    def _path(self, stock, directory="lday", suffix="day"):
        return self.provider.home / "vipdoc" / stock["exchange"] / directory / f"{stock['exchange']}{stock['code'][:6]}.{suffix}"

    @staticmethod
    def _index_meta(stock):
        return ({"instrumentType": stock["instrumentType"], "adjustmentKey": "none", "adjustment": "指数点位（不复权）", "volumeUnit": "原始量"}
                if stock.get("instrumentType") else {})

    def _curve_factors(self, stock, required, refresh, clock, partial=False):
        try:
            factors, details = self.provider.factors(stock["code"], clock.year,
                required, refresh, as_of=clock, fill_missing=True)
        except (DataError, OSError) as exc:
            if not partial:
                raise
            # The provider returns the full cache for an empty required-date set.
            # Failed historical backfills must not discard valid cached endpoints.
            factors, details = self.provider.factors(stock["code"], clock.year,
                set(), False, as_of=clock, fill_missing=True)
            details = {**details, "factorWarning": redact(str(exc))}
        if not isinstance(factors, dict):
            raise DataError("复权因子数据无效。")
        if any(not valid_factor(day, factors.get(day)) for day in required):
            if not partial:
                raise DataError("复权因子未完整覆盖参考行情，不能生成累计涨跌幅。")
            details = {**details, "factorWarning": details.get("factorWarning") or "部分端点缺少复权因子，对应相对上涨留空。"}
        return factors, details

    def filter_metrics(self, payload):
        from comparison_filter import filter_metrics
        return filter_metrics(self, payload)

    def baseline_stats(self, payload):
        from comparison_baseline_stats import baseline_stats
        return baseline_stats(self, payload)

    def recent(self, payload):
        """Return shared trading-day ranges, bounded by an optional window end."""
        codes, reference = payload.get("codes"), payload.get("reference")
        days, mode, refresh = payload.get("days", 20), payload.get("adjust", "qfq"), payload.get("refresh", False)
        if (not isinstance(codes, list) or not 1 <= len(codes) <= 8
                or any(not self._valid_key(code) for code in codes)
                or len(set(codes)) != len(codes)):
            raise DataError("涨跌幅排序每批须提交1—8个不同的股票代码或指数标识。")
        catalog = self._catalog([*codes, reference], payload.get("baselineDate"))
        if not isinstance(reference, str) or reference not in catalog or any(code not in catalog for code in codes):
            raise DataError("涨跌幅排序包含不存在的股票或时间参考。")
        if type(days) is not int or not 1 <= days <= 3840:
            raise DataError("最近交易日数量须为1—3840的整数。")
        if not isinstance(mode, str) or mode not in ADJUSTMENTS or type(refresh) is not bool:
            raise DataError("涨跌幅排序复权方式或刷新标志无效。")
        clock = self.clock()
        end_date, include_ranges = payload.get("endDate"), payload.get("includeRanges", False)
        include_future = payload.get("includeFuture", False)
        if type(include_ranges) is not bool or type(include_future) is not bool:
            raise DataError("分段及未来涨跌幅标志须为布尔值。")
        if end_date is not None:
            try:
                if not isinstance(end_date, str) or dt.date.fromisoformat(end_date).isoformat() != end_date or end_date > clock.date().isoformat():
                    raise ValueError()
            except ValueError:
                raise DataError("涨跌幅截止日须为不晚于今天的有效日期（YYYY-MM-DD）。") from None
        index_path = self.provider.home / "vipdoc" / "sh" / "lday" / "sh000001.day"
        ref = catalog[reference]
        path = index_path if index_path.is_file() else self.boards.synthetic_reader().calendar()[2] if ref.get("synthetic") else self._path(ref)
        calendar = "上证指数" if path == index_path else ref["name"]
        specs = {"recent": (days, 0), **(RETURN_RANGES if include_ranges else {})}
        max_days = max(far for far, _ in specs.values())
        ranges, range_errors = {}, {}
        try:
            rows = self._recent_days(path, clock, max_days, end_date=end_date)
            for name, (far, near) in specs.items():
                ranges[name] = {"days": far - near, "start": rows[-far - 1]["date"] if len(rows) > far else None,
                                "end": rows[-near - 1]["date"] if len(rows) > near else None}
                if len(rows) <= far:
                    range_errors[name] = (f"时间参考仅有{len(rows)}个已收盘交易日，最近{days}日还需前一交易日收盘基准。" if name == "recent"
                                          else f"时间参考仅有{len(rows)}个已收盘交易日，所选区间还需此前第{far}个交易日收盘基准。")
        except (DataError, OSError) as exc:
            ranges = {name: {"days": far - near, "start": None, "end": None} for name, (far, near) in specs.items()}
            range_errors = {name: redact(str(exc)) for name in specs}
        start, end = ranges["recent"]["start"], ranges["recent"]["end"]
        forward_ranges = {}
        if include_future:
            base = end
            try:
                if not base:
                    raise DataError("时间参考缺少已收盘基准日期。")
                future = self._recent_days(path, clock, 20, start=base, forward_limit=20)
                if not future or future[0]["date"] != base:
                    raise DataError("时间参考的基准日期已变化，请刷新对比。")
                for name, distance in FORWARD_RANGES.items():
                    forward_ranges[name] = {"days": distance, "start": base, "end": future[distance]["date"] if len(future) > distance else None}
                    if len(future) <= distance:
                        range_errors[name] = f"基准之后第{distance}个交易日暂无已收盘行情。"
            except (DataError, OSError) as exc:
                forward_ranges = {name: {"days": distance, "start": base, "end": None} for name, distance in FORWARD_RANGES.items()}
                range_errors.update({name: redact(str(exc)) for name in FORWARD_RANGES})
        if not include_ranges and "recent" in range_errors:
            end = None
        needed_ranges = {name: span for name, span in {**ranges, **forward_ranges}.items() if name not in range_errors}
        since = min((span["start"] for span in needed_ranges.values()), default=None)
        until = max((span["end"] for span in needed_ranges.values()), default=end_date)
        result = []
        for code in codes:
            values = {name: {"returnPct": None, "reason": range_errors.get(name, "")} for name in [*specs, *forward_ranges]}
            try:
                stock = catalog[code]
                stock_mode = "none" if stock.get("instrumentType") else mode
                if stock.get("synthetic"):
                    _, rows, _, _ = self.boards.read_synthetic(code, payload.get("baselineDate"), refresh=refresh)
                else:
                    rows = self._recent_days(self._path(stock), clock, max_days, since, end_date=until) if since else []
                prices = {row["date"]: row["close"] for row in rows}
                pairs = {name: {span["start"], span["end"]} for name, span in needed_ranges.items()
                         if span["start"] in prices and span["end"] in prices}
                factors, meta, factor_error, pair_factors = {}, self._index_meta(stock), None, {}
                if stock_mode != "none" and pairs:
                    try:
                        factors, meta = self.provider.factors(stock["code"], clock.year, set().union(*pairs.values()), refresh, as_of=clock, fill_missing=True)
                    except (DataError, OSError) as exc:
                        factor_error = exc
                for name, span in needed_ranges.items():
                    try:
                        before_day, after_day = span["start"], span["end"]
                        if name not in pairs:
                            raise DataError(f"缺少统一基准{before_day}或末点{after_day}的收盘行情。")
                        before, after = prices[before_day], prices[after_day]
                        use_factors, use_meta = factors, meta
                        if stock_mode != "none":
                            if factor_error:
                                # A missing old factor must not discard a valid newer range.
                                pair = tuple(sorted(pairs[name]))
                                if pair not in pair_factors:
                                    try:
                                        pair_factors[pair] = self.provider.factors(stock["code"], clock.year, set(pair), False, as_of=clock, fill_missing=True)
                                    except (DataError, OSError) as exc:
                                        pair_factors[pair] = exc
                                if isinstance(pair_factors[pair], Exception):
                                    raise pair_factors[pair]
                                use_factors, use_meta = pair_factors[pair]
                            if not isinstance(use_factors, dict) or any(not valid_factor(day, use_factors.get(day)) for day in pairs[name]):
                                raise DataError("复权因子未完整覆盖所选区间基准与末点。")
                            before *= use_factors[before_day]
                            after *= use_factors[after_day]
                        value = (after / before - 1) * 100
                        if not math.isfinite(value):
                            raise DataError("所选区间涨跌幅计算结果无效。")
                        values[name] = {"returnPct": value, "reason": "", "meta": use_meta}
                    except (DataError, OSError) as exc:
                        values[name] = {"returnPct": None, "reason": redact(str(exc))}
            except (DataError, OSError) as exc:
                for name in needed_ranges:
                    values[name] = {"returnPct": None, "reason": redact(str(exc))}
            result.append({"key": code, **values["recent"], **({"ranges": {name: values[name] for name in RETURN_RANGES}} if include_ranges else {}),
                           **({"forwardRanges": {name: values[name] for name in FORWARD_RANGES}} if include_future else {})})
        return {"days": days, "start": start, "end": end, "calendar": calendar, "adjust": mode, "rows": result,
                **({"ranges": {name: ranges[name] for name in RETURN_RANGES}} if include_ranges else {}),
                **({"forwardRanges": forward_ranges} if include_future else {})}

    @staticmethod
    def _recent_days(path, clock, days, start=None, *, end_date=None, forward_limit=None):
        if not path.is_file():
            raise DataError("缺少本地日线文件，无法计算最近交易日涨跌幅。")
        before = path.stat()
        cutoff = clock.date() - dt.timedelta(days=clock.hour < 15)
        if end_date is not None:
            cutoff = min(cutoff, dt.date.fromisoformat(end_date))
        try:
            blob = path.read_bytes()
            if len(blob) % 32:
                raise DataError("日线文件正在写入或不完整。")
            records = []
            for offset in range(0, len(blob), 32):
                packed = struct.unpack_from("<I", blob, offset)[0]
                try:
                    day = dt.date(packed // 10000, packed // 100 % 100, packed % 100)
                except ValueError:
                    raise DataError("日线文件含无效日期。") from None
                if day <= cutoff:
                    records.append((day.isoformat(), blob[offset:offset + 32]))
            dates = sorted({day for day, _ in records})
            since = start or (dates[max(0, len(dates) - days - 1)] if dates else "9999-12-31")
            until = None
            if forward_limit is not None:
                forward_dates = [day for day in dates if day >= since][:forward_limit + 1]
                until = forward_dates[-1] if forward_dates else since
            rows = parse_daily(b"".join(record for day, record in records if day >= since and (until is None or day <= until)), cutoff)
        except DataError as exc:
            raise DataError(str(exc).replace("指数", "个股")) from None
        after = path.stat()
        if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            raise DataError("日线文件正在更新，请稍后重试排序。")
        return rows

    def query(self, payload):
        curve_mode, lookback = curve_options(payload)
        codes = payload.get("codes")
        if (not isinstance(codes, list) or not 1 <= len(codes) <= 8
                or any(not self._valid_key(code) for code in codes)
                or len(set(codes)) != len(codes)):
            raise DataError("股票对比每批须提交1—8个不同的股票代码或指数标识。")
        catalog = self._catalog(codes, payload.get("baselineDate"))
        if any(code not in catalog for code in codes):
            raise DataError("股票对比包含不存在的股票。")
        include_caps = payload.get("includeMarketCaps", False)
        if type(include_caps) is not bool:
            raise DataError("市值配色标志须为布尔值。")
        period, mode = payload.get("period", "30"), payload.get("adjust", "qfq")
        if period == "cycle":
            result = self._cycles(payload, catalog)
            if include_caps:
                result["marketCaps"] = self.market_caps.rows([catalog[code] for code in codes], self.clock(), payload.get("refresh", False))
            return result
        if not isinstance(period, str) or period not in CHART_PERIODS:
            raise DataError("股票对比周期无效。")
        if not isinstance(mode, str) or mode not in ADJUSTMENTS:
            raise DataError("股票对比复权方式无效。")
        target = payload.get("maxPoints", 800)
        if type(target) is not int or (target != 0 and not 8 <= target <= 5000):
            raise DataError("绘图采样数量须为8—5000的整数，或0（完整数据）。")
        refresh = payload.get("refresh", False)
        if type(refresh) is not bool:
            raise DataError("刷新标志须为布尔值。")
        timeline = payload.get("timeline")
        if not isinstance(timeline, list) or not 1 <= len(timeline) <= 366 * 48:
            raise DataError("股票对比须提供非空的参考行情时间轴。")
        clock = self.clock()
        daily = period in ("day", "week", "month")
        cutoff = clock.date() - dt.timedelta(days=clock.hour < 15)
        slots = {"15:00"} if daily else {
            f"{end // 60:02}:{end % 60:02}"
            for start in (570, 780) for end in range(start + int(period), start + 121, int(period))
        }
        def closed(point):
            try:
                if not isinstance(point, str) or len(point) != 16:
                    raise ValueError()
                stamp = dt.datetime.strptime(point, "%Y-%m-%d %H:%M").replace(tzinfo=TZ)
                if stamp.strftime("%Y-%m-%d %H:%M") != point or point[11:] not in slots:
                    raise ValueError()
                if stamp > clock or (daily and stamp.date() > cutoff) or (not daily and stamp.year != clock.year):
                    raise ValueError()
                return stamp
            except (ValueError, TypeError):
                return None

        def validate(points):
            previous, groups = None, set()
            for point in points:
                stamp = closed(point)
                if stamp is None or (previous is not None and point <= previous):
                    raise DataError("参考时间轴须按时间递增，使用对应周期已收盘的北京时间，不能重复。")
                group = stamp.date().isocalendar()[:2] if period == "week" else point[:7] if period == "month" else point
                if group in groups:
                    raise DataError("参考时间轴须按时间递增，使用对应周期已收盘的北京时间，不能重复。")
                groups.add(group)
                previous = point
        validate(timeline)
        rounding_window, rounding_timeline = rounding_options(payload, timeline, validate)
        calculation = calculation_timeline(payload, timeline, validate) if curve_mode == "rolling" else timeline
        raw = payload.get("baselineAt", None)
        if curve_mode == "rolling":
            baseline_at = None
        elif raw is None:
            baseline_at = timeline[0]
        elif closed(raw) is None:
            raise DataError("0轴时间须为对应周期已收盘的北京时间。")
        else:
            baseline_at = raw
        series, issues = [], []
        for code in codes:
            try:
                series.append(self._one(catalog[code], timeline, period, mode, target, refresh, clock, baseline_at,
                                        calculation, curve_mode, lookback, rounding_timeline, rounding_window))
            except (DataError, OSError) as exc:
                issues.append({"key": code, "reason": redact(str(exc))})
        result = {"baselineAt": baseline_at, "period": period, "adjust": mode, "curveMode": curve_mode, "lookback": lookback,
                  "series": series, "issues": issues, "processed": len(codes)}
        if include_caps:
            result["marketCaps"] = self.market_caps.rows([catalog[code] for code in codes], clock, refresh)
        return result

    def _cycles(self, payload, catalog):
        from cycle_periods import aggregate, load_base, resolve
        mode = payload.get("adjust", "qfq")
        curve_mode, lookback = curve_options(payload)
        if not isinstance(mode, str) or mode not in ADJUSTMENTS:
            raise DataError("股票对比复权方式无效。")
        _, ranges, context = resolve(self.provider, payload.get("cycleContext"), mode, boards=self.boards, clock=self.clock())
        timeline, target = payload.get("timeline"), payload.get("maxPoints", 800)
        allowed = {row["end"] for row in ranges}
        if (not isinstance(timeline, list) or not timeline or len(timeline) > 366 * 48
                or any(not isinstance(point, str) or point not in allowed for point in timeline)
                or timeline != sorted(set(timeline))):
            raise DataError("涨跌段时间轴须为统一参考对象的递增区间终点。")
        if type(target) is not int or target != 0 and not 8 <= target <= 5000:
            raise DataError("绘图采样数量须为8—5000的整数，或0（完整数据）。")
        if type(payload.get("refresh", False)) is not bool:
            raise DataError("刷新标志须为布尔值。")
        def validate(points):
            if (any(not isinstance(point, str) or point not in allowed for point in points)
                    or points != sorted(set(points))):
                raise DataError("涨跌段计算时间轴须为服务端确认的递增区间终点。")
            expected = [row["end"] for row in ranges if points[0] <= row["end"] <= points[-1]]
            if points != expected:
                raise DataError("涨跌段计算时间轴不能跳过参考区间。")
        rounding_window, rounding_timeline = rounding_options(payload, timeline, validate)
        calculation = timeline
        if curve_mode == "rolling":
            calculation = calculation_timeline(payload, timeline, validate)
        raw = payload.get("baselineAt", None)
        if curve_mode == "rolling":
            baseline_at = None
        elif raw is None:
            baseline_at = timeline[0]
        elif not isinstance(raw, str) or raw not in allowed:
            raise DataError("0轴时间须为参考涨跌段的区间终点。")
        else:
            baseline_at = raw
        series, issues = [], []
        needed = set(calculation) | ({baseline_at} if baseline_at else set())
        covered = [row for row in ranges if row["end"] in needed]
        start, end = min(row["start"] for row in covered), max(needed)
        shape_points = set(rounding_timeline)
        shape_ranges = [row for row in ranges if row["end"] in shape_points]
        for key in payload["codes"]:
            try:
                stock = catalog[key]
                raw_rolling = curve_mode == "rolling" and not stock.get("instrumentType") and not stock.get("synthetic")
                source = load_base(self.provider, key, context["basePeriod"], "none" if stock.get("instrumentType") or raw_rolling else mode,
                                   boards=self.boards, refresh=payload.get("refresh", False), clock=self.clock(),
                                   baseline_date=payload.get("baselineDate"), start=start, end=end)
                bars, metadata = aggregate(source["bars"], covered)
                closes = {row[0] + " " + row[1]: row[5] for row in bars
                          if not metadata[row[0] + " " + row[1]]["missingCount"]}
                if raw_rolling and mode != "none":
                    factors, details = self._curve_factors(stock, {point[:10] for point in closes},
                        payload.get("refresh", False), self.clock(), partial=True)
                    closes = {point: close * factors[point[:10]] for point, close in closes.items()
                              if valid_factor(point[:10], factors.get(point[:10]))}
                    source["meta"] = {**source["meta"], **details}
                shape_options = dict(rounding_timeline=rounding_timeline, rounding_window=rounding_window)
                curve = (build_rolling_curve(timeline, calculation, closes, lookback, target, **shape_options) if curve_mode == "rolling"
                         else build_curve(timeline, closes, baseline_at, target, "完整涨跌段行情", **shape_options))
                shape_closes = closes
                if shape_points - needed:
                    shape_closes = {}
                    try:
                        shape_source = load_base(self.provider, key, context["basePeriod"], "none" if stock.get("instrumentType") else mode,
                            boards=self.boards, refresh=payload.get("refresh", False), clock=self.clock(),
                            baseline_date=payload.get("baselineDate"), start=min(row["start"] for row in shape_ranges), end=rounding_timeline[-1])
                        shape_bars, shape_metadata = aggregate(shape_source["bars"], shape_ranges)
                        shape_closes = {row[0] + " " + row[1]: row[5] for row in shape_bars if not shape_metadata[row[0] + " " + row[1]]["missingCount"]}
                    except (DataError, OSError):
                        pass
                    curve.update(shape_metrics(rounding_timeline, shape_closes, rounding_window))
                series.append({"key": key, **curve, "meta": source["meta"]})
            except (DataError, OSError) as exc:
                issues.append({"key": key, "reason": redact(str(exc))})
        return {"baselineAt": baseline_at, "period": "cycle", "adjust": mode, "cycleContext": context,
                "curveMode": curve_mode, "lookback": lookback,
                "series": series, "issues": issues, "processed": len(payload["codes"])}

    def _one(self, stock, timeline, period, mode, target, refresh, clock, baseline_at,
             calculation=None, curve_mode="cumulative", lookback=20, rounding_timeline=None, rounding_window=60):
        calculation = calculation or timeline
        rounding_timeline = timeline[-rounding_window:] if rounding_timeline is None else rounding_timeline
        curve_needed = set(calculation) | ({baseline_at} if baseline_at else set())
        needed = curve_needed | set(rounding_timeline)
        def curve(closes):
            options = dict(rounding_timeline=rounding_timeline, rounding_window=rounding_window)
            return (build_rolling_curve(timeline, calculation, closes, lookback, target, **options) if curve_mode == "rolling"
                    else build_curve(timeline, closes, baseline_at, target, "收盘行情", **options))
        if stock.get("synthetic"):
            source = self.boards.chart_synthetic(stock["key"], stock.get("baselineDate"), period=period, refresh=refresh)
            closes = {row[0] + " " + row[1]: row[5] for row in source["bars"]}
            return {"key": stock["key"], **curve(closes), "meta": source["meta"]}
        if stock.get("instrumentType"):
            mode = "none"
        daily = period in ("day", "week", "month")
        directory, suffix = ("lday", "day") if daily else ("fzline", "lc5")
        path = self._path(stock, directory, suffix)
        if not path.is_file():
            raise DataError("缺少本地日线文件。" if daily else "缺少本地5分钟行情文件。")
        before = path.stat()
        if daily:
            first, last = min(curve_needed)[:10], max(curve_needed)[:10]
            cutoff = min(clock.date() - dt.timedelta(days=clock.hour < 15), dt.date.fromisoformat(last))
            try:
                blob = path.read_bytes()
                rows = parse_daily(blob, cutoff, since=dt.date.fromisoformat(first))
            except DataError as exc:
                raise DataError(str(exc).replace("指数", "个股")) from None
            closes = {row["date"] + " 15:00": row["close"] for row in rows}
            if min(needed)[:10] < first:
                try:
                    history = parse_daily(blob, cutoff, since=dt.date.fromisoformat(min(needed)[:10]), skip_invalid=True)
                    closes = {**{row["date"] + " 15:00": row["close"] for row in history}, **closes}
                except DataError:
                    pass
        else:
            rows, _ = read_minute_bars(path, clock.year, as_of=clock, minutes=int(period))
            closes = {row[0] + " " + row[1]: row[5] for row in rows}
        after = path.stat()
        if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            raise DataError("行情文件正在更新，请稍后刷新对比。")
        if curve_mode == "cumulative" and baseline_at not in closes:
            kind = "统一起点" if baseline_at == timeline[0] else "0轴"
            raise DataError(f"缺少{kind} {baseline_at} 的收盘行情。")
        meta = {"localUpdatedAt": dt.datetime.fromtimestamp(after.st_mtime, TZ).isoformat(timespec="seconds"), **self._index_meta(stock)}
        factors = None
        if mode != "none":
            required = {point[:10] for point in curve_needed if point in closes}
            factors, details = self._curve_factors(stock, required, refresh, clock, partial=curve_mode == "rolling")
            meta.update(details)
            shape_dates = {point[:10] for point in rounding_timeline if point in closes} - required
            if (len(rounding_timeline) == rounding_window and all(point in closes for point in rounding_timeline)
                    and any(not valid_factor(day, factors.get(day)) for day in shape_dates)):
                try:
                    shape_factors, _ = self._curve_factors(stock, shape_dates, False, clock, partial=True)
                    factors = {**factors, **{day: value for day, value in shape_factors.items()
                        if not valid_factor(day, factors.get(day)) and valid_factor(day, value)}}
                except (DataError, OSError):
                    pass
        adjusted = {point: closes[point] * (factors[point[:10]] if factors is not None else 1)
                    for point in needed if point in closes and (factors is None or valid_factor(point[:10], factors.get(point[:10])))}
        return {"key": stock["key"], **curve(adjusted), "meta": meta}
