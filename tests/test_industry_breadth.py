import _bootstrap  # noqa: F401
import datetime as dt
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

from industry_breadth import stock_samples
from indicator_stats import IndicatorStats
from market_data import MarketData, DataError, TZ
from market_stats import StatsNotReady
from stock_groups import resolve_standard_industry
from test_board_indices import daily
from test_market_data import minute


class IndustryBreadthTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.clock = dt.datetime(2026, 2, 3, 17, tzinfo=TZ)
        self.provider = MarketData(home=self.home, cache_dir=self.home / 'factors')
        self.stocks = [dict(key=f'{i:06}', code=f'{i:06}.SZ', exchange='sz', name=f'股票{i}') for i in range(1, 4)]
        self.provider.catalog = lambda: {'stocks': self.stocks}
        self.group = {'id': 'industry:X1234', 'name': '标准行业', 'section': '行业', 'codes': ['000001', '000002', '000003']}
        self.provider.groups = lambda: {'groups': {'industry': [self.group]}, 'meta': {}}
        self.manager = IndicatorStats(self.provider, self.home / 'stats.sqlite', clock=lambda: self.clock)
        self.addCleanup(self.manager.close)
        self.days = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09', '2026-01-12']
        self.write(1, [1000, 1030, 1081, 1157, 1273, 1273])
        self.write(2, [1000, 970, 900, 800, 800], self.days[:5])

    def path(self, key, period='day'):
        path = self.home / 'vipdoc/sz' / ('lday' if period == 'day' else 'fzline') / f'sz{key:06}.{"day" if period == "day" else "lc5"}'
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def write(self, key, closes, dates=None):
        self.path(key).write_bytes(b''.join(daily(day, value, high=value + 40, low=value - 20)
                                           for day, value in zip(dates or self.days, closes)))

    def body(self, **extra):
        return {'consumer': 'industry-breadth', 'stock': '000001', 'period': 'day', 'adjust': 'none',
                'start': self.days[0] + ' 15:00', 'end': self.days[-1] + ' 15:00', **extra}

    def wait(self, job):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            job = self.manager.status(job['id'])
            if job['status'] not in ('queued', 'running'):
                self.assertEqual(job['status'], 'complete', job)
                return job
            time.sleep(.01)
        self.fail('industry task did not finish')

    def result(self, **extra):
        job = self.wait(self.manager.start(self.body(**extra)))
        return job, self.manager.query({'consumer': 'industry-breadth', 'version': job['version']})

    def seed_factors(self, values=None):
        values = values or {day: 1 for day in self.days}
        with self.manager._connect() as db:
            db.executemany('INSERT OR REPLACE INTO factors VALUES (?,?,?,?)',
                           [('000001.SZ', day, value, self.clock.isoformat()) for day, value in values.items()])
        db.close()

    def test_evening_expiry_invalidates_memory_and_disk_for_both_adjustments_but_not_plain(self):
        self.group['codes'] = ['000001']
        self.clock = self.clock.replace(hour=17, minute=59)
        self.seed_factors()
        old = {adjust: self.result(adjust=adjust)[0] for adjust in ('qfq', 'hfq', 'none')}
        with patch.object(self.provider, '_daily_rows', side_effect=AssertionError('cache rescanned prices')):
            for adjust in old:
                self.assertTrue(self.result(adjust=adjust)[0]['cacheHit'])
        self.clock = self.clock.replace(hour=18, minute=0)
        for adjust in ('qfq', 'hfq'):
            with self.assertRaises(StatsNotReady):
                self.manager.query({'version': old[adjust]['version']})
        self.assertEqual(self.result()[0]['id'], old['none']['id'])
        updated = {day: 2 if day == self.days[1] else 1 for day in self.days}
        with patch.object(self.provider, 'factors', return_value=(updated, {})) as fetch:
            restarted = IndicatorStats(self.provider, self.home / 'stats.sqlite', clock=lambda: self.clock)
            try:
                restored = restarted.start(self.body(adjust='hfq'))
                deadline = time.monotonic() + 10
                while restored['status'] in ('queued', 'running') and time.monotonic() < deadline:
                    time.sleep(.01)
                    restored = restarted.status(restored['id'])
                self.assertEqual(restored['status'], 'complete', restored)
                self.assertFalse(restored['cacheHit'])
                result = restarted.query({'version': restored['version']})
                self.assertEqual(result['series'][1]['change']['counts']['up'], [1, 1, 1, 1, 1])
                self.assertEqual(restarted.industry_breadth.snapshots[restored['id']]['factorRecheckAt'], '2026-02-04 18:00')
            finally:
                restarted.close()
            fresh, result = self.result(adjust='qfq')
            self.assertNotEqual(fresh['id'], old['qfq']['id'])
            self.assertFalse(fresh['cacheHit'])
            self.assertEqual(result['series'][1]['change']['counts']['up'], [1, 1, 1, 1, 1])
            fetch.assert_called_once()
            self.assertEqual(fetch.call_args.kwargs['as_of'].hour, 18)

    def test_shared_day_sync_invalidates_industry_without_changing_annual_files(self):
        self.group['codes'] = ['000001']
        self.provider.cache_dir.mkdir(parents=True)
        annual = self.provider.cache_dir / '000001.SZ-2026.json'
        annual.write_text(json.dumps({'code': '000001.SZ', 'source': 'Tushare',
                                     'factors': {day: 1 for day in self.days},
                                     'fetchedAt': self.clock.replace(hour=16).isoformat()}))
        job, before = self.result(adjust='qfq')
        unchanged = annual.read_bytes()
        day_dir = self.provider.cache_dir / 'days'
        day_dir.mkdir()
        for day in self.days:
            (day_dir / f'{day}.json').write_text(json.dumps({'source': 'Tushare', 'date': day,
                'fetchedAt': self.clock.isoformat(), 'factors': {'000001.SZ': 2 if day == self.days[1] else 1}}))
        # Ordinary market statistics apply these day snapshots to the shared SQLite table.
        entries = {'000001': {'source': 'test', 'dates': set(self.days)}}
        with self.manager._connect() as db:
            self.manager._sync_factors(db, job['id'], entries, {'000001': self.stocks[0]},
                                       {'adjust': 'qfq', 'codes': None}, self.clock)
        db.close()
        self.assertEqual(annual.read_bytes(), unchanged)
        with self.assertRaises(StatsNotReady): self.manager.query({'version': job['version']})
        fresh, result = self.result(adjust='qfq')
        self.assertFalse(fresh['cacheHit'])
        self.assertNotEqual(result['series'][1]['change']['counts'], before['series'][1]['change']['counts'])
        _, forced = self.result(adjust='qfq', refresh=True)
        self.assertEqual(result['series'], forced['series'])

    def test_sqlite_factor_fill_alone_invalidates_missing_samples_and_persistent_cache(self):
        self.group['codes'] = ['000001']
        self.seed_factors({day: 1 for day in self.days if day != self.days[1]})
        with patch.object(self.provider, 'factors', side_effect=DataError('缺失因子')):
            job, before = self.result(adjust='hfq')
        self.assertEqual(before['series'][1]['change']['eligible'], 0)
        self.seed_factors({self.days[1]: 1})
        with self.assertRaises(StatsNotReady): self.manager.query({'version': job['version']})
        restarted = IndicatorStats(self.provider, self.home / 'stats.sqlite', clock=lambda: self.clock)
        try:
            with patch.object(self.provider, '_daily_rows', wraps=self.provider._daily_rows) as read:
                restored = restarted.start(self.body(adjust='hfq'))
                deadline = time.monotonic() + 10
                while restored['status'] in ('queued', 'running') and time.monotonic() < deadline:
                    time.sleep(.01)
                    restored = restarted.status(restored['id'])
                self.assertEqual(restored['status'], 'complete', restored)
                self.assertFalse(restored['cacheHit'])
                self.assertGreater(read.call_count, 0)
            result = restarted.query({'version': restored['version']})
            self.assertEqual(result['series'][1]['change']['eligible'], 1)
        finally:
            restarted.close()

    def test_changed_day_file_invalidates_cache_even_before_database_import(self):
        self.group['codes'] = ['000001']
        self.seed_factors()
        job, _ = self.result(adjust='qfq')
        path = self.provider.cache_dir / 'days' / f'{self.days[1]}.json'
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps({'source': 'Tushare', 'date': self.days[1],
                                   'fetchedAt': self.clock.isoformat(), 'factors': {'000001.SZ': 2}}))
        with self.assertRaises(StatsNotReady): self.manager.query({'version': job['version']})
        self.assertFalse(self.result(adjust='qfq')[0]['cacheHit'])

    def test_factor_change_during_computation_is_not_published_as_a_valid_snapshot(self):
        self.group['codes'] = ['000001']
        self.seed_factors()
        def changed(*args):
            self.seed_factors({self.days[1]: 2})
            return stock_samples(*args)
        with patch('industry_breadth.stock_samples', side_effect=changed):
            job = self.manager.start(self.body(adjust='qfq'))
            deadline = time.monotonic() + 10
            while job['status'] in ('queued', 'running') and time.monotonic() < deadline:
                time.sleep(.01)
                job = self.manager.status(job['id'])
        self.assertEqual(job['status'], 'failed', job)
        self.assertIn('复权因子在统计期间更新', job['error'])
        with self.assertRaises(StatsNotReady): self.manager.query({'version': job['id']})

    def test_unrelated_invalid_old_and_future_prices_preserve_daily_and_minute_samples(self):
        old = daily('2020-01-02', 1000, high=900)
        self.path(1).write_bytes(old + self.path(1).read_bytes() + daily('2026-01-13', 1000, high=900))
        _, result = self.result(start='2026-01-06 15:00', end='2026-01-09 15:00')
        self.assertEqual(result['series'][0]['change']['eligible'], 2)
        self.assertEqual(result['coverage']['success'], 2)
        for period in ('5', '15', '30', '60', '120'):
            self.path(1, period).write_bytes(b''.join(
                minute(dt.date(2026, 1, 6), slot, prices=(10.3, 10.3, 10.3, 10.3))
                for start in (570, 780) for slot in range(start + 5, start + 121, 5)))
            _, result = self.result(period=period, start='2026-01-06 09:35', end='2026-01-06 15:00')
            self.assertEqual(result['series'][0]['change']['eligible'], 1, period)
            self.assertEqual(result['series'][0]['change']['counts']['up'][0], 1, period)

    def test_required_invalid_baseline_is_still_excluded(self):
        self.path(1).write_bytes(daily(self.days[0], 1000, high=900) + self.path(1).read_bytes()[32:])
        _, result = self.result(start='2026-01-06 15:00')
        self.assertEqual(result['series'][0]['change']['eligible'], 1)
        self.assertEqual(result['coverage']['success'], 1)
        self.assertTrue(any(issue['key'] == '000001' for issue in result['coverage']['issues']))

    def test_week_month_read_period_start_and_previous_close_across_year_boundary(self):
        self.group['codes'] = ['000001']
        self.path(1).write_bytes(daily('2020-01-02', 1000, high=900) + daily('2025-12-26', 1000)
                                + daily('2025-12-31', 1020) + daily('2026-01-02', 1030)
                                + daily('2026-01-06', 1100))
        _, week = self.result(period='week', start='2026-01-02 15:00', end='2026-01-02 15:00')
        self.assertEqual(week['series'][0]['change']['counts']['up'], [1, 0, 0, 0, 0])
        self.assertEqual(week['series'][0]['change']['eligible'], 1)
        _, month = self.result(period='month', start='2026-01-06 15:00', end='2026-01-06 15:00')
        self.assertEqual(month['series'][0]['change']['counts']['up'], [1, 1, 1, 1, 0])
        self.assertEqual(month['series'][0]['amplitude']['counts']['amplitude'], [1, 1, 1, 1, 1])

    def test_current_members_strict_thresholds_suspension_and_persistent_cache(self):
        job, result = self.result()
        self.assertEqual(result['memberTotal'], 3)
        self.assertEqual(result['industry']['name'], '标准行业')
        self.assertEqual(result['series'][0]['change']['eligible'], 0)
        second = result['series'][1]['change']
        self.assertEqual(second['eligible'], 2)
        self.assertEqual(second['counts']['up'], [1, 0, 0, 0, 0])
        self.assertEqual(second['counts']['down'], [1, 0, 0, 0, 0])
        last = result['series'][-1]['change']
        self.assertEqual((last['eligible'], last['missing']), (1, 2))
        self.assertEqual(last['rates']['up'], [0, 0, 0, 0, 0])
        with patch.object(self.provider, '_daily_rows', side_effect=AssertionError('cache rescanned prices')):
            again, _ = self.result()
            self.assertTrue(again['cacheHit'])
            restarted = IndicatorStats(self.provider, self.home / 'stats.sqlite', clock=lambda: self.clock)
            try:
                restored = restarted.start(self.body())
                self.assertEqual(restored['status'], 'complete')
                self.assertTrue(restored['cacheHit'])
                self.assertEqual(restarted.query({'version': restored['version']})['series'], result['series'])
            finally:
                restarted.close()
        self.assertEqual(again['id'], job['id'])

    def test_partial_factors_keep_other_dates_and_cache_invalidates_on_factors_members_prices_and_range(self):
        self.provider.cache_dir.mkdir(parents=True)
        factor_path = self.provider.cache_dir / '000001.SZ-2026.json'
        factors = {day: 1 for day in self.days if day != self.days[2]}
        factor_path.write_text(json.dumps({'code': '000001.SZ', 'source': 'Tushare', 'factors': factors, 'fetchedAt': self.clock.isoformat()}))
        with patch.object(self.provider, 'factors', side_effect=DataError('部分因子缺失')):
            job, result = self.result(adjust='qfq')
        self.assertEqual(result['series'][1]['change']['eligible'], 1)
        self.assertEqual(result['series'][2]['change']['eligible'], 0)
        self.assertEqual(result['series'][3]['change']['eligible'], 0)
        self.assertEqual(result['series'][4]['change']['eligible'], 1)
        factors[self.days[2]] = 1
        factor_path.write_text(json.dumps({'code': '000001.SZ', 'source': 'Tushare', 'factors': factors, 'fetchedAt': self.clock.isoformat()}))
        with self.assertRaises(StatsNotReady): self.manager.query({'version': job['version']})
        with patch.object(self.provider, 'factors', side_effect=DataError('缺失')):
            updated, _ = self.result(adjust='qfq')
        self.assertNotEqual(job['id'], updated['id'])
        plain, _ = self.result()
        self.group['codes'] = ['000001']
        with self.assertRaises(StatsNotReady): self.manager.query({'version': plain['version']})
        smaller, result = self.result()
        self.assertEqual(result['memberTotal'], 1)
        self.write(1, [1000, 1030, 1081, 1157, 1273, 1400])
        with self.assertRaises(StatsNotReady): self.manager.query({'version': smaller['version']})
        different, _ = self.result(start=self.days[1] + ' 15:00')
        self.assertNotEqual(different['id'], smaller['id'])

    def test_week_month_history_and_minute_periods_use_shared_baselines(self):
        for period in ('week', 'month'):
            _, result = self.result(period=period)
            self.assertGreaterEqual(len(result['series']), 1)
            self.assertEqual(result['period'], period)
        for period in ('5', '15', '30', '60', '120'):
            blob = b''.join(minute(dt.date(2026, 1, 6), hour * 60 + minute_value, prices=(10.3, 10.3, 10.3, 10.3)) for hour in (9, 10, 11, 13, 14, 15)
                            for minute_value in range(0, 60, 5) if (9 * 60 + 35 <= hour * 60 + minute_value <= 11 * 60 + 30
                                                               or 13 * 60 + 5 <= hour * 60 + minute_value <= 15 * 60))
            self.path(1, period).write_bytes(blob)
            _, result = self.result(period=period, start='2026-01-06 09:35', end='2026-01-06 15:00')
            self.assertEqual(result['series'][0]['change']['eligible'], 1)
            self.assertEqual(result['series'][0]['change']['counts']['up'][1], 0, 'exactly 3% is excluded')

    def test_independent_denominators_missing_baselines_and_validation(self):
        rows = [['2026-01-06', '15:00', 10, None, 9, 10.3, 100]]
        samples = stock_samples(rows, {'2026-01-06': {'date': '2026-01-05', 'close': 10}}, {}, 'day', 'none')
        self.assertEqual(samples[0]['change'], 3)
        self.assertIsNone(samples[0]['amplitude'])
        samples = stock_samples(rows, {}, {}, 'day', 'none')
        self.assertIsNone(samples[0]['change'])
        for invalid in ({'start': 'bad'}, {'end': '2030-01-01 15:00'}, {'period': '7'}, {'adjust': 'bad'}, {'stock': []}):
            with self.assertRaises(DataError): self.manager.start(self.body(**invalid))
        self.assertEqual(resolve_standard_industry([self.group], '000001'), self.group)
        self.group['id'] = 'industry:unknown'
        with self.assertRaisesRegex(DataError, '未分类'): self.manager.start(self.body())

    def test_adjustments_use_required_factors_and_aggregate_denominators_independently(self):
        rows = [['2026-01-06', '15:00', 10, 12, 8, 10, 100]]
        previous = {'2026-01-06': {'date': '2026-01-05', 'close': 10}}
        for adjustment in ('qfq', 'hfq'):
            sample = stock_samples(rows, previous, {'2026-01-05': 1, '2026-01-06': 2}, 'day', adjustment)[0]
            self.assertEqual(sample['change'], 100)
            self.assertEqual(sample['amplitude'], 80)
            missing = stock_samples(rows, previous, {'2026-01-06': 2}, 'day', adjustment)[0]
            self.assertIsNone(missing['change']); self.assertIsNone(missing['amplitude'])
        samples = [
            [{'point': '2026-01-06 15:00', 'at': '2026-01-06 15:00', 'change': 5, 'amplitude': None}],
            [{'point': '2026-01-06 15:00', 'at': '2026-01-06 15:00', 'change': None, 'amplitude': 7}]
        ]
        with patch('industry_breadth.stock_samples', side_effect=samples):
            _, result = self.result()
        point = result['series'][0]
        self.assertEqual(point['change']['eligible'], 1)
        self.assertEqual(point['amplitude']['eligible'], 1)
        self.assertEqual(point['change']['rates']['up'], [100, 100, 0, 0, 0])
        self.assertEqual(point['amplitude']['rates']['amplitude'], [100, 100, 100, 0, 0])
        self.assertEqual(point['change']['missing'], 2)
