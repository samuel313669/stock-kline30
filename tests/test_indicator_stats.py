import _bootstrap  # noqa: F401
import datetime as dt
from contextlib import closing
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import shutil
import sqlite3
import tempfile
import threading
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from unittest.mock import Mock, patch

from indicator_stats import IndicatorStats, unpacked
from factor_policy import updated_today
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
        self.clock = dt.datetime(2026, 2, 3, 18, tzinfo=TZ)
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

    def test_polyphonic_legacy_search_and_new_metadata_preserve_cached_calculations(self):
        from search_utils import pinyin_search_sources
        self.stocks[0]['name'] = '长鑫科技'
        job = self.build()
        summary = self.query(job)
        for query in ('cxkj', 'zxkj', 'changxinkeji', 'zhangxinkeji'):
            payload = {'version': job['version'], 'metric': 'sma', 'state': 'bull', 'search': query}
            for export in (False, True):
                result = self.manager.stocks(payload, export=export)
                self.assertEqual([row['key'] for row in result['stocks']], ['000001'])
            csv = self.manager.export({'type': 'indicator-stocks', 'query': payload}).decode('utf-8-sig')
            self.assertIn('长鑫科技', csv)
            self.assertNotIn('股票2', csv)
        for stock in self.stocks:
            stock['searchPinyin'] = pinyin_search_sources(stock['name'])
        self.assertEqual(self.query(job), summary)
        self.assertEqual(self.build()['version'], job['version'])
        # The same pre-metadata snapshot remains valid after process restart.
        restarted = IndicatorStats(self.provider, self.manager.path, clock=lambda: self.clock)
        self.addCleanup(restarted.close)
        restored = restarted.start({'period': 'day', 'adjust': 'none', 'lookbacks': [3], 'parameters': self.params})
        self.assertEqual(restored['status'], 'complete')
        self.assertEqual(restored['version'], job['version'])
        self.assertEqual(restarted.query({'version': restored['version']}), summary)

    def test_price_sources_isolate_full_subset_and_restart_caches_and_label_exports(self):
        self.file(1).write_bytes(b''.join(
            daily(day, 1000 + i * 50, opening=1600 - i * 50, high=1700, low=900)
            for i, day in enumerate(self.days)))
        original = self.build(codes=['000001'])
        sources = {'default': 'open', 'overrides': {'regression': {'price2': 'close'}}}
        selected = self.build(codes=['000001'], metricIds=['sma', 'record:3'],
                              parameters={**self.params, 'priceSources': sources})
        self.assertNotEqual(original['id'], selected['id'])
        self.assertEqual(selected['cached'], 0, 'a subset must not reuse full results from another price source')
        before = next(row for row in self.query(original)['summary'] if row['id'] == 'sma')
        after = next(row for row in self.query(selected)['summary'] if row['id'] == 'sma')
        self.assertEqual(before['counts']['bull'], 1)
        self.assertEqual(after['counts']['bear'], 1)
        self.assertEqual(self.query(selected)['priceSources'], sources)
        self.assertIn('开盘价', after['name'])
        exported = self.manager.export({'type': 'indicator-summary', 'query': {'version': selected['version']}})
        self.assertIn('开盘价', exported.decode('utf-8-sig'))
        self.manager.close()
        self.manager = IndicatorStats(self.provider, self.home / 'breadth.sqlite', clock=lambda: self.clock)
        self.addCleanup(self.manager.close)
        with patch.object(self.manager, '_prepare', side_effect=AssertionError('restart rebuilt configured prices')):
            restored = self.build(codes=['000001'], metricIds=['sma', 'record:3'],
                                  parameters={**self.params, 'priceSources': sources})
        self.assertTrue(restored['cacheHit'])
        self.assertEqual(next(row for row in self.query(restored)['summary'] if row['id'] == 'sma')['counts']['bear'], 1)

    def test_price_source_validation_reports_chinese_errors(self):
        for sources in (None, [], {'default': 'bad'}, {'overrides': {'sma': {'wrong': 'close'}}},
                        {'overrides': {'kdj': {'high': 'bad'}}}, {'period': {'day': 'close'}}):
            with self.subTest(sources=sources), self.assertRaisesRegex(DataError, '价格|来源'):
                self.manager.start({'period': 'day', 'adjust': 'none', 'parameters': {**self.params, 'priceSources': sources}})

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

    def test_daily_breadth_excludes_missing_dates_and_first_closes_and_caches_queries(self):
        job = self.build(metricIds=['record:3', 'sma'], consumer='chart-markers')
        self.assertNotIn('dailyBreadth', self.query(job))
        with patch('indicator_stats.unpacked', wraps=unpacked) as decode:
            result = self.query(job, dailyBreadth=True, days=0)
            self.assertEqual(decode.call_count, 0, 'the first full-scope query should use prepared daily counts')
        daily = result['dailyBreadth']
        self.assertEqual((daily[0]['eligible'], daily[0]['upRate'], daily[0]['downRate']), (0, None, None))
        self.assertEqual((daily[1]['eligible'], daily[1]['up'], daily[1]['down'], daily[1]['flat']), (2, 1, 1, 0))
        self.assertEqual((daily[1]['upRate'], daily[1]['downRate'], daily[1]['scopeTotal']), (50, 50, 3))
        self.assertEqual((daily[-1]['eligible'], daily[-1]['upRate'], daily[-1]['downRate'], daily[-1]['unavailable']), (1, 100, 0, 2))
        with patch('indicator_stats.unpacked', wraps=unpacked) as decode:
            self.assertEqual(self.query(job, dailyBreadth=True, days=0)['dailyBreadth'], daily)
            self.assertEqual(decode.call_count, 0, 'repeat daily queries should not unpack every stock again')
        self.write(1, [1000] * 6)
        with self.assertRaises(StatsNotReady):
            self.query(job, dailyBreadth=True)

    def test_daily_price_thresholds_are_strict_and_use_independent_valid_samples(self):
        self.file(1).write_bytes(b''.join(daily(day, close, high=high, low=low) for day, close, high, low in [
            (self.days[0], 1000, 1000, 1000), (self.days[1], 1050, 1050, 980),
            (self.days[2], 1113, 1134, 1050), (self.days[3], 1000, 1100, 900)]))
        self.file(2).write_bytes(b''.join(daily(day, close, high=high, low=low) for day, close, high, low in [
            (self.days[0], 1000, 1000, 1000), (self.days[1], 950, 1020, 950),
            (self.days[2], 893, 960, 880)]))
        job = self.build(metricIds=['record:3', 'sma'])
        self.assertNotIn('dailyThresholdStats', self.query(job))
        with patch('indicator_stats.unpacked', wraps=unpacked) as decode:
            result = self.query(job, dailyThresholds={'change': 5, 'amplitude': 7}, days=0)
            self.assertEqual(decode.call_count, 0)
        rows = result['dailyThresholdStats']
        self.assertEqual(result['dailyThresholds'], {'change': 5, 'amplitude': 7})
        self.assertEqual(rows[0]['change']['eligible'], 0)
        self.assertIsNone(rows[0]['amplitude']['rates']['above'])
        self.assertEqual(rows[1]['change']['counts'], {'up': 0, 'down': 0}, 'exactly ±5% is not above 5%')
        self.assertEqual(rows[1]['amplitude']['counts'], {'above': 0}, 'exactly 7% is not above 7%')
        self.assertEqual(rows[2]['change']['counts'], {'up': 1, 'down': 1})
        self.assertEqual(rows[2]['change']['rates'], {'up': 50, 'down': 50})
        self.assertEqual(rows[2]['amplitude']['rates']['above'], 100)
        self.assertEqual(rows[3]['change']['unavailable'], 2)
        with patch.object(self.manager, '_exchange', side_effect=AssertionError('threshold edits recalculated formulas')):
            lowered = self.query(job, dailyThresholds={'change': 4.5, 'amplitude': 6.5}, days=0)['dailyThresholdStats']
            self.assertEqual(lowered[1]['change']['counts'], {'up': 1, 'down': 1})
            self.assertEqual(lowered[1]['amplitude']['counts']['above'], 2)
        self.manager.close()
        self.manager = IndicatorStats(self.provider, self.home / 'breadth.sqlite', clock=lambda: self.clock)
        self.addCleanup(self.manager.close)
        with patch.object(self.manager, '_prepare', side_effect=AssertionError('restart rebuilt candles')):
            restored = self.build(metricIds=['record:3', 'sma'])
        self.assertTrue(restored['cacheHit'])
        self.assertEqual(self.query(restored, dailyThresholds={'change': 5, 'amplitude': 7}, days=0)['dailyThresholdStats'], rows)

    def test_daily_threshold_validation_scope_and_period_dates(self):
        job = self.build()
        for value in (None, [], {}, {'change': True, 'amplitude': 7}, {'change': -1, 'amplitude': 7},
                      {'change': float('inf'), 'amplitude': 7}, {'change': 5, 'amplitude': float('nan')},
                      {'change': '5', 'amplitude': 7}, {'change': 5, 'amplitude': 7, 'extra': 1}):
            with self.subTest(value=value), self.assertRaisesRegex(DataError, '阈值'):
                self.query(job, dailyThresholds=value)
        thresholds = {'change': 0, 'amplitude': 0}
        self.assertEqual(self.query(job, dailyThresholds=thresholds, codes=[])['dailyThresholdStats'], [])
        scoped = self.query(job, dailyThresholds=thresholds, codes=['000001'], start=self.days[1], end=self.days[3])['dailyThresholdStats']
        self.assertEqual([row['date'] for row in scoped], self.days[1:4])
        self.assertTrue(all(row['change']['eligible'] == row['scopeTotal'] == 1 for row in scoped))
        with patch('indicator_stats.unpacked', wraps=unpacked) as decode:
            self.query(job, dailyThresholds={'change': 1000, 'amplitude': 1000}, codes=['000001'])
            self.assertEqual(decode.call_count, 0, 'a threshold edit reuses the cached scope distribution')
        for period in ('week', 'month'):
            grouped = self.build(period=period, at=self.days[3] + ' 15:00', codes=['000001'])
            rows = self.query(grouped, dailyThresholds=thresholds, days=0)['dailyThresholdStats']
            self.assertEqual([row['date'] for row in rows], self.days[:4])

    def test_daily_price_samples_use_adjusted_prices_and_reset_after_missing_factors(self):
        raw = {'bars': [[self.days[0], '15:00', 20, 21, 19, 20, 1],
                        [self.days[1], '15:00', 10, 10.5, 9.5, 10, 1],
                        [self.days[2], '15:00', 10, 11, 9, 10, 1],
                        [self.days[3], '15:00', 10, 11, 9, 10, 1]]}
        factors = {self.days[0]: 1, self.days[1]: 2, self.days[3]: 2}
        adjusted = self.manager._daily_prices(raw, factors, 'qfq', 'day')
        self.assertEqual(adjusted[1][1:], [0, 10])
        self.assertEqual(adjusted[2][1:], [None, None])
        self.assertEqual(adjusted[3][1:], [None, None])
        self.assertEqual(self.manager._daily_prices(raw, {}, 'none', 'day')[1][1:], [-50, 5])
        self.assertEqual(self.manager._daily_prices(raw, factors, 'hfq', 'day'), adjusted)

    def test_minute_amplitude_uses_the_full_day_and_excludes_missing_slots(self):
        slots = [*range(575, 691, 5), *range(785, 901, 5)]
        records = []
        for index, day in enumerate(self.days[:3]):
            for slot in slots:
                if index == 2 and slot == 575:
                    continue
                high, low = (12, 9) if index == 1 and slot == 575 else (10.1, 9.9)
                records.append(minute(dt.date.fromisoformat(day), slot, (10, high, low, 10), 100))
        self.file(1, True).write_bytes(b''.join(records))
        for period in ('5', '15', '30', '60', '120'):
            with self.subTest(period=period):
                job = self.build(period=period, codes=['000001'])
                rows = self.query(job, dailyThresholds={'change': 5, 'amplitude': 7}, days=0)['dailyThresholdStats']
                self.assertEqual(rows[1]['amplitude']['rates']['above'], 100, 'the opening high is included')
                self.assertEqual(rows[2]['change']['eligible'], 1)
                self.assertEqual(rows[2]['amplitude']['eligible'], 0)
                self.assertIsNone(rows[2]['amplitude']['rates']['above'])
        before_close = self.build(period='30', codes=['000001'], at=self.days[2] + ' 14:00')
        rows = self.query(before_close, dailyThresholds={'change': 5, 'amplitude': 7}, days=0)['dailyThresholdStats']
        self.assertEqual([row['date'] for row in rows], self.days[:2])

    def test_legacy_price_samples_and_snapshots_upgrade_without_recomputing_formulas(self):
        from indicator_stats import packed
        job = self.build(metricIds=['record:3', 'sma'])
        expected = self.query(job, dailyThresholds={'change': 5, 'amplitude': 7}, days=0)['dailyThresholdStats']
        with closing(self.manager._connect()) as db, db:
            for identity, payload in db.execute('SELECT id,payload FROM results').fetchall():
                result = unpacked(payload)
                result.pop('dailyPriceVersion'); result.pop('dailyPrices')
                db.execute('UPDATE results SET payload=? WHERE id=?', (packed(result), identity))
            for identity, payload in db.execute('SELECT identity,payload FROM completed_snapshots').fetchall():
                result = unpacked(payload)
                result['snapshot'].pop('dailyPriceVersion'); result['snapshot'].pop('dailyPriceSamples')
                db.execute('UPDATE completed_snapshots SET payload=? WHERE identity=?', (packed(result), identity))
        self.manager.close()
        self.manager = IndicatorStats(self.provider, self.home / 'breadth.sqlite', clock=lambda: self.clock)
        self.addCleanup(self.manager.close)
        with patch.object(self.manager, '_exchange', side_effect=AssertionError('legacy formulas were recalculated')):
            upgraded = self.build(metricIds=['record:3', 'sma'])
        self.assertNotEqual(upgraded['id'], job['id'])
        self.assertEqual(upgraded['cached'], 2)
        self.assertEqual(self.query(upgraded, dailyThresholds={'change': 5, 'amplitude': 7}, days=0)['dailyThresholdStats'], expected)

    def test_daily_breadth_respects_scope_and_trend_range_and_rejects_invalid_switches(self):
        job = self.build()
        scoped = self.query(job, dailyBreadth=True, codes=['000001'], start=self.days[1], end=self.days[3])['dailyBreadth']
        self.assertEqual([row['date'] for row in scoped], self.days[1:4])
        self.assertTrue(all(row['eligible'] == row['scopeTotal'] == 1 and row['upRate'] == 100 for row in scoped))
        self.assertEqual(self.query(job, dailyBreadth=True, codes=[])['dailyBreadth'], [])
        for switch in (1, 'true', None, []):
            with self.subTest(switch=switch), self.assertRaisesRegex(DataError, '布尔'):
                self.query(job, dailyBreadth=switch)

    def test_daily_breadth_uses_adjusted_closes_and_never_counts_missing_factors(self):
        self.write(1, [2000, 1000, 1000, 1000, 1000, 1000])
        self.manager.factor_fetcher = lambda day: {self.stocks[0]['code']: 1. if day == self.days[0] else 2.}
        adjusted = self.build(adjust='qfq')
        daily = self.query(adjusted, dailyBreadth=True)['dailyBreadth']
        self.assertEqual((daily[1]['eligible'], daily[1]['up'], daily[1]['down'], daily[1]['flat']), (1, 0, 0, 1))
        self.assertEqual((daily[1]['upRate'], daily[1]['downRate'], daily[1]['unavailable']), (0, 0, 2))
        self.assertTrue(any('复权因子' in row['reason'] for row in self.query(adjusted)['coverage']['issues']))
        raw = self.build(adjust='none', codes=['000001'])
        daily = self.query(raw, dailyBreadth=True)['dailyBreadth']
        self.assertEqual((daily[1]['down'], daily[1]['downRate']), (1, 100))

    def test_week_month_daily_breadth_retains_every_day_in_the_period_and_obeys_cutoff(self):
        for period in ('week', 'month'):
            with self.subTest(period=period):
                job = self.build(period=period, codes=['000001'], at=self.days[3] + ' 15:00')
                result = self.query(job, dailyBreadth=True, days=0)
                self.assertEqual([row['date'] for row in result['dailyBreadth']], self.days[:4])
                self.assertEqual(result['at'], self.days[3] + ' 15:00')
                self.assertEqual(result['dailyBreadth'][-1]['upRate'], 100)

    def test_minute_daily_breadth_requires_closed_days_and_does_not_replace_close_with_intraday_prices(self):
        slots = [*range(575, 691, 5), *range(785, 901, 5)]
        self.file(1, True).write_bytes(b''.join(minute(dt.date.fromisoformat(day), slot, (close, close + 1, close - 1, close), 100)
                                              for day, close in zip(self.days, [10, 11, 12, 13, 14, 15]) for slot in slots))
        for period in ('5', '15', '30', '60', '120'):
            with self.subTest(period=period):
                job = self.build(period=period, codes=['000001'], at=self.days[-1] + ' 14:00')
                daily = self.query(job, dailyBreadth=True, days=0)['dailyBreadth']
                self.assertEqual([row['date'] for row in daily], self.days[:-1])
                self.assertEqual(daily[0]['eligible'], 0)
                self.assertTrue(all(row['upRate'] == 100 for row in daily[1:]))
                closed = self.build(period=period, codes=['000001'], at=self.days[-1] + ' 15:00')
                self.assertEqual(self.query(closed, dailyBreadth=True)['dailyBreadth'][-1]['date'], self.days[-1])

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

    def test_cached_markers_skip_candle_preparation_and_reuse_daily_states_after_restart(self):
        first = self.build(metricIds=['record:3', 'sma'], consumer='chart-markers')
        daily = self.query(first, dailyBreadth=True, days=0)['dailyBreadth']
        self.manager.close()
        self.manager = IndicatorStats(self.provider, self.home / 'breadth.sqlite', clock=lambda: self.clock)
        self.addCleanup(self.manager.close)
        # Parameter validation launches its own short-lived Node process.
        self.manager._describe(self.params, 'day', [3])
        with patch.object(self.manager, '_raw', side_effect=AssertionError('cached market snapshot was rebuilt')), \
                patch.object(self.manager, '_prepare', side_effect=AssertionError('cached candles were rebuilt')), \
                patch.object(self.manager, '_daily_states', side_effect=AssertionError('cached daily states were recomputed')), \
                patch.object(self.manager, '_launch', side_effect=AssertionError('cached formulas launched Node')):
            refreshed = self.build(metricIds=['record:3', 'sma'], consumer='chart-markers')
        self.assertEqual(refreshed['id'], first['id'])
        self.assertTrue(refreshed['cacheHit'])
        self.assertEqual(refreshed['cached'], 2)
        self.assertEqual(self.query(refreshed, dailyBreadth=True, days=0)['dailyBreadth'], daily)

    def test_marker_snapshot_cache_retains_all_chart_periods_and_survives_restart(self):
        slots = [*range(575, 691, 5), *range(785, 901, 5)]
        self.file(1, True).write_bytes(b''.join(minute(dt.date.fromisoformat(day), slot, (10, 11, 9, 10.5), 100)
                                              for day in self.days for slot in slots))
        options = {'codes': ['000001'], 'metricIds': ['record:3', 'sma'], 'consumer': 'chart-markers'}
        original = {period: self.build(period=period, **options) for period in ('day', '5', '15', '30', '60', '120', 'week', 'month')}
        expected = self.query(original['month'], metricIds=options['metricIds'], dailyBreadth=True, days=0)
        self.manager.close()
        self.manager = IndicatorStats(self.provider, self.home / 'breadth.sqlite', clock=lambda: self.clock)
        self.addCleanup(self.manager.close)
        for period, first in original.items():
            self.manager._describe(self.params, period, [3])
            with patch.object(self.manager, '_raw', side_effect=AssertionError('cached period was rebuilt')):
                restored = self.build(period=period, **options)
            self.assertEqual(restored['id'], first['id'])
            self.assertTrue(restored['cacheHit'])
            self.assertEqual(restored['cached'], 1)
        self.assertEqual(self.query(restored, metricIds=options['metricIds'], dailyBreadth=True, days=0), expected)

    def test_persisted_snapshot_invalidates_changed_prices_and_keeps_other_configurations(self):
        options = {'metricIds': ['record:3', 'sma'], 'consumer': 'chart-markers'}
        first = self.build(**options)
        weekly = self.build(period='week', **options)
        self.manager.close()
        self.manager = IndicatorStats(self.provider, self.home / 'breadth.sqlite', clock=lambda: self.clock)
        self.addCleanup(self.manager.close)
        refreshed = self.build(refresh=True, **options)
        self.assertNotEqual(refreshed['id'], first['id'])
        self.assertEqual(refreshed['cached'], 2)
        self.assertEqual(self.build(period='week', **options)['id'], weekly['id'])
        self.write(1, [1000, 1100, 1200, 1300, 1400, 1600])
        self.manager.close()
        self.manager = IndicatorStats(self.provider, self.home / 'breadth.sqlite', clock=lambda: self.clock)
        self.addCleanup(self.manager.close)
        updated = self.build(**options)
        self.assertNotEqual(updated['id'], refreshed['id'])
        self.assertEqual(updated['cached'], 1)
        self.assertNotEqual(self.build(period='week', **options)['id'], weekly['id'])

    def test_existing_results_without_daily_states_are_upgraded_without_recomputing_formulas(self):
        job = self.build(metricIds=['record:3', 'sma'])
        expected = self.query(job, dailyBreadth=True, days=0)['dailyBreadth']
        with closing(self.manager._connect()) as db, db:
            from indicator_stats import packed
            for identity, payload in db.execute('SELECT id,payload FROM results').fetchall():
                result = unpacked(payload)
                result.pop('daily')
                db.execute('UPDATE results SET payload=? WHERE id=?', (packed(result), identity))
        with patch.object(self.manager, '_exchange', side_effect=AssertionError('existing formulas were recalculated')):
            upgraded = self.build(metricIds=['record:3', 'sma'], refresh=True)
        self.assertEqual(upgraded['cached'], 2)
        self.assertEqual(self.query(upgraded, dailyBreadth=True, days=0)['dailyBreadth'], expected)

    def test_marker_metrics_compute_only_requested_formulas_and_match_full_statistics(self):
        ids = ['record:3', 'sma']
        with patch.object(self.manager, '_exchange', wraps=self.manager._exchange) as exchange:
            marker = self.build(metricIds=ids, consumer='chart-markers')
        self.assertEqual(exchange.call_count, 2)
        for call in exchange.call_args_list:
            self.assertEqual(set(call.args[1]['metricIds']), set(ids))
        batched = self.query(marker, metric='record:3', metricIds=ids, days=0)
        self.assertEqual({row['id'] for row in marker['metrics']}, set(ids))
        full = self.build()
        for metric in ids:
            expected = self.query(full, metric=metric, days=0)
            self.assertEqual([row for row in batched['series'] if row['id'] == metric], expected['series'])
            self.assertEqual(batched['coverage'], expected['coverage'])
        with self.assertRaises(DataError):
            self.query(marker, metric='macd')

    def test_markers_reuse_full_result_cache_and_metric_selection_is_canonical(self):
        full = self.build()
        with patch.object(self.manager, '_exchange', wraps=self.manager._exchange) as exchange:
            marker = self.build(metricIds=['sma', 'record:3'], consumer='chart-markers')
        self.assertEqual(marker['cached'], 2)
        self.assertEqual(exchange.call_count, 0)
        same = self.build(metricIds=['record:3', 'sma'], consumer='chart-markers')
        self.assertEqual(marker['id'], same['id'])
        changed = self.build(metricIds=['record:3', 'macd'], consumer='chart-markers')
        self.assertNotEqual(changed['id'], marker['id'])
        self.assertEqual(changed['cached'], 2)
        self.assertGreater(len(full['metrics']), len(changed['metrics']))
        with closing(self.manager._connect()) as db:
            from indicator_stats import unpacked
            entry = self.manager.snapshots[marker['id']]['entries']['000001']
            stored = unpacked(db.execute('SELECT payload FROM results WHERE id=?', (entry['result'],)).fetchone()[0])
        self.assertEqual(set(stored['states']), {'sma', 'record:3'})

    def test_selected_metrics_reject_invalid_lists_for_jobs_and_queries(self):
        job = self.build()
        for value in (None, [], 'sma', [True], ['missing'], ['sma', 'record:20']):
            with self.subTest(value=value):
                with self.assertRaisesRegex(DataError, '指标列表'):
                    self.build(metricIds=value)
                with self.assertRaisesRegex(DataError, '指标列表'):
                    self.query(job, metricIds=value)

    def test_batched_trends_validate_source_twice_instead_of_once_per_metric(self):
        job = self.build()
        with patch.object(self.manager, '_assert_current', wraps=self.manager._assert_current) as validate:
            result = self.query(job, metricIds=['record:3', 'sma'], days=0)
        self.assertEqual(validate.call_count, 2)
        for metric in ('record:3', 'sma'):
            self.assertEqual([row for row in result['series'] if row['id'] == metric], self.query(job, metric=metric, days=0)['series'])

    def test_daily_raw_cache_survives_restart_and_invalidates_when_prices_change(self):
        first = self.build(codes=['000001'], metricIds=['record:3', 'sma'])
        with patch.object(self.provider, '_daily_rows', wraps=self.provider._daily_rows) as read:
            self.build(codes=['000001'], metricIds=['record:3', 'sma'], refresh=True)
        self.assertEqual(read.call_count, 0)
        self.manager.close()
        self.manager = IndicatorStats(self.provider, self.home / 'breadth.sqlite', clock=lambda: self.clock)
        self.addCleanup(self.manager.close)
        with patch.object(self.provider, '_daily_rows', wraps=self.provider._daily_rows) as read:
            restarted = self.build(codes=['000001'], metricIds=['record:3', 'sma'])
        self.assertEqual(read.call_count, 0)
        self.assertEqual(restarted['cached'], 1)
        self.assertEqual(first['dataEnd'], restarted['dataEnd'])
        self.write(1, [1000, 1100, 1200, 1300, 1400, 1600])
        with patch.object(self.provider, '_daily_rows', wraps=self.provider._daily_rows) as read:
            updated = self.build(codes=['000001'], metricIds=['record:3', 'sma'])
        self.assertEqual(read.call_count, 1)
        self.assertEqual(updated['cached'], 0)

    def test_minute_raw_cache_preserves_partial_coverage_and_refreshes_at_next_record(self):
        self.file(1, True).write_bytes(b''.join(minute(dt.date.fromisoformat(self.days[-1]), slot, (10, 11, 9, 10.5), 100)
                                              for slot in range(575, 691, 5)))
        self.clock = dt.datetime(2026, 1, 12, 10, 5, tzinfo=TZ)
        first = self.build(codes=['000001'], period='30', metricIds=['record:3', 'sma'])
        self.clock = self.clock.replace(minute=6)
        import indicator_stats
        with patch('indicator_stats.read_minute_bars', wraps=indicator_stats.read_minute_bars) as read:
            repeated = self.build(codes=['000001'], period='30', metricIds=['record:3', 'sma'], refresh=True)
        self.assertEqual(read.call_count, 0)
        self.assertEqual(self.query(repeated)['coverage']['incompleteBars'], 1)
        self.assertEqual(self.manager.snapshots[repeated['id']]['recheckAt'], '2026-01-12 10:10')
        self.clock = self.clock.replace(minute=30)
        self.manager.close()
        self.manager = IndicatorStats(self.provider, self.home / 'breadth.sqlite', clock=lambda: self.clock)
        self.addCleanup(self.manager.close)
        with patch('indicator_stats.read_minute_bars', wraps=indicator_stats.read_minute_bars) as read:
            updated = self.build(codes=['000001'], period='30', metricIds=['record:3', 'sma'])
        self.assertEqual(read.call_count, 1)
        self.assertNotEqual(first['dataEnd'], updated['dataEnd'])
        self.assertEqual(self.query(updated)['coverage']['incompleteBars'], 0)

    def test_raw_cache_does_not_use_future_prices_for_earlier_historical_cutoffs(self):
        for period in ('day', 'week', 'month', '30'):
            with self.subTest(period=period):
                if period == '30':
                    self.file(1, True).write_bytes(b''.join(minute(dt.date.fromisoformat(day), slot, (10, 11, 9, 10.5), 100)
                                                          for day in self.days for slot in range(575, 691, 5)))
                latest = self.build(codes=['000001'], period=period, at='2026-01-12 15:00')
                earlier = self.build(codes=['000001'], period=period, at='2026-01-07 15:00')
                self.assertEqual(earlier['dataEnd'], '2026-01-07 ' + ('11:30' if period == '30' else '15:00'))
                self.assertNotEqual(latest['dataEnd'], earlier['dataEnd'])

    def test_minute_raw_cache_reuses_finished_source_when_clock_advances_after_close(self):
        self.file(1, True).write_bytes(b''.join(minute(dt.date.fromisoformat(self.days[-1]), slot, (10, 11, 9, 10.5), 100)
                                              for slot in range(575, 691, 5)))
        first = self.build(codes=['000001'], period='30')
        self.clock += dt.timedelta(minutes=1)
        import indicator_stats
        with patch('indicator_stats.read_minute_bars', wraps=indicator_stats.read_minute_bars) as read:
            updated = self.build(codes=['000001'], period='30', refresh=True)
        self.assertEqual(read.call_count, 0)
        self.assertEqual(updated['cached'], 1)
        self.assertEqual(first['dataEnd'], updated['dataEnd'])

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

    def test_detail_pages_reuse_matches_and_read_only_selected_values(self):
        self.write(2, [1000, 1100, 1200, 1300, 1400, 1500])
        job = self.build()
        payload = {'version': job['version'], 'metric': 'sma', 'state': 'bull', 'pageSize': 1}
        first = self.manager.stocks(payload)
        self.assertEqual(first['total'], 2)
        self.assertEqual(first['stocks'][0]['key'], '000001')
        first['stocks'][0]['values']['SMA2'] = -1
        with patch('indicator_stats.unpacked', wraps=unpacked) as decode:
            second = self.manager.stocks({**payload, 'page': 2})
        self.assertEqual(decode.call_count, 1)
        self.assertEqual(second['stocks'][0]['key'], '000002')
        self.assertAlmostEqual(second['stocks'][0]['values']['SMA2'], 14.5)
        self.assertAlmostEqual(self.manager.stocks(payload)['stocks'][0]['values']['SMA2'], 14.5)
        exported = self.manager.stocks(payload, export=True)
        self.assertEqual([row['key'] for row in exported['stocks']], ['000001', '000002'])
        scoped = self.manager.stocks({**payload, 'codes': ['000002']})
        self.assertEqual(scoped['total'], 1)
        self.assertEqual(scoped['stocks'][0]['key'], '000002')
        searched = self.manager.stocks({**payload, 'search': 'gupiao2'})
        self.assertEqual(searched['total'], 1)
        self.assertEqual(searched['stocks'][0]['key'], '000002')
        historical = self.manager.stocks({**payload, 'at': self.days[-2] + ' 15:00'})
        self.assertAlmostEqual(historical['stocks'][0]['values']['SMA2'], 13.5)
        self.assertEqual(self.manager.stocks({**payload, 'state': 'bear'})['total'], 0)

    def test_cached_detail_matches_still_reject_missing_unselected_results(self):
        job = self.build()
        payload = {'version': job['version'], 'metric': 'sma', 'state': 'bull', 'pageSize': 1}
        self.manager.stocks(payload)
        result_id = self.manager.snapshots[job['id']]['entries']['000002']['result']
        with closing(self.manager._connect()) as db, db:
            db.execute('DELETE FROM results WHERE id=?', (result_id,))
        with self.assertRaisesRegex(StatsNotReady, '指标缓存'):
            self.manager.stocks(payload)

    def test_cached_detail_matches_reject_prices_changed_during_request(self):
        job = self.build()
        payload = {'version': job['version'], 'metric': 'sma', 'state': 'bull'}
        self.manager.stocks(payload)
        matches = self.manager._stock_matches

        def changed(*args):
            result = matches(*args)
            self.write(1, [1000, 1100, 1200, 1300, 1400, 1600])
            return result

        with patch.object(self.manager, '_stock_matches', side_effect=changed):
            with self.assertRaisesRegex(StatsNotReady, '本地行情'):
                self.manager.stocks(payload)

    def test_cached_detail_matches_reject_factors_created_during_request(self):
        job = self.build(adjust='qfq')
        payload = {'version': job['version'], 'metric': 'sma', 'state': 'bull'}
        self.manager.stocks(payload)
        matches = self.manager._stock_matches

        def changed(*args):
            result = matches(*args)
            path = self.provider.cache_dir / '000001.SZ-2026.json'
            path.write_text(json.dumps({'source': 'Tushare', 'code': '000001.SZ', 'fetchedAt': self.clock.isoformat(),
                                        'factors': dict.fromkeys(self.days, 2.)}), encoding='utf-8')
            return result

        with patch.object(self.manager, '_stock_matches', side_effect=changed):
            with self.assertRaisesRegex(StatsNotReady, '本地复权因子'):
                self.manager.stocks(payload)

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
        self.provider.factors = lambda code, year, dates, **kwargs: ({day: 1. for day in dates}, {})
        job = self.build(codes=['000001'], adjust='qfq')
        self.query(job)
        self.provider.cache_dir.mkdir(parents=True, exist_ok=True)
        path = self.provider.cache_dir / '000001.SZ-2026.json'
        path.write_text(json.dumps({'source': 'Tushare', 'code': '000001.SZ', 'fetchedDate': self.clock.date().isoformat(),
                                    'fetchedAt': self.clock.isoformat(),
                                    'factors': {day: 2. if index else 1. for index, day in enumerate(self.days)}}))
        with self.assertRaises(StatsNotReady):
            self.query(job)
        self.manager.close()
        self.manager = IndicatorStats(self.provider, self.home / 'breadth.sqlite', clock=lambda: self.clock)
        self.addCleanup(self.manager.close)
        updated = self.build(codes=['000001'], adjust='qfq')
        self.assertEqual(updated['cached'], 0)

    def test_date_index_migrates_existing_factors_and_preserves_cached_results(self):
        job = self.build(adjust='qfq')
        summary = self.query(job)['summary']
        with closing(sqlite3.connect(self.manager.path)) as db, db:
            db.execute('DROP INDEX factors_date_cover')
            before = db.execute('SELECT * FROM factors ORDER BY code,date').fetchall()
        for _ in range(2):
            with closing(self.manager._connect()) as db:
                self.assertEqual(db.execute('SELECT * FROM factors ORDER BY code,date').fetchall(), before)
                plan = db.execute('EXPLAIN QUERY PLAN SELECT code,value,fetched FROM factors WHERE date=?',
                                  (self.days[0],)).fetchall()
                self.assertTrue(any('SEARCH' in row[3] and 'COVERING INDEX factors_date_cover' in row[3] for row in plan), plan)
                self.assertEqual(self.manager._factors(db, self.stocks[0]['code'], set(self.days)),
                                 dict.fromkeys(self.days, 1.))
        refreshed = self.build(adjust='qfq', refresh=True)
        self.assertEqual(refreshed['cached'], 2)
        self.assertEqual(self.query(refreshed)['summary'], summary)

    def test_daytime_local_factors_skip_freshness_checks_for_market_and_selected_stocks(self):
        self.build(adjust='qfq')
        self.clock += dt.timedelta(days=1)
        self.clock = self.clock.replace(hour=17, minute=59)
        self.manager.factor_fetcher = Mock(side_effect=AssertionError('daytime network'))
        with patch('indicator_stats.updated_today', side_effect=AssertionError('daytime freshness check')), \
                patch.object(self.provider, 'factors', side_effect=AssertionError('cached stock network')):
            for codes in (None, ['000001']):
                with self.subTest(codes=codes):
                    job = self.build(adjust='qfq', codes=codes, refresh=True)
                    self.assertEqual(job['cached'], 2 if codes is None else 1)
        self.manager.factor_fetcher.assert_not_called()

    def test_evening_freshness_checks_reuse_shared_timestamps(self):
        self.build(adjust='qfq')
        self.manager.factor_fetcher = Mock(side_effect=AssertionError('already updated network'))
        with patch('indicator_stats.updated_today', wraps=updated_today) as check:
            self.build(adjust='qfq', refresh=True)
        self.assertEqual(check.call_count, 1)
        self.manager.factor_fetcher.assert_not_called()

    def test_adjusted_markers_use_local_factors_until_18_then_update_once_per_date(self):
        fetch = Mock(wraps=self.manager.factor_fetcher)
        self.manager.factor_fetcher = fetch
        self.build(adjust='qfq', metricIds=['record:3', 'sma'])
        self.assertEqual(fetch.call_count, len(self.days))
        fetch.reset_mock()
        self.clock += dt.timedelta(days=1)
        self.clock = self.clock.replace(hour=17, minute=59)
        daytime = self.build(adjust='qfq', metricIds=['record:3', 'sma'], refresh=True)
        self.assertEqual(daytime['cached'], 2)
        fetch.assert_not_called()
        self.clock = self.clock.replace(hour=18, minute=0)
        with self.assertRaises(StatsNotReady):
            self.query(daytime)
        evening = self.build(adjust='qfq', metricIds=['record:3', 'sma'])
        self.assertNotEqual(evening['id'], daytime['id'])
        self.assertEqual(fetch.call_count, len(self.days))
        self.build(adjust='qfq', metricIds=['record:3', 'sma'], refresh=True)
        self.assertEqual(fetch.call_count, len(self.days))

    def test_before_18_missing_factors_do_not_trigger_bulk_or_single_stock_network(self):
        self.clock = self.clock.replace(hour=17, minute=59)
        self.manager.factor_fetcher = Mock(side_effect=AssertionError('daytime bulk network'))
        for codes in (None, ['000001']):
            with self.subTest(codes=codes):
                job = self.manager.start({'period': 'day', 'adjust': 'qfq', 'codes': codes,
                    'lookbacks': [3], 'parameters': self.params})
                status = self.wait(job, expected='failed')
                self.assertTrue(status['error'])
        self.manager.factor_fetcher.assert_not_called()

    def test_changed_shared_factor_cache_invalidates_and_rebuilds_adjusted_results(self):
        job = self.build(adjust='qfq')
        path = self.provider.cache_dir / 'days' / f'{self.days[-1]}.json'
        payload = json.loads(path.read_text())
        payload['factors']['000001.SZ'] = 2.
        path.write_text(json.dumps(payload))
        with self.assertRaises(StatsNotReady):
            self.query(job)
        updated = self.build(adjust='qfq')
        self.assertEqual(updated['cached'], 1)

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
