"""Incremental imports of stock JSON caches into a statistics database."""
from contextlib import contextmanager
import json
import math
import os
import re

from runtime_support import file_fingerprints

_DATE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}")


def historical_factor_fingerprints(directory, codes):
    """Discover stock-year cache dependencies in one directory scan."""
    codes = {os.path.normcase(code) for code in codes}
    result = {}
    if not codes:
        return result
    try:
        with os.scandir(directory) as entries:
            for entry in entries:
                name = os.path.normcase(entry.name)
                if not name.endswith('.json') or name.split('-', 1)[0] not in codes:
                    continue
                try:
                    stat = entry.stat()
                    result[entry.path] = [stat.st_size, stat.st_mtime_ns]
                except FileNotFoundError:
                    result[entry.path] = None
    except FileNotFoundError:
        pass
    return result


@contextmanager
def _import_transaction(db):
    cache_size = db.execute("PRAGMA cache_size").fetchone()[0]
    # Date-index writes touch many trading dates while importing each stock.
    db.execute("PRAGMA cache_size=-16384")
    try:
        indexes = []
        if db.execute("SELECT 1 FROM factors LIMIT 1").fetchone() is None:
            indexes = db.execute("""SELECT name,sql FROM sqlite_master WHERE type='index'
                AND name IN ('factors_date','factors_date_cover')""").fetchall()
        with db:
            # Empty databases build their date indexes once after bulk insertion.
            # The transaction restores the original indexes if import is cancelled.
            if indexes and not db.in_transaction:
                db.execute("BEGIN")
            for name, _ in indexes:
                db.execute(f'DROP INDEX "{name}"')
            yield
            for _, sql in indexes:
                db.execute(sql)
    finally:
        db.execute(f"PRAGMA cache_size={cache_size}")


def imported_factor_files(db, paths):
    imports = {}
    paths = [str(path) for path in paths]
    for start in range(0, len(paths), 400):
        batch = paths[start:start + 400]
        for path, signature, dates in db.execute(
                f"SELECT path,signature,dates FROM factor_imports WHERE path IN ({','.join('?' for _ in batch)})", batch):
            try:
                imports[path] = (json.loads(signature), None if dates == "*" else set(json.loads(dates)))
            except (TypeError, ValueError):
                continue
    return imports


def import_factor_files(db, requests, *, replace_equal=False, check=None):
    """Skip unchanged imports, but extend coverage when more dates are requested."""
    fingerprints = file_fingerprints(requests)
    imports = imported_factor_files(db, requests)
    # One transaction keeps a date index from being flushed for every stock file.
    with _import_transaction(db):
        for path, (code, dates) in requests.items():
            if check:
                check()
            key = str(path)
            signature = fingerprints[key]
            if signature is None:
                continue
            previous = imports.get(key)
            covered = set()
            if previous and previous[0] == signature:
                covered = previous[1]
                if covered is None or dates is not None and dates <= covered:
                    continue
            needed = dates - covered if dates is not None else None
            try:
                data = json.loads(path.read_text(encoding="utf-8"))
                if (data.get("source") != "Tushare" or data.get("code") != code
                        or not isinstance(data.get("factors"), dict)):
                    continue
                base_stamp = data.get("baseFetchedAt") or data.get("fetchedAt") or data.get("fetchedDate", "")
                if not isinstance(base_stamp, str):
                    continue
                per_date = data.get("dateFetchedAt") if isinstance(data.get("dateFetchedAt"), dict) else {}
                rows = [(code, date, value, per_date[date] if isinstance(per_date.get(date), str) else base_stamp)
                        for date, value in data["factors"].items()
                        if (date in needed if needed is not None else _DATE.fullmatch(date))
                        and type(value) in (int, float) and math.isfinite(value) and value > 0]
                stat = path.stat()
                if [stat.st_size, stat.st_mtime_ns] != signature:
                    continue
                coverage = covered | dates if dates is not None else None
                comparison = ">=" if replace_equal else ">"
                db.executemany("""INSERT INTO factors VALUES (?,?,?,?) ON CONFLICT(code,date) DO UPDATE
                    SET value=excluded.value,fetched=excluded.fetched WHERE excluded.fetched"""
                               + comparison + "factors.fetched", rows)
                db.execute("INSERT OR REPLACE INTO factor_imports VALUES (?,?,?)",
                           (key, json.dumps(signature), "*" if coverage is None else json.dumps(sorted(coverage))))
                imports[key] = (signature, coverage)
            except (OSError, ValueError, TypeError, AttributeError):
                continue
