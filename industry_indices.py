"""Fixed-baseline industry indices over current members and observed adjusted prices."""
from collections import OrderedDict
from contextlib import closing
import copy
import datetime as dt
from fractions import Fraction
import math
import re
import threading
import uuid

from market_data import DataError, TZ, valid_factor
from market_stats import StatsNotReady
from runtime_support import file_fingerprints, redact
from factor_policy import next_update
from search_utils import pinyin_search_sources, without_search_pinyin

ALGORITHM_VERSION = 1
KEY_PATTERN = r"index-industry-(equal|median)-([XT][0-9]+)"
NOTICE = "成分股归一化价格合成K线；历史使用当前行业成员。有效样本变化可能影响指数点位。缺失行情和复权因子不补值。"


def is_synthetic(key):
    return isinstance(key, str) and re.fullmatch(KEY_PATTERN, key) is not None


def synthesize(members, entries, factors, baseline, calendar):
    """Keep exact ratios until serialization; both methods use identical daily samples."""
    series = {"equal": [], "median": []}
    coverage = []
    for day in calendar:
        samples, issues = [], []
        for key, stock in members.items():
            rows = entries.get(key, {})
            base, row = rows.get(baseline), rows.get(day)
            values = factors.get(key, {})
            reason = None
            if not base:
                reason = "缺少基准日完整行情（含基期后上市）"
            elif not row:
                reason = "缺少当日完整OHLC（含停牌）"
            elif not valid_factor(baseline, values.get(baseline)) or not valid_factor(day, values.get(day)):
                reason = "缺少基准日或当日复权因子"
            if reason:
                issues.append({"key": key, "name": stock["name"], "reason": reason})
                continue
            # QFQ's common latest-factor anchor cancels in this ratio.
            scale = Fraction(str(values[day])) / (Fraction(base["close"]) * Fraction(str(values[baseline])))
            samples.append({**{field: Fraction(row[field]) * scale * 1000 for field in ("open", "high", "low", "close")},
                            "volume": row.get("volume"), "amount": row.get("amount")})
        detail = {"date": day, "eligible": len(samples), "missing": len(members) - len(samples),
                  "total": len(members), "issues": issues}
        coverage.append(detail)
        if not samples:
            continue
        totals = {field: sum(sample[field] for sample in samples) if all(
            isinstance(sample[field], (int, float)) and math.isfinite(sample[field]) and sample[field] >= 0
            for sample in samples) else None for field in ("volume", "amount")}
        for method in series:
            prices = {}
            for field in ("open", "high", "low", "close"):
                values = sorted(sample[field] for sample in samples)
                size = len(values)
                value = sum(values) / size if method == "equal" else (values[(size - 1) // 2] + values[size // 2]) / 2
                prices[field] = float(value)
            series[method].append({"date": day, **prices, **totals})
    return {"series": series, "coverage": coverage}


def aggregate_daily(rows, calendar, period):
    """A period containing a zero-sample trading day has no candle."""
    by_day = {row["date"]: row for row in rows}
    groups = OrderedDict()
    for day in calendar:
        date = dt.date.fromisoformat(day)
        group = date.isocalendar()[:2] if period == "week" else day[:7]
        groups.setdefault(group, []).append(day)
    result, starts = [], {}
    for days in groups.values():
        if any(day not in by_day for day in days):
            continue
        selected = [by_day[day] for day in days]
        end = days[-1]
        starts[end] = days[0]
        result.append({"date": end, "open": selected[0]["open"], "high": max(row["high"] for row in selected),
                       "low": min(row["low"] for row in selected), "close": selected[-1]["close"],
                       **{field: sum(row[field] for row in selected) if all(row[field] is not None for row in selected) else None
                          for field in ("volume", "amount")}})
    return result, starts


class IndustryIndices:
    def __init__(self, owner):
        self.owner = owner
        self.snapshots = OrderedDict()
        self.events = {}
        self.calendar_cache = None
        self.raw_cache = OrderedDict()

    def groups(self):
        if not hasattr(self.owner.provider, "groups"):
            return {}
        payload = self.owner.provider.groups()
        if payload.get("meta", {}).get("warnings", {}).get("industry"):
            raise DataError("行业分类读取失败，请刷新通达信分类。")
        return {row["id"]: without_search_pinyin(row) for row in payload["groups"]["industry"]
                if re.fullmatch(r"industry:[XT][0-9]+", row["id"]) and row["name"] != "未分类"}

    def catalog(self):
        rows = []
        for group in self.groups().values():
            for method, label in (("equal", "等权"), ("median", "中位数")):
                key = f"index-industry-{method}-{group['id'].split(':')[1]}"
                rows.append({"id": key, "key": key, "industryId": group["id"], "name": group["name"] + " · " + label,
                             "code": None, "exchange": None, "category": "行业", "synthetic": True,
                             "source": "当前行业成员前复权价格合成", "calculationMethod": method,
                             "industryLevel": group.get("section", "行业"), "memberTotal": len(set(group["codes"])),
                             "searchPinyin": pinyin_search_sources(group["name"] + " · " + label, group.get("section", "行业")),
                             "hasDailyData": True, "hasMinuteData": False, "searchKeys": group.get("searchKeys", [])})
        return rows

    def calendar(self):
        from comparison_filter import daily_records
        owner = self.owner
        stocks = owner.provider.catalog()["stocks"]
        index = {"key": "000001", "exchange": "sh", "name": "上证指数"}
        path = owner.provider.home / "vipdoc/sh/lday/sh000001.day"
        candidates = [index] if path.is_file() else sorted(stocks, key=lambda row: row["key"])
        cutoff = owner.clock().date() - dt.timedelta(days=owner.clock().hour < 15)
        for stock in candidates:
            try:
                source = owner.provider.home / "vipdoc" / stock["exchange"] / "lday" / f"{stock['exchange']}{stock['key']}.day"
                stat = source.stat()
                signature = (str(source), stat.st_size, stat.st_mtime_ns, cutoff.isoformat())
                if self.calendar_cache and self.calendar_cache[0] == signature:
                    return self.calendar_cache[1]
                rows, _ = daily_records(source, dt.date.min, cutoff)
                if rows:
                    result = (sorted(rows), stock["name"], source)
                    self.calendar_cache = (signature, result)
                    return result
            except (OSError, DataError):
                if stock is index:
                    raise DataError("上证指数交易日历读取失败，请更新日线。") from None
        raise DataError("没有可用的已收盘日线交易日历，请下载上证指数或股票日线。")

    def baseline(self, value=None):
        days, source, _ = self.calendar()
        if value is None:
            value = next((day for day in days if day.startswith(str(self.owner.clock().year) + "-")), None)
            if value is None:
                raise DataError("本年尚无已收盘交易日，请指定历史基准日期。")
        if not isinstance(value, str) or value not in days:
            raise DataError("基准日期须为交易日历中的已收盘交易日；已应用日期保持不变。")
        return value, days, source

    def _config(self, payload):
        if type(payload.get("refresh", False)) is not bool:
            raise DataError("刷新标志须为布尔值。")
        baseline, days, source = self.baseline(payload.get("baselineDate"))
        identities = payload.get("industryIds")
        groups = self.groups()
        if (not isinstance(identities, list) or not 1 <= len(identities) <= 1000
                or any(not isinstance(key, str) or key not in groups for key in identities)):
            raise DataError("请选择1—1000个有效行业ID。")
        start, end = payload.get("start", baseline), payload.get("end", days[-1])
        try:
            if any(not isinstance(value, str) or dt.date.fromisoformat(value).isoformat() != value for value in (start, end)) or start > end or end > days[-1]:
                raise ValueError()
        except ValueError:
            raise DataError("行业指数历史范围须为有效日期且不晚于最新已收盘交易日。") from None
        # Compute the full fixed-baseline history, even when a consumer requests a smaller window.
        return {"industryIds": sorted(set(identities)), "baselineDate": baseline, "start": start, "end": end,
                "calendarSource": source}, {key: copy.deepcopy(groups[key]) for key in sorted(set(identities))}

    def _dependencies(self, config, groups):
        from indicator_stats import digest
        owner = self.owner
        catalog = {row["key"]: without_search_pinyin(row) for row in owner.provider.catalog()["stocks"]}
        members = {key: catalog[key] for group in groups.values() for key in sorted(set(group["codes"])) if key in catalog}
        _, _, calendar_path = self.calendar()
        paths = [owner._source_path(stock, "day") for stock in members.values()] + [calendar_path]
        factors = owner._factor_files(members, owner.clock().year, "qfq")
        from factor_cache import historical_factor_fingerprints
        factors.update(historical_factor_fingerprints(getattr(owner.provider, "cache_dir", owner.path.parent / "factors"),
                                                     [stock["code"] for stock in members.values()]))
        with closing(owner._connect()) as db:
            revisions = {code: revision for code, revision in db.execute("SELECT code,revision FROM factor_revisions")
                         if code in {stock["code"] for stock in members.values()}}
        cutoff = (owner.clock().date() - dt.timedelta(days=owner.clock().hour < 15)).isoformat()
        return digest([config, groups, members, file_fingerprints(paths), factors, revisions, cutoff, ALGORITHM_VERSION]), members

    def start(self, payload):
        from indicator_stats import digest
        owner = self.owner
        config, groups = self._config(payload)
        signature, members = self._dependencies(config, groups)
        identity = digest([str(owner.provider.home.resolve()), config, groups, ALGORITHM_VERSION])
        with owner.lock:
            old = owner.jobs.get(owner.latest.get(identity))
            if old and old["status"] in ("queued", "running") and old.get("sourceSignature") == signature and not payload.get("refresh"):
                return owner.status(old["id"])
            if (old and old["status"] == "complete" and old.get("sourceSignature") == signature and old["id"] in self.snapshots
                    and self.snapshots[old["id"]]["recheckAt"] > owner.clock().isoformat() and not payload.get("refresh")):
                return owner._cached_status(old["id"])
            if old and old["status"] in ("queued", "running"):
                owner.cancel(old["id"])
            job_id = uuid.uuid4().hex
            owner.jobs[job_id] = {"id": job_id, "status": "queued", "phase": "等待行业指数计算", "processed": 0,
                                  "total": len(members), "success": 0, "excluded": 0, "cached": 0, "warnings": [],
                                  "identity": identity, "spec": identity, "sourceSignature": signature,
                                  "consumer": "industry-index", "period": "day", "adjust": "qfq",
                                  "baselineDate": config["baselineDate"], "startedAt": owner.clock().isoformat()}
            owner.latest[identity] = job_id
            event = self.events[job_id] = threading.Event()
            worker = threading.Thread(target=self._build, args=(job_id, config, groups, members, signature, bool(payload.get("refresh"))), daemon=True)
            owner.workers = [thread for thread in owner.workers if thread.is_alive()] + [worker]
            worker.start()
        return owner.status(job_id)

    def _build(self, job_id, config, groups, members, signature, refresh):
        from indicator_stats import Cancelled, packed, unpacked
        owner = self.owner
        try:
            with owner.build_lock, closing(owner._connect()) as db:
                owner._check(job_id)
                db.execute("CREATE TABLE IF NOT EXISTS industry_indices (identity TEXT PRIMARY KEY, signature TEXT, payload BLOB)")
                cached = None if refresh else db.execute("SELECT payload FROM industry_indices WHERE identity=? AND signature=?",
                                                        (owner.jobs[job_id]["identity"], signature)).fetchone()
                snapshot = unpacked(cached[0]) if cached else None
                if snapshot and snapshot["recheckAt"] <= owner.clock().isoformat():
                    snapshot = None
                restored = snapshot is not None
                if snapshot is None:
                    owner._progress(job_id, status="running", phase="读取行业成员日线")
                    before_prices = file_fingerprints([owner._source_path(stock, "day") for stock in members.values()] + [self.calendar()[2]])
                    entries = {}
                    clock = owner.clock()
                    cutoff = dt.datetime.combine(dt.date.fromisoformat(config["end"]), dt.time(15), TZ)
                    for index, (key, stock) in enumerate(members.items()):
                        owner._check(job_id)
                        try:
                            path = owner._source_path(stock, "day")
                            stat = path.stat()
                            raw_key = (str(path), stat.st_size, stat.st_mtime_ns, config["baselineDate"], config["end"])
                            if raw_key not in self.raw_cache:
                                rows, _ = owner.provider._daily_rows(stock, cutoff, since=dt.date.fromisoformat(config["baselineDate"]), skip_invalid=True)
                                self.raw_cache[raw_key] = rows
                                while len(self.raw_cache) > 4096:
                                    self.raw_cache.popitem(last=False)
                            rows = self.raw_cache[raw_key]
                            self.raw_cache.move_to_end(raw_key)
                        except (OSError, DataError):
                            rows = []
                        rows = {row["date"]: row for row in rows if config["baselineDate"] <= row["date"] <= config["end"]}
                        entries[key] = {"source": key, "dates": set(rows) | {config["baselineDate"]}, "rows": rows}
                        owner._progress(job_id, processed=index + 1)
                    owner._sync_factors(db, job_id, entries, members, {"adjust": "qfq", "period": "day", "codes": list(members), "refresh": refresh}, clock)
                    owner._check(job_id)
                    current_groups = {key: self.groups().get(key) for key in config["industryIds"]}
                    # Factor imports intentionally change dependencies. Prices and membership may not change.
                    if current_groups != groups:
                        raise DataError("行业成员在计算期间更新，请刷新重试。")
                    signature, _ = self._dependencies(config, groups)
                    values = {key: owner._factors(db, stock["code"], entries[key]["dates"]) for key, stock in members.items()}
                    _, days, _ = self.baseline(config["baselineDate"])
                    days = [day for day in days if config["baselineDate"] <= day <= config["end"]]
                    results = {}
                    for identity, group in groups.items():
                        owner._check(job_id)
                        selected = {key: members.get(key, {"name": key}) for key in sorted(set(group["codes"]))}
                        results[identity] = synthesize(selected, {key: entry["rows"] for key, entry in entries.items()}, values, config["baselineDate"], days)
                    if (before_prices != file_fingerprints([owner._source_path(stock, "day") for stock in members.values()] + [self.calendar()[2]])
                            or signature != self._dependencies(config, {key: self.groups().get(key) for key in groups})[0]):
                        raise DataError("行业成员、行情或复权因子在计算期间更新，请刷新重试。")
                    snapshot = {"config": config, "groups": groups, "results": results, "signature": signature,
                                "calendar": days, "recheckAt": next_update(clock).isoformat(), "updatedAt": clock.isoformat()}
                    owner._check(job_id)
                    with db:
                        db.execute("INSERT OR REPLACE INTO industry_indices VALUES (?,?,?)", (owner.jobs[job_id]["identity"], signature, packed(snapshot)))
                        db.execute("DELETE FROM industry_indices WHERE rowid NOT IN (SELECT rowid FROM industry_indices ORDER BY rowid DESC LIMIT 32)")
                owner._check(job_id)
                with owner.lock:
                    owner._check(job_id)
                    self.snapshots[job_id] = snapshot
                    while len(self.snapshots) > 32:
                        self.snapshots.popitem(last=False)
                    used = set()
                    for identity, result in snapshot["results"].items():
                        keys = set(snapshot["groups"][identity]["codes"])
                        for day in result["coverage"]:
                            used.update(keys - {issue["key"] for issue in day["issues"]})
                    owner._progress(job_id, status="complete", phase="行业指数计算完成", version=job_id,
                                    processed=len(members), total=len(members), success=len(used), excluded=len(members) - len(used),
                                    cacheHit=restored, cached=len(members) if restored else 0, sourceSignature=snapshot["signature"])
        except Cancelled:
            pass
        except Exception as exc:
            owner._progress(job_id, status="failed", phase="行业指数计算失败", error=redact(str(exc))[:300])
        finally:
            self.events[job_id].set()

    def query(self, payload):
        owner = self.owner
        with owner.lock:
            job = owner.jobs.get(payload.get("version"))
            snapshot = self.snapshots.get(payload.get("version"))
            if not job or job["status"] != "complete" or snapshot is None or owner.latest.get(job["identity"]) != job["id"]:
                raise StatsNotReady("行业指数任务未完成或已过期，请重新计算。")
        groups = {key: self.groups().get(key) for key in snapshot["groups"]}
        if groups != snapshot["groups"] or snapshot["signature"] != self._dependencies(snapshot["config"], groups)[0] or snapshot["recheckAt"] <= owner.clock().isoformat():
            raise StatsNotReady("行业成员、行情或复权因子已变化，请刷新行业指数。")
        return copy.deepcopy({**snapshot, "version": job["id"], "consumer": "industry-index"})

    def read(self, key, baseline=None, *, refresh=False, end=None):
        if not is_synthetic(key):
            raise KeyError(key)
        method, code = re.fullmatch(KEY_PATTERN, key).groups()
        baseline = self.baseline(baseline)[0]
        if not refresh:
            # Reuse a completed batch for individual charts and both calculation methods.
            with self.owner.lock:
                candidates = list(reversed(self.snapshots.items()))
            for version, cached in candidates:
                if (cached["config"]["baselineDate"] == baseline and "industry:" + code in cached["results"]
                        and cached["config"]["end"] == (end[:10] if end else self.calendar()[0][-1])):
                    try:
                        snapshot = self.query({"version": version})
                        board = next(row for row in self.catalog() if row["key"] == key)
                        result = snapshot["results"]["industry:" + code]
                        return board, result["series"][method], result["coverage"], snapshot
                    except StatsNotReady:
                        continue
        job = self.start({"industryIds": ["industry:" + code], "baselineDate": baseline, "refresh": refresh,
                          **({"end": end[:10]} if end else {})})
        self.events[job["id"]].wait()
        status = self.owner.status(job["id"])
        if status["status"] != "complete":
            raise DataError(status.get("error") or "行业指数任务已取消。")
        snapshot = self.query({"version": job["id"]})
        board = next(row for row in self.catalog() if row["key"] == key)
        result = snapshot["results"]["industry:" + code]
        return board, result["series"][method], result["coverage"], snapshot

    def chart(self, key, baseline=None, *, period="day", history_days=None, refresh=False, daily=False, all_history=False, end=None):
        if period not in ("day", "week", "month"):
            raise DataError("行业合成指数以已收盘日线计算，不支持分钟周期；请选择日、周、月线或基于日线的涨跌段。")
        if history_days is not None and (type(history_days) is not int or not 1 <= history_days <= 3840 or period != "day"):
            raise DataError("日线历史范围须为1—3840个交易日。")
        board, rows, coverage, snapshot = self.read(key, baseline, refresh=refresh, end=end)
        baseline = snapshot["config"]["baselineDate"]
        calendar = snapshot["calendar"]
        meta = {"source": board["source"], "synthetic": True, "instrumentType": "industry-index", "period": period,
                "adjustmentKey": "none", "adjustment": "成分股前复权归一化价格", "volumeUnit": "股", "amountUnit": "元",
                "calculationMethod": board["calculationMethod"], "baselineDate": baseline, "industryLevel": board["industryLevel"],
                "memberTotal": board["memberTotal"], "calendarSource": snapshot["config"]["calendarSource"],
                "notice": NOTICE, "periodNotice": NOTICE, "algorithmVersion": ALGORITHM_VERSION,
                "updatedAt": snapshot["updatedAt"], "dataStart": rows[0]["date"] if rows else None,
                "dataEnd": rows[-1]["date"] + " 15:00" if rows else None, "historyNotice": "固定基期 " + baseline + " · 基准日收盘1000点"}
        if history_days:
            meta["historyDays"] = history_days
        by_day = {row["date"]: row for row in rows}
        previous = {day: {"date": calendar[i - 1], **{field: by_day.get(calendar[i - 1], {}).get(field) for field in ("open", "high", "low", "close")}}
                    for i, day in enumerate(calendar) if i}
        if daily:
            returns = []
            for day in calendar[-history_days:] if history_days else calendar:
                before = previous.get(day, {}).get("close")
                after = by_day.get(day, {}).get("close")
                value = (Fraction(str(after)) / Fraction(str(before)) - 1) * 100 if before and after else None
                returns.append({"date": day, "baselineDate": previous.get(day, {}).get("date"),
                                "returnPct": float(value) if value is not None else None,
                                "returnRatio": [str(value.numerator), str(value.denominator)] if value is not None else None,
                                "reason": None if value is not None else "缺少本日或上一交易日有效合成行情"})
            return {**board, "rows": returns, "coverage": coverage, "meta": {**meta, "validDays": sum(row["returnPct"] is not None for row in returns)}}
        bars = lambda values: [[row["date"], "15:00", *[row[field] for field in ("open", "high", "low", "close", "volume", "amount")]] for row in values]
        starts = {}
        daily_rows = rows
        if period in ("week", "month"):
            rows, starts = aggregate_daily(rows, calendar, period)
        elif history_days:
            allowed = set(calendar[-history_days:])
            rows = [row for row in rows if row["date"] in allowed]
        return {**board, "bars": bars(rows), "dailyBars": bars(daily_rows), "previousCloses": previous,
                "periodStarts": starts, "coverage": coverage, "calendar": calendar, "meta": meta}
