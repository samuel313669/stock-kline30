import _bootstrap  # noqa: F401
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

from factor_cache import historical_factor_fingerprints, import_factor_files
from runtime_support import file_fingerprints


class FactorImportTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        self.path = self.directory / '000001.SZ-2026.json'
        self.db = sqlite3.connect(self.directory / 'factors.sqlite')
        self.addCleanup(self.db.close)
        self.db.executescript('''
            CREATE TABLE factors (code TEXT, date TEXT, value REAL, fetched TEXT, PRIMARY KEY(code,date));
            CREATE INDEX factors_date ON factors(date);
            CREATE TABLE factor_imports (path TEXT PRIMARY KEY, signature TEXT, dates TEXT);
        ''')
        self.days = {'2026-01-05', '2026-01-06'}
        self.seed(dict.fromkeys(self.days, 1.))

    def seed(self, factors, **fields):
        self.path.write_text(json.dumps({'source': 'Tushare', 'code': '000001.SZ',
            'fetchedAt': '2026-01-06T18:00:00+08:00', 'factors': factors, **fields}), encoding='utf-8')

    def run_import(self, dates=None, **options):
        import_factor_files(self.db, {self.path: ('000001.SZ', dates)}, **options)

    def values(self):
        return dict(self.db.execute('SELECT date,value FROM factors'))

    def test_historical_dependencies_scan_once_and_track_additions_updates_and_removal(self):
        old = self.directory / '000001.SZ-2010.json'
        old.write_text('old', encoding='utf-8')
        unrelated = self.directory / '000002.SZ-2026.json'
        unrelated.write_text('unrelated', encoding='utf-8')
        import os
        scandir = os.scandir
        with patch('factor_cache.os.scandir', wraps=scandir) as scans:
            first = historical_factor_fingerprints(self.directory, ['000001.SZ', '000003.SZ'])
        self.assertEqual(scans.call_count, 1)
        self.assertEqual(set(first), {str(old), str(self.path)})
        old.write_text('updated content', encoding='utf-8')
        created = self.directory / '000003.SZ-2009.json'
        created.write_text('new', encoding='utf-8')
        self.path.unlink()
        second = historical_factor_fingerprints(self.directory, ['000001.SZ', '000003.SZ'])
        self.assertNotEqual(first[str(old)], second[str(old)])
        self.assertEqual(set(second), {str(old), str(created)})
        self.assertEqual(historical_factor_fingerprints(self.directory / 'missing', ['000001.SZ']), {})

    def test_unchanged_imports_skip_parsing_and_writes_after_reopening_database(self):
        self.run_import()
        self.db.close()
        self.db = sqlite3.connect(self.directory / 'factors.sqlite')
        self.addCleanup(self.db.close)
        with patch.object(Path, 'read_text', side_effect=AssertionError('unchanged file read')):
            self.run_import()
        self.assertEqual(self.db.total_changes, 0)
        self.assertEqual(self.values(), dict.fromkeys(self.days, 1.))

    def test_unchanged_file_extends_imported_dates_without_losing_prior_coverage(self):
        self.run_import({'2026-01-05'})
        self.assertEqual(self.values(), {'2026-01-05': 1.})
        self.run_import(self.days)
        self.assertEqual(self.values(), dict.fromkeys(self.days, 1.))
        with patch.object(Path, 'read_text', side_effect=AssertionError('covered dates read')):
            self.run_import({'2026-01-06'})
        self.run_import()  # Partial imports must not suppress a full import.
        self.assertEqual(self.db.execute('SELECT dates FROM factor_imports').fetchone()[0], '*')

    def test_changed_file_reimports_equal_timestamp_only_when_requested(self):
        self.run_import(self.days, replace_equal=True)
        self.seed(dict.fromkeys(self.days, 12.))
        self.run_import(self.days, replace_equal=True)
        self.assertEqual(self.values(), dict.fromkeys(self.days, 12.))
        self.seed(dict.fromkeys(self.days, 123.))
        self.run_import()
        self.assertEqual(self.values(), dict.fromkeys(self.days, 12.))
        self.seed(dict.fromkeys(self.days, 1234.), fetchedAt='2026-01-07T18:00:00+08:00')
        self.run_import()
        self.assertEqual(self.values(), dict.fromkeys(self.days, 1234.))

    def test_cleared_import_metadata_restores_factors_after_date_snapshot_replacement(self):
        self.run_import()
        with self.db:
            self.db.execute('DELETE FROM factors')
            self.db.execute('DELETE FROM factor_imports')
        self.run_import()
        self.assertEqual(self.values(), dict.fromkeys(self.days, 1.))

    def test_missing_corrupt_wrong_identity_and_invalid_values_are_not_imported(self):
        self.path.unlink()
        self.run_import()
        self.path.write_text('corrupt', encoding='utf-8')
        self.run_import()
        self.seed(dict.fromkeys(self.days, 1.), code='000002.SZ')
        self.run_import()
        self.assertEqual(self.values(), {})
        self.seed({'2026-01-05': float('nan'), '2026-01-06': 0, 'bad-date': 5, '2026-01-07': 2.})
        self.run_import()
        self.assertEqual(self.values(), {'2026-01-07': 2.})

    def test_file_changed_during_read_does_not_publish_partial_import(self):
        read = Path.read_text

        def changed(path, *args, **kwargs):
            original = read(path, *args, **kwargs)
            self.seed(dict.fromkeys(self.days, 123.))
            return original

        with patch.object(Path, 'read_text', changed):
            self.run_import()
        self.assertEqual(self.values(), {})
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM factor_imports').fetchone()[0], 0)
        self.run_import()
        self.assertEqual(self.values(), dict.fromkeys(self.days, 123.))

    def test_cancelled_batch_rolls_back_import_coverage_and_can_retry(self):
        other = self.directory / '000002.SZ-2026.json'
        other.write_text(json.dumps({'source': 'Tushare', 'code': '000002.SZ',
            'fetchedAt': '2026-01-06T18:00:00+08:00', 'factors': dict.fromkeys(self.days, 2.)}), encoding='utf-8')
        requests = {self.path: ('000001.SZ', None), other: ('000002.SZ', None)}
        calls = []

        def cancelled():
            calls.append(True)
            if len(calls) == 2:
                raise RuntimeError('cancelled')

        with self.assertRaisesRegex(RuntimeError, 'cancelled'):
            import_factor_files(self.db, requests, check=cancelled)
        self.assertEqual(self.values(), {})
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM factor_imports').fetchone()[0], 0)
        self.assertIn('factors_date', {row[1] for row in self.db.execute('PRAGMA index_list(factors)')})
        import_factor_files(self.db, requests)
        self.assertEqual(self.db.execute('SELECT COUNT(*) FROM factors').fetchone()[0], 4)
        self.assertIn('factors_date', {row[1] for row in self.db.execute('PRAGMA index_list(factors)')})


class FileFingerprintTests(unittest.TestCase):
    def test_batch_matches_stat_for_existing_missing_created_and_deleted_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            existing = directory / 'existing.json'
            missing = directory / 'missing.json'
            absent_directory = directory / 'absent' / 'cache.json'
            paths = [existing, missing, absent_directory]
            existing.write_text('data', encoding='utf-8')
            for step in range(3):
                fingerprints = file_fingerprints(paths)
                for path in paths:
                    stat = path.stat() if path.exists() else None
                    self.assertEqual(fingerprints[str(path)], [stat.st_size, stat.st_mtime_ns] if stat else None)
                if step == 0:
                    missing.write_text('new data', encoding='utf-8')
                    existing.write_text('changed data', encoding='utf-8')
                elif step == 1:
                    existing.unlink()
