import _bootstrap  # noqa: F401
import datetime as dt
from contextlib import closing
import json
import hashlib
import io
import os
import sqlite3
import struct
import time
import threading
import unittest
from unittest.mock import Mock, patch
import urllib.request

from market_data import DataError, TZ
from quote_analysis import AnalysisProcessError, QuoteAnalysis, daily_date
import test_quotes as fixtures
from test_quotes import daily, minute


class QuoteAnalysisTests(unittest.TestCase):
    write = fixtures.QuoteTests.write
    factors = fixtures.QuoteTests.factors

    def setUp(self):
        fixtures.QuoteTests.setUp(self)
        self.clock = dt.datetime(2026, 6, 1, 16, tzinfo=TZ)
        start = dt.date(2025, 12, 15)
        self.days = [(start + dt.timedelta(days=i)).isoformat() for i in range(100)
                     if (start + dt.timedelta(days=i)).weekday() < 5]
        self.write("lday", "000001", b"".join(daily(day, 1000 + i * 10) for i, day in enumerate(self.days)))
        self.analysis = QuoteAnalysis(self.quotes, max_workers=4)
        self.addCleanup(self.analysis.close)

    def run_job(self, **options):
        payload = {"codes": [{"key": "000001"}], "adjust": "none", **options}
        job = self.analysis.start(payload)
        deadline = time.monotonic() + 12
        while job["status"] in ("queued", "running") and time.monotonic() < deadline:
            time.sleep(.02)
            job = self.analysis.status(job["id"])
        self.assertEqual(job["status"], "complete", job)
        result = self.analysis.results(job["id"])
        return result, result["rows"][0]

    def wait_job(self, analysis, identity):
        self.assertTrue(analysis.jobs[identity]["done"].wait(12), "analysis workers did not stop")
        return analysis.results(identity, limit=1000)

    def many_stocks(self, count=96):
        self.stocks[:] = [{"key": f"{i + 1:06}", "code": f"{i + 1:06}.SZ", "exchange": "sz", "name": str(i)}
                          for i in range(count)]
        for stock in self.stocks:
            self.write("lday", stock["key"], b"".join(daily(day, 1000 + i * 10) for i, day in enumerate(self.days)))
        return [{"key": stock["key"]} for stock in self.stocks]

    def test_parallel_matches_serial_across_dates_adjustments_and_missing_data(self):
        codes = self.many_stocks(65) + [{"key": "missing"}, {"key": "index-industry-test"}]
        for stock in self.stocks:
            self.factors(code=stock["code"], **{day: 1 if i < 39 else 2 for i, day in enumerate(self.days)
                                              if stock["key"] != "000002" or i != 40})
        self.write("lday", "000003", b"".join(daily(day) for i, day in enumerate(self.days) if i != 40))
        self.write("lday", "000004", b"".join(daily(day) for day in self.days[-3:]))
        serial = QuoteAnalysis(self.quotes, max_workers=1)
        self.addCleanup(serial.close)
        for day in (self.days[10], self.days[40], self.days[-1]):
            for adjust in ("none", "qfq", "hfq"):
                with self.subTest(day=day, adjust=adjust):
                    payload = {"codes": codes, "date": day, "adjust": adjust, "metricIds": ["macd", "volume"]}
                    expected = self.wait_job(serial, serial.start(payload)["id"])
                    actual = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
                    self.assertEqual(actual["status"], "complete", actual)
                    self.assertEqual(actual["rows"], expected["rows"])
                    self.assertEqual(actual["completed"], len(codes))
        self.provider.stock.assert_not_called()
        self.provider.factors.assert_not_called()

    def test_factor_reads_are_batched_and_preserve_resolver_priority(self):
        codes = self.many_stocks(129)
        for stock in self.stocks:
            self.factors(code=stock["code"], **{day: 1 for day in self.days})
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("CREATE TABLE factors(code,date,value,fetched,PRIMARY KEY(code,date))")
            db.execute("INSERT INTO factors VALUES (?,?,?,?)", (self.stocks[0]["code"], self.days[-1], 2, "2026-01-05T18:00:00+08:00"))
        with patch.object(self.quotes, "_factors", wraps=self.quotes._factors) as factors:
            result = self.wait_job(self.analysis, self.analysis.start({"codes": codes, "adjust": "qfq"})["id"])
        self.assertEqual(result["status"], "complete")
        self.assertEqual(sorted(len(call.args[0]) for call in factors.call_args_list), [1, 1] + [32] * 8)
        self.assertTrue(all(row["windows"]["3"] for row in result["rows"]))
        last = len(self.days) - 1
        self.assertAlmostEqual(result["rows"][0]["windows"]["3"]["changePct"],
                               ((1000 + last * 10) * 2 / (1000 + (last - 3) * 10) - 1) * 100)

    def test_default_pool_limit_and_cache_hits_do_not_launch_compute_processes(self):
        for cpus, expected in ((None, 1), (2, 2), (8, 8), (16, 12), (24, 12)):
            with patch.dict(os.environ, {"QUOTE_ANALYSIS_WORKERS": ""}), patch("quote_analysis.os.cpu_count", return_value=cpus):
                analysis = QuoteAnalysis(self.quotes)
                self.assertEqual(analysis.max_workers, expected)
                analysis.close()
        self.run_job()
        with patch.object(self.analysis, "_launch", side_effect=AssertionError("cache hit launched Node")):
            result, _ = self.run_job()
        self.assertEqual(result["cached"], 1)

    def test_background_prewarm_reuses_normal_results_and_does_not_change_calculations(self):
        codes = self.many_stocks(3)
        for stock in self.stocks:
            self.factors(code=stock["code"], **{day: 1 for day in self.days})
        payload = {"codes": codes, "date": self.days[-2], "adjust": "qfq", "metricIds": ["macd", "volume"]}
        self.wait_job(self.analysis, self.analysis.start({**payload, "date": self.days[-1]})["id"])
        saved_results, saved_fast = dict(self.analysis.cache), dict(self.analysis.fast_cache)
        warm = self.wait_job(self.analysis, self.analysis.start({**payload, "background": True})["id"])
        self.assertEqual(warm["status"], "complete", warm)
        self.assertTrue(warm["background"])
        self.assertNotIn("_expiry", warm)
        json.dumps(warm)
        self.assertEqual(dict(self.analysis.cache), saved_results)
        self.assertEqual(dict(self.analysis.fast_cache), saved_fast)
        self.assertTrue(any(key[0] == "prewarm-fast" for key in self.analysis.memory.entries))
        with patch.object(self.analysis, "_launch", side_effect=AssertionError("warmed date recomputed")):
            actual = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
        self.assertFalse(actual["background"])
        self.assertEqual(actual["cached"], len(codes))
        self.assertEqual(actual["rows"], warm["rows"])
        self.write("lday", "000001", b"".join(daily(day, 2000 + i * 10) for i, day in enumerate(self.days)))
        updated = self.wait_job(self.analysis, self.analysis.start({**payload, "background": True})["id"])
        with patch.object(self.analysis, "_launch", side_effect=AssertionError("old foreground input hid a valid prewarm result")):
            actual = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
        self.assertEqual(actual["cached"], len(codes))
        self.assertEqual(actual["rows"], updated["rows"])

    def test_background_chip_cost_results_use_the_fully_validated_cache(self):
        payload = {"codes": [{"key": "000001"}], "date": self.days[-2], "adjust": "none", "metricIds": ["chipCost"]}
        warm = self.wait_job(self.analysis, self.analysis.start({**payload, "background": True})["id"])
        self.assertEqual(warm["status"], "complete", warm)
        with patch.object(self.analysis, "_launch", side_effect=AssertionError("validated chip result recomputed")):
            actual = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
        self.assertEqual(actual["status"], "complete", actual)
        self.assertEqual(actual["cached"], 1)
        self.assertEqual(actual["rows"], warm["rows"])

    def test_foreground_preempts_two_background_lanes_without_waiting_for_them(self):
        codes = self.many_stocks(65)
        self.analysis.catalog()
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        exchange = self.analysis._exchange
        active = 0

        def blocked(process, command):
            nonlocal active
            if self.analysis.local.job["background"]:
                with self.analysis.lock:
                    active += 1
                    if active == 2:
                        entered.set()
                release.wait(10)
            return exchange(process, command)

        payload = {"codes": codes, "date": self.days[-1], "adjust": "none"}
        with patch.object(self.analysis, "_exchange", side_effect=blocked):
            warm = self.analysis.start({**payload, "background": True})
            self.assertTrue(entered.wait(5))
            self.assertEqual(len(self.analysis.jobs[warm["id"]]["processes"]), 2)
            with self.assertRaisesRegex(DataError, "暂不预热"):
                self.analysis.start({**payload, "background": True})
            current = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
            self.assertEqual(current["status"], "complete", current)
            self.assertEqual(current["completed"], len(codes))
            self.assertFalse(self.analysis.jobs[warm["id"]]["done"].is_set())
            cancelled = self.analysis.status(warm["id"])
            self.assertEqual((cancelled["status"], cancelled["completed"]), ("cancelled", 0))
            release.set()
            stopped = self.wait_job(self.analysis, warm["id"])
        self.assertEqual((stopped["status"], stopped["completed"]), ("cancelled", 0))
        self.assertFalse(self.analysis.jobs[warm["id"]]["processes"])

    def test_background_waits_for_quote_requests_and_cancels_on_foreground_quote_scope(self):
        self.analysis.catalog()
        payload = {"codes": [{"key": "000001"}], "date": self.days[-1], "background": True, "adjust": "none"}
        with self.analysis.foreground(), patch.object(self.analysis, "_launch", side_effect=AssertionError("busy prewarm launched Node")):
            with self.assertRaisesRegex(DataError, "暂不预热"):
                self.analysis.start(payload)
        self.assertEqual(self.analysis.foreground_requests, 0)
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        daily_reader = self.analysis._daily

        def blocked(*args):
            entered.set(); release.wait(10)
            return daily_reader(*args)

        with patch.object(self.analysis, "_daily", side_effect=blocked):
            warm = self.analysis.start(payload)
            self.assertTrue(entered.wait(5))
            with self.analysis.foreground():
                self.assertEqual(self.analysis.status(warm["id"])["status"], "cancelled")
            release.set()
            self.wait_job(self.analysis, warm["id"])
        self.assertFalse(self.analysis.memory.entries)
        for value in ("yes", 1, None):
            with self.assertRaisesRegex(DataError, "background"):
                self.analysis.start({**payload, "background": value})
        for extra in ({"date": "latest"}, {"fields": []}):
            with self.assertRaisesRegex(DataError, "已收盘交易日"):
                self.analysis.start({**payload, **extra})
        disabled = QuoteAnalysis(self.quotes, cache_mb=0)
        self.addCleanup(disabled.close)
        with self.assertRaisesRegex(DataError, "输入缓存已关闭"):
            disabled.start(payload)

    def test_background_timeout_cleans_up_and_does_not_cache_cancelled_work(self):
        self.analysis.catalog()
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        original = self.analysis._daily

        def blocked(*args):
            entered.set(); release.wait(10)
            return original(*args)

        with patch("quote_analysis.BACKGROUND_TIMEOUT", .08), patch.object(self.analysis, "_daily", side_effect=blocked):
            warm = self.analysis.start({"codes": [{"key": "000001"}], "date": self.days[-1], "adjust": "none", "background": True})
            self.assertTrue(entered.wait(5))
            self.assertTrue(self.analysis.jobs[warm["id"]]["cancel"].wait(2))
            release.set()
            result = self.wait_job(self.analysis, warm["id"])
        self.assertEqual((result["status"], result["completed"]), ("cancelled", 0))
        self.assertFalse(self.analysis.cache)
        self.assertFalse(self.analysis.fast_cache)
        self.assertFalse(self.analysis.memory.entries)
        self.assertTrue(self.analysis.jobs[warm["id"]]["_expiry"].finished.is_set())

    def test_worker_environment_override_validation_and_explicit_priority(self):
        for value, expected in (("8", 8), ("24", 24), ("64", 64), (" 12 ", 12)):
            with patch.dict(os.environ, {"QUOTE_ANALYSIS_WORKERS": value}):
                analysis = QuoteAnalysis(self.quotes)
                self.assertEqual(analysis.max_workers, expected)
                analysis.close()
        for value in ("0", "65", "-1", "1.5", "invalid"):
            with patch.dict(os.environ, {"QUOTE_ANALYSIS_WORKERS": value}):
                with self.assertRaisesRegex(DataError, "并发数"):
                    QuoteAnalysis(self.quotes)
                analysis = QuoteAnalysis(self.quotes, max_workers=4)
                self.assertEqual(analysis.max_workers, 4)
                analysis.close()
        for value in (0, 65, True, 1.5):
            with self.assertRaisesRegex(DataError, "并发数"):
                QuoteAnalysis(self.quotes, max_workers=value)

    def test_memory_budget_configuration_and_eviction(self):
        from quote_memory import QuoteMemory
        for value, expected in (("", 4096), ("0", 0), ("8192", 8192), (" 64 ", 64)):
            with patch.dict(os.environ, {"QUOTE_ANALYSIS_CACHE_MB": value}):
                analysis = QuoteAnalysis(self.quotes)
                self.assertEqual(analysis.memory.info()["capacityBytes"], expected * 1024 * 1024)
                analysis.close()
        for value in ("-1", "65537", "invalid", "1.5"):
            with patch.dict(os.environ, {"QUOTE_ANALYSIS_CACHE_MB": value}):
                with self.assertRaisesRegex(DataError, "内存缓存"):
                    QuoteAnalysis(self.quotes)
                analysis = QuoteAnalysis(self.quotes, cache_mb=1)
                analysis.close()
        for value in (True, 1.5, -1, 65537):
            with self.assertRaisesRegex(DataError, "内存缓存"):
                QuoteAnalysis(self.quotes, cache_mb=value)
        memory = QuoteMemory(10)
        first = {"saved": 1}
        memory.put("first", first, 6)
        memory.put("second", {}, 4)
        self.assertIs(memory.get("first"), first)
        memory.put("third", {}, 4)
        self.assertIsNone(memory.get("second"))
        self.assertEqual(memory.info()["usedBytes"], 10)
        memory.put("first", {}, 11)
        self.assertIsNone(memory.get("first"))
        self.assertEqual(first, {"saved": 1})  # Eviction preserves in-flight references.
        memory.clear()
        self.assertEqual(memory.info()["usedBytes"], 0)

    def test_adjacent_dates_reuse_inputs_and_eviction_keeps_results_identical(self):
        codes = self.many_stocks(3)
        for stock in self.stocks:
            self.factors(code=stock["code"], **{day: 1 if i < 39 else 2 for i, day in enumerate(self.days) if i != 40})
        reference = QuoteAnalysis(self.quotes, max_workers=1, cache_mb=0)
        self.addCleanup(reference.close)
        ids = [metric["id"] for metric in self.analysis.catalog()["metrics"]]
        for adjustment in ("qfq", "hfq", "none"):
            for day in (self.days[-2], self.days[-1], self.days[40], self.days[10]):
                payload = {"codes": codes, "date": day, "adjust": adjustment, "metricIds": ids}
                expected = self.wait_job(reference, reference.start(payload)["id"])
                if adjustment == "qfq" and day == self.days[-1]:
                    with patch.object(self.quotes, "_factors", side_effect=AssertionError("adjacent date reloaded factors")), \
                            patch.object(self.quotes, "_read", side_effect=AssertionError("adjacent date reread daily files")):
                        actual = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
                else:
                    actual = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
                self.assertEqual(actual["status"], "complete", actual.get("error"))
                self.assertEqual(actual["rows"], expected["rows"], (adjustment, day))
        self.assertGreater(self.analysis.memory.info()["usedBytes"], 0)
        self.analysis.memory.clear()
        self.analysis.memory.capacity = 1  # Inputs larger than the budget are recomputed.
        payload = {"codes": codes, "date": self.days[41], "adjust": "qfq", "metricIds": ids}
        expected = self.wait_job(reference, reference.start(payload)["id"])
        actual = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
        self.assertEqual(actual["rows"], expected["rows"])
        self.assertEqual(self.analysis.memory.info()["usedBytes"], 0)

    def test_cached_factor_absences_invalidate_after_json_update(self):
        for day in (self.days[-2], self.days[-1]):
            _, row = self.run_job(date=day, adjust="qfq")
            self.assertIsNone(row["windows"]["3"])
        self.factors(**{day: 1 for day in self.days})
        _, row = self.run_job(date=self.days[-1], adjust="qfq")
        self.assertIsNotNone(row["windows"]["3"])
        self.assertIsNotNone(row["indicators"]["macd"]["state"])

    def test_transient_factor_read_failure_does_not_poison_memory_or_result_caches(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("CREATE TABLE factors(code,date,value,fetched,PRIMARY KEY(code,date))")
            db.executemany("INSERT INTO factors VALUES (?,?,?,?)",
                           [("000001.SZ", day, 1, "2026-06-01T18:00:00+08:00") for day in self.days])
        with patch("quotes.sqlite3.connect", side_effect=sqlite3.OperationalError("database is locked")):
            _, row = self.run_job(date=self.days[-1], adjust="qfq")
        self.assertIsNone(row["windows"]["3"])
        self.assertFalse(self.analysis.cache)
        self.assertFalse(self.analysis.fast_cache)
        self.assertIsNone(self.analysis.memory.get(("factors", "000001.SZ")))
        _, row = self.run_job(date=self.days[-1], adjust="qfq")
        self.assertIsNotNone(row["windows"]["3"])
        self.assertIsNotNone(row["indicators"]["macd"]["state"])

    def test_transient_json_read_failure_retries_without_file_change(self):
        from pathlib import Path
        self.factors(**{day: 1 for day in self.days})
        read_text = Path.read_text

        def unavailable(path, *args, **kwargs):
            if path.name.startswith("000001.SZ-"):
                raise PermissionError("temporarily unavailable")
            return read_text(path, *args, **kwargs)

        with patch.object(Path, "read_text", unavailable):
            _, row = self.run_job(date=self.days[-1], adjust="qfq")
        self.assertIsNone(row["windows"]["3"])
        self.assertFalse(self.analysis.fast_cache)
        _, row = self.run_job(date=self.days[-1], adjust="qfq")
        self.assertIsNotNone(row["windows"]["3"])

    def test_cancel_during_factor_read_does_not_fill_input_cache(self):
        self.factors(**{day: 1 for day in self.days})
        self.analysis.catalog()
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        resolver = self.quotes._factors

        def blocked(*args, **kwargs):
            entered.set()
            release.wait(10)
            return resolver(*args, **kwargs)

        with patch.object(self.quotes, "_factors", side_effect=blocked):
            job = self.analysis.start({"codes": [{"key": "000001"}], "date": self.days[-1], "adjust": "qfq"})
            self.assertTrue(entered.wait(5))
            self.analysis.cancel(job["id"])
            release.set()
            result = self.wait_job(self.analysis, job["id"])
        self.assertEqual((result["status"], result["completed"]), ("cancelled", 0))
        self.assertFalse(self.analysis.cache)
        self.assertFalse(self.analysis.fast_cache)
        self.assertEqual(self.analysis.memory.info()["entries"], 0)

    def test_twelve_and_twenty_four_pipelines_share_the_limit_across_jobs(self):
        for workers in (12, 24):
            with self.subTest(workers=workers):
                codes = self.many_stocks(workers)
                analysis = QuoteAnalysis(self.quotes, max_workers=workers)
                self.addCleanup(analysis.close)
                analysis.catalog()
                entered, release = threading.Event(), threading.Event()
                self.addCleanup(release.set)
                processes = set()
                original = analysis._exchange

                def blocked(process, command):
                    with analysis.lock:
                        processes.add(process)
                        if len(processes) == workers:
                            entered.set()
                    release.wait(10)
                    return original(process, command)

                with patch.object(analysis, "_exchange", side_effect=blocked):
                    first = analysis.start({"codes": codes, "adjust": "none"})
                    self.assertTrue(entered.wait(8), "compute pipelines did not reach the configured limit")
                    second = analysis.start({"codes": codes, "adjust": "none"})
                    for job in (first, second):
                        self.assertEqual(analysis.cancel(job["id"])["status"], "cancelled")
                    release.set()
                    for job in (first, second):
                        result = self.wait_job(analysis, job["id"])
                        self.assertEqual((result["completed"], result["rows"]), (0, []))
                self.assertEqual(len(processes), workers)
                self.assertTrue(all(process.poll() is not None and process.stdin.closed and process.stdout.closed for process in processes))
                self.assertFalse(analysis.cache)
                self.assertFalse(analysis.fast_cache)

    def test_bulk_daily_conversion_preserves_invalid_rows_amounts_and_uint_volume(self):
        invalid = bytearray(daily("2026-03-03"))
        struct.pack_into("<I", invalid, 8, 500)
        amount = 123.456
        self.write("lday", "000001", b"".join([
            daily("2026-02-26", amount=float("inf")), daily("2026-02-27", volume=4294967295, amount=float("nan")),
            daily("2026-02-30"), daily("2026-03-02", amount=-1), invalid, daily("2026-03-04", amount=amount)]))
        raw, actual, provisional, _ = self.analysis._daily(self.stocks[0], self.clock, "2026-03-04")
        self.assertNotIn("2026-02-30", raw)
        for day in ("2026-02-26", "2026-02-27", "2026-03-02", "2026-03-03"):
            self.assertIsNone(raw[day]["amount"])
        self.assertEqual(raw["2026-02-27"]["v"], 4294967295)
        self.assertIsNone(raw["2026-03-03"]["c"])
        self.assertIsNone(raw["2026-03-03"]["v"])
        self.assertEqual(raw["2026-03-04"]["amount"], struct.unpack("<f", struct.pack("<f", amount))[0])
        self.assertEqual(raw["2026-03-04"]["c"], 10)
        self.assertEqual(actual, "2026-03-04T15:00:00+08:00")
        self.assertFalse(provisional)

    def test_adjusted_series_reuse_across_metrics_and_parameters_skips_preparation(self):
        self.factors(**{day: 1 for day in self.days})
        target = self.days[-1]
        self.run_job(date=target, adjust="qfq", metricIds=["macd"])
        reference = QuoteAnalysis(self.quotes, max_workers=1, cache_mb=0)
        self.addCleanup(reference.close)
        for parameters in ({}, {"priceSources": {"default": "open", "overrides": {}}}):
            payload = {"codes": [{"key": "000001"}], "date": target, "adjust": "qfq",
                       "metricIds": ["rsi:6", "kdj", "atr", "volume", "amount"], "parameters": parameters}
            expected = self.wait_job(reference, reference.start(payload)["id"])
            with patch.object(self.analysis, "_daily", side_effect=AssertionError("cached prices rebuilt daily records")), \
                    patch.object(self.analysis, "_adjust_values", side_effect=AssertionError("cached prices adjusted again")):
                actual = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
            self.assertEqual(actual["status"], "complete", actual.get("error"))
            self.assertEqual(actual["rows"], expected["rows"])
            self.assertEqual(actual["cached"], 0)  # A price-cache hit still computes the new indicators.

    def test_adjusted_series_extend_rewind_and_anchor_changes_match_uncached(self):
        self.factors(**{day: 1 if i < 50 else 2 for i, day in enumerate(self.days)})
        reference = QuoteAnalysis(self.quotes, max_workers=1, cache_mb=0)
        self.addCleanup(reference.close)
        for index, metrics, changed_days in ((49, ["macd"], 50), (50, ["macd"], 51),
                                             (51, ["macd"], 1), (50, ["macd", "kdj"], 0),
                                             (51, ["macd", "kdj"], 1)):
            payload = {"codes": [{"key": "000001"}], "date": self.days[index], "adjust": "qfq", "metricIds": metrics}
            expected = self.wait_job(reference, reference.start(payload)["id"])
            with patch.object(self.analysis, "_adjust_values", wraps=self.analysis._adjust_values) as adjusted:
                actual = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
            self.assertEqual(actual["status"], "complete", actual.get("error"))
            self.assertEqual(actual["rows"], expected["rows"])
            self.assertEqual(sum(len(call.args[1]) for call in adjusted.call_args_list), changed_days)

    def test_adjusted_series_factor_file_and_calendar_changes_invalidate_prices(self):
        self.write("lday", "000001", b"".join(daily(day, 1000 + i * 10) for i, day in enumerate(self.days) if i != 40))
        calendar_path = self.provider.home / "vipdoc/sh/lday/sh000001.day"
        calendar_path.parent.mkdir(parents=True)
        calendar_path.write_bytes(b"".join(daily(day) for i, day in enumerate(self.days) if i != 40))
        self.factors(**{day: 1 for day in self.days})
        reference = QuoteAnalysis(self.quotes, max_workers=1, cache_mb=0)
        self.addCleanup(reference.close)

        def compare():
            payload = {"codes": [{"key": "000001"}], "date": self.days[-1], "adjust": "qfq", "metricIds": ["macd", "volume"]}
            expected = self.wait_job(reference, reference.start(payload)["id"])
            actual = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
            self.assertEqual(actual["status"], "complete", actual.get("error"))
            self.assertEqual(actual["rows"], expected["rows"])
            return actual["rows"][0]

        original = compare()
        self.factors(**{day: 3 if i == 38 else 1 for i, day in enumerate(self.days)})
        with patch.object(self.analysis, "_adjust_values", wraps=self.analysis._adjust_values) as adjusted:
            changed_factors = compare()
        self.assertTrue(adjusted.called)
        self.assertNotEqual(original["windows"], changed_factors["windows"])
        calendar_path.write_bytes(b"".join(daily(day) for day in self.days))
        with patch.object(self.analysis, "_adjust_values", wraps=self.analysis._adjust_values) as adjusted:
            compare()
        self.assertTrue(adjusted.called)
        self.write("lday", "000001", b"".join(daily(day, 2000 + i * 20) for i, day in enumerate(self.days)))
        with patch.object(self.analysis, "_adjust_values", wraps=self.analysis._adjust_values) as adjusted:
            compare()
        self.assertTrue(adjusted.called)

    def test_adjusted_series_cancel_during_materialization_does_not_cache_or_launch(self):
        self.factors(**{day: 1 for day in self.days})
        self.analysis.catalog()
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        original = self.analysis._adjust_values

        def blocked(*args):
            values = original(*args)
            entered.set()
            release.wait(10)
            return values

        with patch.object(self.analysis, "_adjust_values", side_effect=blocked), \
                patch.object(self.analysis, "_launch", wraps=self.analysis._launch) as launch:
            job = self.analysis.start({"codes": [{"key": "000001"}], "date": self.days[-1], "adjust": "qfq"})
            self.assertTrue(entered.wait(5))
            self.analysis.cancel(job["id"])
            release.set()
            result = self.wait_job(self.analysis, job["id"])
        self.assertEqual((result["status"], result["completed"]), ("cancelled", 0))
        launch.assert_not_called()
        self.assertFalse(self.analysis.cache)
        self.assertFalse(self.analysis.fast_cache)
        self.assertFalse(any(key[0] == "adjusted" for key in self.analysis.memory.entries))

    def test_adjusted_series_intraday_same_slot_reuses_and_next_slot_invalidates(self):
        target = self.days[-1]
        self.clock = dt.datetime.fromisoformat(target + "T10:00:00+08:00")
        self.write("fzline", "000001", b"".join(minute(target, slot, close=10 + (slot - 575) / 100)
                                                 for slot in range(575, 611, 5)))
        self.factors(**{day: 1 for day in self.days})
        self.run_job(adjust="qfq", metricIds=["macd"])
        reference = QuoteAnalysis(self.quotes, max_workers=1, cache_mb=0)
        self.addCleanup(reference.close)
        for minute_value, metrics, should_rebuild in ((1, ["rsi:6", "volume"], False), (5, ["macd", "volume"], True)):
            self.clock = self.clock.replace(minute=minute_value)
            payload = {"codes": [{"key": "000001"}], "adjust": "qfq", "metricIds": metrics}
            expected = self.wait_job(reference, reference.start(payload)["id"])
            with patch.object(self.analysis, "_adjust_values", wraps=self.analysis._adjust_values) as adjusted:
                actual = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
            self.assertEqual(actual["status"], "complete", actual.get("error"))
            self.assertEqual(actual["rows"], expected["rows"])
            self.assertEqual(adjusted.called, should_rebuild)

    def test_incremental_series_keeps_valid_prefix_but_retries_failed_new_factors(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("CREATE TABLE factors(code,date,value,fetched,PRIMARY KEY(code,date))")
            db.executemany("INSERT INTO factors VALUES (?,?,?,?)",
                           [("000001.SZ", day, 1, "2026-06-01T18:00:00+08:00") for day in self.days])
        reference = QuoteAnalysis(self.quotes, max_workers=1)
        self.addCleanup(reference.close)
        prepare = reference._prepare
        reference._prepare = lambda *args: prepare(*args, packed=False)
        initial = {"codes": [{"key": "000001"}], "date": self.days[30], "adjust": "qfq"}
        for analysis in (reference, self.analysis):
            self.assertEqual(self.wait_job(analysis, analysis.start(initial)["id"])["status"], "complete")
        resolver = self.quotes._factors

        def incomplete(needs, *, cache_status=None):
            if any(len(dates) > 3 for dates in needs.values()):
                cache_status["complete"] = False
                return {}
            return resolver(needs, cache_status=cache_status)

        payload = {**initial, "date": self.days[45]}
        with patch.object(self.quotes, "_factors", side_effect=incomplete):
            expected = self.wait_job(reference, reference.start(payload)["id"])
            actual = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
        self.assertEqual(actual["status"], "complete", actual.get("error"))
        self.assertEqual(actual["rows"], expected["rows"])
        self.assertIsNone(actual["rows"][0]["indicators"]["macd"]["state"])
        series = [entry[0] for key, entry in self.analysis.memory.entries.items() if key[0] == "adjusted"]
        self.assertEqual([entry["target"] for entry in series], [self.days[30]])
        expected = self.wait_job(reference, reference.start(payload)["id"])
        actual = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
        self.assertEqual(actual["rows"], expected["rows"])
        self.assertIsNotNone(actual["rows"][0]["indicators"]["macd"]["state"])

    def test_packed_and_materialized_paths_match_prices_gaps_and_factor_extremes(self):
        self.write("lday", "000002", b"".join(daily(day) for day in self.days))
        records = [daily(day, 1000 + i * 13, volume=4294967295, amount=float("nan") if i == 38 else 12.345)
                   for i, day in enumerate(self.days) if i != 40]
        records += [daily(self.days[39], 1200), daily("2026-02-30")]
        self.write("lday", "000001", b"".join(reversed(records)))
        self.factors(**{day: 9007199254740993 + i for i, day in enumerate(self.days) if i != 42})
        ids = [metric["id"] for metric in self.analysis.catalog()["metrics"]]
        reference = QuoteAnalysis(self.quotes, max_workers=1)
        self.addCleanup(reference.close)
        prepare = reference._prepare
        reference._prepare = lambda *args: prepare(*args, packed=False)

        def compare(**options):
            _, packed = self.run_job(metricIds=ids, **options)
            job = reference.start({"codes": [{"key": "000001"}], "metricIds": ids, **options})
            materialized = self.wait_job(reference, job["id"])["rows"][0]
            self.assertEqual(packed, materialized)

        for adjustment in ("none", "qfq", "hfq"):
            for index in (10, 40, 41, 42):
                with self.subTest(adjustment=adjustment, index=index):
                    compare(adjust=adjustment, date=self.days[index])
        self.clock = dt.datetime.fromisoformat(self.days[-1] + "T10:00:00+08:00")
        self.write("fzline", "000001", minute(self.days[-1], 575) + minute(self.days[-1], 585))
        compare(adjust="qfq")
        self.factors(**{day: 1e308 if i % 2 else 5e-324 for i, day in enumerate(self.days)})
        compare(adjust="qfq", date=self.days[41])
        compare(adjust="hfq", date=self.days[41])

    def test_missing_anchor_reuses_only_price_results_and_keeps_row_metadata(self):
        codes = self.many_stocks(65)
        self.write("lday", "000002", daily(self.days[0], volume=123))
        self.write("lday", "000003", b"")
        reference = QuoteAnalysis(self.quotes, max_workers=1)
        self.addCleanup(reference.close)
        calculate = reference._calculate
        reference._calculate = lambda *args: calculate(*args[:-1], get_empty_result=None)
        for fields in (["windows", "streak", "indicators"], ["windows"], ["indicators"]):
            for metrics in (["macd"], ["macd", "volume"], ["macd", "chipCost"]):
                with self.subTest(fields=fields, metrics=metrics):
                    payload = {"codes": codes, "date": self.days[-1], "adjust": "qfq", "fields": fields, "metricIds": metrics,
                               "parameters": {"priceSources": {"default": "open", "overrides": {}}}}
                    expected = self.wait_job(reference, reference.start(payload)["id"])
                    with patch.object(self.analysis, "_exchange", wraps=self.analysis._exchange) as exchange:
                        result = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
                    self.assertEqual(result["rows"], expected["rows"])
                    if metrics == ["macd"]:
                        self.assertLessEqual(exchange.call_count, self.analysis.max_workers)
                    self.assertIsNone(result["rows"][1]["asOf"])
                    self.assertEqual(result["rows"][0]["asOf"], self.days[-1] + "T15:00:00+08:00")
        payload = {"codes": codes[:1], "adjust": "qfq", "date": self.days[-1]}
        missing = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
        self.assertIsNone(missing["rows"][0]["windows"]["3"])
        self.factors(**{day: 1 for day in self.days})
        result = self.wait_job(self.analysis, self.analysis.start(payload)["id"])
        self.assertEqual(result["cached"], 0)
        self.assertIsNotNone(result["rows"][0]["windows"]["3"])

    def test_latest_discovery_uses_shared_pool_and_cancels_before_compute(self):
        codes = self.many_stocks(129)
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        active, peak = 0, 0

        def read(stock, clock):
            nonlocal active, peak
            with self.analysis.lock:
                active += 1
                peak = max(peak, active)
                if active == self.analysis.max_workers:
                    entered.set()
            try:
                release.wait(10)
                return ((None, None), clock, clock + dt.timedelta(minutes=5), self.days[-1])
            finally:
                with self.analysis.lock:
                    active -= 1

        self.analysis.catalog()
        with patch.object(self.quotes, "latest_date", side_effect=read), \
                patch.object(self.analysis, "_launch", side_effect=AssertionError("cancelled discovery launched compute")):
            job = self.analysis.start({"codes": codes, "adjust": "none"})
            self.assertTrue(entered.wait(5))
            self.analysis.cancel(job["id"])
            release.set()
            result = self.wait_job(self.analysis, job["id"])
        self.assertEqual(peak, self.analysis.max_workers)
        self.assertEqual((result["status"], result["completed"], result["rows"]), ("cancelled", 0, []))
        self.assertFalse(self.analysis.cache)
        self.assertFalse(any(key[0] == "latest-date" for key in self.analysis.memory.entries))

    def test_latest_date_memos_skip_discovery_and_invalidate_changed_file(self):
        from runtime_support import file_fingerprints
        codes = self.many_stocks(65)
        first = self.wait_job(self.analysis, self.analysis.start({"codes": codes, "adjust": "none"})["id"])
        with patch.object(self.quotes, "latest_date", side_effect=AssertionError("latest dates rediscovered")), \
                patch("quote_analysis.file_fingerprints", wraps=file_fingerprints) as versions:
            second = self.wait_job(self.analysis, self.analysis.start({"codes": codes, "adjust": "none"})["id"])
        self.assertEqual(second["rows"], first["rows"])
        self.assertEqual(second["cached"], len(codes))
        self.assertTrue(any(len(call.args[0]) == 130 for call in versions.call_args_list))
        self.write("lday", "000065", b"".join(daily(day, 2000 + i * 10) for i, day in enumerate(self.days)))
        with patch.object(self.quotes, "latest_date", wraps=self.quotes.latest_date) as discover:
            third = self.wait_job(self.analysis, self.analysis.start({"codes": codes, "adjust": "none"})["id"])
        self.assertEqual([call.args[0]["key"] for call in discover.call_args_list], ["000065"])
        self.assertEqual(third["cached"], len(codes) - 1)
        self.assertNotEqual(third["rows"][-1]["windows"], first["rows"][-1]["windows"])

    def test_latest_date_memos_expire_on_future_slots_and_do_not_cross_earlier_cutoffs(self):
        today = self.clock.date().isoformat()
        self.clock = self.clock.replace(hour=9, minute=34)
        self.write("fzline", "000001", minute(today, 575, close=11) + minute(today, 580, close=12))
        _, before = self.run_job()
        self.assertEqual(before["date"], self.days[-1])
        self.clock = self.clock.replace(minute=35)
        _, opened = self.run_job()
        self.assertEqual((opened["date"], opened["asOf"]), (today, today + "T09:35:00+08:00"))
        self.clock = self.clock.replace(minute=39)
        with patch.object(self.quotes, "latest_date", side_effect=AssertionError("same slot rediscovered")):
            _, same = self.run_job()
        self.assertEqual(same["asOf"], opened["asOf"])
        self.clock = self.clock.replace(minute=40)
        _, advanced = self.run_job()
        self.assertEqual(advanced["asOf"], today + "T09:40:00+08:00")
        with patch.object(self.quotes, "latest_date", wraps=self.quotes.latest_date) as discover:
            _, earlier = self.run_job(asOf=today + "T09:34:00+08:00")
        self.assertTrue(discover.called)
        self.assertEqual(earlier["date"], before["date"])

    def test_compute_launch_failure_fails_the_job_and_releases_the_pool(self):
        self.analysis.catalog()
        with patch.object(self.analysis, "_launch", side_effect=OSError("cannot spawn")):
            job = self.analysis.start({"codes": [{"key": "000001"}], "adjust": "none"})
            result = self.wait_job(self.analysis, job["id"])
        self.assertEqual(result["status"], "failed")
        self.assertIn("计算进程启动失败", result["error"])
        self.assertEqual(result["completed"], 0)
        self.assertFalse(self.analysis.jobs[job["id"]]["processes"])
        self.run_job()

    def test_broken_or_incomplete_worker_protocol_is_a_process_failure(self):
        for output in ("", "invalid\n", "[]\n", '{}\n', '{"error":"计算失败"}\n', '{"missing":{}}\n'):
            with self.subTest(output=output):
                process = Mock(stdin=io.StringIO(), stdout=io.StringIO(output))
                with self.assertRaisesRegex(AnalysisProcessError, "计算进程异常"):
                    self.analysis._exchange(process, {"fields": ["windows"]})

    def test_results_publish_only_contiguous_request_order_with_independent_processes(self):
        codes = self.many_stocks()
        first, release, later = threading.Event(), threading.Event(), threading.Event()
        self.addCleanup(release.set)
        self.analysis.catalog()
        original = self.analysis._launch
        processes = set()

        def launch():
            process = original()
            processes.add(process)
            return process

        # Block the first requested stock before its pipeline launches a process.
        read = self.analysis._daily

        def daily_read(stock, *args):
            if stock["key"] == "000001":
                first.set()
                release.wait(10)
            return read(stock, *args)

        publish = self.analysis._publish

        def published(job, ordinal, *args):
            publish(job, ordinal, *args)
            if ordinal >= 32:
                later.set()

        with patch.object(self.analysis, "_daily", side_effect=daily_read), patch.object(self.analysis, "_publish", side_effect=published), patch.object(self.analysis, "_launch", side_effect=launch):
            job = self.analysis.start({"codes": codes, "adjust": "none"})
            self.assertTrue(first.wait(5))
            self.assertTrue(later.wait(5))
            partial = self.analysis.results(job["id"])
            self.assertEqual((partial["completed"], partial["rows"]), (0, []))
            self.assertGreaterEqual(len(self.analysis.jobs[job["id"]]["processes"]), 1)
            release.set()
            result = self.wait_job(self.analysis, job["id"])
        self.assertEqual([row["key"] for row in result["rows"]], [row["key"] for row in codes])
        self.assertEqual(result["completed"], 96)
        self.assertEqual(self.analysis.results(job["id"], 31, 3)["rows"], result["rows"][31:34])
        # Every launched pipeline uses distinct pipes and is reaped on completion.
        self.assertEqual(len(processes), self.analysis.max_workers)
        self.assertTrue(all(process.poll() is not None and process.stdin.closed and process.stdout.closed for process in processes))
        self.assertFalse(self.analysis.jobs[job["id"]]["processes"])

    def test_shared_pool_bounds_all_jobs_and_cancellation_rejects_cache_writes(self):
        codes = self.many_stocks(128)
        self.analysis.catalog()
        entered, release = threading.Event(), threading.Event()
        self.addCleanup(release.set)
        counts = {"active": 0, "peak": 0}
        lock = threading.Lock()
        original = self.analysis._daily

        def slow(*args):
            with lock:
                counts["active"] += 1
                counts["peak"] = max(counts["peak"], counts["active"])
                if counts["active"] == self.analysis.max_workers:
                    entered.set()
            try:
                release.wait(10)
                return original(*args)
            finally:
                with lock:
                    counts["active"] -= 1

        with patch.object(self.analysis, "_daily", side_effect=slow):
            jobs = [self.analysis.start({"codes": codes, "adjust": "none"}) for _ in range(3)]
            self.assertTrue(entered.wait(5))
            started = time.monotonic()
            for job in jobs:
                self.assertEqual(self.analysis.cancel(job["id"])["status"], "cancelled")
            self.assertLess(time.monotonic() - started, .5)
            remembered = dict(self.analysis.memory.entries)
            release.set()
            for job in jobs:
                result = self.wait_job(self.analysis, job["id"])
                self.assertEqual((result["completed"], result["cached"], result["rows"]), (0, 0, []))
        self.assertEqual(counts["peak"], self.analysis.max_workers)
        self.assertFalse(self.analysis.cache)
        self.assertFalse(self.analysis.fast_cache)
        self.assertEqual(dict(self.analysis.memory.entries), remembered)

    def test_cancel_and_process_failure_reap_every_pipeline(self):
        codes = self.many_stocks(128)
        original = self.analysis._exchange
        for fail in (False, True):
            with self.subTest(fail=fail):
                entered, release = threading.Event(), threading.Event()
                self.addCleanup(release.set)
                processes = set()

                def blocked(process, command):
                    with self.analysis.lock:
                        processes.add(process)
                        if len(processes) == self.analysis.max_workers:
                            entered.set()
                    release.wait(10)
                    return original(process, command)

                with patch.object(self.analysis, "_exchange", side_effect=blocked):
                    job = self.analysis.start({"codes": codes, "adjust": "none"})
                    self.assertTrue(entered.wait(5))
                    if fail:
                        next(iter(processes)).kill()
                    else:
                        self.analysis.cancel(job["id"])
                    release.set()
                    result = self.wait_job(self.analysis, job["id"])
                self.assertEqual(result["status"], "failed" if fail else "cancelled")
                if fail:
                    self.assertIn("计算进程异常", result["error"])
                self.assertEqual(len(processes), self.analysis.max_workers)
                self.assertTrue(all(process.poll() is not None and process.stdin.closed and process.stdout.closed for process in processes))
                self.assertFalse(self.analysis.jobs[job["id"]]["processes"])

    def test_date_conversion_validates_invalid_values_and_reuses_shared_dates(self):
        daily_date.cache_clear()
        for packed, expected in ((20260228, "2026-02-28"), (20260229, None), (20261301, None), (0, None)):
            self.assertEqual(daily_date(packed), expected)
            self.assertEqual(daily_date(packed), expected)
        self.assertEqual(daily_date.cache_info().hits, 4)

    def test_fixed_windows_cross_year_historical_cutoff_and_shared_time(self):
        target = self.days[30]
        result, row = self.run_job(date=target, asOf="2026-06-01T15:30:00+08:00")
        self.assertEqual(row["date"], target)
        self.assertEqual(row["asOf"], target + "T15:00:00+08:00")
        self.assertFalse(row["provisional"])
        for n in (3, 7, 13, 23):
            baseline = (1000 + (30 - n) * 10) / 100
            self.assertAlmostEqual(row["windows"][str(n)]["changePct"], (13 / baseline - 1) * 100)
        self.assertAlmostEqual(row["windows"]["1"]["changePct"], (13 / 12.9 - 1) * 100)
        self.assertAlmostEqual(row["windows"]["1"]["openPct"], (13 / 12.9 - 1) * 100)
        self.assertAlmostEqual(row["windows"]["1"]["highPct"], (14 / 12.9 - 1) * 100)
        self.assertAlmostEqual(row["windows"]["1"]["lowPct"], (12 / 12.9 - 1) * 100)
        self.assertEqual(row["windows"]["1"]["start"], target)
        self.assertAlmostEqual(row["windows"]["prev"]["changePct"], (12.9 / 12.8 - 1) * 100)
        self.assertAlmostEqual(row["windows"]["prev"]["highPct"], (13.9 / 12.8 - 1) * 100)
        self.assertAlmostEqual(row["windows"]["prev"]["lowPct"], (11.9 / 12.8 - 1) * 100)
        self.assertAlmostEqual(row["windows"]["3"]["openPct"], (12.8 / 12.7 - 1) * 100)
        self.assertAlmostEqual(row["windows"]["3"]["highPct"], (14 / 12.7 - 1) * 100)
        self.assertAlmostEqual(row["windows"]["3"]["lowPct"], (11.8 / 12.7 - 1) * 100)
        self.assertEqual(row["windows"]["prev"]["end"], self.days[29])
        self.assertIsNone(row["windows"]["37"])
        # Later prices cannot affect the historical result, including recursive indicators.
        self.write("lday", "000001", b"".join(daily(day, 1000 + i * 10 if i <= 30 else 90000) for i, day in enumerate(self.days)))
        _, changed = self.run_job(date=target)
        self.assertEqual(row["indicators"], changed["indicators"])
        self.assertEqual(result["completed"], 1)
        self.provider.stock.assert_not_called()
        self.provider.factors.assert_not_called()

    def test_flat_days_keep_direction_include_extremes_and_reversal_starts_new_run(self):
        closes = [1000, 1100, 1100, 1200, 1200]
        self.write("lday", "000001", b"".join(daily(self.days[i], close) for i, close in enumerate(closes)))
        _, row = self.run_job()
        streak = row["streak"]
        self.assertEqual((streak["direction"], streak["days"], streak["start"], streak["end"], streak["flatContinuation"]),
                         ("连涨", 2, self.days[1], self.days[4], True))
        self.assertAlmostEqual(streak["changePct"], 20)
        self.assertAlmostEqual(streak["amplitude"], 30)
        self.write("lday", "000001", b"".join(daily(self.days[i], close) for i, close in enumerate(closes + [1150])))
        _, row = self.run_job()
        self.assertEqual((row["streak"]["direction"], row["streak"]["days"], row["streak"]["start"]), ("连跌", 1, self.days[5]))
        self.assertEqual((row["streakPrev"]["direction"], row["streakPrev"]["days"], row["streakPrev"]["start"], row["streakPrev"]["end"], row["streakPrev"]["flatContinuation"]),
                         ("连涨", 2, self.days[1], self.days[4], True))

    def test_calendar_major_index_priority_and_holiday_resolves_backwards(self):
        index = self.home / "vipdoc/sh/lday/sh000001.day"
        index.parent.mkdir(parents=True)
        index.write_bytes(daily(self.days[0]) + daily(self.days[2]))
        calendar = self.quotes.calendar()
        self.assertEqual(calendar["dates"], [self.days[0], self.days[2]])
        self.assertIn("主要指数", calendar["source"])
        clock, actual = self.quotes.context({"date": self.days[1]})
        self.assertEqual(actual, self.days[0])
        self.assertEqual(clock.hour, 15)

    def test_missing_target_not_stale_state_and_missing_day_not_backfilled(self):
        self.write("lday", "000002", b"".join(daily(day) for day in self.days))
        self.write("lday", "000001", b"".join(daily(day, 1000 + i * 10) for i, day in enumerate(self.days) if i not in (29, 30)))
        _, row = self.run_job(date=self.days[30])
        self.assertIsNone(row["asOf"])
        self.assertIsNone(row["streak"])
        self.assertIsNone(row["indicators"]["macd"]["state"])
        window = row["windows"]["3"]
        self.assertEqual((window["start"], window["end"]), (self.days[28], self.days[30]))
        self.assertAlmostEqual(window["openPct"], (1280 / 1270 - 1) * 100)
        for field in ("changePct", "highPct", "lowPct", "amplitude"):
            self.assertIsNone(window[field])
            self.assertIn(f"window:3:{field}", row["missing"])
        quote = self.quotes.query({"codes": [{"key": "000001"}], "date": self.days[30]})["rows"][0]
        self.assertIsNone(quote["latest"])
        self.assertIn("目标交易日", quote["missing"]["latest"])
        _, after = self.run_job(date=self.days[31])
        self.assertIsNone(after["streak"])
        self.assertIsNone(after["indicators"]["macd"]["state"])

    def test_adjustment_ex_rights_missing_factor_and_actual_value_cache_invalidation(self):
        target = self.days[40]
        self.factors(**{day: 1 if i < 39 else 2 for i, day in enumerate(self.days)})
        _, row = self.run_job(date=target, adjust="qfq")
        self.assertIsNotNone(row["windows"]["3"])
        result, cached = self.run_job(date=target, adjust="qfq")
        self.assertEqual(result["cached"], 1)
        self.assertEqual(cached, row)
        self.factors(**{day: 1 if i < 38 else 2 for i, day in enumerate(self.days)})
        result, changed = self.run_job(date=target, adjust="qfq")
        self.assertEqual(result["cached"], 0)
        self.assertNotEqual(row["windows"], changed["windows"])
        self.factors(**{day: 1 for day in self.days if day != target})
        _, missing = self.run_job(date=target, adjust="qfq")
        self.assertIsNone(missing["windows"]["3"])
        self.assertIsNone(missing["indicators"]["macd"]["state"])
        self.provider.factors.assert_not_called()

    def test_wal_history_factor_update_invalidates_fast_results_with_same_anchor(self):
        self.factors(**{day: 1 for day in self.days})
        with closing(sqlite3.connect(self.path)) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE factors(code,date,value,fetched,PRIMARY KEY(code,date))")
            db.execute("INSERT INTO factors VALUES (?,?,?,?)", ("000001.SZ", self.days[37], 1, "2026-01-05T18:00:00+08:00"))
            db.commit()
            _, before = self.run_job(date=self.days[40], adjust="qfq")
            version = self.analysis._factor_version()
            db.execute("UPDATE factors SET value=2 WHERE date=?", (self.days[37],))
            db.commit()
            self.assertNotEqual(version, self.analysis._factor_version())
            result, after = self.run_job(date=self.days[40], adjust="qfq")
        self.assertEqual(result["cached"], 0)
        self.assertNotEqual(before["windows"]["3"]["changePct"], after["windows"]["3"]["changePct"])

    def test_intraday_provisional_actual_timestamp_and_asof_restricts_future(self):
        self.clock = dt.datetime.fromisoformat(self.days[-1] + "T10:30:00+08:00")
        self.write("fzline", "000001", b"".join(minute(self.days[-1], m) for m in range(575, 636, 5)))
        _, row = self.run_job(asOf=self.days[-1] + "T10:00:00+08:00")
        self.assertTrue(row["provisional"])
        self.assertEqual(row["asOf"], self.days[-1] + "T10:00:00+08:00")
        self.assertIsNotNone(row["windows"]["3"])

    def test_indices_are_raw_and_value_only_indicators_have_no_invented_states(self):
        self.quotes.boards = type("Boards", (), {"catalog": lambda _: {"indices": [{"id": "sz:000001", **self.stocks[0]}]}})()
        _, row = self.run_job(codes=[{"key": "index-sz-000001"}], adjust="qfq", metricIds=["atr", "volume", "amount", "chipCost"])
        self.assertEqual(row["adjust"], "none")
        for metric in row["indicators"].values():
            self.assertFalse(metric["stateApplicable"])
            self.assertIsNone(metric["state"])
            self.assertIn("不适用", metric["reason"]) if metric is not row["indicators"]["chipCost"] else None

    def test_cancel_queued_or_running_is_prompt_and_rejects_late_results(self):
        with patch.object(self.analysis, "_daily", wraps=self.analysis._daily) as read:
            job = self.analysis.start({"codes": [{"key": "000001"}] * 6000, "adjust": "none"})
            started = time.monotonic()
            cancelled = self.analysis.cancel(job["id"])
            self.assertLess(time.monotonic() - started, .5)
            self.assertEqual(cancelled["status"], "cancelled")
            count = cancelled["completed"]
            time.sleep(.1)
            self.assertEqual(self.analysis.status(job["id"])["completed"], count)
            self.assertLess(read.call_count, 6000)

    def test_invalid_configuration_and_local_catalog(self):
        description = self.analysis.catalog()
        self.assertTrue(any(metric["id"] == "record:240" for metric in description["metrics"]))
        self.assertFalse(any(metric["id"].startswith(("industry", "list")) for metric in description["metrics"]))
        for patch_value in ({"metricIds": ["strategy"]}, {"adjust": "invalid"}, {"date": "2027-01-01"}, {"asOf": "invalid"}, {"fields": ["invalid"]}):
            with self.assertRaises(DataError):
                self.analysis.start({"codes": [], **patch_value})
        self.assertEqual(self.analysis.results(self.analysis.start({"codes": []})["id"])["rows"], [])

    def test_historical_chart_ends_at_target_and_never_fetches_missing_factors(self):
        target = self.days[30]
        data = self.analysis.history("000001", {"date": target, "adjust": "none"})
        self.assertEqual(data["bars"][-1][0], target)
        self.assertEqual(data["bars"][-1][5], 13)
        self.assertEqual(data["meta"]["quoteDate"], target)
        self.assertLessEqual(len(data["bars"]), 3840)
        with self.assertRaisesRegex(DataError, "因子不足"):
            self.analysis.history("000001", {"date": target, "adjust": "qfq"})
        self.provider.factors.assert_not_called()
        self.provider.stock.assert_not_called()

    def test_intraday_quote_newer_than_daily_calendar_sets_analysis_target(self):
        target = self.days[-1]
        self.clock = dt.datetime.fromisoformat(target + "T10:30:00+08:00")
        self.write("lday", "000001", b"".join(daily(day, 1000 + i * 10) for i, day in enumerate(self.days[:-1])))
        self.write("fzline", "000001", b"".join(minute(target, m) for m in range(575, 636, 5)))
        self.assertNotIn(target, self.quotes.calendar()["dates"])
        result, row = self.run_job()
        self.assertEqual(result["date"], target)
        self.assertEqual(row["date"], target)
        self.assertTrue(row["provisional"])

    def test_http_calendar_catalog_create_status_results_cancel_and_history(self):
        from server import LocalHTTPServer, make_handler
        indicators = Mock(path=self.path)
        handler = make_handler(self.provider, statistics=Mock(clock=lambda: self.clock), periods=Mock(), indicators=indicators, stock_events=Mock())
        self.addCleanup(handler.quote_analysis.close)
        with LocalHTTPServer(("127.0.0.1", 0), handler) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            base = f"http://127.0.0.1:{server.server_port}"

            def request(path, body=None):
                value = urllib.request.Request(base + path, data=json.dumps(body).encode() if body is not None else None,
                                               headers={"Content-Type": "application/json"})
                with urllib.request.urlopen(value) as response:
                    return json.load(response)

            try:
                with patch("factor_sync.fetch_day_factors", side_effect=AssertionError("联网因子")) as fetch:
                    health = request("/api/health")
                    self.assertEqual(health["quoteAnalysisWorkers"], handler.quote_analysis.max_workers)
                    self.assertEqual(health["quoteAnalysisMemory"], handler.quote_analysis.memory.info())
                    calendar = request("/api/quotes/calendar")
                    catalog = request("/api/quotes/analysis/catalog")
                    self.assertIn("asOf", calendar)
                    self.assertTrue(catalog["metrics"])
                    job = request("/api/quotes/analysis/jobs", {"codes": [{"key": "000001"}], "asOf": calendar["asOf"], "adjust": "none"})
                    deadline = time.monotonic() + 10
                    while job["status"] in ("queued", "running") and time.monotonic() < deadline:
                        time.sleep(.02)
                        job = request("/api/quotes/analysis/jobs/" + job["id"])
                    result = request("/api/quotes/analysis/jobs/" + job["id"] + "/results?offset=0&limit=1")
                    self.assertEqual(result["completed"], 1)
                    self.assertEqual(len(result["rows"]), 1)
                    request("/api/quotes/analysis/jobs/" + job["id"] + "/cancel", {})
                    chart = request("/api/quotes/history/000001?date=" + self.days[30] + "&adjust=none")
                    self.assertEqual(chart["bars"][-1][0], self.days[30])
                    fetch.assert_not_called()
                    indicators.start.assert_not_called()
                    self.provider.stock.assert_not_called()
                    self.provider.factors.assert_not_called()
            finally:
                server.shutdown()
                worker.join()

    def test_empty_index_calendar_falls_back_and_existing_local_chip_cache_is_read_only(self):
        index = self.home / "vipdoc/sh/lday/sh000001.day"
        index.parent.mkdir(parents=True)
        index.write_bytes(b"")
        self.assertEqual(self.quotes.calendar()["dates"], self.days)
        self.assertIn("并集", self.quotes.calendar()["source"])
        target = self.days[-1]
        _, _, _, signature = self.analysis._daily(self.stocks[0], self.clock, target)
        path = self.provider.cache_dir / "chip-costs/local" / f"000001.SZ-{target[:4]}-none-120.json"
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps({"version": 1, "signature": [*signature[0], target, target, hashlib.sha256(b"{}").hexdigest()],
                                    "rows": [{"date": target, "cost5": 8, "cost50": 10, "cost95": 12, "average": 11}]}), encoding="utf-8")
        before = path.read_bytes()
        _, row = self.run_job(metricIds=["chipCost"])
        self.assertIn(10, row["indicators"]["chipCost"]["values"].values())
        self.assertIsNone(row["indicators"]["chipCost"]["state"])
        self.assertEqual(path.read_bytes(), before)

    def test_after_close_cache_reuses_inputs_while_reporting_the_new_shared_cutoff(self):
        _, old = self.run_job()
        self.clock += dt.timedelta(minutes=1)
        result, row = self.run_job()
        self.assertEqual(result["cached"], 1)
        self.assertEqual(row["windows"], old["windows"])
        self.assertNotEqual(row["cutoff"], old["cutoff"])
        self.assertEqual(row["cutoff"], result["asOf"])

    def test_explicit_unclosed_date_is_not_presented_as_historical_close(self):
        target = self.days[-1]
        self.clock = dt.datetime.fromisoformat(target + "T10:00:00+08:00")
        with self.assertRaisesRegex(DataError, "尚未收盘"):
            self.quotes.query({"codes": [{"key": "000001"}], "date": target})

    def test_old_chart_starts_after_the_last_price_or_factor_gap(self):
        target = self.days[30]
        self.write("lday", "000002", b"".join(daily(day) for day in self.days))
        self.write("lday", "000001", b"".join(daily(day, 1000 + i * 10) for i, day in enumerate(self.days) if i != 29))
        data = self.analysis.history("000001", {"date": target, "adjust": "none"})
        self.assertEqual([bar[0] for bar in data["bars"]], [target])
        self.assertNotIn(target, data["previousCloses"])
        self.assertIn("缺口之后", data["meta"]["notice"])

    def test_existing_tushare_chip_cache_is_read_without_network_or_recalculation(self):
        target = self.days[-1]
        path = self.provider.cache_dir / "chip-costs" / f"000001.SZ-{target[:4]}.json"
        path.parent.mkdir(parents=True)
        path.write_text(json.dumps({"version": 1, "code": "000001.SZ", "source": "Tushare cyq_perf", "rows": [
            {"date": target, "cost5": 8, "cost50": 10, "cost95": 12, "average": 11}]}), encoding="utf-8")
        before = path.read_bytes()
        _, row = self.run_job(metricIds=["chipCost"], parameters={"chipSource": "tushare"})
        self.assertIn(10, row["indicators"]["chipCost"]["values"].values())
        self.assertEqual(path.read_bytes(), before)
        self.provider.factors.assert_not_called()
