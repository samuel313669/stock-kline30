"""Deterministic price-shape candidates, independent of chart sampling and rebasing."""
from __future__ import annotations

import math
import statistics

ALGORITHM_VERSION = 1
MIN_POINTS = 20


def classify_rounding_bottom(timeline, closes, window=None):
    """Fit a broad upward parabola and reject shapes better described by a V.

    This describes the requested close-price window, not a trading signal or
    a volume-confirmed reversal. Never join observations across a missing bar.
    """
    count = len(timeline)
    prices = [closes.get(at) for at in timeline]
    valid = [type(value) in (int, float) and math.isfinite(value) and value > 0 for value in prices]
    result = dict(algorithmVersion=ALGORITHM_VERSION, status="unavailable", matched=False, window=window or count,
                  points=count, validPoints=sum(valid), startAt=timeline[0] if count else None,
                  endAt=timeline[-1] if count else None, bottomAt=None, fitPct=None,
                  depthPct=None, recoveryPct=None, bottomWidthPct=None, reason="")
    if window is not None and count < window:
        return {**result, "reason": f"需要最近{window}根当前周期K线，已加载历史仅{count}根。"}
    if count < MIN_POINTS:
        return {**result, "reason": f"至少需要{MIN_POINTS}根当前周期K线，当前仅{count}根。"}
    if not all(valid):
        return {**result, "reason": "区间收盘行情或复权因子缺失／无效，不能跨缺口判断。"}
    scale = max(prices)
    prices = [value / scale for value in prices]
    if min(prices) <= 0:
        return {**result, "reason": "价格尺度超出有效计算范围。"}
    result["status"] = "none"
    low_index = min(range(count), key=prices.__getitem__)
    result["bottomAt"] = timeline[low_index]
    x = [2 * i / (count - 1) - 1 for i in range(count)]
    mean_y = math.fsum(prices) / count
    x2_sum = math.fsum(value * value for value in x)
    mean_x2 = x2_sum / count
    q = [value * value - mean_x2 for value in x]
    centered = [value - mean_y for value in prices]
    variance = math.fsum(value * value for value in centered)
    if variance <= 1e-24:
        return {**result, "reason": "区间价格近乎横盘，未形成可识别的弧底。"}
    a = math.fsum(u * v for u, v in zip(q, centered)) / math.fsum(value * value for value in q)
    b = math.fsum(u * v for u, v in zip(x, centered)) / x2_sum
    c = mean_y - a * mean_x2
    residual = math.fsum((value - (a * at * at + b * at + c)) ** 2 for at, value in zip(x, prices))
    result["fitPct"] = max(0., min(100., (1 - residual / variance) * 100))
    if a <= 0:
        return {**result, "reason": "走势未呈向上开口的弧形。"}
    vertex = -b / (2 * a)
    position = (vertex + 1) / 2
    if not .3 <= position <= .7 or not .25 <= low_index / (count - 1) <= .75:
        return {**result, "reason": "底部不在区间中部，左右两侧尚不完整。"}
    edge = max(2, count // 10)
    middle = round(position * (count - 1))
    radius = max(1, count // 20)
    bottom = statistics.median(prices[max(0, middle - radius):min(count, middle + radius + 1)])
    left, right = statistics.median(prices[:edge]), statistics.median(prices[-edge:])
    height = left - bottom
    if height <= 0 or min(left, right) <= bottom:
        return {**result, "reason": "未形成完整的左侧回落与右侧回升。"}
    result["depthPct"] = (min(left, right) / bottom - 1) * 100
    result["recoveryPct"] = (right - bottom) / height * 100
    result["bottomWidthPct"] = sum(value <= bottom + min(left - bottom, right - bottom) * .2 for value in prices) / count * 100
    # A fitted V has the same number of parameters as the quadratic. Its
    # separate left/right slopes keep asymmetric sharp reversals out as well.
    z = [abs(value - vertex) for value in x]
    mean_z = math.fsum(z) / count
    z = [value - mean_z for value in z]
    z2_sum = math.fsum(value * value for value in z)
    zx = math.fsum(u * v for u, v in zip(z, x))
    zy = math.fsum(u * v for u, v in zip(z, centered))
    xy = math.fsum(u * v for u, v in zip(x, centered))
    determinant = z2_sum * x2_sum - zx * zx
    if determinant <= 0:
        return {**result, "status": "unavailable", "reason": "区间形态拟合退化，无法判断。"}
    slope = (zy * x2_sum - xy * zx) / determinant
    tilt = (xy * z2_sum - zy * zx) / determinant
    v_residual = math.fsum((value - (slope * vz + tilt * vx)) ** 2 for value, vz, vx in zip(centered, z, x))
    checks = [(result["depthPct"] >= 2, "底部深度不足2%。"),
              (result["recoveryPct"] >= 60, "右侧回升未达到左侧回落幅度的60%。"),
              (result["fitPct"] >= 85, "弧形拟合度不足85%。"),
              (result["bottomWidthPct"] >= 25, "底部停留过窄，更接近尖底。"),
              (v_residual > 1e-24 and residual <= v_residual * .85, "走势更接近V形或线性折返，未识别为圆弧。")]
    for passed, reason in checks:
        if not passed:
            return {**result, "reason": reason}
    breakout = prices[-1] > max(prices[:edge])
    return {**result, "status": "breakout" if breakout else "candidate", "matched": True,
            "reason": "弧底候选，末收已高于左侧前缘价格。" if breakout else "弧底候选，尚未高于左侧前缘价格。"}
