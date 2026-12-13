"""Opt-in benchmark against a backed-up implementation and database.

Run: python tests/benchmark_market.py --baseline .cache/backups/<timestamp>
Creates an isolated database under .cache/benchmarks; never fetches Tushare data.
Cold means empty application caches; OS disk caches are not forcibly evicted.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import json
from pathlib import Path
import sqlite3
import statistics
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
sys.path.insert(0, str(ROOT))
from market_data import MarketData, now
from market_stats import MarketStats


def snapshot(manager, stocks):
    with sqlite3.connect(manager.path) as db:
        db.row_factory = sqlite3.Row
        sources = {row['key']: dict(row) for row in db.execute('SELECT * FROM sources WHERE year=?', (now().year,))}
        dates = [row[0] for row in db.execute('SELECT DISTINCT date FROM candles WHERE year=? ORDER BY date', (now().year,))]
    return dict(year=now().year, version='benchmark', stocks={stock['key']: stock for stock in stocks},
                sources=sources, dates=dates)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--baseline', type=Path, required=True)
    args = parser.parse_args()
    spec = importlib.util.spec_from_file_location('baseline_market_stats', args.baseline / 'market_stats.py')
    baseline = importlib.util.module_from_spec(spec); spec.loader.exec_module(baseline)
    output = ROOT / '.cache/benchmarks'; output.mkdir(parents=True, exist_ok=True)
    provider = MarketData(); stocks = provider.catalog()['stocks']
    old = baseline.MarketStats(provider, args.baseline / 'market-stats.sqlite')
    old.snapshot = snapshot(old, stocks)
    fresh_path = output / 'market.sqlite'
    with sqlite3.connect(old.path) as source, sqlite3.connect(fresh_path) as target:
        source.backup(target)
    new = MarketStats(provider, fresh_path)
    with new._connect() as db: new._schema(db)
    new.snapshot = snapshot(new, stocks)
    assert old.snapshot['dates'] == new.snapshot['dates']
    assert old.snapshot['sources'] == new.snapshot['sources']
    dates = new.snapshot['dates']
    windows = {'singleDay': dict(start=dates[-1], end=dates[-1]),
               'twentyDays': dict(start=dates[-20], end=dates[-1]), 'fullYear': dict(days=0)}
    report = {'rows': 0, 'stockCount': len(stocks), 'calendar': [dates[0], dates[-1]],
              'definition': '3-run medians, empty application caches; OS disk cache retained', 'windows': {}}
    with sqlite3.connect(new.path) as db: report['rows'] = db.execute('SELECT COUNT(*) FROM candles').fetchone()[0]
    for name, payload in windows.items():
        durations = {'before': [], 'after': []}
        for trial in range(3):
            outputs = {}
            # Alternate ordering to reduce a consistent first-reader advantage.
            sequence = [('before', old), ('after', new)] if trial % 2 == 0 else [('after', new), ('before', old)]
            for label, manager in sequence:
                manager.cache.clear()
                if hasattr(manager, 'rank_cache'): manager.rank_cache.clear()
                started = time.perf_counter(); outputs[label] = manager.query(payload)
                durations[label].append(time.perf_counter() - started)
            assert outputs['before']['summary'] == outputs['after']['summary'], name
            assert outputs['before']['ranking'] == outputs['after']['ranking'], name
        medians = {key: statistics.median(values) for key, values in durations.items()}
        report['windows'][name] = {**medians, 'improvementPercent': (1 - medians['after'] / medians['before']) * 100,
                                    'runs': durations}
        print(name, json.dumps(report['windows'][name]), flush=True)
    new.job = {'id': 'benchmark', 'status': 'complete'}
    new.cache.clear(); new.rank_cache.clear()
    latencies = []
    with ThreadPoolExecutor(1) as pool:
        query = pool.submit(new.query, {'days': 0})
        while not query.done():
            started = time.perf_counter(); new.status('benchmark'); latencies.append(time.perf_counter() - started)
            time.sleep(.025)
        query.result()
    report['statusDuringQueryMs'] = {'max': max(latencies) * 1000, 'median': statistics.median(latencies) * 1000}
    warm = []
    for i in range(6):
        started = time.perf_counter(); new.query({'days': 0, 'page': i + 1}); warm.append(time.perf_counter() - started)
    report['cachedPageMedianMs'] = statistics.median(warm) * 1000
    (output / 'results.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2), flush=True)


if __name__ == '__main__': main()
