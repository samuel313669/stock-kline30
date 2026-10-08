"""Common-time close comparisons; missing observations never become prices."""
from __future__ import annotations

import datetime as dt
import math
import struct
from board_indices import parse_daily
from market_data import ADJUSTMENTS, CHART_PERIODS, DataError, TZ, now, read_minute_bars, valid_factor
from runtime_support import redact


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


class StockComparison:
    def __init__(self, provider, clock=now):
        self.provider = provider
        self.clock = clock

    def recent(self, payload):
        """Return close-to-close moves for a shared last-N-trading-day window."""
        codes, reference = payload.get("codes"), payload.get("reference")
        days, mode, refresh = payload.get("days", 20), payload.get("adjust", "qfq"), payload.get("refresh", False)
        if (not isinstance(codes, list) or not 1 <= len(codes) <= 8
                or any(not isinstance(code, str) or len(code) != 6 or not code.isascii() or not code.isdigit() for code in codes)
                or len(set(codes)) != len(codes)):
            raise DataError("涨跌幅排序每批须提交1—8个不同的六位股票代码。")
        catalog = {row["key"]: row for row in self.provider.catalog()["stocks"]}
        if not isinstance(reference, str) or reference not in catalog or any(code not in catalog for code in codes):
            raise DataError("涨跌幅排序包含不存在的股票或时间参考。")
        if type(days) is not int or not 1 <= days <= 3840:
            raise DataError("最近交易日数量须为1—3840的整数。")
        if not isinstance(mode, str) or mode not in ADJUSTMENTS or type(refresh) is not bool:
            raise DataError("涨跌幅排序复权方式或刷新标志无效。")
        clock = self.clock()
        index_path = self.provider.home / "vipdoc" / "sh" / "lday" / "sh000001.day"
        ref = catalog[reference]
        path = index_path if index_path.is_file() else self.provider.home / "vipdoc" / ref["exchange"] / "lday" / f"{ref['exchange']}{reference}.day"
        calendar = "上证指数" if path == index_path else ref["name"]
        start = end = None
        try:
            rows = self._recent_days(path, clock, days)
            if len(rows) <= days:
                raise DataError(f"时间参考仅有{len(rows)}个已收盘交易日，最近{days}日还需前一交易日收盘基准。")
            start, end = rows[-days - 1]["date"], rows[-1]["date"]
        except (DataError, OSError) as exc:
            return {"days": days, "start": start, "end": end, "calendar": calendar, "adjust": mode,
                    "rows": [{"key": code, "returnPct": None, "reason": redact(str(exc))} for code in codes]}
        result = []
        for code in codes:
            try:
                stock = catalog[code]
                path = self.provider.home / "vipdoc" / stock["exchange"] / "lday" / f"{stock['exchange']}{code}.day"
                prices = {row["date"]: row["close"] for row in self._recent_days(path, clock, days, start)}
                if start not in prices or end not in prices:
                    raise DataError(f"缺少统一基准{start}或末点{end}的收盘行情。")
                before, after = prices[start], prices[end]
                meta = {}
                if mode != "none":
                    factors, meta = self.provider.factors(stock["code"], clock.year, {start, end}, refresh, as_of=clock, fill_missing=True)
                    if not isinstance(factors, dict) or any(not valid_factor(day, factors.get(day)) for day in (start, end)):
                        raise DataError("复权因子未完整覆盖最近交易日基准与末点。")
                    before *= factors[start]
                    after *= factors[end]
                value = (after / before - 1) * 100
                if not math.isfinite(value):
                    raise DataError("最近交易日涨跌幅计算结果无效。")
                result.append({"key": code, "returnPct": value, "reason": "", "meta": meta})
            except (DataError, OSError) as exc:
                result.append({"key": code, "returnPct": None, "reason": redact(str(exc))})
        return {"days": days, "start": start, "end": end, "calendar": calendar, "adjust": mode, "rows": result}

    @staticmethod
    def _recent_days(path, clock, days, start=None):
        if not path.is_file():
            raise DataError("缺少本地日线文件，无法计算最近交易日涨跌幅。")
        before = path.stat()
        cutoff = clock.date() - dt.timedelta(days=clock.hour < 15)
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
            rows = parse_daily(b"".join(record for day, record in records if day >= since), cutoff)
        except DataError as exc:
            raise DataError(str(exc).replace("指数", "个股")) from None
        after = path.stat()
        if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            raise DataError("日线文件正在更新，请稍后重试排序。")
        return rows

    def query(self, payload):
        codes = payload.get("codes")
        if (not isinstance(codes, list) or not 1 <= len(codes) <= 8
                or any(not isinstance(code, str) or len(code) != 6 or not code.isascii() or not code.isdigit() for code in codes)
                or len(set(codes)) != len(codes)):
            raise DataError("股票对比每批须提交1—8个不同的六位股票代码。")
        catalog = {row["key"]: row for row in self.provider.catalog()["stocks"]}
        if any(code not in catalog for code in codes):
            raise DataError("股票对比包含不存在的股票。")
        period, mode = payload.get("period", "30"), payload.get("adjust", "qfq")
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
        previous, groups = None, set()
        for point in timeline:
            try:
                if not isinstance(point, str) or len(point) != 16:
                    raise ValueError()
                stamp = dt.datetime.strptime(point, "%Y-%m-%d %H:%M").replace(tzinfo=TZ)
                if stamp.strftime("%Y-%m-%d %H:%M") != point or point[11:] not in slots:
                    raise ValueError()
                if (previous is not None and point <= previous) or stamp > clock:
                    raise ValueError()
                if (daily and stamp.date() > cutoff) or (not daily and stamp.year != clock.year):
                    raise ValueError()
                group = stamp.date().isocalendar()[:2] if period == "week" else point[:7] if period == "month" else point
                if group in groups:
                    raise ValueError()
                groups.add(group)
                previous = point
            except (ValueError, TypeError):
                raise DataError("参考时间轴须按时间递增，使用对应周期已收盘的北京时间，不能重复。") from None
        series, issues = [], []
        for code in codes:
            try:
                series.append(self._one(catalog[code], timeline, period, mode, target, refresh, clock))
            except (DataError, OSError) as exc:
                issues.append({"key": code, "reason": redact(str(exc))})
        return {"baselineAt": timeline[0], "period": period, "adjust": mode,
                "series": series, "issues": issues, "processed": len(codes)}

    def _one(self, stock, timeline, period, mode, target, refresh, clock):
        daily = period in ("day", "week", "month")
        directory, suffix = ("lday", "day") if daily else ("fzline", "lc5")
        path = self.provider.home / "vipdoc" / stock["exchange"] / directory / f"{stock['exchange']}{stock['key']}.{suffix}"
        if not path.is_file():
            raise DataError("缺少本地日线文件。" if daily else "缺少本地5分钟行情文件。")
        before = path.stat()
        if daily:
            cutoff = min(clock.date() - dt.timedelta(days=clock.hour < 15), dt.date.fromisoformat(timeline[-1][:10]))
            try:
                rows = parse_daily(path.read_bytes(), cutoff, since=dt.date.fromisoformat(timeline[0][:10]))
            except DataError as exc:
                raise DataError(str(exc).replace("指数", "个股")) from None
            closes = {row["date"] + " 15:00": row["close"] for row in rows}
        else:
            rows, _ = read_minute_bars(path, clock.year, as_of=clock, minutes=int(period))
            closes = {row[0] + " " + row[1]: row[5] for row in rows}
        after = path.stat()
        if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            raise DataError("行情文件正在更新，请稍后刷新对比。")
        if timeline[0] not in closes:
            raise DataError("缺少统一起点 " + timeline[0] + " 的收盘行情。")
        observed = [(index, closes[point]) for index, point in enumerate(timeline) if point in closes]
        meta = {"localUpdatedAt": dt.datetime.fromtimestamp(after.st_mtime, TZ).isoformat(timespec="seconds")}
        factors = None
        if mode != "none":
            required = {timeline[index][:10] for index, _ in observed}
            factors, details = self.provider.factors(stock["code"], clock.year,
                required, refresh, as_of=clock, fill_missing=True)
            if not isinstance(factors, dict) or any(not valid_factor(day, factors.get(day)) for day in required):
                raise DataError("复权因子未完整覆盖参考行情，不能生成累计涨跌幅。")
            meta.update(details)
        baseline = closes[timeline[0]] * (factors[timeline[0][:10]] if factors is not None else 1)
        segments, segment, last = [], [], -1
        for index, close in observed:
            value = (close * (factors[timeline[index][:10]] if factors is not None else 1) / baseline - 1) * 100
            if not math.isfinite(value):
                raise DataError("累计涨跌幅计算结果无效。")
            if index != last + 1 and segment:
                segments.append(segment)
                segment = []
            segment.append([index, 0.0 if index == 0 else value])
            last = index
        segments.append(segment)
        sampled = sample_segments(segments, target)
        return {"key": stock["key"], "segments": sampled, "count": len(observed),
                "missing": len(timeline) - len(observed), "lastAt": timeline[last],
                "lastPct": segments[-1][-1][1], "sampled": sum(map(len, sampled)) < len(observed), "meta": meta}
