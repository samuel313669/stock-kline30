"""Breadth of the explicitly selected stock list over loaded chart history."""
from collections import OrderedDict
from contextlib import closing
from decimal import Decimal
from bisect import bisect_left, bisect_right
import math
import base64
import copy
import datetime as dt
import threading
import uuid

import numpy as np

from factor_policy import next_update
from factor_cache import historical_factor_fingerprints
from comparison_filter import daily_records
from industry_breadth import IndustryBreadth, period_key, positive
from market_data import CHART_PERIODS, DataError, read_minute_bars, valid_factor
from market_stats import StatsNotReady
from runtime_support import file_fingerprints, redact
from stock_comparison import StockComparison

ALGORITHM_VERSION = 7
# Factor dependency bookkeeping does not change cached raw price observations.
SOURCE_VERSION = 2

PRICE_KINDS = {"change", "amplitude", "threshold"}


def price_chart_rows(rows, config):
    """Use complete chart candles for endpoints, five-minute bars for ranges."""
    period = config.get("basePeriod", config["period"])
    if not period.isdigit() or period == "5":
        return rows
    size = int(period) // 5
    groups = OrderedDict()
    for row in rows:
        hour, minute = map(int, row[1].split(":"))
        slot = hour * 60 + minute
        offset = (slot - 570) // 5 if slot <= 690 else 24 + (slot - 780) // 5
        groups.setdefault((row[0], (offset - 1) // size), []).append((offset, row))
    return [group[-1][1] for group in groups.values()
            if len(group) == size and group[-1][0] % size == 0
            and [offset for offset, _ in group] == list(range(group[-1][0] - size + 1, group[-1][0] + 1))]


class PriceRanges:
    """Adjusted endpoints and range extrema; each interval costs O(log history)."""
    def __init__(self, rows, factors, adjust, calendar, minute=False):
        self.times = [row[0] + " " + row[1] for row in rows]
        self.closes, self.bad = {}, [0]
        self.days = calendar
        self.minute = minute
        self.size = 1 << max(0, (len(rows) - 1).bit_length())
        self.high = [None] * (2 * self.size)
        self.low = [None] * (2 * self.size)
        for i, row in enumerate(rows):
            factor = 1 if adjust == "none" else factors.get(row[0])
            valid = valid_factor(row[0], factor)
            scale = Decimal(str(factor)) if valid else None
            self.closes[self.times[i]] = Decimal(str(row[5])) * scale if valid and positive(row[5]) else None
            complete = valid and positive(row[3]) and positive(row[4]) and row[3] >= row[4]
            self.bad.append(self.bad[-1] + (not complete))
            if complete:
                self.high[self.size + i] = Decimal(str(row[3])) * scale
                self.low[self.size + i] = Decimal(str(row[4])) * scale
        for i in range(self.size - 1, 0, -1):
            self.high[i] = max((v for v in self.high[2*i:2*i+2] if v is not None), default=None)
            self.low[i] = min((v for v in self.low[2*i:2*i+2] if v is not None), default=None)

    def ordinal(self, at):
        day, time = at[:10], at[11:]
        i = bisect_left(self.days, day)
        if i == len(self.days) or self.days[i] != day:
            return None
        if not self.minute:
            return i
        hour, minute = map(int, time.split(":"))
        slot = hour * 60 + minute
        if 575 <= slot <= 690 and slot % 5 == 0:
            return i * 48 + (slot - 570) // 5
        if 785 <= slot <= 900 and slot % 5 == 0:
            return i * 48 + 24 + (slot - 780) // 5
        return None

    def amplitude(self, before, after, base):
        if before == after:
            return Decimal(0)
        left, right = bisect_right(self.times, before), bisect_right(self.times, after)
        first, last = self.ordinal(before), self.ordinal(after)
        if (first is None or last is None or right - left != last - first
                or right == left or self.bad[right] != self.bad[left]):
            return None
        low, high = None, None
        left += self.size
        right += self.size
        while left < right:
            for node in ([left] if left & 1 else []) + ([right - 1] if right & 1 else []):
                if self.high[node] is not None:
                    high = max(high, self.high[node]) if high is not None else self.high[node]
                    low = min(low, self.low[node]) if low is not None else self.low[node]
            left = (left + (left & 1)) // 2
            right = (right - (right & 1)) // 2
        return (high - low) * 100 / base if high is not None else None


def observations(rows, factors, config):
    """Only observed endpoints have a price; an absent factor never becomes 1."""
    period = config.get("basePeriod", config["period"])
    groups = OrderedDict()
    for row in rows:
        key = period_key(row[0], row[1], period)
        factor = 1 if config["adjust"] == "none" else factors.get(row[0])
        prices = {field: Decimal(str(row[column])) * Decimal(str(factor))
                  if positive(row[column]) and valid_factor(row[0], factor) else None
                  for field, column in (("o", 2), ("h", 3), ("l", 4), ("c", 5))}
        previous = groups.get(key)
        if previous:
            prices["o"] = previous["o"]
            for field, extreme in (("h", max), ("l", min)):
                prices[field] = extreme(previous[field], prices[field]) if previous[field] is not None and prices[field] is not None else None
        groups[key] = {"at": row[0] + " " + row[1], **prices}
    if config["period"] == "cycle":
        by_at = {value["at"]: value for value in groups.values()}
        result = {}
        for interval in config["cycleRanges"]:
            if not config["start"] <= interval["end"] <= config["end"]:
                continue
            observed = [by_at.get(at, {}) for at in interval["sourceTimes"]]
            complete = bool(observed) and all(value.get("c") is not None for value in observed)
            result[interval["end"]] = {"at": interval["end"],
                "o": by_at.get(interval["start"], {}).get("o"),
                "c": by_at.get(interval["end"], {}).get("c"), "complete": complete}
            for field, extreme in (("h", max), ("l", min)):
                result[interval["end"]][field] = extreme(value[field] for value in observed) if complete and all(value.get(field) is not None for value in observed) else None
        return result
    start = period_key(config["start"][:10], config["start"][11:], period)
    end = period_key(config["end"][:10], config["end"][11:], period)
    return {key: {**value, "complete": value["c"] is not None} for key, value in groups.items() if start <= key <= end}


class ListBreadth(IndustryBreadth):
    # Reuse price/file tracking and Beijing-time expiry, with compact database
    # revisions instead of repeatedly scanning every historical factor value.
    def _context(self, config):
        from indicator_stats import digest
        owner = self.owner
        if config["period"] == "cycle":
            from cycle_periods import resolve
            resolve(owner.provider, config["cycleContext"], config["adjust"], boards=owner.boards_reader(), clock=owner.clock())
        from search_utils import without_search_pinyin
        catalog = {stock["key"]: without_search_pinyin(stock) for stock in owner.provider.catalog()["stocks"]}
        if any(key not in catalog for key in config["codes"]):
            raise DataError("当前列表包含已不存在的股票，请刷新列表。")
        stocks = {key: catalog[key] for key in config["codes"]}
        period = config.get("basePeriod", config["period"])
        paths = [owner._source_path(stock, frame) for stock in stocks.values()
                 for frame in ({period, "day"} if config["kind"] in {"baseline", *PRICE_KINDS} else {period})]
        if config["kind"] in PRICE_KINDS:
            comparison = StockComparison(owner.provider, clock=owner.clock, boards=owner.boards_reader())
            reference = comparison._catalog([config["reference"]]).get(config["reference"])
            if not reference:
                raise DataError("列表统计日历参考对象不存在。")
            reference = without_search_pinyin(reference)
            ref_path = comparison.boards.synthetic_reader().calendar()[2] if reference.get("synthetic") else comparison._path(reference)
            paths.extend([owner.provider.home / "vipdoc/sh/lday/sh000001.day", ref_path])
        prices = file_fingerprints(str(path) for path in paths)
        factors = owner._factor_files(stocks, owner.clock().year, config["adjust"])
        directory = getattr(owner.provider, "cache_dir", None)
        if directory and config["adjust"] != "none":
            factors.update(historical_factor_fingerprints(directory, (stock["code"] for stock in stocks.values())))
        return {"codes": list(stocks), "catalog": digest([stocks, reference] if config["kind"] in PRICE_KINDS else stocks)}, stocks, prices, factors

    def _signature(self, snapshot, stocks, prices, factors, clock, db, values=None):
        from indicator_stats import digest
        files = {**factors, **self.owner._factor_files(stocks, clock.year, snapshot["config"]["adjust"], snapshot["factorDays"])}
        codes = sorted(stock["code"] for stock in stocks.values()) if snapshot["config"]["adjust"] != "none" else []
        revisions = dict.fromkeys(codes, 0)
        if codes:
            revisions.update((code, revision) for code, revision in db.execute("SELECT code,revision FROM factor_revisions") if code in revisions)
        return digest([self._source_signature(prices, files, clock, snapshot["config"]["adjust"]), revisions])

    def _reusable(self, snapshot, scope, stocks, prices, factors, clock, db):
        return (snapshot and snapshot["result"].get("algorithmVersion") == ALGORITHM_VERSION
                and snapshot.get("scope") == scope and not self.owner._due(snapshot)
                and snapshot["signature"] == self._signature(snapshot, stocks, prices, factors, clock, db))

    def start(self, payload):
        from indicator_stats import digest, unpacked
        owner, clock = self.owner, self.owner.clock()
        period, adjustment, kind = payload.get("period", "day"), payload.get("adjust", "qfq"), payload.get("kind")
        if not isinstance(period, str) or period not in CHART_PERIODS | {"cycle"} or adjustment not in ("none", "qfq", "hfq") or not isinstance(kind, str) or kind not in {"baseline", "macd", *PRICE_KINDS}:
            raise DataError("列表统计类型、K线周期或复权方式无效。")
        codes, refresh = payload.get("codes"), payload.get("refresh", False)
        if (not isinstance(codes, list) or any(not isinstance(code, str) for code in codes)
                or type(refresh) is not bool):
            raise DataError("列表统计须提交股票代码数组及有效刷新标志。")
        config = {"kind": kind, "period": period, "adjust": adjustment, "codes": sorted(set(codes))}
        try:
            for field in ("start", "end"):
                value = dt.datetime.strptime(payload[field], "%Y-%m-%d %H:%M")
                if value.strftime("%Y-%m-%d %H:%M") != payload[field] or value.replace(tzinfo=clock.tzinfo) > clock:
                    raise ValueError()
                config[field] = payload[field]
            if config["start"] > config["end"]:
                raise ValueError()
        except (KeyError, TypeError, ValueError):
            raise DataError("列表统计须提供有效的已加载历史起止时间，且不能晚于当前北京时间。") from None
        timeline = payload.get("timeline", [])
        if not isinstance(timeline, list) or len(timeline) > 20000:
            raise DataError("列表统计参考时间轴无效。")
        try:
            if (any(not isinstance(at, str) or dt.datetime.strptime(at, "%Y-%m-%d %H:%M").strftime("%Y-%m-%d %H:%M") != at
                    or not config["start"] <= at <= config["end"] for at in timeline) or timeline != sorted(set(timeline))):
                raise ValueError()
        except (TypeError, ValueError):
            raise DataError("列表统计参考时间轴须为历史范围内递增的完整时间戳。") from None
        config["timeline"] = timeline
        if kind in PRICE_KINDS:
            mode, windows, threshold = payload.get("comparisonMode", "relative"), payload.get("windows", [1, 3, 6, 10, 20]), payload.get("threshold", 0)
            if mode not in ("relative", "fixed") or not isinstance(windows, list) or not 1 <= len(windows) <= 8 or any(type(n) is not int or not 1 <= n <= 3840 for n in windows) or len(set(windows)) != len(windows):
                raise DataError("列表统计比较模式无效；须选择1—8个不同的1—3840交易日窗口。")
            if kind == "threshold":
                metric, thresholds = payload.get("metric"), payload.get("thresholds")
                if metric not in ("change", "amplitude"):
                    raise DataError("列表阈值占比指标须为涨跌幅或振幅。")
                if (not isinstance(thresholds, dict) or set(thresholds) != {"greater", "less"}
                        or any(type(n) not in (int, float) or not math.isfinite(n) for n in thresholds.values())):
                    raise DataError("列表阈值占比的大于、小于阈值须为有限数，单位为%。")
                if metric == "amplitude" and any(n < 0 for n in thresholds.values()):
                    raise DataError("振幅的大于、小于阈值须为非负有限数，单位为%。")
                config.update(metric=metric, thresholds={key: thresholds[key] for key in ("greater", "less")})
            elif type(threshold) not in (int, float) or not math.isfinite(threshold) or threshold < 0:
                raise DataError("列表统计阈值须为非负有限数，单位为%。")
            reference = payload.get("reference")
            if not StockComparison._valid_key(reference):
                raise DataError("列表统计须提供有效的日历参考对象。")
            config.update(comparisonMode=mode, windows=sorted(windows) if mode == "relative" else [], reference=reference)
            if kind != "threshold":
                config["threshold"] = threshold
        if kind == "baseline" or kind in PRICE_KINDS and config["comparisonMode"] == "fixed":
            date = payload.get("baselineDate")
            try:
                if (not isinstance(date, str) or dt.date.fromisoformat(date).isoformat() != date
                        or date + " 15:00" > clock.strftime("%Y-%m-%d %H:%M")):
                    raise ValueError()
            except ValueError:
                raise DataError("基准日期须为已收盘的有效日期（YYYY-MM-DD），不能晚于当前北京时间。") from None
            config["baselineDate"] = date
        elif kind == "macd":
            parameters = payload.get("parameters", {})
            if not isinstance(parameters, dict) or set(parameters) - {"dailyParameters", "periodOverrides", "priceSources"}:
                raise DataError("列表MACD参数无效。")
            try:
                description = owner._describe(parameters, period, [5])
            except (ValueError, OverflowError):
                raise DataError("列表MACD参数须为有限有效数值。") from None
            config["macd"] = description["parameters"]["macd"]
            # Supply resolved parameters to the same headless chart formula.
            config["parameters"] = ({"dailyParameters": {"macd": config["macd"]}} if period == "day"
                                    else {"periodOverrides": {period: {"macd": config["macd"]}}})
            if "priceSources" in parameters:
                config["parameters"]["priceSources"] = description["priceSources"]
        if period == "cycle":
            from cycle_periods import resolve
            _, ranges, context = resolve(owner.provider, payload.get("cycleContext"), adjustment, boards=owner.boards_reader(), clock=clock)
            config.update(cycleContext=context, cycleRanges=ranges, basePeriod=context["basePeriod"])
        scope, stocks, prices, factors = self._context(config)
        identity = digest([str(owner.provider.home.resolve()), config, scope, ALGORITHM_VERSION, owner.formula_version])
        signature = self._source_signature(prices, factors, clock, adjustment)
        with owner.lock:
            old = owner.jobs.get(owner.latest.get(identity))
            if old and old["status"] in ("queued", "running") and old.get("sourceSignature") == signature:
                return owner.status(old["id"])
            snapshot = self.snapshots.get(old["id"]) if old and old["status"] == "complete" else None
        with closing(owner._connect()) as db:
            db.executescript("""
                CREATE TABLE IF NOT EXISTS list_breadth (identity TEXT PRIMARY KEY, signature TEXT, payload BLOB);
                CREATE TABLE IF NOT EXISTS list_breadth_sources (id TEXT PRIMARY KEY, payload BLOB);
            """)
            if not refresh and self._reusable(snapshot, scope, stocks, prices, factors, clock, db):
                with owner.lock:
                    if owner.latest.get(identity) == old["id"]:
                        return owner._cached_status(old["id"])
            cached = None if refresh else db.execute("SELECT payload FROM list_breadth WHERE identity=?", (identity,)).fetchone()
            restored = unpacked(cached[0]) if cached else None
            if not self._reusable(restored, scope, stocks, prices, factors, clock, db):
                restored = None
        with owner.lock:
            old = owner.jobs.get(owner.latest.get(identity))
            if old and old["status"] in ("queued", "running") and old.get("sourceSignature") == signature:
                return owner.status(old["id"])
            job_id = uuid.uuid4().hex
            owner.jobs[job_id] = {"id": job_id, "status": "queued", "phase": "等待列表统计", "processed": 0,
                "total": len(stocks), "cached": 0, "success": 0, "excluded": 0, "warnings": [], "period": period,
                "adjust": adjustment, "startedAt": clock.isoformat(), "identity": identity, "spec": identity,
                "consumer": "list-breadth", "sourceSignature": signature}
            owner.latest[identity] = job_id
        if restored:
            self._complete(job_id, restored, cache_hit=True)
        else:
            worker = threading.Thread(target=self._build, args=(job_id, config, scope, stocks, prices, clock, refresh), daemon=True)
            with owner.lock:
                owner.workers = [thread for thread in owner.workers if thread.is_alive()]
                owner.workers.append(worker)
            worker.start()
        return owner.status(job_id)

    def _complete(self, job_id, snapshot, cache_hit=False):
        owner = self.owner
        with owner.lock:
            owner._check(job_id)
            self.snapshots[job_id] = snapshot
            while len(self.snapshots) > 16:
                self.snapshots.popitem(last=False)
            result = snapshot["result"]
            owner._progress(job_id, status="complete", phase="列表统计完成", version=job_id,
                processed=owner.jobs[job_id]["total"], success=result["coverage"]["success"],
                excluded=owner.jobs[job_id]["total"] - result["coverage"]["success"], cacheHit=cache_hit,
                cached=owner.jobs[job_id]["total"] if cache_hit else 0)

    def _source(self, db, stock, config, clock, refresh=False, baseline=False):
        from indicator_stats import digest, packed, unpacked
        period = "day" if baseline else config.get("basePeriod", config["period"])
        start = config["baselineDate"] + " 15:00" if baseline else config["start"]
        end = start if baseline else config["end"]
        since = dt.date.fromisoformat(start[:10])
        if not baseline and config["period"] == "cycle":
            since = dt.date.fromisoformat(next((row["start"][:10] for row in config["cycleRanges"] if row["end"] >= start), start[:10]))
        if period == "week":
            since -= dt.timedelta(days=since.weekday())
        elif period == "month":
            since = since.replace(day=1)
        path = self.owner._source_path(stock, period)
        fingerprint = file_fingerprints([str(path)])
        partial_daily = config["kind"] in PRICE_KINDS and not period.isdigit()
        cutoff = min(clock, dt.datetime.fromisoformat(end).replace(tzinfo=clock.tzinfo))
        closed_day = (clock.date() - dt.timedelta(days=clock.hour < 15)).isoformat()
        source_id = digest([str(path), fingerprint, period, start, end, since.isoformat(),
                            cutoff.isoformat(), closed_day, SOURCE_VERSION + int(partial_daily)])
        cached = None if refresh else db.execute("SELECT payload FROM list_breadth_sources WHERE id=?", (source_id,)).fetchone()
        if cached:
            return source_id, unpacked(cached[0])
        try:
            reason = ""
            if period.isdigit():
                rows, _ = read_minute_bars(path, None, cutoff, minutes=int(period), start_date=since)
                rows = [row for row in rows if row[0] + " " + row[1] <= end]
            else:
                if partial_daily:
                    last = min(clock.date() - dt.timedelta(days=clock.hour < 15), dt.date.fromisoformat(end[:10]))
                    daily, invalid = daily_records(path, since, last)
                    daily = [row for date, row in daily.items() if date >= since.isoformat() and row is not None]
                    count = sum(date >= since.isoformat() for date in invalid)
                    if count:
                        reason = f"区间内有{count}个异常日线价格记录，仅剔除受影响的统计样本。"
                else:
                    daily = StockComparison._recent_days(path, clock, 0, start=since.isoformat(), end_date=end[:10])
                rows = [[row["date"], "15:00", *[row[field] / 100 for field in ("open", "high", "low", "close")], row["volume"]] for row in daily]
            raw = {"rows": rows, "reason": reason or ("" if rows else "基准日无日线行情。" if baseline else "已加载范围内没有行情。")}
        except (OSError, DataError) as exc:
            raw = {"rows": [], "reason": redact(str(exc))}
        if fingerprint != file_fingerprints([str(path)]):
            raise DataError("列表行情在读取期间更新，请刷新重试。")
        with db:
            db.execute("INSERT OR REPLACE INTO list_breadth_sources VALUES (?,?)", (source_id, packed(raw)))
        return source_id, raw

    def _build(self, job_id, config, scope, stocks, prices, clock, refresh):
        if config["kind"] in PRICE_KINDS:
            return self._build_price(job_id, config, scope, stocks, prices, clock, refresh)
        from indicator_stats import Cancelled, packed, unpacked
        owner, process = self.owner, None
        try:
            with owner.build_lock, closing(owner._connect()) as db:
                owner._check(job_id)
                owner._progress(job_id, status="running", phase="读取当前列表行情")
                entries, issues, times = {}, [], {}
                for at in config["timeline"]:
                    key = at if config["period"] == "cycle" else period_key(at[:10], at[11:], config["period"])
                    times[key] = at
                for index, (key, stock) in enumerate(stocks.items()):
                    owner._check(job_id)
                    source, raw = self._source(db, stock, config, clock, refresh)
                    dates = {row[0] for row in raw["rows"]}
                    entry = {"source": source, "dates": dates}
                    if config["kind"] == "baseline":
                        baseline_source, baseline = self._source(db, stock, config, clock, refresh, baseline=True)
                        entry["baselineSource"] = baseline_source
                        dates.update(row[0] for row in baseline["rows"])
                    entries[key] = entry
                    for point, value in observations(raw["rows"], {}, {**config, "adjust": "none"}).items():
                        times.setdefault(point, value["at"])
                    if raw["reason"]:
                        issues.append({"key": key, "name": stock["name"], "reason": raw["reason"]})
                    owner._progress(job_id, processed=index + 1)
                owner._sync_factors(db, job_id, entries, stocks, config, clock)
                _, _, _, factor_files = self._context(config)
                snapshot = {"config": config, "scope": scope, "at": config["end"], "recheckAt": None,
                    "factorDays": sorted({date for entry in entries.values() for date in entry["dates"]}) if config["adjust"] != "none" else [],
                    "factorRecheckAt": next_update(clock).strftime("%Y-%m-%d %H:%M") if config["adjust"] != "none" else None}
                signature = self._signature(snapshot, stocks, prices, factor_files, clock, db)
                points = sorted(times)
                positions = {point: i for i, point in enumerate(points)}
                counts = np.zeros((len(points), 3), dtype=np.uint32)
                success = 0
                owner._progress(job_id, phase="计算基准涨跌数量" if config["kind"] == "baseline" else "计算MACD多空数量", processed=0)
                for index, (key, entry) in enumerate(entries.items()):
                    owner._check(job_id)
                    raw = unpacked(db.execute("SELECT payload FROM list_breadth_sources WHERE id=?", (entry["source"],)).fetchone()[0])
                    values = owner._factors(db, stocks[key]["code"], entry["dates"]) if config["adjust"] != "none" else {}
                    observed = observations(raw["rows"], values, config)
                    participated = False
                    if config["kind"] == "baseline":
                        baseline = unpacked(db.execute("SELECT payload FROM list_breadth_sources WHERE id=?", (entry["baselineSource"],)).fetchone()[0])
                        row = next((row for row in baseline["rows"] if row[0] == config["baselineDate"]), None)
                        factor = 1 if config["adjust"] == "none" else values.get(config["baselineDate"])
                        base = Decimal(str(row[5])) * Decimal(str(factor)) if row and valid_factor(row[0], factor) else None
                        if base is None:
                            issues.append({"key": key, "name": stocks[key]["name"], "reason": baseline["reason"] or "基准日复权因子缺失。"})
                        else:
                            for i, point in enumerate(points):
                                value = observed.get(point, {}).get("c")
                                if value is not None:
                                    counts[i, 0 if value > base else 1 if value < base else 2] += 1
                                    participated = True
                    elif observed:
                        if process is None:
                            process = owner._launch()
                            with owner.lock:
                                owner.processes[job_id] = process
                        # Like the single-stock chart, EMA consumes this stock's
                        # observed bars. An absent bar has no state at that point;
                        # it must not erase valid EMA history when trading resumes.
                        stock_points = sorted(observed)
                        bars = [{"date": observed[point]["at"][:10], "time": observed[point]["at"][11:],
                                 **{field: float(observed[point][field]) if observed[point]["complete"] and observed[point][field] is not None else None for field in ("o", "h", "l", "c")}}
                                for point in stock_points]
                        computed = owner._exchange(process, {"bars": bars, "parameters": config["parameters"],
                            "period": config["period"], "lookbacks": [5], "metricIds": ["macd"]})
                        states = np.frombuffer(base64.b64decode(computed["states"]["macd"]), dtype="<u2")
                        if len(states) != len(stock_points):
                            raise DataError("MACD统计结果时间轴无效。")
                        indices = [positions[point] for point in stock_points]
                        for column, bit in enumerate((2, 4, 8)):
                            counts[indices, column] += ((states & 1 != 0) & (states & bit != 0)).astype(np.uint32)
                        participated = bool(np.any(states & 1))
                        if not participated:
                            issues.append({"key": key, "name": stocks[key]["name"], "reason": "MACD暖机不足或行情、因子缺失。"})
                    success += participated
                    owner._progress(job_id, processed=index + 1, success=success, excluded=index + 1 - success)
                series = []
                for point, row in zip(points, counts):
                    eligible = int(row.sum())
                    amounts = dict(zip(("up", "down", "neutral"), map(int, row)))
                    series.append({"point": point, "at": times[point], "total": len(stocks), "eligible": eligible,
                        "missing": len(stocks) - eligible, "counts": amounts,
                        "rates": {key: value / eligible * 100 if eligible else None for key, value in amounts.items()}})
                current_scope, _, current_prices, current_files = self._context(config)
                if (current_scope != scope or current_prices != prices
                        or signature != self._signature(snapshot, stocks, current_prices, current_files, owner.clock(), db)):
                    raise DataError("当前列表行情或复权因子在统计期间更新，请刷新重试。")
                result = {"consumer": "list-breadth", "kind": config["kind"], "scopeTotal": len(stocks),
                    "codes": list(stocks), "period": config["period"], "adjust": config["adjust"],
                    "start": config["start"], "end": config["end"], "baselineDate": config.get("baselineDate"),
                    "parameters": config.get("macd"),
                    **({"priceSources": config["parameters"]["priceSources"]} if "priceSources" in config.get("parameters", {}) else {}), "cycleContext": config.get("cycleContext"), "series": series,
                    "coverage": {"success": success, "issues": issues}, "algorithmVersion": ALGORITHM_VERSION}
                snapshot.update(signature=signature, result=result)
                owner._check(job_id)
                with db:
                    db.execute("INSERT OR REPLACE INTO list_breadth VALUES (?,?,?)", (owner.jobs[job_id]["identity"], signature, packed(snapshot)))
                    db.execute("DELETE FROM list_breadth WHERE rowid NOT IN (SELECT rowid FROM list_breadth ORDER BY rowid DESC LIMIT 32)")
                    db.execute("DELETE FROM list_breadth_sources WHERE rowid NOT IN (SELECT rowid FROM list_breadth_sources ORDER BY rowid DESC LIMIT 16000)")
                self._complete(job_id, snapshot)
        except Cancelled:
            pass
        except Exception as exc:
            with owner.lock:
                if owner.jobs[job_id]["status"] != "cancelled":
                    owner._progress(job_id, status="failed", phase="列表统计失败", error=redact(str(exc))[:300])
        finally:
            with owner.lock:
                owner.processes.pop(job_id, None)
            if process:
                owner._stop(process)

    def _build_price(self, job_id, config, scope, stocks, prices, clock, refresh):
        from indicator_stats import Cancelled, packed, unpacked
        owner = self.owner
        try:
            with owner.build_lock, closing(owner._connect()) as db:
                owner._check(job_id)
                owner._progress(job_id, status="running", phase="读取交易日历与区间行情")
                comparison = StockComparison(owner.provider, clock=owner.clock, boards=owner.boards_reader())
                reference = comparison._catalog([config["reference"]])[config["reference"]]
                index_path = owner.provider.home / "vipdoc/sh/lday/sh000001.day"
                ref_path = comparison.boards.synthetic_reader().calendar()[2] if reference.get("synthetic") else comparison._path(reference)
                calendar_path = index_path if index_path.is_file() else ref_path
                calendar = {"source": "上证指数" if calendar_path == index_path else reference["name"],
                            "reference": config["reference"], "fallback": calendar_path != index_path, "reason": ""}
                try:
                    # Calendar dates do not depend on index OHLC. Match the
                    # comparison filter: invalid prices keep their observed
                    # dates, while malformed dates/files still fail explicitly.
                    cutoff = clock.date() - dt.timedelta(days=clock.hour < 15)
                    calendar_rows, _ = daily_records(calendar_path, dt.date.min, cutoff)
                    days = list(calendar_rows)
                except (DataError, OSError) as exc:
                    days = []
                    calendar["reason"] = redact(str(exc))
                minute = config.get("basePeriod", config["period"]).isdigit()
                # Today's unfinished daily bar is not a baseline. Its observed
                # minute timestamps still have the preceding N calendar closes.
                if minute and config["end"][:10] == clock.date().isoformat() and days:
                    if days[-1] < clock.date().isoformat():
                        days.append(clock.date().isoformat())
                windows = config["windows"] if config["comparisonMode"] == "relative" else [None]
                def baseline(at, n):
                    if n is None:
                        return config["baselineDate"]
                    i = bisect_left(days, at[:10])
                    return days[i - n] if i < len(days) and i >= n else None
                bases = [baseline(at, n) for at in (config["start"], *config["timeline"]) for n in windows]
                since = min([config["start"][:10], *[date for date in bases if date]])
                until = max(config["end"], config.get("baselineDate", "") + " 15:00")
                read_config = {**config, "period": "5" if minute else "day", "start": since + " 15:00", "end": until}
                read_config.pop("basePeriod", None)
                entries, issues, times = {}, [], {}
                for at in config["timeline"]:
                    point = at if config["period"] == "cycle" else period_key(at[:10], at[11:], config["period"])
                    times[point] = at
                for index, (key, stock) in enumerate(stocks.items()):
                    owner._check(job_id)
                    source, raw = self._source(db, stock, read_config, clock, refresh)
                    daily_source, daily_raw = self._source(db, stock, {**read_config, "period": "day"}, clock, refresh)
                    dates = {row[0] for row in [*raw["rows"], *daily_raw["rows"]]}
                    entries[key] = {"source": source, "dailySource": daily_source, "dates": dates}
                    if not config["timeline"]:
                        for point, value in observations(price_chart_rows(raw["rows"], config), {}, {**config, "adjust": "none"}).items():
                            times.setdefault(point, value["at"])
                    if raw["reason"]:
                        issues.append({"key": key, "name": stock["name"], "reason": raw["reason"]})
                    owner._progress(job_id, processed=index + 1)
                owner._sync_factors(db, job_id, entries, stocks, config, clock)
                _, _, _, factor_files = self._context(config)
                snapshot = {"config": config, "scope": scope, "at": config["end"], "recheckAt": None,
                    "factorDays": sorted({date for entry in entries.values() for date in entry["dates"]}) if config["adjust"] != "none" else [],
                    "factorRecheckAt": next_update(clock).strftime("%Y-%m-%d %H:%M") if config["adjust"] != "none" else None}
                signature = self._signature(snapshot, stocks, prices, factor_files, clock, db)
                points = sorted(times)
                threshold_stats = config["kind"] == "threshold"
                metric = config["metric"] if threshold_stats else config["kind"]
                series = [{"point": point, "at": times[point], "windows": [
                    {"days": n, "baselineDate": baseline(times[point], n), "total": len(stocks), "eligible": 0,
                     "missing": len(stocks), "flat": 0,
                     **({} if threshold_stats else {"matched": 0, "below": 0}),
                     "counts": dict(greater=0, less=0) if threshold_stats else dict(up=0, down=0, neutral=0) if metric == "change" else dict(amplitude=0)}
                    for n in windows]} for point in points]
                threshold = None if threshold_stats else Decimal(str(config["threshold"]))
                thresholds = {key: Decimal(str(value)) for key, value in config["thresholds"].items()} if threshold_stats else {}
                success = 0
                owner._progress(job_id, phase="计算列表阈值占比" if threshold_stats else "计算列表涨跌幅占比" if metric == "change" else "计算列表累计振幅占比", processed=0)
                for index, (key, entry) in enumerate(entries.items()):
                    owner._check(job_id)
                    raw = unpacked(db.execute("SELECT payload FROM list_breadth_sources WHERE id=?", (entry["source"],)).fetchone()[0])
                    daily_raw = unpacked(db.execute("SELECT payload FROM list_breadth_sources WHERE id=?", (entry["dailySource"],)).fetchone()[0])
                    factors = owner._factors(db, stocks[key]["code"], entry["dates"]) if config["adjust"] != "none" else {}
                    ranges = PriceRanges(raw["rows"], factors, config["adjust"], days, minute)
                    daily_ranges = PriceRanges(daily_raw["rows"], factors, config["adjust"], days)
                    endpoint_times = {row[0] + " " + row[1] for row in price_chart_rows(raw["rows"], config)}
                    participated = False
                    for point in series:
                        current = ranges.closes.get(point["at"]) if point["at"] in endpoint_times else None
                        for stats in point["windows"]:
                            base_at = stats["baselineDate"] + " 15:00" if stats["baselineDate"] else None
                            base = daily_ranges.closes.get(base_at)
                            if current is None or base is None:
                                continue
                            if metric == "change":
                                value = (current - base) * 100 / base if point["at"] != base_at else Decimal(0)
                            else:
                                before, after = sorted([base_at, point["at"]])
                                value = ranges.amplitude(before, after, base)
                            if value is None:
                                continue
                            participated = True
                            stats["eligible"] += 1
                            stats["missing"] -= 1
                            stats["flat"] += value == 0
                            if threshold_stats:
                                stats["counts"]["greater"] += value > thresholds["greater"]
                                stats["counts"]["less"] += value < thresholds["less"]
                            elif abs(value) >= threshold:
                                stats["matched"] += 1
                                direction = ("up" if value > 0 else "down" if value < 0 else "neutral") if metric == "change" else "amplitude"
                                stats["counts"][direction] += 1
                            else:
                                stats["below"] += 1
                    success += participated
                    if not participated and not raw["reason"]:
                        issues.append({"key": key, "name": stocks[key]["name"], "reason": "基准、端点或完整区间行情／因子缺失，或交易日历史不足。"})
                    owner._progress(job_id, processed=index + 1, success=success, excluded=index + 1 - success)
                for point in series:
                    for stats in point["windows"]:
                        stats["rates"] = {key: value / stats["eligible"] * 100 if stats["eligible"] else None for key, value in stats["counts"].items()}
                current_scope, _, current_prices, current_files = self._context(config)
                if current_scope != scope or current_prices != prices or signature != self._signature(snapshot, stocks, current_prices, current_files, owner.clock(), db):
                    raise DataError("当前列表行情、日历或复权因子在统计期间更新，请刷新重试。")
                result = {"consumer": "list-breadth", "kind": config["kind"], "scopeTotal": len(stocks), "codes": list(stocks),
                    "period": config["period"], "adjust": config["adjust"], "start": config["start"], "end": config["end"],
                    "comparisonMode": config["comparisonMode"], "windows": config["windows"],
                    **({"metric": metric, "thresholds": config["thresholds"]} if threshold_stats else {"threshold": config["threshold"]}),
                    "baselineDate": config.get("baselineDate"), "calendar": calendar, "cycleContext": config.get("cycleContext"),
                    "series": series, "coverage": {"success": success, "issues": issues}, "algorithmVersion": ALGORITHM_VERSION}
                snapshot.update(signature=signature, result=result)
                owner._check(job_id)
                with db:
                    db.execute("INSERT OR REPLACE INTO list_breadth VALUES (?,?,?)", (owner.jobs[job_id]["identity"], signature, packed(snapshot)))
                    db.execute("DELETE FROM list_breadth WHERE rowid NOT IN (SELECT rowid FROM list_breadth ORDER BY rowid DESC LIMIT 32)")
                    db.execute("DELETE FROM list_breadth_sources WHERE rowid NOT IN (SELECT rowid FROM list_breadth_sources ORDER BY rowid DESC LIMIT 16000)")
                self._complete(job_id, snapshot)
        except Cancelled:
            pass
        except Exception as exc:
            with owner.lock:
                if owner.jobs[job_id]["status"] != "cancelled":
                    owner._progress(job_id, status="failed", phase="列表统计失败", error=redact(str(exc))[:300])

    def query(self, payload):
        owner, version = self.owner, payload.get("version")
        if not isinstance(version, str):
            raise DataError("列表统计查询须提供已完成的版本ID。")
        with owner.lock:
            job, snapshot = owner.jobs.get(version), self.snapshots.get(version)
            if not job or not snapshot or job["status"] != "complete" or owner.latest.get(job["identity"]) != version:
                raise StatsNotReady("列表统计未完成或版本已过期，请重新计算。")
        scope, stocks, prices, factors = self._context(snapshot["config"])
        with closing(owner._connect()) as db:
            if not self._reusable(snapshot, scope, stocks, prices, factors, owner.clock(), db):
                raise StatsNotReady("列表行情、复权因子已更新或缓存已到期，请重新计算。")
        return copy.deepcopy({**snapshot["result"], "version": version})
