import datetime as dt
from contextlib import closing
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import shutil
import tempfile
import threading
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from unittest.mock import patch

from indicator_stats import IndicatorStats
from market_data import DataError, MarketData, TZ
from market_stats import MarketStats, StatsNotReady
from server import make_handler
from test_board_indices import daily
from test_market_data import minute


@unittest.skipUnless(shutil.which('node'), 'Node.js is required for shared indicator formulas')
class IndicatorStatisticsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.home = Path(self.temp.name)
        self.clock = dt.datetime(2026, 2, 3, 16, tzinfo=TZ)
        self.provider = MarketData(home=self.home, cache_dir=self.home / 'factors')
        self.stocks = [dict(key=f'{i:06}', code=f'{i:06}.SZ', exchange='sz', name=f'股票{i}', searchKeys=[f'gupiao{i}']) for i in range(1, 4)]
        self.provider.catalog = lambda: {'stocks': self.stocks}
        self.manager = IndicatorStats(self.provider, self.home / 'breadth.sqlite', clock=lambda: self.clock,
                                      factor_fetcher=lambda day: {stock['code']: 1. for stock in self.stocks})
        self.addCleanup(self.temp.cleanup)
        self.addCleanup(self.manager.close)
        self.params = {'dailyParameters': self.manager._describe({}, 'day', [3])['parameters'], 'periodOverrides': {}}
        self.params['dailyParameters']['ma'] = {'periods': [2, 3]}
        self.days = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-12']
        self.write(1, [1000, 1100, 1200, 1300, 1400, 1500])
        self.write(2, [1500, 1400, 1300, 1200, 1100, 1000], omit={self.days[-1]})

    def file(self, n, minutes=False):
        path = self.home / 'vipdoc/sz' / ('fzline' if minutes else 'lday') / f'sz{n:06}.{"lc5" if minutes else "day"}'
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def write(self, n, prices, omit=()):
        self.file(n).write_bytes(b''.join(daily(day, value, high=value + 20, low=value - 20)
                                        for index, (day, value) in enumerate(zip(self.days, prices)) if day not in omit))

    def wait(self, job, expected='complete'):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            status = self.manager.status(job['id'])
            if status['status'] not in ('queued', 'running'):
                self.assertEqual(status['status'], expected, status)
                return status
            time.sleep(.01)
        self.fail('indicator job did not finish')

    def build(self, **options):
        return self.wait(self.manager.start({'period': 'day', 'adjust': 'none', 'lookbacks': [3], 'parameters': self.params, **options}))

    def query(self, job, **options):
        return self.manager.query({'version': job['version'], **options})

    def test_common_snapshot_excludes_stale_and_missing_stocks_without_counting_as_bear(self):
        job = self.build()
        result = self.query(job, metric='record:3')
        self.assertEqual(result['at'], self.days[-1] + ' 15:00')
        ma = next(row for row in result['summary'] if row['id'] == 'sma')
        self.assertEqual((ma['eligible'], ma['counts']['bull'], ma['counts']['bear'], ma['unavailable']), (1, 1, 0, 2))
        self.assertEqual(ma['rates']['bull'], 100)
        low = self.manager.stocks({'version': job['version'], 'metric': 'sma', 'state': 'unavailable'})
        self.assertEqual(low['total'], 2)
        self.assertIn('目标时间', low['stocks'][0]['reason'])
        self.assertEqual(result['coverage']['success'], 2)
        self.assertEqual(len(result['coverage']['issues']), 1)
        earlier = self.query(job, at=self.days[-2] + ' 15:00')
        ma = next(row for row in earlier['summary'] if row['id'] == 'sma')
        self.assertEqual((ma['eligible'], ma['counts']['bull'], ma['counts']['bear']), (2, 1, 1))

    def test_scope_empty_scope_and_search_do_not_change_summary_denominator(self):
        job = self.build()
        result = self.query(job, codes=['000001'])
        self.assertEqual(result['coverage']['total'], 1)
        empty = self.query(job, codes=[])
        self.assertTrue(all(row['eligible'] == 0 and all(value is None for value in row['rates'].values()) for row in empty['summary']))
        details = self.manager.stocks({'version': job['version'], 'metric': 'sma', 'state': 'bull', 'search': 'gupiao1', 'pageSize': 1})
        self.assertEqual(details['total'], 1)
        self.assertAlmostEqual(details['stocks'][0]['values']['SMA2'], 14.5)
        self.assertEqual(self.manager.stocks({'version': job['version'], 'metric': 'sma', 'state': 'bull', 'search': 'missing'})['total'], 0)
        self.assertEqual(self.query(job)['coverage']['total'], 3)

    def test_cache_refresh_reuses_results_and_invalidates_previous_version(self):
        first = self.build(codes=['000001'])
        again = self.manager.start({'period': 'day', 'adjust': 'none', 'lookbacks': [3], 'parameters': self.params, 'codes': ['000001']})
        self.assertEqual(first['id'], again['id'])
        second = self.build(codes=['000001'], refresh=True)
        self.assertEqual(second['cached'], 1)
        with self.assertRaises(StatsNotReady):
            self.query(first)
        self.write(1, [1000, 1100, 1200, 1300, 1400, 1600])
        with self.assertRaises(StatsNotReady):
            self.query(second)
        third = self.build(codes=['000001'])
        self.assertEqual(third['cached'], 0)

    def test_historical_values_and_exports_include_full_matching_set(self):
        job = self.build()
        stocks = self.manager.stocks({'version': job['version'], 'metric': 'sma', 'state': 'bull', 'at': self.days[-2] + ' 15:00'})
        self.assertAlmostEqual(stocks['stocks'][0]['values']['SMA2'], 13.5)
        body = self.manager.export({'type': 'indicator-stocks', 'query': {'version': job['version'], 'metric': 'sma', 'state': 'unavailable', 'pageSize': 1}}).decode('utf-8-sig')
        self.assertIn('000002', body)
        self.assertIn('000003', body)
        series = self.manager.export({'type': 'indicator-series', 'query': {'version': job['version'], 'metric': 'record:3'}}).decode('utf-8-sig')
        self.assertIn(self.days[0], series)
        self.assertIn('有效分母', series)

    def test_daily_weekly_monthly_refreshes_reuse_prices_across_minutes(self):
        for period in ('day', 'week', 'month'):
            with self.subTest(period=period):
                self.clock = dt.datetime(2026, 1, 12, 10, tzinfo=TZ)
                first = self.build(codes=['000001'], period=period)
                source = self.manager.snapshots[first['id']]['entries']['000001']['source']
                self.clock += dt.timedelta(minutes=1)
                with patch.object(self.manager, '_exchange', wraps=self.manager._exchange) as exchange:
                    second = self.build(codes=['000001'], period=period, refresh=True)
                self.assertEqual(second['cached'], 1)
                self.assertEqual(exchange.call_count, 0)
                self.assertEqual(self.manager.snapshots[second['id']]['entries']['000001']['source'], source)
                self.assertEqual(first['dataEnd'], second['dataEnd'])

    def test_all_minute_periods_reuse_results_until_closed_prices_change(self):
        slots = [*range(575, 691, 5), *range(785, 901, 5)]
        self.file(1, True).write_bytes(b''.join(minute(dt.date.fromisoformat(day), slot, (10, 11, 9, 10.5), 100)
                                              for day in self.days[-2:] for slot in slots))
        for period in ('5', '15', '30', '60', '120'):
            with self.subTest(period=period):
                self.clock = dt.datetime(2026, 1, 12, 10, tzinfo=TZ)
                first = self.build(codes=['000001'], period=period)
                source = self.manager.snapshots[first['id']]['entries']['000001']['source']
                self.clock += dt.timedelta(minutes=1)
                with patch.object(self.manager, '_exchange', wraps=self.manager._exchange) as exchange:
                    second = self.build(codes=['000001'], period=period, refresh=True)
                self.assertEqual(second['cached'], 1)
                self.assertEqual(exchange.call_count, 0)
                self.assertEqual(self.manager.snapshots[second['id']]['entries']['000001']['source'], source)
                self.assertEqual(first['dataEnd'], second['dataEnd'])

    def test_partial_minute_updates_preserve_cache_and_refresh_coverage_before_the_next_closed_bar(self):
        self.file(1, True).write_bytes(b''.join(minute(dt.date.fromisoformat(self.days[-1]), slot, (10, 11, 9, 10.5), 100) for slot in range(575, 691, 5)))
        self.clock = dt.datetime(2026, 1, 12, 10, tzinfo=TZ)
        first = self.build(codes=['000001'], period='30')
        self.clock = self.clock.replace(minute=5)
        second = self.build(codes=['000001'], period='30')
        self.assertEqual(second['cached'], 1)
        self.assertEqual(self.query(second)['coverage']['incompleteBars'], 1)
        self.assertEqual(self.manager.snapshots[second['id']]['recheckAt'], '2026-01-12 10:10')
        self.assertEqual(first['dataEnd'], second['dataEnd'])
        self.clock = self.clock.replace(minute=30)
        third = self.build(codes=['000001'], period='30')
        self.assertEqual(third['cached'], 0)
        self.assertEqual(third['dataEnd'], '2026-01-12 10:30')
        self.assertEqual(self.query(third)['coverage']['incompleteBars'], 0)

    def test_daily_close_changes_source_and_does_not_reuse_the_previous_close(self):
        self.clock = dt.datetime(2026, 1, 12, 14, 59, tzinfo=TZ)
        first = self.build(codes=['000001'])
        self.clock = self.clock.replace(hour=15, minute=0)
        second = self.build(codes=['000001'])
        self.assertEqual(second['cached'], 0)
        self.assertEqual(first['dataEnd'], '2026-01-09 15:00')
        self.assertEqual(second['dataEnd'], '2026-01-12 15:00')

    def test_week_and_month_cutoff_reaggregate_before_any_future_extreme(self):
        self.write(1, [1000, 1100, 1200, 1300, 9000, 1500])
        for period in ('week', 'month'):
            job = self.build(codes=['000001'], period=period, at='2026-01-07 15:00')
            result = self.query(job, metric='record:3')
            self.assertEqual(result['at'], '2026-01-07 15:00')
            snapshot = self.manager.snapshots[job['id']]
            with closing(self.manager._connect()) as db:
                from indicator_stats import unpacked
                stored = unpacked(db.execute('SELECT payload FROM raw_sources WHERE id=?', (snapshot['entries']['000001']['source'],)).fetchone()[0])
            self.assertEqual(max(bar[3] for bar in stored['bars']), 12.2)

    def test_adjusted_prices_and_missing_factors_never_fall_back_to_raw(self):
        self.write(1, [2000, 1000, 1000, 1000, 1000, 1000])
        self.manager.factor_fetcher = lambda day: {stock['code']: 1. if day == self.days[0] else 2. for stock in self.stocks if stock['key'] != '000002'}
        job = self.build(adjust='qfq')
        ma = next(row for row in self.query(job)['summary'] if row['id'] == 'sma')
        self.assertEqual((ma['counts']['neutral'], ma['eligible']), (1, 1))
        issues = self.query(job)['coverage']['issues']
        self.assertTrue(any(row['key'] == '000002' and '复权因子' in row['reason'] for row in issues))
        self.assertAlmostEqual(self.manager.stocks({'version': job['version'], 'metric': 'sma', 'state': 'neutral'})['stocks'][0]['values']['SMA2'], 10)

    def test_minute_periods_exclude_incomplete_and_future_intervals(self):
        day = dt.date(2026, 1, 5)
        self.file(1, True).write_bytes(b''.join(minute(day, m, (10, 11, 9, 10.5), 100) for m in [*range(575, 691, 5), *range(785, 901, 5)] if m != 580))
        for period, expected in [('5', 47), ('15', 15), ('30', 7), ('60', 3), ('120', 1)]:
            job = self.build(period=period, codes=['000001'])
            result = self.query(job)
            self.assertEqual(len(result['times']), expected)
        job = self.build(period='30', codes=['000001'], at='2026-01-05 11:05')
        self.assertEqual(self.query(job)['at'], '2026-01-05 11:00')

    def test_node_unavailable_and_invalid_parameters_have_clear_errors(self):
        with patch('indicator_stats.shutil.which', return_value=None):
            manager = IndicatorStats(self.provider, self.home / 'other.sqlite')
            with self.assertRaisesRegex(DataError, 'Node.js'):
                manager.start({})
        for payload in ({'period': '10'}, {'lookbacks': [True]}, {'lookbacks': [4]}, {'parameters': {'bad': {}}}, {'at': '2099-01-01 15:00'}):
            with self.assertRaises(DataError):
                self.manager.start(payload)

    def test_minute_crosses_never_bridge_a_missing_slot_even_when_entire_scope_is_missing_it(self):
        rows = [[self.days[0], slot, 10., 11., 9., 10., 100] for slot in ('10:00', '11:00', '11:30', '13:30')]
        points = {row[0] + ' ' + row[1]: index for index, row in enumerate(rows)}
        bars, _ = self.manager._prepare({'bars': rows}, {}, {'adjust': 'none', 'period': '30'}, points)
        self.assertEqual([bar['adjacent'] for bar in bars], [False, False, True, True])

    def test_local_factor_file_changes_invalidate_adjusted_snapshots(self):
        self.provider.factors = lambda code, year, dates: ({day: 1. for day in dates}, {})
        job = self.build(codes=['000001'], adjust='qfq')
        self.query(job)
        self.provider.cache_dir.mkdir(parents=True, exist_ok=True)
        path = self.provider.cache_dir / '000001.SZ-2026.json'
        path.write_text(json.dumps({'source': 'Tushare', 'code': '000001.SZ', 'fetchedDate': self.clock.date().isoformat(),
                                    'factors': {day: 2. if index else 1. for index, day in enumerate(self.days)}}))
        with self.assertRaises(StatsNotReady):
            self.query(job)
        updated = self.build(codes=['000001'], adjust='qfq')
        self.assertEqual(updated['cached'], 0)

    def test_cancel_is_terminal_and_retry_reuses_completed_work(self):
        entered, release = threading.Event(), threading.Event()
        original = self.manager._raw
        def blocked(*args):
            entered.set()
            release.wait(2)
            return original(*args)
        with patch.object(self.manager, '_raw', side_effect=blocked):
            job = self.manager.start({'period': 'day', 'adjust': 'none', 'lookbacks': [3]})
            self.assertTrue(entered.wait(2))
            self.manager.cancel(job['id'])
            release.set()
            self.wait(job, 'cancelled')
        retry = self.build()
        self.assertEqual(retry['success'], 2)

    def test_cancelled_job_reuses_completed_stock_results_after_the_clock_advances(self):
        self.clock = dt.datetime(2026, 1, 12, 10, tzinfo=TZ)
        entered, release = threading.Event(), threading.Event()
        original = self.manager._progress
        def blocked(job_id, **fields):
            original(job_id, **fields)
            if fields.get('processed') == 1 and fields.get('success') == 1:
                entered.set()
                release.wait(5)
        with patch.object(self.manager, '_progress', side_effect=blocked):
            job = self.manager.start({'period': 'day', 'adjust': 'none', 'lookbacks': [3], 'parameters': self.params})
            try:
                self.assertTrue(entered.wait(2))
                self.manager.cancel(job['id'])
                self.clock += dt.timedelta(minutes=1)
            finally:
                release.set()
            self.wait(job, 'cancelled')
        retry = self.build()
        self.assertEqual(retry['success'], 2)
        self.assertEqual(retry['cached'], 1)

    def test_marker_job_cancellation_does_not_cancel_statistics_and_both_reuse_result_cache(self):
        payload = {'period': 'day', 'adjust': 'none', 'lookbacks': [3], 'parameters': self.params, 'codes': ['000001']}
        with self.manager.build_lock:
            statistics = self.manager.start(payload)
            markers = self.manager.start({**payload, 'consumer': 'chart-markers'})
            self.assertNotEqual(statistics['id'], markers['id'])
            self.assertEqual(markers['id'], self.manager.start({**payload, 'consumer': 'chart-markers'})['id'])
            self.manager.cancel(markers['id'])
            self.assertEqual(self.manager.status(statistics['id'])['status'], 'queued')
        self.wait(statistics)
        self.wait(markers, 'cancelled')
        restarted = self.build(codes=['000001'], consumer='chart-markers')
        self.assertEqual(restarted['cached'], 1)

    def test_http_jobs_queries_exports_and_version_errors(self):
        market = MarketStats(self.provider, self.home / 'market.sqlite', clock=lambda: self.clock)
        server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.provider, market, indicators=self.manager))
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = f'http://127.0.0.1:{server.server_port}'
        def post(path, data):
            return urlopen(Request(base + path, json.dumps(data).encode(), {'Content-Type': 'application/json'}), timeout=10)
        with post('/api/indicator-stats/jobs', {'period': 'day', 'adjust': 'none', 'parameters': self.params}) as response:
            job = self.wait(json.load(response))
        with post('/api/indicator-stats/query', {'version': job['version']}) as response:
            self.assertEqual(json.load(response)['coverage']['total'], 3)
        with post('/api/exports/csv', {'type': 'indicator-summary', 'query': {'version': job['version']}}) as response:
            self.assertIn('占比', response.read().decode('utf-8-sig'))
        with self.assertRaises(HTTPError) as error:
            post('/api/indicator-stats/query', {'version': 'old'})
        self.assertEqual(error.exception.code, 409)
        for payload in ({'version': []}, {'version': job['version'], 'metric': []}):
            with self.assertRaises(HTTPError) as error:
                post('/api/indicator-stats/query', payload)
            self.assertEqual(error.exception.code, 422)


if __name__ == '__main__':
    unittest.main()
