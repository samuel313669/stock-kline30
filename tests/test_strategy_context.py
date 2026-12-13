import _bootstrap  # noqa: F401
import datetime as dt
from pathlib import Path
import tempfile
import json
import threading
import types
import urllib.request
import unittest
from unittest.mock import patch

from board_indices import BoardIndices
from market_data import DataError, MarketData, TZ
from strategy_context import load_strategy_context
from test_board_indices import daily


class StrategyContextTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.provider = MarketData(self.home, self.home / 'cache')
        self.stock = {'key': '000001', 'code': '000001.SZ', 'name': '测试股', 'exchange': 'sz'}
        self.provider.catalog = lambda: {'stocks': [self.stock]}
        self.provider.groups = lambda: {'groups': {'industry': [
            {'id': 'industry:X01', 'name': '大类', 'codes': ['000001']},
            {'id': 'industry:X0101', 'name': '细分', 'codes': ['000001']}]}}
        self.clock = dt.datetime(2026, 1, 6, 16, tzinfo=TZ)
        self.boards = BoardIndices(self.home, clock=lambda: self.clock)
        self.boards.catalog = lambda: {'indices': [
            {'id': 'sz:399001', 'code': '399001.SZ', 'name': '深证成指', 'exchange': 'sz', 'category': '主要指数'},
            {'id': 'sh:881001', 'code': '881001.SH', 'name': '细分', 'exchange': 'sh', 'category': '行业'},
            {'id': 'sh:880301', 'code': '880301.SH', 'name': '大类', 'exchange': 'sh', 'category': '行业'}]}
        for exchange, code in [('sz', '000001'), ('sz', '399001'), ('sh', '881001')]:
            path = self.home / 'vipdoc' / exchange / 'lday' / (exchange + code + '.day')
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(daily('2025-12-30', 2000) + daily('2025-12-31', 2000) + daily('2026-01-05', 1000) + daily('2026-01-06', 1000))

    def load(self, adjustment='none', anchor='2026-01-06'):
        with patch('strategy_context.now', return_value=self.clock), patch('market_data.now', return_value=self.clock):
            return load_strategy_context(self.provider, self.boards, '000001', 2026, adjustment, 'day', anchor)

    def test_cross_year_ohlcv_units_deepest_industry_and_signature_invalidation(self):
        value = self.load()
        self.assertEqual(value['stockDaily']['bars'][0], ['2025-12-30', '15:00', 20, 21, 19, 20, 100])
        self.assertEqual(value['references']['industry']['id'], 'sh:881001')
        self.assertEqual(value['references']['market']['id'], 'sz:399001')
        self.assertEqual(value['issues'], [])
        self.assertEqual(value['calendar'], ['2025-12-30', '2025-12-31', '2026-01-05', '2026-01-06'])
        path = self.home / 'vipdoc/sz/lday/sz399001.day'
        path.write_bytes(path.read_bytes() + daily('2026-01-07', 1200))
        self.assertNotEqual(self.load()['signature'], value['signature'])

    def test_same_explicit_adjustment_anchor_even_when_reference_daily_ends_earlier(self):
        self.clock = dt.datetime(2026, 1, 6, 10, tzinfo=TZ)
        factors = {'2025-12-30': 2, '2025-12-31': 2, '2026-01-05': 4, '2026-01-06': 8}
        requested = []
        self.provider.factors = lambda code, year, dates, refresh: (requested.append(dates) or factors, {})
        value = self.load('qfq')
        self.assertEqual(value['stockDaily']['bars'][-1][0], '2026-01-05')
        self.assertEqual(value['stockDaily']['bars'][-1][5], 5)
        self.assertEqual(value['stockDaily']['bars'][0][5], 5)
        self.assertIn('2026-01-06', requested[0])
        self.assertEqual(value['stockDaily']['factorAnchorDate'], '2026-01-06')
        self.assertEqual(self.load('hfq')['stockDaily']['bars'][0][5], 40)

    def test_missing_reference_or_factor_only_marks_that_source_and_never_uses_unadjusted_prices(self):
        (self.home / 'vipdoc/sh/lday/sh881001.day').unlink()
        self.provider.factors = lambda *args: (_ for _ in ()).throw(DataError('复权因子不可用'))
        value = self.load('qfq')
        self.assertEqual(value['stockDaily']['bars'], [])
        self.assertIn('复权因子', value['stockDaily']['error'])
        self.assertEqual(value['references']['industry']['bars'], [])
        self.assertTrue(value['references']['market']['bars'])
        self.assertEqual({row['source'] for row in value['issues']}, {'daily', 'industry'})

    def test_history_option_preserves_year_only_default_and_bounds_history(self):
        _, default = self.boards.daily('sz:399001')
        _, expanded = self.boards.daily('sz:399001', history_days=960)
        self.assertEqual(default[0]['date'], '2025-12-31')
        self.assertEqual(expanded[0]['date'], '2025-12-30')
        with self.assertRaises(DataError):
            self.boards.daily('sz:399001', history_days=961)
        with self.assertRaises(DataError):
            self.load(anchor='2026-02-30')

    def test_no_industry_match_reports_reason_without_substituting_other_sources(self):
        self.provider.groups = lambda: {'groups': {'industry': []}}
        value = self.load()
        self.assertIsNone(value['references']['industry']['id'])
        self.assertIn('未匹配', value['references']['industry']['error'])
        self.assertTrue(value['references']['market']['bars'])

    def test_factor_fetch_race_and_catalog_failure_do_not_replace_valid_other_sources(self):
        path = self.home / 'vipdoc/sz/lday/sz000001.day'
        def factors(*args):
            path.write_bytes(path.read_bytes() + daily('2026-01-07'))
            return {'2025-12-30': 2, '2025-12-31': 2, '2026-01-05': 4, '2026-01-06': 4}, {}
        self.provider.factors = factors
        value = self.load('qfq')
        self.assertIn('正在更新', value['stockDaily']['error'])
        self.assertTrue(value['references']['market']['bars'])
        self.boards.catalog = lambda: (_ for _ in ()).throw(DataError('指数目录异常'))
        value = self.load()
        self.assertTrue(value['stockDaily']['bars'])
        self.assertEqual(value['references']['market']['bars'], [])

    def test_http_context_route_returns_normalized_sources_and_reports_invalid_requests(self):
        from server import LocalHTTPServer, make_handler
        with patch('server.BoardIndices', return_value=self.boards), patch('server.now', return_value=self.clock), \
                patch('strategy_context.now', return_value=self.clock), patch('market_data.now', return_value=self.clock):
            handler = make_handler(self.provider, statistics=types.SimpleNamespace(clock=lambda: self.clock), periods=object())
            with LocalHTTPServer(('127.0.0.1', 0), handler) as service:
                thread = threading.Thread(target=service.serve_forever, daemon=True)
                thread.start()
                try:
                    url = 'http://127.0.0.1:' + str(service.server_port) + '/api/stocks/000001/strategy-context?year=2026&adjust=none&period=day&anchorDate=2026-01-06'
                    with urllib.request.urlopen(url, timeout=3) as response:
                        value = json.load(response)
                    self.assertEqual(value['version'], 1)
                    self.assertEqual(value['references']['industry']['id'], 'sh:881001')
                    with self.assertRaises(urllib.error.HTTPError) as invalid:
                        urllib.request.urlopen(url.replace('period=day', 'period=invalid'), timeout=3)
                    self.assertEqual(invalid.exception.code, 422)
                finally:
                    service.shutdown()
                    thread.join(timeout=3)


if __name__ == '__main__':
    unittest.main()
