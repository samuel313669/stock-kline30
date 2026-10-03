"""Bounded asynchronous search over index trigger thresholds, using historical returns."""
from collections import OrderedDict
import copy
import datetime as dt
from fractions import Fraction
import itertools
import math
import threading
import uuid

from board_indices import daily_signals, thresholds_from
from market_data import DataError
from market_stats import StatsNotReady

KEYS = ("up", "down", "amplitude")
HORIZONS = (1, 3, 6, 10)
DEFAULT_RANGES = {"up": {"min": .5, "max": 5, "step": .5},
                  "down": {"min": .5, "max": 5, "step": .5},
                  "amplitude": {"min": 1, "max": 8, "step": .5}}
LIMIT = 50000


def search_settings(payload):
    if payload.get("validation", "none") not in ("none", "holdout70"):
        raise DataError("验证方式须为 none 或 holdout70。")
    ranges = payload.get("ranges", DEFAULT_RANGES)
    if not isinstance(ranges, dict) or set(ranges) != set(KEYS):
        raise DataError("请设置上涨、下跌和振幅的搜索范围。")
    specs, total = {}, 1
    for key in KEYS:
        spec = ranges[key]
        if not isinstance(spec, dict) or set(spec) != {"min", "max", "step"}:
            raise DataError("搜索范围须包含 min、max、step。")
        for value in spec.values():
            try:
                valid = type(value) in (int, float) and math.isfinite(value) and value >= 0
            except OverflowError:
                valid = False
            if not valid:
                raise DataError("搜索范围须为非负有限数值。")
        low, high, step = (Fraction(str(spec[k])) for k in ("min", "max", "step"))
        if step <= 0 or low > high:
            raise DataError("搜索步长必须大于0，最小值不能大于最大值。")
        count = (high - low) // step + 1
        total *= count + 1  # Each condition may also be disabled.
        if total - 1 > LIMIT:
            raise DataError("搜索组合超过50,000组，请扩大步长或缩小范围。")
        specs[key] = (low, step, count)
    horizon, minimum = payload.get("horizon", 6), payload.get("minSamples", 5)
    if type(horizon) is not int or horizon not in HORIZONS:
        raise DataError("评估周期须为1、3、6或10个交易日。")
    if type(minimum) is not int or not 1 <= minimum <= 366:
        raise DataError("最少有效样本须为1至366的整数。")
    grid = {key: [None, *(low + step * i for i in range(count))]
            for key, (low, step, count) in specs.items()}
    return grid, total - 1, horizon, minimum


def parameter_order(values):
    return (sum(v is not None for v in values), *(v if v is not None else Fraction(-1) for v in values))


def percentile(values, fraction):
    if not values:
        return None
    ordered = sorted(values)
    position = (len(ordered) - 1) * fraction
    low = math.floor(position)
    high = math.ceil(position)
    return ordered[low] + (ordered[high] - ordered[low]) * (position - low)


def compute_search(boards, rows, context, payload, cutoff, progress=lambda *args: None):
    grid, total, horizon, minimum = search_settings(payload)
    days, signals, issues = daily_signals(rows, context["dates"], context["start"], context["end"])
    validation = payload.get("validation", "none")
    if validation == "holdout70" and len(days) < 2:
        raise DataError("70%/30%验证至少需要2个共同交易日。")
    split = max(1, min(len(days) - 1, math.floor(len(days) * .7))) if validation == "holdout70" else len(days)
    training_end = days[split - 1]
    dates = list(signals)
    following = {day: boards.following_metrics(rows, context["dates"], day, cutoff) for day in dates}
    training = ({day: boards.following_metrics(rows, context["dates"], day, training_end) for day in dates if day <= training_end}
                if validation == "holdout70" else following)
    checking = ({day: boards.following_metrics(rows, context["dates"], day, days[-1]) for day in dates if day > training_end}
                if validation == "holdout70" else {})
    masks = {key: {value: sum(1 << i for i, day in enumerate(dates)
                             if value is not None and signals[day][key] > value)
                   for value in grid[key]} for key in KEYS}
    training_mask = sum(1 << i for i, day in enumerate(dates) if day <= training_end)
    def mask_for(values):
        mask = 0
        for key, value in zip(KEYS, values):
            if value not in masks[key]:
                masks[key][value] = sum(1 << i for i, day in enumerate(dates)
                                        if value is not None and signals[day][key] > value)
            mask |= masks[key][value]
        return mask
    representatives = {}
    for processed, values in enumerate(itertools.product(*(grid[key] for key in KEYS))):
        if all(value is None for value in values):
            continue
        mask = masks["up"][values[0]] | masks["down"][values[1]] | masks["amplitude"][values[2]]
        identity = mask & training_mask
        old = representatives.get(identity)
        if old is None or parameter_order(values) < parameter_order(old):
            representatives[identity] = values
        if processed % 100 == 0:
            progress(processed, total, "搜索阈值组合")
    progress(total, total, "评估不同触发日期")

    def metrics_for(triggered, observations, distribution=False):
        metrics = {}
        for index, h in enumerate(HORIZONS):
            included = [day for day in triggered if day in observations]
            values = [observations[day][index]["indexStats"]["periodReturn"] for day in included]
            valid = [value for value in values if value is not None]
            boundary = sum(observations[day][index]["indexStats"]["periodReturn"] is None
                           and following[day][index]["complete"]
                           and observations[day][index]["observedDays"] < h for day in included)
            unfinished = sum(observations[day][index]["indexStats"]["periodReturn"] is None
                             and not following[day][index]["complete"] for day in included)
            metric = {"count": len(valid), "excluded": len(values) - len(valid),
                      "excludedReasons": {"boundary": boundary, "unfinished": unfinished,
                                          "missing": len(values) - len(valid) - boundary - unfinished},
                      "avgReturn": math.fsum(valid) / len(valid) if valid else None,
                      "upRate": sum(value > 0 for value in valid) / len(valid) * 100 if valid else None}
            if distribution:
                metric.update(medianReturn=percentile(valid, .5), p10Return=percentile(valid, .1),
                              p90Return=percentile(valid, .9), worstReturn=min(valid) if valid else None)
            metrics[str(h)] = metric
        return metrics

    def evaluate(values, details=False):
        mask = mask_for(values)
        triggered = [day for i, day in enumerate(dates) if mask & (1 << i)]
        metrics = metrics_for(triggered, training, details)
        chosen = metrics[str(horizon)]
        return {"thresholds": {key: float(value) if value is not None else None for key, value in zip(KEYS, values)},
                "triggerDates": triggered, "triggerCount": len(triggered),
                "segmentCount": len(triggered) + int(not triggered or triggered[-1] != days[-1]),
                "metrics": metrics, "score": chosen["avgReturn"], "eligible": chosen["count"] >= minimum,
                **({"trainingTriggerDates": [day for day in triggered if day in training],
                    "validationTriggerDates": [day for day in triggered if day in checking],
                    "validationMetrics": metrics_for(triggered, checking, details)} if validation == "holdout70" else {})}

    def rank(pair):
        row, values = pair
        metric = row["metrics"][str(horizon)]
        return (-row["score"], -metric["count"], -metric["upRate"], parameter_order(values))
    top, eligible = [], 0
    for i, values in enumerate(representatives.values()):
        if i % 100 == 0:
            progress(i, len(representatives), "评估不同触发日期")
        row = evaluate(values)
        if row["eligible"]:
            eligible += 1
            top.append((row, values))
            top.sort(key=rank)
            del top[20:]

    def details(values):
        row = evaluate(values, True)
        scores = []
        for index, key in enumerate(KEYS):
            if values[index] is None:
                continue
            step = Fraction(str(payload.get("ranges", DEFAULT_RANGES)[key]["step"]))
            low = Fraction(str(payload.get("ranges", DEFAULT_RANGES)[key]["min"]))
            high = Fraction(str(payload.get("ranges", DEFAULT_RANGES)[key]["max"]))
            for delta in (-step, step):
                neighbor = list(values)
                neighbor[index] += delta
                if low <= neighbor[index] <= high:
                    scored = evaluate(tuple(neighbor))
                    if scored["eligible"]:
                        scores.append(scored["score"])
        row["stability"] = {"count": len(scores), "minScore": min(scores) if scores else None,
                            "maxScore": max(scores) if scores else None}
        return row
    baseline = None
    if payload.get("thresholds") and any(value is not None for value in payload["thresholds"].values()):
        current = thresholds_from(payload)
        baseline = details(tuple(current[key] for key in KEYS))
    progress(len(representatives), len(representatives), "评估完成")
    return {"candidates": [details(values) for _, values in top], "baseline": baseline, "combinations": total,
            "uniqueTriggers": len(representatives), "eligibleCombinations": eligible,
            "horizon": horizon, "minSamples": minimum, "issues": issues,
            "start": context["start"], "end": context["end"], "actualStart": days[0], "actualEnd": days[-1],
            "validation": validation,
            "trainingRange": {"start": days[0], "end": training_end},
            "validationRange": {"start": days[split], "end": days[-1]} if validation == "holdout70" else None,
            "notice": None if top else f"没有达到{minimum}次有效触发样本的组合，请扩大日期范围或调整搜索条件。"}


class SearchCancelled(Exception):
    pass


class SegmentSearch:
    def __init__(self, boards, market):
        self.boards, self.market = boards, market
        self.lock = threading.RLock()
        self.jobs = OrderedDict()

    def start(self, payload):
        _, total, _, _ = search_settings(payload)
        current = payload.get("thresholds")
        if current is not None:
            if not isinstance(current, dict) or set(current) - set(KEYS):
                raise DataError("当前参数格式无效。")
            if any(v is not None for v in current.values()):
                thresholds_from(payload)
        context = self.market.segment_context(payload)
        board, rows = self.boards.daily(payload.get("boardId"))
        # Validate coverage before creating a job.
        days, _, _ = daily_signals(rows, context["dates"], context["start"], context["end"])
        if payload.get("validation") == "holdout70" and len(days) < 2:
            raise DataError("70%/30%验证至少需要2个共同交易日。")
        as_of = self.market.clock()
        cutoff = (as_of.date() - dt.timedelta(days=as_of.hour < 15)).isoformat()
        with self.lock:
            for job in self.jobs.values():
                if job["status"] == "running":
                    job["status"] = "cancelled"
            job = {"id": uuid.uuid4().hex, "status": "running", "processed": 0, "total": total,
                   "phase": "准备搜索", "version": context["version"], "board": board,
                   "boardSignature": board["dailySignature"], "startedAt": as_of.isoformat()}
            self.jobs[job["id"]] = job
            while len(self.jobs) > 8:
                self.jobs.popitem(last=False)
            threading.Thread(target=self._run, args=(job["id"], rows, context, copy.deepcopy(payload), cutoff),
                             daemon=True, name="segment-parameter-search").start()
            return copy.deepcopy(job)

    def _current(self, job):
        with self.market.lock:
            snapshot = self.market.snapshot
            if not snapshot or snapshot["version"] != job["version"] or snapshot["year"] != self.market.clock().year:
                raise StatsNotReady("行情版本已变化，请重新寻找参数。")
        board, _ = self.boards.daily(job["board"]["id"])
        if board["dailySignature"] != job["boardSignature"]:
            raise StatsNotReady("指数日线已变化，请重新寻找参数。")

    def _run(self, identity, rows, context, payload, cutoff):
        def progress(processed, total, phase):
            with self.lock:
                job = self.jobs.get(identity)
                if not job or job["status"] != "running":
                    raise SearchCancelled()
                job.update(processed=processed, total=total, phase=phase)
            with self.market.lock:
                if not self.market.snapshot or self.market.snapshot["version"] != context["version"]:
                    raise StatsNotReady("行情版本已变化，请重新寻找参数。")
        try:
            result = compute_search(self.boards, rows, context, payload, cutoff, progress)
            with self.lock:
                job = copy.deepcopy(self.jobs.get(identity))
            if not job or job["status"] != "running":
                return
            self._current(job)
            with self.lock:
                if self.jobs.get(identity, {}).get("status") == "running":
                    self.jobs[identity].update(status="complete", result=result)
        except SearchCancelled:
            pass
        except Exception as exc:
            with self.lock:
                if self.jobs.get(identity, {}).get("status") == "running":
                    self.jobs[identity].update(status="stale" if isinstance(exc, StatsNotReady) else "error",
                                              error=str(exc) if isinstance(exc, DataError) else "参数搜索失败，请重试。")

    def status(self, identity):
        with self.lock:
            job = copy.deepcopy(self.jobs[identity])
        if job["status"] in ("running", "complete"):
            try:
                self._current(job)
            except (DataError, OSError) as exc:
                with self.lock:
                    stored = self.jobs.get(identity)
                    if stored and stored["status"] in ("running", "complete"):
                        stored.update(status="stale", error=str(exc), result=None)
                    job = copy.deepcopy(stored or job)
        return job

    def cancel(self, identity):
        with self.lock:
            job = self.jobs[identity]
            if job["status"] == "running":
                job["status"] = "cancelled"
            return copy.deepcopy(job)
