"""Current-industry cumulative breadth over observed bars, with partial coverage."""
from collections import OrderedDict
from contextlib import closing
from decimal import Decimal
import copy
import datetime as dt
import math
import threading
import uuid

from market_data import CHART_PERIODS, DataError, read_minute_bars, valid_factor
from factor_policy import next_update
from market_stats import StatsNotReady
from runtime_support import file_fingerprints, redact
from stock_groups import resolve_standard_industry

THRESHOLDS = (0, 3, 5, 7, 10)
ALGORITHM_VERSION = 3


def period_key(date, time, period):
    if period == "month":
        return date[:7]
    if period == "week":
        day = dt.date.fromisoformat(date)
        return (day - dt.timedelta(days=day.weekday())).isoformat()
    return date + " " + time


def positive(value):
    return isinstance(value, (int, float, Decimal)) and not isinstance(value, bool) and math.isfinite(value) and value > 0


def stock_samples(rows, previous_closes, factors, period, adjustment, ranges=None, base_period=None):
    """Match changeAmplitude's baselines; missing factors invalidate only their samples."""
    def adjusted(date, value):
        if not positive(value):
            return None
        if adjustment == "none":
            return Decimal(str(value))
        factor = factors.get(date)
        return Decimal(str(value)) * Decimal(str(factor)) if valid_factor(date, factor) else None

    if period == "cycle":
        bars = [{"at": row[0] + " " + row[1], "date": row[0],
                 "c": adjusted(row[0], row[5]), "h": adjusted(row[0], row[3]), "l": adjusted(row[0], row[4])} for row in rows]
        if base_period in ("week", "month"):
            grouped = OrderedDict()
            for bar in bars:
                grouped.setdefault(period_key(bar["date"], "15:00", base_period), []).append(bar)
            bars = [{"at": group[-1]["at"], "c": group[-1]["c"],
                     "h": max(bar["h"] for bar in group) if all(bar["h"] is not None for bar in group) else None,
                     "l": min(bar["l"] for bar in group) if all(bar["l"] is not None for bar in group) else None} for group in grouped.values()]
        by_at, result, previous, position = {bar["at"]: bar for bar in bars}, [], None, 0
        for interval in ranges:
            while position < len(bars) and bars[position]["at"] < interval["start"]:
                position += 1
            group = []
            while position < len(bars) and bars[position]["at"] <= interval["end"]:
                group.append(bars[position])
                position += 1
            close = by_at.get(interval["end"], {}).get("c")
            change = float((close - previous) / previous * 100) if positive(close) and positive(previous) else None
            complete = group and all(bar["h"] is not None and bar["l"] is not None for bar in group)
            complete = complete and (set(interval.get("sourceTimes", ())) <= {bar["at"] for bar in group} if "sourceTimes" in interval else len(group) >= interval["sourceCount"])
            amplitude = float((max(bar["h"] for bar in group) - min(bar["l"] for bar in group)) / previous * 100) if complete and positive(previous) else None
            result.append({"point": interval["end"], "at": interval["end"], "change": change, "amplitude": amplitude})
            previous = close
        return result
    bars = [{"date": row[0], "time": row[1],
             **{name: adjusted(row[0], row[index]) for name, index in (("c", 5), ("h", 3), ("l", 4))}}
            for row in rows]
    if period in ("week", "month"):
        grouped = OrderedDict()
        for bar in bars:
            grouped.setdefault(period_key(bar["date"], bar["time"], period), []).append(bar)
        bars = [{"date": group[-1]["date"], "time": "15:00", "c": group[-1]["c"],
                 "h": max(bar["h"] for bar in group) if all(bar["h"] is not None for bar in group) else None,
                 "l": min(bar["l"] for bar in group) if all(bar["l"] is not None for bar in group) else None,
                 "complete": all(bar["c"] is not None for bar in group)} for group in grouped.values()]
    result = []
    first_time = f"{(570 + int(period)) // 60:02}:{(570 + int(period)) % 60:02}" if period.isdigit() else "15:00"
    for index, bar in enumerate(bars):
        if period in ("week", "month"):
            baseline = bars[index - 1]["c"] if index else None
            if not bar["complete"]:
                baseline = None
        elif period == "day" or bar["time"] == first_time:
            before = previous_closes.get(bar["date"], {})
            baseline = adjusted(before.get("date"), before.get("close"))
        else:
            baseline = bars[index - 1]["c"] if index and bars[index - 1]["date"] == bar["date"] else None
        change = float((bar["c"] - baseline) / baseline * 100) if positive(baseline) and positive(bar["c"]) else None
        amplitude = (float((bar["h"] - bar["l"]) / baseline * 100)
                     if positive(baseline) and positive(bar["h"]) and positive(bar["l"]) and bar["h"] >= bar["l"] else None)
        result.append({"point": period_key(bar["date"], bar["time"], period),
                       "at": bar["date"] + " " + bar["time"], "change": change, "amplitude": amplitude})
    return result


class IndustryBreadth:
    def __init__(self, owner):
        self.owner = owner
        self.snapshots = OrderedDict()

    def _context(self, config):
        owner = self.owner
        if config["period"] == "cycle":
            from cycle_periods import resolve
            resolve(owner.provider, config["cycleContext"], config["adjust"], boards=owner.boards_reader(), clock=owner.clock())
        catalog = {stock["key"]: stock for stock in owner.provider.catalog()["stocks"]}
        if config["stock"] not in catalog:
            raise DataError("行业统计股票不存在。")
        payload = owner.provider.groups()
        warnings = payload.get("meta", {}).get("warnings", {}).get("industry")
        if warnings:
            raise DataError("行业分类读取失败：" + "；".join(warnings))
        industry = resolve_standard_industry(payload["groups"]["industry"], config["stock"])
        if industry is None:
            raise DataError("当前股票未分类，无法统计行业占比。")
        stocks = {key: catalog[key] for key in sorted(set(industry["codes"])) if key in catalog}
        paths = [owner._source_path(stock, period) for stock in stocks.values()
                 for period in ({config.get("basePeriod", config["period"]), "day"} if config.get("basePeriod", config["period"]).isdigit() else {"day"})]
        prices = file_fingerprints(str(path) for path in paths)
        factors = owner._factor_files(stocks, owner.clock().year, config["adjust"])
        # Include older-year factor files when available; long charts span years.
        directory = getattr(owner.provider, "cache_dir", None)
        if directory and config["adjust"] != "none":
            from factor_cache import historical_factor_fingerprints
            factors.update(historical_factor_fingerprints(directory, (stock["code"] for stock in stocks.values())))
        return {"id": industry["id"], "name": industry["name"], "codes": sorted(stocks)}, stocks, prices, factors

    @staticmethod
    def _source_signature(prices, factors, clock, adjustment):
        from indicator_stats import digest
        return digest([prices, factors, clock.date().isoformat(), clock.hour >= 15,
                       clock.hour >= 18 if adjustment != "none" else None])

    def _factor_values(self, db, stocks, dates):
        # Include absent values: filling a previously missing factor changes coverage.
        return {key: {date: values.get(date) for date in needed}
                for key, needed in dates.items()
                for values in [self.owner._factors(db, stocks[key]["code"], set(needed))]}

    def _signature(self, snapshot, stocks, prices, factors, clock, db, values=None):
        from indicator_stats import digest
        dates = snapshot["factorDates"]
        days = sorted({day for needed in dates.values() for day in needed})
        files = {**factors, **self.owner._factor_files(stocks, clock.year, snapshot["config"]["adjust"], days)}
        if values is None:
            values = self._factor_values(db, stocks, dates)
        return digest([self._source_signature(prices, files, clock, snapshot["config"]["adjust"]), values])

    def _reusable(self, snapshot, industry, stocks, prices, factors, clock, db):
        return (snapshot and "factorDates" in snapshot and "factorRecheckAt" in snapshot
                and snapshot["result"].get("algorithmVersion") == ALGORITHM_VERSION
                and snapshot["result"]["industry"] == industry and not self.owner._due(snapshot)
                and snapshot["signature"] == self._signature(snapshot, stocks, prices, factors, clock, db))

    def start(self, payload):
        from indicator_stats import digest, unpacked
        owner, clock = self.owner, self.owner.clock()
        period, adjustment = str(payload.get("period", "day")), payload.get("adjust", "qfq")
        if period not in CHART_PERIODS | {"cycle"} or adjustment not in ("none", "qfq", "hfq"):
            raise DataError("K线周期或复权方式无效。")
        try:
            start, end = [dt.datetime.strptime(payload[field], "%Y-%m-%d %H:%M") for field in ("start", "end")]
            if any(value.strftime("%Y-%m-%d %H:%M") != payload[field] for value, field in ((start, "start"), (end, "end"))):
                raise ValueError()
            if start > end or end.replace(tzinfo=clock.tzinfo) > clock:
                raise ValueError()
        except (KeyError, TypeError, ValueError):
            raise DataError("行业统计须提供有效的已加载历史起止时间，且不能晚于当前北京时间。") from None
        config = {"stock": payload.get("stock"), "period": period, "adjust": adjustment,
                  "start": payload["start"], "end": payload["end"]}
        if not isinstance(config["stock"], str):
            raise DataError("行业统计须提供股票代码。")
        if period == "cycle":
            from cycle_periods import resolve
            _, ranges, context = resolve(owner.provider, payload.get("cycleContext"), adjustment, boards=owner.boards_reader(), clock=clock)
            config.update(cycleContext=context, cycleRanges=ranges, basePeriod=context["basePeriod"])
        industry, stocks, prices, factors = self._context(config)
        identity = digest([str(owner.provider.home.resolve()), config, industry, ALGORITHM_VERSION])
        signature = self._source_signature(prices, factors, clock, adjustment)
        with owner.lock:
            old = owner.jobs.get(owner.latest.get(identity))
            if old and old["status"] in ("queued", "running") and old.get("sourceSignature") == signature:
                return owner.status(old["id"])
            snapshot = self.snapshots.get(old["id"]) if old and old["status"] == "complete" else None
        # Validate actual shared factors without holding the job lock during SQLite reads.
        with closing(owner._connect()) as db:
            db.execute("CREATE TABLE IF NOT EXISTS industry_breadth (identity TEXT PRIMARY KEY, signature TEXT, payload BLOB)")
            if not payload.get("refresh") and self._reusable(snapshot, industry, stocks, prices, factors, clock, db):
                with owner.lock:
                    if owner.latest.get(identity) == old["id"]:
                        return owner._cached_status(old["id"])
            cached = None if payload.get("refresh") else db.execute(
                "SELECT payload FROM industry_breadth WHERE identity=?", (identity,)).fetchone()
            restored = unpacked(cached[0]) if cached else None
            if not self._reusable(restored, industry, stocks, prices, factors, clock, db):
                restored = None
        with owner.lock:
            # Another identical request may have queued a build during cache validation.
            old = owner.jobs.get(owner.latest.get(identity))
            if old and old["status"] in ("queued", "running") and old.get("sourceSignature") == signature:
                return owner.status(old["id"])
            job_id = uuid.uuid4().hex
            job = {"id": job_id, "status": "queued", "phase": "等待行业计算", "processed": 0, "total": len(stocks),
                   "cached": 0, "success": 0, "excluded": 0, "warnings": [], "period": period, "adjust": adjustment,
                   "startedAt": clock.isoformat(), "identity": identity, "spec": identity,
                   "consumer": "industry-breadth", "sourceSignature": signature}
            owner.jobs[job_id] = job
            owner.latest[identity] = job_id
        if restored:
            self._complete(job_id, restored, cache_hit=True)
            return owner.status(job_id)
        worker = threading.Thread(target=self._build, args=(job_id, config, industry, stocks, prices, clock), daemon=True)
        with owner.lock:
            owner.workers = [thread for thread in owner.workers if thread.is_alive()]
            owner.workers.append(worker)
        worker.start()
        return owner.status(job_id)

    def _complete(self, job_id, snapshot, cache_hit=False):
        owner = self.owner
        result = snapshot["result"]
        with owner.lock:
            owner._check(job_id)
            self.snapshots[job_id] = snapshot
            while len(self.snapshots) > 16:
                self.snapshots.popitem(last=False)
            owner._progress(job_id, status="complete", phase="行业统计完成", version=job_id,
                            processed=owner.jobs[job_id]["total"], success=result["coverage"]["success"],
                            excluded=len(result["coverage"]["issues"]), cacheHit=cache_hit,
                            cached=owner.jobs[job_id]["total"] if cache_hit else 0)

    def _build(self, job_id, config, industry, stocks, prices, clock):
        from indicator_stats import Cancelled, packed
        owner = self.owner
        try:
            with owner.build_lock, closing(owner._connect()) as db:
                owner._check(job_id)
                owner._progress(job_id, status="running", phase="读取行业成员行情")
                entries, issues = {}, []
                cutoff = dt.datetime.fromisoformat(config["end"]).replace(tzinfo=clock.tzinfo)
                source_period = config.get("basePeriod", config["period"])
                since = dt.date.fromisoformat(config["cycleRanges"][0]["start"][:10] if config["period"] == "cycle" and config["cycleRanges"] else config["start"][:10])
                if source_period == "week":
                    since -= dt.timedelta(days=since.weekday())
                elif source_period == "month":
                    since = since.replace(day=1)
                for index, (key, stock) in enumerate(stocks.items()):
                    owner._check(job_id)
                    try:
                        daily, _ = owner.provider._daily_rows(stock, cutoff, since=since)
                    except (OSError, DataError):
                        daily = []
                    try:
                        if source_period.isdigit():
                            rows, _ = read_minute_bars(owner._source_path(stock, source_period), clock.year, cutoff,
                                                       minutes=int(source_period), start_date=since)
                        else:
                            rows = [[row["date"], "15:00", *[row[field] / 100 for field in ("open", "high", "low", "close")], row["volume"]]
                                    for row in daily if row["date"] + " 15:00" <= config["end"]]
                        if not rows:
                            raise DataError("已加载历史范围内没有行情。")
                        # Keep one preceding period for the first visible baseline.
                        start_point = period_key(config["start"][:10], config["start"][11:], config["period"])
                        prior = max((period_key(row[0], row[1], config["period"]) for row in rows
                                     if period_key(row[0], row[1], config["period"]) < start_point), default=start_point)
                        if config["period"] != "cycle":
                            rows = [row for row in rows if period_key(row[0], row[1], config["period"]) >= prior]
                        previous = owner.provider._previous_closes(stock, rows, clock, daily)
                        dates = {row[0] for row in rows} | {value["date"] for value in previous.values() if value.get("date")}
                        entries[key] = {"source": key, "dates": dates, "rows": rows, "previous": previous}
                    except (OSError, DataError) as exc:
                        issues.append({"key": key, "name": stock["name"], "reason": redact(str(exc))})
                    owner._progress(job_id, processed=index + 1)
                owner._sync_factors(db, job_id, entries, stocks, {**config, "codes": list(stocks)}, clock)
                _, _, _, factor_files = self._context(config)
                snapshot = {"config": config, "at": config["end"], "recheckAt": None,
                            "factorDates": {key: sorted(entry["dates"]) for key, entry in entries.items()} if config["adjust"] != "none" else {},
                            "factorRecheckAt": next_update(clock).strftime("%Y-%m-%d %H:%M") if config["adjust"] != "none" else None}
                values = self._factor_values(db, stocks, snapshot["factorDates"])
                signature = self._signature(snapshot, stocks, prices, factor_files, clock, db, values)
                points = {}
                for key, entry in entries.items():
                    owner._check(job_id)
                    factors = values.get(key, {})
                    samples = stock_samples(entry["rows"], entry["previous"], factors, config["period"], config["adjust"], config.get("cycleRanges"), config.get("basePeriod"))
                    for sample in samples:
                        if not period_key(config["start"][:10], config["start"][11:], config["period"]) <= sample["point"] <= period_key(config["end"][:10], config["end"][11:], config["period"]):
                            continue
                        point = points.setdefault(sample["point"], {"point": sample["point"], "at": sample["at"],
                            "change": {"eligible": 0, "counts": {"up": [0] * 5, "down": [0] * 5}},
                            "amplitude": {"eligible": 0, "counts": {"amplitude": [0] * 5}}})
                        point["at"] = max(point["at"], sample["at"])
                        for kind in ("change", "amplitude"):
                            value = sample[kind]
                            if value is None or not math.isfinite(value):
                                continue
                            point[kind]["eligible"] += 1
                            for direction, counts in point[kind]["counts"].items():
                                for i, threshold in enumerate(THRESHOLDS):
                                    if (value < -threshold if direction == "down" else value > threshold):
                                        counts[i] += 1
                for point in points.values():
                    for kind in ("change", "amplitude"):
                        stats = point[kind]
                        stats.update(missing=len(stocks) - stats["eligible"], total=len(stocks),
                                     rates={direction: [count / stats["eligible"] * 100 if stats["eligible"] else None for count in counts]
                                            for direction, counts in stats["counts"].items()})
                current_industry, _, current_prices, current_files = self._context(config)
                if (industry != current_industry or current_prices != prices
                        or signature != self._signature(snapshot, stocks, current_prices, current_files, clock, db)):
                    raise DataError("行业成员、行情或复权因子在统计期间更新，请刷新重试。")
                result = {"consumer": "industry-breadth", "industry": industry, "memberTotal": len(stocks),
                          "period": config["period"], "cycleContext": config.get("cycleContext"), "adjust": config["adjust"], "start": config["start"], "end": config["end"],
                          "thresholds": list(THRESHOLDS), "series": sorted(points.values(), key=lambda point: point["at"]),
                          "coverage": {"success": len(entries), "issues": issues}, "algorithmVersion": ALGORITHM_VERSION}
                snapshot.update(signature=signature, result=result)
                owner._check(job_id)
                with db:
                    db.execute("INSERT OR REPLACE INTO industry_breadth VALUES (?,?,?)", (owner.jobs[job_id]["identity"], signature, packed(snapshot)))
                    db.execute("DELETE FROM industry_breadth WHERE rowid NOT IN (SELECT rowid FROM industry_breadth ORDER BY rowid DESC LIMIT 32)")
                self._complete(job_id, snapshot)
        except Cancelled:
            pass
        except Exception as exc:
            owner._progress(job_id, status="failed", phase="行业统计失败", error=redact(str(exc))[:300])

    def query(self, payload):
        owner = self.owner
        if not isinstance(payload.get("version"), str):
            raise DataError("行业统计查询须提供已完成的版本ID。")
        with owner.lock:
            job = owner.jobs.get(payload.get("version"))
            snapshot = self.snapshots.get(payload.get("version"))
            if not job or not snapshot or job["status"] != "complete" or owner.latest.get(job["identity"]) != job["id"]:
                raise StatsNotReady("行业统计未完成或版本已过期，请重新计算。")
        clock = owner.clock()
        industry, stocks, prices, factors = self._context(snapshot["config"])
        with closing(owner._connect()) as db:
            if not self._reusable(snapshot, industry, stocks, prices, factors, clock, db):
                raise StatsNotReady("行业成员、行情或复权因子已更新或缓存已到期，请重新计算。")
        return copy.deepcopy({**snapshot["result"], "version": job["id"]})
