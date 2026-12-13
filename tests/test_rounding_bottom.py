import _bootstrap  # noqa: F401
import datetime as dt
import math
import unittest
from unittest.mock import Mock, patch

from market_data import DataError
from rounding_bottom import classify_rounding_bottom
from test_board_indices import daily
from test_market_data import minute
import test_stock_comparison as fixtures


class RoundingShapeTests(unittest.TestCase):
    def shape(self, prices, **changes):
        timeline = [str(i) for i in range(len(prices))]
        return classify_rounding_bottom(timeline, dict(zip(timeline, prices)), **changes)

    def test_rounded_noisy_and_broad_flat_bottoms_are_candidates(self):
        for kind in ("smooth", "noise", "flat-low"):
            prices = []
            for i in range(60):
                x = 2 * i / 59 - 1
                y = 80 + 20 * x * x if kind != "flat-low" else 80 + 20 * (max(0, abs(x) - .2) / .8) ** 2
                prices.append(y + (.2 * math.sin(i * 2) if kind == "noise" else 0))
            with self.subTest(kind=kind):
                result = self.shape(prices)
                self.assertTrue(result["matched"], result)
                self.assertGreaterEqual(result["fitPct"], 85)
                self.assertGreaterEqual(result["bottomWidthPct"], 25)

    def test_v_double_bottom_top_flat_and_one_way_trends_do_not_match(self):
        x = [2 * i / 59 - 1 for i in range(60)]
        samples = [[80 + 20 * abs(v) for v in x], [80 + 20 * abs(abs(v) - .5) for v in x],
                   [100 - 20 * v * v for v in x], [100] * 60, list(range(100, 160)), list(range(160, 100, -1)),
                   [100 + .1 * v * v for v in x]]
        for prices in samples:
            result = self.shape(prices)
            self.assertEqual(result["status"], "none", result)
            self.assertFalse(result["matched"])

    def test_breakout_is_only_a_price_label_and_equal_rim_is_not_a_breakout(self):
        prices = [80 + 20 * (2 * i / 59 - 1) ** 2 for i in range(60)]
        self.assertEqual(self.shape(prices)["status"], "candidate")
        prices[-1] += 2
        self.assertEqual(self.shape(prices)["status"], "breakout")

    def test_prices_are_scale_invariant_and_future_values_are_ignored(self):
        values = [80 + 20 * (2 * i / 59 - 1) ** 2 for i in range(60)]
        expected = self.shape(values)
        for scale in (1e-120, .01, 10, 1e120):
            result = self.shape([value * scale for value in values])
            self.assertEqual(result["status"], expected["status"])
            self.assertAlmostEqual(result["depthPct"], expected["depthPct"])
        timeline = [str(i) for i in range(60)]
        closes = dict(zip(timeline, values)); closes["future"] = 1e20
        self.assertEqual(classify_rounding_bottom(timeline, closes), expected)

    def test_short_invalid_and_missing_inputs_cannot_become_negative_judgments(self):
        self.assertEqual(self.shape([])["status"], "unavailable")
        self.assertEqual(self.shape([100] * 19)["status"], "unavailable")
        self.assertIn("60", self.shape([100] * 30, window=60)["reason"])
        for value in (None, 0, -1, float("nan"), float("inf"), "100", True):
            prices = [100] * 60; prices[30] = value
            result = self.shape(prices)
            self.assertEqual(result["status"], "unavailable")
            self.assertEqual(result["validPoints"], 59)

    def test_incomplete_recovery_and_off_center_bottoms_are_rejected(self):
        prices = [80 + 20 * (-1 + 1.5 * i / 59) ** 2 for i in range(60)]
        result = self.shape(prices)
        self.assertFalse(result["matched"])
        self.assertIn("回升", result["reason"])
        self.assertFalse(self.shape([80 + 20 * (-1 + 1.1 * i / 59) ** 2 for i in range(60)])["matched"])


class RoundingQueryTests(unittest.TestCase):
    setUp = fixtures.StockComparisonTests.setUp
    path = fixtures.StockComparisonTests.path
    write_days = fixtures.StockComparisonTests.write_days
    query = fixtures.StockComparisonTests.query

    def history(self, count=60):
        day = dt.date(2026, 1, 5)
        self.days = []
        while len(self.days) < count:
            if day.weekday() < 5:
                self.days.append(day.isoformat())
            day += dt.timedelta(days=1)
        self.timeline = [day + " 15:00" for day in self.days]
        self.prices = [round(8000 + 2000 * (2 * i / (count - 1) - 1) ** 2) for i in range(count)]
        self.write_days(0, list(zip(self.days, self.prices)))
        self.provider.factors = Mock(return_value=(dict.fromkeys(self.days, 1.), {"factorCache": True}))

    def test_sampling_rebasing_and_rolling_do_not_change_the_price_pattern(self):
        self.history()
        full = self.query(maxPoints=0)["series"][0]
        self.assertTrue(full["roundingBottom"]["matched"])
        sampled = self.query(maxPoints=8)["series"][0]
        self.assertTrue(sampled["sampled"])
        self.assertEqual(sampled["roundingBottom"], full["roundingBottom"])
        rebased = self.query(baselineAt=self.timeline[30])["series"][0]
        self.assertEqual(rebased["roundingBottom"], full["roundingBottom"])
        rolling = self.query(curveMode="rolling", lookback=5, calculationTimeline=self.timeline)["series"][0]
        self.assertEqual(rolling["roundingBottom"], full["roundingBottom"])

    def test_configured_history_can_extend_before_the_visible_window(self):
        self.history()
        row = self.query(timeline=self.timeline[-10:], roundingWindow=60, roundingTimeline=self.timeline)["series"][0]
        self.assertEqual(row["count"], 10)
        self.assertTrue(row["roundingBottom"]["matched"])
        self.assertEqual(row["roundingBottom"]["points"], 60)
        short = self.query(timeline=self.timeline[-10:])["series"][0]["roundingBottom"]
        self.assertEqual(short["status"], "unavailable")
        self.assertIn("60", short["reason"])
        changed = self.query(roundingWindow=20)["series"][0]["roundingBottom"]
        self.assertEqual(changed["points"], 20)
        self.assertEqual(changed["startAt"], self.timeline[-20])
        self.assertFalse(changed["matched"])

    def test_shape_factor_failure_does_not_discard_valid_comparison_prices(self):
        self.history()
        visible = self.timeline[-10:]
        factors = dict.fromkeys(self.days[-10:], 1.)
        def partial(code, year, required, *args, **kwargs):
            if required and not set(required) <= factors.keys():
                raise DataError("历史因子缺失")
            return factors, {"factorCache": True}
        self.provider.factors.side_effect = partial
        result = self.query(timeline=visible, roundingTimeline=self.timeline, adjust="qfq")
        self.assertEqual(result["issues"], [])
        self.assertEqual(result["series"][0]["count"], 10)
        self.assertEqual(result["series"][0]["roundingBottom"]["status"], "unavailable")

    def test_invalid_older_shape_candle_does_not_break_the_visible_curve(self):
        self.history()
        self.path(0).write_bytes(b"".join(daily(day, 0, low=0) if i == 5 else daily(day, value)
                                       for i, (day, value) in enumerate(zip(self.days, self.prices))))
        result = self.query(timeline=self.timeline[-10:], roundingTimeline=self.timeline)
        self.assertEqual(result["issues"], [])
        self.assertEqual(result["series"][0]["count"], 10)
        self.assertEqual(result["series"][0]["roundingBottom"]["validPoints"], 59)

    def test_auxiliary_factors_only_fill_extra_dates_and_never_replace_curve_values(self):
        self.history()
        self.query(adjust="qfq")
        self.assertEqual(self.provider.factors.call_count, 1)
        self.provider.factors.reset_mock()
        current = dict.fromkeys(self.days[-10:], 1.)
        older = {day: 1. if i < 50 else 2. for i, day in enumerate(self.days)}
        self.provider.factors.side_effect = [(current, {}), (older, {})]
        row = self.query(timeline=self.timeline[-10:], roundingTimeline=self.timeline, adjust="qfq")["series"][0]
        self.assertTrue(row["roundingBottom"]["matched"])
        self.assertEqual(self.provider.factors.call_args_list[1].args[2], set(self.days[:-10]))
        self.assertAlmostEqual(row["lastPct"], (self.prices[-1] / self.prices[-10] - 1) * 100)
        self.provider.factors.reset_mock()
        self.provider.factors.side_effect = None
        self.provider.factors.return_value = (current, {})
        short = self.query(timeline=self.timeline[-10:], roundingTimeline=self.timeline[-30:], adjust="qfq")
        self.assertEqual(short["series"][0]["roundingBottom"]["status"], "unavailable")
        self.assertEqual(self.provider.factors.call_count, 1)

    def test_stock_and_indices_share_price_shape_but_indices_never_request_factors(self):
        self.history()
        keys = fixtures.StockComparisonTests.write_indices(self, list(zip(self.days, self.prices)))
        result = self.query(codes=["600900", *keys], adjust="qfq")
        self.assertEqual(result["issues"], [])
        self.assertTrue(all(row["roundingBottom"]["matched"] for row in result["series"]))
        self.assertEqual(self.provider.factors.call_count, 1)
        self.assertEqual(self.provider.factors.call_args.args[0], "600900.SH")
        for row in result["series"][1:]:
            self.assertEqual(row["meta"]["adjustmentKey"], "none")

    def test_adjustment_uses_factors_before_shape_classification(self):
        self.history()
        raw = [value if i < 30 else value // 2 for i, value in enumerate(self.prices)]
        self.write_days(0, list(zip(self.days, raw)))
        self.provider.factors.return_value = ({day: 1 if i < 30 else 2 for i, day in enumerate(self.days)}, {})
        self.assertFalse(self.query()["series"][0]["roundingBottom"]["matched"])
        for mode in ("qfq", "hfq"):
            self.assertTrue(self.query(adjust=mode)["series"][0]["roundingBottom"]["matched"])

    def test_minute_and_week_month_periods_count_current_period_bars(self):
        self.history()
        for period, days in (("week", [(dt.date(2025, 1, 3) + dt.timedelta(weeks=i)).isoformat() for i in range(60)]),
                             ("month", [f"{2021 + (3 + i) // 12:04}-{(3 + i) % 12 + 1:02}-28" for i in range(60)])):
            self.write_days(0, list(zip(days, self.prices)))
            shape = self.query(period=period, timeline=[day + " 15:00" for day in days])["series"][0]["roundingBottom"]
            self.assertTrue(shape["matched"], shape)
        stamps = [(day, slot) for day in (dt.date(2026, 1, 5), dt.date(2026, 1, 6))
                  for slot in (*range(575, 691, 5), *range(785, 901, 5))][:60]
        timeline = [f"{day.isoformat()} {slot // 60:02}:{slot % 60:02}" for day, slot in stamps]
        records = [minute(day, slot, (price / 100, price / 100 + .1, price / 100 - .1, price / 100)) for (day, slot), price in zip(stamps, self.prices)]
        self.path(0, True).write_bytes(b"".join(records))
        self.assertTrue(self.query(period="5", timeline=timeline)["series"][0]["roundingBottom"]["matched"])
        self.path(0, True).write_bytes(b"".join(records[:12] + records[13:]))
        self.assertEqual(self.query(period="5", timeline=timeline)["series"][0]["roundingBottom"]["status"], "unavailable")

    def test_cycles_reuse_reference_periods_and_support_extra_history(self):
        self.history()
        bars = [[day, "15:00", price, price, price, price, 100] for day, price in zip(self.days, self.prices)]
        ranges = [dict(start=at, end=at, labelStart=at, sourceTimes=[at]) for at in self.timeline]
        context = dict(reference="600900", basePeriod="day", basis="close", adjust="none", signature="rounding-test")
        with patch("cycle_periods.resolve", return_value=(None, ranges, context)), \
                patch("cycle_periods.load_base", return_value={"bars": bars, "meta": {}}):
            result = self.query(period="cycle", timeline=self.timeline[-10:], roundingTimeline=self.timeline, cycleContext=context)
        self.assertEqual(result["issues"], [])
        self.assertTrue(result["series"][0]["roundingBottom"]["matched"])

    def test_invalid_settings_future_cutoffs_and_skipped_cycle_points_are_rejected(self):
        self.history()
        for value in (None, True, 19, 3841, 20.5, "60"):
            with self.subTest(value=value), self.assertRaises(DataError):
                self.query(roundingWindow=value)
        for points in ([], self.timeline + ["2026-04-09 15:00"], self.timeline[:-1], [self.timeline[1], self.timeline[0], self.timeline[-1]]):
            with self.assertRaises(DataError):
                self.query(roundingTimeline=points)
