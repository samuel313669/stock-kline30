"""Cancellable, cache-only daily analysis. Never calls provider.stock/factors."""
from collections import OrderedDict
import copy
import datetime as dt
import hashlib
import json
import math
import os
import shutil
import subprocess
import threading
import uuid

import numpy as np

from market_data import DataError, ROOT, TZ
from quotes import DAILY, fingerprint


VERSION = 1


class QuoteAnalysis:
    def __init__(self, quotes):
        self.quotes = quotes
        self.jobs, self.cache, self.descriptions = OrderedDict(), OrderedDict(), OrderedDict()
        self.fast_cache = OrderedDict()
        self.lock = threading.RLock()
        self.slots = threading.Semaphore(2)

    @staticmethod
    def _launch():
        executable = shutil.which("node")
        if not executable:
            raise DataError("报价指标分析需要Node.js，请安装后重启服务。")
        return subprocess.Popen([executable, str(ROOT / "quote-analysis-worker.cjs")], stdin=subprocess.PIPE,
                                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8",
                                env={key: value for key, value in os.environ.items() if key.upper() not in ("TUSHARE_TOKEN", "TS_TOKEN")},
                                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))

    @staticmethod
    def _exchange(process, command):
        process.stdin.write(json.dumps(command, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n")
        process.stdin.flush()
        value = json.loads(process.stdout.readline())
        if "error" in value:
            raise DataError(value["error"])
        return value

    @staticmethod
    def _stop(process):
        if process:
            if process.poll() is None:
                process.kill()
            process.wait(timeout=5)
            for stream in (process.stdin, process.stdout):
                stream.close()

    def catalog(self, parameters=None):
        parameters = parameters or {}
        key = json.dumps(parameters, sort_keys=True, allow_nan=False)
        with self.lock:
            if key in self.descriptions:
                return copy.deepcopy(self.descriptions[key])
        process = self._launch()
        try:
            output, _ = process.communicate(json.dumps({"action": "catalog", "parameters": parameters}), timeout=20)
            result = json.loads(output)
            if "error" in result:
                raise DataError(result["error"])
            with self.lock:
                self.descriptions[key] = result
                while len(self.descriptions) > 16:
                    self.descriptions.popitem(last=False)
            return result
        finally:
            self._stop(process)

    def _daily(self, stock, clock, target, history_limit=None):
        ex, code = stock["exchange"], stock["code"][:6]
        path = self.quotes.provider.home / "vipdoc" / ex / "lday" / f"{ex}{code}.day"
        before = fingerprint(path)
        rows = self.quotes._read(path, DAILY)
        limit = int(min(target, (clock.date() - dt.timedelta(days=clock.hour < 15)).isoformat()).replace("-", ""))
        rows = rows[rows["date"] <= limit]
        raw = {}
        ordered = rows[np.argsort(rows["date"], kind="stable")]
        if history_limit:
            ordered = ordered[-history_limit:]
        for item in ordered:
            try:
                day = dt.datetime.strptime(str(int(item["date"])), "%Y%m%d").date().isoformat()
            except ValueError:
                continue
            o, h, l, c = (int(item[field]) / 100 for field in ("open", "high", "low", "close"))
            valid = l > 0 and l <= min(o, c) and h >= max(o, c)
            raw[day] = {"date": day, "time": "15:00", "o": o if valid else None, "h": h if valid else None,
                        "l": l if valid else None, "c": c if valid else None, "v": int(item["volume"]) if valid else None,
                        "amount": float(item["amount"]) if valid and math.isfinite(float(item["amount"])) and item["amount"] >= 0 else None}
        actual_time = target + "T15:00:00+08:00" if target in raw else None
        provisional = False
        # Only latest can include a partial day. Exact historical rows never fall back.
        if target == clock.date().isoformat() and clock.hour < 15:
            try:
                quote = self.quotes._raw(stock, clock, False)
                if quote["date"] == target:
                    raw[target] = {"date": target, "time": "15:00", "o": quote["open"], "h": quote["high"], "l": quote["low"],
                                   "c": quote["latest"], "v": quote["volume"], "amount": quote["amount"]}
                    actual_time, provisional = quote["asOf"], True
            except DataError:
                pass
        if fingerprint(path) != before:
            raise DataError("本地日线正在更新，请刷新分析。")
        minute_path = path.parent.parent / "fzline" / f"{ex}{code}.lc5"
        return raw, actual_time, provisional, (before, fingerprint(minute_path))

    def _chips(self, stock, target, adjustment, parameters, factors, signature, raw):
        if parameters.get("chipSource", "local") == "tushare":
            from chip_costs import FIELDS, validate_rows
            path = self.quotes.provider.cache_dir / "chip-costs" / f"{stock['code']}-{target[:4]}.json"
            data = self.quotes._json(path)
            if data.get("version") != 1 or data.get("code") != stock["code"] or data.get("source") != "Tushare cyq_perf":
                return []
            try:
                rows = [row for row in validate_rows(data.get("rows")) if row["date"] == target]
            except DataError:
                return []
            factor = factors.get(target) if adjustment != "none" else 1
            if not factor:
                return []
            scale = factor if adjustment == "hfq" else 1
            return [{**row, **{field: row[field] * scale if row[field] is not None and math.isfinite(row[field] * scale) else None for field in FIELDS}} for row in rows]
        path = self.quotes.provider.cache_dir / "chip-costs/local" / f"{stock['code']}-{target[:4]}-{adjustment}-{parameters.get('chipLookback', 120)}.json"
        data = self.quotes._json(path)
        saved = data.get("signature", [])
        # The saved model includes its anchor, end date, raw signature and factor digest.
        days = sorted(raw)[-(481 + parameters.get("chipLookback", 120)):]
        values = {day: factors[day] for day in days if day in factors} if adjustment != "none" else {}
        digests = {hashlib.sha256(json.dumps(candidate, sort_keys=True).encode()).hexdigest() for candidate in
                   (values, {day: float(value) for day, value in values.items()})}
        if data.get("version") != 1 or len(saved) != 5 or saved[:2] != list(signature[0] or ()) or saved[2] != target or saved[3] != target or saved[4] not in digests:
            return []
        return [row for row in data.get("rows", []) if row.get("date", "") <= target]

    def _factor_version(self):
        directory = self.quotes.provider.cache_dir
        paths = [*directory.glob("*.json"), *(directory / "days").glob("*.json"), self.quotes.factor_path,
                 self.quotes.factor_path.with_name(self.quotes.factor_path.name + "-wal")]
        return hashlib.sha256(json.dumps(sorted((str(path), fingerprint(path)) for path in paths)).encode()).hexdigest()

    def history(self, key, payload):
        """A bounded daily chart ending at an old quote date, using cached factors only."""
        clock, target = self.quotes.context(payload)
        if not target:
            raise DataError("历史定位需要有效日期。")
        stocks = {stock["key"]: stock for stock in self.quotes.provider.catalog()["stocks"]}
        if key.startswith("index-") and self.quotes.boards:
            stocks.update({"index-" + stock["id"].replace(":", "-"): stock for stock in self.quotes.boards.catalog()["indices"]})
        stock = stocks.get(key)
        if not stock:
            raise DataError("本地历史定位仅支持个股及原始指数。")
        raw, actual, provisional, _ = self._daily(stock, clock, target)
        if target not in raw or provisional:
            raise DataError("所选日期没有本地已收盘日线。")
        calendar = self.quotes.calendar(clock)["dates"]
        earliest = min(raw)
        days = sorted(set(raw) | {day for day in calendar if earliest <= day <= target})[-3841:]
        adjustment = "none" if key.startswith("index-") else payload.get("adjust", "qfq")
        if adjustment not in ("none", "qfq", "hfq"):
            raise DataError("复权方式无效。")
        factors = self.quotes._factors({stock["code"]: set(days)}) if adjustment != "none" else {}
        anchor = factors.get((stock["code"], target)) if adjustment == "qfq" else 1
        if not anchor or adjustment != "none" and (stock["code"], target) not in factors:
            raise DataError("所选历史窗口本地因子不足，不能替换为未复权价格。")
        bars, previous, prepared, truncated = [], {}, [], False
        for day in days:
            factor = factors.get((stock["code"], day)) if adjustment != "none" else 1
            row = raw.get(day)
            if not factor or not row:
                prepared.clear(); previous.clear(); truncated = True
                continue
            prices = [row[field] * factor / anchor if row[field] is not None else None for field in ("o", "h", "l", "c")]
            if any(value is None or not math.isfinite(value) for value in prices):
                prepared.clear(); previous.clear(); truncated = True
                continue
            if prepared:
                old = prepared[-1]
                previous[day] = {"date": old[0], **dict(zip(("open", "high", "low", "close"), old[2:6]))}
            prepared.append([day, "15:00", *prices, row["v"], row["amount"]])
        bars = prepared[-3840:]
        if not bars:
            raise DataError("所选历史窗口日线价格无效。")
        return {**stock, "bars": bars, "previousCloses": previous, "meta": {
            "period": "day", "historyDays": 3840, "quoteDate": target, "adjust": adjustment,
            "adjustment": {"none": "不复权", "qfq": "前复权", "hfq": "后复权"}[adjustment],
            "source": "通达信本地历史日线", "factorAnchorDate": target, "dataEnd": actual,
            "notice": "历史定位窗口，行情和因子均仅读取本地缓存。" + ("早期存在行情／因子缺口，仅显示最后缺口之后的连续部分。" if truncated else "")}}

    def start(self, payload):
        codes = payload.get("codes")
        if not isinstance(codes, list) or len(codes) > 6000 or any(not isinstance(c, dict) or not isinstance(c.get("key"), str) for c in codes):
            raise DataError("codes 必须是最多6000个对象的数组。")
        parameters = payload.get("parameters", {})
        if not isinstance(parameters, dict):
            raise DataError("parameters 须为日线参数对象。")
        description = self.catalog(parameters)
        metric_ids = payload.get("metricIds", ["macd"])
        allowed = {metric["id"] for metric in description["metrics"]}
        fields = payload.get("fields", ["windows", "streak", "indicators"])
        if not isinstance(metric_ids, list) or any(not isinstance(item, str) or item not in allowed for item in metric_ids):
            raise DataError("请选择目录中的有效指标。")
        if not isinstance(fields, list) or any(item not in ("windows", "streak", "indicators") for item in fields):
            raise DataError("分析字段无效。")
        adjustment = payload.get("adjust", "qfq")
        if adjustment not in ("qfq", "hfq", "none"):
            raise DataError("复权方式无效。")
        clock, target = self.quotes.context(payload)
        calendar = self.quotes.calendar(clock)["dates"]
        target = target or (calendar[-1] if calendar else clock.date().isoformat())
        config = {"parameters": parameters, "metricIds": metric_ids, "fields": fields, "adjust": adjustment,
                  "latest": payload.get("date") in (None, "", "latest")}
        identity = uuid.uuid4().hex
        job = {"id": identity, "status": "queued", "total": len(codes), "completed": 0, "cached": 0, "date": target,
               "asOf": clock.isoformat(timespec="seconds"), "rows": [], "cancel": threading.Event(), "process": None}
        with self.lock:
            if sum(j["status"] in ("queued", "running") for j in self.jobs.values()) >= 4:
                raise DataError("分析任务繁忙，请取消旧任务后重试。")
            self.jobs[identity] = job
            for key in list(self.jobs):
                if len(self.jobs) <= 24:
                    break
                if self.jobs[key]["status"] not in ("queued", "running"):
                    del self.jobs[key]
        threading.Thread(target=self._run, args=(job, codes, config, clock, target, calendar), daemon=True).start()
        return self.status(identity)

    def _run(self, job, codes, config, clock, target, calendar):
        process = None
        with self.slots:
            try:
                if job["cancel"].is_set():
                    return
                with self.lock:
                    if job["cancel"].is_set():
                        return
                    job["status"] = "running"
                process = self._launch()
                with self.lock:
                    job["process"] = process
                catalog = {s["key"]: s for s in self.quotes.provider.catalog()["stocks"]}
                if self.quotes.boards and any(c["key"].startswith("index-") for c in codes):
                    try:
                        catalog.update({"index-" + s["id"].replace(":", "-"): s for s in self.quotes.boards.catalog()["indices"]})
                    except DataError:
                        pass
                if config["latest"]:
                    # Daily calendars can lag an intraday quote. Use the same local snapshot clock.
                    for descriptor in codes:
                        if job["cancel"].is_set():
                            return
                        stock = catalog.get(descriptor["key"])
                        if stock:
                            try:
                                actual = self.quotes._raw(stock, clock, False)["date"]
                                target = max(target, actual)
                                if target == clock.date().isoformat():
                                    break
                            except (DataError, OSError):
                                pass
                    if target not in calendar:
                        calendar = sorted([*calendar, target])
                    with self.lock:
                        job["date"] = target
                factor_version = self._factor_version()
                anchors = self.quotes._factors({catalog[c["key"]]["code"]: {target} for c in codes
                                                if c["key"] in catalog and not c["key"].startswith("index-")}) if config["adjust"] == "qfq" else {}
                close_time = dt.datetime.combine(dt.date.fromisoformat(target), dt.time(15), TZ)
                effective_clock = min(clock.replace(minute=clock.minute // 5 * 5, second=0, microsecond=0), close_time)
                common_key = json.dumps([VERSION, config, effective_clock.isoformat(), target, calendar], sort_keys=True)
                for ordinal, descriptor in enumerate(codes):
                    if job["cancel"].is_set():
                        return
                    if ordinal and ordinal % 300 == 0:
                        factor_version = self._factor_version()
                    key = descriptor["key"]
                    try:
                        if key.startswith("index-industry-"):
                            raise DataError("合成指数需在K线视图计算，报价分析不启动合成任务。")
                        stock = catalog.get(key)
                        if stock is None:
                            raise DataError("对象不在本地目录中。")
                        root = self.quotes.provider.home / "vipdoc" / stock["exchange"]
                        stem = stock["exchange"] + stock["code"][:6]
                        price_version = (fingerprint(root / "lday" / (stem + ".day")), fingerprint(root / "fzline" / (stem + ".lc5")))
                        fast_key = hashlib.sha256((key + common_key + json.dumps(anchors.get((stock["code"], target)))).encode()).hexdigest()
                        with self.lock:
                            fast = self.fast_cache.get(fast_key)
                        if fast and fast[:2] == (factor_version, price_version) and "chipCost" not in config["metricIds"]:
                            with self.lock:
                                if job["cancel"].is_set():
                                    return
                                job["rows"].append({**fast[2], "cutoff": clock.isoformat(timespec="seconds")})
                                job["completed"] += 1
                                job["cached"] += 1
                            continue
                        missing_anchor = config["adjust"] == "qfq" and not key.startswith("index-") and (stock["code"], target) not in anchors
                        needs_volume_history = "indicators" in config["fields"] and any(metric in ("volume", "amount") for metric in config["metricIds"])
                        history_limit = 1 if missing_anchor and not needs_volume_history else 38 if "indicators" not in config["fields"] and "streak" not in config["fields"] else None
                        raw, actual_time, provisional, signature = self._daily(stock, clock, target, history_limit)
                        earliest = min(raw, default=target)
                        dates = sorted(set(d for d in calendar if earliest <= d <= target) | set(raw) | {target})
                        dates = dates[-12001:]
                        if "indicators" not in config["fields"] and "streak" not in config["fields"]:
                            dates = dates[-38:]
                        adjustment = "none" if key.startswith("index-") else config["adjust"]
                        factors = self.quotes._factors({stock["code"]: set(dates)}) if adjustment != "none" and not missing_anchor else {}
                        chips = self._chips(stock, target, adjustment, config["parameters"],
                                            {d: v for (code, d), v in factors.items()}, signature, raw) if "chipCost" in config["metricIds"] else []
                        cache_key = hashlib.sha256(json.dumps([VERSION, key, config, effective_clock.isoformat(), target, signature, dates,
                                                              sorted(factors.items()), chips], sort_keys=True).encode()).hexdigest()
                        with self.lock:
                            cached = self.cache.get(cache_key)
                        if cached is not None:
                            row = {**cached, "cutoff": clock.isoformat(timespec="seconds")}
                            with self.lock:
                                job["cached"] += 1
                        else:
                            anchor = factors.get((stock["code"], target)) if adjustment == "qfq" else 1
                            bars = []
                            for day in dates:
                                bar = dict(raw.get(day) or {"date": day, "time": "15:00", "o": None, "h": None, "l": None, "c": None, "v": None, "amount": None})
                                factor = factors.get((stock["code"], day)) if adjustment != "none" else 1
                                scale = factor / anchor if factor and anchor else None
                                for field in ("o", "h", "l", "c"):
                                    value = bar[field] * scale if bar[field] is not None and scale else None
                                    bar[field] = value if value is not None and math.isfinite(value) else None
                                bar["previousClose"] = bars[-1]["c"] if bars else None
                                bar["adjacent"] = bool(bars and bars[-1]["c"] is not None)
                                bars.append(bar)
                            result = self._exchange(process, {**config, "bars": bars, "chipRows": chips})
                            row = {"key": key, **result, "date": target, "asOf": actual_time, "provisional": provisional,
                                   "adjust": adjustment, "cutoff": clock.isoformat(timespec="seconds")}
                            with self.lock:
                                self.cache[cache_key] = row
                                while len(self.cache) > 18000:
                                    self.cache.popitem(last=False)
                        with self.lock:
                            self.fast_cache[fast_key] = factor_version, price_version, row
                            while len(self.fast_cache) > 18000:
                                self.fast_cache.popitem(last=False)
                    except (DataError, OSError, ValueError, TypeError, KeyError) as exc:
                        if job["cancel"].is_set():
                            return
                        row = {"key": key, "date": target, "asOf": None, "missing": {field: str(exc) for field in config["fields"]}}
                    if job["cancel"].is_set():
                        return
                    with self.lock:
                        if job["cancel"].is_set():
                            return
                        job["rows"].append(row)
                        job["completed"] += 1
                with self.lock:
                    if not job["cancel"].is_set():
                        job["status"] = "complete"
            except Exception as exc:
                with self.lock:
                    if not job["cancel"].is_set():
                        job.update(status="failed", error=str(exc))
            finally:
                with self.lock:
                    job["process"] = None
                self._stop(process)

    def status(self, identity):
        with self.lock:
            job = self.jobs[identity]
            return {key: value for key, value in job.items() if key not in ("rows", "cancel", "process")}

    def results(self, identity, offset=0, limit=300):
        if offset < 0 or not 1 <= limit <= 1000:
            raise DataError("结果分页范围无效。")
        with self.lock:
            job = self.jobs[identity]
            return {**self.status(identity), "offset": offset, "rows": copy.deepcopy(job["rows"][offset:offset + limit])}

    def cancel(self, identity):
        with self.lock:
            job = self.jobs[identity]
            job["cancel"].set()
            if job["status"] in ("queued", "running"):
                job["status"] = "cancelled"
                if job["process"] and job["process"].poll() is None:
                    job["process"].kill()
        return self.status(identity)

    def close(self):
        for identity in list(self.jobs):
            self.cancel(identity)
