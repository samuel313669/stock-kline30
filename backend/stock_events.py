"""Persist stock announcements and user corrections independently of price caches."""
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import hashlib
import os
from pathlib import Path
import re
import sqlite3
import threading
from urllib.parse import urlparse
import uuid

from board_indices import parse_daily
from market_data import DataError, TZ, now
from paths import DATA_DIR
from runtime_support import NetworkGate, redact

RULE_VERSION = 1
POSITIVE = (
    (r"业绩.*预增|业绩.*扭亏|扭亏为盈", "业绩预增或扭亏"),
    (r"签[订署].*重大合同|中标.*重大项目", "重大合同或项目中标"),
    (r"撤销.*退市风险警示", "撤销退市风险警示"),
)
NEGATIVE = (
    (r"业绩.*(?:预亏|首亏|续亏|预减)", "业绩预亏或预减"),
    (r"(?:被|收到|公司).*立案(?:调查|告知)|收到.*行政处罚|受到.*行政处罚", "立案调查或行政处罚"),
    (r"实施.*退市风险警示|终止上市", "退市风险或终止上市"),
    (r"(?:取消|终止).*重大合同|重大合同.*(?:取消|终止)", "取消或终止重大合同"),
)


def classify_title(title):
    text = re.sub(r"\s+", "", title)
    # Do not turn a denial, a correction without an explicit new direction, or
    # a litigation progress notice into an asserted directional event.
    if re.search(r"否认|不存在|不涉及|未涉及|未收到|未被|未能|尚未|进展(?:情况)?(?:的)?公告|更正公告|修正公告"
                 r"|撤销.*(?:行政处罚|立案)|(?:行政处罚|立案).*撤销|终止.*立案调查|免[予于].*行政处罚", text):
        return None, False, "标题方向不明确，未自动判断。"
    up = [reason for pattern, reason in POSITIVE if re.search(pattern, text)]
    down = [reason for pattern, reason in NEGATIVE if re.search(pattern, text)]
    if "取消或终止重大合同" in down:
        up = [reason for reason in up if reason != "重大合同或项目中标"]
    if bool(up) == bool(down):
        return None, False, "标题方向冲突。" if up else "未命中明确事件规则。"
    direction, reasons = ("bullish", up) if up else ("bearish", down)
    major = "重大" in text or bool(re.search(r"立案(?:调查|告知)|实施.*退市风险警示|终止上市", text))
    return direction, major, "；".join(reasons)


def announcement(row, code):
    if row.get("ts_code") != code:
        raise DataError("公告接口返回的股票代码不匹配。")
    try:
        day = dt.datetime.strptime(str(row["ann_date"]), "%Y%m%d").date().isoformat()
        title = row["title"].strip()
        if not title or len(title) > 2000:
            raise ValueError()
    except (KeyError, TypeError, ValueError, AttributeError):
        raise DataError("公告接口返回的日期或标题无效。") from None
    url = row.get("url")
    url = url.strip() if isinstance(url, str) else ""
    if not urlparse(url).netloc or urlparse(url).scheme not in ("http", "https"):
        url = ""
    published, precision = day + " 23:59:59", "date"
    value = row.get("rec_time")
    if value is not None and re.search(r"\d{2}:\d{2}", str(value)):
        try:
            stamp = dt.datetime.fromisoformat(str(value).replace("Z", "+00:00"))
            if stamp.tzinfo is None:
                stamp = stamp.replace(tzinfo=TZ)
            published, precision = stamp.astimezone(TZ).strftime("%Y-%m-%d %H:%M:%S"), "time"
        except (ValueError, TypeError):
            # An unusable time must not become an invented midnight timestamp.
            pass
    identity = code + "|" + (url or day + "|" + re.sub(r"\s+", "", title))
    direction, major, reason = classify_title(title)
    return {"id": hashlib.sha256(identity.encode("utf-8")).hexdigest(), "key": code[:6],
            "annDate": day, "publishedAt": published, "precision": precision, "title": title,
            "url": url, "autoDirection": direction, "major": major, "reason": reason}


class StockEvents:
    def __init__(self, provider, clock=now, path=None, fetch=None):
        self.provider, self.clock = provider, clock
        self.path = Path(path) if path is not None else DATA_DIR / "stock-events.sqlite3"
        self.fetch = fetch or self._fetch
        self.gate = NetworkGate(interval=.4, concurrency=2)
        self.lock = threading.RLock()
        self.jobs = {}
        self.pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="stock-events")
        self.ready = False

    def close(self):
        self.pool.shutdown(wait=True)

    @contextmanager
    def database(self):
        self.path.parent.mkdir(parents=True, exist_ok=True)
        connection = sqlite3.connect(self.path, timeout=10)
        connection.row_factory = sqlite3.Row
        try:
            if not self.ready:
                connection.executescript("""
                    PRAGMA journal_mode=WAL;
                    CREATE TABLE IF NOT EXISTS events (
                        id TEXT PRIMARY KEY, key TEXT NOT NULL, ann_date TEXT NOT NULL,
                        published_at TEXT NOT NULL, precision TEXT NOT NULL, title TEXT NOT NULL,
                        url TEXT NOT NULL, direction TEXT, major INTEGER NOT NULL,
                        reason TEXT NOT NULL, rule_version INTEGER NOT NULL);
                    CREATE INDEX IF NOT EXISTS event_dates ON events(key, ann_date);
                    CREATE TABLE IF NOT EXISTS overrides (
                        id TEXT PRIMARY KEY REFERENCES events(id), direction TEXT, hidden INTEGER NOT NULL,
                        note TEXT NOT NULL);
                    CREATE TABLE IF NOT EXISTS coverage (
                        key TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, updated_at TEXT NOT NULL,
                        PRIMARY KEY(key, start, end));
                """)
                self.ready = True
            with connection:
                yield connection
        finally:
            connection.close()

    def _fetch(self, code, start, end):
        token = os.environ.get("TUSHARE_TOKEN") or os.environ.get("TS_TOKEN")
        if not token:
            raise DataError("未设置 TUSHARE_TOKEN，无法获取公司公告；本地记录仍可使用。")
        try:
            import tushare as ts
            with self.gate.request():
                return ts.pro_api(token, timeout=20).anns_d(ts_code=code,
                    start_date=start.replace("-", ""), end_date=end.replace("-", ""),
                    fields="ann_date,ts_code,name,title,url,rec_time").to_dict("records")
        except Exception as exc:
            raise DataError("Tushare 公告获取失败（公告需要独立权限）：" + redact(exc)[:200]) from None

    def _lead_start(self, stock, start):
        path = self.provider.home / "vipdoc" / stock["exchange"] / "lday" / f"{stock['exchange']}{stock['key']}.day"
        if not path.is_file():
            return start
        rows = parse_daily(path.read_bytes(), self.clock().date(), dt.date.fromisoformat(start))
        previous = [row["date"] for row in rows if row["date"] < start]
        return previous[-1] if previous else start

    @staticmethod
    def _next(day):
        return (dt.date.fromisoformat(day) + dt.timedelta(days=1)).isoformat()

    def _missing(self, stock, start, end, refresh):
        if refresh:
            return [(start, end)]
        clock = self.clock()
        recent = (clock.date() - dt.timedelta(days=6)).isoformat()
        cutoff = (clock - dt.timedelta(minutes=15)).isoformat()
        with self.database() as connection:
            covered = connection.execute("SELECT start,end,updated_at FROM coverage WHERE key=? ORDER BY start", (stock,)).fetchall()
        cursor, missing = start, []
        for row in covered:
            left, right = row["start"], row["end"]
            if row["updated_at"] < cutoff:
                right = min(right, (dt.date.fromisoformat(recent) - dt.timedelta(days=1)).isoformat())
            if right < cursor or left > end or right < left:
                continue
            if left > cursor:
                missing.append((cursor, min(end, (dt.date.fromisoformat(left) - dt.timedelta(days=1)).isoformat())))
            cursor = max(cursor, self._next(right))
            if cursor > end:
                break
        if cursor <= end:
            missing.append((cursor, end))
        return missing

    def start(self, payload):
        key, start, end, refresh = (payload.get(name) for name in ("key", "start", "end", "refresh"))
        refresh = False if refresh is None else refresh
        catalog = {row["key"]: row for row in self.provider.catalog()["stocks"]}
        if not isinstance(key, str) or key not in catalog:
            raise DataError("请选择有效的个股公告代码。")
        try:
            dates = [dt.date.fromisoformat(value) for value in (start, end)]
            if any(value.isoformat() != raw for value, raw in zip(dates, (start, end))) or dates[0] > dates[1] or dates[0].year < 1990:
                raise ValueError()
        except (TypeError, ValueError):
            raise DataError("公告查询日期范围无效。") from None
        if type(refresh) is not bool:
            raise DataError("公告刷新标志无效。")
        end = min(end, self.clock().date().isoformat())
        start = self._lead_start(catalog[key], start)
        with self.lock:
            for job in reversed(self.jobs.values()):
                if job["key"] == key and job["start"] == start and job["end"] == end:
                    if job["status"] in ("queued", "running"):
                        return self.status(job["id"])
                    # A failed provider must not get retried on every pan/redraw.
                    if not refresh and job["status"] == "error" and (self.clock() - job.get("finishedAt", self.clock())).total_seconds() < 900:
                        return self.status(job["id"])
                    # Only the newest job for this range controls the cooldown.
                    # A successful refresh supersedes all earlier failures.
                    break
            missing = self._missing(key, start, end, refresh) if start <= end else []
            if len(self.jobs) >= 128:
                finished = next((identity for identity, row in self.jobs.items() if row["status"] not in ("queued", "running")), None)
                if finished is None:
                    raise DataError("公告任务繁忙，请稍后重试。")
                self.jobs.pop(finished)
            job = {"id": uuid.uuid4().hex, "key": key, "start": start, "end": end,
                   "status": "queued" if missing else "complete", "processed": 0, "total": 0, "error": ""}
            self.jobs[job["id"]] = job
            if missing:
                self.pool.submit(self._run, job, catalog[key], missing)
            return self.status(job["id"])

    def _run(self, job, stock, missing):
        try:
            chunks = []
            for left, right in missing:
                while left <= right:
                    end = min(right, (dt.date.fromisoformat(left) + dt.timedelta(days=29)).isoformat())
                    chunks.append((left, end))
                    left = self._next(end)
            with self.lock:
                job.update(status="running", total=len(chunks))
            for left, right in chunks:
                self._sync(stock, left, right)
                with self.lock:
                    job["processed"] += 1
            with self.lock:
                job["status"] = "complete"
        except Exception as exc:
            with self.lock:
                job.update(status="error", error=redact(exc)[:300])
        finally:
            with self.lock:
                job["finishedAt"] = self.clock()

    def _sync(self, stock, start, end):
        rows = self.fetch(stock["code"], start, end)
        if not isinstance(rows, list):
            raise DataError("公告接口返回的数据格式无效。")
        if len(rows) >= 2000:
            if start == end:
                raise DataError(f"{start}公告达到接口单次上限，范围未补齐；请重试或检查公告权限。")
            midpoint = (dt.date.fromisoformat(start) + (dt.date.fromisoformat(end) - dt.date.fromisoformat(start)) // 2).isoformat()
            self._sync(stock, start, midpoint)
            self._sync(stock, self._next(midpoint), end)
            return
        events = [announcement(row, stock["code"]) for row in rows]
        if any(not start <= row["annDate"] <= end for row in events):
            raise DataError("公告接口返回了查询范围之外的日期。")
        with self.lock, self.database() as connection:
            for row in events:
                connection.execute("""INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
                    ann_date=excluded.ann_date,published_at=excluded.published_at,precision=excluded.precision,
                    title=excluded.title,url=excluded.url,direction=excluded.direction,major=excluded.major,
                    reason=excluded.reason,rule_version=excluded.rule_version""",
                    (row["id"], row["key"], row["annDate"], row["publishedAt"], row["precision"], row["title"],
                     row["url"], row["autoDirection"], int(row["major"]), row["reason"], RULE_VERSION))
            connection.execute("INSERT OR REPLACE INTO coverage VALUES(?,?,?,?)", (stock["key"], start, end, self.clock().isoformat()))

    def _events(self, connection, key, start, end):
        rows = connection.execute("""SELECT e.*,o.direction AS corrected_direction,o.hidden,o.note,o.id AS correction_id
            FROM events e LEFT JOIN overrides o ON e.id=o.id WHERE e.key=? AND e.ann_date BETWEEN ? AND ?
            ORDER BY e.published_at DESC,e.id""", (key, start, end)).fetchall()
        stock = next((row for row in self.provider.catalog()["stocks"] if row["key"] == key), None)
        calendar = None
        if stock:
            path = self.provider.home / "vipdoc" / stock["exchange"] / "lday" / f"{stock['exchange']}{key}.day"
            if path.is_file():
                calendar = [row["date"] for row in parse_daily(path.read_bytes(), self.clock().date(), dt.date.fromisoformat(start))]
        result = []
        for row in rows:
            direction, major, reason = classify_title(row["title"])
            publication = row["published_at"]
            effective = next((date for date in calendar if date > publication[:10] or date == publication[:10] and publication[11:] < "15:00:00"), None) if calendar is not None else None
            result.append({"id": row["id"], "key": row["key"], "annDate": row["ann_date"],
                "publishedAt": row["published_at"], "precision": row["precision"], "title": row["title"], "url": row["url"],
                "autoDirection": direction, "direction": row["corrected_direction"] or direction,
                "overrideDirection": row["corrected_direction"],
                "major": major, "reason": reason, "hidden": bool(row["hidden"]), "note": row["note"] or "",
                "corrected": row["correction_id"] is not None, "calendarKnown": calendar is not None, "effectiveDate": effective})
        return result

    def status(self, identity):
        with self.lock:
            job = self.jobs[identity]
            with self.database() as connection:
                events = self._events(connection, job["key"], job["start"], job["end"])
                updated = connection.execute("SELECT MAX(updated_at) FROM coverage WHERE key=? AND start<=? AND end>=?",
                    (job["key"], job["end"], job["start"])).fetchone()[0]
            return {**{key: value for key, value in job.items() if key != "finishedAt"}, "events": events,
                    "lastUpdated": updated, "coverageComplete": job["status"] == "complete"}

    def override(self, identity, payload):
        if (set(payload) - {"direction", "hidden", "note", "reset"}
                or payload.get("direction") not in (None, "bullish", "bearish")
                or "hidden" in payload and type(payload["hidden"]) is not bool
                or "reset" in payload and type(payload["reset"]) is not bool
                or "note" in payload and (not isinstance(payload["note"], str) or len(payload["note"]) > 500)):
            raise DataError("个股事件修正内容无效，备注不能超过500字。")
        with self.lock, self.database() as connection:
            row = connection.execute("SELECT * FROM events WHERE id=?", (identity,)).fetchone()
            if row is None:
                raise KeyError(identity)
            old = connection.execute("SELECT * FROM overrides WHERE id=?", (identity,)).fetchone()
            if payload.get("reset"):
                connection.execute("DELETE FROM overrides WHERE id=?", (identity,))
            else:
                connection.execute("INSERT OR REPLACE INTO overrides VALUES(?,?,?,?)", (identity,
                    payload.get("direction", old["direction"] if old else None),
                    int(payload.get("hidden", bool(old["hidden"]) if old else False)),
                    payload.get("note", old["note"] if old else "").strip()))
            return next(event for event in self._events(connection, row["key"], row["ann_date"], row["ann_date"]) if event["id"] == identity)
