from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import http.client
import json
from pathlib import Path
import tempfile
import threading
import types
import unittest
from unittest.mock import Mock, patch

from market_data import CHART_PERIODS, FACTOR_PAGE_SIZE, DataError, MarketData, TZ
from runtime_support import NetworkGate
from server import LocalHTTPServer, make_handler
from test_board_indices import daily
from test_market_data import minute


class BackfillFixture(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.code, self.day = '600900.SH', '2026-01-06'
        self.clock = dt.datetime(2026, 1, 6, 16, tzinfo=TZ)
        self.provider = self.new_provider()
        self.cache = self.provider.cache_dir / f'{self.code}-2026.json'
        self.records = [{'ts_code': self.code, 'trade_date': '20260106', 'adj_factor': 4.}]
        self.fetch = Mock(side_effect=lambda **kwargs: types.SimpleNamespace(to_dict=lambda _: self.records))
        sdk = types.SimpleNamespace(pro_api=lambda *a, **k: types.SimpleNamespace(adj_factor=self.fetch))
        for mocked in (patch.dict('os.environ', {'TUSHARE_TOKEN': 'backfill-secret', 'TS_TOKEN': 'second-secret'}),
                       patch.dict('sys.modules', {'tushare': sdk}),
                       patch('market_data.now', side_effect=lambda: self.clock)):
            mocked.start()
            self.addCleanup(mocked.stop)

    def new_provider(self):
        provider = MarketData(home=self.root, cache_dir=self.root / 'factors')
        provider.network_gate = NetworkGate(interval=0)
        return provider

    def seed(self, factors=None, **fields):
        self.cache.parent.mkdir(exist_ok=True)
        payload = {'source': 'Tushare', 'code': self.code, 'fetchedAt': '2026-01-05T18:00:00+08:00',
                   'factors': factors if factors is not None else {self.day: 2.}, **fields}
        self.cache.write_text(json.dumps(payload), encoding='utf-8')

    def factors(self, provider=None, dates=None, refresh=False):
        return (provider or self.provider).factors(self.code, 2026, dates or {self.day}, refresh,
                                                   as_of=self.clock, fill_missing=True)

    def payload(self):
        return json.loads(self.cache.read_text(encoding='utf-8'))


class FactorBackfillTests(BackfillFixture):
    def test_long_history_fetches_all_capped_pages_regardless_of_row_order(self):
        dates = [(self.clock.date() - dt.timedelta(days=i)).isoformat() for i in range(FACTOR_PAGE_SIZE * 2 + 1)]
        records = [{'ts_code': self.code, 'trade_date': day.replace('-', ''), 'adj_factor': i + 1.}
                   for i, day in enumerate(dates)]

        def download(**kwargs):
            selected = [row for row in records if kwargs['start_date'] <= row['trade_date'] <= kwargs['end_date']][:FACTOR_PAGE_SIZE]
            # Neither the first nor the last record is the page's oldest date.
            selected = selected[len(selected) // 2:] + selected[:len(selected) // 2]
            return types.SimpleNamespace(to_dict=lambda _: selected)

        self.fetch.side_effect = download
        result, meta = self.factors(dates=set(dates))
        self.assertEqual(len(result), len(dates))
        self.assertEqual(result[dates[-1]], len(dates))
        self.assertEqual(result[dates[0]], 1.)
        self.assertFalse(meta['factorCache'])
        self.assertEqual(self.fetch.call_count, 3)
        self.assertEqual([call.kwargs['end_date'] for call in self.fetch.call_args_list],
                         [dates[0].replace('-', ''), dates[FACTOR_PAGE_SIZE].replace('-', ''),
                          dates[FACTOR_PAGE_SIZE * 2].replace('-', '')])
        self.assertTrue(all(call.kwargs['start_date'] == dates[-1].replace('-', '')
                            for call in self.fetch.call_args_list))
        self.assertEqual(self.payload()['factors'], result)
        self.assertEqual(self.factors(self.new_provider(), dates=set(dates), refresh=True)[0], result)
        self.assertEqual(self.fetch.call_count, 3)

    def test_exact_page_limit_stops_at_missing_start_and_preserves_older_cache(self):
        self.seed({'1990-01-02': 2.})
        records = [{'ts_code': self.code, 'trade_date': (self.clock.date() - dt.timedelta(days=i)).strftime('%Y%m%d'),
                    'adj_factor': 4.} for i in range(FACTOR_PAGE_SIZE)]
        self.fetch.side_effect = [types.SimpleNamespace(to_dict=lambda _: records),
                                 types.SimpleNamespace(to_dict=lambda _: [])]
        result, _ = self.factors(dates={f"{row['trade_date'][:4]}-{row['trade_date'][4:6]}-{row['trade_date'][6:]}" for row in records})
        self.assertEqual(len(result), FACTOR_PAGE_SIZE + 1)
        self.assertEqual(result['1990-01-02'], 2.)
        self.assertEqual(result[self.day], 4.)
        self.assertEqual(self.fetch.call_count, 1)

    def test_later_page_failure_keeps_cache_atomic_and_failure_cooldown(self):
        self.seed({'2024-12-31': 1.})
        self.fetch.side_effect = [types.SimpleNamespace(to_dict=lambda _: self.records),
                                 RuntimeError('backfill-secret older page unavailable')]
        with patch('market_data.FACTOR_PAGE_SIZE', 1):
            with self.assertRaisesRegex(DataError, 'older page unavailable'):
                self.factors(dates={self.day, '2025-12-31'})
        self.assertEqual(self.payload()['factors'], {'2024-12-31': 1.})
        self.assertNotIn('backfill-secret', self.cache.read_text(encoding='utf-8'))
        with self.assertRaisesRegex(DataError, '冷却5分钟'):
            self.factors(self.new_provider(), dates={self.day, '2025-12-31'})
        self.assertEqual(self.fetch.call_count, 2)

    def test_page_ignoring_its_end_date_fails_without_looping_or_publishing(self):
        self.seed({'2024-12-31': 1.})
        with patch('market_data.FACTOR_PAGE_SIZE', 1):
            with self.assertRaisesRegex(DataError, '无效的复权因子'):
                self.factors(dates={self.day, '2025-12-31'})
        self.assertEqual(self.fetch.call_count, 2)
        self.assertEqual(self.payload()['factors'], {'2024-12-31': 1.})

    def test_invalid_factor_in_later_page_does_not_publish_earlier_page(self):
        self.seed({'2024-12-31': 1.})
        invalid = [{'ts_code': self.code, 'trade_date': '20251231', 'adj_factor': 0.}]
        self.fetch.side_effect = [types.SimpleNamespace(to_dict=lambda _: self.records),
                                 types.SimpleNamespace(to_dict=lambda _: invalid)]
        with patch('market_data.FACTOR_PAGE_SIZE', 1):
            with self.assertRaisesRegex(DataError, '无效的复权因子'):
                self.factors(dates={self.day, '2025-12-31'})
        self.assertEqual(self.payload()['factors'], {'2024-12-31': 1.})

    def test_missing_cache_before_18_is_filled_and_complete_cache_never_requests_again(self):
        result, meta = self.factors()
        self.assertEqual(result, {self.day: 4.})
        self.assertFalse(meta['factorCache'])
        self.assertEqual(self.fetch.call_args.kwargs['start_date'], '20260106')
        self.assertEqual(self.fetch.call_args.kwargs['end_date'], '20260106')
        self.assertTrue(self.factors(refresh=True)[1]['factorCache'])
        self.assertTrue(self.factors(self.new_provider())[1]['factorCache'])
        self.assertEqual(self.fetch.call_count, 1)
        self.assertIn('backfillFetchedAt', self.payload())
        self.assertNotIn('attemptedAt', self.payload())
        self.assertNotIn('backfill-secret', self.cache.read_text(encoding='utf-8'))

    def test_old_complete_cache_before_18_is_reused_even_on_manual_refresh(self):
        self.seed()
        self.assertEqual(self.factors(refresh=True)[0], {self.day: 2.})
        self.fetch.assert_not_called()

    def test_broken_files_and_wrong_identity_are_repaired(self):
        self.cache.parent.mkdir(exist_ok=True)
        for raw in ('broken JSON', '[]', 'null', json.dumps({'source': 'other', 'code': self.code,
                    'factors': {self.day: 900.}}), json.dumps({'source': 'Tushare', 'code': '000001.SZ',
                    'factors': {'2024-01-01': 900.}})):
            with self.subTest(raw=raw):
                self.cache.write_text(raw, encoding='utf-8')
                self.assertEqual(self.factors()[0], {self.day: 4.})
                self.assertEqual(self.payload()['code'], self.code)
        self.assertEqual(self.fetch.call_count, 5)

    def test_corrupt_entries_are_removed_but_good_history_is_preserved(self):
        self.seed({'2024-12-31': 1., self.day: True, '2026-02-30': 2., 'bad-date': 2.,
                   '2025-12-31': float('nan'), '2025-12-30': 0., '2025-12-29': '2',
                   '2025-12-28': -1., '2025-12-27': float('inf'), '2025-12-26': 10 ** 1000})
        result, _ = self.factors()
        self.assertEqual(result, {'2024-12-31': 1., self.day: 4.})
        self.assertEqual(self.fetch.call_args.kwargs['start_date'], '20260106')
        self.assertEqual(self.payload()['factors'], result)

    def test_failed_backfill_cools_down_survives_restart_and_retries_at_five_minutes(self):
        self.seed({'2025-12-31': 1.})
        self.fetch.side_effect = RuntimeError('backfill-secret second-secret temporarily unavailable')
        with self.assertRaisesRegex(DataError, 'temporarily unavailable.*冷却5分钟.*刷新行情.*重试') as failure:
            self.factors()
        self.assertNotIn('backfill-secret', str(failure.exception))
        self.assertNotIn('second-secret', str(failure.exception))
        failed_at = self.payload()['backfillFailedAt']
        self.clock += dt.timedelta(minutes=4, seconds=59)
        restarted = self.new_provider()
        with self.assertRaisesRegex(DataError, '冷却5分钟'):
            self.factors(restarted)
        self.assertEqual(self.fetch.call_count, 1)
        self.assertEqual(self.payload()['backfillFailedAt'], failed_at)
        self.assertEqual(self.payload()['factors'], {'2025-12-31': 1.})
        self.assertNotIn('attemptedAt', self.payload())
        self.assertNotIn('backfill-secret', self.cache.read_text(encoding='utf-8'))
        self.assertNotIn('second-secret', self.cache.read_text(encoding='utf-8'))
        self.clock += dt.timedelta(seconds=1)
        self.fetch.side_effect = None
        self.fetch.return_value = types.SimpleNamespace(to_dict=lambda _: self.records)
        self.assertEqual(self.factors(restarted)[0][self.day], 4.)
        self.assertEqual(self.fetch.call_count, 2)
        self.assertNotIn('backfillFailedAt', self.payload())
        self.assertNotIn('backfillError', self.payload())

    def test_manual_refresh_bypasses_cooldown_and_success_clears_failure(self):
        self.fetch.side_effect = RuntimeError('API unavailable')
        with self.assertRaises(DataError):
            self.factors()
        self.fetch.side_effect = None
        self.fetch.return_value = types.SimpleNamespace(to_dict=lambda _: self.records)
        self.assertEqual(self.factors(refresh=True)[0][self.day], 4.)
        self.assertEqual(self.fetch.call_count, 2)
        self.assertNotIn('backfillFailedAt', self.payload())

    def test_cooldown_is_scoped_to_stock_and_year(self):
        self.fetch.side_effect = RuntimeError('unavailable')
        for code, year in ((self.code, 2026), (self.code, 2025), ('000001.SZ', 2026)):
            with self.assertRaises(DataError):
                self.provider.factors(code, year, {self.day}, as_of=self.clock, fill_missing=True)
        self.assertEqual(self.fetch.call_count, 3)
        with self.assertRaises(DataError):
            self.factors()
        self.assertEqual(self.fetch.call_count, 3)

    def test_missing_token_is_persisted_without_calling_sdk(self):
        with patch.dict('os.environ', {}, clear=True):
            with self.assertRaisesRegex(DataError, '未设置 TUSHARE_TOKEN.*刷新行情'):
                self.factors()
            with self.assertRaises(DataError):
                self.factors(self.new_provider())
        self.fetch.assert_not_called()
        self.assertIn('未设置 TUSHARE_TOKEN', self.payload()['backfillError'])
        self.assertNotIn('attemptedAt', self.payload())

    def test_invalid_or_incomplete_responses_never_publish_adjustment_factors(self):
        row = self.records[0]
        cases = [[], [{**row, 'ts_code': '000001.SZ'}], [{**row, 'trade_date': '20260230'}],
                 [{**row, 'trade_date': '20260107'}], [{**row, 'trade_date': 'bad'}],
                 [row, {**row, 'adj_factor': 2.}], [{'ts_code': self.code}]]
        cases += [[{**row, 'adj_factor': value}] for value in (True, 0., -1., float('nan'), float('inf'), '4')]
        for records in cases:
            with self.subTest(records=records):
                self.seed({'2024-12-31': 1.})
                self.records = records
                with self.assertRaises(DataError):
                    self.factors()
                self.assertEqual(self.payload()['factors'], {'2024-12-31': 1.})
                self.assertIn('backfillError', self.payload())

    def test_legacy_token_variable_still_supports_backfill(self):
        with patch.dict('os.environ', {'TS_TOKEN': 'legacy-secret'}, clear=True):
            self.assertEqual(self.factors()[0][self.day], 4.)
        self.assertNotIn('legacy-secret', self.cache.read_text(encoding='utf-8'))

    def test_invalid_failure_timestamp_does_not_prevent_backfill(self):
        self.seed({}, backfillFailedAt='invalid timestamp', backfillError='old failure')
        self.assertEqual(self.factors()[0][self.day], 4.)
        self.assertNotIn('backfillFailedAt', self.payload())

    def test_incomplete_response_keeps_history_and_cannot_satisfy_required_dates(self):
        self.seed({'2024-12-31': 1., self.day: 2.})
        self.records = []
        with self.assertRaisesRegex(DataError, '未覆盖全部行情日期：600900.SH 缺少 1 个交易日（2025-12-31）'):
            self.factors(dates={self.day, '2025-12-31'})
        self.assertEqual(self.payload()['factors'], {'2024-12-31': 1., self.day: 2.})
        self.assertNotIn('attemptedAt', self.payload())

    def test_one_missing_date_never_redownloads_existing_history(self):
        self.seed({'1990-01-02': 1., '2025-12-31': 2.})
        result, _ = self.factors(dates={'1990-01-02', '2025-12-31', self.day})
        self.assertEqual(result, {'1990-01-02': 1., '2025-12-31': 2., self.day: 4.})
        self.assertEqual(self.fetch.call_args.kwargs['start_date'], '20260106')
        self.assertEqual(self.fetch.call_args.kwargs['end_date'], '20260106')
        self.factors(self.new_provider(), dates=set(result), refresh=True)
        self.assertEqual(self.fetch.call_count, 1)

    def test_internal_gaps_use_their_bounds_and_preserve_valid_values_inside(self):
        self.seed({'1990-01-02': 1., '2026-01-05': 2.})
        self.records = [dict(ts_code=self.code, trade_date=day, adj_factor=value)
                        for day, value in (('20260102', 3.), ('20260105', 99.), ('20260106', 4.))]
        result, _ = self.factors(dates={'2026-01-02', '2026-01-05', self.day})
        self.assertEqual(result, {'1990-01-02': 1., '2026-01-02': 3., '2026-01-05': 2., self.day: 4.})
        self.assertEqual(self.fetch.call_args.kwargs['start_date'], '20260102')
        self.assertEqual(self.fetch.call_args.kwargs['end_date'], '20260106')
        self.assertNotIn('attemptedAt', self.payload())
        self.assertEqual(self.payload()['eveningFetchedAt'], '2026-01-05T18:00:00+08:00')

    def test_extending_history_only_fetches_the_missing_older_endpoint(self):
        self.seed({self.day: 4.})
        self.records = [dict(ts_code=self.code, trade_date='20251231', adj_factor=2.)]
        result, _ = self.factors(dates={'2025-12-31', self.day})
        self.assertEqual(result, {'2025-12-31': 2., self.day: 4.})
        self.assertEqual(self.fetch.call_args.kwargs['start_date'], '20251231')
        self.assertEqual(self.fetch.call_args.kwargs['end_date'], '20251231')

    def test_unrelated_corrupt_entries_do_not_force_an_unneeded_backfill(self):
        self.seed({self.day: 2., 'bad': float('nan')})
        result, meta = self.factors()
        self.assertEqual(result, {self.day: 2.})
        self.assertTrue(meta['factorCache'])
        self.fetch.assert_not_called()

    def test_no_required_dates_never_fetch_or_create_cache_even_after_18(self):
        for hour in (16, 18):
            result, meta = self.provider.factors(self.code, 2026, set(), as_of=self.clock.replace(hour=hour), fill_missing=True)
            self.assertEqual(result, {})
            self.assertTrue(meta['factorCache'])
        self.fetch.assert_not_called()
        self.assertFalse(self.cache.exists())

    def test_out_of_requested_range_response_does_not_pollute_the_cache(self):
        self.seed({'1990-01-02': 1.})
        self.records = [dict(ts_code=self.code, trade_date='19900102', adj_factor=99.), *self.records]
        with self.assertRaisesRegex(DataError, '无效的复权因子'):
            self.factors()
        self.assertEqual(self.payload()['factors'], {'1990-01-02': 1.})

    def test_future_missing_date_cannot_download_or_publish_future_factors(self):
        self.seed({self.day: 2.})
        self.records = [dict(ts_code=self.code, trade_date='20260107', adj_factor=4.)]
        with self.assertRaisesRegex(DataError, '尚未到期'):
            self.factors(dates={'2026-01-07'})
        self.fetch.assert_not_called()
        self.assertEqual(self.payload()['factors'], {self.day: 2.})

    def test_backfill_and_evening_update_have_separate_records_and_keep_history(self):
        self.seed({'2024-12-31': 1.})
        self.factors()
        self.clock = self.clock.replace(hour=18)
        self.factors()
        self.factors(self.new_provider(), refresh=True)
        self.assertEqual(self.fetch.call_count, 2)
        self.assertEqual(self.payload()['factors'], {'2024-12-31': 1., self.day: 4.})
        self.assertEqual(self.payload()['eveningFetchedAt'], self.clock.isoformat())
        self.assertEqual(self.payload()['backfillFetchedAt'], self.clock.replace(hour=16).isoformat())
        self.clock += dt.timedelta(days=1)
        self.factors()
        self.assertEqual(self.fetch.call_count, 3)

    def test_backfill_after_18_does_not_consume_evening_attempt(self):
        self.clock = self.clock.replace(hour=18)
        self.factors()
        self.assertIsNone(self.payload()['eveningFetchedAt'])
        self.assertNotIn('attemptedAt', self.payload())
        self.factors()
        self.assertEqual(self.fetch.call_count, 2)
        self.factors(refresh=True)
        self.assertEqual(self.fetch.call_count, 2)

    def test_failed_evening_attempt_does_not_block_backfill_or_get_overwritten(self):
        self.clock = self.clock.replace(hour=18)
        stamp = self.clock.isoformat()
        self.seed({}, attemptedAt=stamp, factorWarning='evening unavailable')
        self.factors()
        self.assertEqual(self.payload()['attemptedAt'], stamp)
        self.assertEqual(self.payload()['factorWarning'], 'evening unavailable')
        self.assertIn('factorWarning', self.factors(refresh=True)[1])
        self.assertEqual(self.fetch.call_count, 1)

    def test_failed_backfill_does_not_suppress_evening_update(self):
        self.seed({'2025-12-31': 1.})
        self.records = []
        with self.assertRaises(DataError):
            self.factors()
        self.clock = self.clock.replace(hour=18)
        self.records = [{'ts_code': self.code, 'trade_date': '20251231', 'adj_factor': 1.}]
        self.provider.factors(self.code, 2026, {'2025-12-31'}, as_of=self.clock)
        self.assertEqual(self.fetch.call_count, 2)
        self.assertNotIn('backfillFailedAt', self.payload())

    def test_default_factor_calls_keep_the_cache_only_policy_and_evening_daily_limit(self):
        with self.assertRaisesRegex(DataError, '18:00'):
            self.provider.factors(self.code, 2026, {self.day}, True, as_of=self.clock)
        self.fetch.assert_not_called()
        self.clock = self.clock.replace(hour=18)
        self.fetch.side_effect = RuntimeError('unavailable')
        for _ in range(2):
            with self.assertRaises(DataError):
                self.provider.factors(self.code, 2026, {self.day}, True, as_of=self.clock)
        self.assertEqual(self.fetch.call_count, 1)
        self.assertNotIn('backfillFailedAt', self.payload())

    def test_explicit_cache_only_returns_partial_factors_without_fetch_or_cache_write(self):
        self.seed({self.day: 2.})
        before = self.cache.read_bytes()
        self.clock = self.clock.replace(hour=18)
        result, meta = self.provider.factors(self.code, 2026, {self.day, '2026-01-07'}, True,
                                             as_of=self.clock, fill_missing=True, cache_only=True)
        self.assertEqual(result, {self.day: 2.})
        self.assertEqual(meta['factorMissing'], ['2026-01-07'])
        self.assertTrue(meta['factorCache'])
        self.fetch.assert_not_called()
        self.assertEqual(self.cache.read_bytes(), before)

    def test_concurrent_manual_requests_share_success_and_failure_including_after_18(self):
        for hour in (16, 18):
            for fail in (False, True):
                with self.subTest(hour=hour, fail=fail):
                    self.cache.unlink(missing_ok=True)
                    self.clock = self.clock.replace(hour=hour)
                    provider = self.new_provider()
                    waiting = threading.Event()

                    class ObservedLock:
                        def __init__(self):
                            self.lock = threading.Lock()
                            self.waiters = 0

                        def acquire(self, blocking=True):
                            acquired = self.lock.acquire(blocking=blocking)
                            if not blocking and not acquired:
                                self.waiters += 1
                                if self.waiters == 3:
                                    waiting.set()
                            return acquired

                        def release(self):
                            self.lock.release()

                    provider._factor_locks[(self.code, 2026)] = ObservedLock()

                    def download(**kwargs):
                        self.assertTrue(waiting.wait(5), 'concurrent requests did not reach the stock lock')
                        if fail:
                            raise RuntimeError('unavailable')
                        return types.SimpleNamespace(to_dict=lambda _: self.records)

                    self.fetch.reset_mock()
                    self.fetch.side_effect = download

                    def load(_):
                        try:
                            return self.factors(provider, refresh=True)[0]
                        except DataError as exc:
                            return str(exc)

                    with ThreadPoolExecutor(4) as pool:
                        results = list(pool.map(load, range(4)))
                    self.assertEqual(self.fetch.call_count, 1)
                    self.assertTrue(all(result == results[0] for result in results))
                    if fail:
                        self.assertIn('unavailable', results[0])
                    else:
                        self.assertEqual(results[0], {self.day: 4.})


class StockBackfillTests(BackfillFixture):
    def setUp(self):
        super().setUp()
        self.stock = {'key': '600900', 'code': self.code, 'exchange': 'sh', 'name': '测试股'}
        self.provider.catalog = lambda: {'stocks': [self.stock]}
        self.daily_path = self.root / 'vipdoc/sh/lday/sh600900.day'
        self.minute_path = self.root / 'vipdoc/sh/fzline/sh600900.lc5'
        self.daily_path.parent.mkdir(parents=True)
        self.minute_path.parent.mkdir(parents=True)
        self.daily_path.write_bytes(daily('2024-12-31', 2000) + daily('2025-12-31', 2000)
                                    + daily('2026-01-05', 2000) + daily(self.day, 1000))
        self.minute_path.write_bytes(b''.join(minute(dt.date.fromisoformat(self.day), slot, (10, 12, 9, 10))
            for slot in (*range(575, 691, 5), *range(785, 901, 5))))
        self.all_records = [{'ts_code': self.code, 'trade_date': day.replace('-', ''), 'adj_factor': value}
                            for day, value in (('2024-12-31', 1.), ('2025-12-31', 2.), ('2026-01-05', 2.), (self.day, 4.))]
        self.records = self.all_records
        self.fetch.side_effect = lambda **kwargs: types.SimpleNamespace(to_dict=lambda _: [row for row in self.records
            if kwargs['start_date'] <= row['trade_date'] <= kwargs['end_date']])

    def stock_data(self, **kwargs):
        return self.provider.stock('600900', fill_missing=True, **kwargs)

    def test_all_periods_and_adjustments_fill_dates_and_previous_close_then_reuse_cache(self):
        for period in sorted(CHART_PERIODS):
            for adjustment in ('qfq', 'hfq'):
                with self.subTest(period=period, adjustment=adjustment):
                    self.cache.unlink(missing_ok=True)
                    self.fetch.reset_mock()
                    result = self.stock_data(period=period, adjustment=adjustment)
                    self.assertTrue(result['bars'])
                    anchor = 4. if adjustment == 'qfq' else 1.
                    self.assertEqual(result['previousCloses'][self.day]['close'], 40. / anchor)
                    self.assertEqual(result['bars'][-1][5], 40. / anchor)
                    self.assertEqual(self.fetch.call_count, 1)
                    again = self.stock_data(period=period, adjustment=adjustment, refresh=True)
                    self.assertEqual(again['bars'], result['bars'])
                    self.assertEqual(self.fetch.call_count, 1)
                    if period in ('day', 'week', 'month'):
                        self.assertEqual(self.fetch.call_args.kwargs['start_date'], '20241231')
                    else:
                        self.assertEqual(self.fetch.call_args.kwargs['start_date'], '20260105')

    def test_week_and_month_charts_use_complete_paged_history_and_adjusted_baselines(self):
        def download(**kwargs):
            selected = [row for row in reversed(self.all_records)
                        if kwargs['start_date'] <= row['trade_date'] <= kwargs['end_date']][:2]
            return types.SimpleNamespace(to_dict=lambda _: selected)

        self.fetch.side_effect = download
        with patch('market_data.FACTOR_PAGE_SIZE', 2):
            for period in ('week', 'month'):
                for adjustment in ('qfq', 'hfq'):
                    with self.subTest(period=period, adjustment=adjustment):
                        self.cache.unlink(missing_ok=True)
                        self.fetch.reset_mock()
                        result = self.stock_data(period=period, adjustment=adjustment)
                        self.assertEqual(self.fetch.call_count, 2)
                        self.assertEqual(len(self.payload()['factors']), 4)
                        self.assertEqual(result['bars'][-1][5], 10. if adjustment == 'qfq' else 40.)
                        self.assertEqual(result['previousCloses'][self.day]['close'], 10. if adjustment == 'qfq' else 40.)

    def test_switching_minute_daily_adjustments_and_evening_update_keeps_history(self):
        self.records = self.all_records[-2:]
        self.stock_data()
        self.assertEqual(len(self.payload()['factors']), 2)
        self.records = self.all_records
        day = self.stock_data(period='day')
        self.assertEqual(day['bars'][0][5], 5.)
        self.assertEqual(len(self.payload()['factors']), 4)
        self.assertEqual(self.fetch.call_count, 2)
        self.assertEqual(self.stock_data(period='day', adjustment='hfq')['bars'][0][5], 20.)
        self.records = self.all_records[-2:]
        self.clock = self.clock.replace(hour=18)
        self.stock_data()
        self.assertEqual(self.fetch.call_args.kwargs['start_date'], '20241231')
        self.assertEqual(len(self.payload()['factors']), 4)
        self.assertEqual(self.stock_data(period='day')['bars'], day['bars'])
        self.assertEqual(self.fetch.call_count, 3)

    def test_missing_baseline_is_an_error_for_the_stock_interface(self):
        for period in ('30', 'day', 'week', 'month'):
            with self.subTest(period=period):
                self.cache.unlink(missing_ok=True)
                self.records = self.all_records[-1:]
                with self.assertRaisesRegex(DataError, '未覆盖全部行情日期'):
                    self.stock_data(period=period)
                self.assertEqual(self.payload()['factors'], {})

    def test_unadjusted_charts_never_read_factors_and_default_stock_calls_stay_restricted(self):
        with patch.object(self.provider, 'factors', side_effect=AssertionError('unadjusted requires no factors')):
            for period in sorted(CHART_PERIODS):
                self.assertTrue(self.stock_data(period=period, adjustment='none')['bars'])
        with self.assertRaisesRegex(DataError, '18:00'):
            self.provider.stock('600900')
        self.fetch.assert_not_called()

    def start_http(self):
        with patch('server.configure_logging', return_value=Mock()):
            handler = make_handler(self.provider, statistics=types.SimpleNamespace(clock=lambda: self.clock),
                                   periods=Mock(), indicators=Mock())
        service = LocalHTTPServer(('127.0.0.1', 0), handler)
        thread = threading.Thread(target=service.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(service.server_close)
        self.addCleanup(thread.join, 5)
        self.addCleanup(service.shutdown)
        return service

    def get(self, service, path):
        connection = http.client.HTTPConnection(*service.server_address, timeout=5)
        try:
            connection.request('GET', path)
            response = connection.getresponse()
            return response.status, json.loads(response.read())
        finally:
            connection.close()

    def test_http_chart_enables_backfill_and_refresh_bypasses_persisted_failure(self):
        service = self.start_http()
        self.fetch.side_effect = RuntimeError('backfill-secret unavailable')
        route = '/api/stocks/600900?year=2026&adjust=qfq&period=day'
        status, payload = self.get(service, route)
        self.assertEqual(status, 422)
        self.assertNotIn('bars', payload)
        self.assertIn('unavailable', payload['error'])
        self.assertNotIn('backfill-secret', payload['error'])
        self.assertNotIn('18:00', payload['error'])
        self.assertEqual(self.get(service, route)[0], 422)
        self.assertEqual(self.fetch.call_count, 1)
        self.fetch.side_effect = None
        self.fetch.return_value = types.SimpleNamespace(to_dict=lambda _: self.records)
        status, payload = self.get(service, route + '&refresh=1')
        self.assertEqual(status, 200)
        self.assertEqual(payload['bars'][0][5], 5.)
        self.assertEqual(self.fetch.call_count, 2)

    def test_only_http_chart_route_passes_the_internal_backfill_flag(self):
        service = self.start_http()
        with patch.object(self.provider, 'stock', return_value={}) as stock, \
                patch.object(self.provider, 'daily_returns', return_value={}) as returns, \
                patch.object(self.provider, 'chip_costs', return_value={}) as chips, \
                patch('server.load_strategy_context', return_value={}) as context:
            for suffix in ('', '?period=day', '?period=week', '?period=month', '?period=15'):
                self.assertEqual(self.get(service, '/api/stocks/600900' + suffix)[0], 200)
                self.assertTrue(stock.call_args.kwargs['fill_missing'])
            for suffix in ('/daily-returns', '/daily-returns?historyDays=480', '/chip-costs', '/strategy-context'):
                self.assertEqual(self.get(service, '/api/stocks/600900' + suffix)[0], 200)
            self.assertNotIn('fill_missing', returns.call_args.kwargs)
            self.assertNotIn('fill_missing', chips.call_args.kwargs)
            self.assertNotIn('fill_missing', context.call_args.kwargs)


if __name__ == '__main__':
    unittest.main()
