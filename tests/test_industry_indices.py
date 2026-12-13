import _bootstrap  # noqa: F401
import datetime as dt
import json
from pathlib import Path
import tempfile
import threading
import unittest
from fractions import Fraction
from http.server import ThreadingHTTPServer
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from unittest.mock import patch

from board_indices import BoardIndices
from cycle_periods import chart as cycle_chart
from indicator_stats import IndicatorStats
from industry_indices import aggregate_daily, synthesize
from market_data import DataError, MarketData, TZ
from market_stats import MarketStats, StatsNotReady
from server import make_handler
from stock_comparison import StockComparison
from test_board_indices import daily


class IndustryIndexTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.clock = dt.datetime(2026, 2, 3, 17, tzinfo=TZ)
        self.provider = MarketData(home=self.home, cache_dir=self.home / 'factors')
        self.stocks = [dict(key=key, code=key + '.' + exchange.upper(), exchange=exchange, name='成员' + key)
                       for key, exchange in [('600001', 'sh'), ('000002', 'sz'), ('830003', 'bj')]]
        self.provider.catalog = lambda: {'stocks': self.stocks}
        self.group = {'id': 'industry:X1234', 'name': '测试行业', 'section': '行业', 'codes': [row['key'] for row in self.stocks]}
        self.groups = [self.group, {**self.group, 'id': 'industry:X12', 'section': '行业大类'},
                       {**self.group, 'id': 'industry:X123456', 'section': '细分行业'},
                       {**self.group, 'id': 'industry:unknown', 'name': '未分类'}]
        self.provider.groups = lambda: {'groups': {'industry': self.groups}, 'meta': {}}
        self.owner = IndicatorStats(self.provider, self.home / 'stats.sqlite', clock=lambda: self.clock)
        self.addCleanup(self.owner.close)
        self.engine = self.owner.industry_indices
        self.boards = BoardIndices(self.home, clock=lambda: self.clock, industry=self.engine)
        self.key = 'index-industry-equal-X1234'
        self.days = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-12']
        for stock, prices in zip(self.stocks, ([1000, 1200, 1100, 1400, 1300, 1600], [1000, 900, 1000, 800, 900, 1000], [1000, 2000, 1500, 2500, 2000, 3000])):
            self.write(stock, prices)
        self.index_path = self.home / 'vipdoc/sh/lday/sh000001.day'
        self.index_path.parent.mkdir(parents=True, exist_ok=True)
        self.index_path.write_bytes(b''.join(daily(day) for day in self.days))
        self.provider.factors = lambda *args, **kwargs: (_ for _ in ()).throw(DataError('缺少所需复权因子'))
        self.seed()

    def path(self, stock):
        path = self.home / 'vipdoc' / stock['exchange'] / 'lday' / (stock['exchange'] + stock['key'] + '.day')
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def write(self, stock, prices, days=None):
        self.path(stock).write_bytes(b''.join(daily(day, price, high=price + 30, low=price - 20)
                                            for day, price in zip(days or self.days, prices)))

    def seed(self):
        db = self.owner._connect()
        with db:
            db.executemany('INSERT OR REPLACE INTO factors VALUES (?,?,?,?)',
                           [(stock['code'], day, 1., self.clock.isoformat()) for stock in self.stocks for day in self.days])
        db.close()

    def job(self, **extra):
        job = self.owner.start({'consumer': 'industry-index', 'industryIds': [self.group['id']],
                                'baselineDate': self.days[0], **extra})
        self.assertTrue(self.engine.events[job['id']].wait(10), job)
        result = self.owner.status(job['id'])
        self.assertEqual(result['status'], 'complete', result)
        return result

    def test_search_metadata_preserves_calculation_cache_and_indexes_synthetic_names(self):
        from search_utils import matches_pinyin, pinyin_search_sources
        self.group['name'] = '重庆银行'
        job = self.job()
        original = self.engine.chart(self.key, self.days[0])['bars']
        for stock in self.stocks:
            stock['searchPinyin'] = pinyin_search_sources(stock['name'])
        for group in self.groups:
            group['searchPinyin'] = pinyin_search_sources(group['name'], group['section'])
        self.assertEqual(self.job()['id'], job['id'])
        self.assertEqual(self.engine.chart(self.key, self.days[0])['bars'], original)
        row = next(row for row in self.engine.catalog() if row['id'] == self.key)
        self.assertTrue(matches_pinyin(row['searchPinyin'], 'zqyxdq'))

    def test_fixed_baseline_precision_even_median_and_ohlc(self):
        result = self.engine.chart(self.key, self.days[0])
        self.assertEqual(result['bars'][0][5], 1000)
        self.assertAlmostEqual(result['bars'][1][5], 1366.6666666666667)
        median = self.engine.chart(self.key.replace('equal', 'median'), self.days[0])
        self.assertEqual(median['bars'][1][5], 1200)
        self.assertEqual(result['bars'][2][5], 1200)  # Mean of cumulative prices, not mean-return compounding.
        for row in result['bars'] + median['bars']:
            self.assertLessEqual(row[4], min(row[2], row[5]))
            self.assertGreaterEqual(row[3], max(row[2], row[5]))
        self.group['codes'] = self.group['codes'][:2]
        even = self.engine.chart(self.key.replace('equal', 'median'), self.days[0])
        self.assertEqual(even['bars'][1][5], 1050)
        self.write(self.stocks[0], [100001, 100002])
        self.group['codes'] = [self.stocks[0]['key']]
        precise = self.engine.chart(self.key, self.days[0])
        self.assertEqual(precise['bars'][1][5], float(Fraction(100002, 100001) * 1000))

    def test_missing_baseline_late_listing_suspension_factor_and_zero_samples(self):
        self.write(self.stocks[1], [900, 1000, 800, 900, 1000], self.days[1:])
        self.write(self.stocks[2], [1000, 1500, 2500, 2000, 3000], [self.days[0], *self.days[2:]])
        db = self.owner._connect()
        with db:
            db.execute('DELETE FROM factors WHERE date=?', (self.days[2],))
        db.close()
        result = self.engine.chart(self.key, self.days[0])
        by_day = {row['date']: row for row in result['coverage']}
        self.assertEqual(by_day[self.days[1]]['eligible'], 1)
        self.assertEqual(by_day[self.days[2]]['eligible'], 0)
        self.assertNotIn(self.days[2], [row[0] for row in result['bars']])
        self.assertTrue(any('基准' in row['reason'] for row in by_day[self.days[1]]['issues']))
        returns = self.engine.chart(self.key, self.days[0], daily=True)['rows']
        self.assertIsNone(returns[2]['returnPct'])
        self.assertIsNone(returns[3]['returnPct'])
        weekly = self.engine.chart(self.key, self.days[0], period='week')
        monthly = self.engine.chart(self.key, self.days[0], period='month')
        self.assertEqual(len(weekly['bars']), 1)
        self.assertEqual(monthly['bars'], [])

    def test_factor_ratio_and_invalid_member_ohlc(self):
        self.group['codes'] = [self.stocks[0]['key']]
        db = self.owner._connect()
        with db:
            db.execute('UPDATE factors SET value=2 WHERE code=? AND date=?', (self.stocks[0]['code'], self.days[1]))
        db.close()
        self.assertEqual(self.engine.chart(self.key, self.days[0])['bars'][1][5], 2400)
        self.path(self.stocks[0]).write_bytes(daily(self.days[0], 1000) + daily(self.days[1], 1200, high=1000) + daily(self.days[2], 1100))
        result = self.engine.chart(self.key, self.days[0])
        self.assertEqual([row[0] for row in result['bars']], [self.days[0], self.days[2]])

    def test_batch_sharing_cache_members_prices_and_factors_invalidate(self):
        first = self.job(industryIds=[self.group['id'], 'industry:X12'])
        with patch.object(self.provider, '_daily_rows', wraps=self.provider._daily_rows) as read:
            result = self.engine.chart(self.key, self.days[0])
            self.assertTrue(result['bars'])
            self.assertTrue(all(call.args[0]['key'] == '000001' for call in read.call_args_list))
        same = self.job(industryIds=[self.group['id'], 'industry:X12'])
        self.assertEqual(same['id'], first['id'])
        self.write(self.stocks[0], [1000, 1400, 1100, 1400, 1300, 1600])
        with self.assertRaises(StatsNotReady):
            self.owner.query({'version': first['id']})
        self.assertNotEqual(self.job()['id'], first['id'])
        current = self.job()
        db = self.owner._connect()
        with db:
            db.execute('UPDATE factors SET value=2 WHERE code=? AND date=?', (self.stocks[0]['code'], self.days[1]))
        db.close()
        with self.assertRaises(StatsNotReady):
            self.owner.query({'version': current['id']})

    def test_evening_boundary_recomputes_without_reporting_cache_hit(self):
        first = self.job()
        self.clock = self.clock.replace(hour=18)
        with self.assertRaises(StatsNotReady):
            self.owner.query({'version': first['id']})
        second = self.job()
        self.assertFalse(second['cacheHit'])
        current = self.job()
        self.group['codes'].pop()
        with self.assertRaises(StatsNotReady):
            self.owner.query({'version': current['id']})

    def test_calendar_validation_minute_disabled_catalog_and_baseline_range(self):
        self.index_path.write_bytes(daily('2025-12-31', 1000, high=900) + self.index_path.read_bytes())
        self.assertIn('2025-12-31', self.engine.calendar()[0])
        catalog = self.boards.chart_catalog()
        self.assertEqual(len([row for row in catalog['indices'] if row.get('synthetic')]), 6)
        self.assertTrue(all(row['exchange'] is None and row['code'] is None for row in catalog['indices']))
        self.assertEqual(catalog['meta']['industryBaselineDate'], self.days[0])
        for value in ('2026-01-04', '2026-02-03', 'invalid'):
            with self.assertRaises(DataError):
                self.engine.chart(self.key, value)
        with self.assertRaisesRegex(DataError, '分钟'):
            self.engine.chart(self.key, self.days[0], period='30')
        result = self.engine.chart(self.key, self.days[2], history_days=1)
        self.assertTrue(all(day['date'] >= self.days[2] for day in result['coverage']))
        self.assertEqual(len(result['bars']), 1)
        self.index_path.unlink()
        self.assertEqual(self.engine.baseline()[2], self.stocks[1]['name'])
        self.clock = dt.datetime(2026, 1, 5, 14, tzinfo=TZ)
        with self.assertRaises(DataError):
            self.engine.baseline(self.days[0])

    def test_comparison_ranking_cycles_and_mixed_sources(self):
        manager = StockComparison(self.provider, clock=lambda: self.clock, boards=self.boards)
        body = {'codes': [self.key, '600001'], 'reference': self.key, 'baselineDate': self.days[0], 'adjust': 'none'}
        result = manager.query({**body, 'period': 'day', 'timeline': [day + ' 15:00' for day in self.days]})
        self.assertEqual(result['issues'], [])
        self.assertEqual(len(result['series']), 2)
        rank = manager.recent({**body, 'days': 1})
        self.assertAlmostEqual(rank['rows'][0]['returnPct'], (5600 / 4200 - 1) * 100)
        descriptor = {'reference': self.key, 'basePeriod': 'day', 'basis': 'close', 'adjust': 'none', 'baselineDate': self.days[0]}
        cycles = cycle_chart(self.provider, self.key, 'none', descriptor, boards=self.boards, clock=self.clock)
        self.assertTrue(cycles['bars'])
        self.assertEqual(cycles['cycleContext']['baselineDate'], self.days[0])

    def test_cancellation_and_stale_refresh(self):
        ready = threading.Event()
        release = threading.Event()
        original = self.provider._daily_rows
        def blocked(stock, *args, **kwargs):
            if stock['key'] == '600001':
                ready.set()
                release.wait(5)
            return original(stock, *args, **kwargs)
        with patch.object(self.provider, '_daily_rows', side_effect=blocked):
            job = self.owner.start({'consumer': 'industry-index', 'industryIds': [self.group['id']], 'baselineDate': self.days[0]})
            self.assertTrue(ready.wait(5))
            shared = self.owner.start({'consumer': 'industry-index', 'industryIds': [self.group['id']], 'baselineDate': self.days[0]})
            self.assertEqual(shared['id'], job['id'])
            self.owner.cancel(job['id'])
            release.set()
            self.assertTrue(self.engine.events[job['id']].wait(5))
        self.assertEqual(self.owner.status(job['id'])['status'], 'cancelled')
        with self.assertRaises(StatsNotReady):
            self.owner.query({'version': job['id']})
        first = self.job()
        second = self.job(refresh=True)
        self.assertNotEqual(first['id'], second['id'])
        with self.assertRaises(StatsNotReady):
            self.owner.query({'version': first['id']})

    def test_missing_volume_amount_are_not_zero(self):
        members = {'a': {'name': 'a'}, 'b': {'name': 'b'}}
        row = {'open': 10, 'high': 12, 'low': 9, 'close': 10, 'volume': 100, 'amount': 200}
        entries = {'a': {self.days[0]: row}, 'b': {self.days[0]: {**row, 'volume': None, 'amount': None}}}
        values = {key: {self.days[0]: 1} for key in members}
        result = synthesize(members, entries, values, self.days[0], self.days[:1])
        self.assertIsNone(result['series']['equal'][0]['volume'])
        self.assertIsNone(result['series']['equal'][0]['amount'])

    def test_disk_cache_and_factor_file_invalidation(self):
        first = self.job()
        other = IndicatorStats(self.provider, self.home / 'stats.sqlite', clock=lambda: self.clock)
        self.addCleanup(other.close)
        job = other.start({'consumer': 'industry-index', 'industryIds': [self.group['id']], 'baselineDate': self.days[0]})
        self.assertTrue(other.industry_indices.events[job['id']].wait(5))
        self.assertTrue(other.status(job['id'])['cacheHit'])
        self.provider.cache_dir.mkdir(parents=True, exist_ok=True)
        values = {day: 1 for day in self.days}
        values[self.days[1]] = 2
        (self.provider.cache_dir / '600001.SH-2026.json').write_text(json.dumps({'source': 'Tushare', 'code': '600001.SH', 'factors': values,
                                                                           'fetchedAt': self.clock.isoformat()}), encoding='utf-8')
        with self.assertRaises(StatsNotReady):
            self.owner.query({'version': first['id']})
        self.assertAlmostEqual(self.engine.chart(self.key, self.days[0])['bars'][1][5], 1766.6666666666667)

    def test_http_catalog_jobs_chart_returns_comparison_and_minutes(self):
        statistics = MarketStats(self.provider, self.home / 'market.sqlite', clock=lambda: self.clock)
        server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(self.provider, statistics, indicators=self.owner))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = 'http://127.0.0.1:' + str(server.server_port)
        def get(path):
            with urlopen(base + path) as response:
                return json.load(response)
        catalog = get('/api/board-indices')
        self.assertEqual(catalog['indices'][0]['id'], 'index-industry-equal-X1234')
        body = {'consumer': 'industry-index', 'industryIds': [self.group['id']], 'baselineDate': self.days[0]}
        with urlopen(Request(base + '/api/indicator-stats/jobs', data=json.dumps(body).encode(), headers={'Content-Type': 'application/json'})) as response:
            job = json.load(response)
            self.assertEqual(response.status, 202)
        self.assertTrue(self.engine.events[job['id']].wait(5))
        self.assertEqual(get('/api/indicator-stats/jobs/' + job['id'])['status'], 'complete')
        prefix = '/api/board-indices/' + self.key
        result = get(prefix + '?period=day&baselineDate=' + self.days[0])
        self.assertAlmostEqual(result['bars'][1][5], 1366.6666666666667)
        self.assertIsNone(result['code'])
        self.assertIsNone(result['exchange'])
        self.assertEqual(len(get(prefix + '/daily-returns?baselineDate=' + self.days[0])['rows']), len(self.days))
        self.assertTrue(get(prefix + '?period=cycle&basePeriod=day&baselineDate=' + self.days[0])['bars'])
        with self.assertRaises(HTTPError) as error:
            get(prefix + '?period=30&baselineDate=' + self.days[0])
        self.assertEqual(error.exception.code, 422)
        error.exception.close()


if __name__ == '__main__':
    unittest.main()
