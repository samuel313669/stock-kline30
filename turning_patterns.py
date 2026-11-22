"""Price-only turning-shape candidates on one complete current-period window."""
from __future__ import annotations

import math
import statistics

from rounding_bottom import classify_rounding_bottom

ALGORITHM_VERSION = 2
LABELS = {
    "rounding-bottom": "圆弧底", "rounding-top": "圆弧顶",
    "v-bottom": "V形底", "v-top": "倒V形顶",
    "double-bottom": "双底（W底）", "double-top": "双顶（M顶）",
    "triple-bottom": "三重底", "triple-top": "三重顶",
    "head-shoulders-bottom": "头肩底", "head-shoulders-top": "头肩顶",
}


def _turns(values):
    """Confirm reversals by price displacement, without appending a future pivot."""
    threshold = max(.005, (max(values) - min(values)) * .12)
    result, direction, extreme = [], 0, 0
    for index in range(1, len(values)):
        value = values[index]
        if direction == 0:
            if abs(value - values[extreme]) >= threshold:
                direction = 1 if value > values[extreme] else -1
                extreme = index
        elif direction == 1:
            if value > values[extreme]:
                extreme = index
            elif values[extreme] - value >= threshold:
                result.append((extreme, "high"))
                direction, extreme = -1, index
        else:
            if value < values[extreme]:
                extreme = index
            elif value - values[extreme] >= threshold:
                result.append((extreme, "low"))
                direction, extreme = 1, index
    return [(index, kind) for index, kind in result if 0 < index < len(values) - 1]


def _fit(values, nodes, smoothed):
    mean = math.fsum(values) / len(values)
    variance = math.fsum((value - mean) ** 2 for value in values)
    if variance <= 1e-24:
        return 0.
    error = 0.
    for left, right in zip(nodes, nodes[1:]):
        for index in range(left, right):
            expected = smoothed[left] + (smoothed[right] - smoothed[left]) * (index - left) / (right - left)
            error += (values[index] - expected) ** 2
    error += (values[-1] - smoothed[-1]) ** 2
    return max(0., min(100., (1 - error / variance) * 100))


def _angular(values, smoothed, turns):
    """Recognize one, two or three completed troughs and their separating peaks."""
    count = len(values)
    if len(turns) not in (1, 3, 5) or [kind for _, kind in turns] != ["low", "high", "low", "high", "low"][:len(turns)]:
        return None
    positions = [index for index, _ in turns]
    if (positions[0] < .12 * (count - 1) or positions[-1] > .88 * (count - 1)
            or any(b - a < max(2, math.ceil(count * .05)) for a, b in zip(positions, positions[1:]))):
        return None
    lows, highs = positions[::2], positions[1::2]
    edge = max(2, count // 10)
    left, right = statistics.median(smoothed[:edge]), statistics.median(smoothed[-edge:])
    low = min(smoothed[index] for index in lows)
    height = min(left, right) - low
    if height <= 0 or left <= smoothed[lows[0]] or right <= smoothed[lows[-1]]:
        return None
    kind, level, width = None, None, None
    if len(lows) == 1:
        if not .25 <= lows[0] / (count - 1) <= .75:
            return None
        width = sum(value <= low + .2 * height for value in smoothed) / count * 100
        if width >= 25:
            return None
        kind, level = "v", max(values[:edge])
    else:
        if positions[0] > .45 * (count - 1) or positions[-1] < .55 * (count - 1):
            return None
        necks = [smoothed[index] for index in highs]
        depth = min(necks) - low
        if depth <= 0 or max(necks) - min(necks) > .3 * depth:
            return None
        if (any(min(smoothed[highs[i]], smoothed[highs[min(i + 1, len(highs) - 1)]]) - smoothed[at] < .3 * depth
                for i, at in enumerate(lows[:-1])) or min(necks) - smoothed[lows[-1]] < .3 * depth):
            return None
        if len(lows) == 2:
            if lows[1] - lows[0] < .25 * (count - 1) or abs(smoothed[lows[0]] - smoothed[lows[1]]) > .2 * depth:
                return None
            kind, level = "double", max(values[lows[0]:lows[1] + 1])
        else:
            shoulder_difference = abs(smoothed[lows[0]] - smoothed[lows[2]])
            head_depth = min(smoothed[lows[0]], smoothed[lows[2]]) - smoothed[lows[1]]
            if (.3 <= lows[1] / (count - 1) <= .7 and head_depth >= .25 * depth
                    and shoulder_difference <= .2 * depth):
                kind = "head-shoulders"
                level = values[highs[0]] + (values[highs[1]] - values[highs[0]]) * (count - 1 - highs[0]) / (highs[1] - highs[0])
            elif max(smoothed[index] for index in lows) - low <= .2 * depth:
                kind, level = "triple", max(values[lows[0]:lows[-1] + 1])
            else:
                return None
    if level <= smoothed[lows[-1]]:
        return None
    recovery = (right - smoothed[lows[-1]]) / (level - smoothed[lows[-1]]) * 100
    fit = _fit(values, [0, *positions, count - 1], smoothed)
    if recovery < 60 or fit < (85 if kind == "v" else 80):
        return None
    return dict(kind=kind, level=level, fitPct=fit, recoveryPct=recovery,
                height=height, positions=turns, width=width)


def _window_candidates(timeline, prices, bottom=None):
    """Fit one interval ending at the requested cutoff, without changing gates."""
    scale = max(prices)
    prices = [value / scale for value in prices]
    edge = max(2, len(prices) // 10)
    candidates = []

    def candidate(kind, side, fit, recovery, height, level, positions, explanation):
        # Oriented top coordinates are negative; convert the level back before
        # calculating a price percentage. Absolute factor units never reach UI.
        actual_level = level if side == "bottom" else -level
        actual_extreme = min(prices) if side == "bottom" else max(prices)
        amplitude = height / actual_extreme * 100
        if actual_level <= 0 or amplitude < 2:
            return
        direction = 1 if side == "bottom" else -1
        final_turn = direction * prices[positions[-1][0]]
        if level <= final_turn:
            return
        recovery = min(recovery, (direction * prices[-1] - final_turn) / (level - final_turn) * 100)
        if recovery < 60:
            return
        distance = (prices[-1] / actual_level - 1) * 100
        if not all(math.isfinite(value) for value in (fit, amplitude, recovery, distance)):
            return
        broken = distance > 1e-9 if side == "bottom" else distance < -1e-9
        name = f"{kind}-{side}"
        candidates.append(dict(type=name, label=LABELS[name], side=side, stage="breakout" if broken else "candidate",
            startAt=timeline[0], endAt=timeline[-1], points=len(timeline),
            fitPct=fit, amplitudePct=amplitude, recoveryPct=recovery, levelDistancePct=distance,
            keyPoints=[dict(at=timeline[index], role=(role if side == "bottom" else {"low": "high", "high": "low"}[role]))
                       for index, role in positions],
            reason=explanation + "；仅收盘价形态候选，未验证量能及前期趋势。"))

    for side in ("bottom", "top"):
        sign = 1 if side == "bottom" else -1
        values = [sign * value for value in prices]
        smoothed = [values[0], *[statistics.median(values[i - 1:i + 2]) for i in range(1, len(values) - 1)], values[-1]]
        turns = [(min(range(max(1, index - 1), min(len(values) - 1, index + 2)), key=lambda i: values[i] * (1 if role == "low" else -1)), role)
                 for index, role in _turns(smoothed)]
        angular = _angular(values, smoothed, turns)
        if angular:
            explanation = {"v": "单次尖锐折返，左右两臂完整且底／顶停留较窄",
                "double": "两次相近的转折极值，中间有显著反向波动，右侧已恢复",
                "triple": "三次相近的转折极值，两个间隔反向波动清晰，右侧已恢复",
                "head-shoulders": "中间头部突出、两侧肩部相近，按两处反向极值连接颈线"}[angular["kind"]]
            candidate(angular["kind"], side, angular["fitPct"], angular["recoveryPct"], angular["height"], angular["level"], angular["positions"], explanation)
        if len(timeline) < 20:
            continue
        if side == "bottom":
            arc = bottom if bottom is not None else classify_rounding_bottom(timeline, dict(zip(timeline, prices)), len(timeline))
        else:
            reflection = max(prices) + min(prices)
            arc = classify_rounding_bottom(timeline, {at: reflection - value for at, value in zip(timeline, prices)}, len(timeline))
        if arc["matched"]:
            position = prices.index(min(prices) if side == "bottom" else max(prices))
            rim = min(statistics.median(values[:edge]), statistics.median(values[-edge:]))
            candidate("rounding", side, arc["fitPct"], arc["recoveryPct"], rim - min(values), max(values[:edge]),
                [(position, "low")], "二次曲线向底／顶侧弯曲、转折区宽缓，且明显优于V形拟合")
    return candidates


def classify_turning_pattern(timeline, closes, window=None, rounding_bottom=None):
    """Treat N as a lookback limit, searching recent complete suffix patterns.

    Require the entire requested history to be valid before searching; every
    tested interval ends at the same last bar. A shorter fit is never an excuse
    to bridge missing prices, use future data, or lower the quality thresholds.
    """
    bottom = rounding_bottom if rounding_bottom is not None else classify_rounding_bottom(timeline, closes, window)
    result = {name: bottom[name] for name in ("window", "points", "validPoints", "startAt", "endAt")}
    result.update(algorithmVersion=ALGORITHM_VERSION, status="unavailable", matched=False,
                  type=None, side=None, patterns=[], reason=bottom["reason"])
    if bottom["status"] == "unavailable":
        return result
    prices = [closes[at] for at in timeline]
    lengths = sorted({max(12, math.ceil(len(timeline) * fraction)) for fraction in (1., .9, .8, .7, .6)}, reverse=True)
    by_type = {}
    for length in lengths:
        for pattern in _window_candidates(timeline[-length:], prices[-length:], bottom if length == len(timeline) else None):
            # Prefer the longest supporting interval for a type. This keeps an
            # already valid broad structure stable instead of maximizing R².
            by_type.setdefault(pattern["type"], pattern)
    candidates = list(by_type.values())
    # Structural specificity resolves overlaps; fit is descriptive, not odds.
    priority = {"head-shoulders": 0, "triple": 1, "double": 2, "rounding": 3, "v": 4}
    candidates.sort(key=lambda row: (priority[row["type"].rsplit("-", 1)[0]], -row["fitPct"], row["type"]))
    if not candidates:
        return {**result, "status": "none", "reason": f"回看{result['window']}根内，未找到同时满足幅度≥2%、拟合度和右侧恢复≥60%的近期完整形态。"}
    primary = candidates[0]
    return {**result, "status": primary["stage"], "matched": True, "type": primary["type"], "side": primary["side"],
            "patterns": candidates, "reason": primary["reason"]}
