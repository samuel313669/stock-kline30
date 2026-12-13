"""Compare local imports, validation and detail pages against saved Python sources.

Run: python tests/benchmark_statistics_reads.py --baseline .cache/benchmarks/optimization-baseline
All database writes use temporary copies; no Tushare requests are made.
"""
import argparse
from contextlib import closing
import datetime as dt
import importlib.util
import itertools
import json
from pathlib import Path
import sqlite3
import statistics
import sys
import tempfile
import time
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
sys.path.insert(0, str(ROOT))
from indicator_stats import IndicatorStats, unpacked
from market_data import MarketData, now
from period_stats import PeriodStats


def baseline_module(directory, name):
    spec = importlib.util.spec_from_file_location('baseline_' + name, directory / (name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def timed(call):
    started = time.perf_counter()
    result = call()
    return time.perf_counter() - started, result


def comparison(before, after):
    return {'beforeSeconds': round(before, 4), 'afterSeconds': round(after, 4),
            'speedup': round(before / after, 1)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--baseline', type=Path, required=True)
    args = parser.parse_args()
    old_period = baseline_module(args.baseline, 'period_stats')
    old_indicator = baseline_module(args.baseline, 'indicator_stats')
    provider = MarketData()
    stocks = provider.catalog()['stocks']
    output = ROOT / '.cache/benchmarks'
    output.mkdir(parents=True, exist_ok=True)
    report = {'stockCount': len(stocks), 'network': False}
    with tempfile.TemporaryDirectory(prefix='statistics-reads-', dir=output) as temporary:
        directory = Path(temporary)
        market = SimpleNamespace(clock=now)
        managers = [old_period.PeriodStats(provider, market, directory / 'before-period.sqlite'),
                    PeriodStats(provider, market, directory / 'after-period.sqlite')]
        durations = []
        with closing(managers[0]._connect()) as before_db, closing(managers[1]._connect()) as after_db:
            for manager, db in zip(managers, (before_db, after_db)):
                manager._schema(db, now().year)
                cold, _ = timed(lambda: manager._import_factors(db, stocks, now().year))
                warm, _ = timed(lambda: manager._import_factors(db, stocks, now().year))
                durations.append((cold, warm))
            before_rows = before_db.execute('SELECT * FROM factors ORDER BY code,date')
            after_rows = after_db.execute('SELECT * FROM factors ORDER BY code,date')
            for before, after in itertools.zip_longest(before_rows, after_rows):
                assert before is not None and after is not None and tuple(before) == tuple(after), 'Imported factors changed.'
            report['unchangedFactorImport'] = comparison(durations[0][1], durations[1][1])
            report['coldFactorImport'] = comparison(durations[0][0], durations[1][0])
            before, first = timed(lambda: list(before_db.execute("SELECT 1 FROM factors WHERE date='2099-01-01' LIMIT 1")))
            after, second = timed(lambda: list(after_db.execute("SELECT 1 FROM factors WHERE date='2099-01-01' LIMIT 1")))
            assert first == second
            report['missingFactorDate'] = comparison(before, after)

        source_path = ROOT / '.cache/indicator-stats.sqlite'
        copy_path = directory / 'indicators.sqlite'
        with closing(sqlite3.connect(source_path.resolve().as_uri() + '?mode=ro', uri=True)) as source, \
                closing(sqlite3.connect(copy_path)) as target:
            source.backup(target)
        with closing(sqlite3.connect(copy_path)) as db:
            snapshots = [unpacked(row[0]) for row in db.execute('SELECT payload FROM completed_snapshots ORDER BY used_at DESC')]
        stored = max((item for item in snapshots if item['snapshot']['config']['period'] == 'day'),
                     key=lambda item: len(item['snapshot']['stocks']))
        snapshot, job = stored['snapshot'], stored['job']
        clock = dt.datetime.fromisoformat(job['startedAt'])
        managers = [old_indicator.IndicatorStats(provider, copy_path, clock=lambda: clock),
                    IndicatorStats(provider, copy_path, clock=lambda: clock)]
        for manager in managers:
            manager.snapshots[snapshot['id']] = snapshot
            manager.latest[snapshot['identity']] = snapshot['id']
            manager.jobs[snapshot['id']] = job.copy()
        checks = []
        for manager in managers:
            checks.append(statistics.median(timed(lambda: manager._assert_current(snapshot))[0] for _ in range(3)))
        report['snapshotValidation'] = comparison(*checks)
        payload = {'version': snapshot['id'], 'metric': 'sma', 'state': 'bull', 'pageSize': 60}
        before_cold, first = timed(lambda: managers[0].stocks(payload))
        after_cold, second = timed(lambda: managers[1].stocks(payload))
        assert first == second, 'The first detail page changed.'
        report['firstDetailPage'] = comparison(before_cold, after_cold)
        timings = [[], []]
        for page in (2, 3, 1):
            outputs = []
            for index, manager in enumerate(managers):
                duration, result = timed(lambda: manager.stocks({**payload, 'page': page}))
                timings[index].append(duration)
                outputs.append(result)
            assert outputs[0] == outputs[1], 'A cached detail page changed.'
        report['cachedDetailPage'] = comparison(*(statistics.median(values) for values in timings))
        report['detailMatches'] = first['total']
        report['valuesUnchanged'] = True
        for manager in managers:
            manager.close()
    (output / 'statistics-reads-report.json').write_text(json.dumps(report, indent=2), encoding='utf-8')
    print(json.dumps(report), flush=True)


if __name__ == '__main__':
    main()
