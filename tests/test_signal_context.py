import _bootstrap  # noqa: F401
import datetime as dt
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from market_data import MarketData, DataError, TZ
from test_board_indices import daily
from test_market_data import minute


class SignalContextTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.provider = MarketData(home=self.home)
        self.stock = dict(key="600900", code="600900.SH", exchange="sh", name="测试股")
        self.provider.catalog = lambda: {"stocks": [self.stock]}
        self.daily_path = self.home / "vipdoc/sh/lday/sh600900.day"
        self.minute_path = self.home / "vipdoc/sh/fzline/sh600900.lc5"
        self.daily_path.parent.mkdir(parents=True)
        self.minute_path.parent.mkdir(parents=True)
        # January 7 is absent: an individual stock's suspended session is not counted.
        self.dates = ["2025-12-24", "2025-12-25", "2025-12-26", "2025-12-29", "2025-12-30",
                      "2025-12-31", "2026-01-05", "2026-01-06", "2026-01-08", "2026-01-09"]
        self.closes = [1000 + i * 100 for i in range(len(self.dates))]
        self.daily_path.write_bytes(b"".join(daily(day, close) for day, close in zip(self.dates, self.closes)))
        self.minute_path.write_bytes(b"".join(minute(dt.date(2026, 1, 9), end, (19, 20, 18, 19))
                                              for end in [*range(575, 691, 5), *range(785, 901, 5)]))
        clock = patch("market_data.now", return_value=dt.datetime(2026, 1, 9, 16, tzinfo=TZ))
        clock.start()
        self.addCleanup(clock.stop)

    def test_daily_warmup_excludes_signal_day_and_does_not_extend_chart_history(self):
        value = self.provider.stock("600900", adjustment="none", period="day", history_days=2)
        self.assertEqual([bar[0] for bar in value["bars"]], self.dates[-2:])
        self.assertEqual(value["dailyBars"], value["bars"])
        context = value["signalContext"]
        self.assertEqual(context["dates"], self.dates[2:])
        self.assertNotIn("2026-01-07", context["dates"])
        self.assertAlmostEqual(context["priorFiveReturns"][self.dates[-1]]["returnPct"], (1800 / 1300 - 1) * 100)
        self.assertAlmostEqual(context["priorFiveReturns"][self.dates[-2]]["returnPct"], (1700 / 1200 - 1) * 100)
        self.assertIsNone(context["priorFiveReturns"][self.dates[-1]]["reason"])

    def test_all_periods_receive_completed_daily_context_including_intraday_today(self):
        for period in ("5", "15", "30", "60", "120", "day", "week", "month"):
            with self.subTest(period=period):
                value = self.provider.stock("600900", adjustment="none", period=period)
                context = value["signalContext"]
                self.assertEqual(set(context["priorFiveReturns"]), {bar[0] for bar in value["bars"]})
                self.assertAlmostEqual(context["priorFiveReturns"]["2026-01-09"]["returnPct"], (1800 / 1300 - 1) * 100)
        with patch("market_data.now", return_value=dt.datetime(2026, 1, 9, 10, tzinfo=TZ)):
            intraday = self.provider.stock("600900", adjustment="none", period="30")
            day = self.provider.stock("600900", adjustment="none", period="day")
        self.assertEqual(intraday["bars"][-1][:2], ["2026-01-09", "10:00"])
        self.assertAlmostEqual(intraday["signalContext"]["priorFiveReturns"]["2026-01-09"]["returnPct"], (1800 / 1300 - 1) * 100)
        self.assertNotIn("2026-01-09", day["signalContext"]["priorFiveReturns"])

    def test_matching_adjustment_reuses_main_factors_and_cumulative_ratio_cancels_anchor(self):
        factors = {day: 1 if i < 5 else 2 for i, day in enumerate(self.dates)}
        for adjustment in ("qfq", "hfq"):
            with self.subTest(adjustment=adjustment), patch.object(self.provider, "factors", return_value=(factors, {})) as fetch:
                value = self.provider.stock("600900", adjustment=adjustment, period="day", history_days=2)
                self.assertEqual(fetch.call_count, 1)
                self.assertAlmostEqual(value["signalContext"]["priorFiveReturns"][self.dates[-1]]["returnPct"], (3600 / 1300 - 1) * 100)

    def test_auxiliary_factor_failure_keeps_main_candles_and_does_not_use_raw_closes(self):
        def factors(code, year, dates, refresh=False):
            if any(day < self.dates[-3] for day in dates):
                raise DataError("历史因子缺失")
            return {day: 2 for day in self.dates[-3:]}, {}
        with patch.object(self.provider, "factors", side_effect=factors):
            value = self.provider.stock("600900", period="day", history_days=2)
        self.assertEqual(len(value["bars"]), 2)
        self.assertIsNone(value["signalContext"]["priorFiveReturns"][self.dates[-1]]["returnPct"])
        self.assertIn("复权因子缺失", value["signalContext"]["priorFiveReturns"][self.dates[-1]]["reason"])

    def test_missing_daily_file_and_short_history_leave_explicit_unknown_values(self):
        self.daily_path.unlink()
        value = self.provider.stock("600900", adjustment="none", period="30")
        self.assertEqual(len(value["bars"]), 8)
        prior = value["signalContext"]["priorFiveReturns"][self.dates[-1]]
        self.assertIsNone(prior["returnPct"])
        self.assertIn("缺少通达信个股日线", prior["reason"])
        self.daily_path.write_bytes(daily(self.dates[-2], 1800) + daily(self.dates[-1], 1900))
        value = self.provider.stock("600900", adjustment="none", period="day")
        self.assertIsNone(value["signalContext"]["priorFiveReturns"][self.dates[-1]]["returnPct"])
        self.assertIn("历史样本不足", value["signalContext"]["priorFiveReturns"][self.dates[-1]]["reason"])

    def test_auxiliary_invalid_old_history_does_not_discard_valid_recent_candles(self):
        self.daily_path.write_bytes(daily("2020-01-02", 1000, low=2000) + self.daily_path.read_bytes())
        value = self.provider.stock("600900", adjustment="none", period="day", history_days=2)
        self.assertEqual(len(value["bars"]), 2)
        self.assertIsNone(value["signalContext"]["priorFiveReturns"][self.dates[-1]]["returnPct"])
        self.assertIn("无效价格", value["signalContext"]["priorFiveReturns"][self.dates[-1]]["reason"])

    def test_forward_returns_use_common_trading_dates_without_shifting_suspended_endpoints(self):
        calendar = sorted([*self.dates, "2026-01-07"])
        (self.daily_path.parent / "sh000001.day").write_bytes(b"".join(daily(day, 300000) for day in calendar))
        value = self.provider.stock("600900", adjustment="none", period="day")
        forward = value["signalContext"]["forwardReturns"]
        first = forward["2026-01-05"]
        self.assertEqual(first["1"]["targetDate"], "2026-01-06")
        self.assertAlmostEqual(first["1"]["returnPct"], (1700 / 1600 - 1) * 100)
        self.assertEqual(first["3"]["targetDate"], "2026-01-08")
        self.assertAlmostEqual(first["3"]["returnPct"], (1800 / 1600 - 1) * 100)
        suspended = forward["2026-01-06"]["1"]
        self.assertEqual(suspended["targetDate"], "2026-01-07")
        self.assertIsNone(suspended["returnPct"])
        self.assertIn("不顺延", suspended["reason"])
        self.assertIsNone(first["5"]["returnPct"])
        self.assertIn("未到期", first["5"]["reason"])

    def test_all_five_forward_horizons_use_adjusted_endpoint_ratios_and_full_daily_history(self):
        calendar = [(dt.date(2025, 12, 1) + dt.timedelta(days=i)).isoformat() for i in range(40)
                    if (dt.date(2025, 12, 1) + dt.timedelta(days=i)).weekday() < 5]
        (self.daily_path.parent / "sh000001.day").write_bytes(b"".join(daily(day, 300000) for day in calendar))
        rows = [{"date": day, "close": 1000 + i * 25} for i, day in enumerate(calendar)]
        factors = {day: 1 if i < 3 else 2 for i, day in enumerate(calendar)}
        value = self.provider._signal_context(self.stock, [[calendar[1], "15:00"]], 2026, "qfq", daily=rows, factors=factors)
        for days in (1, 3, 5, 10, 20):
            item = value["forwardReturns"][calendar[1]][str(days)]
            self.assertEqual(item["targetDate"], calendar[1 + days])
            expected = ((1000 + (1 + days) * 25) * factors[calendar[1 + days]] / 1025 - 1) * 100
            self.assertAlmostEqual(item["returnPct"], expected)
            self.assertIsNone(item["reason"])
        factors.pop(calendar[4])
        with patch.object(self.provider, "factors", side_effect=DataError("因子不足")):
            missing = self.provider._signal_context(self.stock, [[calendar[1], "15:00"]], 2026, "qfq", daily=rows, factors=factors)
        self.assertIsNone(missing["forwardReturns"][calendar[1]]["3"]["returnPct"])
        self.assertIn("复权因子缺失", missing["forwardReturns"][calendar[1]]["3"]["reason"])
