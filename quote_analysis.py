"""Cancellable, cache-only daily analysis. Never calls provider.stock/factors."""
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, as_completed
import copy
import datetime as dt
from functools import lru_cache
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
FACTOR_BATCH = 32


@lru_cache(maxsize=32768)
def daily_date(packed):
    """Validate once across stocks and date switches, including invalid dates."""
    try:
        return dt.date(packed // 10000, packed // 100 % 100, packed % 100).isoformat()
    except ValueError:
        return None


class AnalysisProcessError(DataError):
    """A broken computation pipeline must fail the job, not individual stocks."""


class QuoteAnalysis:
    def __init__(self, quotes, *, max_workers=None):
        self.quotes = quotes
        self.jobs, self.cache, self.descriptions = OrderedDict(), OrderedDict(), OrderedDict()
        self.fast_cache = OrderedDict()
        self.lock = threading.RLock()
        self.max_workers = max_workers if max_workers is not None else min(4, os.cpu_count() or 1)
        self.pool = ThreadPoolExecutor(max_workers=self.max_workers, thread_name_prefix="quote-analysis")
        self.closed = False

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
        try:
            process.stdin.write(json.dumps(command, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n")
            process.stdin.flush()
            output = process.stdout.readline()
            if not output:
                raise ValueError("计算进程已退出")
            value = json.loads(output)
            if not isinstance(value, dict) or "error" in value:
                raise ValueError(value.get("error") if isinstance(value, dict) else "计算响应无效")
            if not isinstance(value.get("missing"), dict) or any(field not in value for field in command["fields"]):
                raise ValueError("计算响应缺少必要字段")
            return value
        except (OSError, ValueError, TypeError) as exc:
            raise AnalysisProcessError("报价指标计算进程异常：" + str(exc)) from exc

    @staticmethod
    def _stop(process):
        if process:
            try:
                if process.poll() is None:
                    process.kill()
                process.wait(timeout=5)
            finally:
                for stream in (process.stdin, process.stdout):
                    try:
                        stream.close()
                    except OSError:
                        pass  # A cancelled write can leave a broken pipe in the text buffer.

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
            day = daily_date(int(item["date"]))
            if day is None:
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
               "asOf": clock.isoformat(timespec="seconds"), "rows": [], "cancel": threading.Event(),
               "processes": set(), "pending": {}, "done": threading.Event()}
        with self.lock:
            if self.closed:
                raise DataError("报价分析服务已关闭。")
            if sum(j["status"] in ("queued", "running") for j in self.jobs.values()) >= 4:
                raise DataError("分析任务繁忙，请取消旧任务后重试。")
            self.jobs[identity] = job
            for key in list(self.jobs):
                if len(self.jobs) <= 24:
                    break
                if self.jobs[key]["done"].is_set():
                    del self.jobs[key]
        threading.Thread(target=self._run, args=(job, codes, config, clock, target, calendar), daemon=True).start()
        return self.status(identity)

    def _run(self, job, codes, config, clock, target, calendar):
        futures = []
        try:
            if job["cancel"].is_set():
                return
            catalog = {s["key"]: s for s in self.quotes.provider.catalog()["stocks"]}
            if self.quotes.boards and any(c["key"].startswith("index-") for c in codes):
                try:
                    catalog.update({"index-" + s["id"].replace(":", "-"): s for s in self.quotes.boards.catalog()["indices"]})
                except DataError:
                    pass
            if config["latest"]:
                # Daily calendars can lag an intraday quote. Share the local snapshot clock.
                for descriptor in codes:
                    if job["cancel"].is_set():
                        return
                    stock = catalog.get(descriptor["key"])
                    if stock:
                        try:
                            target = max(target, self.quotes._raw(stock, clock, False)["date"])
                            if target == clock.date().isoformat():
                                break
                        except (DataError, OSError):
                            pass
                if target not in calendar:
                    calendar = sorted([*calendar, target])
            close_time = dt.datetime.combine(dt.date.fromisoformat(target), dt.time(15), TZ)
            effective_clock = min(clock.replace(minute=clock.minute // 5 * 5, second=0, microsecond=0), close_time)
            common_key = json.dumps([VERSION, config, effective_clock.isoformat(), target, calendar], sort_keys=True)
            state = {"next": 0, "factor_version": self._factor_version()}
            with self.lock:
                if job["cancel"].is_set():
                    return
                job["date"] = target
                for _ in range(min(self.max_workers, math.ceil(len(codes) / FACTOR_BATCH))):
                    futures.append(self.pool.submit(self._pipeline, job, codes, config, clock, target,
                                                    calendar, catalog, common_key, effective_clock, state))
            for future in as_completed(futures):
                future.result()
            with self.lock:
                if not job["cancel"].is_set():
                    job["status"] = "complete"
        except Exception as exc:
            self._fail(job, exc)
        finally:
            # Cancel queued lanes and wait for owners to reap their processes before marking done.
            for future in futures:
                future.cancel()
            for future in futures:
                try:
                    future.result()
                except Exception:
                    pass
            job["done"].set()

    def _fail(self, job, exc):
        with self.lock:
            if not job["cancel"].is_set():
                job.update(status="failed", error=str(exc))
                job["cancel"].set()
                job["pending"].clear()
                self._kill(job)

    @staticmethod
    def _kill(job):
        for process in job["processes"]:
            if process.poll() is None:
                process.kill()

    def _publish(self, job, ordinal, row, cached=False, cache_key=None, fast=None):
        # Publication and cache writes share the cancellation lock. No writes after cancel returns.
        with self.lock:
            if job["cancel"].is_set():
                return
            if cache_key:
                self.cache[cache_key] = row
                while len(self.cache) > 18000:
                    self.cache.popitem(last=False)
            if fast:
                self.fast_cache[fast[0]] = (*fast[1:], row)
                while len(self.fast_cache) > 18000:
                    self.fast_cache.popitem(last=False)
            job["pending"][ordinal] = row, cached
            while job["completed"] in job["pending"]:
                value, hit = job["pending"].pop(job["completed"])
                job["rows"].append(value)
                job["completed"] += 1
                job["cached"] += int(hit)

    def _prepare(self, descriptor, catalog, config, clock, target, calendar, common_key, anchors, factor_version):
        key = descriptor["key"]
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
            return {"row": {**fast[2], "cutoff": clock.isoformat(timespec="seconds")}, "cached": True}
        missing_anchor = config["adjust"] == "qfq" and not key.startswith("index-") and (stock["code"], target) not in anchors
        needs_volume_history = "indicators" in config["fields"] and any(metric in ("volume", "amount") for metric in config["metricIds"])
        history_limit = 1 if missing_anchor and not needs_volume_history else 38 if "indicators" not in config["fields"] and "streak" not in config["fields"] else None
        raw, actual_time, provisional, signature = self._daily(stock, clock, target, history_limit)
        earliest = min(raw, default=target)
        dates = sorted(set(d for d in calendar if earliest <= d <= target) | set(raw) | {target})[-12001:]
        if "indicators" not in config["fields"] and "streak" not in config["fields"]:
            dates = dates[-38:]
        return {"key": key, "stock": stock, "raw": raw, "dates": dates, "signature": signature, "actual_time": actual_time,
                "provisional": provisional, "adjustment": "none" if key.startswith("index-") else config["adjust"],
                "missing_anchor": missing_anchor, "fast": (fast_key, factor_version, price_version)}

    def _calculate(self, prepared, config, clock, target, effective_clock, factors, get_process):
        stock, dates, raw = prepared["stock"], prepared["dates"], prepared["raw"]
        adjustment = prepared["adjustment"]
        chips = self._chips(stock, target, adjustment, config["parameters"],
                            {d: v for (code, d), v in factors.items()}, prepared["signature"], raw) if "chipCost" in config["metricIds"] else []
        cache_key = hashlib.sha256(json.dumps([VERSION, prepared["key"], config, effective_clock.isoformat(), target,
                                              prepared["signature"], dates, sorted(factors.items()), chips], sort_keys=True).encode()).hexdigest()
        with self.lock:
            cached = self.cache.get(cache_key)
        if cached is not None:
            return {**cached, "cutoff": clock.isoformat(timespec="seconds")}, True, None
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
        result = self._exchange(get_process(), {**config, "bars": bars, "chipRows": chips})
        return {"key": prepared["key"], **result, "date": target, "asOf": prepared["actual_time"],
                "provisional": prepared["provisional"], "adjust": adjustment, "cutoff": clock.isoformat(timespec="seconds")}, False, cache_key

    def _pipeline(self, job, codes, config, clock, target, calendar, catalog, common_key, effective_clock, state):
        process = None

        def get_process():
            nonlocal process
            if process is None:
                try:
                    process = self._launch()
                except (DataError, OSError) as exc:
                    raise AnalysisProcessError("报价指标计算进程启动失败：" + str(exc)) from exc
                with self.lock:
                    job["processes"].add(process)
                    if job["cancel"].is_set():
                        process.kill()
                        raise AnalysisProcessError("分析已取消")
            return process

        def missing(key, exc):
            return {"row": {"key": key, "date": target, "asOf": None,
                            "missing": {field: str(exc) for field in config["fields"]}}}

        try:
            while not job["cancel"].is_set():
                with self.lock:
                    start = state["next"]
                    if start >= len(codes) or job["cancel"].is_set():
                        return
                    state["next"] += FACTOR_BATCH
                    job["status"] = "running"
                batch = codes[start:start + FACTOR_BATCH]
                if start and start % 320 == 0:
                    version = self._factor_version()
                    with self.lock:
                        state["factor_version"] = version
                with self.lock:
                    factor_version = state["factor_version"]
                anchors = self.quotes._factors({catalog[c["key"]]["code"]: {target} for c in batch
                                                if c["key"] in catalog and not c["key"].startswith("index-")}) if config["adjust"] == "qfq" else {}
                prepared = []
                for descriptor in batch:
                    if job["cancel"].is_set():
                        return
                    try:
                        item = self._prepare(descriptor, catalog, config, clock, target, calendar, common_key, anchors, factor_version)
                    except (DataError, OSError, ValueError, TypeError, KeyError) as exc:
                        item = missing(descriptor["key"], exc)
                    prepared.append(item)
                needs = {}
                for item in prepared:
                    if "row" not in item and item["adjustment"] != "none" and not item["missing_anchor"]:
                        needs.setdefault(item["stock"]["code"], set()).update(item["dates"])
                if job["cancel"].is_set():
                    return
                factors = self.quotes._factors(needs) if needs else {}
                for offset, item in enumerate(prepared):
                    if job["cancel"].is_set():
                        return
                    if "row" in item:
                        self._publish(job, start + offset, item["row"], item.get("cached", False))
                        continue
                    try:
                        code = item["stock"]["code"]
                        values = {(code, day): factors[(code, day)] for day in item["dates"] if (code, day) in factors}
                        row, cached, cache_key = self._calculate(item, config, clock, target, effective_clock, values, get_process)
                    except AnalysisProcessError:
                        raise
                    except (DataError, OSError, ValueError, TypeError, KeyError) as exc:
                        self._publish(job, start + offset, missing(batch[offset]["key"], exc)["row"])
                        continue
                    self._publish(job, start + offset, row, cached, cache_key, item["fast"])
        except Exception as exc:
            self._fail(job, exc)
            raise
        finally:
            try:
                self._stop(process)
            finally:
                with self.lock:
                    job["processes"].discard(process)

    def status(self, identity):
        with self.lock:
            job = self.jobs[identity]
            return {key: value for key, value in job.items() if key not in ("rows", "cancel", "processes", "pending", "done")}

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
                job["pending"].clear()
                self._kill(job)
        return self.status(identity)

    def close(self):
        with self.lock:
            self.closed = True
            jobs = list(self.jobs.items())
        for identity, _ in jobs:
            self.cancel(identity)
        for _, job in jobs:
            job["done"].wait()
        self.pool.shutdown(wait=True, cancel_futures=True)
