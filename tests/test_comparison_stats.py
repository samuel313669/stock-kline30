import _bootstrap  # noqa: F401
import datetime as dt
from decimal import Decimal
import json
import threading
import types
import unittest
from unittest.mock import patch
from http.server import ThreadingHTTPServer
from urllib.request import Request, urlopen

from comparison_stats import Instrument, validate
from market_data import DataError, TZ
from market_stats import StatsNotReady
from server import make_handler
from test_board_indices import daily
from test_market_data import minute
import test_list_breadth as fixtures


def rows(prices):
    return [[f"2026-01-{i + 5:02}", "15:00", price, price + 2, price - 1, price, 100] for i, price in enumerate(prices)]


class InstrumentTests(unittest.TestCase):
    def instrument(self, values, period="day", factors=None):
        return Instrument(values, values, factors or {}, "qfq" if factors is not None else "none",
                          [row[0] for row in values], period, None)

    def test_returns_independent_endpoints_forward_reverse_and_same(self):
        values = rows([10, 11, 12])
        index = self.instrument(values, factors={values[0][0]: 1, values[-1][0]: 1})
        first, last = values[0][0] + " 15:00", values[-1][0] + " 15:00"
        self.assertEqual(index.value(first, last, "change", "span")[0], Decimal(20))
        self.assertAlmostEqual(float(index.value(last, first, "change", "span")[0]), -100 / 6)
        self.assertEqual(index.value(first, first, "amplitude", "span")[0], 0)
        self.assertIsNone(index.value(first, last, "amplitude", "span")[0])

    def test_three_amplitudes_exclude_left_bar_and_use_base_denominator(self):
        values = rows([10, 10, 10, 10])
        values[0][3] = 999
        values[1][3:5] = [13, 9]
        values[2][3:5] = [12, 8]
        values[3][3:5] = [11, 10]
        index = self.instrument(values)
        first, last = values[0][0] + " 15:00", values[-1][0] + " 15:00"
        self.assertEqual(index.value(first, last, "amplitude", "span")[0], 50)
        self.assertEqual(index.value(first, last, "amplitude", "max")[0], 40)
        self.assertEqual(index.value(first, last, "amplitude", "mean")[0], 30)
        self.assertEqual(index.value(last, first, "amplitude", "span")[0], 50)

    def test_week_and_month_clip_boundary_and_require_prior_period_close(self):
        values = [[day, "15:00", 10, high, low, 10, 1] for day, high, low in [
            ("2025-12-31", 900, 1), ("2026-01-02", 900, 1), ("2026-01-05", 99, 1),
            ("2026-01-06", 12, 9), ("2026-01-07", 13, 9)]]
        for period in ("week", "month"):
            index = self.instrument(values, period)
            self.assertEqual(index.value("2026-01-05 15:00", "2026-01-07 15:00", "amplitude", "span")[0], 40)
            self.assertEqual(index.value("2026-01-05 15:00", "2026-01-07 15:00", "amplitude", "max")[0], 40)
            self.assertEqual(index.value("2026-01-05 15:00", "2026-01-07 15:00", "amplitude", "mean")[0], 40)

    def test_calendar_gap_missing_factor_and_missing_previous(self):
        values = rows([10, 10, 10])
        index = Instrument([values[0], values[2]], values, {}, "none", [row[0] for row in values], "day", None)
        self.assertIsNone(index.value("2026-01-05 15:00", "2026-01-07 15:00", "amplitude", "span")[0])
        index = self.instrument(values, "week")
        self.assertIsNone(index.value("2026-01-05 15:00", "2026-01-07 15:00", "amplitude", "mean")[0])

    def test_minute_interval_full_slots_and_prior_day_close(self):
        days = ["2026-01-05", "2026-01-06"]
        daily_rows = [[day, "15:00", 10, 12, 9, 10, 1] for day in days]
        minutes = [[days[-1], f"09:{n:02}", 10, 12, 9, 10, 1] for n in (35, 40, 45, 50, 55)] + [[days[-1], "10:00", 10, 12, 9, 10, 1]]
        index = Instrument(minutes, daily_rows, {}, "none", days, "30", None)
        for algorithm in ("span", "max", "mean"):
            self.assertEqual(index.value(days[0] + " 15:00", days[-1] + " 10:00", "amplitude", algorithm, relative=True)[0], 30)
        missing = Instrument(minutes[1:], daily_rows, {}, "none", days, "30", None)
        self.assertIsNone(missing.value(days[0] + " 15:00", days[-1] + " 10:00", "amplitude", "span")[0])

    def test_parameter_validation(self):
        body = dict(codes=["000001"], reference="000001", period="day", adjust="none", timeline=["2026-01-06 15:00"])
        clock = dt.datetime(2026, 1, 20, tzinfo=TZ)
        for extra in [dict(bins=[]), dict(bins=[1, 1]), dict(bins=[float("nan")]), dict(windows=[1, 1]),
                      dict(windows=[3841]), dict(windows=list(range(1, 10))), dict(metric="amplitude", bins=[0]),
                      dict(thresholds={"greater": True, "less": 0}), dict(baselineAt="2027-01-01 15:00")]:
            with self.subTest(extra=extra), self.assertRaises(DataError):
                validate({**body, **extra}, clock)

    def test_relative_month_does_not_use_later_prices(self):
        values = rows([10, 10, 10, 10])
        values[-1][3] = 99999
        index = self.instrument(values, "month")
        # Previous month close is required by the current-period candle convention.
        prior = ["2025-12-31", "15:00", 10, 10, 10, 10, 1]
        index = self.instrument([prior, *values], "month")
        for algorithm in ("span", "max", "mean"):
            self.assertEqual(index.value("2026-01-05 15:00", "2026-01-07 15:00", "amplitude", algorithm, relative=True)[0], 30)

    def test_minute_endpoint_requires_complete_current_period(self):
        daily_rows = rows([10, 10])
        minute_rows = [["2026-01-06", f"09:{n:02}", 10, 11, 9, 10, 1] for n in (35, 40, 45, 50, 55)]
        minute_rows += [["2026-01-06", "10:00", 10, 11, 9, 10, 1]]
        index = Instrument(minute_rows[1:], daily_rows, {}, "none", [r[0] for r in daily_rows], "30", None)
        self.assertIsNone(index.value("2026-01-05 15:00", "2026-01-06 10:00", "change", "span", relative=True)[0])


class ComparisonStatsJobTests(unittest.TestCase):
    setUp = fixtures.ListBreadthTests.setUp
    path = fixtures.ListBreadthTests.path
    write = fixtures.ListBreadthTests.write
    wait = fixtures.ListBreadthTests.wait

    def body(self, **extra):
        return dict(consumer="comparison-stats", codes=[stock["key"] for stock in self.stocks], reference="000001",
                    period="day", adjust="none", timeline=[self.days[-1] + " 15:00"], comparisonMode="relative", windows=[1], **extra)

    def result(self, **extra):
        body = self.body(); body.update(extra)
        job = self.wait(self.manager.start(body))
        return job, self.manager.query({"consumer": "comparison-stats", "version": job["id"]})

    def signed(self):
        for key, last in ((1, 1100), (2, 900), (3, 1000)):
            self.prices[key] = [1000] * len(self.days)
            self.prices[key][-1] = last
            self.write(key)

    def save_factors(self, code, values):
        self.provider.cache_dir.mkdir(exist_ok=True)
        (self.provider.cache_dir / f"{code}-2026.json").write_text(json.dumps({
            "code": code, "source": "Tushare", "factors": values, "fetchedAt": self.clock.isoformat()}))

    def test_signed_strict_thresholds_bins_dedup_and_overlapping(self):
        self.signed()
        _, result = self.result(codes=["000001", "000001", "000002", "000003"], bins=[-10, 0, 10], thresholds=dict(greater=10, less=-10))
        row = result["series"][0]["windows"][0]
        self.assertEqual(result["scopeTotal"], 3)
        self.assertEqual(row["direction"], dict(up=1, down=1, flat=1))
        self.assertEqual(row["bins"], [0, 1, 1, 1])
        self.assertEqual(row["thresholds"], dict(greater=0, less=0))
        _, result = self.result(thresholds=dict(greater=-5, less=5))
        self.assertEqual(result["series"][0]["windows"][0]["thresholds"], dict(greater=2, less=2))

    def test_multiple_windows_relative_no_future_and_zero_eligible(self):
        self.signed()
        _, result = self.result(windows=[3840, 1, 3])
        rows = result["series"][0]["windows"]
        self.assertEqual([row["window"] for row in rows], [1, 3, 3840])
        self.assertTrue(all(row["baselineAt"] < result["series"][0]["at"] for row in rows if row["baselineAt"]))
        self.assertEqual((rows[-1]["eligible"], rows[-1]["missing"]), (0, 3))
        self.assertEqual(rows[-1]["rates"]["bins"], [None] * 8)

    def test_cache_invalidates_on_price_calendar_and_factor_dependencies(self):
        original, _ = self.result()
        cached, _ = self.result()
        self.assertEqual(original["id"], cached["id"])
        self.prices[1][-1] += 1; self.write(1)
        with self.assertRaises(StatsNotReady):
            self.manager.query({"consumer": "comparison-stats", "version": original["id"]})
        changed, _ = self.result()
        self.assertNotEqual(changed["id"], original["id"])
        self.provider.cache_dir.mkdir(exist_ok=True)
        (self.provider.cache_dir / "000001.SZ-2026.json").write_text("{}")
        factors, _ = self.result()
        self.assertNotEqual(factors["id"], changed["id"])

    def test_fixed_baseline_outside_window_and_backwards(self):
        self.signed()
        _, result = self.result(comparisonMode="fixed", baselineAt=self.days[-1] + " 15:00", timeline=[self.days[-2] + " 15:00"])
        row = result["series"][0]["windows"][0]
        self.assertEqual(row["baselineAt"], self.days[-1] + " 15:00")
        self.assertEqual(row["direction"], dict(up=1, down=1, flat=1))

    def test_mixed_raw_index_and_adjusted_stock(self):
        self.signed()
        self.save_factors("000001.SZ", {day: 1 for day in self.days})
        path = self.home / "vipdoc/sh/lday/sh000001.day"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"".join(daily(day, 1000) for day in self.days))
        stock = dict(key="index-sh-000001", code="000001.SH", exchange="sh", name="上证指数", instrumentType="market-index")
        catalog = {row["key"]: row for row in self.stocks}; catalog[stock["key"]] = stock
        with patch.object(self.manager.comparison_stats.manager, "_catalog", return_value=catalog), \
                patch.object(self.provider, "factors", return_value=({day: 1 for day in self.days}, {})) as factors:
            _, result = self.result(codes=["000001", stock["key"]], adjust="qfq")
        self.assertEqual(factors.call_count, 1)
        self.assertTrue(factors.call_args.kwargs["cache_only"])
        self.assertEqual(result["series"][0]["windows"][0]["eligible"], 2)

    def test_cross_year_and_missing_interval_affects_amplitude_only(self):
        selected = ["2025-12-31", "2026-01-02", "2026-01-05"]
        path = self.home / "vipdoc/sh/lday/sh000001.day"; path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"".join(daily(day, 1000) for day in selected))
        self.path(1).write_bytes(daily(selected[0], 1000) + daily(selected[-1], 1100))
        kwargs = dict(codes=["000001"], timeline=[selected[-1] + " 15:00"], windows=[2])
        _, result = self.result(**kwargs)
        self.assertEqual(result["series"][0]["windows"][0]["eligible"], 1)
        _, result = self.result(**kwargs, metric="amplitude")
        self.assertEqual(result["series"][0]["windows"][0]["eligible"], 0)

    def test_partial_factor_cache_keeps_independent_endpoints(self):
        self.signed()
        self.save_factors("000001.SZ", {self.days[-3]: 1, self.days[-1]: 1})
        original = self.provider.factors
        def cached_only(*args, **kwargs):
            if kwargs.get("cache_only"):
                return original(*args, **kwargs)
            raise DataError("测试环境不补齐复权因子。")
        with patch.object(self.provider, "factors", side_effect=cached_only) as factors:
            _, result = self.result(codes=["000001"], adjust="qfq", windows=[2])
            self.assertEqual(result["series"][0]["windows"][0]["eligible"], 1)
            _, result = self.result(codes=["000001"], adjust="qfq", windows=[2], metric="amplitude")
            self.assertEqual(result["series"][0]["windows"][0]["eligible"], 0)
        self.assertTrue(any(call.kwargs.get("cache_only") for call in factors.call_args_list))
        self.assertTrue(any(not call.kwargs.get("cache_only") for call in factors.call_args_list))

    def test_adjusted_statistics_backfill_cold_cache_before_parallel_reads(self):
        self.signed()
        calls = []
        def factors(code, year, dates, refresh, **kwargs):
            calls.append(kwargs)
            return ({} if kwargs.get("cache_only") else dict.fromkeys(self.days, 1)), {}
        with patch.object(self.provider, "factors", side_effect=factors) as fetched:
            _, result = self.result(codes=["000001"], adjust="qfq", windows=[2])
        row = result["series"][0]["windows"][0]
        self.assertEqual((row["eligible"], row["missing"]), (1, 0))
        self.assertEqual([call.kwargs.get("cache_only", False) for call in fetched.call_args_list], [True, False])
        self.assertEqual(calls, [call.kwargs for call in fetched.call_args_list])

    def test_cycle_uses_reference_ranges_and_clips_partial_relative_window(self):
        selected = self.days[-6:]
        ranges = [dict(start=selected[i] + " 15:00", end=selected[i + 1] + " 15:00",
                       sourceTimes=[day + " 15:00" for day in selected[i:i + 2]]) for i in (0, 2, 4)]
        context = dict(reference="000001", basePeriod="day", basis="close", adjust="none", signature="test")
        with patch("cycle_periods.resolve", return_value=(None, ranges, context)):
            for algorithm in ("span", "max", "mean"):
                _, result = self.result(codes=["000001"], period="cycle", metric="amplitude", amplitudeAlgorithm=algorithm,
                                       cycleContext=context, windows=[2])
                self.assertEqual(result["series"][0]["windows"][0]["eligible"], 1)

    def test_week_month_jobs_use_full_daily_interval(self):
        for period in ("week", "month"):
            for algorithm in ("span", "max", "mean"):
                _, result = self.result(codes=["000001"], period=period, metric="amplitude", amplitudeAlgorithm=algorithm, windows=[3])
                self.assertEqual(result["series"][0]["windows"][0]["eligible"], 1)

    def test_empty_scope_and_missing_baseline_return_no_fabricated_rates(self):
        _, result = self.result(codes=[])
        row = result["series"][0]["windows"][0]
        self.assertEqual((row["eligible"], row["missing"]), (0, 0))
        self.assertTrue(all(value is None for value in row["rates"]["direction"].values()))

    def test_cancellation_during_read_cannot_publish_snapshot(self):
        entered, release = threading.Event(), threading.Event()
        original = self.manager.comparison_stats.load
        def delayed(*args, **kwargs):
            entered.set(); release.wait(5)
            return original(*args, **kwargs)
        with patch.object(self.manager.comparison_stats, "load", side_effect=delayed):
            job = self.manager.start(self.body())
            self.assertTrue(entered.wait(5))
            self.manager.cancel(job["id"]); release.set()
            for worker in self.manager.workers:
                worker.join(5)
        self.assertEqual(self.manager.status(job["id"])["status"], "cancelled")
        self.assertNotIn(job["id"], self.manager.comparison_stats.snapshots)

    def test_mid_calculation_price_change_fails_instead_of_caching_inconsistent_data(self):
        original = self.manager.comparison_stats.load
        def changed(*args, **kwargs):
            value = original(*args, **kwargs)
            self.prices[1][-1] += 1; self.write(1)
            return value
        with patch.object(self.manager.comparison_stats, "load", side_effect=changed):
            job = self.manager.start(self.body())
            for worker in self.manager.workers:
                worker.join(5)
        self.assertEqual(self.manager.status(job["id"])["status"], "failed")
        self.assertIn("更新", self.manager.status(job["id"])["error"])

    def test_existing_http_job_routes_and_new_static_asset(self):
        handler = make_handler(self.provider, types.SimpleNamespace(clock=lambda: self.clock), periods=object(), indicators=self.manager)
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        self.addCleanup(server.server_close); self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"
        def post(path, body):
            with urlopen(Request(base + path, data=json.dumps(body).encode(), headers={"Content-Type": "application/json"})) as response:
                return json.load(response)
        job = self.wait(post("/api/indicator-stats/jobs", self.body()))
        with urlopen(base + "/api/indicator-stats/jobs/" + job["id"]) as response:
            self.assertEqual(json.load(response)["status"], "complete")
        data = post("/api/indicator-stats/query", dict(consumer="comparison-stats", version=job["id"]))
        self.assertEqual(data["scopeTotal"], 3)
        with urlopen(base + "/comparison-stats.js") as response:
            self.assertIn(b"ComparisonStats", response.read())

    def test_today_minute_calendar_is_verified_without_future_daily_close(self):
        path = self.home / "vipdoc/sz/fzline/sz000001.lc5"; path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"".join(minute(self.clock.date(), m) for m in range(575, 601, 5)))
        _, result = self.result(codes=["000001"], period="30", timeline=[self.clock.date().isoformat() + " 10:00"], windows=[1])
        row = result["series"][0]["windows"][0]
        self.assertEqual(row["eligible"], 1)
        self.assertEqual(row["baselineAt"], self.days[-1] + " 15:00")
