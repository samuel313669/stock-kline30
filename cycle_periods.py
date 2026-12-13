"""Canonical rise/fall intervals. Adjustment precedes aggregation; no synthetic bars."""
from __future__ import annotations

import calendar
import datetime as dt
import hashlib
import json

from market_data import CHART_PERIODS, DataError, MAX_DAILY_HISTORY, TZ, adjust_bars, now, read_minute_bars

ALGORITHM_VERSION = 4
DIRECTION_COLUMNS = {"close": 5, "low": 4, "high": 3, "open": 2}
DIRECTION_BASES = (*DIRECTION_COLUMNS, "body")


def at(row):
    return row[0] + " " + row[1]


def completion_at(row, period):
    observed = dt.datetime.fromisoformat(at(row)).replace(tzinfo=TZ)
    date = dt.date.fromisoformat(row[0])
    if period == "week":
        end = date + dt.timedelta(days=4 - date.weekday())
    elif period == "month":
        end = date.replace(day=calendar.monthrange(date.year, date.month)[1])
        while end.weekday() > 4:
            end -= dt.timedelta(days=1)
    else:
        return observed
    return max(observed, dt.datetime.combine(end, dt.time(15), TZ))


def completed(row, period, clock):
    return completion_at(row, period) <= clock


def intervals(rows, period, basis="close", clock=None, starts=None):
    if not isinstance(period, str) or period not in CHART_PERIODS or not isinstance(basis, str) or basis not in DIRECTION_BASES:
        raise DataError("涨跌段基础周期或方向依据无效。")
    clock, starts = clock or now(), starts or {}
    groups = []
    previous = None
    for index, row in enumerate(rows):
        column = DIRECTION_COLUMNS.get(basis, 5)
        baseline = row[2] if basis == "body" else previous[column] if previous is not None else None
        direction = None if baseline is None else (1 if row[column] > baseline else -1 if row[column] < baseline else 0)
        # Leading neutral/unknown bars stay separate from the first directed segment.
        new = not groups or direction not in (None, 0, groups[-1]["direction"])
        if new:
            if groups and completed(row, period, clock):
                groups[-1].update(confirmedAt=completion_at(row, period).strftime("%Y-%m-%d %H:%M"),
                                  confirmationIndex=index, forming=False)
            groups.append({"id": at(row), "start": at(row), "end": at(row),
                           "labelStart": starts.get(row[0], row[0]) + " " + row[1],
                           "sourceStart": index, "sourceEnd": index, "sourceCount": 0,
                           "sourceTimes": [],
                           "direction": direction, "confirmedAt": None, "confirmationIndex": None,
                           "forming": True, "baseComplete": completed(row, period, clock)})
        group = groups[-1]
        group["sourceTimes"].append(at(row))
        group.update(end=at(row), sourceEnd=index, sourceCount=group["sourceCount"] + 1,
                     baseComplete=completed(row, period, clock))
        previous = row
    return groups


def aggregate(rows, ranges, *, strict=False):
    """Align each object to the reference's full timestamps, retaining coverage."""
    result, metadata, position, previous_close, previous_end = [], {}, 0, None, None
    for interval in ranges:
        while position < len(rows) and at(rows[position]) < interval["start"]:
            position += 1
        selected = []
        while position < len(rows) and at(rows[position]) <= interval["end"]:
            selected.append(rows[position])
            position += 1
        stamp = interval["end"]
        observed = {at(row) for row in selected}
        missing = len(set(interval.get("sourceTimes", ())) - observed) if "sourceTimes" in interval else max(0, interval["sourceCount"] - len(selected))
        coverage = {**interval, "observedCount": len(selected),
                    "missingCount": missing,
                    "actualStart": at(selected[0]) if selected else None,
                    "actualEnd": at(selected[-1]) if selected else None,
                    "previousClose": previous_close, "previousEnd": previous_end,
                    "calendarGaps": sum((dt.date.fromisoformat(b[0]) - dt.date.fromisoformat(a[0])).days > 1
                                        for a, b in zip(selected, selected[1:]))}
        metadata[stamp] = coverage
        previous_close = selected[-1][5] if selected and at(selected[-1]) == stamp else None
        previous_end = stamp
        if not selected or strict and missing:
            continue
        result.append([stamp[:10], stamp[11:], selected[0][2], max(row[3] for row in selected),
                       min(row[4] for row in selected), selected[-1][5],
                       sum(row[6] for row in selected) if all(row[6] is not None for row in selected) else None,
                       sum(row[7] for row in selected) if all(len(row) > 7 and row[7] is not None for row in selected) else None])
    return result, metadata


def base_aggregate(rows, period):
    if period not in ("week", "month"):
        return rows
    grouped = {}
    for row in rows:
        date = dt.date.fromisoformat(row[0])
        key = date.isocalendar()[:2] if period == "week" else row[0][:7]
        grouped.setdefault(key, []).append(row)
    return [[group[-1][0], "15:00", group[0][2], max(row[3] for row in group), min(row[4] for row in group),
             group[-1][5], sum(row[6] for row in group),
             sum(row[7] for row in group) if all(len(row) > 7 and row[7] is not None for row in group) else None]
            for group in grouped.values()]


def samples(rows, ranges):
    """Missing interval prices break baselines, independently of amplitude availability."""
    bars, metadata = aggregate(rows, ranges, strict=True)
    by_at = {at(row): row for row in bars}
    result, previous = [], None
    for interval in ranges:
        bar = by_at.get(interval["end"])
        baseline = previous[5] if previous is not None else None
        change = float((bar[5] / baseline - 1) * 100) if bar and baseline else None
        amplitude = float((bar[3] - bar[4]) / baseline * 100) if bar and baseline else None
        result.append({"point": interval["end"], "at": interval["end"], "change": change, "amplitude": amplitude})
        previous = bar
    return result


def load_base(provider, key, period, adjustment, *, boards=None, refresh=False, start=None, end=None, clock=None, baseline_date=None):
    from bank_resonance import is_custom_key
    from board_indices import index_instrument_type
    from industry_indices import is_synthetic
    if is_synthetic(key) or is_custom_key(key):
        if boards is None:
            from board_indices import BoardIndices
            boards = BoardIndices(provider.home, clock=lambda: clock or now(), provider=provider)
        result = boards.chart_synthetic(key, baseline_date, period=period, refresh=refresh)
        if start is not None:
            result["bars"] = [row for row in result["bars"] if start <= at(row) <= end]
        return result
    if start is not None:
        reader = provider
        if key.startswith("index-"):
            if boards is None:
                from board_indices import BoardIndices
                boards = BoardIndices(provider.home)
            reader, stock = boards.index_reader(key)
            adjustment = "none"
        else:
            stock = next((row for row in reader.catalog()["stocks"] if row["key"] == key), None)
            if stock is None:
                raise DataError("涨跌段对比对象不存在。")
        clock = clock or now()
        since = dt.date.fromisoformat(start[:10])
        if period == "week":
            since -= dt.timedelta(days=since.weekday())
        elif period == "month":
            since = since.replace(day=1)
        cutoff = min(clock, dt.datetime.fromisoformat(end).replace(tzinfo=TZ))
        if period in ("day", "week", "month"):
            daily, path = reader._daily_rows(stock, cutoff, since=since)
            rows = [[row["date"], "15:00", *[row[field] / 100 for field in ("open", "high", "low", "close")], row["volume"], row.get("amount")]
                    for row in daily if since.isoformat() <= row["date"] and row["date"] + " 15:00" <= end]
        else:
            path = reader.home / "vipdoc" / stock["exchange"] / "fzline" / f"{stock['exchange']}{stock['code'][:6]}.lc5"
            rows = read_minute_bars(path, clock.year, cutoff, minutes=int(period), start_date=since)[0]
            rows = [row for row in rows if start <= at(row) <= end]
        factors, details = ({}, {}) if adjustment == "none" or not rows else reader.factors(stock["code"], clock.year, {row[0] for row in rows}, refresh, as_of=clock, fill_missing=True)
        rows = base_aggregate(adjust_bars(rows, factors, adjustment), period)
        return {**stock, "key": key, "bars": rows, "meta": {**details, "period": period,
                "localUpdatedAt": dt.datetime.fromtimestamp(path.stat().st_mtime, TZ).isoformat(),
                **({"adjustmentKey": "none", "instrumentType": index_instrument_type(stock.get("category"))} if key.startswith("index-") else {})}}
    if key.startswith("index-"):
        if boards is None:
            from board_indices import BoardIndices
            boards = BoardIndices(provider.home, clock=lambda: clock or now(), provider=provider)
        return boards.index_chart(key, adjustment="none", period=period, refresh=refresh,
                                  history_days=MAX_DAILY_HISTORY if period == "day" else None)
    return provider.stock(key, adjustment=adjustment, period=period, refresh=refresh, fill_missing=True,
                          history_days=MAX_DAILY_HISTORY if period == "day" else None)


def resolve(provider, descriptor, adjustment, *, boards=None, clock=None, refresh=False):
    if not isinstance(descriptor, dict) or not isinstance(descriptor.get("reference"), str):
        raise DataError("涨跌段须提供统一参考对象。")
    period, basis = descriptor.get("basePeriod"), descriptor.get("basis", "close")
    if not isinstance(period, str) or period not in CHART_PERIODS or not isinstance(basis, str) or basis not in DIRECTION_BASES:
        raise DataError("涨跌段基础周期或方向依据无效。")
    reference_adjustment = descriptor.get("adjust", adjustment)
    if reference_adjustment not in ("none", "qfq", "hfq"):
        raise DataError("涨跌段参考复权方式无效。")
    source = load_base(provider, descriptor["reference"], period, reference_adjustment, boards=boards, refresh=refresh,
                       clock=clock, baseline_date=descriptor.get("baselineDate"))
    ranges = intervals(source["bars"], period, basis, clock, source.get("periodStarts"))
    signature = hashlib.sha256(json.dumps([ALGORITHM_VERSION, descriptor["reference"], period, basis,
                                           reference_adjustment, source["bars"], ranges], sort_keys=True).encode()).hexdigest()
    if descriptor.get("signature") and descriptor["signature"] != signature:
        raise DataError("参考涨跌段行情已更新，请刷新当前图表后重试。")
    context = {"reference": descriptor["reference"], "basePeriod": period, "basis": basis, "adjust": reference_adjustment,
               "signature": signature, "algorithmVersion": ALGORITHM_VERSION}
    if descriptor.get("baselineDate"):
        context["baselineDate"] = descriptor["baselineDate"]
    return source, ranges, context


def chart(provider, key, adjustment, descriptor, *, boards=None, clock=None, refresh=False):
    source, ranges, context = resolve(provider, descriptor, adjustment, boards=boards, clock=clock, refresh=refresh)
    target = source if key == context["reference"] and adjustment == context["adjust"] else load_base(provider, key, context["basePeriod"], adjustment, boards=boards, refresh=refresh,
                                                                                                  baseline_date=context.get("baselineDate"))
    bars, metadata = aggregate(target["bars"], ranges, strict=bool(target["meta"].get("synthetic")))
    return {**target, "bars": bars, "baseBars": target["bars"], "cycleContext": context,
            "basePeriodStarts": target.get("periodStarts", {}),
            "cycles": metadata, "periodStarts": {},
            "meta": {**target["meta"], "period": "cycle", "basePeriod": context["basePeriod"],
                     "directionBasis": context["basis"], "periodNotice": "涨跌段按实际相邻基础K线合成；平盘并入前段，跨停牌与缺口继续连接。尾段形成中，反向基础K线收盘后确认前段。指标周期按段计数；成交与风控使用基础K线。"}}
