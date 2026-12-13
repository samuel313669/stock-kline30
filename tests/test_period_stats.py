import _bootstrap  # noqa: F401
import datetime as dt
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import sqlite3
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from board_indices import BoardIndices, parse_daily
from market_data import DataError, TZ
from market_stats import MarketStats, StatsNotReady
from period_metrics import period_metrics
from period_stats import PeriodStats
from server import make_handler
from test_board_indices import daily
from test_market_data import minute


class PeriodStatisticsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.now = dt.datetime(2026, 9, 26, 18, tzinfo=TZ)
        self.days = ['2026-01-05', '2026-01-06', '2026-01-07']
        self.previous = '2025-12-31'
        self.stocks = [dict(key=f'{i:06}', code=f'{i:06}.SZ', exchange='sz', name=f'股票{i}') for i in range(1, 8)]
        self.provider = types.SimpleNamespace(home=self.home, catalog=lambda: {'stocks': self.stocks}, cache_dir=self.home / 'factors')
        self.market = MarketStats(self.provider, self.home / 'minutes.sqlite', clock=lambda: self.now)
        path = self.home / 'vipdoc/sz/fzline/sz000001.lc5'
        path.parent.mkdir(parents=True)
        path.write_bytes(b''.join(minute(dt.date.fromisoformat(day), m) for day in self.days for m in range(575, 601, 5)))
        self.wait(self.market, self.market.start())
        self.path = self.home / 'periods.sqlite'
        self.calls = []
        self.factors = {day: {s['code']: 2. if s['key'] == '000001' and day != self.previous else 1. for s in self.stocks}
                        for day in [self.previous, *self.days]}
        del self.factors[self.days[1]]['000005.SZ']
        self.write(1, [10000, 5000, 5500, 5500])  # Two-for-one split, then +10%, then flat.
        self.write(2, [10000, 9500, 9000, 9000])
        self.write(3, [10000, 10000, 10000, 10000], omit={self.days[1]})
        self.write(4, [10000, 10000, 10000, 10000], omit={self.previous})
        self.write(5, [10000, 10000, 10000, 10000])
        self.file(7).write_bytes(b'corrupt')  # Stock 6 has no daily file.
        self.manager = PeriodStats(self.provider, self.market, self.path, self.fetch)

    def file(self, n):
        path = self.home / 'vipdoc/sz/lday' / f'sz{n:06}.day'
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def write(self, n, prices, omit=()):
        self.file(n).write_bytes(b''.join(daily(day, price) for day, price in zip([self.previous, *self.days], prices) if day not in omit))

    def fetch(self, day):
        self.calls.append(day)
        return self.factors[day]

    def wait(self, manager, job, expected='complete'):
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            status = manager.status(job['id'])
            if status['status'] != 'running':
                self.assertEqual(status['status'], expected, status)
                return status
            time.sleep(.005)
        self.fail('Background task timed out')

    def build(self, manager=None, **payload):
        manager = manager or self.manager
        return self.wait(manager, manager.start(payload))

    def test_adjusted_return_amplitude_volume_and_complete_coverage(self):
        self.build()
        result = self.manager.query({})
        self.assertEqual((result['tradingDays'], result['summary']['stocks'], result['excluded']), (3, 2, 5))
        first = result['ranking'][0]
        self.assertEqual(first['key'], '000001')
        self.assertAlmostEqual(first['periodReturn'], 10)
        self.assertAlmostEqual(first['amplitude'], 14)
        self.assertEqual((first['upDays'], first['downDays'], first['flatDays']), (1, 0, 2))
        self.assertEqual((first['totalVolume'], first['avgDailyVolume'], first['baselineDate']), (300, 100, self.previous))
        summary = result['summary']
        self.assertEqual((summary['up'], summary['down'], summary['flat'], summary['upRate'], summary['totalVolume']), (1, 1, 0, 50, 600))
        self.assertAlmostEqual(summary['avgReturn'], 0)
        self.assertAlmostEqual(summary['medianReturn'], 0)
        reasons = {row['key']: row['reason'] for row in result['issues']}
        self.assertIn('缺记录', reasons['000003'])
        self.assertIn('前一交易日', reasons['000004'])
        self.assertIn('复权因子', reasons['000005'])
        self.assertIn('缺少本地', reasons['000006'])
        self.assertIn('文件', reasons['000007'])

    def test_polyphonic_legacy_period_ranking_and_export_are_consistent(self):
        self.stocks[0]['name'] = '长鑫科技'
        self.stocks[1]['name'] = '重庆银行'
        self.build()
        summary = self.manager.query({})['summary']
        for query, expected in [(q, '000001') for q in ('cxkj', 'zxkj', 'changxinkeji', 'zhangxinkeji')] + [('zqyx', '000002')]:
            for export in (False, True):
                result = self.manager.query({'search': query}, export=export)
                self.assertEqual([row['key'] for row in result['ranking']], [expected])
                self.assertEqual(result['summary'], summary)

    def test_pinyin_period_ranking_and_export_keep_unfiltered_summary(self):
        self.stocks[0]['name'] = '平安银行'
        self.stocks[1]['name'] = '重庆银行'
        self.build()
        original = self.manager.query({})['summary']
        for query in ('平安', '000001', 'PAYH', "ｐｉｎｇ ａｎ'ｙｉｎ-ｈａｎｇ"):
            with self.subTest(query=query):
                result = self.manager.query({'search': query}, export=True)
                self.assertEqual([row['key'] for row in result['ranking']], ['000001'])
                self.assertEqual(result['summary'], original)
        self.assertEqual(self.manager.query({'search': 'cqyh'})['ranking'][0]['key'], '000002')

    def test_single_day_previous_close_and_partial_scope(self):
        self.build()
        r = self.manager.query({'start': self.days[1], 'end': self.days[1], 'codes': ['000001']})
        self.assertAlmostEqual(r['ranking'][0]['periodReturn'], 10)  # Includes overnight, not first-close baseline.
        self.assertEqual(r['ranking'][0]['baselineDate'], self.days[0])
        flat = self.manager.query({'start': self.days[0], 'end': self.days[0], 'codes': ['000001']})
        self.assertEqual(flat['ranking'][0]['periodReturn'], 0)  # Split itself is not a loss.

    def test_search_sort_pagination_do_not_change_summary(self):
        self.build()
        all_rows = self.manager.query({})
        search = self.manager.query({'search': '000002', 'page': 99, 'pageSize': 1})
        self.assertEqual(search['summary'], all_rows['summary'])
        self.assertEqual((search['total'], search['page']), (1, 1))
        self.assertEqual(self.manager.query({'sort': 'periodReturn', 'order': 'asc'})['ranking'][0]['key'], '000002')
        self.assertEqual(self.manager.query({'sort': 'totalVolume', 'order': 'desc'})['ranking'][0]['key'], '000001')
        self.assertEqual(self.manager.query({'page': 2, 'pageSize': 1})['ranking'][0]['key'], '000002')

    def test_empty_scope_and_nontrading_range_keep_null_means(self):
        self.build()
        for payload in ({'codes': []}, {'start': '2026-01-01', 'end': '2026-01-04'}):
            result = self.manager.query(payload)
            self.assertEqual(result['ranking'], [])
            self.assertEqual(result['summary']['stocks'], 0)
            self.assertIsNone(result['summary']['avgReturn'])
            self.assertIsNone(result['summary']['upRate'])

    def test_batch_matches_single_and_comparison_independent_coverage(self):
        self.build()
        a = dict(start=self.days[0], end=self.days[-1])
        b = dict(start=self.days[0], end=self.days[0])
        batch = self.manager.query({'ranges': [a, b]})
        for i, bounds in enumerate([a, b]):
            self.assertEqual(batch['periods'][i]['summary'], self.manager.query(bounds)['summary'])
        compared = self.manager.compare({'a': a, 'b': b})
        self.assertEqual(compared['a']['summary']['stocks'], 2)
        self.assertEqual(compared['b']['summary']['stocks'], 4)
        self.assertEqual(compared['difference']['stocks'], 2)
        self.assertNotIn('ranking', compared['a'])
        self.assertAlmostEqual(compared['difference']['avgReturn'], -1.25)

    def test_restart_cache_one_file_change_and_missing_file_retry(self):
        self.build()
        self.calls.clear()
        restarted = PeriodStats(self.provider, self.market, self.path, self.fetch)
        job = self.build(restarted)
        self.assertEqual(job['cached'], 5)
        self.assertEqual(self.calls, [])
        self.write(2, [10000, 10000, 11000, 12000])
        self.write(6, [10000, 10000, 10000, 10000])
        self.build(restarted, refresh=True)
        result = restarted.query({})
        self.assertEqual(result['ranking'][0]['key'], '000002')
        self.assertEqual(result['summary']['stocks'], 3)

    def test_job_reuse_no_partial_results_and_stale_version(self):
        entered, release = threading.Event(), threading.Event()
        def slow(day):
            entered.set()
            release.wait(5)
            return self.fetch(day)
        self.manager.factor_fetcher = slow
        first = self.manager.start({})
        try:
            self.assertTrue(entered.wait(3))
            self.assertEqual(self.manager.start({})['id'], first['id'])
            with self.assertRaises(StatsNotReady):
                self.manager.query({})
        finally:
            release.set()
        self.wait(self.manager, first)
        self.assertEqual(self.manager.start({})['id'], first['id'])
        for payload in ({'version': 'stale'}, {'periodVersion': 'stale'}):
            with self.assertRaises(StatsNotReady):
                self.manager.query(payload)
        self.market.snapshot['version'] = 'new-market'
        with self.assertRaises(StatsNotReady):
            self.manager.query({})

    def test_cancelled_worker_cannot_overwrite_replacement(self):
        entered, release = threading.Event(), threading.Event()
        def slow(day):
            entered.set()
            release.wait(5)
            return self.fetch(day)
        self.manager.factor_fetcher = slow
        old = self.manager.start({})
        try:
            self.assertTrue(entered.wait(3))
            self.market.snapshot['version'] = 'replacement'
            new = self.manager.start({})
            self.assertNotEqual(old['id'], new['id'])
        finally:
            release.set()
        self.wait(self.manager, new)
        self.assertEqual(self.manager.query({})['version'], 'replacement')
        self.assertEqual(self.manager.snapshot['version'], new['id'])

    def test_cached_factors_survive_network_failure_and_retry_missing_dates(self):
        self.provider.cache_dir.mkdir()
        for stock in self.stocks[:2]:
            for year, days in ((2025, [self.previous]), (2026, self.days)):
                (self.provider.cache_dir / f"{stock['code']}-{year}.json").write_text(json.dumps({
                    'source': 'Tushare', 'code': stock['code'], 'fetchedDate': '2026-09-25',
                    'factors': {day: self.factors[day][stock['code']] for day in days}}))
        def failure(day):
            raise DataError('同步不可用')
        self.manager.factor_fetcher = failure
        job = self.build()
        self.assertTrue(job['warnings'])
        self.assertEqual(self.manager.query({})['summary']['stocks'], 2)
        self.manager.factor_fetcher = self.fetch
        self.now += dt.timedelta(days=1)
        self.assertEqual(self.build(refresh=True)['warnings'], [])
        self.assertEqual(len(self.calls), 4)

    def test_factor_date_index_migrates_existing_database_without_changing_values(self):
        self.build()
        db = self.manager._connect()
        try:
            before = db.execute('SELECT * FROM factors ORDER BY code,date').fetchall()
            db.execute('DROP INDEX factors_date')
            for _ in range(2):
                self.manager._schema(db, self.now.year)
                self.assertEqual(db.execute('SELECT * FROM factors ORDER BY code,date').fetchall(), before)
                for sql in ('SELECT 1 FROM factors WHERE date=? LIMIT 1', 'DELETE FROM factors WHERE date=?'):
                    plan = db.execute('EXPLAIN QUERY PLAN ' + sql, (self.days[0],)).fetchall()
                    self.assertTrue(any('SEARCH' in row[3] and 'factors_date' in row[3] for row in plan), [tuple(row) for row in plan])
        finally:
            db.close()

    def test_day_snapshot_replacement_invalidates_import_metadata(self):
        self.provider.cache_dir.mkdir()
        path = self.provider.cache_dir / '000001.SZ-2026.json'
        path.write_text(json.dumps({'source': 'Tushare', 'code': '000001.SZ', 'fetchedAt': '2026-01-07T18:00:00+08:00',
                                   'factors': dict.fromkeys(self.days, 1.)}), encoding='utf-8')
        self.build()
        db = self.manager._connect()
        try:
            self.assertEqual(db.execute('SELECT COUNT(*) FROM factor_imports').fetchone()[0], 0)
            self.manager._import_factors(db, self.stocks, self.now.year)
            self.assertEqual(db.execute('SELECT COUNT(*) FROM factor_imports').fetchone()[0], 1)
        finally:
            db.close()

    def test_invalid_requests_and_no_query_network(self):
        self.build()
        for payload in ({'ranges': []}, {'ranges': [None]}, {'sort': 'count'}, {'codes': '000001'}, {'start': '2025-12-31'}, {'pageSize': 0}):
            with self.assertRaises(DataError):
                self.manager.query(payload)
        self.manager.factor_fetcher = lambda day: self.fail('Query must not use network')
        self.manager.query({})

    def test_periods_use_local_cache_before_18_and_reuse_shared_evening_updates(self):
        self.build()
        initial_calls = len(self.calls)
        self.now += dt.timedelta(days=1)
        self.now = self.now.replace(hour=17, minute=59)
        self.build(refresh=True)
        self.assertEqual(len(self.calls), initial_calls)
        self.now = self.now.replace(hour=18, minute=0)
        self.build()
        self.assertEqual(len(self.calls), initial_calls + 4)
        restarted = PeriodStats(self.provider, self.market, self.home / 'other-periods.sqlite',
                                factor_fetcher=lambda day: (_ for _ in ()).throw(AssertionError('duplicate bulk fetch')))
        self.build(restarted, refresh=True)
        self.assertEqual(restarted.query({})['summary'], self.manager.query({})['summary'])

    def test_unfinished_daily_bar_is_excluded(self):
        self.now = dt.datetime(2026, 1, 7, 14, tzinfo=TZ)
        self.build()
        result = self.manager.query({})
        self.assertEqual(result['cutoff'], '2026-01-06')
        self.assertEqual(result['summary']['stocks'], 0)
        self.assertIn('2026-01-07', result['issues'][0]['reason'])

    def test_index_metrics_missing_day_and_single_day(self):
        rows = parse_daily(self.file(2).read_bytes(), self.now.date())
        value = BoardIndices.range_metrics(rows, self.days, self.days[0], self.days[0])
        self.assertAlmostEqual(value['periodReturn'], -5)
        self.assertEqual((value['downDays'], value['flatDays']), (1, 0))
        value = BoardIndices.range_metrics([r for r in rows if r['date'] != self.days[1]], self.days, self.days[0], self.days[-1])
        self.assertIsNone(value['periodReturn'])
        self.assertIn('缺记录', value['reason'])
        mapped = {r['date']: r for r in rows}
        _, reason = period_metrics(mapped, self.days, self.previous, {d: float('nan') for d in mapped})
        self.assertIn('复权因子', reason)

    def test_extended_http_comparison_pending_ready_and_index_failure_isolated(self):
        server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.provider, self.market, self.manager))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        def post(path, payload):
            request = Request(f'http://127.0.0.1:{server.server_port}{path}', json.dumps(payload).encode(), {'Content-Type': 'application/json'})
            with urlopen(request, timeout=5) as response:
                return json.load(response)
        payload = {'a': {'start': self.days[0], 'end': self.days[-1]}, 'b': {'start': self.days[0], 'end': self.days[0]}, 'includePeriodStats': True, 'boardId': 'sz:399006'}
        try:
            pending = post('/api/market-stats/compare', payload)
            self.assertEqual(pending['periodStatus'], 'pending')
            self.assertIn('indexError', pending)
            self.assertEqual(pending['a']['overallSummary']['stocks'], 1)
            job = post('/api/period-stats/jobs', {'version': pending['version']})
            self.wait(self.manager, job)
            ready = post('/api/market-stats/compare', payload)
            self.assertEqual(ready['periodStatus'], 'complete')
            self.assertEqual(ready['periodStats']['difference']['stocks'], 2)
            with self.assertRaises(HTTPError) as caught:
                post('/api/period-stats/query', {'periodVersion': 'old'})
            self.assertEqual(caught.exception.code, 409)
        finally:
            server.shutdown()
            server.server_close()
            thread.join()

    def test_bulk_factor_request_validation_and_pagination(self):
        calls = []
        rows = [{'ts_code': f'{i:06}.SZ', 'trade_date': '20260105', 'adj_factor': 1.} for i in range(6001)]
        def adj_factor(**kwargs):
            calls.append(kwargs)
            return types.SimpleNamespace(to_dict=lambda kind: rows[kwargs['offset']:kwargs['offset'] + kwargs['limit']])
        client = types.SimpleNamespace(adj_factor=adj_factor)
        module = types.SimpleNamespace(pro_api=lambda *a, **k: client)
        with patch.dict('sys.modules', tushare=module), patch.dict('os.environ', TUSHARE_TOKEN='test-token'):
            values = self.manager._fetch_factors('2026-01-05')
            self.assertEqual(len(values), 6001)
            self.assertEqual([(c['offset'], c['limit']) for c in calls], [(0, 6000), (6000, 6000)])
            rows[:] = [{'ts_code': '000001.SZ', 'trade_date': '20260105', 'adj_factor': 0}]
            with self.assertRaises(DataError):
                self.manager._fetch_factors('2026-01-05')

    def test_trigger_following_horizons_use_trading_days_and_trigger_close(self):
        days = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09',
                '2026-01-12', '2026-01-13', '2026-01-14', '2026-01-15', '2026-01-16', '2026-01-19']
        rows = parse_daily(b''.join(daily(day, 10000 + i * 100) for i, day in enumerate(days)), self.now.date())
        result = BoardIndices.following_metrics(rows, days, days[0], '2026-09-26')
        self.assertEqual([r['horizon'] for r in result], [1, 3, 6, 10])
        self.assertEqual([r['end'] for r in result], [days[1], days[3], days[6], days[10]])
        for row in result:
            self.assertTrue(row['complete'])
            self.assertEqual(row['start'], days[1])
            self.assertAlmostEqual(row['indexStats']['periodReturn'], row['horizon'])
            self.assertEqual(row['indexStats']['baselineDate'], days[0])
        self.assertEqual(BoardIndices.following_metrics(rows, days, None, '2026-09-26'), [])

    def test_trigger_following_pending_gaps_and_close_cutoff(self):
        rows = parse_daily(self.file(2).read_bytes(), self.now.date())
        result = BoardIndices.following_metrics(rows, self.days, self.days[0], self.days[1])
        self.assertTrue(result[0]['complete'])
        self.assertEqual(result[0]['end'], self.days[1])
        self.assertAlmostEqual(result[0]['indexStats']['periodReturn'], (9000 / 9500 - 1) * 100)
        for row in result[1:]:
            self.assertFalse(row['complete'])
            self.assertEqual(row['observedDays'], 1)
            self.assertIsNone(row['indexStats']['periodReturn'])
        missing = BoardIndices.following_metrics([r for r in rows if r['date'] != self.days[1]], self.days, self.days[0], '2026-09-26')
        self.assertTrue(missing[0]['complete'])
        self.assertIsNone(missing[0]['indexStats']['periodReturn'])
        self.assertIn('缺记录', missing[0]['indexStats']['reason'])
        tail = BoardIndices.following_metrics(rows, self.days, self.days[-1], '2026-09-26')
        self.assertTrue(all(not row['complete'] and row['observedDays'] == 0 for row in tail))

    def test_trigger_following_stock_summary_matches_adjusted_baseline(self):
        self.build()
        rows = parse_daily(self.file(1).read_bytes(), self.now.date())
        observations = BoardIndices.following_metrics(rows, self.days, self.days[0], '2026-09-26')
        complete = [r for r in observations if r['complete']]
        result = self.manager.query({'ranges': complete, 'codes': ['000001']})
        self.assertEqual(len(result['periods']), 1)
        self.assertAlmostEqual(result['periods'][0]['summary']['avgReturn'], 10)
        self.assertEqual(result['periods'][0]['summary']['upRate'], 100)

    def test_completion_is_published_after_database_is_closed(self):
        for manager in (self.market, self.manager):
            entered, release = threading.Event(), threading.Event()
            class ClosingConnection(sqlite3.Connection):
                def close(connection):
                    entered.set()
                    release.wait(5)
                    super().close()
            def connect():
                connection = sqlite3.connect(manager.path, factory=ClosingConnection)
                connection.row_factory = sqlite3.Row
                return connection
            with patch.object(manager, '_connect', side_effect=connect):
                job = manager.start() if manager is self.market else manager.start({})
                try:
                    self.assertTrue(entered.wait(3))
                    self.assertEqual(manager.status(job['id'])['status'], 'running')
                finally:
                    release.set()
                self.wait(manager, job)


if __name__ == '__main__':
    unittest.main()
