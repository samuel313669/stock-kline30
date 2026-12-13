import _bootstrap  # noqa: F401
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
import datetime as dt
import io
import json
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import Mock, patch

from market_data import DataError, MarketData, TZ
from refresh_factors import cached_targets, main, refresh_targets, required_dates
from runtime_support import NetworkGate, write_json_cache
from test_board_indices import daily
from test_market_data import minute


class RefreshFactorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.directory = self.home / 'factors'
        self.directory.mkdir()
        self.provider = MarketData(home=self.home, cache_dir=self.directory)
        self.provider.network_gate = NetworkGate(interval=0)
        self.clock = dt.datetime(2026, 1, 6, 18, 10, tzinfo=TZ)
        self.code = '600900.SH'
        self.day = '2026-01-05'
        self.output = []
        self.fetch = Mock(return_value=types.SimpleNamespace(to_dict=lambda _: [
            {'ts_code': self.code, 'trade_date': self.day.replace('-', ''), 'adj_factor': 2.}]))
        module = types.SimpleNamespace(pro_api=lambda *a, **k: types.SimpleNamespace(adj_factor=self.fetch))
        for mocked in (patch.dict('os.environ', {'TUSHARE_TOKEN': 'refresh-test-secret', 'TS_TOKEN': 'second-secret'}),
                       patch.dict('sys.modules', {'tushare': module}),
                       patch('refresh_factors.now', return_value=self.clock)):
            mocked.start()
            self.addCleanup(mocked.stop)

    def stock_cache(self, code=None, year=2026, factors=None):
        code = code or self.code
        path = self.directory / f'{code}-{year}.json'
        path.write_text(json.dumps({'source': 'Tushare', 'code': code,
            'fetchedAt': '2026-01-05T18:00:00+08:00', 'factors': factors or {self.day: 1.}}), encoding='utf-8')
        return path

    def day_cache(self, factors=None):
        path = self.directory / 'days' / f'{self.day}.json'
        path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps({'source': 'Tushare', 'date': self.day,
            'fetchedAt': '2026-01-05T18:00:00+08:00', 'factors': factors or {self.code: 1.}}), encoding='utf-8')
        return path

    def run_cli(self, args):
        output = io.StringIO()
        with redirect_stdout(output):
            status = main(['--cache-dir', str(self.directory), *args])
        return status, output.getvalue()

    def test_default_discovers_both_caches_and_carries_stocks_into_new_year(self):
        self.stock_cache()
        self.stock_cache(year=2025, factors={'2025-12-31': 1.})
        self.day_cache()
        for name in ('notes.json', '600900.SH-2027.json', '600900.SH-2026.json.random.tmp'):
            (self.directory / name).write_text('{}')
        (self.directory / 'days' / '2026-99-99.json').write_text('{}')
        (self.directory / 'days' / '2026-01-07.json').write_text('{}')
        stocks, days = cached_targets(self.directory, self.clock)
        self.assertEqual(stocks, {(self.code, 2025), (self.code, 2026)})
        self.assertEqual(days, {self.day})

    def test_dry_run_and_empty_directory_never_construct_provider_or_change_files(self):
        self.stock_cache()
        self.day_cache()
        before = {p: p.read_bytes() for p in self.directory.rglob('*') if p.is_file()}
        with patch('refresh_factors.MarketData', side_effect=AssertionError('must stay read-only')), \
                patch('market_data.find_tdx_home', side_effect=DataError('missing TDX')):
            status, output = self.run_cli(['--dry-run'])
        self.assertEqual(status, 0)
        self.assertIn(self.code, output)
        self.assertIn('交易日 ' + self.day, output)
        self.assertEqual(before, {p: p.read_bytes() for p in before})
        self.fetch.assert_not_called()
        with patch('refresh_factors.MarketData', side_effect=AssertionError('no cache')):
            with redirect_stdout(io.StringIO()):
                self.assertEqual(main(['--cache-dir', str(self.home / 'empty')]), 0)

    def test_before_18_force_still_refreshes_existing_cache(self):
        path = self.stock_cache()
        with patch('refresh_factors.now', return_value=self.clock.replace(hour=17, minute=59)), \
                patch('market_data.find_tdx_home', side_effect=DataError('missing TDX')):
            status, output = self.run_cli(['--force'])
        self.assertEqual(status, 0)
        self.assertNotIn('18:00前', output)
        self.assertEqual(self.fetch.call_count, 1)
        payload = json.loads(path.read_text(encoding='utf-8'))
        self.assertEqual(payload['factors'], {self.day: 2.})

    def test_default_cli_only_downloads_missing_stock_dates_and_reuses_complete_caches(self):
        path = self.stock_cache()
        snapshot = self.day_cache()
        local = self.home / 'vipdoc/sh/lday/sh600900.day'
        local.parent.mkdir(parents=True)
        local.write_bytes(daily(self.day, 1000) + daily('2026-01-06', 1000))
        self.fetch.return_value = types.SimpleNamespace(to_dict=lambda _: [
            {'ts_code': self.code, 'trade_date': '20260106', 'adj_factor': 2.}])
        original_snapshot = snapshot.read_bytes()
        with patch('market_data.find_tdx_home', return_value=self.home):
            status, output = self.run_cli([])
            self.assertEqual(status, 0)
            self.assertIn('更新 1，复用 1', output)
            updated = path.read_bytes()
            status, output = self.run_cli([])
            self.assertEqual(status, 0)
            self.assertIn('更新 0，复用 2', output)
        self.fetch.assert_called_once_with(ts_code=self.code, start_date='20260106',
                                         end_date='20260106', fields='ts_code,trade_date,adj_factor')
        self.assertEqual(json.loads(updated)['factors'], {self.day: 1., '2026-01-06': 2.})
        self.assertEqual(path.read_bytes(), updated)
        self.assertEqual(snapshot.read_bytes(), original_snapshot)

    def test_default_cli_fills_snapshot_gaps_and_new_closed_dates_from_local_calendar(self):
        first = self.day_cache()
        later = first.with_name('2026-01-07.json')
        later.write_text(first.read_text().replace(self.day, '2026-01-07'))
        local = self.home / 'vipdoc/sh/lday/sh000001.day'
        local.parent.mkdir(parents=True)
        local.write_bytes(b''.join(daily(day, 1000) for day in (
            '2026-01-02', self.day, '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09')))
        with patch('market_data.find_tdx_home', return_value=self.home), \
                patch('refresh_factors.now', return_value=self.clock.replace(day=8, hour=14)) as current_time, \
                patch('refresh_factors.fetch_day_factors', return_value={self.code: 3.}) as fetch_day:
            self.assertEqual(self.run_cli([])[0], 0)
            self.assertEqual([call.args[0] for call in fetch_day.call_args_list], ['2026-01-06'])
            current_time.return_value = self.clock.replace(day=8, hour=15)
            self.assertEqual(self.run_cli([])[0], 0)
            self.assertEqual(self.run_cli([])[0], 0)
            self.assertEqual([call.args[0] for call in fetch_day.call_args_list], ['2026-01-06', '2026-01-08'])
            self.assertEqual(self.run_cli(['--days', '2026-01-02'])[0], 0)
            self.assertEqual(fetch_day.call_args.args[0], '2026-01-02')
        self.assertEqual(json.loads(first.read_text())['factors'], {self.code: 1.})
        self.assertEqual(json.loads(later.read_text())['factors'], {self.code: 1.})
        self.assertFalse(first.with_name('2026-01-09.json').exists())

    def test_required_dates_cover_daily_history_baseline_minute_only_days_and_cached_history(self):
        self.stock_cache(factors={'2024-01-05': 1., '2026-01-05': 1.})
        daily_path = self.home / 'vipdoc/sh/lday/sh600900.day'
        daily_path.parent.mkdir(parents=True)
        daily_path.write_bytes(daily('2024-12-31', 1000) + daily('2025-12-31', 1000)
                              + daily(self.day, 1000) + daily('2026-01-07', 1000))
        minute_path = self.home / 'vipdoc/sh/fzline/sh600900.lc5'
        minute_path.parent.mkdir(parents=True)
        minute_path.write_bytes(minute(dt.date(2026, 1, 6), 575, (10, 11, 9, 10))
                               + minute(dt.date(2026, 1, 7), 575, (10, 11, 9, 10)))
        dates = required_dates(self.provider, self.code, 2026, self.clock)
        self.assertEqual(dates, {'2024-01-05', '2024-12-31', '2025-12-31', self.day, '2026-01-06'})
        self.fetch.assert_not_called()

    def test_daily_only_stock_is_created_and_force_refreshes_without_minute_files(self):
        path = self.home / 'vipdoc/sh/lday/sh600900.day'
        path.parent.mkdir(parents=True)
        path.write_bytes(daily(self.day, 1000))
        for force in (False, True):
            result = refresh_targets(self.provider, {(self.code, 2026)}, [], self.clock, self.output.append,
                                     force=force)
            self.assertEqual(result['updated'], 1)
            self.assertEqual(result['failed'], 0)
        self.assertEqual(self.fetch.call_count, 2)
        payload = json.loads((self.directory / f'{self.code}-2026.json').read_text(encoding='utf-8'))
        self.assertEqual(payload['factors'], {self.day: 2.})
        self.assertNotIn('refresh-test-secret', json.dumps(payload))

    def test_incomplete_factor_response_preserves_old_cache_and_force_retries(self):
        path = self.stock_cache()
        self.fetch.return_value = types.SimpleNamespace(to_dict=lambda _: [])
        for _ in range(2):
            result = refresh_targets(self.provider, {(self.code, 2026)}, [], self.clock, self.output.append,
                                     force=True)
            self.assertEqual(result['warnings'], 1)
        self.assertEqual(self.fetch.call_count, 2)
        self.assertEqual(json.loads(path.read_text(encoding='utf-8'))['factors'], {self.day: 1.})
        self.assertIn('未覆盖', '\n'.join(self.output))

    def test_missing_factor_coverage_is_failed_without_overwriting_old_data(self):
        path = self.stock_cache()
        local = self.home / 'vipdoc/sh/lday/sh600900.day'
        local.parent.mkdir(parents=True)
        local.write_bytes(daily(self.day, 1000) + daily('2026-01-06', 1000))
        result = refresh_targets(self.provider, {(self.code, 2026)}, [], self.clock, self.output.append)
        self.assertEqual(result['failed'], 1)
        self.assertEqual(json.loads(path.read_text(encoding='utf-8'))['factors'], {self.day: 1.})

    def test_failure_continues_other_stocks_and_days_and_hides_both_tokens(self):
        self.stock_cache()
        other = '000001.SZ'
        self.stock_cache(code=other)
        self.fetch.side_effect = RuntimeError('refresh-test-secret second-secret unavailable')
        with patch('refresh_factors.fetch_day_factors', return_value={self.code: 3.}) as fetch_day:
            result = refresh_targets(self.provider, {(self.code, 2026), (other, 2026)}, [self.day],
                                     self.clock, self.output.append, force=True)
        self.assertEqual(result['warnings'], 2)
        self.assertEqual(result['updated'], 1)
        self.assertEqual(self.fetch.call_count, 2)
        fetch_day.assert_called_once()
        output = '\n'.join(self.output)
        self.assertNotIn('refresh-test-secret', output)
        self.assertNotIn('second-secret', output)
        for cache in self.directory.glob('*.json'):
            self.assertNotIn('refresh-test-secret', cache.read_text(encoding='utf-8'))
            self.assertNotIn('second-secret', cache.read_text(encoding='utf-8'))

    def test_day_snapshot_force_retries_and_empty_response_preserves_valid_old_values(self):
        path = self.day_cache()
        with patch('refresh_factors.fetch_day_factors', return_value={}) as fetch_day:
            for _ in range(2):
                result = refresh_targets(self.provider, [], [self.day], self.clock, self.output.append, force=True)
                self.assertEqual(result['warnings'], 1)
            self.assertEqual(fetch_day.call_count, 2)
        self.assertEqual(json.loads(path.read_text(encoding='utf-8'))['factors'], {self.code: 1.})
        with patch('refresh_factors.fetch_day_factors', return_value={self.code: 2.}) as fetch_day:
            tomorrow = self.clock + dt.timedelta(days=1)
            first = refresh_targets(self.provider, [], [self.day], tomorrow, self.output.append, force=True)
            second = refresh_targets(self.provider, [], [self.day], tomorrow, self.output.append, force=True)
            self.assertEqual(first['updated'], 1)
            self.assertEqual(second['updated'], 1)
            self.assertEqual(fetch_day.call_count, 2)

    def test_incremental_snapshot_retries_empty_cache_and_failure_on_same_day(self):
        path = self.day_cache()
        payload = json.loads(path.read_text(encoding='utf-8'))
        payload['factors'] = {}
        write_json_cache(path, payload)
        with patch('refresh_factors.fetch_day_factors', side_effect=[{}, {self.code: 2.}]) as fetch_day:
            for expected in ('failed', 'updated', 'cached'):
                result = refresh_targets(self.provider, [], [self.day], self.clock, self.output.append)
                self.assertEqual(result[expected], 1)
            self.assertEqual(fetch_day.call_count, 2)
        self.assertEqual(json.loads(path.read_text(encoding='utf-8'))['factors'], {self.code: 2.})

    def test_skip_stocks_without_dates_and_fail_malformed_local_files(self):
        result = refresh_targets(self.provider, {(self.code, 2026)}, [], self.clock, self.output.append)
        self.assertEqual(result['skipped'], 1)
        path = self.home / 'vipdoc/sh/fzline/sh600900.lc5'
        path.parent.mkdir(parents=True)
        path.write_bytes(b'broken')
        result = refresh_targets(self.provider, {(self.code, 2026)}, [], self.clock, self.output.append)
        self.assertEqual(result['failed'], 1)
        self.fetch.assert_not_called()

    def test_cli_stock_scope_deduplicates_codes_and_all_also_includes_day_caches(self):
        self.day_cache()
        self.provider.catalog = lambda: {'stocks': [
            {'key': '600900', 'code': self.code}, {'key': '000001', 'code': '000001.SZ'}]}
        with patch('refresh_factors.MarketData', return_value=self.provider), \
                patch('refresh_factors.refresh_targets', return_value={'failed': 0, 'warnings': 0}) as refresh:
            self.assertEqual(self.run_cli(['600900', '600900.sh'])[0], 0)
            self.assertEqual(refresh.call_args.args[1:3], ({(self.code, 2026)}, set()))
            self.assertEqual(self.run_cli(['--all'])[0], 0)
            self.assertEqual(refresh.call_args.args[1:3], (
                {(self.code, 2026), ('000001.SZ', 2026)}, {self.day}))
            refresh.reset_mock()
            status, output = self.run_cli(['600900.SZ'])
            self.assertEqual(status, 1)
            self.assertIn('未找到股票', output)
            refresh.assert_not_called()

    def test_cli_default_and_day_only_work_without_tdx_and_warnings_have_failure_exit_code(self):
        self.stock_cache()
        self.day_cache()
        with patch('market_data.find_tdx_home', side_effect=DataError('missing TDX')), \
                patch('refresh_factors.refresh_targets', return_value={'failed': 0, 'warnings': 1}) as refresh:
            self.assertEqual(self.run_cli([])[0], 1)
            self.assertEqual(refresh.call_args.args[1:3], ({(self.code, 2026)}, {self.day}))
            self.assertEqual(self.run_cli(['--days', '2026-01-06'])[0], 1)
            self.assertEqual(refresh.call_args.args[1:3], (set(), {'2026-01-06'}))

    def test_cli_rejects_invalid_future_days_and_ambiguous_stock_scope(self):
        for args in (['--days', '20260105'], ['--days', '2026-02-30'],
                     ['--days', '2026-01-07'], ['--all', '600900']):
            with self.subTest(args=args), redirect_stdout(io.StringIO()), \
                    patch('sys.stderr', new_callable=io.StringIO):
                with self.assertRaises(SystemExit) as error:
                    main(['--cache-dir', str(self.directory), *args])
                self.assertEqual(error.exception.code, 2)
        self.fetch.assert_not_called()


class CacheWriteTests(unittest.TestCase):
    def test_independent_writers_produce_complete_json_and_clean_up_temporary_files(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'factors' / 'cache.json'
            payloads = [{'source': 'Tushare', 'writer': index, 'values': [index] * 1000} for index in range(16)]
            with ThreadPoolExecutor(4) as pool:
                list(pool.map(lambda payload: write_json_cache(path, payload), payloads))
            self.assertIn(json.loads(path.read_text(encoding='utf-8')), payloads)
            self.assertEqual(list(path.parent.glob('*.tmp')), [])
            before = path.read_bytes()
            with self.assertRaises(ValueError):
                write_json_cache(path, {'value': float('nan')}, allow_nan=False)
            self.assertEqual(path.read_bytes(), before)
            self.assertEqual(list(path.parent.glob('*.tmp')), [])


if __name__ == '__main__':
    unittest.main()
