import datetime as dt
from contextlib import closing
import json
import hashlib
import io
import sqlite3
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
        codes = self.many_stocks(65)
        for stock in self.stocks:
            self.factors(code=stock["code"], **{day: 1 for day in self.days})
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("CREATE TABLE factors(code,date,value,fetched,PRIMARY KEY(code,date))")
            db.execute("INSERT INTO factors VALUES (?,?,?,?)", (self.stocks[0]["code"], self.days[-1], 2, "2026-01-05T18:00:00+08:00"))
        with patch.object(self.quotes, "_factors", wraps=self.quotes._factors) as factors:
            result = self.wait_job(self.analysis, self.analysis.start({"codes": codes, "adjust": "qfq"})["id"])
        self.assertEqual(result["status"], "complete")
        self.assertEqual(sorted(len(call.args[0]) for call in factors.call_args_list), [1, 1, 32, 32, 32, 32])
        self.assertTrue(all(row["windows"]["3"] for row in result["rows"]))
        last = len(self.days) - 1
        self.assertAlmostEqual(result["rows"][0]["windows"]["3"]["changePct"],
                               ((1000 + last * 10) * 2 / (1000 + (last - 3) * 10) - 1) * 100)

    def test_default_pool_limit_and_cache_hits_do_not_launch_compute_processes(self):
        for cpus, expected in ((None, 1), (2, 2), (16, 4)):
            with patch("quote_analysis.os.cpu_count", return_value=cpus):
                analysis = QuoteAnalysis(self.quotes)
                self.assertEqual(analysis.max_workers, expected)
                analysis.close()
        self.run_job()
        with patch.object(self.analysis, "_launch", side_effect=AssertionError("cache hit launched Node")):
            result, _ = self.run_job()
        self.assertEqual(result["cached"], 1)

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
        self.assertEqual(len(processes), 3)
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
            release.set()
            for job in jobs:
                result = self.wait_job(self.analysis, job["id"])
                self.assertEqual((result["completed"], result["cached"], result["rows"]), (0, 0, []))
        self.assertEqual(counts["peak"], self.analysis.max_workers)
        self.assertFalse(self.analysis.cache)
        self.assertFalse(self.analysis.fast_cache)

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
        self.assertIsNone(row["windows"]["3"])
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
