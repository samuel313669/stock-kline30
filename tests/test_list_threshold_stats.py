import _bootstrap  # noqa: F401
from contextlib import closing
import datetime as dt
import unittest
from unittest.mock import patch

from market_data import DataError
from market_stats import StatsNotReady
import test_list_breadth as fixtures
import test_list_price_stats as price_fixtures
from test_board_indices import daily
from test_market_data import minute


class ListThresholdStatsTests(unittest.TestCase):
    setUp = fixtures.ListBreadthTests.setUp
    path = fixtures.ListBreadthTests.path
    write = fixtures.ListBreadthTests.write
    body = fixtures.ListBreadthTests.body
    wait = fixtures.ListBreadthTests.wait
    save_factors = fixtures.ListBreadthTests.save_factors
    index = price_fixtures.ListPriceStatsTests.index

    def result(self, **extra):
        payload = self.body(kind="threshold", metric="change", thresholds=dict(greater=5, less=-5),
                            comparisonMode="relative", windows=[1], reference="000001")
        payload.update(extra)
        job = self.wait(self.manager.start(payload))
        return job, self.manager.query({"version": job["version"]})

    def signed_prices(self):
        for key, last in ((1, 1100), (2, 900), (3, 1000)):
            self.prices[key] = [1000] * len(self.days)
            self.prices[key][-1] = last
            self.write(key)

    def test_signed_changes_strict_boundaries_and_zero(self):
        self.signed_prices()
        _, result = self.result()
        stats = result["series"][-1]["windows"][0]
        self.assertEqual(stats["counts"], dict(greater=1, less=1))
        self.assertEqual((stats["total"], stats["eligible"], stats["missing"], stats["flat"]), (3, 3, 0, 1))
        self.assertAlmostEqual(stats["rates"]["greater"], 100 / 3)
        self.assertAlmostEqual(stats["rates"]["less"], 100 / 3)
        _, boundary = self.result(thresholds=dict(greater=10, less=-10))
        self.assertEqual(boundary["series"][-1]["windows"][0]["counts"], dict(greater=0, less=0))
        _, zero = self.result(thresholds=dict(greater=0, less=0))
        self.assertEqual(zero["series"][-1]["windows"][0]["counts"], dict(greater=1, less=1))
        _, signed = self.result(thresholds=dict(greater=-11, less=1))
        self.assertEqual(signed["series"][-1]["windows"][0]["counts"], dict(greater=3, less=2))

    def test_overlap_independent_denominators_and_original_precision(self):
        self.signed_prices()
        _, overlap = self.result(thresholds=dict(greater=-5, less=5))
        stats = overlap["series"][-1]["windows"][0]
        self.assertEqual(stats["counts"], dict(greater=2, less=2))
        self.assertGreater(sum(stats["rates"].values()), 100)
        for key in self.prices:
            self.prices[key] = [100000] * len(self.days)
            self.prices[key][-1] = 100001
            self.write(key)
        _, precise = self.result(thresholds=dict(greater=.0009, less=.001))
        self.assertEqual(precise["series"][-1]["windows"][0]["counts"], dict(greater=3, less=0))
        _, no_cap = self.result(thresholds=dict(greater=999, less=999))
        self.assertEqual(no_cap["series"][-1]["windows"][0]["counts"], dict(greater=0, less=3))

    def test_amplitude_strict_sides_equal_zero_and_overlap(self):
        self.index()
        selected = self.days[-2:]
        for key, high in ((1, 1300), (2, 1200), (3, 1000)):
            self.path(key).write_bytes(daily(selected[0], 1000, high=9000, low=1000)
                                      + daily(selected[1], 1000, high=high, low=1000))
        _, result = self.result(metric="amplitude", thresholds=dict(greater=20, less=20))
        stats = result["series"][-1]["windows"][0]
        self.assertEqual(stats["counts"], dict(greater=1, less=1))
        self.assertEqual((stats["eligible"], stats["flat"]), (3, 1))
        _, zero = self.result(metric="amplitude", thresholds=dict(greater=0, less=0))
        self.assertEqual(zero["series"][-1]["windows"][0]["counts"], dict(greater=2, less=0))
        _, overlap = self.result(metric="amplitude", thresholds=dict(greater=7, less=31))
        self.assertEqual(overlap["series"][-1]["windows"][0]["counts"], dict(greater=2, less=3))

    def test_missing_endpoints_intervals_factors_and_zero_denominator(self):
        self.index()
        self.write(2, skip=(self.days[-2],))
        _, change = self.result(windows=[3, 1, 3840])
        stats = change["series"][-1]["windows"]
        self.assertEqual([row["days"] for row in stats], [1, 3, 3840])
        self.assertEqual([row["eligible"] for row in stats], [2, 3, 0])
        self.assertEqual(stats[2]["missing"], 3)
        self.assertEqual(stats[2]["rates"], dict(greater=None, less=None))
        _, amplitude = self.result(metric="amplitude", thresholds=dict(greater=7, less=7), windows=[3])
        self.assertEqual(amplitude["series"][-1]["windows"][0]["eligible"], 2)
        self.save_factors({day: 1 for day in self.days if day != self.days[-2]})
        with patch.object(self.provider, "factors", side_effect=DataError("缺少因子")):
            _, endpoints = self.result(windows=[3], adjust="qfq")
            _, intervals = self.result(metric="amplitude", thresholds=dict(greater=7, less=7), windows=[3], adjust="qfq")
        self.assertEqual(endpoints["series"][-1]["windows"][0]["eligible"], 3)
        self.assertEqual(intervals["series"][-1]["windows"][0]["eligible"], 0)
        _, empty = self.result(codes=[])
        self.assertEqual(empty["series"][-1]["windows"][0]["rates"], dict(greater=None, less=None))

    def test_fixed_dates_before_after_equal_and_outside_chart(self):
        self.index()
        selected = self.days[-3:]
        for key in self.prices:
            self.path(key).write_bytes(b"".join(daily(day, close, high=close, low=close)
                                              for day, close in zip(selected, (900, 1000, 1100))))
        _, fixed = self.result(comparisonMode="fixed", baselineDate=selected[1],
                               start=selected[0] + " 15:00", timeline=[day + " 15:00" for day in selected])
        self.assertEqual(fixed["windows"], [])
        self.assertEqual([row["windows"][0]["counts"] for row in fixed["series"]],
                         [dict(greater=0, less=3), dict(greater=0, less=0), dict(greater=3, less=0)])
        self.assertEqual(fixed["series"][1]["windows"][0]["flat"], 3)
        _, outside = self.result(comparisonMode="fixed", baselineDate=selected[-1],
                                 start=selected[0] + " 15:00", end=selected[0] + " 15:00", timeline=[selected[0] + " 15:00"])
        self.assertEqual(outside["series"][0]["windows"][0]["counts"]["less"], 3)
        _, amplitude = self.result(metric="amplitude", thresholds=dict(greater=0, less=0), comparisonMode="fixed",
                                   baselineDate=selected[1], start=selected[0] + " 15:00", timeline=[day + " 15:00" for day in selected])
        self.assertEqual([row["windows"][0]["counts"]["greater"] for row in amplitude["series"]], [0, 0, 0])

    def test_week_month_cycle_and_shared_calendar_windows(self):
        days = [day for day in self.days if day != "2026-01-01"]
        self.index(days)
        for key in self.prices:
            self.write(key, skip=("2026-01-01",))
        for period in ("day", "week", "month"):
            for metric, thresholds in (("change", dict(greater=5, less=-5)), ("amplitude", dict(greater=7, less=7))):
                _, result = self.result(period=period, metric=metric, thresholds=thresholds, windows=[3, 1],
                                       start="2026-01-02 15:00", end="2026-01-02 15:00", timeline=["2026-01-02 15:00"])
                self.assertEqual([row["baselineDate"] for row in result["series"][0]["windows"]], ["2025-12-31", "2025-12-29"])
                self.assertTrue(all(row["eligible"] == 3 for row in result["series"][0]["windows"]))
        from cycle_periods import resolve
        with patch("market_data.now", return_value=self.clock):
            _, intervals, context = resolve(self.provider, dict(reference="000001", basePeriod="day", basis="body", adjust="none"), "none", clock=self.clock)
            _, result = self.result(period="cycle", cycleContext=context, timeline=[row["end"] for row in intervals])
        self.assertEqual(result["series"][-1]["windows"][0]["baselineDate"], self.days[-2])

    def test_minute_amplitude_stops_at_current_bar_and_requires_complete_endpoints(self):
        self.index()
        selected = self.days[-2:]
        for key in self.prices:
            self.path(key).write_bytes(b"".join(daily(day, 1000, high=1000, low=1000) for day in selected))
            self.path(key, minutes=True).write_bytes(b"".join(
                minute(dt.date.fromisoformat(day), slot, prices=(10, 99 if slot == 900 else 12, 9, 12))
                for day in selected for slot in (*range(575, 691, 5), *range(785, 901, 5))))
        for period, time in (("5", "09:35"), ("15", "09:45"), ("30", "10:00"), ("60", "10:30"), ("120", "11:30")):
            at = selected[-1] + " " + time
            _, result = self.result(metric="amplitude", thresholds=dict(greater=31, less=31), period=period,
                                   start=at, end=at, timeline=[at])
            stats = result["series"][0]["windows"][0]
            self.assertEqual((stats["eligible"], stats["counts"]), (3, dict(greater=0, less=3)))
        at = selected[-1] + " 10:00"
        _, change = self.result(period="30", start=at, end=at, timeline=[at], thresholds=dict(greater=20, less=20))
        self.assertEqual(change["series"][0]["windows"][0]["counts"], dict(greater=0, less=0))
        blob = self.path(1, minutes=True).read_bytes()
        self.path(1, minutes=True).write_bytes(blob[:48*32] + blob[49*32:])
        for metric, thresholds in (("change", dict(greater=5, less=-5)), ("amplitude", dict(greater=7, less=7))):
            _, result = self.result(metric=metric, thresholds=thresholds, period="30", start=at, end=at, timeline=[at])
            self.assertEqual(result["series"][0]["windows"][0]["eligible"], 2)

    def test_cache_separates_metric_thresholds_and_invalidates_prices_and_factors(self):
        self.index()
        first, _ = self.result()
        same, _ = self.result()
        self.assertEqual(first["id"], same["id"])
        greater, _ = self.result(thresholds=dict(greater=6, less=-5))
        less, _ = self.result(thresholds=dict(greater=5, less=-6))
        amplitude, _ = self.result(metric="amplitude", thresholds=dict(greater=5, less=5))
        self.assertEqual(len({first["id"], greater["id"], less["id"], amplitude["id"]}), 4)
        self.prices[1][-1] += 100
        self.write(1)
        with self.assertRaises(StatsNotReady):
            self.manager.query({"version": first["version"]})
        updated, _ = self.result()
        self.assertNotEqual(first["id"], updated["id"])
        self.save_factors({day: 1 for day in self.days})
        factors, _ = self.result(adjust="qfq")
        with closing(self.manager._connect()) as db, db:
            db.execute("UPDATE factors SET value=2 WHERE code='000001.SZ' AND date=?", (self.days[-1],))
        with self.assertRaises(StatsNotReady):
            self.manager.query({"version": factors["version"]})

    def test_invalid_payloads_reject_missing_nonfinite_and_negative_amplitude_thresholds(self):
        for extra in (dict(metric="bad"), dict(thresholds=None), dict(thresholds={}), dict(thresholds=dict(greater=5)),
                      dict(thresholds=dict(greater=True, less=0)), dict(thresholds=dict(greater="5", less=0)),
                      dict(thresholds=dict(greater=float("inf"), less=0)), dict(thresholds=dict(greater=5, less=float("nan"))),
                      dict(metric="amplitude", thresholds=dict(greater=-1, less=7)),
                      dict(metric="amplitude", thresholds=dict(greater=7, less=-1)), dict(windows=[]),
                      dict(windows=[1, 1]), dict(windows=[3841]), dict(windows=list(range(1, 10))),
                      dict(comparisonMode="fixed", baselineDate="2026-01-20")):
            with self.assertRaises(DataError):
                self.manager.start({**self.body(kind="threshold", metric="change", thresholds=dict(greater=5, less=-5), reference="000001"), **extra})
