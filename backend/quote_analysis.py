"""Cancellable, cache-only daily analysis. Never calls provider.stock/factors."""
from bisect import bisect_left, bisect_right
import base64
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor, as_completed
from contextlib import contextmanager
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

from market_data import DataError, TZ, valid_factor
from paths import WORKERS_DIR
from quotes import DAILY, fingerprint
from quote_memory import QuoteMemory
from runtime_support import file_fingerprints


VERSION = 5
FACTOR_BATCH = 32
DEFAULT_WORKERS = 12
MAX_WORKERS = 64
BACKGROUND_WORKERS = 2
BACKGROUND_TIMEOUT = 120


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
    def __init__(self, quotes, *, max_workers=None, cache_mb=None):
        self.quotes = quotes
        self.jobs, self.cache, self.descriptions = OrderedDict(), OrderedDict(), OrderedDict()
        self.fast_cache = OrderedDict()
        self.lock = threading.RLock()
        configured = max_workers if max_workers is not None else os.environ.get("QUOTE_ANALYSIS_WORKERS")
        if configured is None or configured == "":
            configured = min(DEFAULT_WORKERS, os.cpu_count() or 1)
        try:
            workers = int(configured)
        except (TypeError, ValueError, OverflowError):
            raise DataError("报价分析并发数须为1至64的整数（QUOTE_ANALYSIS_WORKERS）。") from None
        if isinstance(configured, bool) or str(workers) != str(configured).strip() or not 1 <= workers <= MAX_WORKERS:
            raise DataError("报价分析并发数须为1至64的整数（QUOTE_ANALYSIS_WORKERS）。")
        self.max_workers = workers
        configured_memory = cache_mb if cache_mb is not None else os.environ.get("QUOTE_ANALYSIS_CACHE_MB", "4096") or "4096"
        try:
            memory_mb = int(configured_memory)
        except (TypeError, ValueError, OverflowError):
            raise DataError("报价分析内存缓存须为0至65536的整数MB（QUOTE_ANALYSIS_CACHE_MB）。") from None
        if isinstance(configured_memory, bool) or str(memory_mb) != str(configured_memory).strip() or not 0 <= memory_mb <= 65536:
            raise DataError("报价分析内存缓存须为0至65536的整数MB（QUOTE_ANALYSIS_CACHE_MB）。")
        self.memory = QuoteMemory(memory_mb * 1024 * 1024)
        self.local = threading.local()
        self.pool = ThreadPoolExecutor(max_workers=self.max_workers, thread_name_prefix="quote-analysis")
        self.closed = False
        self.foreground_requests = 0

    def _remember(self, key, value, size):
        # Input caches obey the same cancellation boundary as result caches.
        with self.lock:
            job = getattr(self.local, "job", None)
            if not self.closed and not (job and job["cancel"].is_set()):
                self.memory.put(key, value, size)

    def _factors(self, needs, version, prefetch=()):
        """Remember resolved values AND known absences, retaining source priority."""
        if not self.memory.capacity:
            cache_status = {}
            result = self.quotes._factors(needs, cache_status=cache_status)
            if not cache_status.get("complete", False):
                self.local.factors_complete = False
            return result
        result, missing = {}, {}
        for code, dates in needs.items():
            cached = self.memory.get(("factors", code))
            coverage, values = cached[1:] if cached and cached[0] == version else (frozenset(), {})
            result.update({(code, day): values[day] for day in dates if day in values})
            uncovered = dates - coverage
            if uncovered:
                missing[code] = uncovered | (set(prefetch) - coverage)
        if not missing:
            return result
        cache_status = {}
        loaded = self.quotes._factors(missing, cache_status=cache_status)
        if not cache_status.get("complete", False):
            self.local.factors_complete = False
        for code, dates in missing.items():
            additions = {day: loaded[(code, day)] for day in dates if (code, day) in loaded}
            with self.lock:
                cached = self.memory.get(("factors", code))
                coverage, values = cached[1:] if cached and cached[0] == version else (frozenset(), {})
                coverage = coverage | dates
                values = {**values, **additions}
                # Date strings, set/dict slots and numeric objects are included.
                if cache_status.get("complete", False):
                    self._remember(("factors", code), (version, coverage, values),
                                   1024 + len(coverage) * 192 + len(values) * 128)
            result.update({(code, day): additions[day] for day in needs[code] if day in additions})
        return result

    @staticmethod
    def _launch():
        executable = shutil.which("node")
        if not executable:
            raise DataError("报价指标分析需要Node.js，请安装后重启服务。")
        return subprocess.Popen([executable, str(WORKERS_DIR / "quote-analysis-worker.cjs")], stdin=subprocess.PIPE,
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

    def _daily(self, stock, clock, target, history_limit=None, packed=False):
        ex, code = stock["exchange"], stock["code"][:6]
        path = self.quotes.provider.home / "vipdoc" / ex / "lday" / f"{ex}{code}.day"
        before = fingerprint(path)
        identity = ("daily", str(path))
        cached = self.memory.get(identity) if self.memory.capacity else None
        if cached and cached[0] == before:
            rows = cached[1]
        else:
            rows = self.quotes._read(path, DAILY)
            rows = rows[np.argsort(rows["date"], kind="stable")]
            rows.flags.writeable = False
            if fingerprint(path) != before:
                raise DataError("本地日线正在更新，请刷新分析。")
            self._remember(identity, (before, rows), rows.nbytes + 1024)
        limit = int(min(target, (clock.date() - dt.timedelta(days=clock.hour < 15)).isoformat()).replace("-", ""))
        end = int(np.searchsorted(rows["date"], limit, side="right"))
        raw = {}
        start = max(0, end - history_limit) if history_limit else 0
        ordered = rows[start:end]
        if packed:
            record_dates = [daily_date(value) for value in ordered["date"].tolist()]
            raw = {"records": ordered, "recordDates": record_dates, "intraday": None}
            raw_dates = {day for day in record_dates if day is not None}
        else:
            # Chart/chip consumers still need individual raw bars.
            for value, opening, high, low, close, amount, volume, _ in ordered.tolist():
                day = daily_date(value)
                if day is None:
                    continue
                o, h, l, c = (value / 100 for value in (opening, high, low, close))
                valid = l > 0 and l <= min(o, c) and h >= max(o, c)
                raw[day] = {"date": day, "time": "15:00", "o": o if valid else None, "h": h if valid else None,
                            "l": l if valid else None, "c": c if valid else None, "v": volume if valid else None,
                            "amount": amount if valid and math.isfinite(amount) and amount >= 0 else None}
            raw_dates = set(raw)
        actual_time = target + "T15:00:00+08:00" if target in raw_dates else None
        provisional = False
        # Only latest can include a partial day. Exact historical rows never fall back.
        if target == clock.date().isoformat() and clock.hour < 15:
            try:
                quote = self.quotes._raw(stock, clock, False)
                if quote["date"] == target:
                    intraday = {"date": target, "time": "15:00", "o": quote["open"], "h": quote["high"], "l": quote["low"],
                                "c": quote["latest"], "v": quote["volume"], "amount": quote["amount"]}
                    if packed:
                        raw["intraday"] = intraday
                    else:
                        raw[target] = intraday
                    raw_dates.add(target)
                    actual_time, provisional = quote["asOf"], True
            except DataError:
                pass
        if fingerprint(path) != before:
            raise DataError("本地日线正在更新，请刷新分析。")
        if packed:
            raw["dates"] = raw_dates
        minute_path = path.parent.parent / "fzline" / f"{ex}{code}.lc5"
        return raw, actual_time, provisional, (before, fingerprint(minute_path))

    def _chips(self, stock, target, adjustment, parameters, factors, signature, raw):
        years = list(dict.fromkeys([str(self.quotes.clock().astimezone(TZ).year), target[:4]]))
        if parameters.get("chipSource", "local") == "tushare":
            from chip_costs import FIELDS, validate_rows
            for year in years:
                path = self.quotes.provider.cache_dir / "chip-costs" / f"{stock['code']}-{year}.json"
                data = self.quotes._json(path)
                if data.get("version") != 1 or data.get("code") != stock["code"] or data.get("source") != "Tushare cyq_perf":
                    continue
                try:
                    rows = [row for row in validate_rows(data.get("rows")) if row["date"] == target]
                except DataError:
                    continue
                if not rows:
                    continue
                factor = factors.get(target) if adjustment != "none" else 1
                if not factor:
                    return []
                scale = factor if adjustment == "hfq" else 1
                return [{**row, **{field: row[field] * scale if row[field] is not None and math.isfinite(row[field] * scale) else None for field in FIELDS}} for row in rows]
            return []
        days = sorted(raw)[-(481 + parameters.get("chipLookback", 120)):]
        values = {day: factors[day] for day in days if day in factors} if adjustment != "none" else {}
        candidates = [values, {day: float(value) for day, value in values.items()}]
        required = set(days) | ({target} if adjustment == "qfq" else set())
        for year in years:
            if adjustment != "none":
                factor_file = self.quotes._json(self.quotes.provider.cache_dir / f"{stock['code']}-{year}.json")
                if factor_file.get("source") == "Tushare" and factor_file.get("code") == stock["code"] and isinstance(factor_file.get("factors"), dict):
                    valid_map = {day: val for day, val in factor_file["factors"].items() if valid_factor(day, val)}
                    if required and all(day in factors and valid_map.get(day) == factors[day] for day in required):
                        candidates.append(valid_map)
                        candidates.append({day: float(val) for day, val in valid_map.items()})
        digests = {hashlib.sha256(json.dumps(candidate, sort_keys=True).encode()).hexdigest() for candidate in candidates}
        for year in years:
            path = self.quotes.provider.cache_dir / "chip-costs/local" / f"{stock['code']}-{year}-{adjustment}-{parameters.get('chipLookback', 120)}.json"
            data = self.quotes._json(path)
            saved = data.get("signature", [])
            if data.get("version") == 1 and len(saved) == 5 and saved[:2] == list(signature[0] or ()) and saved[2] == target and saved[3] == target and saved[4] in digests:
                return [row for row in data.get("rows", []) if row.get("date", "") <= target]
        return []

    def _factor_version(self):
        directory = self.quotes.provider.cache_dir
        paths = [*directory.glob("*.json"), *(directory / "days").glob("*.json"), self.quotes.factor_path,
                 self.quotes.factor_path.with_name(self.quotes.factor_path.name + "-wal")]
        return hashlib.sha256(json.dumps(sorted(file_fingerprints(paths).items())).encode()).hexdigest()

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

    @contextmanager
    def foreground(self):
        """Foreground requests interrupt speculative work before using resources."""
        with self.lock:
            self.foreground_requests += 1
            for identity, job in self.jobs.items():
                if job["background"] and not job["done"].is_set():
                    self.cancel(identity)
        try:
            yield
        finally:
            with self.lock:
                self.foreground_requests -= 1

    def start(self, payload):
        background = payload.get("background", False)
        if type(background) is not bool:
            raise DataError("background 须为布尔值。")
        if background:
            return self._start(payload, background=True)
        with self.foreground():
            return self._start(payload, background=False)

    def _start(self, payload, *, background):
        if background:
            with self.lock:
                if not self.memory.capacity:
                    raise DataError("分析输入缓存已关闭，暂不预热。")
                if self.foreground_requests or any(not job["done"].is_set() for job in self.jobs.values()):
                    raise DataError("分析服务正在处理前台请求或等待旧任务退出，暂不预热。")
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
        if background and (payload.get("date") in (None, "", "latest") or not fields):
            raise DataError("后台预热需要明确的已收盘交易日和分析字段。")
        clock, target = self.quotes.context(payload)
        calendar = self.quotes.calendar(clock)["dates"]
        if target is None:
            closed = [day for day in calendar if day < clock.date().isoformat()] if clock.hour < 15 else calendar
            target = closed[-1] if closed else (calendar[-1] if calendar else clock.date().isoformat())
        config = {"parameters": parameters, "metricIds": metric_ids, "fields": fields, "adjust": adjustment,
                  "latest": payload.get("date") in (None, "", "latest")}
        identity = uuid.uuid4().hex
        job = {"id": identity, "status": "queued", "total": len(codes), "completed": 0, "cached": 0, "date": target,
               "background": background,
               "asOf": clock.isoformat(timespec="seconds"), "rows": [], "cancel": threading.Event(),
               "processes": set(), "pending": {}, "done": threading.Event(), "_expiry": None}
        with self.lock:
            if self.closed:
                raise DataError("报价分析服务已关闭。")
            if background and (self.foreground_requests or any(not j["done"].is_set() for j in self.jobs.values())):
                raise DataError("分析服务正在处理前台请求或等待旧任务退出，暂不预热。")
            if sum(j["status"] in ("queued", "running") for j in self.jobs.values()) >= 4:
                raise DataError("分析任务繁忙，请取消旧任务后重试。")
            self.jobs[identity] = job
            if background:
                job["_expiry"] = threading.Timer(BACKGROUND_TIMEOUT, self._expire_background, args=(identity,))
                job["_expiry"].daemon = True
                job["_expiry"].start()
            for key in list(self.jobs):
                if len(self.jobs) <= 24:
                    break
                if self.jobs[key]["done"].is_set():
                    del self.jobs[key]
        threading.Thread(target=self._run, args=(job, codes, config, clock, target, calendar), daemon=True).start()
        return self.status(identity)

    def _expire_background(self, identity):
        with self.lock:
            if identity in self.jobs and not self.jobs[identity]["done"].is_set():
                self.cancel(identity)

    def _run(self, job, codes, config, clock, target, calendar):
        futures = []
        workers = min(self.max_workers, BACKGROUND_WORKERS) if job["background"] else self.max_workers
        try:
            if job["cancel"].is_set():
                return
            catalog = {s["key"]: s for s in self.quotes.provider.catalog()["stocks"]}
            if self.quotes.boards and any(c["key"].startswith("index-") for c in codes):
                try:
                    catalog.update({"index-" + s["id"].replace(":", "-"): {**s, "key": "index-" + s["id"].replace(":", "-")}
                                    for s in self.quotes.boards.catalog()["indices"]})
                except DataError:
                    pass
            if config["latest"] and target != clock.date().isoformat():
                # Daily calendars can lag an intraday quote. Share the local snapshot clock.
                latest = {"next": 0, "target": target}
                keys = list(dict.fromkeys(c["key"] for c in codes))
                stocks = [catalog[key] for key in keys if key in catalog]
                saved = [(stock, self.memory.get(("latest-date", stock["exchange"], stock["code"])))
                         for stock in stocks] if self.memory.capacity else [(stock, None) for stock in stocks]
                paths = {}
                for stock, cached in saved:
                    if cached:
                        root = self.quotes.provider.home / "vipdoc" / stock["exchange"]
                        stem = stock["exchange"] + stock["code"][:6]
                        paths[stock["key"]] = (root / "lday" / (stem + ".day"), root / "fzline" / (stem + ".lc5"))
                versions = file_fingerprints([path for pair in paths.values() for path in pair]) if len(paths) >= 64 else None
                pending = []
                for stock, cached in saved:
                    signature = None
                    if cached:
                        pair = paths[stock["key"]]
                        if versions is None:
                            signature = tuple(fingerprint(path) for path in pair)
                        else:
                            signature = tuple(tuple(versions[str(path)]) if versions[str(path)] is not None else None for path in pair)
                    if cached and cached[0] == signature and cached[1] <= clock < cached[2]:
                        latest["target"] = max(latest["target"], cached[3] or target)
                    else:
                        pending.append(stock)

                def read_latest():
                    self.local.job = job
                    try:
                        while not job["cancel"].is_set():
                            with self.lock:
                                start = latest["next"]
                                if start >= len(pending) or latest["target"] == clock.date().isoformat():
                                    return
                                latest["next"] += FACTOR_BATCH
                            for stock in pending[start:start + FACTOR_BATCH]:
                                if job["cancel"].is_set():
                                    return
                                try:
                                    snapshot = self.quotes.latest_date(stock, clock)
                                    if snapshot[1] < snapshot[2]:
                                        self._remember(("latest-date", stock["exchange"], stock["code"]), snapshot, 1024)
                                    with self.lock:
                                        latest["target"] = max(latest["target"], snapshot[3] or target)
                                        if latest["target"] == clock.date().isoformat():
                                            return
                                except (DataError, OSError):
                                    pass
                    finally:
                        self.local.job = None

                for _ in range(min(workers, math.ceil(len(pending) / FACTOR_BATCH))):
                    futures.append(self.pool.submit(read_latest))
                for future in as_completed(futures):
                    future.result()
                futures.clear()
                if job["cancel"].is_set():
                    return
                target = latest["target"]
                if target not in calendar:
                    calendar = sorted([*calendar, target])
            close_time = dt.datetime.combine(dt.date.fromisoformat(target), dt.time(15), TZ)
            effective_clock = min(clock.replace(minute=clock.minute // 5 * 5, second=0, microsecond=0), close_time)
            common_key = hashlib.sha256(json.dumps([VERSION, config, effective_clock.isoformat(), target, calendar], sort_keys=True).encode()).hexdigest()
            batch_size = min(FACTOR_BATCH, max(1, math.ceil(len(codes) / workers)))
            state = {"next": 0, "batch_size": batch_size, "factor_refresh": 320, "factor_version": self._factor_version()}
            # Prefetch may inspect cached future factors, while the calculation
            # calendar and all inputs remain strictly bounded by this job's cutoff.
            available = self.quotes.calendar()["dates"] if self.memory.capacity and config["adjust"] == "qfq" else calendar
            position = bisect_left(available, target)
            state["factor_dates"] = available[max(0, position - 1):position + 2]
            with self.lock:
                if job["cancel"].is_set():
                    return
                job["date"] = target
                for _ in range(min(workers, math.ceil(len(codes) / batch_size))):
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
            if job["_expiry"]:
                job["_expiry"].cancel()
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
            cacheable = getattr(self.local, "factors_complete", True)
            if job["background"] and cacheable and (cache_key or fast):
                # Speculation uses the byte budget instead of displacing the
                # foreground's bounded result indexes. Promotion happens on use.
                size = 4096 + len(json.dumps(row, ensure_ascii=False)) * 4
                if cache_key:
                    self._remember(("prewarm-result", cache_key), row, size)
                if fast:
                    self._remember(("prewarm-fast", fast[0]), (*fast[1:], row), size + 256)
            if cache_key and cacheable and not job["background"]:
                self.cache[cache_key] = row
                while len(self.cache) > 18000:
                    self.cache.popitem(last=False)
            if fast and cacheable and not job["background"]:
                self.fast_cache[fast[0]] = (*fast[1:], row)
                while len(self.fast_cache) > 18000:
                    self.fast_cache.popitem(last=False)
            job["pending"][ordinal] = row, cached
            while job["completed"] in job["pending"]:
                value, hit = job["pending"].pop(job["completed"])
                job["rows"].append(value)
                job["completed"] += 1
                job["cached"] += int(hit)

    def _prepare(self, descriptor, catalog, config, clock, target, calendar, common_key, anchors, factor_version, *, packed=True):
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
        warmed = self.memory.get(("prewarm-fast", fast_key)) if not fast or fast[:2] != (factor_version, price_version) else None
        fast = warmed or fast
        if fast and fast[:2] == (factor_version, price_version) and "chipCost" not in config["metricIds"]:
            return {"row": {**fast[2], "cutoff": clock.isoformat(timespec="seconds")}, "cached": True,
                    **({"fast": (fast_key, *fast[:2])} if warmed else {})}
        missing_anchor = config["adjust"] == "qfq" and not key.startswith("index-") and (stock["code"], target) not in anchors
        needs_volume_history = "indicators" in config["fields"] and any(metric in ("volume", "amount") for metric in config["metricIds"])
        history_limit = 1 if missing_anchor and not needs_volume_history else 38 if "indicators" not in config["fields"] and "streak" not in config["fields"] else None
        adjustment = "none" if key.startswith("index-") else config["adjust"]
        anchor = anchors.get((stock["code"], target)) if adjustment == "qfq" else 1
        series_key = ("adjusted", key, adjustment, json.dumps(anchor), history_limit)
        intraday_clock = clock.replace(minute=clock.minute // 5 * 5, second=0, microsecond=0).isoformat() if target == clock.date().isoformat() and clock.hour < 15 else None
        source = (price_version, factor_version, intraday_clock)
        price_only_missing = missing_anchor and ("indicators" not in config["fields"] or set(config["metricIds"]) <= {"macd"})
        base = self.memory.get(series_key) if packed and self.memory.capacity and not price_only_missing and getattr(self.local, "factors_complete", True) else None
        if base and base["source"] != source:
            base = None
        metadata = {"key": key, "stock": stock, "adjustment": adjustment, "missing_anchor": missing_anchor,
                    "packed": packed, "fast": (fast_key, factor_version, price_version),
                    "series_key": series_key, "series_source": source, "calendar": calendar, "target": target}
        if base and base["target"] == target and base["calendar"] == calendar and "chipCost" not in config["metricIds"]:
            return {**metadata, "series": base, "raw": None, "dates": base["dates"], "signature": base["signature"],
                    "actual_time": base["actual_time"], "provisional": base["provisional"]}
        if (base and history_limit is None and intraday_clock is None and target > base["target"]
                and base["earliest_raw"] is not None and "chipCost" not in config["metricIds"]
                and (base["target_present"] or base["target"] in calendar)
                and base["calendar"] == calendar[:bisect_right(calendar, base["target"])]):
            daily_path = root / "lday" / (stem + ".day")
            daily = self.memory.get(("daily", str(daily_path)))
            if daily and daily[0] == price_version[0]:
                rows = daily[1]
                start = np.searchsorted(rows["date"], int(base["target"].replace("-", "")), side="right")
                end = np.searchsorted(rows["date"], int(target.replace("-", "")), side="right")
                tail = rows[start:end]
                record_dates = [daily_date(value) for value in tail["date"].tolist()]
                raw_dates = {day for day in record_dates if day is not None}
                additional = sorted(set(calendar[bisect_right(calendar, base["target"]):]) | raw_dates | {target})
                dates = [*base["dates"], *additional][-12001:]
                if fingerprint(daily_path) == price_version[0]:
                    return {**metadata, "raw": {"records": tail, "recordDates": record_dates, "dates": raw_dates, "intraday": None},
                            "dates": dates, "signature": price_version, "actual_time": target + "T15:00:00+08:00" if target in raw_dates else None,
                            "provisional": False, "series_base": base, "incremental": True, "factor_dates": additional,
                            "earliest_raw": base["earliest_raw"], "target_present": target in raw_dates}
        raw, actual_time, provisional, signature = self._daily(stock, clock, target, history_limit, packed)
        raw_dates = raw["dates"] if packed else set(raw)
        earliest = min(raw_dates, default=target)
        dates = sorted(set(calendar[bisect_left(calendar, earliest):bisect_right(calendar, target)]) | raw_dates | {target})[-12001:]
        if "indicators" not in config["fields"] and "streak" not in config["fields"]:
            dates = dates[-38:]
        source = (signature, factor_version, intraday_clock)
        return {**metadata, "raw": raw, "dates": dates, "signature": signature, "actual_time": actual_time,
                "provisional": provisional, "series_source": source,
                "earliest_raw": min(raw_dates, default=None), "target_present": target in raw_dates,
                "series_base": base if base and base["source"] == source else None}

    @staticmethod
    def _adjust_values(raw, dates, factors, adjustment, anchor, code):
        """Match scalar division/multiplication order, including missing/overflow."""
        values = np.full((len(dates), 6), np.nan, dtype="<f8")
        records = raw["records"]
        if len(records) and dates:
            packed = np.fromiter((int(day.replace("-", "")) for day in dates), dtype="<u4")
            positions = np.searchsorted(records["date"], packed, side="right") - 1
            present = (positions >= 0) & (records["date"][np.maximum(positions, 0)] == packed)
            selected = records[positions[present]]
            valid = ((selected["low"] > 0) & (selected["low"] <= np.minimum(selected["open"], selected["close"]))
                     & (selected["high"] >= np.maximum(selected["open"], selected["close"])))
            scales = []
            for index in np.flatnonzero(present):
                factor = factors.get((code, dates[index])) if adjustment != "none" else 1
                scale = factor / anchor if factor and anchor else None
                scales.append(scale if scale and math.isfinite(scale) else np.nan)
            with np.errstate(over="ignore", invalid="ignore", under="ignore"):
                prices = np.column_stack([selected[field] for field in ("open", "high", "low", "close")]).astype("<f8") / 100
                prices *= np.asarray(scales)[:, None]
            prices[~valid] = np.nan
            prices[~np.isfinite(prices)] = np.nan
            values[present, :4] = prices
            values[present, 4] = np.where(valid, selected["volume"], np.nan)
            amount = selected["amount"].astype("<f8")
            values[present, 5] = np.where(valid & np.isfinite(amount) & (amount >= 0), amount, np.nan)
        intraday = raw["intraday"]
        if intraday:
            index = bisect_left(dates, intraday["date"])
            if index < len(dates) and dates[index] == intraday["date"]:
                factor = factors.get((code, intraday["date"])) if adjustment != "none" else 1
                scale = factor / anchor if factor and anchor else None
                for column, field in enumerate(("o", "h", "l", "c", "v", "amount")):
                    value = intraday[field]
                    if column < 4:
                        value = value * scale if value is not None and scale else None
                    values[index, column] = value if value is not None and math.isfinite(value) else np.nan
        return values

    def _series(self, prepared, factors, anchor):
        """Cache adjusted prices independently of indicator parameters and fields."""
        dates, base = tuple(prepared["dates"]), prepared.get("series_base")
        left = right = old_left = old_right = 0
        if base and dates:
            left, right = bisect_left(dates, base["dates"][0]), bisect_right(dates, base["dates"][-1])
            old_left, old_right = bisect_left(base["dates"], dates[0]), bisect_right(base["dates"], dates[-1])
            if dates[left:right] != base["dates"][old_left:old_right]:
                left = right = 0
        if base and left == 0 and right == len(dates):
            values = base["values"][old_left:old_right].copy()
            # Each row is 48 bytes, exactly 64 base64 characters without padding.
            encoded = base["records"][old_left * 64:old_right * 64]
        else:
            values = np.full((len(dates), 6), np.nan, dtype="<f8")
            if right > left:
                values[left:right] = base["values"][old_left:old_right]
            missing = [*range(left), *range(right, len(dates))]
            values[missing] = self._adjust_values(prepared["raw"], [dates[index] for index in missing], factors,
                                                   prepared["adjustment"], anchor, prepared["stock"]["code"])
            encoded = base64.b64encode(values.tobytes()).decode("ascii")
        values.flags.writeable = False
        identity = hashlib.sha256(json.dumps([VERSION, prepared["series_key"], prepared["series_source"], dates], sort_keys=True).encode()).hexdigest()
        series = {"source": prepared["series_source"], "dates": dates, "values": values, "records": encoded,
                  "digest": identity, "calendar": prepared["calendar"], "target": prepared["target"],
                  "earliest_raw": prepared["earliest_raw"], "target_present": prepared["target_present"],
                  "signature": prepared["signature"], "actual_time": prepared["actual_time"], "provisional": prepared["provisional"]}
        if getattr(self.local, "factors_complete", True):
            self._remember(prepared["series_key"], series,
                           values.nbytes + len(encoded) + len(dates) * 8 + len(prepared["calendar"]) * 8 + 4096)
        return series

    def _calculate(self, prepared, config, clock, target, effective_clock, factors, get_process, get_empty_result=None):
        stock, dates, raw = prepared["stock"], prepared["dates"], prepared["raw"]
        adjustment = prepared["adjustment"]
        chips = self._chips(stock, target, adjustment, config["parameters"],
                            {d: v for (code, d), v in factors.items()}, prepared["signature"],
                            raw["dates"] if prepared["packed"] else raw) if "chipCost" in config["metricIds"] else []
        anchor = factors.get((stock["code"], target)) if adjustment == "qfq" else 1
        price_only = "indicators" not in config["fields"] or set(config["metricIds"]) <= {"macd"}
        if "series" in prepared or prepared.get("incremental") or (prepared["packed"] and self.memory.capacity and getattr(self.local, "factors_complete", True)
                                    and not (adjustment == "qfq" and anchor is None and price_only and get_empty_result)):
            series = prepared.get("series") or self._series(prepared, factors, anchor)
            cache_key = hashlib.sha256(json.dumps([VERSION, prepared["key"], config, effective_clock.isoformat(), target,
                                                  series["digest"], chips], sort_keys=True).encode()).hexdigest()
            with self.lock:
                cached = (self.cache.get(cache_key) or self.memory.get(("prewarm-result", cache_key))) if getattr(self.local, "factors_complete", True) else None
            if cached is not None:
                return {**cached, "cutoff": clock.isoformat(timespec="seconds")}, True, None
            result = self._exchange(get_process(), {**config, "chipRows": chips,
                                    "series": {"records": series["records"], "dates": series["dates"]}})
            return {"key": prepared["key"], **result, "date": target, "asOf": prepared["actual_time"],
                    "provisional": prepared["provisional"], "adjust": adjustment, "cutoff": clock.isoformat(timespec="seconds")}, False, cache_key
        cache_key = hashlib.sha256(json.dumps([VERSION, prepared["key"], config, effective_clock.isoformat(), target,
                                              prepared["signature"], dates, sorted(factors.items()), chips], sort_keys=True).encode()).hexdigest()
        with self.lock:
            cached = self.cache.get(cache_key) or (self.memory.get(("prewarm-result", cache_key)) if getattr(self.local, "factors_complete", True) else None)
        if cached is not None:
            return {**cached, "cutoff": clock.isoformat(timespec="seconds")}, True, None
        anchor = factors.get((stock["code"], target)) if adjustment == "qfq" else 1
        # Without the qfq anchor every adjusted price is missing. MACD, windows
        # and streaks then have the same missing result regardless of raw volume
        # or history length. Reuse only this price-only case within the lane.
        price_only = "indicators" not in config["fields"] or set(config["metricIds"]) <= {"macd"}
        if adjustment == "qfq" and anchor is None and price_only and get_empty_result:
            result = copy.deepcopy(get_empty_result())
            return {"key": prepared["key"], **result, "date": target, "asOf": prepared["actual_time"],
                    "provisional": prepared["provisional"], "adjust": adjustment, "cutoff": clock.isoformat(timespec="seconds")}, False, cache_key
        if prepared["packed"]:
            # NumPy and base64 handle the bulk transfer in native code. The lane's
            # Node process expands and adjusts these records without Python's GIL.
            scales = {}
            for (_, day), value in factors.items():
                scale = value / anchor if anchor else None
                scales[day] = scale if scale is not None and math.isfinite(scale) else None
            command = {**config, "chipRows": chips, "daily": {"records": base64.b64encode(raw["records"].tobytes()).decode("ascii"),
                       "recordDates": raw["recordDates"], "intraday": raw["intraday"], "dates": dates,
                       "adjust": adjustment, "scales": scales}}
            result = self._exchange(get_process(), command)
            return {"key": prepared["key"], **result, "date": target, "asOf": prepared["actual_time"],
                    "provisional": prepared["provisional"], "adjust": adjustment, "cutoff": clock.isoformat(timespec="seconds")}, False, cache_key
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
        empty_result = None
        self.local.job = job
        nearby = state["factor_dates"]

        def get_process():
            nonlocal process
            if process is None:
                with self.lock:
                    if job["cancel"].is_set():
                        raise AnalysisProcessError("分析已取消")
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

        def get_empty_result():
            nonlocal empty_result
            if empty_result is None:
                bar = {"date": target, "time": "15:00", "o": None, "h": None, "l": None, "c": None,
                       "v": None, "amount": None, "previousClose": None, "adjacent": False}
                empty_result = self._exchange(get_process(), {**config, "bars": [bar], "chipRows": []})
            return empty_result

        def missing(key, exc):
            return {"row": {"key": key, "date": target, "asOf": None,
                            "missing": {field: str(exc) for field in config["fields"]}}}

        try:
            while not job["cancel"].is_set():
                with self.lock:
                    start = state["next"]
                    if start >= len(codes) or job["cancel"].is_set():
                        return
                    state["next"] += state["batch_size"]
                    job["status"] = "running"
                    refresh_factors = start >= state["factor_refresh"]
                    if refresh_factors:
                        state["factor_refresh"] = start + 320
                batch = codes[start:start + state["batch_size"]]
                if refresh_factors:
                    version = self._factor_version()
                    with self.lock:
                        state["factor_version"] = version
                with self.lock:
                    factor_version = state["factor_version"]
                self.local.factors_complete = True
                anchors = self._factors({catalog[c["key"]]["code"]: {target} for c in batch
                                        if c["key"] in catalog and not c["key"].startswith("index-")}, factor_version, nearby) if config["adjust"] == "qfq" else {}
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
                    if "row" not in item and "series" not in item and item["adjustment"] != "none" and not item["missing_anchor"]:
                        needs.setdefault(item["stock"]["code"], set()).update(item.get("factor_dates", item["dates"]))
                if job["cancel"].is_set():
                    return
                factors = self._factors(needs, factor_version) if needs else {}
                for offset, item in enumerate(prepared):
                    if job["cancel"].is_set():
                        return
                    if "row" in item:
                        self._publish(job, start + offset, item["row"], item.get("cached", False), fast=item.get("fast"))
                        continue
                    try:
                        code = item["stock"]["code"]
                        values = {} if "series" in item else {(code, day): factors[(code, day)] for day in item.get("factor_dates", item["dates"]) if (code, day) in factors}
                        row, cached, cache_key = self._calculate(item, config, clock, target, effective_clock, values, get_process, get_empty_result)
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
                self.local.job = None

    def status(self, identity):
        with self.lock:
            job = self.jobs[identity]
            return {key: value for key, value in job.items() if key not in ("rows", "cancel", "processes", "pending", "done", "_expiry")}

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
            if job["_expiry"]:
                job["_expiry"].cancel()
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
        self.memory.clear()
