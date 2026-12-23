"""Versioned market breadth: read-only TDX data, shared Node formulas, compact caches."""
from __future__ import annotations

import base64
from bisect import bisect_left, bisect_right
from collections import OrderedDict
from contextlib import closing
import copy
import datetime as dt
from decimal import Decimal
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import threading
import time
import uuid
import zlib

import numpy as np

from csv_exports import csv_bytes
from factor_sync import cached_day_factors, day_cache_signature, fetch_day_factors
from factor_cache import import_factor_files
from factor_policy import next_update, updated_today, updates_allowed
from market_data import CHART_PERIODS, DataError, TZ, adjust_bars, now, read_minute_bars
from market_stats import StatsNotReady, stock_scope
from paths import BACKEND_DIR, CACHE_DIR, FRONTEND_DIR, WORKERS_DIR
from runtime_support import NetworkGate, file_fingerprints, redact
from search_utils import matches_stock, normalize_search, without_search_pinyin

BITS = {"ready": 1, "bull": 2, "bear": 4, "neutral": 8, "crossReady": 16, "golden": 32,
        "dead": 64, "overbought": 128, "oversold": 256, "high": 512, "low": 1024,
        "volumeHigh": 2048, "volumeLow": 4096}
AXES = tuple(BITS)
DAILY_PRICE_VERSION = 1
LABELS = {"bull": "多头", "bear": "空头", "neutral": "中性", "golden": "金叉", "dead": "死叉",
          "overbought": "超买", "oversold": "超卖", "high": "新高", "low": "新低", "volumeHigh": "天量", "volumeLow": "地量"}


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False,
                                     separators=(",", ":")).encode()).hexdigest()


def packed(value):
    return zlib.compress(json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode(), 3)


def unpacked(value):
    return json.loads(zlib.decompress(value))


def point_key(date, time, period):
    if period == "week":
        year, week, _ = dt.date.fromisoformat(date).isocalendar()
        return f"{year}-W{week:02}"
    return date[:7] if period == "month" else date + " " + time


class Cancelled(Exception):
    pass


class IndicatorStats:
    def __init__(self, provider, cache_path=None, clock=now, node_path=None, factor_fetcher=None):
        self.provider, self.clock = provider, clock
        self.path = Path(cache_path) if cache_path else CACHE_DIR / "indicator-stats.sqlite"
        self.node_path = node_path
        self.factor_fetcher = factor_fetcher
        self.network_gate = getattr(provider, "network_gate", None) or NetworkGate()
        self.lock, self.build_lock = threading.RLock(), threading.Lock()
        self.jobs, self.latest, self.snapshots = {}, {}, OrderedDict()
        self.descriptions, self.aggregates, self.detail_cache = OrderedDict(), OrderedDict(), OrderedDict()
        self.daily_breadth_cache = OrderedDict()
        self.daily_price_cache = OrderedDict()
        self.stock_match_cache = OrderedDict()
        self.processes = {}
        self.workers = []
        from industry_breadth import IndustryBreadth
        self.industry_breadth = IndustryBreadth(self)
        from list_breadth import ListBreadth
        self.list_breadth = ListBreadth(self)
        from industry_indices import IndustryIndices
        self.industry_indices = IndustryIndices(self)
        from bank_resonance import BankResonance
        self.bank_resonance = BankResonance(self)
        from comparison_stats import ComparisonStats
        self.comparison_stats = ComparisonStats(self)
        self.boards = None
        self.formula_version = digest([
            ("indicator-stats-core.js", (FRONTEND_DIR / "indicator-stats-core.js").read_text(encoding="utf-8")),
            ("chart-indicators.js", (FRONTEND_DIR / "chart-indicators.js").read_text(encoding="utf-8")),
            ("indicator-parameters.js", (FRONTEND_DIR / "indicator-parameters.js").read_text(encoding="utf-8")),
            ("cycle_periods.py", (BACKEND_DIR / "cycle_periods.py").read_text(encoding="utf-8")),
        ])

    def boards_reader(self):
        if self.boards is not None:
            return self.boards
        from board_indices import BoardIndices
        self.boards = BoardIndices(self.provider.home, clock=self.clock, industry=self.industry_indices,
                                   provider=self.provider, bank_resonance=self.bank_resonance)
        return self.boards

    def _connect(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=30)
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=NORMAL")
        db.executescript("""
            CREATE TABLE IF NOT EXISTS raw_sources (id TEXT PRIMARY KEY, payload BLOB);
            CREATE TABLE IF NOT EXISTS raw_inputs (id TEXT PRIMARY KEY, signature TEXT, source TEXT, meta TEXT);
            CREATE TABLE IF NOT EXISTS results (id TEXT PRIMARY KEY, spec TEXT, source TEXT, payload BLOB);
            CREATE INDEX IF NOT EXISTS results_spec ON results(spec);
            CREATE TABLE IF NOT EXISTS factors (code TEXT, date TEXT, value REAL, fetched TEXT, PRIMARY KEY(code,date));
            CREATE INDEX IF NOT EXISTS factors_date_cover ON factors(date,code,value,fetched);
            CREATE TABLE IF NOT EXISTS factor_revisions (code TEXT PRIMARY KEY, revision INTEGER NOT NULL);
            CREATE TRIGGER IF NOT EXISTS factors_revision_insert AFTER INSERT ON factors BEGIN
                INSERT INTO factor_revisions VALUES (NEW.code,1)
                ON CONFLICT(code) DO UPDATE SET revision=revision+1;
            END;
            CREATE TRIGGER IF NOT EXISTS factors_revision_update AFTER UPDATE ON factors
                WHEN OLD.code IS NOT NEW.code OR OLD.date IS NOT NEW.date OR OLD.value IS NOT NEW.value BEGIN
                INSERT INTO factor_revisions VALUES (OLD.code,1)
                ON CONFLICT(code) DO UPDATE SET revision=revision+1;
                INSERT INTO factor_revisions VALUES (NEW.code,1)
                ON CONFLICT(code) DO UPDATE SET revision=revision+1;
            END;
            CREATE TRIGGER IF NOT EXISTS factors_revision_delete AFTER DELETE ON factors BEGIN
                INSERT INTO factor_revisions VALUES (OLD.code,1)
                ON CONFLICT(code) DO UPDATE SET revision=revision+1;
            END;
            CREATE TABLE IF NOT EXISTS factor_imports (path TEXT PRIMARY KEY, signature TEXT, dates TEXT);
            CREATE TABLE IF NOT EXISTS factor_sources (date TEXT PRIMARY KEY, signature TEXT);
            CREATE TABLE IF NOT EXISTS completed_snapshots
                (identity TEXT PRIMARY KEY, spec TEXT, consumer TEXT, used_at INTEGER, payload BLOB);
        """)
        return db

    def _reusable_snapshot(self, snapshot, fingerprints, catalog_hash, clock, adjustment):
        return (snapshot and snapshot.get("dailyPriceVersion") == DAILY_PRICE_VERSION
                and snapshot["year"] == clock.year and snapshot["fingerprints"] == fingerprints
                and snapshot["catalogHash"] == catalog_hash and not self._due(snapshot)
                and snapshot["factorFiles"] == self._factor_files(snapshot["stocks"], clock.year, adjustment,
                                                                  snapshot.get("factorDays", ()))
                and self._cycle_factors_current(snapshot))

    def _cycle_factors_current(self, snapshot):
        if snapshot["config"]["period"] != "cycle" or snapshot["config"]["adjust"] == "none":
            return True
        if "cycleFactorDates" not in snapshot:
            return False
        with closing(self._connect()) as db:
            return snapshot["cycleFactorSignature"] == digest({key: self._factors(db, snapshot["stocks"][key]["code"], set(dates))
                                                               for key, dates in snapshot["cycleFactorDates"].items()})

    def _cached_status(self, job_id):
        self.jobs[job_id].update(cacheHit=True, cached=self.jobs[job_id]["success"])
        return self.status(job_id)

    def _load_completed(self, identity, fingerprints, catalog_hash, clock, adjustment):
        with closing(self._connect()) as db:
            row = db.execute("SELECT payload FROM completed_snapshots WHERE identity=?", (identity,)).fetchone()
            if not row:
                return None
            try:
                stored = unpacked(row[0])
                snapshot, job = stored["snapshot"], stored["job"]
                if snapshot["identity"] != identity or not self._reusable_snapshot(snapshot, fingerprints, catalog_hash, clock, adjustment):
                    return None
                data = base64.b64decode(snapshot["aggregate"], validate=True)
                shape = (len(snapshot["points"]), len(snapshot["metrics"]), len(AXES))
                snapshot["aggregate"] = np.frombuffer(data, dtype="<u4").reshape(shape).copy()
            except (KeyError, TypeError, ValueError, zlib.error):
                return None
            with db:
                db.execute("UPDATE completed_snapshots SET used_at=? WHERE identity=?", (time.time_ns(), identity))
            return snapshot, job

    @staticmethod
    def _save_completed(db, snapshot, job):
        stored = {"snapshot": {**snapshot, "aggregate": base64.b64encode(snapshot["aggregate"].tobytes()).decode()},
                  "job": {**job, "finalized": True}}
        db.execute("INSERT OR REPLACE INTO completed_snapshots VALUES (?,?,?,?,?)",
                   (snapshot["identity"], snapshot["spec"], job["consumer"], time.time_ns(), packed(stored)))

    @staticmethod
    def _prune_completed(db):
        identities, specs = [], set()
        for consumer, spec_limit, snapshot_limit in (("statistics", 4, 8), ("chart-markers", 8, 16)):
            selected, kept = set(), 0
            for identity, spec in db.execute("SELECT identity,spec FROM completed_snapshots WHERE consumer=? ORDER BY used_at DESC", (consumer,)):
                if kept >= snapshot_limit:
                    break
                if spec not in selected and len(selected) >= spec_limit:
                    continue
                selected.add(spec)
                identities.append(identity)
                kept += 1
            specs.update(selected)
        db.execute(f"DELETE FROM completed_snapshots WHERE identity NOT IN ({','.join('?' for _ in identities)})", identities)
        db.execute(f"DELETE FROM results WHERE spec NOT IN ({','.join('?' for _ in specs)})", list(specs))
        db.execute("DELETE FROM raw_sources WHERE id NOT IN (SELECT source FROM results)")
        db.execute("DELETE FROM raw_inputs WHERE source NOT IN (SELECT id FROM raw_sources)")
        return specs

    def _trim_snapshots(self, specs=None):
        if specs is not None:
            for identity in list(self.snapshots):
                if self.snapshots[identity]["spec"] not in specs:
                    del self.snapshots[identity]
        while len(self.snapshots) > 8:
            self.snapshots.popitem(last=False)
        for identity in list(self.stock_match_cache):
            if identity[0] not in self.snapshots:
                del self.stock_match_cache[identity]

    def _launch(self):
        executable = self.node_path or shutil.which("node")
        if not executable:
            raise DataError("指标统计需要Node.js，请安装Node.js并重新启动行情服务。")
        environment = {key: value for key, value in os.environ.items() if key.upper() not in ("TUSHARE_TOKEN", "TS_TOKEN")}
        try:
            return subprocess.Popen([executable, str(WORKERS_DIR / "indicator-stats-worker.cjs")], stdin=subprocess.PIPE,
                                    stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, encoding="utf-8", text=True,
                                    env=environment, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        except OSError:
            raise DataError("无法启动Node.js指标计算进程，请检查Node.js安装。") from None

    @staticmethod
    def _stop(process):
        if process is None:
            return
        if process.poll() is None:
            process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        for stream in (process.stdin, process.stdout):
            if stream:
                stream.close()

    @staticmethod
    def _exchange(process, command):
        try:
            process.stdin.write(json.dumps(command, ensure_ascii=False, allow_nan=False, separators=(",", ":")) + "\n")
            process.stdin.flush()
            line = process.stdout.readline()
            if not line:
                raise DataError("Node.js指标计算进程已退出，请刷新统计重试。")
            result = json.loads(line)
            if result.get("error"):
                raise DataError(result["error"])
            return result
        except (BrokenPipeError, OSError, ValueError):
            raise DataError("Node.js指标计算结果无效，请刷新统计重试。") from None

    def _describe(self, parameters, period, lookbacks):
        identity = digest([parameters, period, lookbacks])
        with self.lock:
            if identity in self.descriptions:
                return copy.deepcopy(self.descriptions[identity])
        process = self._launch()
        try:
            try:
                output, _ = process.communicate(json.dumps({"action": "catalog", "parameters": parameters,
                                                            "period": period, "lookbacks": lookbacks}, allow_nan=False), timeout=15)
                result = json.loads(output)
            except (subprocess.TimeoutExpired, ValueError):
                raise DataError("指标参数校验失败，请检查Node.js与参数设置。") from None
            if result.get("error"):
                raise DataError(result["error"])
            with self.lock:
                self.descriptions[identity] = result
                while len(self.descriptions) > 16:
                    self.descriptions.popitem(last=False)
            return copy.deepcopy(result)
        finally:
            self._stop(process)

    @staticmethod
    def _fingerprint(path):
        try:
            stat = path.stat()
            return [stat.st_size, stat.st_mtime_ns]
        except FileNotFoundError:
            return None

    def _source_path(self, stock, period):
        daily = period in ("day", "week", "month")
        return self.provider.home / "vipdoc" / stock["exchange"] / ("lday" if daily else "fzline") / f"{stock['exchange']}{stock['key']}.{ 'day' if daily else 'lc5'}"

    def _price_files(self, stocks, period):
        daily = period in ("day", "week", "month")
        folders = {exchange: str(self.provider.home / "vipdoc" / exchange / ("lday" if daily else "fzline"))
                   for exchange in {stock["exchange"] for stock in stocks.values()}}
        paths = {key: os.path.join(folders[stock["exchange"]], f"{stock['exchange']}{stock['key']}.{'day' if daily else 'lc5'}")
                 for key, stock in stocks.items()}
        fingerprints = file_fingerprints(paths.values())
        return {key: fingerprints[path] for key, path in paths.items()}

    def _factor_files(self, stocks, year, adjustment, factor_days=()):
        directory = getattr(self.provider, "cache_dir", None)
        if directory is None or adjustment == "none":
            return {}
        directory = str(Path(directory))
        files = [os.path.join(directory, f"{stock['code']}-{factor_year}.json")
                 for stock in stocks.values() for factor_year in sorted(set(range(year - 3, year + 1)) | {int(day[:4]) for day in factor_days})]
        days_directory = os.path.join(directory, "days")
        files.extend(os.path.join(days_directory, f"{day}.json") for day in factor_days)
        return file_fingerprints(files)

    @staticmethod
    def _at(value, clock, period):
        if value is None:
            return clock
        try:
            parsed = dt.datetime.strptime(value, "%Y-%m-%d %H:%M").replace(tzinfo=TZ)
            if value != parsed.strftime("%Y-%m-%d %H:%M") or parsed > clock or (period != "day" and parsed.year != clock.year):
                raise ValueError()
            return parsed
        except (TypeError, ValueError):
            raise DataError("请选择有效且不晚于当前时间的北京时间；分钟、周、月线仅支持今年。") from None

    def start(self, payload):
        if not isinstance(payload, dict):
            raise DataError("统计参数必须为JSON对象。")
        if payload.get("consumer") == "comparison-stats":
            return self.comparison_stats.start(payload)
        if payload.get("consumer") == "industry-breadth":
            return self.industry_breadth.start(payload)
        if payload.get("consumer") == "list-breadth":
            return self.list_breadth.start(payload)
        if payload.get("consumer") == "industry-index":
            return self.industry_indices.start(payload)
        if payload.get("consumer") == "bank-resonance":
            return self.bank_resonance.start(payload)
        clock = self.clock()
        period, adjustment = str(payload.get("period", "day")), payload.get("adjust", "qfq")
        consumer = payload.get("consumer", "statistics")
        if consumer not in ("statistics", "chart-markers"):
            raise DataError("统计任务来源无效。")
        if period not in CHART_PERIODS | {"cycle"} or adjustment not in ("none", "qfq", "hfq"):
            raise DataError("K线周期或复权方式无效。")
        parameters, lookbacks = payload.get("parameters", {}), payload.get("lookbacks", [5, 20, 60])
        if (not isinstance(parameters, dict) or set(parameters) - {"dailyParameters", "periodOverrides", "priceSources"}
                or not isinstance(lookbacks, list) or not 1 <= len(lookbacks) <= 8 or any(type(n) is not int for n in lookbacks)):
            raise DataError("指标参数或新高新低窗口无效。")
        try:
            description = self._describe(parameters, period, lookbacks)
        except (ValueError, OverflowError):
            raise DataError("指标参数须包含有限有效数值。") from None
        metric_ids = None
        if "metricIds" in payload:
            selected = self._select_metrics(description["metrics"], payload["metricIds"])
            description["metrics"] = selected
            metric_ids = [row["id"] for row in selected]
        stocks = {row["key"]: without_search_pinyin(row) for row in self.provider.catalog()["stocks"]}
        scope = sorted(stock_scope(payload, stocks))
        if period == "cycle" and not isinstance(payload.get("cycleContext"), dict):
            raise DataError("涨跌段统计需要统一参考上下文。")
        at_period = "day" if period == "cycle" and payload["cycleContext"].get("basePeriod") in ("day", "week", "month") else period
        at = self._at(payload.get("at"), clock, at_period)
        catalog_hash = digest(stocks)
        config = {"period": period, "adjust": adjustment, "parameters": parameters, "lookbacks": description["lookbacks"],
                  "at": payload.get("at"), "codes": None if payload.get("codes") is None else scope}
        if period == "cycle":
            from cycle_periods import resolve
            source, ranges, context = resolve(self.provider, payload.get("cycleContext"), adjustment,
                                              boards=self.boards_reader(), clock=clock)
            if payload.get("at"):
                from cycle_periods import intervals
                ranges = intervals([row for row in source["bars"] if row[0] + " " + row[1] <= payload["at"]],
                                   context["basePeriod"], context["basis"], at, source.get("periodStarts"))
            config.update(cycleContext=context, cycleRanges=ranges, basePeriod=context["basePeriod"])
        if metric_ids is not None:
            config["metricIds"] = metric_ids
        identity = digest([config, clock.year, str(self.provider.home.resolve()), self.formula_version, consumer])
        spec_parts = [description["parameters"], description["priceSources"], period, adjustment, description["lookbacks"], self.formula_version]
        if period == "cycle":
            spec_parts.append(config["cycleContext"])
            spec_parts.append(config["cycleRanges"])
        if metric_ids is not None:
            spec_parts.append(metric_ids)
        spec = digest(spec_parts)
        fingerprints = self._price_files({key: stocks[key] for key in scope}, config.get("basePeriod", period))
        with self.lock:
            old = self.jobs.get(self.latest.get(identity))
            if old and old["status"] in ("queued", "running"):
                return self.status(old["id"])
            if old and old["status"] == "complete" and not payload.get("refresh"):
                snapshot = self.snapshots.get(old["id"])
                if self._reusable_snapshot(snapshot, fingerprints, catalog_hash, clock, adjustment):
                    self.snapshots.move_to_end(old["id"])
                    return self._cached_status(old["id"])
        restored = None if payload.get("refresh") else self._load_completed(identity, fingerprints, catalog_hash, clock, adjustment)
        with self.lock:
            old = self.jobs.get(self.latest.get(identity))
            if old and old["status"] in ("queued", "running"):
                return self.status(old["id"])
            if old and old["status"] == "complete" and not payload.get("refresh"):
                snapshot = self.snapshots.get(old["id"])
                if self._reusable_snapshot(snapshot, fingerprints, catalog_hash, clock, adjustment):
                    return self._cached_status(old["id"])
            if restored:
                snapshot, job = restored
                self.snapshots[job["id"]] = snapshot
                self.jobs[job["id"]] = job
                self.latest[identity] = job["id"]
                self._trim_snapshots()
                return self._cached_status(job["id"])
            job_id = uuid.uuid4().hex
            job = {"id": job_id, "status": "queued", "phase": "等待计算", "processed": 0, "total": len(scope),
                   "cached": 0, "success": 0, "excluded": 0, "warnings": [], "period": period, "adjust": adjustment,
                   "startedAt": clock.isoformat(), "identity": identity, "spec": spec, "consumer": consumer}
            self.jobs[job_id] = job
            self.latest[identity] = job_id
        thread = threading.Thread(target=self._build, args=(job_id, config, {key: stocks[key] for key in scope},
                                                             description, clock, at, fingerprints, catalog_hash), daemon=True)
        with self.lock:
            self.workers = [worker for worker in self.workers if worker.is_alive()]
            self.workers.append(thread)
        thread.start()
        return self.status(job_id)

    @staticmethod
    def _select_metrics(metrics, metric_ids):
        if (not isinstance(metric_ids, list) or not 1 <= len(metric_ids) <= len(metrics)
                or any(not isinstance(value, str) for value in metric_ids)
                or not set(metric_ids) <= {row["id"] for row in metrics}):
            raise DataError("统计指标列表无效，请选择有效指标。")
        return [row for row in metrics if row["id"] in metric_ids]

    def status(self, job_id):
        with self.lock:
            job = self.jobs[job_id]
            return copy.deepcopy({key: value for key, value in job.items() if key not in ("identity", "spec", "finalized", "sourceSignature")})

    def close(self):
        with self.lock:
            workers = list(self.workers)
            for identity, job in self.jobs.items():
                if job["status"] in ("queued", "running"):
                    self.cancel(identity)
        for worker in workers:
            worker.join(timeout=25)

    def _progress(self, job_id, **fields):
        with self.lock:
            self.jobs[job_id].update(fields)

    def _check(self, job_id):
        with self.lock:
            if self.jobs[job_id]["status"] == "cancelled":
                raise Cancelled()

    def cancel(self, job_id):
        with self.lock:
            job = self.jobs[job_id]
            if job["status"] in ("queued", "running"):
                job.update(status="cancelled", phase="已取消")
                process = self.processes.get(job_id)
                if process and process.poll() is None:
                    process.terminate()
            return self.status(job_id)

    def _raw(self, db, stock, config, clock, at, fingerprint):
        period = config.get("basePeriod", config["period"])
        cutoff = at.strftime("%Y-%m-%d %H:%M")
        if at.hour >= 15:
            cutoff = at.date().isoformat() + " 15:00"
        path = self._source_path(stock, period)
        if fingerprint is None:
            raise DataError("缺少本地日线文件" if period in ("day", "week", "month") else "缺少本地5分钟文件")
        daily = period in ("day", "week", "month")
        reader_date = (clock.date() - dt.timedelta(days=clock.hour < 15)).isoformat() if daily else None
        effective_cutoff = ((at.date() - dt.timedelta(days=at.hour < 15)).isoformat() if daily
                            else at.strftime("%Y-%m-%d %H:%M"))
        cycle_tag = "cycle-3840-all" if config["period"] == "cycle" and period in ("week", "month") else "cycle-3840"
        input_id = digest([str(self.provider.home.resolve()), stock["key"], period, cycle_tag if config["period"] == "cycle" else "2"])
        input_signature = digest([fingerprint, clock.year, reader_date, config["at"] is None,
                                  [clock.date().isoformat(), clock.hour < 15] if daily and config["at"] is None else None])
        old_input = db.execute("""SELECT input.source, raw.payload, input.meta FROM raw_inputs AS input
            JOIN raw_sources AS raw ON raw.id=input.source WHERE input.id=? AND input.signature=?""",
                               (input_id, input_signature)).fetchone()
        if old_input:
            cached_input = json.loads(old_input[2])
            # Advancing the clock before the next source record changes neither
            # closed bars nor partial coverage. Earlier cutoffs must be reread.
            if (effective_cutoff >= cached_input["cutoff"]
                    and (not cached_input["nextRecordAt"] or effective_cutoff < cached_input["nextRecordAt"])):
                raw = unpacked(old_input[1])
                raw["meta"] = cached_input["coverage"]
                if self._fingerprint(path) != fingerprint:
                    raise DataError("行情文件正在更新，请刷新统计重试。")
                return old_input[0], raw
        meta = {"incompleteBars": 0, "recheckAt": None}
        next_record = None
        if period in ("day", "week", "month"):
            daily, _ = self.provider._daily_rows(
                stock, clock,
                history_days=(3840 if config["period"] == "cycle" else 480) if period == "day" else None,
                all_history=(config["period"] == "cycle" and period in ("week", "month")))
            observed = daily[-(3840 if config["period"] == "cycle" else 480):] if period == "day" else daily if config["period"] == "cycle" else [row for row in daily if row["date"].startswith(str(clock.year) + "-")]
            bars = [[row["date"], "15:00", *[row[field] / 100 for field in ("open", "high", "low", "close")], row["volume"]]
                    for row in observed if row["date"] + " 15:00" <= cutoff]
            next_record = min((row["date"] for row in observed if row["date"] > effective_cutoff), default=None)
            if config["at"] is None and clock.hour < 15:
                meta["recheckAt"] = clock.date().isoformat() + " 15:00"
        else:
            metadata = {}
            bars, incomplete = read_minute_bars(path, clock.year, at, metadata, minutes=int(period))
            # Statistics and their persisted raw cache use OHLCV only.
            bars = [bar[:7] for bar in bars]
            meta["incompleteBars"] = incomplete
            if metadata.get("nextRecordAt"):
                next_record = dt.datetime.fromisoformat(metadata["nextRecordAt"]).strftime("%Y-%m-%d %H:%M")
            if config["at"] is None and metadata.get("nextRecordAt"):
                meta["recheckAt"] = next_record
        if self._fingerprint(path) != fingerprint:
            raise DataError("行情文件正在更新，请刷新统计重试。")
        raw = {"bars": bars, "meta": meta}
        # Wall-clock movement and partial intervals do not change closed prices.
        # Keep current coverage metadata while reusing results for the same range.
        bounds = [bars[0][:2], bars[-1][:2]] if bars else None
        source_id = digest([str(self.provider.home.resolve()), stock["key"], period, fingerprint, bounds, clock.year, "2"])
        payload = packed(raw)
        old = db.execute("SELECT payload FROM raw_sources WHERE id=?", (source_id,)).fetchone()
        with db:
            if not old or old[0] != payload:
                db.execute("INSERT OR REPLACE INTO raw_sources VALUES (?,?)", (source_id, payload))
            db.execute("INSERT OR REPLACE INTO raw_inputs VALUES (?,?,?,?)",
                       (input_id, input_signature, source_id,
                        json.dumps({"coverage": meta, "cutoff": effective_cutoff, "nextRecordAt": next_record})))
        return source_id, raw

    def _import_factors(self, db, stocks, entries, job_id, current_year=None):
        directory = getattr(self.provider, "cache_dir", None)
        if directory is None:
            return
        directory = Path(directory).absolute()
        extra_years = {str(current_year)} if current_year is not None else set()
        requests = {directory / f"{stocks[key]['code']}-{year}.json": (stocks[key]['code'], entry['dates'])
                    for key, entry in entries.items() if 'source' in entry
                    for year in ({day[:4] for day in entry['dates']} | extra_years)}
        import_factor_files(db, requests, replace_equal=True, check=lambda: self._check(job_id))

    @staticmethod
    def _factors(db, code, dates):
        return {date: value for date, value in db.execute("SELECT date,value FROM factors WHERE code=?", (code,)) if date in dates}

    def _sync_factors(self, db, job_id, entries, stocks, config, clock):
        if config["adjust"] == "none":
            return []
        if config.get("period") == "cycle":
            # Cycle samples use partial coverage; the shared daily cache retains
            # absent factors without excluding an object's unrelated intervals.
            config = {**config, "codes": None}
        required = {}
        stamp, warnings = clock.isoformat(timespec="seconds"), []
        allow_updates = updates_allowed(clock)
        freshness = {}

        def is_current(fetched):
            if fetched not in freshness:
                freshness[fetched] = updated_today(fetched, clock)
            return freshness[fetched]

        self._progress(job_id, phase="读取本地复权因子")
        self._import_factors(db, stocks, entries, job_id, clock.year)
        for key, entry in entries.items():
            self._check(job_id)
            if "source" not in entry:
                continue
            dates = entry["dates"]
            for date in dates:
                required.setdefault(date, set()).add(stocks[key]["code"])
            if config["codes"] is not None:
                existing = self._factors(db, stocks[key]["code"], dates)
                if not config.get("refresh") and dates <= existing.keys() and (not allow_updates or dates <= {
                        date for date, fetched in db.execute("SELECT date,fetched FROM factors WHERE code=?", (stocks[key]["code"],))
                        if is_current(fetched)}):
                    continue
                try:
                    factors, meta = self.provider.factors(stocks[key]["code"], clock.year, dates, as_of=clock,
                                                          **({"refresh": True} if config.get("refresh") else {}))
                    if any(date not in factors for date in dates):
                        raise DataError("本地复权因子缓存未覆盖全部统计日期，请先运行 03-refresh-factors.bat 刷新。")
                    if not meta.get("factorCache"):
                        with db:
                            db.execute("DELETE FROM factor_imports")
                            db.executemany("INSERT OR REPLACE INTO factors VALUES (?,?,?,?)",
                                           [(stocks[key]["code"], date, factors[date], stamp) for date in dates])
                    elif meta.get("factorFetchedAt"):
                        fetched = str(meta.get("factorFetchedAt") or "")
                        with db:
                            db.executemany("""INSERT INTO factors VALUES (?,?,?,?)
                                ON CONFLICT(code, date) DO UPDATE SET value=excluded.value, fetched=excluded.fetched
                                WHERE excluded.fetched > factors.fetched""",
                                           [(stocks[key]["code"], date, factors[date], fetched) for date in dates])
                    if meta.get("factorWarning"):
                        warnings.append(meta["factorWarning"])
                except DataError as exc:
                    if not dates <= existing.keys():
                        entry["error"] = str(exc)
                    else:
                        warnings.append("复权接口暂不可用，使用覆盖全部行情日期的有效因子缓存。")
                self._progress(job_id, phase="同步复权因子", current=stocks[key]["name"])
        if config["codes"] is None:
            dates = sorted(required)
            directory = getattr(self.provider, "cache_dir", self.path.parent / "factors")
            self._progress(job_id, phase="按交易日同步复权因子" if allow_updates else "读取本地复权因子",
                           processed=0, total=len(dates))
            for index, date in enumerate(dates):
                self._check(job_id)
                rows = {code: (value, stamp) for code, value, stamp in db.execute("SELECT code,value,fetched FROM factors WHERE date=?", (date,))}
                source = day_cache_signature(date, directory)
                applied = db.execute("SELECT signature FROM factor_sources WHERE date=?", (date,)).fetchone()
                changed = source is not None and (not applied or applied[0] != source)
                if (changed or not required[date] <= rows.keys()
                        or allow_updates and any(not is_current(rows[code][1]) for code in required[date])):
                    try:
                        fetcher = self.factor_fetcher or (lambda day: fetch_day_factors(day, self.network_gate))
                        values, meta = cached_day_factors(
                            date, directory, clock, fetcher,
                            cache_only=not getattr(self.provider, "allow_factor_network", True))
                        self._check(job_id)
                        with db:
                            db.execute("DELETE FROM factor_imports")
                            if not meta.get("factorWarning"):
                                db.execute("DELETE FROM factors WHERE date=?", (date,))
                            db.executemany("INSERT OR REPLACE INTO factors VALUES (?,?,?,?)",
                                           [(code, date, value, meta["factorFetchedAt"]) for code, value in values.items()])
                            db.execute("INSERT OR REPLACE INTO factor_sources VALUES (?,?)", (date, meta["signature"]))
                        if meta.get("factorWarning"):
                            warnings.append(meta["factorWarning"])
                    except DataError as exc:
                        if not warnings:
                            warnings.append(str(exc))
                self._progress(job_id, processed=index + 1)
        self._progress(job_id, warnings=list(dict.fromkeys(warnings))[:5])
        return sorted(required)

    @staticmethod
    def _adjacency(points, period, calendar_positions):
        slots = ([f"{minute // 60:02}:{minute % 60:02}" for start in (570, 780)
                  for minute in range(start + int(period), start + 121, int(period))]
                 if period not in ("day", "week", "month", "cycle") else [])
        slot_positions = {time: index for index, time in enumerate(slots)}
        adjacent = [False] * len(points)
        for index in range(1, len(points)):
            point, previous = points[index], points[index - 1]
            consecutive = calendar_positions.get(point, -1) == calendar_positions.get(previous, -3) + 1
            if consecutive and slots:
                consecutive = (point[:10] == previous[:10] and slot_positions[point[11:]] == slot_positions[previous[11:]] + 1
                               or point[:10] != previous[:10] and previous[11:] == slots[-1] and point[11:] == slots[0])
            adjacent[index] = consecutive
        return adjacent

    @classmethod
    def _prepare(cls, raw, factors, config, calendar_positions):
        period = config["period"]
        if period == "cycle":
            from cycle_periods import aggregate, base_aggregate
            from market_data import valid_factor
            # Preserve usable intervals when a factor is absent elsewhere in history.
            valid = [row for row in raw["bars"] if config["adjust"] == "none" or valid_factor(row[0], factors.get(row[0]))]
            invalid_dates = {row[0] for row in raw["bars"] if config["adjust"] != "none" and not valid_factor(row[0], factors.get(row[0]))}
            rows = base_aggregate(adjust_bars(valid, factors, config["adjust"]), config["basePeriod"])
            invalid_groups = {point_key(date, "15:00", config["basePeriod"]) for date in invalid_dates}
            rows = [row for row in rows if point_key(row[0], row[1], config["basePeriod"]) not in invalid_groups]
            rows, _ = aggregate(rows, config["cycleRanges"], strict=True)
        else:
            rows = adjust_bars(raw["bars"], factors, config["adjust"])
        if period in ("week", "month"):
            grouped = {}
            for row in rows:
                grouped.setdefault(point_key(row[0], row[1], period), []).append(row)
            rows = [[group[-1][0], "15:00", group[0][2], max(row[3] for row in group), min(row[4] for row in group),
                     group[-1][5], sum(row[6] for row in group)] for group in grouped.values()]
        points = [point_key(row[0], row[1], period) for row in rows]
        adjacent = cls._adjacency(points, period, calendar_positions)
        bars = [dict(zip(("date", "time", "o", "h", "l", "c", "v"), row), adjacent=flag)
                for row, flag in zip(rows, adjacent)]
        return bars, points

    @staticmethod
    def _accumulate(aggregate, result, points, positions, metrics):
        indices = np.asarray([positions[point] for point in points], dtype=np.intp)
        for column, metric in enumerate(metrics):
            data = np.frombuffer(base64.b64decode(result["states"][metric["id"]], validate=True), dtype="<u2")
            if len(data) != len(points):
                raise DataError("指标计算数量与行情不一致。")
            for axis, state in enumerate(AXES):
                aggregate[indices, column, axis] += ((data & BITS[state]) != 0).astype(np.uint32)

    def _build(self, job_id, config, stocks, description, clock, at, fingerprints, catalog_hash):
        db, process = None, None
        try:
            with self.build_lock:
                self._check(job_id)
                self._progress(job_id, status="running", phase="读取本地行情")
                db = self._connect()
                entries, calendar, rechecks, daily_counts, daily_prices = {}, {}, [], {}, {}
                cycle_factor_dates = {}
                if config["period"] == "cycle":
                    calendar = {item["end"]: item["end"] for item in config["cycleRanges"]}
                for index, (key, stock) in enumerate(stocks.items()):
                    self._check(job_id)
                    try:
                        source, raw = self._raw(db, stock, config, clock, at, fingerprints[key])
                        if not raw["bars"]:
                            raise DataError("所选时间之前没有有效行情。")
                        entries[key] = {"source": source, "incompleteBars": raw["meta"]["incompleteBars"], "points": []}
                        if config["adjust"] != "none":
                            entries[key]["dates"] = {row[0] for row in raw["bars"]}
                            if config["period"] == "cycle":
                                cycle_factor_dates[key] = sorted(entries[key]["dates"])
                        if raw["meta"].get("recheckAt"):
                            rechecks.append(raw["meta"]["recheckAt"])
                        calendar_rows = raw["bars"]
                        if config["period"] == "cycle":
                            prepared, _ = self._prepare(raw, {}, {**config, "adjust": "none"}, {key: i for i, key in enumerate(calendar)})
                            calendar_rows = [[bar["date"], bar["time"]] for bar in prepared]
                        for row in calendar_rows:
                            point = point_key(row[0], row[1], config["period"])
                            calendar[point] = max(calendar.get(point, ""), row[0] + " " + row[1])
                            if not entries[key]["points"] or entries[key]["points"][-1] != point:
                                entries[key]["points"].append(point)
                    except (DataError, OSError) as exc:
                        entries[key] = {"error": redact(str(exc)) if isinstance(exc, DataError) else "无法读取本地行情文件。"}
                    self._progress(job_id, processed=index + 1, current=stock["name"])
                factor_days = self._sync_factors(db, job_id, entries, stocks, config, clock)
                points = sorted(calendar)
                positions = {point: index for index, point in enumerate(points)}
                aggregate = np.zeros((len(points), len(description["metrics"]), len(AXES)), dtype="<u4")
                self._progress(job_id, phase="计算所选指标" if config.get("metricIds") else "计算全部指标", processed=0, total=len(stocks))
                full_parts = [description["parameters"], description["priceSources"], config["period"], config["adjust"], config["lookbacks"], self.formula_version]
                if config["period"] == "cycle":
                    full_parts.append(config["cycleContext"])
                    full_parts.append(config["cycleRanges"])
                full_spec = digest(full_parts)
                cached, success = 0, 0
                for index, (key, stock) in enumerate(stocks.items()):
                    self._check(job_id)
                    entry = entries[key]
                    if "source" in entry and not entry.get("error"):
                        raw = None
                        factors = self._factors(db, stock["code"], entry["dates"]) if config["adjust"] != "none" else {}
                        try:
                            stock_points = entry.pop("points")
                            if config["period"] == "cycle":
                                raw = unpacked(db.execute("SELECT payload FROM raw_sources WHERE id=?", (entry["source"],)).fetchone()[0])
                                bars, stock_points = self._prepare(raw, factors, config, positions)
                            adjacent = self._adjacency(stock_points, config["period"], positions)
                            factor_hash = digest(factors)
                            result_parts = [entry["source"], factor_hash, stock_points, adjacent]
                            result_id = digest([self.jobs[job_id]["spec"], *result_parts])
                            old = db.execute("SELECT payload FROM results WHERE id=?", (result_id,)).fetchone()
                            if not old and config.get("metricIds"):
                                old_full = db.execute("SELECT payload FROM results WHERE id=?", (digest([full_spec, *result_parts]),)).fetchone()
                                if old_full:
                                    result = unpacked(old_full[0])
                                    result["states"] = {key: value for key, value in result["states"].items() if key in config["metricIds"]}
                                    result["values"] = {key: value for key, value in result["values"].items() if key in config["metricIds"]}
                                    payload = packed(result)
                                    with db:
                                        db.execute("INSERT OR REPLACE INTO results VALUES (?,?,?,?)",
                                                   (result_id, self.jobs[job_id]["spec"], entry["source"], payload))
                                    old = (payload,)
                            if old:
                                result = unpacked(old[0])
                                cached += 1
                            else:
                                raw = unpacked(db.execute("SELECT payload FROM raw_sources WHERE id=?", (entry["source"],)).fetchone()[0])
                                bars, _ = self._prepare(raw, factors, config, positions)
                                if process is None:
                                    process = self._launch()
                                    with self.lock:
                                        self.processes[job_id] = process
                                computed = self._exchange(process, {"bars": bars, "parameters": config["parameters"],
                                                                    "period": config["period"], "lookbacks": config["lookbacks"],
                                                                    "metricIds": config.get("metricIds")})
                                self._check(job_id)
                                result = {"states": computed["states"], "values": computed["values"], "points": stock_points,
                                          "lastAt": bars[-1]["date"] + " " + bars[-1]["time"] if bars else raw["bars"][-1][0] + " " + raw["bars"][-1][1], "factors": factors}
                            if "daily" not in result or result.get("dailyPriceVersion") != DAILY_PRICE_VERSION:
                                if raw is None:
                                    raw = unpacked(db.execute("SELECT payload FROM raw_sources WHERE id=?", (entry["source"],)).fetchone()[0])
                                result["daily"] = self._daily_states(raw, factors, config["adjust"])
                                result["dailyPrices"] = self._daily_prices(raw, factors, config["adjust"], config.get("basePeriod", config["period"]))
                                result["dailyPriceVersion"] = DAILY_PRICE_VERSION
                                with db:
                                    db.execute("INSERT OR REPLACE INTO results VALUES (?,?,?,?)", (result_id, self.jobs[job_id]["spec"], entry["source"], packed(result)))
                            if config["period"] == "cycle" and "cyclePrices" not in result:
                                from industry_breadth import stock_samples
                                result["cyclePrices"] = stock_samples(raw["bars"], {}, factors, "cycle", config["adjust"], config["cycleRanges"], config["basePeriod"])
                                with db:
                                    db.execute("INSERT OR REPLACE INTO results VALUES (?,?,?,?)", (result_id, self.jobs[job_id]["spec"], entry["source"], packed(result)))
                            self._accumulate(aggregate, result, stock_points, positions, description["metrics"])
                            self._accumulate_daily(daily_counts, result["daily"])
                            self._accumulate_daily_prices(daily_prices, result["dailyPrices"])
                            entry.update(result=result_id, dataEnd=result["lastAt"])
                            success += 1
                        except DataError as exc:
                            if process is not None and process.poll() is not None:
                                raise
                            entry["error"] = redact(str(exc))
                    entry.pop("dates", None)
                    entry.pop("points", None)
                    self._progress(job_id, processed=index + 1, cached=cached, success=success, excluded=index + 1 - success, current=stock["name"])
                self._check(job_id)
                if stocks and not success:
                    raise DataError("没有股票具备可计算行情。" + next(iter(entries.values())).get("error", "请检查行情及复权因子。"))
                snapshot = {"id": job_id, "year": clock.year, "config": config, "stocks": stocks, "entries": entries,
                            "metrics": description["metrics"], "parameters": description["parameters"], "priceSources": description["priceSources"], "points": points,
                            "times": [calendar[point] for point in points], "aggregate": aggregate, "fingerprints": fingerprints,
                            "catalogHash": catalog_hash, "recheckAt": min(rechecks) if rechecks else None, "at": config["at"],
                            "identity": self.jobs[job_id]["identity"], "spec": self.jobs[job_id]["spec"]}
                snapshot["dailyBreadth"] = self._daily_series(daily_counts, len(stocks))
                if config["period"] == "cycle" and config["adjust"] != "none":
                    snapshot["cycleFactorDates"] = cycle_factor_dates
                    snapshot["cycleFactorSignature"] = digest({key: self._factors(db, stocks[key]["code"], set(dates))
                                                                for key, dates in cycle_factor_dates.items()})
                snapshot["dailyPriceSamples"] = self._sort_daily_prices(daily_prices)
                snapshot["dailyPriceVersion"] = DAILY_PRICE_VERSION
                snapshot["factorDays"] = factor_days
                snapshot["factorRecheckAt"] = next_update(clock).strftime("%Y-%m-%d %H:%M") if config["adjust"] != "none" else None
                snapshot["factorFiles"] = self._factor_files(stocks, clock.year, config["adjust"], factor_days)
                completed = {"status": "complete", "phase": "完成", "version": job_id, "current": None,
                             "dataStart": snapshot["times"][0] if points else None, "dataEnd": snapshot["times"][-1] if points else None,
                             "metrics": description["metrics"], "parameters": description["parameters"], "priceSources": description["priceSources"]}
                with self.lock:
                    self._check(job_id)
                    finished_job = {**self.jobs[job_id], **completed}
                with db:
                    self._save_completed(db, snapshot, finished_job)
                    specs = self._prune_completed(db)
                    self._check(job_id)
                with self.lock:
                    self._check(job_id)
                    self.snapshots[job_id] = snapshot
                    self._trim_snapshots(specs)
                    self.jobs[job_id].update(completed)
                    terminal = [key for key, job in self.jobs.items() if job.get("finalized") and key not in self.snapshots]
                    for key in terminal[:-24]:
                        del self.jobs[key]
                    self.latest = {identity: key for identity, key in self.latest.items() if key in self.jobs}
        except Cancelled:
            self._progress(job_id, status="cancelled", phase="已取消")
        except Exception as exc:
            with self.lock:
                cancelled = self.jobs[job_id]["status"] == "cancelled"
            self._progress(job_id, status="cancelled" if cancelled else "failed", phase="已取消" if cancelled else "失败",
                           error=None if cancelled else redact(str(exc))[:300])
        finally:
            with self.lock:
                self.processes.pop(job_id, None)
                self.jobs[job_id]["finalized"] = True
            self._stop(process)
            if db:
                db.close()

    def _due(self, snapshot):
        at = self.clock().strftime("%Y-%m-%d %H:%M")
        return (snapshot.get("factorRecheckAt") and at >= snapshot["factorRecheckAt"]
                or snapshot["at"] is None and snapshot["recheckAt"] and at >= snapshot["recheckAt"])

    def _snapshot(self, payload):
        if not isinstance(payload, dict):
            raise DataError("统计查询必须为JSON对象。")
        if not isinstance(payload.get("version"), str):
            raise DataError("统计查询须提供已完成的版本ID。")
        with self.lock:
            snapshot = self.snapshots.get(payload.get("version"))
            if not snapshot or self.latest.get(snapshot["identity"]) != snapshot["id"] or snapshot["year"] != self.clock().year:
                raise StatsNotReady("指标统计未完成、已刷新或缓存已过期，请重新计算。")
        self._assert_current(snapshot)
        return snapshot

    def _assert_current(self, snapshot):
        if snapshot["config"]["period"] == "cycle":
            from cycle_periods import resolve
            try:
                resolve(self.provider, snapshot["config"]["cycleContext"], snapshot["config"]["adjust"], clock=self.clock())
            except DataError as exc:
                raise StatsNotReady(str(exc)) from None
        stocks = {row["key"]: without_search_pinyin(row) for row in self.provider.catalog()["stocks"]}
        if digest(stocks) != snapshot["catalogHash"] or self._due(snapshot):
            raise StatsNotReady("行情目录或可用时间已更新，请刷新指标统计。")
        if self._price_files(snapshot["stocks"], snapshot["config"].get("basePeriod", snapshot["config"]["period"])) != snapshot["fingerprints"]:
            raise StatsNotReady("本地行情已更新，请刷新指标统计。")
        if file_fingerprints(snapshot["factorFiles"]) != snapshot["factorFiles"]:
            raise StatsNotReady("本地复权因子已更新，请刷新指标统计。")
        if not self._cycle_factors_current(snapshot):
            raise StatsNotReady("共享复权因子已更新，请刷新涨跌段指标统计。")
        with self.lock:
            if self.latest.get(snapshot["identity"]) != snapshot["id"] or snapshot["id"] not in self.snapshots:
                raise StatsNotReady("指标统计版本已更新，请重新查询。")

    def _scope_aggregate(self, db, snapshot, payload):
        scope = sorted(stock_scope(payload, snapshot["stocks"]))
        if len(scope) == len(snapshot["stocks"]):
            return scope, snapshot["aggregate"]
        identity = (snapshot["id"], tuple(scope))
        with self.lock:
            if identity in self.aggregates:
                self.aggregates.move_to_end(identity)
                return scope, self.aggregates[identity]
        aggregate = np.zeros_like(snapshot["aggregate"])
        positions = {point: index for index, point in enumerate(snapshot["points"])}
        for key in scope:
            entry = snapshot["entries"][key]
            if not entry.get("result"):
                continue
            row = db.execute("SELECT payload FROM results WHERE id=?", (entry["result"],)).fetchone()
            if not row:
                raise StatsNotReady("指标缓存已过期，请重新计算。")
            result = unpacked(row[0])
            self._accumulate(aggregate, result, result["points"], positions, snapshot["metrics"])
        with self.lock:
            self.aggregates[identity] = aggregate
            while len(self.aggregates) > 4:
                self.aggregates.popitem(last=False)
        return scope, aggregate

    @staticmethod
    def _target(snapshot, payload):
        if not snapshot["points"]:
            return None
        at = payload.get("at")
        if at is None:
            return len(snapshot["points"]) - 1
        if at not in snapshot["times"]:
            raise DataError("请选择返回的有效K线时间点；周月中途快照请按截止日期重新计算。")
        return snapshot["times"].index(at)

    @staticmethod
    def _daily_states(raw, factors, adjustment):
        states, previous = [], None
        for date, time, _, _, _, close, _ in raw["bars"]:
            if time != "15:00":
                continue
            factor = factors.get(date) if adjustment != "none" else 1.
            state = None
            if not isinstance(factor, (int, float)) or not math.isfinite(factor) or factor <= 0:
                previous = None
            else:
                current = close * factor
                if not math.isfinite(current) or current <= 0:
                    previous = None
                else:
                    if previous is not None:
                        state = "flat" if math.isclose(current, previous, rel_tol=1e-12, abs_tol=1e-8) else "up" if current > previous else "down"
                    previous = current
            states.append([date, state])
        return states

    @staticmethod
    def _accumulate_daily(days, states):
        for date, state in states:
            if date not in days:
                days[date] = {"date": date, "at": date + " 15:00", "eligible": 0, "up": 0, "down": 0, "flat": 0}
            day = days[date]
            if state is not None:
                day["eligible"] += 1
                day[state] += 1

    @staticmethod
    def _daily_series(days, scope_total):
        return [{**days[date], "scopeTotal": scope_total, "unavailable": scope_total - days[date]["eligible"],
                 "upRate": days[date]["up"] / days[date]["eligible"] * 100 if days[date]["eligible"] else None,
                 "downRate": days[date]["down"] / days[date]["eligible"] * 100 if days[date]["eligible"] else None}
                for date in sorted(days)]

    def _daily_breadth(self, snapshot, scope):
        if len(scope) == len(snapshot["stocks"]):
            return snapshot["dailyBreadth"]
        identity = (snapshot["id"], tuple(scope))
        with self.lock:
            cached = self.daily_breadth_cache.get(identity)
            if cached is not None:
                self.daily_breadth_cache.move_to_end(identity)
                return cached
        days = {}
        with closing(self._connect()) as db:
            for key in scope:
                entry = snapshot["entries"][key]
                if not entry.get("result"):
                    continue
                result = db.execute("SELECT payload FROM results WHERE id=?", (entry["result"],)).fetchone()
                if not result:
                    raise StatsNotReady("指标缓存已过期，请重新计算。")
                self._accumulate_daily(days, unpacked(result[0])["daily"])
        series = self._daily_series(days, len(scope))
        with self.lock:
            self.daily_breadth_cache[identity] = series
            while len(self.daily_breadth_cache) > 4:
                self.daily_breadth_cache.popitem(last=False)
        return series

    @staticmethod
    def _daily_prices(raw, factors, adjustment, period):
        days = {}
        for bar in raw["bars"]:
            days.setdefault(bar[0], []).append(bar)
        expected = {"15:00"} if period in ("day", "week", "month") else {
            f"{minute // 60:02}:{minute % 60:02}"
            for start in (570, 780) for minute in range(start + int(period), start + 121, int(period))}
        samples, previous = [], None
        for date, bars in sorted(days.items()):
            closes = [bar for bar in bars if bar[1] == "15:00"]
            if not closes:
                continue
            factor = factors.get(date) if adjustment != "none" else 1.
            close = closes[-1][5]
            change = amplitude = None
            if (not isinstance(factor, (int, float)) or not math.isfinite(factor) or factor <= 0
                    or not math.isfinite(close) or close <= 0):
                previous = None
            else:
                scale = Decimal(str(factor))
                current = Decimal(str(close)) * scale
                if previous is not None:
                    change = float((current - previous) / previous * 100)
                    complete = len(bars) == len(expected) and {bar[1] for bar in bars} == expected
                    valid = all(math.isfinite(bar[3]) and math.isfinite(bar[4])
                                and bar[3] >= bar[4] > 0 for bar in bars)
                    if complete and valid:
                        high = Decimal(str(max(bar[3] for bar in bars)))
                        low = Decimal(str(min(bar[4] for bar in bars)))
                        amplitude = float((high - low) * scale / previous * 100)
                previous = current
            samples.append([date, change if change is not None and math.isfinite(change) else None,
                            amplitude if amplitude is not None and math.isfinite(amplitude) else None])
        return samples

    @staticmethod
    def _accumulate_daily_prices(days, samples):
        for date, change, amplitude in samples:
            day = days.setdefault(date, {"change": [], "amplitude": []})
            for key, value in (("change", change), ("amplitude", amplitude)):
                if value is not None:
                    day[key].append(value)

    @staticmethod
    def _sort_daily_prices(days):
        return {date: {key: sorted(values) for key, values in days[date].items()} for date in sorted(days)}

    def _daily_price_samples(self, snapshot, scope):
        if len(scope) == len(snapshot["stocks"]):
            return snapshot["dailyPriceSamples"]
        identity = (snapshot["id"], tuple(scope))
        with self.lock:
            if identity in self.daily_price_cache:
                self.daily_price_cache.move_to_end(identity)
                return self.daily_price_cache[identity]
        days = {}
        with closing(self._connect()) as db:
            for key in scope:
                entry = snapshot["entries"][key]
                if not entry.get("result"):
                    continue
                row = db.execute("SELECT payload FROM results WHERE id=?", (entry["result"],)).fetchone()
                if not row:
                    raise StatsNotReady("指标缓存已过期，请重新计算。")
                self._accumulate_daily_prices(days, unpacked(row[0])["dailyPrices"])
        samples = self._sort_daily_prices(days)
        with self.lock:
            self.daily_price_cache[identity] = samples
            while len(self.daily_price_cache) > 8:
                self.daily_price_cache.popitem(last=False)
        return samples

    @staticmethod
    def _daily_thresholds(value):
        if (not isinstance(value, dict) or set(value) != {"change", "amplitude"}
                or any(type(value[key]) not in (int, float) or not math.isfinite(value[key]) or value[key] < 0
                       for key in ("change", "amplitude"))):
            raise DataError("每日涨跌幅及振幅阈值须为非负有限数，单位为%。")
        return dict(value)

    @staticmethod
    def _daily_threshold_series(samples, scope_total, thresholds):
        rows = []
        for date, day in samples.items():
            change, amplitude = day["change"], day["amplitude"]
            counts = {"change": {"up": len(change) - bisect_right(change, thresholds["change"]),
                                 "down": bisect_left(change, -thresholds["change"])},
                      "amplitude": {"above": len(amplitude) - bisect_right(amplitude, thresholds["amplitude"])}}
            row = {"date": date, "at": date + " 15:00", "scopeTotal": scope_total}
            for group, values in (("change", change), ("amplitude", amplitude)):
                eligible = len(values)
                row[group] = {"eligible": eligible, "scopeTotal": scope_total, "unavailable": scope_total - eligible,
                              "counts": counts[group], "denominators": {key: eligible for key in counts[group]},
                              "rates": {key: count / eligible * 100 if eligible else None for key, count in counts[group].items()}}
            rows.append(row)
        return rows

    @staticmethod
    def _summary(metric, data, scope_total):
        counts = {state: int(data[AXES.index(state)]) for state in metric["states"]}
        eligible = int(data[AXES.index("ready")])
        cross_eligible = int(data[AXES.index("crossReady")])
        denominators = {state: cross_eligible if state in ("golden", "dead") else eligible for state in metric["states"]}
        return {**metric, "eligible": eligible, "crossEligible": cross_eligible, "scopeTotal": scope_total,
                "unavailable": scope_total - eligible, "counts": counts, "denominators": denominators,
                "rates": {state: counts[state] / denominators[state] * 100 if denominators[state] else None for state in counts}}

    def query(self, payload):
        if isinstance(payload, dict) and (payload.get("consumer") == "comparison-stats"
                or isinstance(payload.get("version"), str) and self.jobs.get(payload["version"], {}).get("consumer") == "comparison-stats"):
            return self.comparison_stats.query(payload)
        if isinstance(payload, dict) and (payload.get("consumer") == "industry-index"
                or isinstance(payload.get("version"), str) and self.jobs.get(payload["version"], {}).get("consumer") == "industry-index"):
            return self.industry_indices.query(payload)
        if isinstance(payload, dict) and (payload.get("consumer") == "list-breadth"
                or isinstance(payload.get("version"), str) and self.jobs.get(payload["version"], {}).get("consumer") == "list-breadth"):
            return self.list_breadth.query(payload)
        if isinstance(payload, dict) and (payload.get("consumer") == "industry-breadth"
                or isinstance(payload.get("version"), str) and self.jobs.get(payload["version"], {}).get("consumer") == "industry-breadth"):
            return self.industry_breadth.query(payload)
        if isinstance(payload, dict) and (payload.get("consumer") == "bank-resonance"
                or isinstance(payload.get("version"), str) and self.jobs.get(payload["version"], {}).get("consumer") == "bank-resonance"):
            return self.bank_resonance.query(payload)
        snapshot = self._snapshot(payload)
        thresholds = self._daily_thresholds(payload["dailyThresholds"]) if "dailyThresholds" in payload else None
        include_daily = payload.get("dailyBreadth", False)
        if type(include_daily) is not bool:
            raise DataError("每日涨跌统计开关须为布尔值。")
        with closing(self._connect()) as db:
            scope, aggregate = self._scope_aggregate(db, snapshot, payload)
        target = self._target(snapshot, payload)
        metrics = snapshot["metrics"]
        metric_id = payload.get("metric", next((row["id"] for row in metrics if row["id"] == "record:20"), metrics[0]["id"]))
        if not isinstance(metric_id, str) or metric_id not in {row["id"] for row in metrics}:
            raise DataError("统计指标无效。")
        selected_metrics = self._select_metrics(metrics, payload["metricIds"]) if "metricIds" in payload else [
            row for row in metrics if row["id"] == metric_id]
        dates = sorted({value[:10] for value in snapshot["times"]})
        days = payload.get("days", 60)
        if type(days) is not int or days not in (0, 20, 60, 120):
            raise DataError("趋势日期预设须为20、60、120或0（全部已加载）。")
        start = payload.get("start") or (dates[max(0, len(dates) - days)] if dates and days else dates[0] if dates else None)
        end = payload.get("end") or (dates[-1] if dates else None)
        if start is not None or end is not None:
            try:
                if start != dt.date.fromisoformat(start).isoformat() or end != dt.date.fromisoformat(end).isoformat() or start > end:
                    raise ValueError()
            except (TypeError, ValueError):
                raise DataError("趋势日期范围无效。") from None
        selected_ids = {row["id"] for row in selected_metrics}
        series = [{"at": at, **self._summary(metric, aggregate[index, column], len(scope))}
                  for column, metric in enumerate(metrics) if metric["id"] in selected_ids
                  for index, at in enumerate(snapshot["times"]) if start <= at[:10] <= end]
        zeros = np.zeros(len(AXES), dtype=np.uint32)
        summary = [self._summary(row, aggregate[target, index] if target is not None else zeros, len(scope)) for index, row in enumerate(metrics)]
        coverage = {"total": len(scope), "success": sum(bool(snapshot["entries"][key].get("result")) for key in scope),
                    "issues": [{**snapshot["stocks"][key], "reason": snapshot["entries"][key]["error"]} for key in scope if snapshot["entries"][key].get("error")],
                    "incompleteBars": sum(snapshot["entries"][key].get("incompleteBars", 0) for key in scope)}
        daily = {}
        period = snapshot["config"]["period"]
        selected_points = {snapshot["points"][index] for index, at in enumerate(snapshot["times"]) if start <= at[:10] <= end}
        def selected_daily(rows):
            return [row for row in rows if point_key(row["date"], "15:00", period) in selected_points] if period in ("week", "month") else [
                row for row in rows if start <= row["date"] <= end]
        if include_daily:
            daily["dailyBreadth"] = selected_daily(self._daily_breadth(snapshot, scope))
        if thresholds is not None:
            samples = self._daily_price_samples(snapshot, scope)
            daily["dailyThresholds"] = thresholds
            daily["dailyThresholdStats"] = selected_daily(self._daily_threshold_series(samples, len(scope), thresholds))
        if period == "cycle":
            samples_by_at = {at: {"change": [], "amplitude": []} for at in snapshot["times"]}
            with closing(self._connect()) as db:
                for key in scope:
                    entry = snapshot["entries"][key]
                    if not entry.get("result"):
                        continue
                    row = db.execute("SELECT payload FROM results WHERE id=?", (entry["result"],)).fetchone()
                    if not row:
                        raise StatsNotReady("多周期指标统计已更新，请重新查询。")
                    stored = unpacked(row[0])
                    for row in stored.get("cyclePrices", []):
                        for kind in ("change", "amplitude"):
                            if row[kind] is not None:
                                samples_by_at[row["at"]][kind].append(row[kind])
            cycle_breadth = []
            for at, data in samples_by_at.items():
                values = data["change"]
                counts = {"up": sum(value > 0 for value in values), "down": sum(value < 0 for value in values), "flat": sum(value == 0 for value in values)}
                cycle_breadth.append({"at": at, "date": at[:10], "eligible": len(values), "scopeTotal": len(scope), **counts,
                                      "upRate": counts["up"] / len(values) * 100 if values else None,
                                      "downRate": counts["down"] / len(values) * 100 if values else None})
            daily.update(cycleContext=snapshot["config"]["cycleContext"], cycleBreadth=cycle_breadth)
            if thresholds is not None:
                cycle_thresholds = []
                for at, data in samples_by_at.items():
                    row = self._daily_threshold_series({at[:10]: {kind: sorted(values) for kind, values in data.items()}}, len(scope), thresholds)[0]
                    row["at"] = at
                    cycle_thresholds.append(row)
                daily["cycleThresholdStats"] = cycle_thresholds
        self._assert_current(snapshot)
        return {**daily, "version": snapshot["id"], "period": snapshot["config"]["period"], "adjust": snapshot["config"]["adjust"],
                "at": snapshot["times"][target] if target is not None else None, "times": snapshot["times"], "summary": summary,
                "series": series, "metric": metric_id, "start": start, "end": end, "coverage": coverage,
                "parameters": snapshot["parameters"], "priceSources": snapshot["priceSources"], "warnings": self.status(snapshot["id"])["warnings"],
                "periodNotice": "周/月线包含截至所选日期的已收盘日线；当前自然周期可能尚未结束。" if snapshot["config"]["period"] in ("week", "month") else ""}

    def _stock_matches(self, db, snapshot, scope, metric, state, point, search):
        identity = (snapshot["id"], metric["id"], state, point, tuple(scope), search)
        with self.lock:
            cached = self.stock_match_cache.get(identity)
            if cached is not None:
                self.stock_match_cache.move_to_end(identity)
        if cached is not None:
            rows, result_data, result_ids = cached
            # Validate persisted results without reading their large payloads.
            for start in range(0, len(result_ids), 400):
                batch = result_ids[start:start + 400]
                found = {row[0] for row in db.execute(
                    f"SELECT id FROM results WHERE id IN ({','.join('?' for _ in batch)})", batch)}
                if found != set(batch):
                    raise StatsNotReady("指标缓存已过期，请重新计算。")
            return rows, result_data
        rows, result_data, result_ids = [], {}, []
        for key in scope:
            stock = snapshot["stocks"][key]
            if not matches_stock(stock, search):
                continue
            entry, code, index, result = snapshot["entries"][key], 0, None, None
            if entry.get("result"):
                result_ids.append(entry["result"])
                stored = db.execute("SELECT payload FROM results WHERE id=?", (entry["result"],)).fetchone()
                if not stored:
                    raise StatsNotReady("指标缓存已过期，请重新计算。")
                result = unpacked(stored[0])
                if point in result["points"]:
                    index = result["points"].index(point)
                    data = base64.b64decode(result["states"][metric["id"]])
                    code = int.from_bytes(data[index * 2:index * 2 + 2], "little")
            hit = not code & BITS["ready"] if state == "unavailable" else bool(code & BITS[state])
            if not hit:
                continue
            reason = entry.get("error") or ("目标时间没有行情" if index is None else "指标历史不足、参数不足或数值不可计算")
            rows.append({**stock, "state": state, "dataEnd": entry.get("dataEnd"),
                         "reason": reason if state == "unavailable" else ""})
            if result and index is not None:
                result_data[key] = (entry["result"], index)
        with self.lock:
            if snapshot["id"] in self.snapshots:
                self.stock_match_cache[identity] = (rows, result_data, result_ids)
                while len(self.stock_match_cache) > 16:
                    self.stock_match_cache.popitem(last=False)
        return rows, result_data

    def stocks(self, payload, *, export=False):
        snapshot = self._snapshot(payload)
        metric = next((row for row in snapshot["metrics"] if row["id"] == payload.get("metric")), None)
        state = payload.get("state", "bull")
        if metric is None or state not in (*metric["states"], "unavailable"):
            raise DataError("股票明细指标或状态无效。")
        target = self._target(snapshot, payload)
        point = snapshot["points"][target] if target is not None else None
        search = payload.get("search", "")
        if not isinstance(search, str) or len(search) > 100:
            raise DataError("股票搜索须为不超过100字的文本。")
        page, size = payload.get("page", 1), payload.get("pageSize", 60)
        if type(page) is not int or page < 1 or type(size) is not int or not 1 <= size <= 200:
            raise DataError("分页参数无效。")
        with closing(self._connect()) as db:
            db.execute("BEGIN")
            scope = sorted(stock_scope(payload, snapshot["stocks"]))
            rows, result_data = self._stock_matches(db, snapshot, scope, metric, state, point, normalize_search(search))
            total = len(rows)
            page = min(page, max(1, math.ceil(total / size)))
            selected = [{**row, "values": {}} for row in (rows if export else rows[(page - 1) * size:page * size])]
            process = None
            try:
                for row in selected:
                    if row["key"] not in result_data or state == "unavailable":
                        continue
                    result_id, index = result_data[row["key"]]
                    result = unpacked(db.execute("SELECT payload FROM results WHERE id=?", (result_id,)).fetchone()[0])
                    if index == len(result["points"]) - 1:
                        row["values"] = result["values"].get(metric["id"], {})
                        continue
                    cache_key = (snapshot["entries"][row["key"]]["result"], metric["id"], index)
                    with self.lock:
                        values = self.detail_cache.get(cache_key)
                    if values is None:
                        entry = snapshot["entries"][row["key"]]
                        raw = unpacked(db.execute("SELECT payload FROM raw_sources WHERE id=?", (entry["source"],)).fetchone()[0])
                        bars, _ = self._prepare(raw, result["factors"], snapshot["config"], {point: i for i, point in enumerate(snapshot["points"])})
                        if process is None:
                            process = self._launch()
                        computed = self._exchange(process, {"bars": bars, "parameters": snapshot["config"]["parameters"], "period": snapshot["config"]["period"],
                                                            "lookbacks": snapshot["config"]["lookbacks"], "metricIds": [metric["id"]], "detailsAt": index})
                        values = computed["values"].get(metric["id"], {})
                        with self.lock:
                            self.detail_cache[cache_key] = values
                            while len(self.detail_cache) > 128:
                                self.detail_cache.popitem(last=False)
                    row["values"] = values
            finally:
                self._stop(process)
        self._assert_current(snapshot)
        return {"version": snapshot["id"], "at": snapshot["times"][target] if target is not None else None, "period": snapshot["config"]["period"],
                "metric": metric["id"], "metricName": metric["name"], "state": state, "total": total, "page": page, "pageSize": size, "stocks": selected}

    def export(self, payload):
        kind, query = payload.get("type"), payload.get("query")
        if not isinstance(query, dict) or not isinstance(query.get("version"), str):
            raise DataError("导出必须指定已完成的指标统计版本。")
        if kind == "indicator-stocks":
            result = self.stocks(query, export=True)
            rows = [["时间", "周期", "指标", "状态", "股票代码", "股票名称", "判断数值", "不可计算原因", "版本"]]
            rows.extend([result["at"], result["period"], result["metricName"], LABELS.get(result["state"], "不可计算"), stock["key"], stock["name"],
                         json.dumps(stock["values"], ensure_ascii=False), stock["reason"], result["version"]] for stock in result["stocks"])
        elif kind in ("indicator-summary", "indicator-series"):
            result = self.query(query)
            rows = [["时间", "周期", "指标", "状态", "数量", "有效分母", "占比%", "范围股票", "不可计算", "规则", "版本"]]
            items = result["summary"] if kind == "indicator-summary" else result["series"]
            for item in items:
                for state, count in item["counts"].items():
                    rows.append([item.get("at", result["at"]), result["period"], item["name"], LABELS[state], count, item["denominators"][state],
                                 item["rates"][state], item["scopeTotal"], item["unavailable"], item["rule"], result["version"]])
        else:
            raise DataError("指标统计导出类型无效。")
        return csv_bytes(rows)
