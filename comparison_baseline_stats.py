"""Daily intervals on either side of a comparison baseline or cursor date."""
from __future__ import annotations

import datetime as dt
import math
import struct
from bisect import bisect_right
from fractions import Fraction

from comparison_filter import daily_records
from market_data import ADJUSTMENTS, DataError, valid_factor
from runtime_support import redact

HORIZONS = (5, 10, 15, 20)
FIELDS = ("startClose", "endClose", "returnPct", "segmentReturnPct", "high", "low", "amplitude", "volume", "amount")


def calendar_dates(path, cutoff):
    """Read dates independently of prices, retaining missing-price trading days."""
    before = path.stat()
    blob = path.read_bytes()
    if len(blob) % 32:
        raise DataError("共同交易日日线文件正在写入或不完整。")
    dates = set()
    for offset in range(0, len(blob), 32):
        packed = struct.unpack_from("<I", blob, offset)[0]
        try:
            day = dt.date(packed // 10000, packed // 100 % 100, packed % 100)
        except ValueError:
            raise DataError("共同交易日日线文件含无效日期。") from None
        if day <= cutoff:
            dates.add(day.isoformat())
    after = path.stat()
    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
        raise DataError("共同交易日日线文件正在更新，请刷新统计。")
    return sorted(dates)


def baseline_stats(manager, payload):
    if "days" in payload and (type(payload["days"]) is not int or not 1 <= payload["days"] <= 3840):
        raise DataError("0轴统计交易日跨度须为1—3840的整数。")
    horizons = (payload["days"],) if "days" in payload else HORIZONS
    codes, reference = payload.get("codes"), payload.get("reference")
    if (not isinstance(codes, list) or not 1 <= len(codes) <= 8
            or any(not manager._valid_key(key) for key in codes) or len(set(codes)) != len(codes)):
        raise DataError("0轴统计每批须提交1—8个不同的股票代码或指数标识。")
    if not manager._valid_key(reference):
        raise DataError("0轴统计的时间参考无效。")
    catalog = manager._catalog([*codes, reference], payload.get("baselineDate"))
    if reference not in catalog or any(key not in catalog for key in codes):
        raise DataError("0轴统计包含不存在的对象或时间参考。")
    mode, refresh = payload.get("adjust", "qfq"), payload.get("refresh", False)
    if not isinstance(mode, str) or mode not in ADJUSTMENTS or type(refresh) is not bool:
        raise DataError("0轴统计的复权方式或刷新标志无效。")
    anchor_mode = payload.get("anchorMode", "exact")
    if not isinstance(anchor_mode, str) or anchor_mode not in ("exact", "onOrBefore"):
        raise DataError("统计日期解析方式无效，须为exact或onOrBefore。")
    clock = manager.clock()
    cutoff = clock.date() - dt.timedelta(days=clock.hour < 15)
    try:
        anchor = dt.date.fromisoformat(payload["anchorDate"])
        if anchor.isoformat() != payload["anchorDate"] or anchor_mode == "exact" and anchor > cutoff:
            raise ValueError()
    except (KeyError, TypeError, ValueError):
        raise DataError("0轴统计日期须为已收盘的有效日期（YYYY-MM-DD）。" if anchor_mode == "exact"
                        else "光标统计日期须为有效日期（YYYY-MM-DD）。") from None
    requested_anchor = anchor.isoformat()
    path = manager.provider.home / "vipdoc/sh/lday/sh000001.day"
    ref = catalog[reference]
    if not path.is_file():
        path = manager.boards.synthetic_reader().calendar()[2] if ref.get("synthetic") else manager._path(ref)
    if not path.is_file():
        raise DataError("缺少共同交易日历日线文件，无法计算0轴统计。")
    dates = calendar_dates(path, cutoff)
    if anchor_mode == "onOrBefore":
        at = bisect_right(dates, requested_anchor) - 1
        if at < 0:
            raise DataError("光标日期及之前没有可用的共同已收盘交易日。")
        anchor = dt.date.fromisoformat(dates[at])
    else:
        if requested_anchor not in dates:
            raise DataError("0轴日期不在共同已收盘交易日历中，不能替换为其他日期。")
        at = dates.index(requested_anchor)
    label = "光标" if anchor_mode == "onOrBefore" else "0轴"
    spans, ranges, segment_ranges = {}, {}, {}

    def date_at(index):
        return dates[index] if 0 <= index < len(dates) else None

    for days in horizons:
        spans[str(days)], ranges[str(days)], segment_ranges[str(days)] = {}, {}, {}
        for side, first, last in (("before", at - days, at), ("after", at, at + days)):
            selected = dates[first:last + 1] if first >= 0 and last < len(dates) else []
            spans[str(days)][side] = selected
            ranges[str(days)][side] = {"start": dates[first] if first >= 0 else None,
                                       "end": dates[last] if last < len(dates) else None, "days": days}
            segment_days = min(5, days)
            segment_first, segment_last = (at - days, at - days + segment_days) if side == "before" else (at + days - segment_days, at + days)
            segment_ranges[str(days)][side] = {"start": date_at(segment_first), "end": date_at(segment_last), "days": segment_days}
    required_dates = {day for sides in spans.values() for days in sides.values() for day in days}
    rows = []
    for key in codes:
        stock = catalog[key]
        row = {"key": key, "windows": {}, "meta": manager._index_meta(stock)}
        for days in horizons:
            row["windows"][str(days)] = {side: {**dict.fromkeys(FIELDS), "expectedDays": days, "observedDays": 0,
                "reasons": dict.fromkeys(FIELDS, f"{label}前历史不足。" if side == "before" else f"{label}后暂无足够已收盘交易日。")}
                for side in ("before", "after")}
        try:
            calculate(manager, stock, row, spans, segment_ranges, required_dates, mode, refresh, clock, cutoff)
        except (DataError, OSError) as exc:
            for days, sides in spans.items():
                for side, selected in sides.items():
                    if selected:
                        row["windows"][days][side]["reasons"] = dict.fromkeys(FIELDS, redact(str(exc)))
        rows.append(row)
    return {"anchorDate": anchor.isoformat(), "requestedAnchorDate": requested_anchor,
            "adjust": mode, "calendar": "上证指数" if path.name == "sh000001.day" else ref["name"],
            "ranges": ranges, "segmentRanges": segment_ranges, "rows": rows}


def calculate(manager, stock, row, spans, segment_ranges, required_dates, mode, refresh, clock, cutoff):
    if not required_dates:
        return
    if stock.get("synthetic"):
        _, records, coverage, _ = manager.boards.read_synthetic(stock["key"], stock.get("baselineDate"), refresh=refresh)
        daily = {value["date"]: value for value in records if value["date"] <= cutoff.isoformat()}
        errors = {value["date"]: "零有效样本，缺少合成日线。" for value in coverage if not value["eligible"]}
    else:
        daily, errors = daily_records(manager._path(stock), dt.date.fromisoformat(min(required_dates)), cutoff)
    mode = "none" if stock.get("instrumentType") else mode
    latest = max(daily, default=None)
    needed = {day for day in required_dates if daily.get(day)}
    if mode == "qfq" and latest:
        needed.add(latest)
    all_factors, factor_error, factor_cache = {}, None, {}
    if mode != "none" and needed:
        try:
            all_factors, meta = manager.provider.factors(stock["code"], clock.year, needed, refresh, as_of=clock, fill_missing=True)
            row["meta"].update(meta)
        except (DataError, OSError) as exc:
            factor_error = exc

    def factors(required):
        if mode == "none":
            return dict.fromkeys(required, 1)
        values = all_factors
        if factor_error:
            identity = tuple(sorted(required))
            if identity not in factor_cache:
                try:
                    factor_cache[identity] = manager.provider.factors(stock["code"], clock.year, set(required), False, as_of=clock, fill_missing=True)[0]
                except (DataError, OSError) as exc:
                    factor_cache[identity] = exc
            values = factor_cache[identity]
            if isinstance(values, Exception):
                raise values
        if not isinstance(values, dict) or any(not valid_factor(day, values.get(day)) for day in required):
            raise DataError("复权因子未完整覆盖该统计指标，不能使用未复权价格代替。")
        return values

    def require(days):
        for day in days:
            if not daily.get(day):
                raise DataError(errors.get(day) or f"缺少共同交易日{day}的日线行情。")

    scale = 1 if stock.get("synthetic") else 100

    def price(day, field, values):
        return daily[day][field] / scale * values[day]

    for horizon, sides in spans.items():
        for side, days in sides.items():
            if not days:
                continue
            target = row["windows"][horizon][side]
            observed = days[1:]
            target["observedDays"] = sum(daily.get(day) is not None for day in observed)

            def assign(fields, operation):
                try:
                    values = operation()
                    if any(not math.isfinite(value) for value in values):
                        raise DataError("0轴统计计算结果无效。")
                    for field, value in zip(fields, values):
                        target[field], target["reasons"][field] = value, ""
                except (DataError, OSError) as exc:
                    for field in fields:
                        target["reasons"][field] = redact(str(exc))

            def returns(first, last):
                require((first, last))
                values = factors({first, last})
                before = Fraction(str(daily[first]["close"])) * Fraction(str(values[first]))
                after = Fraction(str(daily[last]["close"])) * Fraction(str(values[last]))
                return [float((after / before - 1) * 100)]

            def absolute(field, selected, operation):
                require(selected)
                required = set(selected) | ({latest} if mode == "qfq" else set())
                values = factors(required)
                scale = values[latest] if mode == "qfq" else 1
                return [operation(price(day, field, values) / scale for day in selected)]

            def amplitude():
                require(days)
                values = factors(set(days))
                high = max(price(day, "high", values) for day in observed)
                low = min(price(day, "low", values) for day in observed)
                return [(high - low) / price(days[0], "close", values) * 100]

            def total(field):
                require(observed)
                if any(daily[day].get(field) is None for day in observed):
                    raise DataError("区间成交额缺失。" if field == "amount" else "区间成交量缺失。")
                return [sum(daily[day][field] for day in observed)]

            assign(("returnPct",), lambda: returns(days[0], days[-1]))
            segment = segment_ranges[horizon][side]
            assign(("segmentReturnPct",), lambda: returns(segment["start"], segment["end"]))
            assign(("startClose",), lambda: absolute("close", [days[0]], sum))
            assign(("endClose",), lambda: absolute("close", [days[-1]], sum))
            assign(("high",), lambda: absolute("high", observed, max))
            assign(("low",), lambda: absolute("low", observed, min))
            assign(("amplitude",), amplitude)
            assign(("volume",), lambda: total("volume"))
            assign(("amount",), lambda: total("amount"))
