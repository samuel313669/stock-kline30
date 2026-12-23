"""Incremental, sample-weighted market statistics over local TDX candles.

Only a complete build is queryable. A failed/interrupted build can be resumed
from committed per-stock entries; quotes never wait for the statistics worker.
"""
from __future__ import annotations

from collections import OrderedDict
from concurrent.futures import Future
import copy
import datetime as dt
from pathlib import Path
import sqlite3
import threading
import uuid

from analytics_store import (
    bulk_insert_columns,
    connect_duckdb,
    register_temp_view,
    remove_duckdb_files,
    resolve_engine,
)
from market_data import DataError, ENDS, now, read_minute_bars
import numpy as np
from paths import CACHE_DIR
from runtime_support import SnapshotReader
from search_utils import normalize_search, matches_stock
import logging

TIMES = tuple(f"{end // 60:02}:{end % 60:02}" for end in ENDS)
VERSION = "1"  # Bump on changes to stored formulas or minute-bar parsing.
SORTS = {"key", "name", "count", "up", "down", "flat", "upRate", "avgReturn",
         "avgAmplitude", "totalVolume", "avgVolume"}


class StatsNotReady(DataError):
    pass


def finish(row):
    count = row["count"]
    return {**row, "flat": count - row["up"] - row["down"],
            "upRate": row["up"] / count * 100 if count else None,
            "avgReturn": row["returnSum"] / count if count else None,
            "avgAmplitude": row["amplitudeSum"] / count if count else None,
            "avgVolume": row["totalVolume"] / count if count else None}


def overall_summary(summaries, stocks):
    return finish({"stocks": stocks, **{key: sum(row[key] for row in summaries)
                   for key in ("count", "up", "down", "returnSum", "amplitudeSum", "totalVolume")}})


def date_range(payload, dates, as_of):
    days, year = payload.get("days", 60), as_of.year
    if type(days) is not int or days not in (20, 60, 120, 0):
        raise DataError("日期预设必须为 20、60、120 或 0（今年）。")
    start = payload.get("start") or (dates[max(0, len(dates) - days)] if dates and days else f"{year}-01-01")
    end = payload.get("end") or (dates[-1] if dates else as_of.date().isoformat())
    try:
        for value in (start, end):
            parsed = dt.date.fromisoformat(value)
            if parsed.year != year or value != parsed.isoformat() or parsed > as_of.date():
                raise ValueError()
        if start > end:
            raise ValueError()
    except (TypeError, ValueError):
        raise DataError("请选择今年以内、截至今天且起止顺序正确的日期。") from None
    return start, end


def stock_scope(payload, stocks):
    keys = payload.get("codes")
    if keys is None:
        return set(stocks)
    if isinstance(keys, list) and len(keys) <= 20000 and all(isinstance(k, str) for k in keys):
        return set(keys) & stocks.keys()
    raise DataError("codes 必须为股票代码数组。")


class MarketStats(SnapshotReader):
    read_error = StatsNotReady
    def __init__(self, provider, cache_path=None, clock=now, *, engine=None):
        self.provider = provider
        self.path = Path(cache_path) if cache_path else CACHE_DIR / "market-stats.sqlite"
        self.analytics_path = self.path.with_suffix(".duckdb")
        self.analytics_engine = resolve_engine(engine)
        self._analytics_ready = False
        self.clock = clock
        self.lock = threading.RLock()
        self.init_reads()
        self.job = None
        self.snapshot = None
        self.cache = OrderedDict()
        self.segment_cache = OrderedDict()
        self.rank_cache = OrderedDict()
        self.matrix_index = OrderedDict()
        self.inflight = {}

    def _connect(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=30)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=NORMAL")
        return db

    def _analytics_connect(self):
        return connect_duckdb(self.analytics_path)

    def _use_duckdb(self):
        return self.analytics_engine == "duckdb" and self._analytics_ready

    def _read_connect(self):
        return self._analytics_connect() if self._use_duckdb() else self._connect()

    def _schema(self, db):
        db.executescript("""
            CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS sources (
                year INTEGER, key TEXT, fingerprint TEXT, status TEXT, error TEXT,
                incomplete INTEGER, first_date TEXT, last_date TEXT, recheck_at TEXT,
                PRIMARY KEY(year, key));
            CREATE TABLE IF NOT EXISTS candles (
                year INTEGER, key TEXT, date TEXT, slot TEXT, up INTEGER, down INTEGER,
                ret REAL, amplitude REAL, volume INTEGER,
                PRIMARY KEY(year, key, date, slot)) WITHOUT ROWID;
        """)
        db.execute("CREATE INDEX IF NOT EXISTS candles_date_cover ON candles(year,date,key,slot,up,down,ret,amplitude,volume)")
        identity = VERSION + "|" + str(self.provider.home.resolve()).casefold()
        old = db.execute("SELECT value FROM meta WHERE key='identity'").fetchone()
        reset = not old or old[0] != identity
        if reset:
            with db:
                db.execute("DELETE FROM candles")
                db.execute("DELETE FROM sources")
                db.execute("DELETE FROM meta WHERE key='analytics_sync'")
                db.execute("INSERT OR REPLACE INTO meta VALUES ('identity', ?)", (identity,))
        return identity, reset

    def start(self):
        with self.lock:
            if self.job and self.job["status"] == "running":
                return copy.deepcopy(self.job)
            as_of = self.clock()
            stocks = self.provider.catalog()["stocks"]
            self.snapshot = None
            self.cache.clear()
            self.segment_cache.clear()
            self.rank_cache.clear()
            self.matrix_index.clear()
            self.job = {"id": uuid.uuid4().hex, "status": "running", "year": as_of.year,
                        "total": len(stocks), "processed": 0, "parsed": 0, "cached": 0,
                        "success": 0, "missing": 0, "empty": 0, "error": 0,
                        "incompleteBars": 0, "startedAt": as_of.isoformat(), "current": None}
            result = copy.deepcopy(self.job)
            threading.Thread(target=self._build, args=(stocks, as_of), daemon=True,
                             name="market-statistics").start()
            return result

    def status(self, job_id):
        with self.lock:
            if not self.job or self.job["id"] != job_id:
                raise KeyError(job_id)
            return copy.deepcopy(self.job)

    @staticmethod
    def _fingerprint(path):
        try:
            stat = path.stat()
            return f"{stat.st_size}:{stat.st_mtime_ns}"
        except FileNotFoundError:
            return "missing"

    @staticmethod
    def _candle_columns(rows):
        cols = list(zip(*rows))
        return {
            "year": np.array(cols[0], dtype=np.int16),
            "key": np.array(cols[1], dtype=object),
            "date": np.array(cols[2], dtype=object),
            "slot": np.array(cols[3], dtype=object),
            "up": np.array(cols[4], dtype=np.int8),
            "down": np.array(cols[5], dtype=np.int8),
            "ret": np.array(cols[6], dtype=np.float64),
            "amplitude": np.array(cols[7], dtype=np.float64),
            "volume": np.array(cols[8], dtype=np.int64),
        }

    def _sync_analytics(self, sqlite_db, year, identity, total_stocks, removed_keys, changed_bars, identity_reset):
        if self.analytics_engine != "duckdb":
            self._analytics_ready = False
            return
        sqlite_sync = sqlite_db.execute("SELECT value FROM meta WHERE key='analytics_sync'").fetchone()
        sqlite_token = sqlite_sync[0] if sqlite_sync else None

        def _run_sync(force_full=False):
            ddb = self._analytics_connect()
            try:
                ddb.execute("""
                    CREATE TABLE IF NOT EXISTS meta (key VARCHAR PRIMARY KEY, value VARCHAR NOT NULL);
                    CREATE TABLE IF NOT EXISTS candles (
                        year SMALLINT NOT NULL, key VARCHAR NOT NULL, date VARCHAR NOT NULL, slot VARCHAR NOT NULL,
                        up TINYINT NOT NULL, down TINYINT NOT NULL, ret DOUBLE NOT NULL, amplitude DOUBLE NOT NULL,
                        volume BIGINT NOT NULL
                    );
                """)
                meta_rows = dict(ddb.execute("SELECT key, value FROM meta").fetchall())
                in_sync = (
                    not force_full
                    and not identity_reset
                    and meta_rows.get("identity") == identity
                    and sqlite_token is not None
                    and meta_rows.get("sync_token") == sqlite_token
                )
                if in_sync and not removed_keys and not changed_bars:
                    return
                new_token = uuid.uuid4().hex
                delta_count = len(removed_keys) + len(changed_bars)
                incremental = in_sync and delta_count <= max(200, total_stocks // 5)
                if incremental:
                    ddb.execute("BEGIN")
                    try:
                        keys_to_delete = sorted(removed_keys | changed_bars.keys())
                        for offset in range(0, len(keys_to_delete), 500):
                            batch = keys_to_delete[offset:offset + 500]
                            placeholders = ",".join("?" for _ in batch)
                            ddb.execute(f"DELETE FROM candles WHERE year=? AND key IN ({placeholders})", [year, *batch])
                        insert_rows = [row for rows in changed_bars.values() for row in rows]
                        if insert_rows:
                            bulk_insert_columns(ddb, "candles", self._candle_columns(insert_rows))
                        ddb.execute("INSERT OR REPLACE INTO meta VALUES ('sync_token', ?)", [new_token])
                        ddb.execute("COMMIT")
                    except BaseException:
                        ddb.execute("ROLLBACK")
                        raise
                else:
                    ddb.execute("BEGIN")
                    try:
                        ddb.execute("DELETE FROM candles")
                        cur = sqlite_db.execute(
                            "SELECT year, key, date, slot, up, down, ret, amplitude, volume "
                            "FROM candles INDEXED BY candles_date_cover"
                        )
                        while True:
                            chunk = cur.fetchmany(500_000)
                            if not chunk:
                                break
                            bulk_insert_columns(ddb, "candles", self._candle_columns(chunk))
                        ddb.execute("INSERT OR REPLACE INTO meta VALUES ('identity', ?)", [identity])
                        ddb.execute("INSERT OR REPLACE INTO meta VALUES ('sync_token', ?)", [new_token])
                        ddb.execute("COMMIT")
                    except BaseException:
                        ddb.execute("ROLLBACK")
                        raise
                    ddb.execute("CHECKPOINT")
            finally:
                ddb.close()
            with sqlite_db:
                sqlite_db.execute("INSERT OR REPLACE INTO meta VALUES ('analytics_sync', ?)", (new_token,))

        try:
            _run_sync(force_full=False)
            self._analytics_ready = True
        except Exception as exc:
            logging.getLogger("kline30").warning("market duckdb sync failed, rebuilding: %s", exc)
            try:
                remove_duckdb_files(self.analytics_path)
                _run_sync(force_full=True)
                self._analytics_ready = True
            except Exception:
                logging.getLogger("kline30").exception("market duckdb rebuild failed, falling back to sqlite")
                self._analytics_ready = False

    def _build(self, stocks, as_of):
        db = None
        try:
            db = self._connect()
            identity, identity_reset = self._schema(db)
            year = as_of.year
            known = {row["key"]: dict(row) for row in db.execute("SELECT * FROM sources WHERE year=?", (year,))}
            current_keys = {s["key"] for s in stocks}
            removed_keys = known.keys() - current_keys
            changed_bars = {}
            with db:
                for key in removed_keys:
                    db.execute("DELETE FROM candles WHERE year=? AND key=?", (year, key))
                    db.execute("DELETE FROM sources WHERE year=? AND key=?", (year, key))
            sources = {}
            for stock in stocks:
                key, exchange = stock["key"], stock["exchange"]
                path = self.provider.home / "vipdoc" / exchange / "fzline" / f"{exchange}{key}.lc5"
                with self.lock:
                    self.job["current"] = {"key": key, "name": stock["name"]}
                # File/parse errors are isolated to this stock.
                try:
                    fingerprint = self._fingerprint(path)
                    old = known.get(key)
                    cached = bool(old and old["fingerprint"] == fingerprint and old["status"] != "error"
                                  and (not old["recheck_at"] or old["recheck_at"] > as_of.isoformat()))
                    if cached:
                        source = old
                    else:
                        source = {"key": key, "fingerprint": fingerprint, "status": "missing", "error": "",
                                  "incomplete": 0, "first_date": None, "last_date": None, "recheck_at": None}
                        bars = []
                        if fingerprint != "missing":
                            metadata = {}
                            bars, incomplete = read_minute_bars(path, year, as_of, metadata=metadata)
                            if self._fingerprint(path) != fingerprint:
                                raise DataError("分钟文件正在更新，请刷新统计重试。")
                            source.update(status="success" if bars else "empty", incomplete=incomplete,
                                          first_date=bars[0][0] if bars else None, last_date=bars[-1][0] if bars else None,
                                          recheck_at=metadata["nextRecordAt"])
                except Exception as exc:
                    cached, bars = False, []
                    source = {"key": key, "fingerprint": "", "status": "error",
                              "error": str(exc) if isinstance(exc, DataError) else "无法读取通达信分钟文件，请检查文件后刷新。",
                              "incomplete": 0, "first_date": None, "last_date": None, "recheck_at": None}
                if not cached:
                    candle_rows = [
                        (year, key, b[0], b[1], int(b[5] > b[2]), int(b[5] < b[2]),
                         (b[5] - b[2]) / b[2] * 100, (b[3] - b[4]) / b[2] * 100, b[6])
                        for b in bars
                    ]
                    changed_bars[key] = candle_rows
                    # Database errors abort the build, rather than masquerading as bad quote files.
                    with db:
                        db.execute("DELETE FROM candles WHERE year=? AND key=?", (year, key))
                        db.executemany("INSERT INTO candles VALUES (?,?,?,?,?,?,?,?,?)", candle_rows)
                        db.execute("INSERT OR REPLACE INTO sources VALUES (?,?,?,?,?,?,?,?,?)",
                                   (year, key, source["fingerprint"], source["status"], source["error"],
                                    source["incomplete"], source["first_date"], source["last_date"], source["recheck_at"]))
                sources[key] = source
                with self.lock:
                    self.job["processed"] += 1
                    self.job["cached" if cached else "parsed"] += 1
                    self.job[source["status"]] += 1
                    self.job["incompleteBars"] += source["incomplete"]
            dates = [r[0] for r in db.execute("SELECT DISTINCT date FROM candles WHERE year=? ORDER BY date", (year,))]
            self._sync_analytics(db, year, identity, len(stocks), removed_keys, changed_bars, identity_reset)
            db.close()
            db = None
            with self.lock:
                self.job.update(status="complete", current=None, finishedAt=self.clock().isoformat(),
                                dataStart=dates[0] if dates else None, dataEnd=dates[-1] if dates else None,
                                tradingDays=len(dates))
                self.snapshot = {"year": year, "stocks": {s["key"]: s for s in stocks}, "sources": sources,
                                 "dates": dates, "version": self.job["id"], "builtAt": self.job["finishedAt"]}
        except Exception:
            logging.getLogger("kline30").exception("market build failed")
            if db is not None:
                db.close()
                db = None
            with self.lock:
                self.job.update(status="failed", current=None,
                                message="全市场统计未完成，请检查缓存磁盘和通达信目录后重试。已完成的股票会保留缓存。")
        finally:
            if db is not None:
                db.close()

    def _base(self, start, end, scope=None):
        snapshot = self.snapshot
        if scope is not None and not scope:
            return []
        subset = tuple(sorted(scope)) if scope is not None and len(scope) <= 200 and len(scope) < len(snapshot["stocks"]) else None
        key = (snapshot["version"], start, end, subset)
        whole = (snapshot["version"], start, end, None)
        with self.lock:
            hit = key if key in self.cache else whole if whole in self.cache else None
            if hit is not None:
                self.cache.move_to_end(hit)
                logging.getLogger("kline30").info("aggregate cache=hit version=%s", snapshot["version"])
                return self.cache[hit]
            future = self.inflight.get(key)
            owner = future is None
            if owner:
                future = self.inflight[key] = Future()
        if not owner:
            return future.result()
        try:
            db = self.read_connection()
            clause, parameters = "", [snapshot["year"], start, end]
            if subset is not None:
                clause = " AND key IN (" + ",".join("?" for _ in subset) + ")"
                parameters.extend(subset)
            use_duckdb = self._use_duckdb()
            if use_duckdb:
                cols = ("key", "slot", "count", "up", "down", "returnSum", "amplitudeSum", "totalVolume")
                cur = db.execute(f"""
                    SELECT key, slot, COUNT(*) AS count,
                           CAST(SUM(up) AS BIGINT) AS up,
                           CAST(SUM(down) AS BIGINT) AS down,
                           CAST(SUM(ret) AS DOUBLE) AS returnSum,
                           CAST(SUM(amplitude) AS DOUBLE) AS amplitudeSum,
                           CAST(SUM(volume) AS BIGINT) AS totalVolume
                    FROM candles WHERE year=? AND date BETWEEN ? AND ? {clause}
                    GROUP BY key, slot ORDER BY key, slot
                """, parameters)
                rows = [dict(zip(cols, r)) for r in cur.fetchall()]
                index = "duckdb"
            else:
                selected_days = sum(start <= day <= end for day in snapshot["dates"])
                index = "candles_date_cover" if subset is None and selected_days * 3 <= len(snapshot["dates"]) else "sqlite_autoindex_candles_1"
                rows = [dict(row) for row in db.execute(f"""
                    SELECT key, slot, COUNT(*) AS count, SUM(up) AS up, SUM(down) AS down,
                           SUM(ret) AS returnSum, SUM(amplitude) AS amplitudeSum, SUM(volume) AS totalVolume
                    FROM candles INDEXED BY {index} WHERE year=? AND date BETWEEN ? AND ? {clause}
                    GROUP BY key, slot ORDER BY key, slot
                """, parameters)]
            with self.lock:
                if self.snapshot_current(snapshot):
                    self.cache[key] = rows
                    while len(self.cache) > 4:
                        self.cache.popitem(last=False)
                future.set_result(rows)
            logging.getLogger("kline30").info("aggregate cache=miss engine=%s index=%s version=%s",
                                              "duckdb" if use_duckdb else "sqlite", index, snapshot["version"])
            return rows
        except BaseException as exc:
            future.set_exception(exc)
            raise
        finally:
            with self.lock:
                self.inflight.pop(key, None)

    @staticmethod
    def _paginate(result, page, size):
        total = len(result["ranking"])
        page = min(page, max(1, (total + size - 1) // size))
        return {**result, "ranking": result["ranking"][(page - 1) * size:page * size],
                "page": page, "pageSize": size, "total": total}

    def _slot_matrix(self, snapshot, start, end, scope, page_ranking):
        if not page_ranking:
            return []
        rows = self._base(start, end, scope)
        subset = tuple(sorted(scope)) if scope is not None and len(scope) <= 200 and len(scope) < len(snapshot["stocks"]) else None
        index_key = (snapshot["version"], start, end, subset)
        with self.lock:
            cached = self.matrix_index.get(index_key)
            if cached is not None and cached[0] is rows:
                self.matrix_index.move_to_end(index_key)
                by_key = cached[1]
            else:
                by_key = None
        if by_key is None:
            by_key = {}
            for row in rows:
                by_key.setdefault(row["key"], {})[row["slot"]] = finish(row)
            with self.lock:
                if self.snapshot_current(snapshot):
                    self.matrix_index[index_key] = (rows, by_key)
                    while len(self.matrix_index) > 4:
                        self.matrix_index.popitem(last=False)
        return [{
            "key": row["key"],
            "code": row["code"],
            "name": row["name"],
            "slots": {slot: by_key.get(row["key"], {}).get(slot) for slot in TIMES},
        } for row in page_ranking]

    @staticmethod
    def _integer(payload, key, default, low, high):
        value = payload.get(key, default)
        if type(value) is not int or not low <= value <= high:
            raise DataError(f"{key} 必须是 {low} 至 {high} 的整数。")
        return value

    def query(self, payload, *, export=False):
        if not isinstance(payload, dict):
            raise DataError("统计查询必须为 JSON 对象。")
        with self.read_snapshot():
            if not self.snapshot or self.snapshot["year"] != self.clock().year:
                raise StatsNotReady("统计正在准备或需要刷新，请等待全市场计算完成。")
            if payload.get("version") is not None and payload["version"] != self.snapshot["version"]:
                raise StatsNotReady("行情版本已更新，请重新生成分段。")
            snapshot = self.snapshot
            dates, year = snapshot["dates"], snapshot["year"]
            start, end = date_range(payload, dates, self.clock())
            scope = stock_scope(payload, snapshot["stocks"])
            slot = payload.get("slot", TIMES[0])
            sort, order = payload.get("sort", "upRate"), payload.get("order", "desc")
            if not isinstance(slot, str) or slot not in TIMES or not isinstance(sort, str) or sort not in SORTS or order not in ("asc", "desc"):
                raise DataError("时段或排序参数无效。")
            search = payload.get("search", "")
            if not isinstance(search, str) or len(search) > 200:
                raise DataError("搜索内容不能超过 200 字。")
            search = normalize_search(search)
            minimum = self._integer(payload, "minSamples", 0, 0, 100000)
            page_size = self._integer(payload, "pageSize", 60, 1, 200)
            page = self._integer(payload, "page", 1, 1, 100000)
            cache_key = (snapshot["version"], start, end, tuple(sorted(scope)), slot, sort, order, search, minimum)
            with self.lock:
                cached = self.rank_cache.get(cache_key)
                if cached is not None:
                    self.rank_cache.move_to_end(cache_key)
            if cached is not None:
                logging.getLogger("kline30").info("ranking cache=hit version=%s", snapshot["version"])
                if export:
                    return {**cached, "total": len(cached["ranking"])}
                paged = self._paginate(cached, page, page_size)
                return {**paged, "slotMatrix": self._slot_matrix(snapshot, start, end, scope, paged["ranking"])}
            summaries = {t: {"slot": t, "stocks": 0, "count": 0, "up": 0, "down": 0,
                             "returnSum": 0., "amplitudeSum": 0., "totalVolume": 0} for t in TIMES}
            ranking, participating = [], set()
            for row in self._base(start, end, scope):
                if row["key"] not in scope:
                    continue
                participating.add(row["key"])
                summary = summaries[row["slot"]]
                summary["stocks"] += 1
                for field in ("count", "up", "down", "returnSum", "amplitudeSum", "totalVolume"):
                    summary[field] += row[field]
                stock = snapshot["stocks"][row["key"]]
                if row["slot"] == slot and row["count"] >= minimum and matches_stock(stock, search):
                    ranking.append({**finish(row), **stock})
            # Stable secondary ordering: sample count DESC, stock code ASC.
            ranking.sort(key=lambda r: (-r["count"], r["key"]))
            ranking.sort(key=lambda r: r[sort], reverse=order == "desc")
            total = len(ranking)
            page = min(page, max(1, (total + page_size - 1) // page_size))
            coverage = {status: sum(snapshot["sources"][k]["status"] == status for k in scope)
                        for status in ("success", "missing", "empty", "error")}
            issues = []
            for key in sorted(scope):
                source = snapshot["sources"][key]
                if source["status"] != "success" or key not in participating or source["incomplete"]:
                    issues.append({**snapshot["stocks"][key], "status": source["status"],
                                   "reason": source["error"] or {"missing": "缺少本地分钟文件", "empty": "今年无完整30分钟K线"}.get(source["status"],
                                             "所选日期无有效样本" if key not in participating else "存在不完整K线，已跳过"),
                                   "incompleteBars": source["incomplete"], "dataStart": source["first_date"], "dataEnd": source["last_date"]})
            used_dates = [d for d in dates if start <= d <= end]
            last_dates = [snapshot["sources"][k]["last_date"] for k in scope if snapshot["sources"][k]["last_date"]]
            result = {"version": snapshot["version"], "year": year, "start": start, "end": end,
                    "tradingDays": len(used_dates), "calendarStart": dates[0] if dates else None,
                    "calendarEnd": dates[-1] if dates else None, "slot": slot,
                    "summary": [finish(r) for r in summaries.values()],
                    "overallSummary": overall_summary(list(summaries.values()), len(participating)),
                    "ranking": ranking, "page": page,
                    "pageSize": page_size, "total": total,
                    "coverage": {**coverage, "total": len(scope), "participating": len(participating),
                                 "noSamples": len(scope) - len(participating),
                                 "earliestLastDate": min(last_dates) if last_dates else None,
                                 "latestLastDate": max(last_dates) if last_dates else None,
                                 "issues": issues}}
            result["dataMeta"] = {"source": "通达信分钟缓存", "dataEnd": dates[-1] if dates else None,
                                  "updatedAt": snapshot.get("builtAt"), "status": "complete"}
            with self.lock:
                if self.snapshot_current(snapshot):
                    self.rank_cache[cache_key] = result
                    while len(self.rank_cache) > 8:
                        self.rank_cache.popitem(last=False)
            if export:
                return {**result, "total": len(result["ranking"])}
            paged = self._paginate(result, page, page_size)
            return {**paged, "slotMatrix": self._slot_matrix(snapshot, start, end, scope, paged["ranking"])}

    def compare(self, payload):
        """Compare two inclusive ranges against one complete market snapshot.

        Ranges may overlap or appear in either order. Reuse query's weighting,
        scope and range cache; ranking-only filters deliberately do not apply.
        Both queries reuse one captured snapshot; a refresh rejects the response.
        """
        if not isinstance(payload, dict):
            raise DataError("对比查询必须为 JSON 对象。")
        with self.read_snapshot():
            if not self.snapshot or self.snapshot["year"] != self.clock().year:
                raise StatsNotReady("请等待全市场统计准备完成，再比较时间段。")
            ranges = {}
            for key in ("a", "b"):
                period = payload.get(key)
                if not isinstance(period, dict) or not period.get("start") or not period.get("end"):
                    raise DataError(f"请指定时间段 {key.upper()} 的开始和结束日期。")
                start, end = date_range({"start": period["start"], "end": period["end"]},
                                        self.snapshot["dates"], self.clock())
                ranges[key] = {"start": start, "end": end}
            periods = {}
            for key, period in ranges.items():
                result = self.query({**period, "codes": payload.get("codes"),
                                     "version": payload.get("version"), "pageSize": 1})
                periods[key] = {field: result[field] for field in ("start", "end", "tradingDays", "summary", "overallSummary")}
                periods[key]["coverage"] = {field: value for field, value in result["coverage"].items() if field != "issues"}
            metrics = ("stocks", "count", "up", "down", "flat", "upRate", "avgReturn",
                       "avgAmplitude", "totalVolume", "avgVolume")
            difference = [{"slot": a["slot"], **{
                field: b[field] - a[field] if a[field] is not None and b[field] is not None else None
                for field in metrics}} for a, b in zip(periods["a"]["summary"], periods["b"]["summary"])]
            return {"version": self.snapshot["version"], "year": self.snapshot["year"],
                    "scopeTotal": periods["a"]["coverage"]["total"], **periods, "difference": difference,
                    "overallDifference": {field: periods["b"]["overallSummary"][field] - periods["a"]["overallSummary"][field]
                        if periods["a"]["overallSummary"][field] is not None and periods["b"]["overallSummary"][field] is not None else None
                        for field in metrics}}

    def segment_context(self, payload):
        if not isinstance(payload, dict):
            raise DataError("分段查询必须为 JSON 对象。")
        with self.lock:
            if not self.snapshot or self.snapshot["year"] != self.clock().year:
                raise StatsNotReady("请等待全市场统计准备完成，再生成分段。")
            if payload.get("version") is not None and payload["version"] != self.snapshot["version"]:
                raise StatsNotReady("行情版本已变化，请重新查询。")
            dates = list(self.snapshot["dates"])
            start, end = date_range(payload, dates, self.clock())
            return {"dates": dates, "start": start, "end": end, "version": self.snapshot["version"]}

    def _query_segment_summaries_duckdb(self, db, date_view, join_stock, ranges, summaries, participants):
        year = self.snapshot["year"]
        start_min, end_max = ranges[0][0], ranges[-1][1]
        cur = db.execute(f"""
            SELECT d.segment, c.slot, COUNT(DISTINCT c.key) AS stocks, COUNT(*) AS count,
                   CAST(SUM(c.up) AS BIGINT) AS up,
                   CAST(SUM(c.down) AS BIGINT) AS down,
                   CAST(SUM(c.ret) AS DOUBLE) AS returnSum,
                   CAST(SUM(c.amplitude) AS DOUBLE) AS amplitudeSum,
                   CAST(SUM(c.volume) AS BIGINT) AS totalVolume
            FROM candles AS c JOIN {date_view} AS d ON d.date=c.date{join_stock}
            WHERE c.year=? AND c.date BETWEEN ? AND ? GROUP BY d.segment, c.slot
        """, [year, start_min, end_max])
        for seg, slot, stocks_cnt, count, up, down, ret_sum, amp_sum, vol_sum in cur.fetchall():
            summaries[seg][slot] = {
                "slot": slot, "stocks": int(stocks_cnt), "count": int(count),
                "up": int(up), "down": int(down), "returnSum": float(ret_sum),
                "amplitudeSum": float(amp_sum), "totalVolume": int(vol_sum),
            }
        cur2 = db.execute(f"""
            SELECT d.segment, COUNT(DISTINCT c.key) AS stocks
            FROM candles AS c JOIN {date_view} AS d ON d.date=c.date{join_stock}
            WHERE c.year=? AND c.date BETWEEN ? AND ? GROUP BY d.segment
        """, [year, start_min, end_max])
        for seg, stocks_cnt in cur2.fetchall():
            participants[seg] = int(stocks_cnt)

    def with_segment_summaries(self, result, payload):
        """Aggregate every segment in one scan; do not build every stock ranking.

        Temporary date/scope tables live only in this connection. The persistent
        candle cache remains unchanged. Results use the same sample weighting as
        query(), including COUNT(DISTINCT key) for participating stocks per slot.
        """
        with self.read_snapshot():
            if not self.snapshot or self.snapshot["year"] != self.clock().year or result["version"] != self.snapshot["version"]:
                raise StatsNotReady("行情版本已更新，请重新生成分段。")
            scope = stock_scope(payload, self.snapshot["stocks"])
            ranges = tuple((row["start"], row["end"]) for row in result["segments"])
            key = (result["version"], ranges, tuple(sorted(scope)))
            with self.lock:
                cached = self.segment_cache.get(key)
            if cached is None:
                summaries = [{slot: {"slot": slot, "stocks": 0, "count": 0, "up": 0, "down": 0,
                                      "returnSum": 0., "amplitudeSum": 0., "totalVolume": 0} for slot in TIMES}
                             for _ in ranges]
                participants = [0 for _ in ranges]
                if scope and ranges:
                    with self.connection_scope() as db:
                        if self._use_duckdb():
                            date_pairs = [
                                (day, i) for i, (start, end) in enumerate(ranges)
                                for day in self.snapshot["dates"] if start <= day <= end
                            ]
                            if date_pairs:
                                date_map = {
                                    "date": np.array([d for d, _ in date_pairs], dtype=object),
                                    "segment": np.array([i for _, i in date_pairs], dtype=np.int32),
                                }
                                full_market = len(scope) == len(self.snapshot["stocks"])
                                with register_temp_view(db, "seg_dates", date_map) as date_view:
                                    if full_market:
                                        self._query_segment_summaries_duckdb(
                                            db, date_view, "", ranges, summaries, participants
                                        )
                                    else:
                                        stock_map = {"key": np.array(sorted(scope), dtype=object)}
                                        with register_temp_view(db, "seg_stocks", stock_map) as stock_view:
                                            self._query_segment_summaries_duckdb(
                                                db, date_view, f" JOIN {stock_view} AS s ON s.key=c.key",
                                                ranges, summaries, participants
                                            )
                        else:
                            db.execute("CREATE TEMP TABLE selected_dates (date TEXT PRIMARY KEY, segment INTEGER) WITHOUT ROWID")
                            db.executemany("INSERT INTO selected_dates VALUES (?,?)", (
                                (day, i) for i, (start, end) in enumerate(ranges)
                                for day in self.snapshot["dates"] if start <= day <= end))
                            db.execute("CREATE TEMP TABLE selected_stocks (key TEXT PRIMARY KEY) WITHOUT ROWID")
                            db.executemany("INSERT INTO selected_stocks VALUES (?)", ((code,) for code in sorted(scope)))
                            rows = db.execute("""
                                SELECT d.segment, c.slot, COUNT(DISTINCT c.key) AS stocks, COUNT(*) AS count,
                                       SUM(c.up) AS up, SUM(c.down) AS down, SUM(c.ret) AS returnSum,
                                       SUM(c.amplitude) AS amplitudeSum, SUM(c.volume) AS totalVolume
                                FROM candles AS c JOIN selected_dates AS d ON d.date=c.date
                                JOIN selected_stocks AS s ON s.key=c.key
                                WHERE c.year=? AND c.date BETWEEN ? AND ? GROUP BY d.segment, c.slot
                            """, (self.snapshot["year"], ranges[0][0], ranges[-1][1]))
                            for row in rows:
                                entry = dict(row)
                                index = entry.pop("segment")
                                summaries[index][entry["slot"]] = entry
                            for row in db.execute("""SELECT d.segment, COUNT(DISTINCT c.key) AS stocks
                                FROM candles c JOIN selected_dates d ON d.date=c.date JOIN selected_stocks s ON s.key=c.key
                                WHERE c.year=? AND c.date BETWEEN ? AND ? GROUP BY d.segment""",
                                (self.snapshot["year"], ranges[0][0], ranges[-1][1])):
                                participants[row["segment"]] = row["stocks"]
                cached = [{"summary": [finish(row) for row in group.values()],
                    "overallSummary": overall_summary(list(group.values()), participants[i])} for i, group in enumerate(summaries)]
                with self.lock:
                    if self.snapshot_current(self.snapshot):
                        self.segment_cache[key] = cached
                        while len(self.segment_cache) > 4:
                            self.segment_cache.popitem(last=False)
            with self.lock:
                if key in self.segment_cache:
                    self.segment_cache.move_to_end(key)
            return {**result, "scopeTotal": len(scope),
                    "segments": [{**row, **summary} for row, summary in zip(result["segments"], cached)]}
