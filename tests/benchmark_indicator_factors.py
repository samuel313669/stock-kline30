"""Compare local factor reads in an isolated database; no market writes or network.

Run: python tests/benchmark_indicator_factors.py [--sample-days 20]
"""
import argparse
from contextlib import closing
import datetime as dt
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import time
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
sys.path.insert(0, str(ROOT))
from indicator_stats import IndicatorStats
from market_data import TZ


def read_days(db, days, indexed):
    checksum, count = hashlib.sha256(), 0
    started = time.perf_counter()
    for day in days:
        rows = db.execute('SELECT code,value,fetched FROM factors'
                          + ('' if indexed else ' NOT INDEXED') + ' WHERE date=?', (day,)).fetchall()
        rows.sort()
        checksum.update(json.dumps(rows, allow_nan=False).encode())
        count += len(rows)
    return time.perf_counter() - started, count, checksum.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--cache', type=Path, default=ROOT / '.cache/indicator-stats.sqlite')
    parser.add_argument('--sample-days', type=int, default=20)
    args = parser.parse_args()
    if not args.cache.is_file() or args.sample_days < 1:
        parser.error('Provide an existing factor database and a positive sample size.')
    output = ROOT / '.cache/benchmarks'
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='indicator-factors-', dir=output) as temporary:
        directory = Path(temporary)
        provider = SimpleNamespace(cache_dir=directory / 'factors')
        manager = IndicatorStats(provider, directory / 'factors.sqlite')
        with closing(manager._connect()) as db:
            db.execute('DROP INDEX factors_date_cover')
        with closing(sqlite3.connect(manager.path.as_uri(), uri=True)) as db:
            db.execute('ATTACH DATABASE ? AS original', (args.cache.resolve().as_uri() + '?mode=ro',))
            with db:
                db.execute('INSERT INTO factors SELECT * FROM original.factors')
            db.execute('DETACH DATABASE original')
            dates = [row[0] for row in db.execute('SELECT DISTINCT date FROM factors ORDER BY date')][-480:]
            if not dates:
                raise RuntimeError('The factor cache is empty.')
            sample = dates[-args.sample_days:]
            scanned = read_days(db, sample, False)
        started = time.perf_counter()
        with closing(manager._connect()) as db:
            migration_seconds = time.perf_counter() - started
            indexed = read_days(db, sample, True)
            assert scanned[1:] == indexed[1:], 'Indexed reads changed factor values.'
            stocks, entries = {}, {}
            for code, date in db.execute('SELECT code,date FROM factors WHERE date>=?', (dates[0],)):
                stocks.setdefault(code, {'code': code, 'name': code})
                entries.setdefault(code, {'source': 'cached', 'dates': set()})['dates'].add(date)
            manager.jobs['benchmark'] = {'status': 'running'}
            clock = dt.datetime.now(TZ).replace(hour=17, minute=59)
            started = time.perf_counter()
            synced = manager._sync_factors(db, 'benchmark', entries, stocks,
                                           {'adjust': 'qfq', 'codes': None}, clock)
            sync_seconds = time.perf_counter() - started
        report = {'factorRows': sum(len(row['dates']) for row in entries.values()),
                  'sampleDays': len(sample), 'sampleRows': scanned[1],
                  'scanSeconds': round(scanned[0], 3), 'indexedSeconds': round(indexed[0], 3),
                  'readSpeedup': round(scanned[0] / indexed[0], 1),
                  'indexMigrationSeconds': round(migration_seconds, 3),
                  'syncDays': len(synced), 'syncSeconds': round(sync_seconds, 3), 'valuesUnchanged': True}
        (output / 'indicator-factors-report.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
        print(json.dumps(report), flush=True)


if __name__ == '__main__':
    main()
