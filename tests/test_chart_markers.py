import _bootstrap  # noqa: F401
import datetime as dt
from pathlib import Path
import tempfile
import unittest

from board_indices import BoardIndices
from market_data import DataError, TZ
from test_board_indices import daily


class ChartMarkerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.clock = dt.datetime(2026, 1, 9, 14, tzinfo=TZ)
        self.days = ['2025-12-31', '2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09']
        cache = self.home / 'T0002/hq_cache'
        cache.mkdir(parents=True)
        (cache / 'tdxzs3.cfg').write_text('煤炭|881001|12|1|0|X10\n测试概念|880501|4|1|0|1\n测试风格|880801|5|1|0|1', encoding='gbk')
        for exchange, items in [('sh', [('000001', '上证指数'), ('000680', '科创综指')]),
                                ('sz', [('399001', '深证成指'), ('399006', '创业板指')]), ('bj', [('899050', '北证50')])]:
            blob = bytearray(50)
            for code, name in items:
                record = bytearray(360)
                record[:6] = code.encode('ascii')
                encoded = name.encode('gbk')
                record[31:31 + len(encoded)] = encoded
                blob.extend(record)
            (cache / (exchange + 's.tnf')).write_bytes(blob)
        self.write('sh', '000001', [10000] * 6)
        for exchange, code in [('sz', '399001'), ('bj', '899050'), ('sh', '880501'), ('sh', '880801')]:
            self.write(exchange, code, [10000] * 6)
        self.write('sz', '399006', [10000, 10500, 11026, 10474, 10474, 11522])
        self.write('sh', '000680', [10000, 9400, 9400, 8460, 8883, 8883])
        self.write('sh', '881001', [10000, 10600, 10600, 10600, 11236, 11236])
        self.boards = BoardIndices(self.home, clock=lambda: self.clock)

    def write(self, exchange, code, prices, omit=()):
        path = self.home / 'vipdoc' / exchange / 'lday' / (exchange + code + '.day')
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b''.join(daily(day, price) for day, price in zip(self.days, prices) if day not in omit))
        return path

    def test_strict_threshold_both_directions_merged_dates_and_unfinished_today(self):
        result = self.boards.marker_dates({'boardIds': ['sz:399006', 'sh:000680', 'sz:399006']})
        self.assertEqual(result['threshold'], 5)
        self.assertEqual([row['date'] for row in result['markers']], self.days[1:4])
        by_day = {row['date']: row['sources'] for row in result['markers']}
        self.assertEqual([row['boardId'] for row in by_day[self.days[1]]], ['sh:000680'])  # +5% is excluded.
        self.assertEqual(len(by_day[self.days[3]]), 2)
        self.assertTrue(all(row['direction'] == 'down' for row in by_day[self.days[3]]))
        self.assertEqual(result['issues'], [])
        self.clock = self.clock.replace(hour=15)
        self.assertIn(self.days[-1], [row['date'] for row in self.boards.marker_dates({'boardIds': ['sz:399006']})['markers']])

    def test_configurable_threshold_and_missing_sources_are_isolated(self):
        result = self.boards.marker_dates({'boardIds': ['sh:000680', 'sh:881001'], 'threshold': 6})
        self.assertEqual([row['date'] for row in result['markers']], [self.days[3]])  # Exactly ±6% is excluded.
        (self.home / 'vipdoc/sh/lday/sh881001.day').unlink()
        result = self.boards.marker_dates({'boardIds': ['sh:000680', 'sh:881001'], 'threshold': 5})
        self.assertEqual(len(result['markers']), 2)
        self.assertEqual(result['issues'][0]['boardId'], 'sh:881001')
        self.assertIn('缺少本地日线', result['issues'][0]['reason'])

    def test_missing_previous_market_day_does_not_become_a_multi_day_signal(self):
        self.write('sh', '881001', [10000, 10000, 10600, 12000, 12720, 12720], omit={self.days[2]})
        result = self.boards.marker_dates({'boardIds': ['sh:881001']})
        self.assertEqual([row['date'] for row in result['markers']], [self.days[4]])
        self.assertTrue(any(row.get('date') == self.days[2] and '缺少指数日线' in row['reason'] for row in result['issues']))
        self.assertTrue(any(row.get('date') == self.days[3] and '上一交易日' in row['reason'] for row in result['issues']))

    def test_up_and_down_conditions_can_be_used_independently(self):
        up = self.boards.marker_dates({'boardIds': ['sz:399006'], 'thresholds': {'up': 5}})
        down = self.boards.marker_dates({'boardIds': ['sz:399006'], 'thresholds': {'down': 5}})
        self.assertEqual([row['date'] for row in up['markers']], [self.days[2]])
        self.assertEqual([row['date'] for row in down['markers']], [self.days[3]])
        self.assertEqual(up['markers'][0]['sources'][0]['reasons'], ['up'])
        self.assertEqual(down['markers'][0]['sources'][0]['reasons'], ['down'])
        self.assertEqual(up['thresholds'], {'up': 5, 'down': None, 'amplitude': None})

    def test_date_range_limits_index_and_industry_events_and_keeps_previous_close(self):
        payload = {'boardIds': ['sz:399006', 'sh:881001'], 'thresholds': {'up': 5, 'down': 5},
                   'start': self.days[2], 'end': self.days[3]}
        result = self.boards.marker_dates(payload)
        self.assertEqual((result['start'], result['end']), (self.days[2], self.days[3]))
        self.assertEqual([row['date'] for row in result['markers']], self.days[2:4])
        self.assertEqual(result['markers'][0]['sources'][0]['boardId'], 'sz:399006')
        self.assertEqual(result['issues'], [])
        shifted = self.boards.marker_dates({**payload, 'start': self.days[4], 'end': self.days[4]})
        self.assertEqual([row['date'] for row in shifted['markers']], [self.days[4]])
        self.assertEqual(shifted['markers'][0]['sources'][0]['boardId'], 'sh:881001')

    def test_date_range_can_cover_prior_years_and_excludes_unfinished_today(self):
        path = self.home / 'vipdoc/sh/lday/sh881001.day'
        path.write_bytes(daily('2025-12-30', 9000) + path.read_bytes())
        result = self.boards.marker_dates({'boardIds': ['sh:881001', 'sz:399006'],
                                          'start': '2025-12-31', 'end': '2026-01-09'})
        self.assertEqual((result['start'], result['end']), ('2025-12-31', '2026-01-08'))
        by_date = {row['date']: row['sources'] for row in result['markers']}
        self.assertIn('2025-12-31', by_date)
        self.assertEqual(by_date['2025-12-31'][0]['boardId'], 'sh:881001')
        self.assertNotIn('2026-01-09', by_date)

    def test_date_range_does_not_turn_a_missing_baseline_into_multi_day_change(self):
        self.write('sh', '881001', [10000, 10000, 10600, 12000, 12720, 12720], omit={self.days[2]})
        result = self.boards.marker_dates({'boardIds': ['sh:881001'], 'start': self.days[3], 'end': self.days[4]})
        self.assertEqual([row['date'] for row in result['markers']], [self.days[4]])
        self.assertTrue(any(issue.get('date') == self.days[3] and '上一交易日' in issue['reason'] for issue in result['issues']))

    def test_invalid_or_incomplete_date_ranges_are_rejected(self):
        for bounds in ({'start': self.days[1]}, {'end': self.days[2]}, {'start': None, 'end': self.days[2]},
                       {'start': '2026-02-30', 'end': '2026-03-01'}, {'start': '20260105', 'end': self.days[2]},
                       {'start': self.days[3], 'end': self.days[2]}):
            with self.subTest(bounds=bounds), self.assertRaisesRegex(DataError, '起止日期'):
                self.boards.marker_dates({'boardIds': ['sh:000001'], **bounds})

    def test_amplitude_uses_previous_close_and_exact_threshold_with_flat_close(self):
        path = self.home / 'vipdoc/sh/lday/sh000001.day'
        path.write_bytes(daily(self.days[0], 10000)
                         + daily(self.days[1], 10000, high=10303, low=10000, opening=10100)
                         + daily(self.days[2], 10000, high=10304, low=10000, opening=10100)
                         + daily(self.days[3], 10304)
                         + daily(self.days[4], 10304))
        payload = {'boardIds': ['sh:000001'], 'thresholds': {'amplitude': 3.03}}
        amplitude = self.boards.marker_dates(payload)
        self.assertEqual([row['date'] for row in amplitude['markers']], [self.days[2]])
        source = amplitude['markers'][0]['sources'][0]
        self.assertEqual((source['change'], source['amplitude'], source['direction']), (0, 3.04, 'flat'))
        self.assertEqual(source['reasons'], ['amplitude'])
        combined = self.boards.marker_dates({**payload, 'thresholds': {'up': 3.03, 'amplitude': 3.03}})
        self.assertEqual([row['date'] for row in combined['markers']], self.days[2:4])
        both = self.boards.marker_dates({**payload, 'thresholds': {'up': 3, 'amplitude': 1}})
        self.assertEqual(both['markers'][2]['sources'][0]['reasons'], ['up', 'amplitude'])

    def test_all_requested_index_categories_can_supply_markers(self):
        ids = ['sh:000001', 'sz:399001', 'sz:399006', 'sh:000680', 'bj:899050',
               'sh:881001', 'sh:880501', 'sh:880801']
        result = self.boards.marker_dates({'boardIds': ids, 'thresholds': {'amplitude': 0}})
        self.assertEqual(set(result['markers'][0]['sources'][i]['boardId'] for i in range(len(ids))), set(ids))
        self.assertEqual(result['issues'], [])

    def test_amplitude_does_not_use_missing_previous_market_day(self):
        self.write('sh', '881001', [10000] * 6, omit={self.days[2]})
        result = self.boards.marker_dates({'boardIds': ['sh:881001'], 'thresholds': {'amplitude': 0}})
        self.assertEqual([row['date'] for row in result['markers']], [self.days[1], self.days[4]])

    def test_invalid_settings_are_rejected_and_empty_selection_is_allowed(self):
        for payload in ({'year': 2025}, {'year': True}, {'boardIds': 'sh:881001'}, {'boardIds': [None]},
                        {'boardIds': ['../../secret']}, {'boardIds': ['sh:881001'] * 1001},
                        {'threshold': True}, {'threshold': None}, {'threshold': -1}, {'threshold': float('inf')}):
            with self.subTest(payload=payload), self.assertRaises(DataError):
                self.boards.marker_dates(payload)
        self.assertEqual(self.boards.marker_dates({'boardIds': []})['markers'], [])
        for thresholds in ({}, {'up': None, 'down': None, 'amplitude': None}, {'other': 5},
                           {'amplitude': True}, {'amplitude': -1}, {'down': float('nan')}, {'up': '5'}):
            with self.subTest(thresholds=thresholds), self.assertRaises(DataError):
                self.boards.marker_dates({'boardIds': ['sh:000001'], 'thresholds': thresholds})

    def test_index_overrides_are_independent_and_preserve_exact_comparisons(self):
        payload = {'boardIds': ['sz:399006', 'sh:000680'], 'thresholds': {'up': 5, 'down': 5},
                   'boardThresholds': {'sz:399006': {'up': 6, 'down': 6}, 'sh:000680': {'down': 7}}}
        result = self.boards.marker_dates(payload)
        self.assertEqual([row['date'] for row in result['markers']], [self.days[3]])
        self.assertEqual([source['boardId'] for source in result['markers'][0]['sources']], ['sh:000680'])
        self.assertEqual(result['markers'][0]['sources'][0]['thresholds'], {'up': None, 'down': 7, 'amplitude': None})
        self.assertEqual(result['effectiveThresholds']['sz:399006'], {'up': 6, 'down': 6, 'amplitude': None})
        payload['boardThresholds']['sh:000680']['down'] = 10
        self.assertEqual(self.boards.marker_dates(payload)['markers'], [])  # Exactly -10% is excluded.

    def test_category_thresholds_are_independent_and_index_overrides_take_priority(self):
        self.write('sh', '880501', [10000, 10600, 10600, 10600, 10600, 10600])
        self.write('sh', '880801', [10000, 10700, 10700, 10700, 10700, 10700])
        payload = {'boardIds': ['sh:881001', 'sh:880501', 'sh:880801'], 'thresholds': {'up': 20},
                   'categoryThresholds': {'行业': {'up': 7}, '概念': {'up': 5}, '风格': {'up': 7}}}
        result = self.boards.marker_dates(payload)
        self.assertEqual([source['boardId'] for source in result['markers'][0]['sources']], ['sh:880501'])
        self.assertEqual(result['effectiveThresholds']['sh:881001']['up'], 7)
        self.assertEqual(result['effectiveThresholds']['sh:880801']['up'], 7)
        payload['boardThresholds'] = {'sh:881001': {'up': 5}, 'sh:880801': {'up': 6}}
        result = self.boards.marker_dates(payload)
        first = {source['boardId'] for source in result['markers'][0]['sources']}
        self.assertEqual(first, set(payload['boardIds']))
        self.assertEqual(result['effectiveThresholds']['sh:881001']['up'], 5)
        self.assertEqual(result['categoryThresholds']['行业']['up'], 7)

    def test_new_scope_defaults_use_five_five_seven_and_exclude_exact_amplitude(self):
        path = self.home / 'vipdoc/sh/lday/sh000001.day'
        path.write_bytes(daily(self.days[0], 10000)
                         + daily(self.days[1], 10000, high=10700, low=10000)
                         + daily(self.days[2], 10000, high=10701, low=10000)
                         + daily(self.days[3], 10000) + daily(self.days[4], 10000))
        for extra in ({}, {'categoryThresholds': {'行业': {'up': 5, 'down': 5, 'amplitude': 7}}}):
            result = self.boards.marker_dates({'boardIds': ['sh:000001'], **extra})
            self.assertEqual(result['thresholds'], {'up': 5, 'down': 5, 'amplitude': 7})
            self.assertEqual([row['date'] for row in result['markers']], [self.days[2]])
            self.assertEqual(result['markers'][0]['sources'][0]['reasons'], ['amplitude'])

    def test_one_index_can_disable_all_conditions_without_disabling_other_indices(self):
        payload = {'boardIds': ['sh:000680', 'sz:399006'], 'thresholds': {'up': None, 'down': None, 'amplitude': None},
                   'boardThresholds': {'sh:000680': {'up': None, 'down': None, 'amplitude': None}, 'sz:399006': {'up': 5}}}
        result = self.boards.marker_dates(payload)
        self.assertEqual([row['date'] for row in result['markers']], [self.days[2]])
        self.assertEqual(result['markers'][0]['sources'][0]['boardId'], 'sz:399006')
        payload['boardThresholds']['sz:399006'] = {'up': None, 'down': None, 'amplitude': None}
        with self.assertRaises(DataError):
            self.boards.marker_dates(payload)

    def test_invalid_independent_thresholds_are_rejected(self):
        invalid = [
            {'boardThresholds': []}, {'boardThresholds': {'../../secret': {'up': 5}}},
            {'boardThresholds': {'sh:000001': {'up': True}}}, {'boardThresholds': {'sh:000001': {'down': -1}}},
            {'boardThresholds': {'sh:000001': {'amplitude': float('inf')}}}, {'boardThresholds': {'sh:000001': {'up': '5'}}},
            {'categoryThresholds': []}, {'categoryThresholds': {'地域': {'up': 5}}},
            {'categoryThresholds': {'行业': {'other': 5}}}, {'categoryThresholds': {'风格': {'amplitude': float('nan')}}},
        ]
        for overrides in invalid:
            with self.subTest(overrides=overrides), self.assertRaises(DataError):
                self.boards.marker_dates({'boardIds': ['sh:000001'], **overrides})
