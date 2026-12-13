import _bootstrap  # noqa: F401
from decimal import Decimal
import threading
import unittest
from unittest.mock import patch

from comparison_stats import Instrument, validate
from market_data import DataError
from market_stats import StatsNotReady
from test_board_indices import daily
import test_comparison_stats as comparison_fixtures
from test_market_data import minute


class TransitionProbabilityTests(unittest.TestCase):
    setUp = comparison_fixtures.ComparisonStatsJobTests.setUp
    path = comparison_fixtures.ComparisonStatsJobTests.path
    write = comparison_fixtures.ComparisonStatsJobTests.write
    wait = comparison_fixtures.ComparisonStatsJobTests.wait

    def body(self, **extra):
        return dict(consumer="comparison-stats", analysis="transition", codes=[stock["key"] for stock in self.stocks],
                    reference="000001", period="day", adjust="none", beforeDays=5, afterWindows=[1, 3, 5, 10, 20],
                    baselineAt=self.days[-6] + " 15:00", timeline=[day + " 15:00" for day in self.days[-7:]], **extra)

    def result(self, **extra):
        body = self.body(); body.update(extra)
        job = self.wait(self.manager.start(body))
        return job, self.manager.query(dict(consumer="comparison-stats", version=job["id"]))

    def test_four_transitions_flat_missing_and_raw_precision_with_one_read_each(self):
        # Ten valid up-cohort members: 6 up, 3 down, 1 flat. One extra has no future price.
        specs = [(10, 11, 12)] * 6 + [(10, 11, 10)] * 3 + [(10, 11, 11), (10, 11, None),
            (12, 11, 12), (12, 11, 10), (12, 11, 11), (11, 11, 12), (None, 11, 12),
            (Decimal("11.00000000000001"), 11, Decimal("11.00000000000001"))]
        stocks = [dict(key=f"{i + 1:06}", code=f"{i + 1:06}.SZ", exchange="sz") for i in range(len(specs))]
        catalog = {stock["key"]: stock for stock in stocks}
        before, base, after = self.days[-11], self.days[-6], self.days[-5]
        def load(stock, config, calendar, clock, refresh, **kwargs):
            values = specs[int(stock["key"]) - 1]
            rows = [[day, "15:00", value, value, value, value, 1] for day, value in zip((before, base, after), values) if value is not None]
            return Instrument(rows, rows, {}, "none", calendar, "day", None, single=False)
        with patch.object(self.manager.comparison_stats.manager, "_catalog", return_value=catalog), patch.object(self.manager.comparison_stats, "load", side_effect=load) as read:
            _, result = self.result(codes=[s["key"] for s in stocks] + [stocks[0]["key"]], afterWindows=[1])
        self.assertEqual(read.call_count, len(stocks))
        self.assertEqual(result["beforeGroups"], dict(up=11, down=4, flat=1, missing=1, reasons={"前期端点收盘或复权因子缺失。": 1}))
        self.assertIsNone(result["series"][0]["groups"])
        self.assertIsNone(result["series"][1]["groups"])
        row = result["horizons"][0]["groups"]["up"]
        self.assertEqual((row["cohortTotal"], row["eligible"], row["missing"]), (11, 10, 1))
        self.assertEqual(row["counts"], dict(up=6, down=3, flat=1))
        self.assertEqual(row["rates"], dict(up=60, down=30, flat=10))
        self.assertEqual(result["horizons"][0]["groups"]["down"]["counts"], dict(up=2, down=1, flat=1))

    def test_real_daily_offsets_cross_year_week_month_and_cycle_use_trading_days(self):
        base = self.days.index("2025-12-31")
        kwargs = dict(baselineAt=self.days[base] + " 15:00", timeline=[self.days[base + 1] + " 15:00"], beforeDays=2, afterWindows=[3, 1, 3])
        for period in ("day", "week", "month", "cycle"):
            context = dict(reference="000001", basePeriod="day", basis="close", adjust="none", signature="test")
            ranges = [dict(start=self.days[base - 1] + " 15:00", end=self.days[base] + " 15:00"),
                      dict(start=self.days[base + 1] + " 15:00", end=self.days[base + 1] + " 15:00")]
            with patch("cycle_periods.resolve", return_value=(None, ranges, context)):
                _, result = self.result(**kwargs, period=period, cycleContext=context if period == "cycle" else None)
            self.assertEqual(result["beforeAt"], self.days[base - 2] + " 15:00")
            self.assertEqual([row["at"] for row in result["horizons"]], [self.days[base + n] + " 15:00" for n in (1, 3)])
            self.assertEqual(result["beforeGroups"]["up"], 1)
            self.assertEqual(result["beforeGroups"]["down"], 1)
            self.assertEqual(result["beforeGroups"]["flat"], 1)

    def test_actual_minute_zero_axis_and_daily_endpoints_with_no_partial_horizon(self):
        # Today's daily row is deliberately in the file; it cannot be used before 15:00.
        self.days.append(self.clock.date().isoformat())
        for key in self.prices:
            self.prices[key].append(99999); self.write(key)
            path = self.path(key, minutes=True)
            path.write_bytes(b"".join(minute(self.clock.date(), slot, prices=(15, 16, 14, 15)) for slot in range(575, 661, 5)))
        _, result = self.result(period="30", baselineAt=self.days[-1] + " 10:30", timeline=[self.days[-1] + " 10:00", self.days[-1] + " 10:30", self.days[-1] + " 11:00"], beforeDays=1, afterWindows=[1])
        self.assertEqual(result["baselineAt"], self.days[-1] + " 10:30")
        self.assertEqual(result["beforeAt"], self.days[-2] + " 15:00")
        self.assertEqual(result["beforeGroups"]["up"], 2)
        self.assertEqual(result["beforeGroups"]["down"], 1)
        self.assertEqual(result["series"][-1]["groups"]["up"]["counts"]["flat"], 2)
        self.assertIsNone(result["horizons"][0]["at"])
        self.assertEqual(result["horizons"][0]["groups"]["up"]["eligible"], 0)

    def test_horizon_today_before_close_is_unmatured_then_invalidates_at_close(self):
        today = self.clock.date().isoformat()
        self.days.append(today)
        for key in self.prices:
            self.prices[key].append(self.prices[key][-1] + 10); self.write(key)
        job, result = self.result(baselineAt=self.days[-2] + " 15:00", timeline=[self.days[-2] + " 15:00"], afterWindows=[1])
        self.assertEqual(result["horizons"][0]["at"], today + " 15:00")
        self.assertEqual(result["horizons"][0]["groups"]["up"]["eligible"], 0)
        self.clock = self.clock.replace(hour=15)
        with self.assertRaises(StatsNotReady):
            self.manager.query(dict(consumer="comparison-stats", version=job["id"]))
        _, result = self.result(baselineAt=self.days[-2] + " 15:00", timeline=[self.days[-2] + " 15:00"], afterWindows=[1])
        self.assertEqual(result["horizons"][0]["groups"]["up"]["eligible"], 1)

    def test_missing_before_after_factors_and_zero_denominators(self):
        base, prior, after = self.days[-6], self.days[-11], self.days[-5]
        calendar = self.home / "vipdoc/sh/lday/sh000001.day"
        calendar.parent.mkdir(parents=True, exist_ok=True)
        calendar.write_bytes(b"".join(daily(day, 1000) for day in self.days))
        self.write(2, skip=[prior])
        self.write(1, skip=[after])
        _, result = self.result(afterWindows=[1, 3840])
        self.assertEqual(result["beforeGroups"]["missing"], 1)
        row = result["horizons"][0]["groups"]["up"]
        self.assertEqual((row["eligible"], row["missing"]), (0, 1))
        self.assertEqual(row["rates"], dict(up=None, down=None, flat=None))
        factors = {base: 1, after: 1}
        with patch.object(self.provider, "factors", return_value=(factors, {})):
            _, result = self.result(adjust="qfq", afterWindows=[1])
        self.assertEqual(result["beforeGroups"]["missing"], 3)
        self.assertEqual(result["horizons"][0]["groups"]["up"]["cohortTotal"], 0)
        _, result = self.result(beforeDays=3840)
        self.assertIsNone(result["beforeAt"])
        self.assertEqual(result["beforeGroups"]["missing"], 3)
        _, result = self.result(codes=[])
        self.assertEqual(result["scopeTotal"], 0)

    def test_mixed_index_uses_raw_prices_and_stock_uses_factors(self):
        path = self.home / "vipdoc/sh/lday/sh000001.day"; path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"".join(daily(day, 1000 + i * 10) for i, day in enumerate(self.days)))
        stock = dict(key="index-sh-000001", code="000001.SH", exchange="sh", instrumentType="market-index")
        catalog = {row["key"]: row for row in self.stocks}; catalog[stock["key"]] = stock
        with patch.object(self.manager.comparison_stats.manager, "_catalog", return_value=catalog), patch.object(self.provider, "factors", return_value=({day: 1 for day in self.days}, {})) as factors:
            _, result = self.result(codes=["000001", stock["key"], stock["key"]], adjust="qfq", afterWindows=[1])
        self.assertEqual(factors.call_count, 1)
        self.assertEqual(result["beforeGroups"]["up"], 2)
        self.assertEqual(result["horizons"][0]["groups"]["up"]["eligible"], 2)

    def test_cache_identity_inputs_and_dependency_changes(self):
        original, _ = self.result()
        cached, _ = self.result()
        self.assertEqual(original["id"], cached["id"])
        for extra in (dict(beforeDays=1), dict(afterWindows=[1]), dict(baselineAt=self.days[-7] + " 15:00"), dict(codes=["000001"]), dict(period="week")):
            changed, _ = self.result(**extra)
            self.assertNotEqual(changed["id"], original["id"])
        self.prices[1][-5] += 1; self.write(1)
        with self.assertRaises(StatsNotReady):
            self.manager.query(dict(consumer="comparison-stats", version=original["id"]))

    def test_cancel_during_read_does_not_publish(self):
        entered, release = threading.Event(), threading.Event()
        original = self.manager.comparison_stats.load
        def delayed(*args, **kwargs):
            entered.set(); release.wait(5); return original(*args, **kwargs)
        with patch.object(self.manager.comparison_stats, "load", side_effect=delayed):
            job = self.manager.start(self.body())
            self.assertTrue(entered.wait(5))
            self.manager.cancel(job["id"]); release.set()
            for worker in self.manager.workers:
                worker.join(5)
        self.assertEqual(self.manager.status(job["id"])["status"], "cancelled")
        self.assertNotIn(job["id"], self.manager.comparison_stats.snapshots)

    def test_parameter_validation_and_defaults(self):
        for extra in (dict(beforeDays=0), dict(beforeDays=True), dict(beforeDays=3841), dict(afterWindows=[]),
                      dict(afterWindows=[1.5]), dict(afterWindows=[True]), dict(afterWindows=list(range(1, 10))),
                      dict(analysis="invalid"), dict(baselineAt="2027-01-01 15:00")):
            body = self.body(); body.update(extra)
            with self.subTest(extra=extra), self.assertRaises(DataError):
                validate(body, self.clock)
        config = validate(self.body(), self.clock)
        self.assertEqual(config["afterWindows"], [1, 3, 5, 10, 20])
        body = self.body(); body["afterWindows"] = [1] * 9
        self.assertEqual(validate(body, self.clock)["afterWindows"], [1])
