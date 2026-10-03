"""Whole-period metrics, independent of the intraday sample-weighted averages."""
import math
import statistics

SUMMARY_FIELDS = ("stocks", "scopeTotal", "up", "down", "flat", "upRate", "avgReturn",
                  "medianReturn", "avgAmplitude", "totalVolume")
INDEX_FIELDS = ("periodReturn", "amplitude", "upDays", "downDays", "flatDays")


def period_metrics(rows, days, previous, factors=None):
    """Require every calendar day and its preceding close; never bridge a gap."""
    if not days:
        return None, "区间没有共同交易日"
    if not previous or previous not in rows:
        return None, "缺少区间首日前一交易日收盘"
    missing = next((day for day in days if day not in rows), None)
    if missing:
        return None, f"日线覆盖不足：{missing} 缺记录（可能停牌或未下载）"
    needed = [previous, *days]
    if factors is not None:
        missing = next((day for day in needed if not isinstance(factors.get(day), (int, float))
                        or not math.isfinite(factors[day]) or factors[day] <= 0), None)
        if missing:
            return None, f"缺少有效复权因子：{missing}"
    factor = lambda day: 1 if factors is None else factors[day]
    baseline = rows[previous]["close"] * factor(previous)
    close = baseline
    up = down = 0
    highs, lows = [], []
    for day in days:
        row = rows[day]
        next_close = row["close"] * factor(day)
        if not math.isclose(next_close, close, rel_tol=1e-12, abs_tol=1e-8):
            up += next_close > close
            down += next_close < close
        close = next_close
        highs.append(row["high"] * factor(day))
        lows.append(row["low"] * factor(day))
    change = (close / baseline - 1) * 100
    volume = sum(rows[day].get("volume", 0) for day in days)
    return {"periodReturn": 0. if abs(change) < 1e-10 else change,
            "amplitude": (max(highs) - min(lows)) / baseline * 100,
            "upDays": up, "downDays": down, "flatDays": len(days) - up - down,
            "tradingDays": len(days), "totalVolume": volume, "avgDailyVolume": volume / len(days),
            "actualStart": days[0], "actualEnd": days[-1], "baselineDate": previous}, None


def stock_summary(rows, total):
    count = len(rows)
    up = sum(row["periodReturn"] > 0 for row in rows)
    down = sum(row["periodReturn"] < 0 for row in rows)
    return {"stocks": count, "scopeTotal": total, "up": up, "down": down, "flat": count - up - down,
            "upRate": up / count * 100 if count else None,
            "avgReturn": statistics.fmean(r["periodReturn"] for r in rows) if count else None,
            "medianReturn": statistics.median(r["periodReturn"] for r in rows) if count else None,
            "avgAmplitude": statistics.fmean(r["amplitude"] for r in rows) if count else None,
            "totalVolume": sum(r["totalVolume"] for r in rows)}


def difference(a, b, fields):
    return {field: b[field] - a[field] if a[field] is not None and b[field] is not None else None for field in fields}
