import _bootstrap  # noqa: F401
import datetime as dt
import math
import unittest
from unittest.mock import Mock, patch

from market_data import DataError
from stock_comparison import build_rolling_curve
import test_stock_comparison as fixture
from test_cycle_periods import bars as cycle_bars
from cycle_periods import intervals
from test_market_data import minute


class RollingComparisonTests(unittest.TestCase):
    setUp = fixture.StockComparisonTests.setUp
    path = fixture.StockComparisonTests.path
    write_days = fixture.StockComparisonTests.write_days
    query = fixture.StockComparisonTests.query
    write_indices = fixture.StockComparisonTests.write_indices

    def rolling(self, **changes):
        return self.query(curveMode="rolling", lookback=1, calculationTimeline=self.timeline, **changes)

    def test_one_bar_raw_adjusted_and_flat_returns_ignore_baseline(self):
        for mode, expected in (("none", [-50, 100]), ("qfq", [0, 100]), ("hfq", [0, 100])):
            result = self.rolling(adjust=mode, baselineAt="invalid and unused")
            self.assertIsNone(result["baselineAt"])
            self.assertEqual((result["curveMode"], result["lookback"]), ("rolling", 1))
            self.assertEqual(result["series"][0]["segments"], [[[1, expected[0]], [2, expected[1]]]])
            self.assertEqual(result["series"][0]["missing"], 1)

    def test_window_history_zoom_hidden_slots_and_sampling_preserve_values(self):
        stamps = [(dt.date(2026, 1, 1) + dt.timedelta(days=i)).isoformat() + " 15:00" for i in range(80)]
        closes = {stamp: 10 + i + math.sin(i) for i, stamp in enumerate(stamps)}
        full = build_rolling_curve(stamps, stamps, closes, 20, 0)
        expected = dict(point for segment in full["segments"] for point in segment)
        for visible in (stamps[35:55], stamps[40:70:2], stamps[60:]):
            result = build_rolling_curve(visible, stamps, closes, 20, 0)
            self.assertEqual(result["count"], len(visible))
            for segment in result["segments"]:
                for index, value in segment:
                    self.assertEqual(value, expected[stamps.index(visible[index])])
            sampled = build_rolling_curve(visible, stamps, closes, 20, 8)
            self.assertEqual(sampled["drawMetrics"], result["drawMetrics"])
            self.assertEqual(sampled["lastPct"], result["lastPct"])
            for part in sampled["segments"]:
                for index, value in part:
                    self.assertEqual(value, expected[stamps.index(visible[index])])

    def test_twenty_bar_api_reads_window_external_history(self):
        stamps = [(dt.date(2026, 1, 1) + dt.timedelta(days=i)).isoformat() + " 15:00" for i in range(25)]
        self.write_days(0, [(stamp[:10], 1000 + i * 100) for i, stamp in enumerate(stamps)])
        result = self.query(curveMode="rolling", lookback=20, calculationTimeline=stamps, timeline=stamps[20:])
        row = result["series"][0]
        self.assertEqual(row["count"], 5)
        self.assertEqual(row["segments"][0][0], [0, 200])
        self.assertAlmostEqual(row["lastPct"], (3400 / 1400 - 1) * 100)
        self.assertEqual(self.query()["curveMode"], "cumulative")

    def test_missing_middle_does_not_change_count_and_missing_endpoints_break(self):
        stamps = [str(i) for i in range(9)]
        closes = {stamp: 10 + i for i, stamp in enumerate(stamps) if i != 3}
        row = build_rolling_curve(stamps, stamps, closes, 2, 0)
        points = dict(point for part in row["segments"] for point in part)
        self.assertEqual(set(points), {2, 4, 6, 7, 8})
        self.assertAlmostEqual(points[4], (14 / 12 - 1) * 100)
        self.assertEqual([len(part) for part in row["segments"]], [1, 1, 3])
        # A hidden invalid point still interrupts lines between visible endpoints.
        hidden = build_rolling_curve([stamps[i] for i in (2, 4, 6, 8)], stamps, closes, 2, 0)
        self.assertEqual([len(part) for part in hidden["segments"]], [1, 1, 2])

    def test_partial_factors_only_remove_dependent_points(self):
        stamps = [(dt.date(2026, 1, 5) + dt.timedelta(days=i)).isoformat() + " 15:00" for i in range(6)]
        self.write_days(0, [(stamp[:10], 1000 + i * 100) for i, stamp in enumerate(stamps)])
        factors = {stamp[:10]: 1 for i, stamp in enumerate(stamps) if i != 2}
        self.provider.factors.return_value = (factors, {})
        result = self.query(curveMode="rolling", lookback=1, calculationTimeline=stamps, timeline=stamps[1:], adjust="qfq")
        row = result["series"][0]
        self.assertEqual([point[0] for part in row["segments"] for point in part], [0, 3, 4])
        self.assertEqual(len(row["segments"]), 2)
        self.assertIn("复权因子", row["meta"]["factorWarning"])
        self.provider.factors.side_effect = [DataError("历史因子补齐失败"), (factors, {"factorCache": True})]
        result = self.query(curveMode="rolling", lookback=1, calculationTimeline=stamps, timeline=stamps[1:], adjust="qfq")
        self.assertEqual(result["series"][0]["count"], 3)
        self.assertEqual(self.provider.factors.call_args.args[2], set())

    def test_no_valid_points_report_reason_and_do_not_fall_back(self):
        for lookback in (3, 20, 3840):
            result = self.query(curveMode="rolling", lookback=lookback, calculationTimeline=self.timeline)
            self.assertEqual(result["series"], [])
            self.assertIn("历史不足或端点缺失", result["issues"][0]["reason"])
        self.provider.factors.return_value = ({}, {})
        result = self.rolling(adjust="qfq")
        self.assertEqual(result["series"], [])
        self.assertIn("复权因子", result["issues"][0]["reason"])

    def test_indices_and_synthetic_curves_use_raw_points(self):
        keys = self.write_indices([(stamp[:10], close) for stamp, close in zip(self.timeline, [1000, 1200, 900])])
        self.provider.factors.side_effect = AssertionError("indices must not request factors")
        result = self.rolling(codes=keys, adjust="qfq")
        self.assertEqual(len(result["series"]), 2)
        self.assertAlmostEqual(result["series"][0]["lastPct"], -25)
        stock = {"key": "synthetic", "synthetic": True, "baselineDate": "2026-01-01"}
        source = {"bars": [[stamp[:10], "15:00", 1, 1, 1, close] for stamp, close in zip(self.timeline, [100, 110, 110])], "meta": {"synthetic": True}}
        with patch.object(self.manager.boards, "synthetic_reader", return_value=Mock(chart=Mock(return_value=source))):
            row = self.manager._one(stock, self.timeline[1:], "day", "qfq", 0, False, self.clock(), None,
                                    self.timeline, "rolling", 1)
        self.assertAlmostEqual(row["segments"][0][0][1], 10)
        self.assertEqual(row["lastPct"], 0)

    def test_week_and_month_count_period_endpoints(self):
        for period, dates in (("week", ["2026-01-09", "2026-01-16", "2026-01-23"]),
                              ("month", ["2026-01-30", "2026-02-27", "2026-03-31"])):
            self.write_days(0, list(zip(dates, [1000, 1500, 1200])))
            stamps = [date + " 15:00" for date in dates]
            result = self.query(curveMode="rolling", lookback=1, period=period, timeline=stamps[1:], calculationTimeline=stamps)
            self.assertAlmostEqual(result["series"][0]["lastPct"], -20)
            self.assertEqual(result["series"][0]["segments"][0][0], [0, 50])

    def test_minute_hidden_slot_is_counted_and_missing_endpoint_not_shifted(self):
        stamps = ["2026-01-05 " + slot for slot in ("09:35", "09:40", "09:45", "09:50", "09:55")]
        self.path(0, True).write_bytes(b"".join(minute(dt.date.fromisoformat(stamp[:10]),
            int(stamp[11:13]) * 60 + int(stamp[14:]), (close, close, close, close))
            for stamp, close in zip(stamps, [10, 11, 12, 13, 14]) if not stamp.endswith("09:40")))
        result = self.query(curveMode="rolling", lookback=2, period="5", timeline=stamps[2:], calculationTimeline=stamps)
        row = result["series"][0]
        self.assertEqual([len(part) for part in row["segments"]], [1, 1])
        self.assertAlmostEqual(row["segments"][0][0][1], 20)
        self.assertAlmostEqual(row["lastPct"], (14 / 12 - 1) * 100)

    def test_rolling_draw_metrics_and_real_close_volatility_are_independent(self):
        row = self.rolling()["series"][0]
        cumulative = self.query()["series"][0]
        self.assertEqual(row["drawMetrics"], {"maxAbsPct": 100, "rangePct": 150, "returnStdPct": 75})
        self.assertEqual(row["drawMetrics"]["returnStdPct"], cumulative["drawMetrics"]["returnStdPct"])

    def test_validation_rejects_missing_history_bad_modes_spans_and_times(self):
        invalid = [{"curveMode": "other"}, {"curveMode": {}}, *[{"lookback": x} for x in (0, 3841, True, 1.5, "20")],
                   {"calculationTimeline": None}, {"calculationTimeline": []},
                   {"calculationTimeline": self.timeline[::-1]}, {"calculationTimeline": self.timeline[:1]},
                   {"calculationTimeline": self.timeline + ["2026-04-09 15:00"]},
                   {"calculationTimeline": ["2026-01-05 14:01", *self.timeline]},
                   {"calculationTimeline": [*self.timeline, self.timeline[-1]]},
                   {"period": "week", "timeline": self.timeline[:1], "calculationTimeline": self.timeline}]
        for changes in invalid:
            with self.subTest(changes=changes), self.assertRaises(DataError):
                self.query(**{"curveMode": "rolling", "lookback": 1, "calculationTimeline": self.timeline, **changes})

    def test_cycles_use_server_ranges_full_coverage_and_adjusted_endpoints(self):
        source = cycle_bars([100, 110, 120, 90, 95, 80, 85])
        ranges = intervals(source, "5", clock=self.clock())
        stamps = [row["end"] for row in ranges]
        with patch("cycle_periods.resolve", return_value=({}, ranges, {"basePeriod": "5"})), \
             patch("cycle_periods.load_base", return_value={"bars": source, "meta": {}}):
            result = self.query(curveMode="rolling", lookback=1, period="cycle", calculationTimeline=stamps, timeline=stamps[1:])
            self.assertAlmostEqual(result["series"][0]["lastPct"], (85 / 80 - 1) * 100)
            self.assertIsNone(result["baselineAt"])
            with self.assertRaisesRegex(DataError, "不能跳过"):
                self.query(curveMode="rolling", lookback=1, period="cycle", calculationTimeline=stamps[::2], timeline=stamps[::2])
        with patch("cycle_periods.resolve", return_value=({}, ranges, {"basePeriod": "5"})), \
             patch("cycle_periods.load_base", return_value={"bars": source[:1] + source[2:], "meta": {}}):
            result = self.query(curveMode="rolling", lookback=1, period="cycle", calculationTimeline=stamps, timeline=stamps[1:])
            self.assertEqual(result["series"][0]["segments"][0][0][0], 2)


if __name__ == "__main__":
    unittest.main()
