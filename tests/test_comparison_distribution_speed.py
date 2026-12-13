import _bootstrap  # noqa: F401
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
from decimal import Decimal
import json
import threading
import time
import unittest
from unittest.mock import patch

from comparison_inputs import ComparisonInputCache, retained_size
from market_data import DataError, factor_cache_fingerprint
from runtime_support import NetworkGate
import test_comparison_stats as fixtures
from test_board_indices import daily
from test_market_data import minute


class DistributionSpeedTests(unittest.TestCase):
    setUp = fixtures.ComparisonStatsJobTests.setUp
    path = fixtures.ComparisonStatsJobTests.path
    write = fixtures.ComparisonStatsJobTests.write
    wait = fixtures.ComparisonStatsJobTests.wait
    body = fixtures.ComparisonStatsJobTests.body
    result = fixtures.ComparisonStatsJobTests.result

    @property
    def stats(self):
        return self.manager.comparison_stats

    def expand(self, count=9):
        for i in range(4, count + 1):
            self.stocks.append(dict(key=f"{i:06}", code=f"{i:06}.SZ", exchange="sz", name=f"股票{i}"))
            self.prices[i] = list(self.prices[1])
            self.write(i)

    def plain(self, result):
        return {key: value for key, value in result.items() if key != "version"}

    def test_serial_parallel_results_match_all_fields_with_gaps_and_partial_factors(self):
        self.expand()
        self.write(2, skip=(self.days[-2],))
        self.path(4).unlink()
        self.provider.cache_dir.mkdir(exist_ok=True)
        for stock in self.stocks:
            (self.provider.cache_dir / f"{stock['code']}-2026.json").write_text(json.dumps({
                "source": "Tushare", "code": stock["code"], "factors": {self.days[-4]: 1, self.days[-1]: 2}}))
        self.stats.input_cache.budget = 0
        original = self.provider.factors
        def cached_only(*args, **kwargs):
            if kwargs.get("cache_only"):
                return original(*args, **kwargs)
            raise DataError("测试环境不补齐复权因子。")
        with patch.object(self.provider, "factors", side_effect=cached_only) as factors:
            for adjust in ("none", "qfq", "hfq"):
                for period in ("day", "week", "month"):
                    for metric, algorithm in (("change", "span"), ("amplitude", "span"), ("amplitude", "max"), ("amplitude", "mean")):
                        with self.subTest(adjust=adjust, period=period, metric=metric, algorithm=algorithm):
                            spec = dict(adjust=adjust, period=period, metric=metric, amplitudeAlgorithm=algorithm,
                                        timeline=[day + " 15:00" for day in self.days[-3:]], windows=[1, 3, 3840], refresh=True)
                            with patch("comparison_stats.DISTRIBUTION_WORKERS", 1):
                                _, serial = self.result(**spec)
                            _, parallel = self.result(**spec)
                            self.assertEqual(self.plain(serial), self.plain(parallel))
        self.assertTrue(any(call.kwargs.get("cache_only") for call in factors.call_args_list))
        self.assertTrue(any(not call.kwargs.get("cache_only") for call in factors.call_args_list))

    def test_threshold_and_bins_reuse_the_instrument_without_reading_prices_or_factors(self):
        with patch.object(self.provider, "factors", return_value=(dict.fromkeys(self.days, 1), {})) as factors:
            first, _ = self.result(adjust="qfq")
            self.assertEqual(factors.call_count, 3)
            with patch("comparison_stats.daily_records", side_effect=AssertionError("reread")), \
                    patch("comparison_stats.Instrument", side_effect=AssertionError("rebuild")):
                changed, result = self.result(adjust="qfq", thresholds=dict(greater=0, less=0), bins=[-1, 0, 1])
            self.assertNotEqual(changed["id"], first["id"])
            self.assertEqual(changed["cached"], 3)
            self.assertEqual(factors.call_count, 3)
            self.assertEqual(len(result["series"][0]["windows"][0]["bins"]), 4)

    def test_windows_periods_and_algorithms_reuse_covered_data_and_match_fresh_results(self):
        with patch.object(self.provider, "factors", return_value=(dict.fromkeys(self.days, 1), {})) as factors:
            self.result(adjust="hfq", metric="amplitude", amplitudeAlgorithm="mean", windows=[20])
            for period, algorithm in (("day", "span"), ("week", "max"), ("month", "mean")):
                spec = dict(adjust="hfq", metric="amplitude", amplitudeAlgorithm=algorithm, period=period, windows=[1, 3])
                before = factors.call_count
                with patch("comparison_stats.daily_records", side_effect=AssertionError("reread")):
                    job, reused = self.result(**spec)
                self.assertEqual(job["cached"], 3)
                self.assertEqual(factors.call_count, before)
                _, fresh = self.result(**spec, refresh=True)
                self.assertEqual(self.plain(reused), self.plain(fresh))

    def test_input_cache_keeps_only_covered_factor_dates_and_preserves_wider_indexes(self):
        old_dates = [(dt.date(1990, 1, 1) + dt.timedelta(days=i)).isoformat() for i in range(6000)]
        factors = dict.fromkeys([*old_dates, *self.days], 1.)
        with patch.object(self.provider, "factors", return_value=(factors, {})) as fetch:
            self.result(adjust="qfq", windows=[20], metric="amplitude", amplitudeAlgorithm="mean")
            before = {}
            for key, (entry, _) in self.stats.input_cache.entries.items():
                covered_dates = {row[0] for row in entry["rows"] + entry["daily"]}
                self.assertEqual(set(entry["factors"]), covered_dates)
                self.assertFalse(set(old_dates) & entry["factors"].keys())
                before[key] = entry
            with patch("comparison_stats.daily_records", side_effect=AssertionError("reread")):
                narrower, _ = self.result(adjust="qfq", windows=[1], metric="amplitude", amplitudeAlgorithm="mean", period="week")
            self.assertEqual(narrower["cached"], 3)
            for key, (entry, _) in self.stats.input_cache.entries.items():
                self.assertEqual(set(entry["factors"]), set(before[key]["factors"]))
            with patch("comparison_stats.Instrument", side_effect=AssertionError("rebuild")):
                wider, _ = self.result(adjust="qfq", windows=[20], metric="amplitude", amplitudeAlgorithm="mean", bins=[3])
            self.assertEqual(wider["cached"], 3)
            self.assertEqual(fetch.call_count, 3)

    def test_trimmed_calendar_matches_full_history_calculations(self):
        calendar_path = self.home / "vipdoc/sh/lday/sh000001.day"
        calendar_path.parent.mkdir(parents=True, exist_ok=True)
        old_dates = [(dt.date(1990, 1, 1) + dt.timedelta(days=i)).isoformat() for i in range(1000)]
        calendar_path.write_bytes(b"".join(daily(day, 1000) for day in [*old_dates, *self.days]))
        for period in ("day", "week", "month"):
            for metric, algorithm in (("change", "span"), ("amplitude", "span"), ("amplitude", "max"), ("amplitude", "mean")):
                with self.subTest(period=period, metric=metric, algorithm=algorithm):
                    spec = dict(codes=["000001"], period=period, metric=metric, amplitudeAlgorithm=algorithm,
                                windows=[1, 3], timeline=[day + " 15:00" for day in self.days[-3:]])
                    body = {**self.body(), **spec}
                    config, catalog, calendar, clock = self.stats.prepare(body)
                    expected = self.stats.load(catalog["000001"], config, calendar, clock, False)
                    job, _ = self.result(**spec)
                    context = self.stats.distribution_context(job["id"], config, catalog, calendar, clock,
                        self.stats.dependency_state(config, catalog, clock))
                    key, signature = self.stats.input_identity(catalog["000001"], config, context)
                    entry = self.stats.input_cache.get(key, signature)
                    actual = entry["instruments"][context["instrumentKey"]]
                    self.assertLess(len(actual.calendar), len(expected.calendar))
                    for at, baselines in config["baselines"].items():
                        for baseline in baselines:
                            self.assertEqual(actual.value(baseline, at, metric, algorithm, relative=True),
                                             expected.value(baseline, at, metric, algorithm, relative=True))

    def test_insufficient_coverage_reads_again_and_new_factor_dates_are_not_assumed(self):
        def selected(code, year, days, *args, **kwargs):
            return dict.fromkeys(days, 1), {}
        with patch.object(self.provider, "factors", side_effect=selected) as factors:
            self.result(adjust="qfq", windows=[1])
            with patch("comparison_stats.daily_records", side_effect=AssertionError("reread")):
                job, _ = self.result(adjust="qfq", metric="amplitude", windows=[1])
            self.assertEqual(job["cached"], 3)
            self.assertEqual(factors.call_count, 6)
            with patch("comparison_stats.daily_records", wraps=__import__("comparison_stats").daily_records) as read:
                job, _ = self.result(adjust="qfq", windows=[60])
            self.assertEqual(job["cached"], 0)
            self.assertEqual(read.call_count, 6)

    def test_minute_period_reuse_clips_later_rows_and_matches_fresh_load(self):
        for key in self.prices:
            self.path(key, minutes=True).write_bytes(b"".join(minute(dt.date.fromisoformat(day), slot)
                for day in self.days[-3:] for slot in (*range(575, 691, 5), *range(785, 901, 5))))
        self.result(period="5", timeline=[self.days[-1] + " 15:00"], windows=[2], metric="amplitude")
        spec = dict(period="30", timeline=[self.days[-2] + " 10:00"], windows=[1], metric="amplitude", amplitudeAlgorithm="mean")
        with patch("comparison_stats.daily_records", side_effect=AssertionError("daily reread")), \
                patch("comparison_stats.read_minute_bars", side_effect=AssertionError("minute reread")):
            job, reused = self.result(**spec)
        self.assertEqual(job["cached"], 3)
        _, fresh = self.result(**spec, refresh=True)
        self.assertEqual(self.plain(reused), self.plain(fresh))

    def test_partial_factor_backfill_never_cache_inconsistent_results(self):
        self.provider.cache_dir.mkdir(exist_ok=True)
        (self.provider.cache_dir / "000001.SZ-2026.json").write_text(json.dumps({
            "source": "Tushare", "code": "000001.SZ", "factors": {self.days[-2]: 1, self.days[-1]: 1}}))
        original = self.provider.factors
        def cached_only(*args, **kwargs):
            if kwargs.get("cache_only"):
                return original(*args, **kwargs)
            raise DataError("测试环境不补齐复权因子。")
        with patch.object(self.provider, "factors", side_effect=cached_only) as factors:
            _, result = self.result(codes=["000001"], adjust="qfq", windows=[1, 3])
            self.assertEqual(result["series"][0]["windows"][0]["eligible"], 1)
            self.assertEqual(result["series"][0]["windows"][1]["eligible"], 0)
            job, _ = self.result(codes=["000001"], adjust="qfq", windows=[1, 3], bins=[0])
            self.assertEqual(job["cached"], 0)
            self.assertEqual(factors.call_count, 4)
            self.assertFalse(self.stats.input_cache.entries)
        self.assertEqual([call.kwargs.get("cache_only", False) for call in factors.call_args_list], [True, False, True, False])

    def test_cycle_reuses_raw_rows_but_rebuilds_changed_reference_groups(self):
        selected = self.days[-6:]
        ranges = [dict(start=selected[i] + " 15:00", end=selected[i + 1] + " 15:00") for i in (0, 2, 4)]
        context = dict(reference="000001", basePeriod="day", basis="close", adjust="none", signature="cycle-a")
        spec = dict(codes=["000001"], period="cycle", metric="amplitude", amplitudeAlgorithm="mean",
                    cycleContext=context, windows=[2])
        with patch("cycle_periods.resolve", return_value=(None, ranges, context)):
            self.result(**spec)
        ranges[1]["start"] = selected[1] + " 15:00"
        context["signature"] = "cycle-b"
        with patch("cycle_periods.resolve", return_value=(None, ranges, context)):
            with patch("comparison_stats.daily_records", side_effect=AssertionError("reread")):
                job, reused = self.result(**spec)
            self.assertEqual(job["cached"], 1)
            _, fresh = self.result(**spec, refresh=True)
        self.assertEqual(self.plain(reused), self.plain(fresh))

    def test_cancel_during_factor_wait_cannot_publish_or_write_inputs(self):
        entered, release = threading.Event(), threading.Event()
        def blocked(*args, **kwargs):
            entered.set(); release.wait(5)
            return dict.fromkeys(self.days, 1), {}
        with patch.object(self.provider, "factors", side_effect=blocked):
            job = self.manager.start({**self.body(), "adjust": "qfq"})
            try:
                self.assertTrue(entered.wait(3))
                cancelled = self.manager.cancel(job["id"])
            finally:
                release.set()
            for worker in self.manager.workers:
                worker.join(5)
        self.assertEqual(self.manager.status(job["id"]), cancelled)
        self.assertNotIn(job["id"], self.stats.snapshots)
        self.assertFalse(self.stats.input_cache.entries)

    def test_cancellation_during_source_preparation_cannot_restart_the_job(self):
        entered, release = threading.Event(), threading.Event()
        original = self.stats.price_files
        def blocked(*args):
            entered.set(); release.wait(5)
            return original(*args)
        with patch.object(self.stats, "price_files", side_effect=blocked):
            job = self.manager.start(self.body())
            try:
                self.assertTrue(entered.wait(3))
                cancelled = self.manager.cancel(job["id"])
            finally:
                release.set()
            for worker in self.manager.workers:
                worker.join(5)
        self.assertEqual(self.manager.status(job["id"]), cancelled)
        self.assertNotIn(job["id"], self.stats.snapshots)
        self.assertFalse(self.stats.input_cache.entries)

    def test_external_factor_change_after_loading_rejects_inputs_and_result(self):
        self.provider.cache_dir.mkdir(exist_ok=True)
        factor_path = self.provider.cache_dir / "000001.SZ-2025.json"
        barrier = threading.Barrier(3)
        load = self.stats.load_distribution
        def synchronized(*args):
            loaded = load(*args)
            barrier.wait(timeout=5)
            return loaded
        original = __import__("comparison_stats").Instrument.value
        changed = False
        def change(instrument, *args, **kwargs):
            nonlocal changed
            if not changed:
                factor_path.write_text("{}")
                changed = True
            return original(instrument, *args, **kwargs)
        with patch("comparison_stats.Instrument.value", new=change), \
                patch.object(self.stats, "load_distribution", side_effect=synchronized):
            job = self.manager.start(self.body())
            for worker in self.manager.workers:
                worker.join(5)
        self.assertEqual(self.manager.status(job["id"])["status"], "failed")
        self.assertIn("复权因子", self.manager.status(job["id"])["error"])
        self.assertNotIn(job["id"], self.stats.snapshots)
        self.assertFalse(self.stats.input_cache.entries)

    def test_factor_replacement_after_preparation_rejects_every_analysis(self):
        self.provider.cache_dir.mkdir(exist_ok=True)
        factor_path = self.provider.cache_dir / "000001.SZ-2026.json"
        original = self.stats.prepare_factors
        for analysis in ("distribution", "records", "transition"):
            with self.subTest(analysis=analysis):
                factor_path.write_text(json.dumps({"source": "Tushare", "code": "000001.SZ",
                    "factors": {self.days[-1]: 1}}))
                self.stats.input_cache.invalidate({"000001"})
                def factors(code, year, dates, refresh, **kwargs):
                    if kwargs.get("cache_only"):
                        return {self.days[-1]: 1}, {"factorCacheFingerprint": factor_cache_fingerprint(factor_path)}
                    factor_path.write_text(json.dumps({"source": "Tushare", "code": code,
                        "factors": dict.fromkeys(self.days, 1)}))
                    return dict.fromkeys(self.days, 1), {"factorCacheFingerprint": factor_cache_fingerprint(factor_path)}
                def replace_after_preparation(*args, **kwargs):
                    prepared = original(*args, **kwargs)
                    factor_path.write_text(json.dumps({"source": "Tushare", "code": "000001.SZ",
                        "factors": dict.fromkeys(self.days, 2.0)}))
                    return prepared
                body = {**self.body(), "codes": ["000001"], "adjust": "qfq", "analysis": analysis}
                if analysis == "transition":
                    body.update(baselineAt=self.days[-6] + " 15:00", beforeDays=1, afterWindows=[1])
                with patch.object(self.provider, "factors", side_effect=factors), \
                        patch.object(self.stats, "prepare_factors", side_effect=replace_after_preparation):
                    job = self.manager.start(body)
                    for worker in self.manager.workers:
                        worker.join(5)
                status = self.manager.status(job["id"])
                self.assertEqual(status["status"], "failed")
                self.assertIn("复权因子", status["error"])
                self.assertNotIn(job["id"], self.stats.snapshots)
                self.assertFalse(self.stats.input_cache.entries)

    def test_unexpected_worker_failure_drains_and_rejects_the_snapshot(self):
        original = self.stats.load
        def broken(*args):
            if args[0]["key"] == "000002":
                raise RuntimeError("模拟加载异常")
            return original(*args)
        with patch.object(self.stats, "load", side_effect=broken):
            job = self.manager.start(self.body())
            for worker in self.manager.workers:
                worker.join(5)
        self.assertEqual(self.manager.status(job["id"])["status"], "failed")
        self.assertNotIn(job["id"], self.stats.snapshots)
        self.assertFalse(self.stats.input_cache.entries)
        self.assertFalse(any(thread.name.startswith("comparison-load") for thread in threading.enumerate()))

    def test_price_factor_calendar_refresh_and_evening_invalidate_inputs(self):
        factor_path = self.provider.cache_dir / "000002.SZ-2025.json"
        self.provider.cache_dir.mkdir(exist_ok=True)
        with patch.object(self.provider, "factors", return_value=(dict.fromkeys(self.days, 1), {})):
            self.result(adjust="qfq")
            self.prices[2][-1] += 1; self.write(2)
            job, _ = self.result(adjust="qfq", bins=[0])
            self.assertEqual(job["cached"], 2)
            for content in ("{}", '{"changed": true}', None):
                if content is None:
                    factor_path.unlink()
                else:
                    factor_path.write_text(content)
                job, _ = self.result(adjust="qfq", bins=[-1, 0])
                self.assertEqual(job["cached"], 2)
            # The fallback common calendar is stock 1's daily file.
            self.prices[1][0] += 1; self.write(1)
            job, _ = self.result(adjust="qfq", bins=[-2, 0])
            self.assertEqual(job["cached"], 0)
            self.clock = self.clock.replace(hour=18)
            job, _ = self.result(adjust="qfq", bins=[-3, 0])
            self.assertEqual(job["cached"], 0)
            job, _ = self.result(adjust="qfq", refresh=True)
            self.assertEqual(job["cached"], 0)

    def test_only_four_objects_start_and_cancel_drains_before_the_next_build(self):
        self.expand()
        entered, release = threading.Event(), threading.Event()
        calls, call_lock = [], threading.Lock()
        original = self.stats.load
        def blocked(*args):
            with call_lock:
                calls.append(args[0]["key"])
                if len(calls) == 4:
                    entered.set()
            if not release.wait(5):
                raise RuntimeError("load did not drain")
            return original(*args)
        with patch.object(self.stats, "load", side_effect=blocked):
            job = self.manager.start(self.body())
            try:
                self.assertTrue(entered.wait(3))
                cancelled = self.manager.cancel(job["id"])
                next_body = self.body(); next_body["bins"] = [0]
                next_job = self.manager.start(next_body)
                time.sleep(.03)
                self.assertEqual(len(calls), 4)
                self.assertEqual(self.manager.status(next_job["id"])["status"], "queued")
                self.assertEqual(self.manager.status(job["id"]), cancelled)
                self.assertTrue(any(worker.is_alive() for worker in self.manager.workers))
            finally:
                release.set()
            next_job = self.wait(next_job)
        self.assertNotIn(job["id"], self.stats.snapshots)
        self.assertEqual(self.manager.status(job["id"]), cancelled)
        self.assertEqual(len(calls), 13)
        self.assertEqual(next_job["processed"], 9)

    def test_preparing_factors_progress_and_diagnostics(self):
        entered, release = threading.Event(), threading.Event()
        def blocked(*args, **kwargs):
            entered.set()
            release.wait(5)
            return dict.fromkeys(self.days, 1), {}
        with patch.object(self.provider, "factors", side_effect=blocked), self.assertLogs("kline30", level="INFO") as logs:
            job = self.manager.start({**self.body(), "adjust": "qfq"})
            try:
                self.assertTrue(entered.wait(3))
                self.assertEqual(self.manager.status(job["id"])["phase"], "准备复权因子")
            finally:
                release.set()
            job = self.wait(job)
        timing = self.stats.timings[job["id"]]
        self.assertGreater(timing["factorSeconds"], 0)
        self.assertGreater(timing["aggregateSeconds"], 0)
        self.assertIn("cached=0/3", logs.output[0])
        self.assertIn("factor_wait=", logs.output[0])


class InputCacheTests(unittest.TestCase):
    def test_budget_lru_invalidation_and_oversized_entries(self):
        entry = dict(signature="v", data=[Decimal("1.23456789")] * 100)
        key = ("a",)
        cost = retained_size((key, entry))
        cache = ComparisonInputCache(cost * 2 + 50)
        cache.put(key, entry); cache.put(("b",), dict(entry))
        self.assertIs(cache.get(key, "v"), entry)
        cache.put(("c",), dict(entry))
        self.assertIsNone(cache.get(("b",), "v"))
        self.assertLessEqual(cache.bytes, cache.budget)
        self.assertIsNone(cache.get(key, "changed"))
        cache.invalidate({"c"})
        self.assertEqual(cache.bytes, 0)
        cache.budget = cost - 1
        cache.put(key, entry)
        self.assertFalse(cache.entries)

    def test_shared_gate_limits_four_and_recovers_after_failure(self):
        gate = NetworkGate(interval=0)
        entered, release = threading.Event(), threading.Event()
        lock, active, peak, starts = threading.Lock(), 0, 0, 0
        def request(i):
            nonlocal active, peak, starts
            try:
                with gate.request():
                    with lock:
                        active += 1; starts += 1; peak = max(peak, active)
                        if starts == 4:
                            entered.set()
                    try:
                        release.wait(3)
                        if i == 0:
                            raise DataError("simulated failure")
                    finally:
                        with lock:
                            active -= 1
            except DataError:
                pass
        with ThreadPoolExecutor(8) as pool:
            pending = [pool.submit(request, i) for i in range(8)]
            try:
                self.assertTrue(entered.wait(2))
                self.assertEqual(starts, 4)
            finally:
                release.set()
            for future in pending:
                future.result()
        self.assertEqual(peak, 4)
        self.assertEqual(starts, 8)

    def test_shared_gate_preserves_point_35_start_interval(self):
        current, starts = [10.], []
        def sleep(delay):
            current[0] += delay
        with patch("runtime_support.time.monotonic", side_effect=lambda: current[0]), \
                patch("runtime_support.time.sleep", side_effect=sleep):
            gate = NetworkGate()
            for _ in range(8):
                with gate.request():
                    starts.append(current[0])
            self.assertEqual(gate.interval, .35)
        for a, b in zip(starts, starts[1:]):
            self.assertAlmostEqual(b - a, .35)


class SyntheticDistributionCacheTests(unittest.TestCase):
    def test_synthetic_first_build_threshold_reuse_and_member_change(self):
        from test_industry_indices import IndustryIndexTests
        fixture = IndustryIndexTests()
        fixture.setUp()
        self.addCleanup(fixture.doCleanups)
        fixture.seed()
        self.manager = fixture.owner
        self.wait = fixtures.ComparisonStatsJobTests.wait.__get__(self)
        body = dict(consumer="comparison-stats", codes=[fixture.key], reference=fixture.key,
                    baselineDate=fixture.days[0], period="day", adjust="qfq", metric="change",
                    comparisonMode="relative", windows=[1], timeline=[fixture.days[-1] + " 15:00"])
        first = self.wait(self.manager.start(body))
        with patch.object(fixture.engine, "read", side_effect=AssertionError("synthetic reread")):
            changed = self.wait(self.manager.start({**body, "bins": [0]}))
        self.assertEqual(changed["cached"], 1)
        fixture.group["codes"] = fixture.group["codes"][:2]
        next_job = self.wait(self.manager.start({**body, "bins": [-1, 0]}))
        self.assertEqual(next_job["cached"], 0)
        self.assertNotEqual(next_job["id"], first["id"])
