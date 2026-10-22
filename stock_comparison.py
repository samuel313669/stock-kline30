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

RETURN_RANGES = {"recent3": (3, 0), "recent6": (6, 0), "recent10": (10, 0), "recent20": (20, 0),
                 "days6to10": (10, 5), "days11to20": (20, 10)}
FORWARD_RANGES = {"future1": 1, "future3": 3, "future5": 5, "future10": 10, "future20": 20}


def sample_segments(segments, target):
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
        result.append([kept[index] for index in sorted(kept)])
    return result


def build_curve(timeline, closes, baseline_at, target, missing_label):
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
    sampled = sample_segments(segments, target)
    observed = sum(map(len, segments))
    return {"segments": sampled, "count": observed, "missing": len(timeline) - observed,
            "lastAt": timeline[last], "lastPct": segments[-1][-1][1],
            "sampled": sum(map(len, sampled)) < observed, "drawMetrics": draw_metrics}


class StockComparison:
    def __init__(self, provider, clock=now, boards=None):
        self.provider = provider
        self.clock = clock
        self.boards = boards or BoardIndices(provider.home, clock=clock, provider=provider)
        self.market_caps = MarketCaps(provider.home)

    @staticmethod
    def _valid_key(key):
        from industry_indices import is_synthetic
        return is_synthetic(key) or isinstance(key, str) and re.fullmatch(r"(?:[0-9]{6}|index-(?:sh|sz|bj)-[0-9]{6})", key) is not None

    def _catalog(self, keys, baseline_date=None):
        catalog = {row["key"]: row for row in self.provider.catalog()["stocks"]}
        if any(isinstance(key, str) and key.startswith("index-") for key in keys):
            from industry_indices import is_synthetic
            rows = self.boards.chart_catalog()["indices"] if any(is_synthetic(key) for key in keys) else self.boards.catalog()["indices"]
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
                    _, rows, _, _ = self.boards.synthetic_reader().read(code, payload.get("baselineDate"), refresh=refresh)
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

        previous, groups = None, set()
        for point in timeline:
            stamp = closed(point)
            if stamp is None or (previous is not None and point <= previous):
                raise DataError("参考时间轴须按时间递增，使用对应周期已收盘的北京时间，不能重复。")
            group = stamp.date().isocalendar()[:2] if period == "week" else point[:7] if period == "month" else point
            if group in groups:
                raise DataError("参考时间轴须按时间递增，使用对应周期已收盘的北京时间，不能重复。")
            groups.add(group)
            previous = point
        raw = payload.get("baselineAt", None)
        if raw is None:
            baseline_at = timeline[0]
        elif closed(raw) is None:
            raise DataError("0轴时间须为对应周期已收盘的北京时间。")
        else:
            baseline_at = raw
        series, issues = [], []
        for code in codes:
            try:
                series.append(self._one(catalog[code], timeline, period, mode, target, refresh, clock, baseline_at))
            except (DataError, OSError) as exc:
                issues.append({"key": code, "reason": redact(str(exc))})
        result = {"baselineAt": baseline_at, "period": period, "adjust": mode,
                  "series": series, "issues": issues, "processed": len(codes)}
        if include_caps:
            result["marketCaps"] = self.market_caps.rows([catalog[code] for code in codes], clock, refresh)
        return result

    def _cycles(self, payload, catalog):
        from cycle_periods import aggregate, load_base, resolve
        mode = payload.get("adjust", "qfq")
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
        raw = payload.get("baselineAt", None)
        if raw is None:
            baseline_at = timeline[0]
        elif not isinstance(raw, str) or raw not in allowed:
            raise DataError("0轴时间须为参考涨跌段的区间终点。")
        else:
            baseline_at = raw
        series, issues = [], []
        covered = [row for row in ranges if row["end"] in set(timeline) or row["end"] == baseline_at]
        start, end = min(row["start"] for row in covered), max(timeline[-1], baseline_at)
        for key in payload["codes"]:
            try:
                stock = catalog[key]
                source = load_base(self.provider, key, context["basePeriod"], "none" if stock.get("instrumentType") else mode,
                                   boards=self.boards, refresh=payload.get("refresh", False), clock=self.clock(),
                                   baseline_date=payload.get("baselineDate"), start=start, end=end)
                bars, metadata = aggregate(source["bars"], covered)
                closes = {row[0] + " " + row[1]: row[5] for row in bars
                          if not metadata[row[0] + " " + row[1]]["missingCount"]}
                curve = build_curve(timeline, closes, baseline_at, target, "完整涨跌段行情")
                series.append({"key": key, **curve, "meta": source["meta"]})
            except (DataError, OSError) as exc:
                issues.append({"key": key, "reason": redact(str(exc))})
        return {"baselineAt": baseline_at, "period": "cycle", "adjust": mode, "cycleContext": context,
                "series": series, "issues": issues, "processed": len(payload["codes"])}

    def _one(self, stock, timeline, period, mode, target, refresh, clock, baseline_at):
        if stock.get("synthetic"):
            source = self.boards.synthetic_reader().chart(stock["key"], stock.get("baselineDate"), period=period, refresh=refresh)
            closes = {row[0] + " " + row[1]: row[5] for row in source["bars"]}
            return {"key": stock["key"], **build_curve(timeline, closes, baseline_at, target, "收盘行情"), "meta": source["meta"]}
        if stock.get("instrumentType"):
            mode = "none"
        daily = period in ("day", "week", "month")
        directory, suffix = ("lday", "day") if daily else ("fzline", "lc5")
        path = self._path(stock, directory, suffix)
        if not path.is_file():
            raise DataError("缺少本地日线文件。" if daily else "缺少本地5分钟行情文件。")
        before = path.stat()
        if daily:
            first = min(timeline[0][:10], baseline_at[:10])
            last = max(timeline[-1][:10], baseline_at[:10])
            cutoff = min(clock.date() - dt.timedelta(days=clock.hour < 15), dt.date.fromisoformat(last))
            try:
                rows = parse_daily(path.read_bytes(), cutoff, since=dt.date.fromisoformat(first))
            except DataError as exc:
                raise DataError(str(exc).replace("指数", "个股")) from None
            closes = {row["date"] + " 15:00": row["close"] for row in rows}
        else:
            rows, _ = read_minute_bars(path, clock.year, as_of=clock, minutes=int(period))
            closes = {row[0] + " " + row[1]: row[5] for row in rows}
        after = path.stat()
        if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            raise DataError("行情文件正在更新，请稍后刷新对比。")
        if baseline_at not in closes:
            kind = "统一起点" if baseline_at == timeline[0] else "0轴"
            raise DataError(f"缺少{kind} {baseline_at} 的收盘行情。")
        meta = {"localUpdatedAt": dt.datetime.fromtimestamp(after.st_mtime, TZ).isoformat(timespec="seconds"), **self._index_meta(stock)}
        factors = None
        if mode != "none":
            required = {point[:10] for point in timeline if point in closes}
            required.add(baseline_at[:10])
            factors, details = self.provider.factors(stock["code"], clock.year,
                required, refresh, as_of=clock, fill_missing=True)
            if not isinstance(factors, dict) or any(not valid_factor(day, factors.get(day)) for day in required):
                raise DataError("复权因子未完整覆盖参考行情，不能生成累计涨跌幅。")
            meta.update(details)
        adjusted = {point: closes[point] * (factors[point[:10]] if factors is not None else 1)
                    for point in (*timeline, baseline_at) if point in closes}
        return {"key": stock["key"], **build_curve(timeline, adjusted, baseline_at, target, "收盘行情"), "meta": meta}
