import _bootstrap  # noqa: F401
import datetime as dt
import unittest
from unittest.mock import patch

from cycle_periods import aggregate, chart, intervals, resolve, samples
from industry_breadth import stock_samples
from market_data import CHART_PERIODS, DataError, TZ
import test_indicator_stats as fixture
from stock_comparison import StockComparison


def bars(values, times=None):
    return [["2026-01-05", time, close - 1, close + 2, close - 2, close, 100, 1000]
            for time, close in zip(times or ["09:35", "09:40", "09:45", "09:50", "09:55", "10:00", "10:05"], values)]


class CycleRulesTests(unittest.TestCase):
    def test_all_eight_base_periods_share_direction_and_aggregation_rules(self):
        for period in CHART_PERIODS:
            source = bars([100, 103, 105, 102])
            for i, row in enumerate(source):
                row[0], row[1] = f"2026-01-{5 + i:02}", "15:00"
            ranges = intervals(source, period, clock=dt.datetime(2026, 3, 1, 18, tzinfo=TZ))
            combined, _ = aggregate(source, ranges)
            self.assertEqual([row["direction"] for row in ranges], [None, 1, -1], period)
            self.assertEqual(combined[1][5], 105, period)

    def test_close_direction_flats_and_confirmation_causality(self):
        source = bars([100, 102, 104, 104, 103, 103, 105])
        ranges = intervals(source, "5")
        self.assertEqual([row["direction"] for row in ranges], [None, 1, -1, 1])
        self.assertEqual([row["sourceCount"] for row in ranges], [1, 3, 2, 1])
        self.assertEqual(ranges[1]["end"], "2026-01-05 09:50")
        self.assertEqual(ranges[1]["confirmedAt"], "2026-01-05 09:55")
        self.assertTrue(ranges[-1]["forming"])
        combined, metadata = aggregate(source, ranges)
        self.assertEqual(combined[1][2:8], [101, 106, 100, 104, 300, 3000])
        self.assertEqual(metadata[ranges[1]["end"]]["observedCount"], 3)

    def test_body_direction_is_separate_from_truthful_ohlc_and_missing_amount(self):
        source = bars([100, 98, 90, 93])
        source[2][2] = 91
        source[1][7] = None
        ranges = intervals(source, "5", "body")
        combined, _ = aggregate(source, ranges)
        self.assertEqual(ranges[0]["direction"], 1)
        self.assertLess(combined[0][5], combined[0][2])
        self.assertIsNone(combined[0][7])

    def test_neighbor_low_high_and_open_use_their_own_prices_with_flats_and_confirmation(self):
        for basis, column, values in (
            ("low", 4, [90, 90, 92, 92, 91, 91, 93]),
            ("high", 3, [110, 110, 112, 112, 111, 111, 113]),
            ("open", 2, [99, 99, 101, 101, 100, 100, 102]),
        ):
            with self.subTest(basis=basis):
                source = bars([100] * 7)
                for row, value in zip(source, values):
                    row[column] = value
                ranges = intervals(source, "5", basis)
                self.assertEqual([row["direction"] for row in ranges], [None, 1, -1, 1])
                self.assertEqual([row["sourceCount"] for row in ranges], [2, 2, 2, 1])
                self.assertEqual(ranges[1]["confirmedAt"], "2026-01-05 09:55")
                combined, _ = aggregate(source, ranges)
                self.assertEqual(combined[2][5], 100, "the close remains the actual close, independently of direction basis")
                self.assertEqual(len(intervals(source, "5", "close")), 1)
                for row in source:
                    row[column] = values[0]
                self.assertEqual(len(intervals(source, "5", basis)), 1)

    def test_leading_flats_unknown_gaps_and_same_day_keys(self):
        source = bars([100, 100, 101, 99, 100])
        source[-1][0] = "2026-01-09"
        ranges = intervals(source, "5")
        self.assertEqual(ranges[0]["sourceCount"], 2)
        self.assertIsNone(ranges[0]["direction"])
        self.assertEqual(len({row["end"] for row in ranges}), 4)
        self.assertEqual(ranges[-2]["confirmedAt"], "2026-01-09 09:55")
        target = source[:1] + source[2:]
        aligned, metadata = aggregate(target, ranges, strict=True)
        self.assertEqual(metadata[ranges[0]["end"]]["missingCount"], 1)
        self.assertNotIn(ranges[0]["end"], [row[0] + " " + row[1] for row in aligned])

    def test_unfinished_week_and_month_do_not_confirm(self):
        source = bars([100, 110, 105])
        for period, dates, clock in (("week", ["2026-01-09", "2026-01-16", "2026-01-19"], dt.datetime(2026, 1, 19, 18, tzinfo=TZ)),
                                      ("month", ["2025-11-28", "2025-12-31", "2026-01-19"], dt.datetime(2026, 1, 19, 18, tzinfo=TZ))):
            for row, date in zip(source, dates):
                row[0], row[1] = date, "15:00"
            ranges = intervals(source, period, clock=clock)
            self.assertIsNone(ranges[1]["confirmedAt"])
            self.assertTrue(ranges[1]["forming"])

    def test_week_and_month_confirmation_wait_for_period_end_with_early_last_observation(self):
        for period, dates, confirmation in (
            ("week", ["2026-01-09", "2026-01-16", "2026-01-19"], "2026-01-23 15:00"),
            ("month", ["2025-11-28", "2025-12-31", "2026-01-19"], "2026-01-30 15:00"),
        ):
            source = bars([100, 110, 105])
            for row, date in zip(source, dates):
                row[0], row[1] = date, "15:00"
            boundary = dt.datetime.fromisoformat(confirmation).replace(tzinfo=TZ)
            before = intervals(source, period, clock=boundary - dt.timedelta(minutes=1))
            self.assertIsNone(before[1]["confirmedAt"])
            after = intervals(source, period, clock=boundary)
            self.assertEqual(after[1]["confirmedAt"], confirmation)
            self.assertEqual(after[1]["confirmationIndex"], 2)
            self.assertEqual(after[-1]["end"], dates[-1] + " 15:00", "prices retain their actual observation time")

    def test_incomplete_interval_close_does_not_become_the_next_interval_baseline(self):
        source = bars([100, 102, 104, 103, 101, 105])
        ranges = intervals(source, "5")
        _, metadata = aggregate(source[:2] + source[3:], ranges)
        self.assertEqual(metadata[ranges[1]["end"]]["actualEnd"], "2026-01-05 09:40")
        self.assertEqual(metadata[ranges[1]["end"]]["missingCount"], 1)
        self.assertIsNone(metadata[ranges[2]["end"]]["previousClose"])
        self.assertEqual(metadata[ranges[3]["end"]]["previousClose"], 101)

    def test_partial_factor_only_invalidates_affected_intervals_and_baselines(self):
        source = bars([100, 102, 104, 103, 101, 105])
        for i, row in enumerate(source):
            row[0], row[1] = f"2026-01-{5 + i:02}", "15:00"
        ranges = intervals(source, "day")
        factors = {row[0]: 1 for row in source}
        factors.pop(source[1][0])
        result = stock_samples(source, {}, factors, "cycle", "qfq", ranges, "day")
        self.assertIsNone(result[0]["change"])
        self.assertAlmostEqual(result[1]["change"], 4)
        self.assertIsNone(result[1]["amplitude"], "an intermediate missing factor changes amplitude coverage, not the two known closing prices")
        self.assertIsNotNone(result[2]["amplitude"])
        self.assertAlmostEqual(result[-1]["change"], (105 / 101 - 1) * 100)
        self.assertEqual(result[-1]["point"], ranges[-1]["end"])


class CycleIntegrationTests(unittest.TestCase):
    setUp = fixture.IndicatorStatisticsTests.setUp
    file = fixture.IndicatorStatisticsTests.file
    write = fixture.IndicatorStatisticsTests.write
    wait = fixture.IndicatorStatisticsTests.wait

    def setUp(self):
        fixture.IndicatorStatisticsTests.setUp(self)
        self.write(1, [1000, 1100, 1200, 1150, 1050, 1250])
        self.provider.groups = lambda: {"groups": {"industry": [{"id": "industry:1234", "name": "测试行业", "codes": ["000001", "000002"]}]}, "meta": {}}
        self.addCleanup(patch.stopall)
        patch("market_data.now", lambda: self.clock).start()
        self.context = {"reference": "000001", "basePeriod": "day", "basis": "close"}

    def test_cycle_baseline_can_precede_or_follow_the_visible_segments(self):
        response = chart(self.provider, "000001", "none", self.context, clock=self.clock)
        ends = [row[0] + " " + row[1] for row in response["bars"]]
        self.assertGreaterEqual(len(ends), 2)
        manager = StockComparison(self.provider, clock=lambda: self.clock)
        payload = {"codes": ["000001"], "period": "cycle", "adjust": "none", "cycleContext": response["cycleContext"]}
        omitted = manager.query({**payload, "timeline": ends})
        self.assertEqual(omitted["baselineAt"], ends[0])
        full = [point for segment in omitted["series"][0]["segments"] for point in segment]
        self.assertEqual(full[0], [0, 0.0])
        self.assertGreater(len(full), 1)
        before = manager.query({**payload, "timeline": ends[1:], "baselineAt": ends[0]})
        self.assertEqual(before["baselineAt"], ends[0])
        before_points = [point for segment in before["series"][0]["segments"] for point in segment]
        self.assertAlmostEqual(before_points[0][1], full[1][1])
        self.assertNotEqual(before_points[0][1], 0)
        self.assertTrue(all(point[1] != 0 for point in before_points))
        inside = manager.query({**payload, "timeline": ends, "baselineAt": ends[-1]})
        points = [point for segment in inside["series"][0]["segments"] for point in segment]
        anchor = full[-1][1]
        for point, source in zip(points, full):
            expected = 0.0 if source[0] == full[-1][0] else ((source[1] / 100 + 1) / (anchor / 100 + 1) - 1) * 100
            self.assertAlmostEqual(point[1], expected)
        self.assertEqual(points[-1], [len(ends) - 1, 0.0])
        self.assertNotEqual(points[0][1], 0)
        missing = manager.query({**payload, "codes": ["000002"], "timeline": [ends[0]], "baselineAt": ends[-1]})
        self.assertEqual(missing["series"], [])
        self.assertIn("缺少0轴 " + ends[-1], missing["issues"][0]["reason"])
        with self.assertRaisesRegex(DataError, "0轴时间"):
            manager.query({**payload, "timeline": ends, "baselineAt": "2026-01-05 09:30"})

    def test_api_alignment_and_signature_reject_stale_context(self):
        reference = chart(self.provider, "000001", "none", self.context, clock=self.clock)
        target = chart(self.provider, "000002", "none", reference["cycleContext"], clock=self.clock)
        self.assertEqual([row[:2] for row in reference["bars"][:-1]], [row[:2] for row in target["bars"]])
        manager = StockComparison(self.provider, clock=lambda: self.clock)
        result = manager.query({"codes": ["000001", "000002"], "period": "cycle", "adjust": "none",
                                "cycleContext": reference["cycleContext"], "timeline": [row[0] + " " + row[1] for row in reference["bars"]]})
        self.assertEqual(result["series"][1]["missing"], 1)
        self.write(1, [1000, 1200, 1100, 1300, 1050, 1250])
        with self.assertRaisesRegex(DataError, "已更新"):
            resolve(self.provider, reference["cycleContext"], "none", clock=self.clock)

    def test_market_and_industry_share_cycle_samples_without_redefining_daily_fields(self):
        response = chart(self.provider, "000001", "none", self.context, clock=self.clock)
        job = self.wait(self.manager.start({"period": "cycle", "adjust": "none", "cycleContext": response["cycleContext"],
                                           "parameters": self.params, "lookbacks": [3], "metricIds": ["record:3", "sma"]}))
        result = self.manager.query({"version": job["version"], "days": 0, "dailyBreadth": True, "dailyThresholds": {"change": 0, "amplitude": 0}})
        self.assertEqual(len(result["cycleBreadth"]), len(response["bars"]))
        self.assertEqual(len(result["dailyBreadth"]), len(self.days))
        self.assertEqual([row["at"] for row in result["cycleThresholdStats"]], [row[0] + " " + row[1] for row in response["bars"]])
        payload = {"consumer": "industry-breadth", "stock": "000001", "period": "cycle", "adjust": "none",
                   "cycleContext": response["cycleContext"], "start": response["bars"][0][0] + " 15:00", "end": response["bars"][-1][0] + " 15:00"}
        industry_job = self.wait(self.manager.start(payload))
        industry = self.manager.query({"version": industry_job["version"], "consumer": "industry-breadth"})
        self.assertEqual([row["at"] for row in industry["series"]], [row["at"] for row in result["cycleBreadth"]])
        self.assertEqual(industry["series"][-1]["change"]["eligible"], 1)

    def test_new_bases_share_reference_intervals_and_have_separate_statistics_versions(self):
        versions = set()
        for basis in ("low", "high", "open"):
            with self.subTest(basis=basis):
                response = chart(self.provider, "000001", "none", {**self.context, "basis": basis}, clock=self.clock)
                timeline = [row[0] + " " + row[1] for row in response["bars"]]
                manager = StockComparison(self.provider, clock=lambda: self.clock)
                comparison = manager.query({"codes": ["000001", "000002"], "period": "cycle", "adjust": "none",
                                            "cycleContext": response["cycleContext"], "timeline": timeline})
                self.assertEqual(comparison["cycleContext"]["basis"], basis)
                job = self.wait(self.manager.start({"period": "cycle", "adjust": "none", "cycleContext": response["cycleContext"],
                                                    "parameters": self.params, "lookbacks": [3]}))
                versions.add(job["version"])
                result = self.manager.query({"version": job["version"], "days": 0, "dailyBreadth": True})
                self.assertEqual([row["at"] for row in result["cycleBreadth"]], timeline)
                industry_job = self.wait(self.manager.start({"consumer": "industry-breadth", "stock": "000001", "period": "cycle", "adjust": "none",
                    "cycleContext": response["cycleContext"], "start": timeline[0], "end": timeline[-1]}))
                industry = self.manager.query({"version": industry_job["version"], "consumer": "industry-breadth"})
                self.assertEqual([row["at"] for row in industry["series"]], timeline)
        self.assertEqual(len(versions), 3, "direction bases cannot reuse each other's statistics versions")

    def test_historical_cutoff_does_not_use_later_reversal_or_segment_close(self):
        response = chart(self.provider, "000001", "none", self.context, clock=self.clock)
        job = self.wait(self.manager.start({"period": "cycle", "adjust": "none", "cycleContext": response["cycleContext"],
                                           "at": self.days[2] + " 15:00", "lookbacks": [3], "parameters": self.params}))
        result = self.manager.query({"version": job["version"], "days": 0, "dailyThresholds": {"change": 0, "amplitude": 0}})
        self.assertEqual(result["times"][-1], self.days[2] + " 15:00")
        self.assertEqual(len(result["times"]), 2)
        self.assertEqual(result["cycleThresholdStats"][-1]["change"]["counts"]["up"], 1)

    def test_adjustment_precedes_segmentation_and_price_aggregation(self):
        values = dict(zip(self.days, [1, 2, 1, 1, 1, 4]))
        self.provider.factors = lambda code, year, dates, refresh=False, **options: ({date: values[date] for date in dates}, {})
        for basis in ("close", "low", "high", "open"):
            context = {**self.context, "basis": basis}
            qfq = chart(self.provider, "000001", "qfq", context, clock=self.clock)
            hfq = chart(self.provider, "000001", "hfq", context, clock=self.clock)
            self.assertEqual([row["sourceCount"] for row in qfq["cycles"].values()], [1, 1, 3, 1], basis)
            self.assertEqual([row["sourceCount"] for row in hfq["cycles"].values()], [1, 1, 3, 1], basis)
            self.assertEqual(qfq["bars"][1][5], 5.5)
            self.assertEqual(hfq["bars"][1][5], 22)
            self.assertEqual(qfq["cycleContext"]["basis"], basis)
            self.assertNotEqual(qfq["cycleContext"]["signature"], hfq["cycleContext"]["signature"])

    def test_invalid_cycle_context_is_an_explicit_validation_error(self):
        with self.assertRaisesRegex(DataError, "参考上下文"):
            self.manager.start({"period": "cycle", "adjust": "none", "cycleContext": None})
        with self.assertRaisesRegex(DataError, "基础周期"):
            resolve(self.provider, {**self.context, "basePeriod": {}}, "none", clock=self.clock)
        for basis in ("unknown", {}):
            with self.assertRaisesRegex(DataError, "方向依据"):
                resolve(self.provider, {**self.context, "basis": basis}, "none", clock=self.clock)

    def test_market_and_industry_keep_independent_cycle_denominators_with_partial_factors(self):
        self.provider.factors = lambda code, year, dates, refresh=False, **options: ({date: 1 for date in dates}, {})
        self.manager.factor_fetcher = lambda day: {stock["code"]: 1 for stock in self.stocks if stock["key"] != "000002" or day != self.days[1]}
        response = chart(self.provider, "000001", "qfq", self.context, clock=self.clock)
        job = self.wait(self.manager.start({"period": "cycle", "adjust": "qfq", "cycleContext": response["cycleContext"],
                                           "parameters": self.params, "lookbacks": [3], "codes": ["000001", "000002"]}))
        result = self.manager.query({"version": job["version"], "days": 0, "dailyThresholds": {"change": 0, "amplitude": 0}})
        self.assertEqual(result["cycleThresholdStats"][1]["change"]["eligible"], 2)
        self.assertEqual(result["cycleThresholdStats"][1]["amplitude"]["eligible"], 1)
        industry_job = self.wait(self.manager.start({"consumer": "industry-breadth", "stock": "000001", "period": "cycle", "adjust": "qfq",
            "cycleContext": response["cycleContext"], "start": response["bars"][0][0] + " 15:00", "end": response["bars"][-1][0] + " 15:00"}))
        industry = self.manager.query({"version": industry_job["version"], "consumer": "industry-breadth"})
        self.assertEqual(industry["series"][1]["change"]["eligible"], 2)
        self.assertEqual(industry["series"][1]["amplitude"]["eligible"], 1)

    def test_fixed_date_filter_intersects_reference_segments_without_resegmenting(self):
        response = chart(self.provider, "000001", "none", self.context, clock=self.clock)
        manager = StockComparison(self.provider, clock=lambda: self.clock)
        result = manager.filter_metrics({"codes": ["000001"], "reference": "000001", "period": "cycle", "adjust": "none",
                                        "cycleContext": response["cycleContext"], "start": self.days[2], "end": self.days[4]})
        row = result["rows"][0]
        self.assertEqual(row["coverage"]["expectedBars"], 2)
        self.assertAlmostEqual(row["returnPct"], -12.5)
        self.assertAlmostEqual(row["maxAmplitude"], (11.7 - 10.3) / 12 * 100)
        self.assertAlmostEqual(row["avgAmplitude"], (4 + (11.7 - 10.3) / 12 * 100) / 2)

    def test_shared_factor_changes_and_eighteen_hour_expiry_invalidate_cycle_cache(self):
        self.provider.factors = lambda code, year, dates, refresh=False, **options: ({date: 1 for date in dates}, {})
        self.clock = self.clock.replace(hour=16)
        from contextlib import closing
        with closing(self.manager._connect()) as db:
            with db:
                db.executemany("INSERT INTO factors VALUES (?,?,?,?)", [(stock["code"], day, 1, self.clock.replace(hour=15).isoformat()) for stock in self.stocks for day in self.days])
        response = chart(self.provider, "000001", "qfq", self.context, clock=self.clock)
        payload = {"period": "cycle", "adjust": "qfq", "cycleContext": response["cycleContext"], "lookbacks": [3], "parameters": self.params, "codes": ["000001", "000002"]}
        job = self.wait(self.manager.start(payload))
        self.assertEqual(self.manager.start(payload)["id"], job["id"])
        from market_stats import StatsNotReady
        with closing(self.manager._connect()) as db:
            with db:
                db.execute("UPDATE factors SET value=2 WHERE code='000002.SZ' AND date=?", (self.days[2],))
        with self.assertRaisesRegex(StatsNotReady, "共享复权"):
            self.manager.query({"version": job["version"]})
        newer = self.wait(self.manager.start(payload))
        self.assertNotEqual(newer["id"], job["id"])
        self.clock = self.clock.replace(hour=18)
        with self.assertRaises(StatsNotReady):
            self.manager.query({"version": newer["version"]})
