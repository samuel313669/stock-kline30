"""Bounded, independent price metrics for comparison candidate filtering."""
from __future__ import annotations

import datetime as dt
import math
import struct

from board_indices import parse_daily
from market_data import ADJUSTMENTS, CHART_PERIODS, DataError, read_minute_bars, valid_factor
from runtime_support import redact

FIELDS = ("returnPct", "amplitude", "maxAmplitude", "avgAmplitude")


def period_start(day, period):
    if period == "week":
        return day - dt.timedelta(days=day.weekday())
    if period == "month":
        return day.replace(day=1)
    return day


def daily_records(path, start, end):
    """Validate only the requested records and one necessary preceding record."""
    if not path.is_file():
        raise DataError("缺少本地日线文件。")
    before = path.stat()
    blob = path.read_bytes()
    if len(blob) % 32:
        raise DataError("日线文件正在写入或不完整。")
    records = {}
    for offset in range(0, len(blob), 32):
        packed = struct.unpack_from("<I", blob, offset)[0]
        try:
            day = dt.date(packed // 10000, packed // 100 % 100, packed % 100)
        except ValueError:
            raise DataError("日线文件含无效日期。") from None
        if day <= end:
            records[day.isoformat()] = blob[offset:offset + 32]
    previous = max((day for day in records if day < start.isoformat()), default=None)
    rows, reasons = {}, {}
    for day in sorted(records):
        if day < start.isoformat() and day != previous:
            continue
        try:
            rows[day] = parse_daily(records[day], end)[0]
        except DataError as exc:
            rows[day] = None
            reasons[day] = redact(str(exc))
    after = path.stat()
    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
        raise DataError("日线文件正在更新，请重新应用过滤。")
    return rows, reasons


def filter_metrics(manager, payload):
    codes, reference = payload.get("codes"), payload.get("reference")
    if (not isinstance(codes, list) or not 1 <= len(codes) <= 8
            or any(not manager._valid_key(key) for key in codes) or len(set(codes)) != len(codes)):
        raise DataError("对象过滤每批须提交1—8个不同的股票代码或指数标识。")
    catalog = manager._catalog([*codes, reference], payload.get("baselineDate"))
    if not manager._valid_key(reference) or reference not in catalog or any(key not in catalog for key in codes):
        raise DataError("对象过滤包含不存在的对象或时间参考。")
    period, mode = payload.get("period", "day"), payload.get("adjust", "qfq")
    refresh, include_amplitude = payload.get("refresh", False), payload.get("includeAmplitude", True)
    if (not isinstance(period, str) or period not in CHART_PERIODS | {"cycle"} or not isinstance(mode, str) or mode not in ADJUSTMENTS
            or type(refresh) is not bool or type(include_amplitude) is not bool):
        raise DataError("对象过滤的周期、复权或计算标志无效。")
    clock = manager.clock()
    try:
        start, end = (dt.date.fromisoformat(payload[key]) for key in ("start", "end"))
        if start.isoformat() != payload["start"] or end.isoformat() != payload["end"] or start > end or end > clock.date():
            raise ValueError()
    except (KeyError, TypeError, ValueError):
        raise DataError("过滤起止日期须为有效YYYY-MM-DD，起日不能晚于末日，末日不能晚于今天。") from None
    cutoff = min(end, clock.date() - dt.timedelta(days=clock.hour < 15))
    calendar_path = manager.provider.home / "vipdoc/sh/lday/sh000001.day"
    ref = catalog[reference]
    if not calendar_path.is_file():
        calendar_path = manager.boards.synthetic_reader().calendar()[2] if ref.get("synthetic") else manager._path(ref)
    calendar, _ = daily_records(calendar_path, period_start(start, period), cutoff)
    calendar_days = list(calendar)
    days = [day for day in calendar_days if start.isoformat() <= day <= cutoff.isoformat()]
    cycle_ranges = None
    if period == "cycle":
        from cycle_periods import resolve
        _, cycle_ranges, cycle_context = resolve(manager.provider, payload.get("cycleContext"), mode, boards=manager.boards, clock=clock)
    result = []
    for key in codes:
        row = {"key": key, **dict.fromkeys(FIELDS), "reasons": dict.fromkeys(FIELDS, "区间内没有已收盘共同交易日。"),
               "coverage": {"expectedDays": len(days), "dailyDays": 0, "expectedBars": 0, "validBars": 0, "validAmplitudes": 0},
               "meta": manager._index_meta(catalog[key])}
        if days:
            try:
                calculate(manager, catalog[key], row, days, calendar_days, period, mode, refresh, include_amplitude, clock, cycle_ranges, payload.get("cycleContext"))
            except (DataError, OSError) as exc:
                row["reasons"].update(dict.fromkeys(FIELDS, redact(str(exc))))
        result.append(row)
    return {"start": days[0] if days else None, "end": days[-1] if days else None, "requestedStart": start.isoformat(),
            "requestedEnd": end.isoformat(), "period": period, "adjust": mode,
            "calendar": "上证指数" if calendar_path.name == "sh000001.day" else ref["name"], "rows": result}


def calculate(manager, stock, row, days, calendar, period, mode, refresh, include_amplitude, clock, cycle_ranges=None, cycle_context=None):
    mode = "none" if stock.get("instrumentType") else mode
    start, end = dt.date.fromisoformat(days[0]), dt.date.fromisoformat(days[-1])
    if stock.get("synthetic"):
        _, rows, coverage, _ = manager.boards.read_synthetic(stock["key"], stock.get("baselineDate"), refresh=refresh)
        daily, errors = {value["date"]: value for value in rows}, {value["date"]: "零有效样本，缺少合成日线。" for value in coverage if not value["eligible"]}
        if period.isdigit():
            raise DataError("行业合成指数不支持分钟周期。")
    else:
        daily, errors = daily_records(manager._path(stock), period_start(start, period), end)
    selected = [daily.get(day) for day in days]
    row["coverage"]["dailyDays"] = sum(value is not None for value in selected)
    needed = set(days) | {day for day in calendar if day in daily and daily[day] is not None}
    factor_values, factor_error, factors_cache = {}, None, {}
    if mode != "none" and needed:
        try:
            factor_values, meta = manager.provider.factors(stock["code"], clock.year, needed, refresh, as_of=clock, fill_missing=True)
            row["meta"].update(meta)
        except (DataError, OSError) as exc:
            factor_error = exc

    def factors(required):
        if mode == "none":
            return dict.fromkeys(required, 1)
        if factor_error:
            identity = tuple(sorted(required))
            if identity not in factors_cache:
                try:
                    values, meta = manager.provider.factors(stock["code"], clock.year, set(required), False, as_of=clock, fill_missing=True)
                    factors_cache[identity] = values
                    row["meta"].update(meta)
                except (DataError, OSError) as exc:
                    factors_cache[identity] = exc
            values = factors_cache[identity]
            if isinstance(values, Exception):
                raise values
        else:
            values = factor_values
        if not isinstance(values, dict) or any(not valid_factor(day, values.get(day)) for day in required):
            raise DataError("所需复权因子缺失，不能计算该筛选指标。")
        return values

    def price(day, field, values):
        value = daily.get(day)
        if value is None:
            raise DataError(errors.get(day) or f"缺少共同交易日{day}的日线行情。")
        return value[field] / 100 * values[day]

    def require_prices(required):
        for day in sorted(required):
            if daily.get(day) is None:
                raise DataError(errors.get(day) or f"缺少共同交易日{day}的日线行情。")

    def assign(fields, operation):
        try:
            values = operation()
            for field, value in zip(fields, values):
                if not math.isfinite(value):
                    raise DataError("筛选指标计算结果无效。")
                row[field], row["reasons"][field] = value, ""
        except (DataError, OSError) as exc:
            for field in fields:
                row[field], row["reasons"][field] = None, redact(str(exc))

    def returns():
        require_prices({days[0], days[-1]})
        values = factors({days[0], days[-1]})
        return [(price(days[-1], "close", values) / price(days[0], "close", values) - 1) * 100]
    assign(("returnPct",), returns)
    if not include_amplitude:
        row["reasons"].update(dict.fromkeys(FIELDS[1:], "未请求振幅指标。"))
        return

    def whole():
        require_prices(set(days))
        values = factors(set(days))
        high = max(price(day, "high", values) for day in days)
        low = min(price(day, "low", values) for day in days)
        return [(high - low) / price(days[0], "close", values) * 100]
    assign(("amplitude",), whole)

    def bar_amplitudes():
        bars, previous_days = [], {}
        if period == "cycle":
            from cycle_periods import aggregate, at, load_base
            source = load_base(manager.provider, stock["key"], cycle_context["basePeriod"], mode, boards=manager.boards, refresh=refresh,
                               baseline_date=stock.get("baselineDate"))
            full, _ = aggregate(source["bars"], cycle_ranges, strict=True)
            by_at = {at(bar): bar for bar in full}
            previous = None
            for interval in cycle_ranges:
                current = by_at.get(interval["end"])
                if interval["end"][:10] >= days[0] and interval["start"][:10] <= days[-1]:
                    row["coverage"]["expectedBars"] += 1
                    if current is None or previous is None:
                        raise DataError("缺少边界涨跌段行情或上一段收盘基准。")
                    # Intersect the fixed reference interval with the selected dates; never resegment.
                    selected = [bar for bar in source["bars"] if interval["start"] <= at(bar) <= interval["end"] and days[0] <= bar[0] <= days[-1]]
                    if not selected:
                        raise DataError("过滤日期内没有基础K线行情。")
                    bars.append((max(bar[3] for bar in selected) - min(bar[4] for bar in selected)) / previous[5] * 100)
                previous = current
        elif period in ("day", "week", "month"):
            grouped = {}
            for day in days:
                group = period_start(dt.date.fromisoformat(day), period).isoformat()
                grouped.setdefault(group, []).append(day)
            previous_days = {group: max((day for day in calendar if day < group), default=None) for group in grouped}
            required = set(days) | {day for day in previous_days.values() if day}
            require_prices(required)
            values = factors(required)
            row["coverage"]["expectedBars"] = len(grouped)
            for group, group_days in grouped.items():
                high = max(price(day, "high", values) for day in group_days)
                low = min(price(day, "low", values) for day in group_days)
                prior = previous_days[group]
                if prior is None:
                    raise DataError("缺少首根K线的前收盘基准。")
                bars.append((high - low) / price(prior, "close", values) * 100)
        else:
            minutes = int(period)
            times = [f"{end // 60:02}:{end % 60:02}" for end in (*range(570 + minutes, 691, minutes), *range(780 + minutes, 901, minutes))]
            row["coverage"]["expectedBars"] = len(days) * len(times)
            path = manager._path(stock, "fzline", "lc5")
            if not path.is_file():
                raise DataError("缺少本地5分钟行情文件，无法计算当前周期振幅。")
            before = path.stat()
            observed = []
            as_of = min(clock, dt.datetime.combine(end, dt.time(15), clock.tzinfo))
            for year in range(start.year, end.year + 1):
                observed.extend(read_minute_bars(path, year, as_of=as_of, minutes=minutes, start_date=start)[0])
            after = path.stat()
            if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                raise DataError("分钟行情正在更新，请重新应用过滤。")
            by_at = {(bar[0], bar[1]): bar for bar in observed if bar[0] in days}
            row["coverage"]["validBars"] = len(by_at)
            if len(by_at) != len(days) * len(times):
                raise DataError("区间分钟K线覆盖不完整，不能计算最大或平均振幅。")
            previous_days = {day: max((prior for prior in calendar if prior < day), default=None) for day in days}
            require_prices({day for day in previous_days.values() if day})
            values = factors(set(days) | {day for day in previous_days.values() if day})
            for day in days:
                previous = price(previous_days[day], "close", values) if previous_days[day] else None
                for time in times:
                    bar = by_at[day, time]
                    if previous is None:
                        raise DataError("缺少首根分钟K线的前收盘基准。")
                    bars.append((bar[3] - bar[4]) * values[day] / previous * 100)
                    previous = bar[5] * values[day]
        if not bars:
            raise DataError("固定日期范围内没有重叠的有效K线，无法计算单根振幅。")
        row["coverage"].update(validBars=len(bars), validAmplitudes=len(bars))
        return [max(bars), sum(bars) / len(bars)]
    assign(("maxAmplitude", "avgAmplitude"), bar_amplitudes)
