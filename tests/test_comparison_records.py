"""Record statistics use prior chart candles, complete coverage and strict extrema."""
import _bootstrap  # noqa: F401
import datetime as dt
import unittest
from unittest.mock import patch

from comparison_stats import validate
from market_data import DataError, TZ
from market_stats import StatsNotReady
from test_board_indices import daily
from test_market_data import minute
import test_comparison_stats as statsfixtures
import test_list_breadth as fixtures


class RecordsJobTests(unittest.TestCase):
    setUp = fixtures.ListBreadthTests.setUp
    path = fixtures.ListBreadthTests.path
    write = fixtures.ListBreadthTests.write
    wait = fixtures.ListBreadthTests.wait

    def body(self, **extra):
        return {**statsfixtures.ComparisonStatsJobTests.body(self), "analysis": "records", **extra}

    result = statsfixtures.ComparisonStatsJobTests.result

    def test_strict_equal_overlap_dedup_and_insufficient_history(self):
        for key in self.prices:
            self.prices[key] = [1000] * len(self.days)
            self.write(key)
        blob = self.path(1).read_bytes()
        self.path(1).write_bytes(blob[:-32] + daily(self.days[-1], 1000, high=1040, low=970))
        _, data = self.result(codes=["000001", "000001", "000002"], windows=[3840, 1, 1])
        row, missing = data["series"][0]["windows"]
        self.assertEqual(data["windows"], [1, 3840])
        self.assertEqual(data["algorithmVersion"], 3)
        self.assertEqual(row["counts"], dict(high=1, low=1))
        self.assertEqual(row["rates"], dict(high=50, low=50))
        self.assertEqual((missing["eligible"], missing["missing"], missing["rates"]), (0, 2, dict(high=None, low=None)))
        _, overlap = self.result(codes=["000001"], windows=[1])
        self.assertEqual(overlap["series"][0]["windows"][0]["rates"], dict(high=100, low=100))

    def test_full_history_over_seventy_days_and_each_object_loaded_once(self):
        with patch.object(self.manager.comparison_stats, "load", wraps=self.manager.comparison_stats.load) as load:
            _, data = self.result(windows=[60], timeline=[day + " 15:00" for day in self.days[-3:]])
        self.assertEqual(load.call_count, 3)
        self.assertTrue(all(point["windows"][0]["eligible"] == 3 for point in data["series"]))

    def test_short_fallback_reference_calendar_does_not_truncate_other_objects_history(self):
        self.path(1).write_bytes(b"".join(daily(day, 1000) for day in self.days[-30:]))
        _, data = self.result(codes=["000001", "000002"], windows=[60])
        row = data["series"][0]["windows"][0]
        self.assertEqual((row["eligible"], row["missing"]), (1, 1))

    def test_missing_history_current_price_and_factors_have_reasons(self):
        self.write(1, skip=[self.days[-2]])
        _, data = self.result(codes=["000001"], reference="000003", windows=[1])
        self.assertEqual(data["series"][0]["windows"][0]["missing"], 1)
        with patch.object(self.provider, "factors", return_value=({day: 1 for day in self.days[:-1]}, {})):
            _, data = self.result(codes=["000002"], adjust="qfq", windows=[1])
        self.assertIn("复权因子", next(iter(data["series"][0]["windows"][0]["reasons"])))
        self.write(2, skip=[self.days[-1]])
        _, data = self.result(codes=["000002"], windows=[1])
        self.assertEqual(data["series"][0]["windows"][0]["eligible"], 0)

    def test_mixed_raw_index_and_adjusted_stock(self):
        path = self.home / "vipdoc/sh/lday/sh000001.day"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"".join(daily(day, 1000) for day in self.days))
        index = dict(key="index-sh-000001", code="000001.SH", exchange="sh", name="指数", instrumentType="market-index")
        catalog = {row["key"]: row for row in [*self.stocks, index]}
        with patch.object(self.manager.comparison_stats.manager, "_catalog", return_value=catalog), patch.object(self.provider, "factors", return_value=({}, {})) as factors:
            _, data = self.result(codes=["000001", index["key"]], adjust="qfq", windows=[1])
        self.assertEqual(factors.call_count, 2)
        self.assertEqual([call.kwargs.get("cache_only", False) for call in factors.call_args_list], [True, False])
        row = data["series"][0]["windows"][0]
        self.assertEqual((row["eligible"], row["missing"]), (1, 1))

    def test_adjustment_precedes_extrema_comparison_without_rounding_or_raw_fallback(self):
        self.prices[1] = [1000] * len(self.days)
        self.prices[1][-1] = 1100; self.write(1)
        factors = {day: .5 if day == self.days[-1] else 1 for day in self.days}
        _, raw = self.result(codes=["000001"], windows=[1])
        self.assertEqual(raw["series"][0]["windows"][0]["counts"], dict(high=1, low=0))
        with patch.object(self.provider, "factors", return_value=(factors, {})):
            for adjust in ("qfq", "hfq"):
                _, data = self.result(codes=["000001"], windows=[1], adjust=adjust)
                self.assertEqual(data["series"][0]["windows"][0]["counts"], dict(high=0, low=1))

    def test_week_month_count_aggregated_candles_and_clip_future_prices(self):
        for period, n in [("week", 8), ("month", 3)]:
            _, data = self.result(period=period, windows=[n])
            self.assertEqual(data["series"][0]["windows"][0]["eligible"], 3)
        at = self.days[-3] + " 15:00"
        _, before = self.result(period="week", windows=[2], timeline=[at, self.days[-1] + " 15:00"])
        self.prices[1][-1] = 99999; self.write(1)
        _, after = self.result(period="week", windows=[2], timeline=[at, self.days[-1] + " 15:00"])
        self.assertEqual(before["series"][0], after["series"][0])

    def test_minute_windows_use_complete_thirty_minute_bars(self):
        today = self.clock.date()
        path = self.path(1, minutes=True)
        path.write_bytes(b"".join(minute(today, m, prices=(10, 12 if m <= 600 else 14, 9 if m <= 600 else 8, 11)) for m in range(575, 631, 5)))
        _, data = self.result(codes=["000001"], period="30", windows=[1, 2], timeline=[today.isoformat() + " 10:30"])
        first, second = data["series"][0]["windows"]
        self.assertEqual(first["counts"], dict(high=1, low=1))
        self.assertEqual(first["eligible"], 1)
        self.assertEqual(second["eligible"], 0)
        path.write_bytes(path.read_bytes() + b"".join(minute(today, m, prices=(1000, 1002, 999, 1001)) for m in range(635, 661, 5)))
        _, future = self.result(codes=["000001"], period="30", windows=[1, 2], timeline=[today.isoformat() + " 10:30"])
        self.assertEqual(data["series"], future["series"])
        path.write_bytes(path.read_bytes()[32:])
        _, data = self.result(codes=["000001"], period="30", windows=[1], timeline=[today.isoformat() + " 10:30"])
        self.assertEqual(data["series"][0]["windows"][0]["missing"], 1)

    def test_minute_history_reads_across_years_in_one_pass(self):
        selected = ["2025-12-31", "2026-01-02"]
        self.path(1).write_bytes(b"".join(daily(day, 1000) for day in selected))
        self.path(1, minutes=True).write_bytes(b"".join(minute(dt.date.fromisoformat(day), m) for day, slots in [
            (selected[0], range(875, 901, 5)), (selected[1], range(575, 601, 5))] for m in slots))
        with patch("comparison_stats.read_minute_bars", wraps=__import__("comparison_stats").read_minute_bars) as read:
            _, data = self.result(codes=["000001"], period="30", windows=[1], timeline=[selected[-1] + " 10:00"])
        self.assertEqual(read.call_count, 1)
        self.assertEqual(data["series"][0]["windows"][0]["eligible"], 1)

    def test_reference_cycle_candles_and_cache_context(self):
        selected = self.days[-6:]
        ranges = [dict(start=selected[i] + " 15:00", end=selected[i + 1] + " 15:00",
                       sourceTimes=[day + " 15:00" for day in selected[i:i + 2]]) for i in (0, 2, 4)]
        context = dict(reference="000001", basePeriod="day", basis="close", adjust="none", signature="test")
        with patch("cycle_periods.resolve", return_value=(None, ranges, context)):
            job, data = self.result(period="cycle", cycleContext=context, windows=[2, 3])
            self.assertEqual([row["eligible"] for row in data["series"][0]["windows"]], [3, 0])
            cached, _ = self.result(period="cycle", cycleContext=context, windows=[2, 3])
            self.assertEqual(job["id"], cached["id"])
            changed, _ = self.result(period="cycle", cycleContext=context, windows=[1])
            self.assertNotEqual(job["id"], changed["id"])

    def test_records_cache_invalidates_with_prices_and_factors(self):
        job, _ = self.result(windows=[1])
        self.prices[1][-1] += 10; self.write(1)
        with self.assertRaises(StatsNotReady):
            self.manager.query(dict(consumer="comparison-stats", version=job["id"]))
        changed, _ = self.result(windows=[1])
        self.assertNotEqual(job["id"], changed["id"])
        self.provider.cache_dir.mkdir(exist_ok=True)
        (self.provider.cache_dir / "000001.SZ-2026.json").write_text("{}")
        with self.assertRaises(StatsNotReady):
            self.manager.query(dict(consumer="comparison-stats", version=changed["id"]))

    def test_minute_cycle_uses_full_raw_coverage_of_reference_base_candles(self):
        today = self.clock.date()
        self.path(1, minutes=True).write_bytes(b"".join(minute(today, m) for m in range(575, 661, 5)))
        date = today.isoformat()
        ranges = [dict(start=date + " 10:00", end=date + " 10:30", sourceTimes=[date + " 10:00", date + " 10:30"]),
                  dict(start=date + " 11:00", end=date + " 11:00", sourceTimes=[date + " 11:00"])]
        context = dict(reference="000001", basePeriod="30", basis="close", adjust="none", signature="test")
        with patch("cycle_periods.resolve", return_value=(None, ranges, context)):
            _, data = self.result(codes=["000001"], period="cycle", cycleContext=context, windows=[1], timeline=[date + " 11:00"])
        self.assertEqual(data["series"][0]["windows"][0]["eligible"], 1)

    test_cancellation = statsfixtures.ComparisonStatsJobTests.test_cancellation_during_read_cannot_publish_snapshot
    test_price_update_during_load = statsfixtures.ComparisonStatsJobTests.test_mid_calculation_price_change_fails_instead_of_caching_inconsistent_data

    def test_validation_and_empty_scope(self):
        for windows in ([], [0], [3841], [True], [1.5], list(range(1, 10))):
            with self.subTest(windows=windows), self.assertRaises(DataError):
                validate(self.body(windows=windows), self.clock)
        _, data = self.result(codes=[], windows=[1])
        row = data["series"][0]["windows"][0]
        self.assertEqual((row["eligible"], row["missing"], row["rates"]), (0, 0, dict(high=None, low=None)))
