import _bootstrap  # noqa: F401
import math
import unittest
from unittest.mock import patch

from turning_patterns import classify_turning_pattern
import test_rounding_bottom as rounding_fixtures


def piecewise(nodes, count=61):
    values = []
    for index in range(count):
        x = index / (count - 1)
        left, right = next((a, b) for a, b in zip(nodes, nodes[1:]) if a[0] <= x <= b[0])
        values.append(left[1] + (right[1] - left[1]) * (x - left[0]) / (right[0] - left[0]))
    return values


def samples(count=61):
    return {
        "rounding": [80 + 20 * (2 * i / (count - 1) - 1) ** 2 for i in range(count)],
        "v": piecewise([(0, 100), (.5, 80), (1, 100)], count),
        "double": piecewise([(0, 100), (.25, 80), (.5, 96), (.75, 80), (1, 100)], count),
        "triple": piecewise([(0, 100), (.2, 80), (.35, 96), (.5, 80), (.65, 96), (.8, 80), (1, 100)], count),
        "head-shoulders": piecewise([(0, 100), (.2, 88), (.35, 98), (.5, 80), (.65, 98), (.8, 88), (1, 100)], count),
    }


class TurningPatternTests(unittest.TestCase):
    def classify(self, prices, window=None):
        timeline = [f"bar-{i:04}" for i in range(len(prices))]
        return classify_turning_pattern(timeline, dict(zip(timeline, prices)), len(prices) if window is None else window)

    def test_ten_patterns_have_correct_names_sides_and_ordered_turning_points(self):
        for kind, values in samples().items():
            for side in ("bottom", "top"):
                prices = values if side == "bottom" else [180 - value for value in values]
                with self.subTest(kind=kind, side=side):
                    result = self.classify(prices)
                    self.assertEqual(result["type"], f"{kind}-{side}", result)
                    self.assertEqual(result["side"], side)
                    self.assertTrue(result["matched"])
                    pattern = result["patterns"][0]
                    self.assertTrue(pattern["label"])
                    self.assertIn("未验证量能", pattern["reason"])
                    self.assertEqual(pattern["keyPoints"], sorted(pattern["keyPoints"], key=lambda row: row["at"]))
                    expected = 5 if kind in ("triple", "head-shoulders") else 3 if kind == "double" else 1
                    self.assertEqual(len(pattern["keyPoints"]), expected)
                    self.assertGreaterEqual(pattern["amplitudePct"], 2)

    def test_noise_uniform_scaling_and_period_lengths_preserve_supported_shapes(self):
        for count in (20, 60, 121):
            for kind, values in samples(count).items():
                for side in ("bottom", "top"):
                    prices = values if side == "bottom" else [180 - value for value in values]
                    for scale in (1e-100, .01, 1e100):
                        with self.subTest(count=count, kind=kind, side=side, scale=scale):
                            noisy = [(value + .08 * math.sin(i * 2.7)) * scale for i, value in enumerate(prices)]
                            self.assertEqual(self.classify(noisy)["type"], f"{kind}-{side}")

    def test_flat_one_way_tiny_incomplete_and_complex_oscillations_are_not_forced_into_patterns(self):
        values = [[100] * 61, list(range(80, 141)), list(range(140, 79, -1)),
                  [100 + .1 * (2 * i / 60 - 1) ** 2 for i in range(61)],
                  piecewise([(0, 100), (.95, 80), (1, 82)]),
                  piecewise([(0, 100), (.2, 80), (.5, 96), (.8, 90), (1, 92)]),
                  [100 + 10 * math.sin(i * 2 * math.pi / 10) for i in range(61)]]
        for prices in values:
            result = self.classify(prices)
            self.assertEqual(result["status"], "none", result)
            self.assertEqual(result["patterns"], [])

    def test_absent_invalid_and_insufficient_data_never_become_negative_shape_results(self):
        for prices, window in (([], 60), ([100] * 19, 19), ([100] * 30, 60)):
            self.assertEqual(self.classify(prices, window)["status"], "unavailable")
        for value in (None, 0, -1, float("inf"), float("nan"), "80", True):
            prices = samples()["double"]; prices[30] = value
            result = self.classify(prices)
            self.assertEqual(result["status"], "unavailable")
            self.assertEqual(result["validPoints"], 60)

    def test_breakouts_use_unsmoothed_necklines_with_strict_directional_comparisons(self):
        nodes = [(0, 100), (.25, 80), (.5, 96), (.75, 80), (1, 96)]
        for end in (95.9, 96, 96.1):
            prices = piecewise([*nodes[:-1], (1, end)])
            for side in ("bottom", "top"):
                values = prices if side == "bottom" else [180 - value for value in prices]
                result = self.classify(values)
                self.assertEqual(result["type"], f"double-{side}")
                pattern = result["patterns"][0]
                self.assertEqual(pattern["stage"], "breakout" if end > 96 else "candidate")
                if end == 96:
                    self.assertAlmostEqual(pattern["levelDistancePct"], 0)
                elif end > 96:
                    self.assertGreater(pattern["levelDistancePct"] * (1 if side == "bottom" else -1), 0)

    def test_head_shoulders_uses_sloping_neckline_and_distinguishes_triple_extrema(self):
        prices = piecewise([(0, 100), (.2, 88), (.35, 96), (.5, 80), (.65, 99), (.8, 88), (1, 102)])
        result = self.classify(prices)
        self.assertEqual(result["type"], "head-shoulders-bottom")
        self.assertEqual(result["status"], "candidate")  # extrapolated neckline at 102.5
        prices[-1] = 103
        self.assertEqual(self.classify(prices)["status"], "breakout")
        self.assertEqual(self.classify(samples()["triple"])["type"], "triple-bottom")

    def test_future_entries_do_not_affect_classification_and_reflection_swaps_sides(self):
        values = samples()["double"]
        timeline = [f"bar-{i:04}" for i in range(len(values))]
        closes = dict(zip(timeline, values))
        original = classify_turning_pattern(timeline, closes, len(timeline))
        closes["future"] = 1e12
        self.assertEqual(classify_turning_pattern(timeline, closes, len(timeline)), original)
        mirrored = self.classify([180 - value for value in values])
        self.assertEqual(mirrored["type"], "double-top")
        self.assertAlmostEqual(mirrored["patterns"][0]["fitPct"], original["patterns"][0]["fitPct"])

    def test_latest_close_must_still_support_the_candidate_after_a_sharp_retracement(self):
        for kind, prices in samples(121).items():
            prices[-1] = 81
            for side in ("bottom", "top"):
                values = prices if side == "bottom" else [180 - value for value in prices]
                result = self.classify(values)
                self.assertNotIn(f"{kind}-{side}", [row["type"] for row in result["patterns"]])

    def test_twenty_bar_lookback_finds_a_recent_pattern_after_a_noisy_prefix(self):
        for side in ("bottom", "top"):
            values = [120, 100, 125, 110, 108, 105, 107, 105] + samples(12)["v"]
            if side == "top":
                values = [220 - value for value in values]
            result = self.classify(values)
            self.assertEqual(result["algorithmVersion"], 2)
            self.assertEqual(result["window"], 20)
            self.assertEqual(result["points"], 20)
            self.assertEqual(result["type"], f"v-{side}")
            pattern = result["patterns"][0]
            self.assertLess(pattern["points"], 20)
            self.assertGreaterEqual(pattern["points"], 12)
            self.assertEqual(pattern["startAt"], f"bar-{20 - pattern['points']:04}")
            self.assertEqual(pattern["endAt"], "bar-0019")
            self.assertTrue(all(point["at"] >= pattern["startAt"] for point in pattern["keyPoints"]))

    def test_realistic_twenty_day_sample_finds_local_peak_without_lowering_fit_or_depth(self):
        prices = [353, 354, 357, 350, 349, 336, 332, 337, 343, 349, 351, 349, 345, 341, 342, 338, 330, 327, 325, 323]
        result = self.classify(prices)
        self.assertEqual(result["type"], "v-top")
        primary = result["patterns"][0]
        self.assertEqual(primary["points"], 14)
        self.assertEqual(primary["startAt"], "bar-0006")
        self.assertEqual(primary["keyPoints"], [{"at": "bar-0010", "role": "high"}])
        self.assertGreaterEqual(primary["fitPct"], 85)
        self.assertGreaterEqual(primary["amplitudePct"], 2)
        self.assertGreaterEqual(primary["recoveryPct"], 60)

    def test_local_scan_requires_valid_full_history_and_never_reports_an_expired_pattern(self):
        prices = [120, 100, 125, 110, 108, 105, 107, 105] + samples(12)["v"]
        for index in (0, 5, 12, 19):
            invalid = prices.copy(); invalid[index] = None
            self.assertEqual(self.classify(invalid)["status"], "unavailable")
        old = samples(12)["v"] + [105 + i for i in range(20)]
        history = {f"bar-{i:04}": value for i, value in enumerate(old)}
        recent = list(history)[-20:]
        self.assertEqual(classify_turning_pattern(recent, history, 20)["status"], "none")
        self.assertEqual(self.classify([100] * 20)["status"], "none")
        self.assertEqual(self.classify(prices[1:], window=20)["status"], "unavailable")

    def test_full_supported_structure_stays_stable_and_each_type_appears_once(self):
        for kind, prices in samples(60).items():
            result = self.classify(prices)
            self.assertEqual(result["type"], f"{kind}-bottom")
            primary = result["patterns"][0]
            self.assertEqual(primary["points"], 60)
            types = [row["type"] for row in result["patterns"]]
            self.assertEqual(len(types), len(set(types)))


class TurningQueryTests(unittest.TestCase):
    setUp = rounding_fixtures.RoundingQueryTests.setUp
    path = rounding_fixtures.RoundingQueryTests.path
    write_days = rounding_fixtures.RoundingQueryTests.write_days
    query = rounding_fixtures.RoundingQueryTests.query
    history = rounding_fixtures.RoundingQueryTests.history

    def test_shape_is_independent_of_curve_sampling_zero_axis_and_return_mode(self):
        self.history()
        values = samples(60)["double"]
        self.write_days(0, [(day, round(price * 100)) for day, price in zip(self.days, values)])
        expected = self.query(roundingWindow=60)["series"][0]["turningPattern"]
        self.assertEqual(expected["type"], "double-bottom")
        for changes in ({"maxPoints": 8}, {"baselineAt": self.timeline[30]},
                        {"curveMode": "rolling", "lookback": 5, "calculationTimeline": self.timeline},
                        {"timeline": self.timeline[-10:], "roundingTimeline": self.timeline}):
            self.assertEqual(self.query(**changes)["series"][0]["turningPattern"], expected)
        self.assertEqual(self.query(roundingWindow=20)["series"][0]["turningPattern"]["type"], None)

    def test_factor_adjustment_missing_data_and_auxiliary_failures_preserve_data_integrity(self):
        self.history()
        values = [round(price * 100) for price in samples(60)["double"]]
        self.write_days(0, [(day, value if i < 30 else value // 2) for i, (day, value) in enumerate(zip(self.days, values))])
        self.provider.factors.return_value = ({day: 1 if i < 30 else 2 for i, day in enumerate(self.days)}, {})
        self.assertNotEqual(self.query()["series"][0]["turningPattern"]["type"], "double-bottom")
        for adjust in ("qfq", "hfq"):
            self.assertEqual(self.query(adjust=adjust)["series"][0]["turningPattern"]["type"], "double-bottom")
        self.provider.factors.return_value = (dict.fromkeys(self.days[-10:], 2.), {})
        result = self.query(timeline=self.timeline[-10:], roundingTimeline=self.timeline, adjust="qfq")
        self.assertEqual(result["issues"], [])
        self.assertEqual(result["series"][0]["turningPattern"]["status"], "unavailable")

    def test_cycle_and_index_shapes_follow_existing_price_and_coverage_semantics(self):
        self.history()
        bars = [[day, "15:00", price, price, price, price, 100] for day, price in zip(self.days, self.prices)]
        ranges = [dict(start=at, end=at, labelStart=at, sourceTimes=[at]) for at in self.timeline]
        context = dict(reference="600900", basePeriod="day", basis="close", adjust="none", signature="turning-test")
        with patch("cycle_periods.resolve", return_value=(None, ranges, context)), \
                patch("cycle_periods.load_base", return_value={"bars": bars, "meta": {}}):
            result = self.query(period="cycle", timeline=self.timeline[-10:], roundingTimeline=self.timeline, cycleContext=context)
        self.assertEqual(result["series"][0]["turningPattern"]["type"], "rounding-bottom")
        from test_stock_comparison import StockComparisonTests
        keys = StockComparisonTests.write_indices(self, list(zip(self.days, self.prices)))
        self.provider.factors.side_effect = AssertionError("indices must use raw points")
        result = self.query(codes=keys, adjust="qfq")
        self.assertTrue(all(row["turningPattern"]["type"] == "rounding-bottom" for row in result["series"]))
