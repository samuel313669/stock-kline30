"""Asynchronous, complete-coverage daily statistics using TDX + Tushare factors.

The independent cache never changes the existing minute-statistics database.
Network synchronization happens only in a worker, never in a query request.
"""
from collections import OrderedDict
import copy
import datetime as dt
import json
import logging
import math
from pathlib import Path
import os
import re
import sqlite3
import threading
from runtime_support import SnapshotReader, NetworkGate
import time
import uuid

from board_indices import parse_daily
from market_data import DataError, ROOT
from market_stats import StatsNotReady, date_range, stock_scope
from period_metrics import period_metrics, stock_summary, difference, SUMMARY_FIELDS
from search_utils import normalize_search, matches_stock

SORTS = {"key", "name", "periodReturn", "amplitude", "upDays", "downDays", "flatDays",
         "tradingDays", "totalVolume", "avgDailyVolume"}


class Cancelled(Exception):
    pass


class PeriodStats(SnapshotReader):
    read_error = StatsNotReady
    def __init__(self, provider, market, cache_path=None, factor_fetcher=None):
        self.provider, self.market = provider, market
        self.clock = market.clock
        self.path = Path(cache_path) if cache_path else ROOT / ".cache/period-stats.sqlite"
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
                and current["year"] == self.clock().year)

    def _connect(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(self.path, timeout=30)
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA journal_mode=WAL")
        db.execute("PRAGMA synchronous=NORMAL")
        return db

    def _schema(self, db, year):
        db.executescript("""
            CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
            CREATE TABLE IF NOT EXISTS daily_sources (code TEXT PRIMARY KEY, signature TEXT, reason TEXT);
            CREATE TABLE IF NOT EXISTS daily (code TEXT, date TEXT, open INTEGER, high INTEGER,
                low INTEGER, close INTEGER, volume INTEGER, PRIMARY KEY(code,date)) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS daily_date ON daily(date,code);
            CREATE TABLE IF NOT EXISTS factors (code TEXT, date TEXT, value REAL, fetched TEXT,
                PRIMARY KEY(code,date)) WITHOUT ROWID;
            CREATE TABLE IF NOT EXISTS factor_days (date TEXT PRIMARY KEY, fetched TEXT);
        """)
        identity = "1|" + str(self.provider.home.resolve()).casefold() + "|" + str(year)
        old = db.execute("SELECT value FROM meta WHERE key='identity'").fetchone()
        if not old or old[0] != identity:
            with db:
                db.execute("DELETE FROM daily")
                db.execute("DELETE FROM daily_sources")
                db.execute("INSERT OR REPLACE INTO meta VALUES ('identity',?)", (identity,))

    def start(self, payload):
        with self.market.lock:
            context = self.market.segment_context(payload)
            if payload.get("version") not in (None, context["version"]):
                raise StatsNotReady("行情版本已更新，请重新查询区间统计。")
            stocks = list(self.market.snapshot["stocks"].values())
            with self.lock:
                if (self.job and self.job["marketVersion"] == context["version"]
                        and (self.job["status"] == "running" or (self.job["status"] == "complete" and not payload.get("refresh")))):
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
        token = os.environ.get("TUSHARE_TOKEN") or os.environ.get("TS_TOKEN")
        if not token:
            raise DataError("未设置 TUSHARE_TOKEN；区间个股统计需要复权因子。")
        try:
            import tushare as ts
            client = ts.pro_api(token, timeout=20)
            result = {}
            offset = 0
            for _ in range(50):
                with self.network_gate.request():
                    records = client.adj_factor(trade_date=day.replace("-", ""), limit=6000, offset=offset,
                                                fields="ts_code,trade_date,adj_factor").to_dict("records")
                if not records:
                    return result
                before = len(result)
                for row in records:
                    code, trade_date, value = row.get("ts_code"), str(row.get("trade_date")), row.get("adj_factor")
                    if (not isinstance(code, str) or not re.fullmatch(r"[0-9]{6}\.(SH|SZ|BJ)", code)
                            or trade_date != day.replace("-", "") or type(value) not in (int, float)
                            or not math.isfinite(value) or value <= 0):
                        raise DataError("Tushare 返回的复权因子格式无效。")
                    result[code] = float(value)
                if len(result) == before:
                    raise DataError("复权因子分页未推进，请重试同步。")
                offset += len(records)
                if len(records) < 6000:
                    return result
            raise DataError("复权因子分页超出预期，请重试同步。")
        except Exception as exc:
            raise DataError("Tushare 复权同步失败：" + str(exc).replace(token, "[已隐藏]")[:180]) from None

    def _import_factors(self, db, stocks, year):
        directory = getattr(self.provider, "cache_dir", None)
        if directory is None:
            return
        for stock in stocks:
            for cache_year in (year - 1, year):
                path = Path(directory) / f"{stock['code']}-{cache_year}.json"
                try:
                    data = json.loads(path.read_text(encoding="utf-8"))
                    if data.get("source") != "Tushare" or data.get("code") != stock["code"]:
                        continue
                    factors = data.get("factors", {})
                    stamp = data.get("fetchedDate", "")
                    if not isinstance(factors, dict) or not isinstance(stamp, str):
                        continue
                    values = [(stock["code"], day, value, stamp) for day, value in factors.items()
                              if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", day)
                              and type(value) in (int, float) and math.isfinite(value) and value > 0]
                    with db:
                        db.executemany("""INSERT INTO factors VALUES (?,?,?,?) ON CONFLICT(code,date)
                            DO UPDATE SET value=excluded.value,fetched=excluded.fetched
                            WHERE excluded.fetched > factors.fetched""", values)
                except (OSError, ValueError, TypeError, AttributeError):
                    continue

    def _build(self, job_id, stocks, context, as_of):
        # A replacement task must not publish while an older task can still write.
        with self.build_lock:
            self._build_locked(job_id, stocks, context, as_of)

    def _build_locked(self, job_id, stocks, context, as_of):
        db = None
        try:
            self._check(job_id, context["version"])
            db = self._connect()
            self._schema(db, as_of.year)
            cutoff = as_of.date() - dt.timedelta(days=as_of.hour < 15)
            sources = {}
            cached = 0
            current_codes = {stock["code"] for stock in stocks}
            for row in db.execute("SELECT code FROM daily_sources").fetchall():
                if row[0] not in current_codes:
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
                with db:
                    db.execute("DELETE FROM daily WHERE code=?", (code,))
                    if reason is None:
                        db.executemany("INSERT INTO daily VALUES (?,?,?,?,?,?,?)",
                                       ((code, r["date"], r["open"], r["high"], r["low"], r["close"], r["volume"]) for r in rows))
                    db.execute("INSERT OR REPLACE INTO daily_sources VALUES (?,?,?)", (code, signature, reason))
                sources[stock["key"]] = reason
                self._progress(job_id, processed=i + 1, cached=cached)
            previous = db.execute("SELECT MAX(date) FROM daily WHERE date<?", (f"{as_of.year}-01-01",)).fetchone()[0]
            self._import_factors(db, stocks, as_of.year)
            dates = [r[0] for r in db.execute("SELECT DISTINCT date FROM daily WHERE date>=? ORDER BY date",
                                              (previous or f"{as_of.year}-01-01",))]
            self._progress(job_id, phase="同步复权因子", processed=0, total=len(dates))
            warnings, failed = [], 0
            today = as_of.date().isoformat()
            for i, day in enumerate(dates):
                self._check(job_id, context["version"])
                stamp = db.execute("SELECT fetched FROM factor_days WHERE date=?", (day,)).fetchone()
                if not stamp or stamp[0] != today:
                    try:
                        factors = self.factor_fetcher(day)
                        if not isinstance(factors, dict) or any(type(v) not in (int, float) or not math.isfinite(v) or v <= 0 for v in factors.values()):
                            raise DataError("复权因子返回无效数值。")
                        self._check(job_id, context["version"])
                        with db:
                            # A successful snapshot replaces that date, including delisted/missing codes.
                            db.execute("DELETE FROM factors WHERE date=?", (day,))
                            db.executemany("INSERT INTO factors VALUES (?,?,?,?)", ((code, day, value, today) for code, value in factors.items()))
                            db.execute("INSERT OR REPLACE INTO factor_days VALUES (?,?)", (day, today))
                        failed = 0
                    except DataError as exc:
                        failed += 1
                        if len(warnings) < 3:
                            warnings.append(f"{day}：{exc}")
                        if failed >= 3:
                            warnings.append("连续同步失败，已停止网络请求；仅使用覆盖完整的缓存因子，可点击重试。")
                            break
                self._progress(job_id, processed=i + 1)
            data_end = db.execute("SELECT MAX(date) FROM daily WHERE date>=?", (f"{as_of.year}-01-01",)).fetchone()[0]
            factor_fetched = db.execute("SELECT MAX(fetched) FROM factors").fetchone()[0]
            data_meta = {"source": "通达信日线 / Tushare 因子", "dataEnd": data_end,
                         "updatedAt": self.clock().isoformat(timespec="seconds"),
                         "factorFetchedAt": factor_fetched,
                         "factorCache": bool(factor_fetched and factor_fetched != today)}
            db.close()
            db = None
            self._check(job_id, context["version"])
            with self.market.lock:
                self._check(job_id, context["version"])
                with self.lock:
                    self.snapshot = {"version": job_id, "marketVersion": context["version"], "year": as_of.year,
                                     "dates": context["dates"], "previous": previous,
                                     "stocks": {s["key"]: s for s in stocks}, "sources": sources,
                                     "warnings": warnings, "cutoff": cutoff.isoformat(), "dataMeta": data_meta}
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
            for span, (days, previous, valid, issues) in pending.items():
                for stock_key in snap["stocks"]:
                    if stock_key not in valid:
                        issues[stock_key] = snap["sources"].get(stock_key) or issues.get(stock_key) or ("区间没有共同交易日" if not days else "区间没有完整日线或缺少前收盘")
                result[span] = (valid, issues, len(days))
        with self.lock:
            if self.snapshot_current(snap):
                for (start, end) in pending:
                    self.cache[(snap["version"], start, end)] = result[(start, end)]
                while len(self.cache) > 32:
                    self.cache.popitem(last=False)
        return result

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
