import _bootstrap  # noqa: F401
import datetime as dt
import unittest
from unittest.mock import patch

from market_data import DataError
from market_stats import StatsNotReady
import test_list_breadth as fixtures
from test_board_indices import daily
from test_market_data import minute


class ListPriceStatsTests(unittest.TestCase):
    setUp = fixtures.ListBreadthTests.setUp
    path = fixtures.ListBreadthTests.path
    write = fixtures.ListBreadthTests.write
    body = fixtures.ListBreadthTests.body
    wait = fixtures.ListBreadthTests.wait
    save_factors = fixtures.ListBreadthTests.save_factors

    def result(self, **extra):
        payload = self.body(kind="change", comparisonMode="relative", windows=[1, 3, 6, 10, 20], reference="000001")
        payload.update(extra)
        job = self.wait(self.manager.start(payload))
        return job, self.manager.query({"version": job["version"]})

    def index(self, days=None):
        path = self.home / "vipdoc/sh/lday/sh000001.day"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"".join(daily(day, 300000) for day in (days or self.days)))
        return path

    def test_threshold_boundary_flat_and_denominator_before_filter(self):
        for key in self.prices:
            self.prices[key] = [1000] * len(self.days)
            self.prices[key][-1] = {1: 1100, 2: 900, 3: 1000}[key]
            self.write(key)
        _, result = self.result(windows=[1], threshold=10)
        stats = result["series"][-1]["windows"][0]
        self.assertEqual(stats["counts"], dict(up=1, down=1, neutral=0))
        self.assertEqual((stats["matched"], stats["below"], stats["flat"], stats["eligible"]), (2, 1, 1, 3))
        self.assertAlmostEqual(stats["rates"]["up"], 100 / 3)
        _, zero = self.result(windows=[1])
        self.assertEqual(zero["series"][-1]["windows"][0]["counts"]["neutral"], 1)

    def test_calendar_windows_warm_independently_across_year_and_holiday(self):
        days = [day for day in self.days if day != "2026-01-01"]
        self.index(days)
        for key in self.prices:
            self.write(key, skip=("2026-01-01",))
        selected = ["2026-01-02", "2026-01-05"]
        _, result = self.result(start=selected[0] + " 15:00", end=selected[-1] + " 15:00", timeline=[day + " 15:00" for day in selected], windows=[120, 1, 3])
        self.assertEqual(result["calendar"]["source"], "上证指数")
        first = result["series"][0]["windows"]
        self.assertEqual([row["days"] for row in first], [1, 3, 120])
        self.assertEqual(first[0]["baselineDate"], "2025-12-31")
        self.assertEqual(first[1]["baselineDate"], "2025-12-29")
        self.assertEqual(first[0]["eligible"], 3)
        self.assertEqual(first[2]["eligible"], 0)
        self.assertIsNone(first[2]["rates"]["up"])
        self.assertEqual(result["series"][-1]["windows"][0]["baselineDate"], "2026-01-02")

    def test_suspension_does_not_shift_baseline_or_allow_incomplete_amplitude(self):
        self.index()
        self.write(2, skip=(self.days[-2],))
        _, change = self.result(windows=[1, 3])
        self.assertEqual(change["series"][-1]["windows"][0]["eligible"], 2)
        self.assertEqual(change["series"][-1]["windows"][1]["eligible"], 3)
        _, amplitude = self.result(kind="amplitude", windows=[3])
        self.assertEqual(amplitude["series"][-1]["windows"][0]["eligible"], 2)

    def test_amplitude_excludes_earlier_bar_and_zero_includes_boundary(self):
        selected = self.days[-3:]
        for key in self.prices:
            self.path(key).write_bytes(b"".join(daily(day, 1000, high=9000 if i == 0 else 1200 if key == 1 and i == 1 else 1000,
                low=900 if key == 1 and i == 1 else 1000) for i, day in enumerate(selected)))
        self.index()
        _, result = self.result(kind="amplitude", start=selected[-1] + " 15:00", timeline=[selected[-1] + " 15:00"], windows=[2], threshold=30)
        stats = result["series"][-1]["windows"][0]
        self.assertEqual((stats["matched"], stats["eligible"], stats["below"], stats["flat"]), (1, 3, 2, 2))
        _, zero = self.result(kind="amplitude", start=selected[-1] + " 15:00", timeline=[selected[-1] + " 15:00"], windows=[2], threshold=0)
        self.assertEqual(zero["series"][-1]["windows"][0]["matched"], 3)

    def test_fixed_before_after_equal_and_baseline_outside_loaded_history(self):
        selected = self.days[-3:]
        self.index()
        for key in self.prices:
            self.path(key).write_bytes(b"".join(daily(day, 1000, high=5000 if i == 0 else 1100, low=900) for i, day in enumerate(selected)))
        _, result = self.result(kind="amplitude", comparisonMode="fixed", baselineDate=selected[1], start=selected[0] + " 15:00", timeline=[day + " 15:00" for day in selected], threshold=20)
        self.assertEqual([row["windows"][0]["matched"] for row in result["series"]], [3, 0, 3])
        self.assertEqual(result["series"][1]["windows"][0]["flat"], 3)
        _, before = self.result(comparisonMode="fixed", baselineDate=selected[-1], start=selected[0] + " 15:00", end=selected[0] + " 15:00", timeline=[selected[0] + " 15:00"])
        self.assertEqual(before["series"][0]["windows"][0]["eligible"], 3)
        self.assertEqual(before["series"][0]["windows"][0]["counts"]["neutral"], 3)

    def test_factors_between_endpoints_required_only_for_amplitude(self):
        self.index()
        self.save_factors({day: 2 if day == self.days[-1] else 1 for day in self.days if day != self.days[-2]})
        with patch.object(self.provider, "factors", side_effect=DataError("缺少因子")):
            _, change = self.result(windows=[3], adjust="qfq")
            _, amplitude = self.result(kind="amplitude", windows=[3], adjust="qfq")
        self.assertEqual(change["series"][-1]["windows"][0]["eligible"], 3)
        self.assertEqual(amplitude["series"][-1]["windows"][0]["eligible"], 0)

    def test_week_month_and_cycle_keep_trading_day_units_and_exact_endpoint(self):
        self.index()
        for period in ("week", "month"):
            _, result = self.result(period=period, windows=[1, 3], timeline=[self.days[-1] + " 15:00"], start=self.days[-1] + " 15:00")
            stats = result["series"][-1]["windows"]
            self.assertEqual(stats[0]["baselineDate"], self.days[-2])
            self.assertEqual(stats[1]["baselineDate"], self.days[-4])
        from cycle_periods import resolve
        with patch("market_data.now", return_value=self.clock):
            _, intervals, context = resolve(self.provider, dict(reference="000001", basePeriod="day", basis="body", adjust="none"), "none", clock=self.clock)
            _, result = self.result(period="cycle", cycleContext=context, timeline=[row["end"] for row in intervals], windows=[1])
        self.assertEqual(result["series"][-1]["windows"][0]["baselineDate"], self.days[-2])

    def test_minutes_use_current_close_and_never_later_intraday_extrema(self):
        self.index()
        selected = self.days[-2:]
        for key in self.prices:
            self.path(key).write_bytes(b"".join(daily(day, 1000, high=1000, low=1000) for day in selected))
            records = [minute(dt.date.fromisoformat(day), slot, prices=(10, 99 if slot == 900 else 12 if slot == 600 else 11, 9, 12 if slot == 600 else 10))
                for day in selected for slot in (*range(575, 691, 5), *range(785, 901, 5))]
            self.path(key, minutes=True).write_bytes(b"".join(records))
        for period in ("5", "15", "30", "60", "120"):
            first = {"5": "09:35", "15": "09:45", "30": "10:00", "60": "10:30", "120": "11:30"}[period]
            at = selected[-1] + " " + first
            _, result = self.result(kind="amplitude", period=period, start=at, end=at, timeline=[at], windows=[1], threshold=31)
            self.assertEqual(result["series"][0]["windows"][0]["matched"], 0)
            self.assertEqual(result["series"][0]["windows"][0]["eligible"], 3)
        at = selected[-1] + " 10:00"
        _, change = self.result(period="30", start=at, end=at, timeline=[at], windows=[1], threshold=20)
        self.assertEqual(change["series"][0]["windows"][0]["matched"], 3)
        _, future = self.result(kind="amplitude", period="30", start=at, end=at, timeline=[at], comparisonMode="fixed", baselineDate=selected[-1], threshold=21)
        self.assertEqual(future["series"][0]["windows"][0]["matched"], 3)
        # One missing five-minute record makes the later interval incomplete.
        blob = self.path(1, minutes=True).read_bytes()
        self.path(1, minutes=True).write_bytes(blob[:48*32] + blob[49*32:])
        _, missing = self.result(kind="amplitude", period="30", start=at, end=at, timeline=[at], windows=[1])
        self.assertEqual(missing["series"][0]["windows"][0]["eligible"], 2)
        _, missing_endpoint = self.result(period="30", start=at, end=at, timeline=[at], windows=[1])
        self.assertEqual(missing_endpoint["series"][0]["windows"][0]["eligible"], 2)
        _, full = self.result(period="30", start=selected[-1] + " 10:00", end=selected[-1] + " 15:00", timeline=[], windows=[1])
        self.assertEqual(len(full["series"]), 8)
        _, timeline = self.result(period="30", start=selected[-1] + " 10:00", end=selected[-1] + " 15:00", timeline=[at], windows=[1])
        self.assertEqual(len(timeline["series"]), 1)

    def test_calendar_fallback_cache_creation_change_and_removal(self):
        initial, result = self.result()
        self.assertTrue(result["calendar"]["fallback"])
        self.assertEqual(result["calendar"]["source"], "股票1")
        same, _ = self.result()
        self.assertEqual(initial["id"], same["id"])
        path = self.index()
        with self.assertRaises(StatsNotReady):
            self.manager.query({"version": initial["version"]})
        updated, _ = self.result()
        path.unlink()
        with self.assertRaises(StatsNotReady):
            self.manager.query({"version": updated["version"]})

    def test_calendar_prices_do_not_discard_observed_trading_dates(self):
        path = self.index()
        original = path.read_bytes()
        # TDX's early index records can have inconsistent OHLC. The calendar
        # only needs their dates, as with comparison candidate filtering.
        path.write_bytes(daily("1991-05-09", 300000, high=1, low=1) + original)
        selected = self.days[-4:]
        _, result = self.result(start=selected[0] + " 15:00", timeline=[day + " 15:00" for day in selected], windows=[1, 3])
        self.assertEqual(result["calendar"]["reason"], "")
        self.assertEqual(result["calendar"]["source"], "上证指数")
        self.assertTrue(all(stats["eligible"] == 3 for point in result["series"] for stats in point["windows"]))
        # Even a bad index price inside the requested range must not remove
        # that real trading date or shift the N-day stock close baseline.
        index = self.days.index(self.days[-2])
        path.write_bytes(original[:index*32] + daily(self.days[-2], 300000, high=1, low=1) + original[(index+1)*32:])
        _, result = self.result(windows=[1])
        self.assertEqual(result["series"][-1]["windows"][0]["baselineDate"], self.days[-2])
        self.assertEqual(result["series"][-1]["windows"][0]["eligible"], 3)

    def test_fallback_calendar_keeps_dates_with_unrelated_old_bad_prices(self):
        path = self.path(1)
        path.write_bytes(daily("1991-05-09", 1000, high=1, low=1) + path.read_bytes())
        _, result = self.result(windows=[1, 3])
        self.assertTrue(result["calendar"]["fallback"])
        self.assertEqual(result["calendar"]["reason"], "")
        self.assertEqual(result["series"][-1]["windows"][1]["eligible"], 3)

    def test_malformed_calendar_dates_or_partial_records_still_leave_gaps_without_fallback(self):
        import struct
        path = self.index()
        original = path.read_bytes()
        for blob in (original + b"x", struct.pack("<I", 20260230) + original[4:]):
            path.write_bytes(blob)
            _, result = self.result(windows=[1], refresh=True)
            self.assertFalse(result["calendar"]["fallback"])
            self.assertTrue(result["calendar"]["reason"])
            self.assertTrue(all(point["windows"][0]["eligible"] == 0 for point in result["series"]))

    def test_invalid_stock_prices_only_exclude_affected_endpoints_or_amplitude_intervals(self):
        self.index()
        path = self.path(2)
        blob = path.read_bytes()
        i = len(self.days) - 2
        path.write_bytes(blob[:i*32] + daily(self.days[i], 1000, high=1, low=1) + blob[(i+1)*32:])
        _, change = self.result(windows=[1, 3])
        self.assertEqual(change["series"][-1]["windows"][0]["eligible"], 2)
        self.assertEqual(change["series"][-1]["windows"][1]["eligible"], 3)
        self.assertEqual(change["series"][-2]["windows"][1]["eligible"], 2)
        _, amplitude = self.result(kind="amplitude", windows=[3])
        self.assertEqual(amplitude["series"][-1]["windows"][0]["eligible"], 2)
        self.assertIn("仅剔除受影响", change["coverage"]["issues"][0]["reason"])

    def test_payload_validation(self):
        for extra in (dict(windows=[1, 1]), dict(windows=[]), dict(windows=list(range(1, 10))), dict(windows=[3841]),
                      dict(windows=[True]), dict(threshold=-1), dict(threshold=float("nan")), dict(threshold=True),
                      dict(reference="missing"), dict(comparisonMode="bad"), dict(comparisonMode="fixed", baselineDate="2026-01-20")):
            with self.assertRaises(DataError):
                self.manager.start({**self.body(kind="change", reference="000001"), **extra})
