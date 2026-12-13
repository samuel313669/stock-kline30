import _bootstrap  # noqa: F401
import datetime as dt
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from market_data import MarketData, DataError, TZ
from test_board_indices import daily
from test_market_data import minute


class PreviousCloseTests(unittest.TestCase):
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
        self.days = ["2026-01-05", "2026-01-06", "2026-01-07"]
        prices = [(11, 12, 9, 10.2), (9, 10, 8, 9.2), (9.5, 10, 8, 9.2)]
        self.minute_path.write_bytes(b"".join(minute(dt.date.fromisoformat(day), m, price)
            for day, price in zip(self.days, prices) for m in range(575, 601, 5)))
        self.daily_path.write_bytes(daily("2025-12-31", 2000) + daily(self.days[0], 1020)
                                    + daily(self.days[1], 920) + daily(self.days[2], 920))
        clock = patch("market_data.now", return_value=dt.datetime(2026, 1, 7, 16, tzinfo=TZ))
        clock.start(); self.addCleanup(clock.stop)

    def test_previous_close_uses_daily_year_boundary_and_matching_adjustment(self):
        factors = {"2025-12-31": 1, **{day: 2 for day in self.days}}
        with patch.object(self.provider, "factors", return_value=(factors, {})) as fetch:
            qfq = self.provider.stock("600900")
            hfq = self.provider.stock("600900", adjustment="hfq")
        self.assertIn("2025-12-31", fetch.call_args.args[2])
        self.assertEqual(qfq["previousCloses"][self.days[0]], {"date": "2025-12-31", "close": 10, "open": 10, "high": 10.5, "low": 9.5})
        self.assertEqual([qfq["previousCloses"][day]["close"] for day in self.days], [10, 10.2, 9.2])
        self.assertEqual([hfq["previousCloses"][day]["close"] for day in self.days], [20, 20.4, 18.4])
        # A falling candle above yesterday is red; a rising candle below is green.
        self.assertGreater(qfq["bars"][0][2], qfq["bars"][0][5])
        self.assertGreater(qfq["bars"][0][5], qfq["previousCloses"][self.days[0]]["close"])
        self.assertLess(qfq["bars"][1][2], qfq["bars"][1][5])
        self.assertLess(qfq["bars"][1][5], qfq["previousCloses"][self.days[1]]["close"])
        self.assertEqual(self.provider.stock("600900", adjustment="none")["previousCloses"][self.days[0]]["close"], 20)

    def test_only_complete_closing_candle_can_replace_missing_daily_file(self):
        self.daily_path.unlink()
        original = self.minute_path.read_bytes()
        self.minute_path.write_bytes(original + b"".join(minute(dt.date(2026, 1, 5), m, (10, 12, 9, 11)) for m in range(875, 901, 5)))
        result = self.provider.stock("600900", adjustment="none")
        self.assertIsNone(result["previousCloses"][self.days[0]]["close"])
        self.assertEqual(result["previousCloses"][self.days[1]], {"date": self.days[0], "close": 11, "open": None, "high": None, "low": None})
        self.assertIsNone(result["previousCloses"][self.days[2]]["close"])

    def test_missing_prior_factor_does_not_mix_raw_price_with_adjusted_candles(self):
        def factors(code, year, dates, refresh=False):
            if "2025-12-31" in dates: raise DataError("prior factor unavailable")
            return {day: 2 for day in self.days}, {}
        with patch.object(self.provider, "factors", side_effect=factors):
            result = self.provider.stock("600900")
        self.assertIsNone(result["previousCloses"][self.days[0]]["close"])
        for field in ("open", "high", "low"):
            self.assertIsNone(result["previousCloses"][self.days[0]][field])
        self.assertEqual(result["previousCloses"][self.days[1]]["close"], 10.2)
