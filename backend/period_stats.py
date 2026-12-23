"""Asynchronous, complete-coverage daily statistics using TDX + Tushare factors.

The independent cache never changes the existing minute-statistics database.
Network synchronization happens only in a worker, never in a query request.
"""
from collections import OrderedDict
import copy
import datetime as dt
import logging
from pathlib import Path
import os
import sqlite3
import threading
from runtime_support import SnapshotReader, NetworkGate
import time
import uuid

from analytics_store import (
    bulk_insert_columns,
    connect_duckdb,
    register_temp_view,
    remove_duckdb_files,
    resolve_engine,
)
from board_indices import parse_daily
import numpy as np
from market_data import DataError
from paths import CACHE_DIR
from market_stats import StatsNotReady, date_range, stock_scope
from period_metrics import period_metrics, stock_summary, difference, SUMMARY_FIELDS
from factor_sync import cached_day_factors, day_cache_signature, fetch_day_factors
from factor_cache import import_factor_files
from factor_policy import next_update, updated_today, updates_allowed
from search_utils import normalize_search, matches_stock

SORTS = {"key", "name", "periodReturn", "amplitude", "upDays", "downDays", "flatDays",
         "tradingDays", "totalVolume", "avgDailyVolume"}


class Cancelled(Exception):
    pass


class PeriodStats(SnapshotReader):
    read_error = StatsNotReady
    def __init__(self, provider, market, cache_path=None, factor_fetcher=None, *, engine=None):
        self.provider, self.market = provider, market
        self.clock = market.clock
        self.path = Path(cache_path) if cache_path else CACHE_DIR / "period-stats.sqlite"
        self.analytics_path = self.path.with_suffix(".duckdb")
        self.analytics_engine = resolve_engine(engine)
        self._analytics_ready = False
        self.factor_fetcher = factor_fetcher or self._fetch_factors
        self.lock = threading.RLock()
        self.init_reads()
        self.network_gate = getattr(provider, "network_gate", None) or NetworkGate()
        self.build_lock = threading.Lock()
        self.snapshot = self.job = None
        self.cache = OrderedDict()

    def read_locks(self):
        return (self.market.lock, self.lock)

    def snapshot_current(self, captured):
        current = self.market._snapshot
        return (super().snapshot_current(captured) and current is not None
                and captured["marketVersion"] == current["version"]
                and current["year"] == self.clock().year
                and (not captured.get("factorRecheckAt") or self.clock() < captured["factorRecheckAt"]))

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

    def _schema(self, db, year):
        db.executescript("""
            CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
            CREATE TABLE IF NOT EXISTS daily_sources (code TEXT PRIMARY KEY, signature TEXT, reason TEXT);
            CREATE TABLE IF NOT EXISTS daily (code TEXT, date TEXT, open INTEGER, high INTEGER,
                low INTEGER, close INTEGER, volume INTEGER, PRIMARY KEY(code,date)) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS daily_date ON daily(date,code);
            CREATE TABLE IF NOT EXISTS factors (code TEXT, date TEXT, value REAL, fetched TEXT,
                PRIMARY KEY(code,date)) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS factors_date ON factors(date);
            CREATE TABLE IF NOT EXISTS factor_imports (path TEXT PRIMARY KEY, signature TEXT, dates TEXT);
            CREATE TABLE IF NOT EXISTS factor_days (date TEXT PRIMARY KEY, fetched TEXT);
            CREATE TABLE IF NOT EXISTS factor_sources (date TEXT PRIMARY KEY, signature TEXT);
        """)
        identity = "1|" + str(self.provider.home.resolve()).casefold() + "|" + str(year)
        old = db.execute("SELECT value FROM meta WHERE key='identity'").fetchone()
        reset = not old or old[0] != identity
        if reset:
            with db:
                db.execute("DELETE FROM daily")
                db.execute("DELETE FROM daily_sources")
                db.execute("DELETE FROM meta WHERE key='analytics_sync'")
                db.execute("INSERT OR REPLACE INTO meta VALUES ('identity',?)", (identity,))
        return identity, reset

    def start(self, payload):
        with self.market.lock:
            context = self.market.segment_context(payload)
            if payload.get("version") not in (None, context["version"]):
                raise StatsNotReady("行情版本已更新，请重新查询区间统计。")
            stocks = list(self.market.snapshot["stocks"].values())
            with self.lock:
                if (self.job and self.job["marketVersion"] == context["version"]
                        and (self.job["status"] == "running" or (self.job["status"] == "complete" and not payload.get("refresh")
                             and self.snapshot_current(self.snapshot)))):
                    return copy.deepcopy(self.job)
                self.snapshot = None
                self.cache.clear()
                job_id = uuid.uuid4().hex
                self.job = {"id": job_id, "status": "running", "marketVersion": context["version"],
                            "phase": "读取日线", "processed": 0, "total": len(stocks), "cached": 0,
                            "warnings": [], "year": self.clock().year}
                result = copy.deepcopy(self.job)
                threading.Thread(target=self._build, args=(job_id, stocks, context, self.clock()),
                                 daemon=True, name="period-statistics").start()
                return result

    def status(self, job_id):
        with self.lock:
            if not self.job or self.job["id"] != job_id:
                raise KeyError(job_id)
            return copy.deepcopy(self.job)

    def _check(self, job_id, version):
        # All nested locks in this module have the same market -> period order.
        with self.market.lock:
            current = self.market.snapshot
            with self.lock:
                if (not self.job or self.job["id"] != job_id or not current
                        or current["version"] != version or current["year"] != self.clock().year):
                    raise Cancelled()

    def _progress(self, job_id, **values):
        with self.lock:
            if self.job and self.job["id"] == job_id:
                self.job.update(values)

    def _fetch_factors(self, day):
        return fetch_day_factors(day, self.network_gate)

    def _import_factors(self, db, stocks, year):
        directory = getattr(self.provider, "cache_dir", None)
        if directory is None:
            return
        directory = Path(directory).absolute()
        requests = {directory / f"{stock['code']}-{cache_year}.json": (stock['code'], None)
                    for stock in stocks for cache_year in (year - 1, year)}
        import_factor_files(db, requests)

    def _build(self, job_id, stocks, context, as_of):
        # A replacement task must not publish while an older task can still write.
        with self.build_lock:
            self._build_locked(job_id, stocks, context, as_of)

    @staticmethod
    def _daily_columns(rows):
        cols = list(zip(*rows))
        return {
            "code": np.array(cols[0], dtype=object),
            "date": np.array(cols[1], dtype=object),
            "open": np.array(cols[2], dtype=np.int64),
            "high": np.array(cols[3], dtype=np.int64),
            "low": np.array(cols[4], dtype=np.int64),
            "close": np.array(cols[5], dtype=np.int64),
            "volume": np.array(cols[6], dtype=np.int64),
        }

    @staticmethod
    def _factor_columns(rows):
        cols = list(zip(*rows))
        return {
            "code": np.array(cols[0], dtype=object),
            "date": np.array(cols[1], dtype=object),
            "value": np.array(cols[2], dtype=np.float64),
        }

    def _reload_table_duckdb(self, ddb, sqlite_db, table, sql, col_builder):
        ddb.execute(f"DELETE FROM {table}")
        cur = sqlite_db.execute(sql)
        while True:
            chunk = cur.fetchmany(500_000)
            if not chunk:
                break
            bulk_insert_columns(ddb, table, col_builder(chunk))

    def _sync_analytics(self, sqlite_db, identity, total_stocks, removed_codes, changed_daily,
                        identity_reset, factors_full_dirty, changed_factor_days):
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
                    CREATE TABLE IF NOT EXISTS daily (
                        code VARCHAR NOT NULL, date VARCHAR NOT NULL,
                        open BIGINT NOT NULL, high BIGINT NOT NULL, low BIGINT NOT NULL,
                        close BIGINT NOT NULL, volume BIGINT NOT NULL
                    );
                    CREATE TABLE IF NOT EXISTS factors (
                        code VARCHAR NOT NULL, date VARCHAR NOT NULL, value DOUBLE NOT NULL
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
                has_daily_delta = bool(removed_codes or changed_daily)
                has_factor_delta = bool(factors_full_dirty or changed_factor_days)
                if in_sync and not has_daily_delta and not has_factor_delta:
                    return
                new_token = uuid.uuid4().hex
                full_reload = not in_sync
                ddb.execute("BEGIN")
                try:
                    if full_reload:
                        self._reload_table_duckdb(
                            ddb, sqlite_db, "daily",
                            "SELECT code, date, open, high, low, close, volume FROM daily ORDER BY date, code",
                            self._daily_columns,
                        )
                        self._reload_table_duckdb(
                            ddb, sqlite_db, "factors",
                            "SELECT code, date, value FROM factors ORDER BY date, code",
                            self._factor_columns,
                        )
                    else:
                        if has_daily_delta:
                            delta_count = len(removed_codes) + len(changed_daily)
                            if delta_count <= max(200, total_stocks // 5):
                                codes_to_delete = sorted(removed_codes | changed_daily.keys())
                                for offset in range(0, len(codes_to_delete), 500):
                                    batch = codes_to_delete[offset:offset + 500]
                                    placeholders = ",".join("?" for _ in batch)
                                    ddb.execute(f"DELETE FROM daily WHERE code IN ({placeholders})", batch)
                                insert_daily = [row for rows in changed_daily.values() for row in rows]
                                if insert_daily:
                                    bulk_insert_columns(ddb, "daily", self._daily_columns(insert_daily))
                            else:
                                self._reload_table_duckdb(
                                    ddb, sqlite_db, "daily",
                                    "SELECT code, date, open, high, low, close, volume FROM daily ORDER BY date, code",
                                    self._daily_columns,
                                )
                        if factors_full_dirty:
                            self._reload_table_duckdb(
                                ddb, sqlite_db, "factors",
                                "SELECT code, date, value FROM factors ORDER BY date, code",
                                self._factor_columns,
                            )
                        elif changed_factor_days:
                            days_to_delete = sorted(changed_factor_days.keys())
                            for offset in range(0, len(days_to_delete), 200):
                                batch = days_to_delete[offset:offset + 200]
                                placeholders = ",".join("?" for _ in batch)
                                ddb.execute(f"DELETE FROM factors WHERE date IN ({placeholders})", batch)
                            insert_factors = [row for rows in changed_factor_days.values() for row in rows]
                            if insert_factors:
                                bulk_insert_columns(ddb, "factors", self._factor_columns(insert_factors))
                    ddb.execute("INSERT OR REPLACE INTO meta VALUES ('identity', ?)", [identity])
                    ddb.execute("INSERT OR REPLACE INTO meta VALUES ('sync_token', ?)", [new_token])
                    ddb.execute("COMMIT")
                except BaseException:
                    ddb.execute("ROLLBACK")
                    raise
                if full_reload or factors_full_dirty:
                    ddb.execute("CHECKPOINT")
            finally:
                ddb.close()
            with sqlite_db:
                sqlite_db.execute("INSERT OR REPLACE INTO meta VALUES ('analytics_sync', ?)", (new_token,))

        try:
            _run_sync(force_full=False)
            self._analytics_ready = True
        except Exception as exc:
            logging.getLogger("kline30").warning("period duckdb sync failed, rebuilding: %s", exc)
            try:
                remove_duckdb_files(self.analytics_path)
                _run_sync(force_full=True)
                self._analytics_ready = True
            except Exception:
                logging.getLogger("kline30").exception("period duckdb rebuild failed, falling back to sqlite")
                self._analytics_ready = False

    def _build_locked(self, job_id, stocks, context, as_of):
        db = None
        try:
            self._check(job_id, context["version"])
            db = self._connect()
            identity, identity_reset = self._schema(db, as_of.year)
            cutoff = as_of.date() - dt.timedelta(days=as_of.hour < 15)
            sources = {}
            cached = 0
            current_codes = {stock["code"] for stock in stocks}
            removed_codes = set()
            changed_daily = {}
            for row in db.execute("SELECT code FROM daily_sources").fetchall():
                if row[0] not in current_codes:
                    removed_codes.add(row[0])
                    with db:
                        db.execute("DELETE FROM daily WHERE code=?", (row[0],))
                        db.execute("DELETE FROM daily_sources WHERE code=?", (row[0],))
            for i, stock in enumerate(stocks):
                self._check(job_id, context["version"])
                code, exchange = stock["code"], stock["exchange"]
                path = self.provider.home / "vipdoc" / exchange / "lday" / f"{exchange}{stock['key']}.day"
                reason, signature, rows = None, "", []
                try:
                    stat = path.stat()
                    signature = f"{stat.st_size}:{stat.st_mtime_ns}:{cutoff}:{as_of.year}"
                    old = db.execute("SELECT * FROM daily_sources WHERE code=?", (code,)).fetchone()
                    if old and old["signature"] == signature and old["reason"] is None:
                        cached += 1
                        sources[stock["key"]] = None
                        self._progress(job_id, processed=i + 1, cached=cached)
                        continue
                    rows = parse_daily(path.read_bytes(), cutoff, since=dt.date(as_of.year, 1, 1))
                    after = path.stat()
                    if (stat.st_size, stat.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
                        raise DataError("日线文件正在更新，请刷新后重试。")
                    if not rows:
                        reason = "本地日线没有已收盘的有效数据"
                except FileNotFoundError:
                    reason = "缺少本地日线文件"
                except (DataError, OSError) as exc:
                    reason = str(exc).replace("指数日线", "个股日线") if isinstance(exc, DataError) else "无法读取本地日线文件"
                daily_tuples = (
                    [(code, r["date"], r["open"], r["high"], r["low"], r["close"], r["volume"]) for r in rows]
                    if reason is None else []
                )
                changed_daily[code] = daily_tuples
                with db:
                    db.execute("DELETE FROM daily WHERE code=?", (code,))
                    if daily_tuples:
                        db.executemany("INSERT INTO daily VALUES (?,?,?,?,?,?,?)", daily_tuples)
                    db.execute("INSERT OR REPLACE INTO daily_sources VALUES (?,?,?)", (code, signature, reason))
                sources[stock["key"]] = reason
                self._progress(job_id, processed=i + 1, cached=cached)
            previous = db.execute("SELECT MAX(date) FROM daily WHERE date<?", (f"{as_of.year}-01-01",)).fetchone()[0]
            changes_before_import = db.total_changes
            self._import_factors(db, stocks, as_of.year)
            factors_full_dirty = identity_reset or (db.total_changes != changes_before_import)
            changed_factor_days = {}
            dates = [r[0] for r in db.execute("SELECT DISTINCT date FROM daily WHERE date>=? ORDER BY date",
                                              (previous or f"{as_of.year}-01-01",))]
            self._progress(job_id, phase="同步复权因子" if updates_allowed(as_of) else "读取本地复权因子",
                           processed=0, total=len(dates))
            warnings, failed = [], 0
            directory = getattr(self.provider, "cache_dir", self.path.parent / "factors")
            for i, day in enumerate(dates):
                self._check(job_id, context["version"])
                stamp = db.execute("SELECT fetched FROM factor_days WHERE date=?", (day,)).fetchone()
                has_cached = db.execute("SELECT 1 FROM factors WHERE date=? LIMIT 1", (day,)).fetchone()
                source = day_cache_signature(day, directory)
                applied = db.execute("SELECT signature FROM factor_sources WHERE date=?", (day,)).fetchone()
                changed = source is not None and (not applied or applied[0] != source)
                if changed or not has_cached or updates_allowed(as_of) and (not stamp or not updated_today(stamp[0], as_of)):
                    try:
                        factors, meta = cached_day_factors(
                            day, directory, as_of, self.factor_fetcher,
                            cache_only=not getattr(self.provider, "allow_factor_network", True))
                        self._check(job_id, context["version"])
                        with db:
                            # A successful snapshot replaces that date, including delisted/missing codes.
                            db.execute("DELETE FROM factor_imports")
                            db.execute("DELETE FROM factors WHERE date=?", (day,))
                            db.executemany("INSERT INTO factors VALUES (?,?,?,?)", ((code, day, value, meta["factorFetchedAt"]) for code, value in factors.items()))
                            db.execute("INSERT OR REPLACE INTO factor_days VALUES (?,?)", (day, meta["factorFetchedAt"]))
                            db.execute("INSERT OR REPLACE INTO factor_sources VALUES (?,?)", (day, meta["signature"]))
                        changed_factor_days[day] = [(code, day, value) for code, value in factors.items()]
                        if meta.get("factorWarning") and len(warnings) < 3:
                            warnings.append(f"{day}：{meta['factorWarning']}")
                        failed = 0
                    except DataError as exc:
                        failed += 1
                        if len(warnings) < 3:
                            warnings.append(f"{day}：{exc}")
                        if getattr(self.provider, "allow_factor_network", True) and updates_allowed(as_of) and failed >= 3:
                            warnings.append("连续同步失败，已停止网络请求；仅使用覆盖完整的缓存因子，下次18:00后更新。")
                            break
                self._progress(job_id, processed=i + 1)
            data_end = db.execute("SELECT MAX(date) FROM daily WHERE date>=?", (f"{as_of.year}-01-01",)).fetchone()[0]
            factor_fetched = db.execute("SELECT MAX(fetched) FROM factors").fetchone()[0]
            data_meta = {"source": "通达信日线 / Tushare 因子", "dataEnd": data_end,
                         "updatedAt": self.clock().isoformat(timespec="seconds"),
                         "factorFetchedAt": factor_fetched,
                         "factorCache": bool(factor_fetched and not updated_today(factor_fetched, as_of))}
            self._sync_analytics(db, identity, len(stocks), removed_codes, changed_daily,
                                 identity_reset, factors_full_dirty, changed_factor_days)
            db.close()
            db = None
            self._check(job_id, context["version"])
            with self.market.lock:
                self._check(job_id, context["version"])
                with self.lock:
                    self.snapshot = {"version": job_id, "marketVersion": context["version"], "year": as_of.year,
                                     "dates": context["dates"], "previous": previous,
                                     "stocks": {s["key"]: s for s in stocks}, "sources": sources,
                                     "warnings": warnings, "cutoff": cutoff.isoformat(), "dataMeta": data_meta,
                                     "factorRecheckAt": next_update(as_of)}
                    self.job.update(status="complete", phase="区间数据已准备", warnings=warnings)
        except Cancelled:
            if db is not None:
                db.close()
                db = None
            self._progress(job_id, status="cancelled", message="行情已更新，旧区间任务已取消。")
        except Exception:
            logging.getLogger("kline30").exception("period_build_failed job=%s", job_id)
            if db is not None:
                db.close()
                db = None
            self._progress(job_id, status="failed", message="区间统计准备失败，请重试；已写入的日线与因子缓存会复用。")
        finally:
            if db is not None:
                db.close()

    def _ready(self, payload):
        current = self.market.snapshot
        if (not current or not self.snapshot or current["year"] != self.clock().year
                or self.snapshot["marketVersion"] != current["version"]):
            raise StatsNotReady("区间日线与复权数据尚未就绪，请等待后台统计完成。")
        if payload.get("version") not in (None, current["version"]) or payload.get("periodVersion") not in (None, self.snapshot["version"]):
            raise StatsNotReady("区间统计版本已更新，请重新查询。")
        return self.snapshot

    def _base(self, start, end):
        return self._bases([(start, end)])[(start, end)]

    def _bases(self, spans):
        """Read a batch's union once, keeping only one stock's daily rows in memory."""
        snap = self.snapshot
        result, pending = {}, {}
        with self.lock:
            for start, end in dict.fromkeys(spans):
                key = (snap["version"], start, end)
                if key in self.cache:
                    self.cache.move_to_end(key)
                    result[(start, end)] = self.cache[key]
                else:
                    days = [d for d in snap["dates"] if start <= d <= end]
                    earlier = [d for d in snap["dates"] if d < (days[0] if days else start)]
                    previous = earlier[-1] if earlier else snap["previous"]
                    pending[(start, end)] = (days, previous, {}, {})
        if pending:
            if self._use_duckdb():
                self._bases_duckdb(snap, pending)
            else:
                self._bases_sqlite(snap, pending)
            for span, (days, previous, valid, issues) in pending.items():
                fallback = ("区间没有共同交易日" if not days
                            else "缺少区间首日前一交易日收盘" if not previous
                            else "区间没有完整日线或缺少前收盘")
                for stock_key in snap["stocks"]:
                    if stock_key not in valid:
                        issues[stock_key] = snap["sources"].get(stock_key) or issues.get(stock_key) or fallback
                result[span] = (valid, issues, len(days))
        with self.lock:
            if self.snapshot_current(snap):
                for (start, end) in pending:
                    self.cache[(snap["version"], start, end)] = result[(start, end)]
                while len(self.cache) > 32:
                    self.cache.popitem(last=False)
        return result

    def _bases_sqlite(self, snap, pending):
        by_code = {s["code"]: s["key"] for s in snap["stocks"].values()}
        def finish(code, rows, factors):
            stock_key = by_code.get(code)
            if stock_key is not None:
                for days, previous, valid, issues in pending.values():
                    metrics, reason = period_metrics(rows, days, previous, factors)
                    if reason:
                        issues[stock_key] = reason
                    else:
                        valid[stock_key] = {**snap["stocks"][stock_key], **metrics}
        last, rows, factors = None, {}, {}
        nonempty = [(days, previous) for days, previous, _, _ in pending.values() if days]
        if nonempty:
            db = self.read_connection()
            for entry in db.execute("""SELECT d.*,f.value AS factor FROM daily d
                LEFT JOIN factors f ON f.code=d.code AND f.date=d.date
                WHERE d.date BETWEEN ? AND ? ORDER BY d.code,d.date""",
                (min(previous or days[0] for days, previous in nonempty), max(days[-1] for days, _ in nonempty))):
                if entry["code"] != last:
                    if last is not None:
                        finish(last, rows, factors)
                    last, rows, factors = entry["code"], {}, {}
                rows[entry["date"]] = dict(entry)
                factors[entry["date"]] = entry["factor"]
            if last is not None:
                finish(last, rows, factors)

    def _bases_duckdb(self, snap, pending):
        by_code = {s["code"]: s["key"] for s in snap["stocks"].values()}
        active = [
            (span, days, previous, valid, issues)
            for span, (days, previous, valid, issues) in pending.items()
            if days and previous
        ]
        if not active:
            return
        sd_span, sd_day, sd_seq, sd_prev, sd_exp = [], [], [], [], []
        for sid, (_, days, previous, _, _) in enumerate(active):
            expected = len(days)
            sd_span.append(sid); sd_day.append(previous); sd_seq.append(0); sd_prev.append(True); sd_exp.append(expected)
            for seq, day in enumerate(days, 1):
                sd_span.append(sid); sd_day.append(day); sd_seq.append(seq); sd_prev.append(False); sd_exp.append(expected)
        min_day = min(previous for _, _, previous, _, _ in active)
        max_day = max(days[-1] for _, days, _, _, _ in active)
        span_map = {
            "span_id": np.array(sd_span, dtype=np.int32),
            "day": np.array(sd_day, dtype=object),
            "seq": np.array(sd_seq, dtype=np.int32),
            "is_prev": np.array(sd_prev, dtype=bool),
            "expected_days": np.array(sd_exp, dtype=np.int32),
        }
        db = self.read_connection()
        with register_temp_view(db, "span_days", span_map) as span_view:
            cur = db.execute(f"""
                WITH base AS (
                    SELECT d.code, d.date, d.high, d.low, d.close, d.volume,
                           CASE WHEN f.value IS NOT NULL AND isfinite(f.value) AND f.value > 0 THEN f.value ELSE NULL END AS factor
                    FROM daily d
                    LEFT JOIN factors f ON f.code = d.code AND f.date = d.date
                    WHERE d.date BETWEEN ? AND ?
                ),
                span_joined AS (
                    SELECT sd.span_id, b.code, sd.seq, sd.is_prev, sd.day, sd.expected_days,
                           b.high, b.low, b.close, b.volume, b.factor,
                           LAG(b.close * b.factor) OVER (PARTITION BY sd.span_id, b.code ORDER BY sd.seq) AS prev_adj_close,
                           (b.close * b.factor) AS adj_close
                    FROM {span_view} sd
                    JOIN base b ON b.date = sd.day
                )
                SELECT
                    span_id, code,
                    CAST(COUNT(*) FILTER (WHERE NOT is_prev) AS BIGINT) AS day_cnt,
                    CAST(COUNT(*) FILTER (WHERE is_prev) AS BIGINT) AS has_prev,
                    CAST(COUNT(*) FILTER (WHERE factor IS NULL) AS BIGINT) AS bad_fac_cnt,
                    MIN(CASE WHEN factor IS NULL THEN day END) AS first_bad_fac_day,
                    MAX(CASE WHEN is_prev THEN adj_close END) AS baseline,
                    ARG_MAX(adj_close, seq) FILTER (WHERE NOT is_prev) AS end_close,
                    MAX(high * factor) FILTER (WHERE NOT is_prev) AS max_high,
                    MIN(low * factor) FILTER (WHERE NOT is_prev) AS min_low,
                    CAST(SUM(volume) FILTER (WHERE NOT is_prev) AS BIGINT) AS total_vol,
                    CAST(SUM(CASE
                        WHEN NOT is_prev AND prev_adj_close IS NOT NULL AND adj_close IS NOT NULL
                             AND ABS(adj_close - prev_adj_close) > GREATEST(1e-12 * GREATEST(ABS(adj_close), ABS(prev_adj_close)), 1e-8)
                             AND adj_close > prev_adj_close
                        THEN 1 ELSE 0 END) AS BIGINT) AS up_days,
                    CAST(SUM(CASE
                        WHEN NOT is_prev AND prev_adj_close IS NOT NULL AND adj_close IS NOT NULL
                             AND ABS(adj_close - prev_adj_close) > GREATEST(1e-12 * GREATEST(ABS(adj_close), ABS(prev_adj_close)), 1e-8)
                             AND adj_close < prev_adj_close
                        THEN 1 ELSE 0 END) AS BIGINT) AS down_days,
                    CASE WHEN COUNT(*) FILTER (WHERE is_prev) = 1 AND COUNT(*) FILTER (WHERE NOT is_prev) < MAX(expected_days)
                         THEN LIST(day ORDER BY seq) FILTER (WHERE NOT is_prev)
                         ELSE NULL END AS present_days
                FROM span_joined
                GROUP BY span_id, code
            """, [min_day, max_day])
            for row in cur.fetchall():
                (sid, code, day_cnt, has_prev, bad_fac_cnt, first_bad_fac_day,
                 baseline, end_close, max_high, min_low, total_vol, up_days, down_days, present_days) = row
                stock_key = by_code.get(code)
                if stock_key is None:
                    continue
                _, days, previous, valid, issues = active[sid]
                if has_prev == 0:
                    issues[stock_key] = "缺少区间首日前一交易日收盘"
                elif day_cnt < len(days):
                    present = set(present_days or ())
                    missing = next(day for day in days if day not in present)
                    issues[stock_key] = f"日线覆盖不足：{missing} 缺记录（可能停牌或未下载）"
                elif bad_fac_cnt > 0:
                    issues[stock_key] = f"缺少有效复权因子：{first_bad_fac_day}"
                else:
                    change = (end_close / baseline - 1) * 100
                    total_vol_int = int(total_vol)
                    up_int = int(up_days)
                    down_int = int(down_days)
                    valid[stock_key] = {
                        **snap["stocks"][stock_key],
                        "periodReturn": 0.0 if abs(change) < 1e-10 else float(change),
                        "amplitude": float((max_high - min_low) / baseline * 100),
                        "upDays": up_int,
                        "downDays": down_int,
                        "flatDays": len(days) - up_int - down_int,
                        "tradingDays": len(days),
                        "totalVolume": total_vol_int,
                        "avgDailyVolume": total_vol_int / len(days),
                        "actualStart": days[0],
                        "actualEnd": days[-1],
                        "baselineDate": previous,
                    }

    def query(self, payload, *, export=False):
        with self.read_snapshot():
            snap = self._ready(payload)
            scope = stock_scope(payload, snap["stocks"])
            ranges = payload.get("ranges")
            batch = ranges is not None
            if not batch:
                ranges = [payload]
            if not isinstance(ranges, list) or not 1 <= len(ranges) <= 366 or any(not isinstance(r, dict) for r in ranges):
                raise DataError("区间列表须包含1至366个日期范围。")
            spans = [date_range(span, snap["dates"], self.clock()) for span in ranges]
            bases = self._bases(spans)
            periods = []
            for start, end in spans:
                valid, issues, count = bases[(start, end)]
                rows = [valid[k] for k in scope if k in valid]
                periods.append({"start": start, "end": end, "tradingDays": count,
                                "summary": stock_summary(rows, len(scope)),
                                "excluded": len(scope) - len(rows)})
            result = {"version": snap["marketVersion"], "periodVersion": snap["version"],
                      "cutoff": snap["cutoff"], "warnings": snap["warnings"],
                      "dataMeta": snap.get("dataMeta", {}), "periods": periods}
            if batch:
                return result
            search = payload.get("search", "")
            sort, order = payload.get("sort", "periodReturn"), payload.get("order", "desc")
            if not isinstance(search, str) or len(search) > 200 or not isinstance(sort, str) or sort not in SORTS or order not in ("asc", "desc"):
                raise DataError("区间排名的搜索或排序参数无效。")
            page = self.market._integer(payload, "page", 1, 1, 100000)
            size = self.market._integer(payload, "pageSize", 60, 1, 200)
            search = normalize_search(search)
            rows = [r for r in rows if matches_stock(r, search)]
            rows.sort(key=lambda r: r["key"])
            rows.sort(key=lambda r: r[sort], reverse=order == "desc")
            page = min(page, max(1, (len(rows) + size - 1) // size))
            return {**result, **periods[0], "ranking": rows if export else rows[(page - 1) * size:page * size],
                    "total": len(rows), "page": page, "pageSize": size,
                    "issues": [{**snap["stocks"][k], "reason": issues[k]} for k in sorted(scope) if k in issues]}

    def compare(self, payload):
        result = self.query({**payload, "ranges": [payload["a"], payload["b"]]})
        a, b = result["periods"]
        return {"a": a, "b": b, "difference": difference(a["summary"], b["summary"], SUMMARY_FIELDS),
                "periodVersion": result["periodVersion"], "warnings": result["warnings"], "cutoff": result["cutoff"]}
