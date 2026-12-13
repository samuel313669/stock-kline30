import _bootstrap  # noqa: F401
import datetime as dt
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

from market_data import DataError, MarketData, TZ, read_minute_bars
from test_board_indices import daily
from test_market_data import minute


class ChartPeriodTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.provider = MarketData(home=self.home)
        self.stock = dict(key="600900", code="600900.SH", exchange="sh", name="测试股")
        self.provider.catalog = lambda: {"stocks": [self.stock]}
        self.minute_path = self.home / "vipdoc/sh/fzline/sh600900.lc5"
        self.daily_path = self.home / "vipdoc/sh/lday/sh600900.day"
        self.minute_path.parent.mkdir(parents=True)
        self.daily_path.parent.mkdir(parents=True)
        self.day = dt.date(2026, 1, 5)
        clock = patch("market_data.now", return_value=dt.datetime(2026, 2, 3, 16, tzinfo=TZ))
        clock.start(); self.addCleanup(clock.stop)

    def minutes(self, missing=None):
        times = [*range(575, 691, 5), *range(785, 901, 5)]
        self.minute_path.write_bytes(b"".join(minute(self.day, time, (10 + i, 12 + i, 9 + i, 11 + i), 100 + i)
                                               for i, time in enumerate(times) if time != missing))

    def days(self):
        self.daily_path.write_bytes(daily("2025-12-31", 2000, high=2200, low=1800, opening=1900)
                                    + daily("2026-01-05", 1000, high=1200, low=800, opening=900)
                                    + daily("2026-01-06", 1100, high=1300, low=900, opening=1000)
                                    + daily("2026-01-09", 1200, high=1400, low=1000, opening=1100)
                                    + daily("2026-01-12", 1300) + daily("2026-01-30", 1400)
                                    + daily("2026-02-02", 1500))

    def test_minute_periods_aggregate_ohlcv_and_preserve_lunch_boundary(self):
        self.minutes()
        expected = {5: 48, 15: 16, 30: 8, 60: 4, 120: 2}
        for period, count in expected.items():
            with self.subTest(period=period):
                data = self.provider.stock("600900", adjustment="none", period=str(period))
                self.assertEqual(len(data["bars"]), count)
                self.assertEqual(data["meta"]["period"], str(period))
                first = data["bars"][0]
                size = period // 5
                self.assertEqual(first[2:6], [10, 11 + size, 9, 10 + size])
                self.assertEqual(first[6], sum(100 + i for i in range(size)))
                self.assertEqual(first[7], size * 1000)
                self.assertEqual(data["meta"]["amountUnit"], "元")
                self.assertEqual(data["bars"][count // 2 - 1][1], "11:30")
                self.assertEqual(data["bars"][-1][1], "15:00")

    def test_missing_or_unfinished_minute_intervals_are_not_fabricated(self):
        self.minutes(missing=580)
        for period in (5, 15, 30, 60, 120):
            bars, incomplete = read_minute_bars(self.minute_path, 2026, minutes=period)
            self.assertFalse(any(bar[1] == "09:40" for bar in bars))
            self.assertEqual(len(bars), 240 // period - 1)
            self.assertEqual(incomplete, 0 if period == 5 else 1)
        self.minutes()
        as_of = dt.datetime(2026, 1, 5, 9, 47, tzinfo=TZ)
        bars, _ = read_minute_bars(self.minute_path, 2026, as_of, minutes=15)
        self.assertEqual([bar[1] for bar in bars], ["09:45"])
        self.assertEqual(read_minute_bars(self.minute_path, 2026, as_of, minutes=30)[0], [])

    def test_day_week_month_use_daily_files_and_calendar_groups(self):
        self.days()
        day = self.provider.stock("600900", adjustment="none", period="day")
        week = self.provider.stock("600900", adjustment="none", period="week")
        month = self.provider.stock("600900", adjustment="none", period="month")
        self.assertEqual(len(day["bars"]), 7)
        self.assertEqual(week["bars"][1], ["2026-01-09", "15:00", 9, 14, 8, 12, 300, 3000])
        self.assertEqual(week["periodStarts"]["2026-01-09"], "2026-01-05")
        self.assertEqual([bar[0] for bar in month["bars"]], ["2025-12-31", "2026-01-30", "2026-02-02"])
        self.assertEqual(month["bars"][1][2:7], [9, 15, 8, 14, 500])
        self.assertEqual(month["bars"][1][7], 5000)
        self.assertEqual(month["dailyBars"], day["bars"])
        self.assertEqual(day["previousCloses"]["2026-01-05"], {"date": "2025-12-31", "close": 20, "open": 19, "high": 22, "low": 18})

    def test_adjust_daily_prices_before_week_aggregation_with_matching_prior_baselines(self):
        self.days()
        factors = {"2025-12-31": 1, "2026-01-05": 1, "2026-01-06": 2, "2026-01-09": 2,
                   "2026-01-12": 2, "2026-01-30": 2, "2026-02-02": 2}
        with patch.object(self.provider, "factors", return_value=(factors, {})):
            week = self.provider.stock("600900", period="week")
            hfq = self.provider.stock("600900", adjustment="hfq", period="day")
        self.assertEqual(week["bars"][1][2:7], [4.5, 14, 4, 12, 300])
        self.assertEqual(week["previousCloses"]["2026-01-05"]["high"], 11)
        self.assertEqual(hfq["bars"][2][2:6], [20, 26, 18, 22])
        self.assertEqual(hfq["bars"][2][7], 1000)
        self.assertEqual(week["bars"][1][7], 3000)
        self.assertEqual(week["meta"]["factorAnchorDate"], "2026-02-02")

    def test_daily_period_excludes_unfinished_today_and_includes_partial_week(self):
        self.days()
        with patch("market_data.now", return_value=dt.datetime(2026, 2, 2, 14, 59, tzinfo=TZ)):
            month = self.provider.stock("600900", adjustment="none", period="month")
        self.assertEqual([bar[0] for bar in month["bars"]], ["2025-12-31", "2026-01-30"])
        self.assertNotIn("2026-02-02", {bar[0] for bar in month["dailyBars"]})
        week = self.provider.stock("600900", adjustment="none", period="week")
        self.assertEqual(week["bars"][-1][0], "2026-02-02")
        self.assertIn("当前周期", week["meta"]["periodNotice"])

    def test_daily_amount_keeps_decimals_zero_and_missing_without_substituting_close_times_volume(self):
        for invalid in (float("nan"), float("inf"), -1):
            with self.subTest(amount=invalid):
                self.daily_path.write_bytes(daily("2026-01-05", 1000, amount=1234.25)
                                            + daily("2026-01-06", 1100, amount=0)
                                            + daily("2026-01-09", 1200, amount=invalid))
                day = self.provider.stock("600900", adjustment="none", period="day")
                self.assertEqual([bar[7] for bar in day["bars"]], [1234.25, 0, None])
                for period in ("week", "month"):
                    result = self.provider.stock("600900", adjustment="none", period=period)
                    self.assertIsNone(result["bars"][0][7])
                    self.assertEqual(result["bars"][0][6], 300)

    def test_missing_invalid_daily_data_and_periods_are_explicit(self):
        self.assertEqual(self.provider.stock("600900", adjustment="none", period="day")["bars"], [])
        for period in ("0", "10", "unknown"):
            with self.assertRaisesRegex(DataError, "周期"):
                self.provider.stock("600900", adjustment="none", period=period)
        self.daily_path.write_bytes(daily("2026-01-05", 1000, low=1500))
        with self.assertRaisesRegex(DataError, "个股日线含无效价格"):
            self.provider.stock("600900", adjustment="none", period="month")

    def history(self):
        days = [dt.date(2023, 1, 1) + dt.timedelta(days=i) for i in range(1130)]
        days = [day.isoformat() for day in days if day.weekday() < 5 and day <= dt.date(2026, 2, 3)]
        self.daily_path.write_bytes(b"".join(daily(day, 1000 + i) for i, day in enumerate(days)))
        return days

    def test_daily_loads_latest_480_observed_days_across_years_with_prior_baseline(self):
        days = self.history()
        result = self.provider.stock("600900", adjustment="none", period="day")
        self.assertEqual([bar[0] for bar in result["bars"]], days[-480:])
        self.assertEqual(result["dailyBars"], result["bars"])
        self.assertEqual(result["meta"]["historyDays"], 480)
        self.assertEqual(result["meta"]["loadedDays"], 480)
        self.assertEqual(result["previousCloses"][days[-480]]["date"], days[-481])
        self.assertFalse(result["bars"][0][0].startswith("2026-"))
        week = self.provider.stock("600900", adjustment="none", period="week")
        self.assertEqual(week["periodStarts"][week["bars"][0][0]], days[0])
        self.assertTrue(week["bars"][0][0].startswith("2023-"))
        returns = self.provider.daily_returns("600900", adjustment="none", history_days=480)
        self.assertEqual([row["date"] for row in returns["rows"]], days[-480:])
        self.assertEqual(returns["rows"][0]["baselineDate"], days[-481])
        self.assertEqual(returns["meta"]["validDays"], 480)

    def test_480_day_history_excludes_unclosed_today_and_costs_have_warmup(self):
        days = self.history()
        with patch("market_data.now", return_value=dt.datetime(2026, 2, 3, 14, 59, tzinfo=TZ)):
            result = self.provider.stock("600900", adjustment="none", period="day")
            costs = self.provider.chip_costs("600900", adjustment="none", lookback=240, anchor_date=days[-2])
        self.assertEqual([bar[0] for bar in result["bars"]], days[-481:-1])
        self.assertEqual([row["date"] for row in costs["rows"]], days[-481:-1])
        self.assertEqual(costs["meta"]["validDays"], 480)
        self.assertIsNotNone(costs["rows"][0]["cost50"])

    def test_480_day_adjustment_requires_historical_factors_and_does_not_pad_short_data(self):
        days = self.history()
        factors = {day: 1 if day < "2025-01-01" else 2 for day in days}
        with patch.object(self.provider, "factors", return_value=(factors, {})) as fetch:
            result = self.provider.stock("600900", period="day")
        self.assertIn(days[-481], fetch.call_args.args[2])
        self.assertEqual(result["bars"][0][5], (1000 + len(days) - 480) / 100 / 2)
        self.days()
        short = self.provider.stock("600900", adjustment="none", period="day")
        self.assertEqual(short["meta"]["loadedDays"], 7)
        self.assertIn("不足480日", short["meta"]["historyNotice"])
        for count in (0, 3841, True, "480"):
            with self.subTest(count=count), self.assertRaises(DataError):
                self.provider.daily_returns("600900", adjustment="none", history_days=count)

    def test_extended_daily_history_and_full_week_month_history_preserve_amounts_and_prior_baselines(self):
        cutoff = dt.date(2026, 2, 3)
        days = [cutoff - dt.timedelta(days=i) for i in reversed(range(6000)) if (cutoff - dt.timedelta(days=i)).weekday() < 5]
        self.daily_path.write_bytes(b"".join(daily(day.isoformat(), 1000 + i, amount=1000 + i) for i, day in enumerate(days)))
        for count in (960, 1920, 3840):
            with self.subTest(history_days=count):
                result = self.provider.stock("600900", adjustment="none", period="day", history_days=count)
                self.assertEqual(len(result["bars"]), count)
                self.assertEqual(result["bars"][0][0], days[-count].isoformat())
                self.assertEqual(result["previousCloses"][result["bars"][0][0]]["date"], days[-count - 1].isoformat())
                self.assertEqual(result["bars"][0][7], 1000 + len(days) - count)
                self.assertEqual(result["meta"]["historyDays"], count)
                returns = self.provider.daily_returns("600900", adjustment="none", history_days=count)
                self.assertEqual(len(returns["rows"]), count)
                self.assertEqual(returns["rows"][0]["baselineDate"], days[-count - 1].isoformat())
        for period in ("week", "month"):
            result = self.provider.stock("600900", adjustment="none", period=period)
            self.assertEqual(len(result["dailyBars"]), len(days))
            self.assertEqual(result["meta"]["loadedDays"], len(days))
            self.assertEqual(result["periodStarts"][result["bars"][0][0]], days[0].isoformat())
            self.assertEqual(sum(bar[6] for bar in result["bars"]), len(days) * 100)
            self.assertEqual(sum(bar[7] for bar in result["bars"]), sum(1000 + i for i in range(len(days))))
            self.assertGreater(len(result["bars"]), 120)
        for value in (0, 3841, True, "960"):
            with self.assertRaisesRegex(DataError, "historyDays"):
                self.provider.stock("600900", adjustment="none", period="day", history_days=value)
        with self.assertRaisesRegex(DataError, "historyDays"):
            self.provider.stock("600900", adjustment="none", period="30", history_days=960)

    def test_daily_history_tail_preserves_unordered_duplicates_and_prior_price_validation(self):
        records = [daily(f"2026-01-{day:02}", 1000 + day) for day in (8, 5, 9, 6, 7)]
        records.append(daily("2026-01-08", 2000))
        rows = self.provider._parse_daily_history(b"".join(records), dt.date(2026, 1, 9), 2)
        self.assertEqual([row['date'] for row in rows], ['2026-01-07', '2026-01-08', '2026-01-09'])
        self.assertEqual(rows[1]['close'], 2000)
        # The record preceding the returned tail is still validated.
        records[3] = daily("2026-01-06", 1000, low=1500)
        with self.assertRaisesRegex(DataError, '无效价格'):
            self.provider._parse_daily_history(b"".join(records), dt.date(2026, 1, 9), 2)

    def test_daily_history_validates_dates_outside_the_tail_and_handles_leap_years(self):
        valid = daily("2026-01-09", 1000)
        for packed_date in (19000229, 20250229, 20260230, 20261301, 20260100, 101, 100000101):
            with self.subTest(date=packed_date), self.assertRaisesRegex(DataError, '无效日期'):
                invalid = struct.pack('<I', packed_date) + valid[4:]
                self.provider._parse_daily_history(invalid + valid, dt.date(2026, 1, 9), 1)
        for date in ('2000-02-29', '2024-02-29'):
            rows = self.provider._parse_daily_history(daily(date, 1000) + valid, dt.date(2026, 1, 9), 1)
            self.assertEqual(rows[0]['date'], date)
        self.assertEqual(self.provider._parse_daily_history(b'', dt.date(2026, 1, 9), 1), [])
        self.assertEqual(self.provider._parse_daily_history(valid, dt.date(2025, 1, 9), 1), [])


if __name__ == "__main__":
    unittest.main()
