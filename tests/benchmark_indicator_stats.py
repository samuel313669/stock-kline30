"""Opt-in real local-data benchmark; isolated cache, unadjusted prices, no network.

Run: python tests/benchmark_indicator_stats.py --period day [--limit 100]
"""
import argparse
import json
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
sys.path.insert(0, str(ROOT))
from indicator_stats import IndicatorStats
from market_data import MarketData


def wait(manager, job):
    shown = None
    while True:
        status = manager.status(job['id'])
        progress = (status['phase'], status['processed'] // 500)
        if progress != shown:
            print(json.dumps({key: status.get(key) for key in ('status', 'phase', 'processed', 'total', 'cached', 'success')}, ensure_ascii=False), flush=True)
            shown = progress
        if status['status'] not in ('queued', 'running'):
            if status['status'] != 'complete':
                raise RuntimeError(status)
            return status
        time.sleep(.2)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--period', default='day', choices=['5', '15', '30', '60', '120', 'day', 'week', 'month'])
    parser.add_argument('--limit', type=int, default=0)
    parser.add_argument('--markers', action='store_true', help='calculate only marker records and SMA breadth')
    args = parser.parse_args()
    provider = MarketData()
    provider.factors = lambda *a, **k: (_ for _ in ()).throw(AssertionError('benchmark must not request factors'))
    stocks = provider.catalog()['stocks']
    output = ROOT / '.cache/benchmarks'
    output.mkdir(parents=True, exist_ok=True)
    mode = '-markers' if args.markers else ''
    cache = output / f'indicators-{args.period}{mode}-{time.time_ns()}.sqlite'
    manager = IndicatorStats(provider, cache)
    payload = {'period': args.period, 'adjust': 'none', 'codes': [row['key'] for row in stocks[:args.limit]] if args.limit else None}
    if args.markers:
        payload.update(lookbacks=[20], metricIds=['record:20', 'sma'], consumer='chart-markers')
    report = {'period': args.period, 'scope': args.limit or len(stocks), 'cache': str(cache)}
    try:
        for label in ('cold', 'warm'):
            started = time.perf_counter()
            job = wait(manager, manager.start({**payload, 'refresh': True}))
            report[label + 'Seconds'] = round(time.perf_counter() - started, 3)
            report[label + 'Cached'] = job['cached']
        started = time.perf_counter()
        result = manager.query({'version': job['version'], 'metric': 'sma',
                                **({'metricIds': payload['metricIds'], 'dailyBreadth': True, 'days': 0} if args.markers else {})})
        report.update(querySeconds=round(time.perf_counter() - started, 3), times=len(result['times']), at=result['at'], coverage=result['coverage'], metrics=len(result['summary']))
        for row in result['summary']:
            if 'bull' in row['counts']:
                assert row['counts']['bull'] + row['counts']['bear'] + row['counts']['neutral'] == row['eligible']
            assert row['eligible'] + row['unavailable'] == row['scopeTotal']
        (output / f'indicators-{args.period}{mode}-report.json').write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        print(json.dumps({key: value for key, value in report.items() if key != 'coverage'} | {'success': report['coverage']['success']}, ensure_ascii=False), flush=True)
    finally:
        manager.close()


if __name__ == '__main__':
    main()
