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
        (cache / 'tdxzs3.cfg').write_text('煤炭|881001|12|1|0|X10', encoding='gbk')
        for exchange, items in [('sh', [('000001', '上证指数'), ('000680', '科创综指')]), ('sz', [('399006', '创业板指')])]:
            blob = bytearray(50)
            for code, name in items:
                record = bytearray(360)
                record[:6] = code.encode('ascii')
                encoded = name.encode('gbk')
                record[31:31 + len(encoded)] = encoded
                blob.extend(record)
            (cache / (exchange + 's.tnf')).write_bytes(blob)
        self.write('sh', '000001', [10000] * 6)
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

    def test_invalid_settings_are_rejected_and_empty_selection_is_allowed(self):
        for payload in ({'year': 2025}, {'year': True}, {'boardIds': 'sh:881001'}, {'boardIds': [None]},
                        {'boardIds': ['../../secret']}, {'boardIds': ['sh:881001'] * 1001},
                        {'threshold': True}, {'threshold': None}, {'threshold': -1}, {'threshold': float('inf')}):
            with self.subTest(payload=payload), self.assertRaises(DataError):
                self.boards.marker_dates(payload)
        self.assertEqual(self.boards.marker_dates({'boardIds': []})['markers'], [])
