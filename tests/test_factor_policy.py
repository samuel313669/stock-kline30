import _bootstrap  # noqa: F401
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import json
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import Mock, patch

from factor_policy import next_update, updated_today, updates_allowed
from factor_sync import cached_day_factors
from market_data import DataError, MarketData, TZ
from runtime_support import NetworkGate


class FactorUpdatePolicyTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.code, self.day = '000001.SZ', '2026-01-05'
        self.clock = dt.datetime(2026, 1, 6, 17, 59, tzinfo=TZ)
        self.provider = MarketData(home=self.root, cache_dir=self.root)
        self.provider.network_gate = NetworkGate(interval=0)
        self.cache = self.root / f'{self.code}-2026.json'
        self.fetch = Mock(return_value=types.SimpleNamespace(to_dict=lambda _: [
            {'ts_code': self.code, 'trade_date': '20260105', 'adj_factor': 2.}]))
        module = types.SimpleNamespace(pro_api=lambda *a, **k: types.SimpleNamespace(adj_factor=self.fetch))
        env = patch.dict('os.environ', {'TUSHARE_TOKEN': 'policy-test-secret'})
        sdk = patch.dict('sys.modules', {'tushare': module})
        env.start(); self.addCleanup(env.stop)
        sdk.start(); self.addCleanup(sdk.stop)

    def seed(self):
        self.cache.write_text(json.dumps({'source': 'Tushare', 'code': self.code,
            'fetchedAt': '2026-01-05T18:00:00+08:00', 'fetchedDate': '2026-01-05', 'factors': {self.day: 1.}}))

    def factors(self, provider=None, refresh=False):
        return (provider or self.provider).factors(self.code, 2026, {self.day}, refresh, as_of=self.clock)

    def test_before_18_reads_old_cache_even_with_refresh_and_missing_cache_never_requests(self):
        with self.assertRaisesRegex(DataError, '18:00'):
            self.factors(refresh=True)
        self.seed()
        self.assertEqual(self.factors(refresh=True)[0][self.day], 1.)
        self.fetch.assert_not_called()

    def test_evening_update_happens_once_and_survives_refresh_restart_and_midnight(self):
        self.seed()
        self.clock = self.clock.replace(hour=18, minute=0)
        self.assertEqual(self.factors()[0][self.day], 2.)
        restarted = MarketData(home=self.root, cache_dir=self.root)
        self.assertTrue(self.factors(restarted, refresh=True)[1]['factorCache'])
        self.clock += dt.timedelta(days=1)
        self.clock = self.clock.replace(hour=17, minute=59)
        self.assertEqual(self.factors(restarted, refresh=True)[0][self.day], 2.)
        self.assertEqual(self.fetch.call_count, 1)
        self.clock = self.clock.replace(hour=18, minute=0)
        self.factors(restarted, refresh=True)
        self.assertEqual(self.fetch.call_count, 2)

    def test_failed_evening_update_is_not_repeated_and_only_valid_cache_is_used(self):
        self.seed()
        self.clock = self.clock.replace(hour=18, minute=0)
        self.fetch.side_effect = RuntimeError('policy-test-secret unavailable')
        result, meta = self.factors(refresh=True)
        self.assertEqual(result[self.day], 1.)
        self.assertIn('factorWarning', meta)
        self.factors(MarketData(home=self.root, cache_dir=self.root), refresh=True)
        self.assertEqual(self.fetch.call_count, 1)
        self.assertNotIn('policy-test-secret', self.cache.read_text())
        with self.assertRaises(DataError):
            self.provider.factors(self.code, 2026, {self.day, '2026-01-06'}, as_of=self.clock)
        self.assertEqual(self.fetch.call_count, 1)

    def test_bulk_cache_is_shared_concurrently_and_read_only_until_next_evening(self):
        fetch = Mock(return_value={self.code: 2.})
        with self.assertRaisesRegex(DataError, '18:00'):
            cached_day_factors(self.day, self.root, self.clock, fetch)
        fetch.assert_not_called()
        self.clock = self.clock.replace(hour=18, minute=0)
        with ThreadPoolExecutor(4) as pool:
            results = list(pool.map(lambda _: cached_day_factors(self.day, self.root, self.clock, fetch), range(4)))
        self.assertTrue(all(result[0] == {self.code: 2.} for result in results))
        self.assertEqual(fetch.call_count, 1)
        tomorrow = self.clock + dt.timedelta(days=1)
        cached_day_factors(self.day, self.root, tomorrow.replace(hour=17, minute=59), fetch)
        self.assertEqual(fetch.call_count, 1)
        cached_day_factors(self.day, self.root, tomorrow, fetch)
        self.assertEqual(fetch.call_count, 2)

    def test_bulk_failure_and_missing_response_fields_never_trigger_repeated_requests(self):
        self.clock = self.clock.replace(hour=18, minute=0)
        fetch = Mock(side_effect=DataError('policy-test-secret unavailable'))
        for _ in range(2):
            with self.assertRaises(DataError):
                cached_day_factors(self.day, self.root, self.clock, fetch)
        self.assertEqual(fetch.call_count, 1)
        self.assertNotIn('policy-test-secret', (self.root / 'days' / f'{self.day}.json').read_text())
        self.clock += dt.timedelta(days=1)
        fetch.side_effect = None
        fetch.return_value = {self.code: 0.}
        with self.assertRaisesRegex(DataError, '无效'):
            cached_day_factors(self.day, self.root, self.clock, fetch)
        self.assertEqual(fetch.call_count, 2)

    def test_time_policy_uses_beijing_and_does_not_treat_a_daytime_fetch_as_evening(self):
        utc = dt.datetime(2026, 1, 6, 10, tzinfo=dt.timezone.utc)
        self.assertTrue(updates_allowed(utc))
        self.assertTrue(updated_today('2026-01-06T18:00:00+08:00', utc))
        self.assertFalse(updated_today('2026-01-06T17:59:59+08:00', utc))
        self.assertFalse(updated_today('2026-01-06', utc))
        self.assertFalse(updated_today('2026-01-06T19:00:00+08:00', utc))
        self.assertEqual(next_update(self.clock).hour, 18)
        self.assertEqual(next_update(utc).date(), dt.date(2026, 1, 7))


if __name__ == '__main__':
    unittest.main()
