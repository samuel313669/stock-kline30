import datetime as dt
import json
from http.server import ThreadingHTTPServer
from pathlib import Path
import tempfile
import threading
import types
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from unittest.mock import Mock

from market_data import DataError, MarketData, TZ
from server import make_handler
from stock_comparison import StockComparison, sample_segments
from test_board_indices import daily
from test_market_data import minute


class StockComparisonTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.provider = MarketData(self.home, self.home / "factors")
        self.stocks = [dict(key=f"60090{i}", code=f"60090{i}.SH", exchange="sh", name=f"股票{i}") for i in range(3)]
        self.provider.catalog = lambda: {"stocks": self.stocks}
        self.clock = lambda: dt.datetime(2026, 4, 8, 16, tzinfo=TZ)
        self.manager = StockComparison(self.provider, self.clock)
        self.timeline = ["2026-01-05 15:00", "2026-01-06 15:00", "2026-01-07 15:00"]
        self.provider.factors = Mock(return_value=({"2026-01-05": 1, "2026-01-06": 2, "2026-01-07": 2}, {"factorCache": True}))
        self.write_days(0, [("2026-01-05", 1000), ("2026-01-06", 500), ("2026-01-07", 1000)])

    def path(self, index, minute_file=False):
        path = self.home / "vipdoc/sh" / ("fzline" if minute_file else "lday") / f"sh60090{index}.{'lc5' if minute_file else 'day'}"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def write_days(self, index, rows):
        self.path(index).write_bytes(b"".join(daily(day, close) for day, close in rows))

    def query(self, **changes):
        return self.manager.query({"codes": ["600900"], "period": "day", "adjust": "none", "timeline": self.timeline, **changes})

    def recent(self, **changes):
        return self.manager.recent({"codes": ["600900"], "reference": "600900", "days": 2, "adjust": "none", **changes})

    def test_recent_returns_use_the_prior_close_and_shared_trading_days(self):
        result = self.recent()
        self.assertEqual((result["start"], result["end"]), ("2026-01-05", "2026-01-07"))
        self.assertEqual(result["rows"][0]["returnPct"], 0)
        self.assertEqual(self.recent(days=1)["rows"][0]["returnPct"], 100)
        for mode in ("qfq", "hfq"):
            self.assertEqual(self.recent(adjust=mode)["rows"][0]["returnPct"], 100)
        self.assertEqual(self.provider.factors.call_args.args[2], {"2026-01-05", "2026-01-07"})

    def test_recent_missing_endpoints_and_short_history_are_not_zero_returns(self):
        self.write_days(1, [("2026-01-06", 1000), ("2026-01-07", 2000)])
        self.write_days(2, [("2026-01-05", 1000), ("2026-01-06", 2000)])
        result = self.recent(codes=[stock["key"] for stock in self.stocks])
        self.assertEqual(result["rows"][0]["returnPct"], 0)
        for row in result["rows"][1:]:
            self.assertIsNone(row["returnPct"])
            self.assertIn("统一基准", row["reason"])
        self.assertIsNone(self.recent(days=3)["rows"][0]["returnPct"])
        self.assertIn("前一交易日", self.recent(days=3)["rows"][0]["reason"])

    def test_recent_factor_failure_never_falls_back_to_unadjusted_prices(self):
        for factors in ({}, {"2026-01-05": 1}, {"2026-01-05": 0, "2026-01-07": 2}):
            self.provider.factors.return_value = (factors, {})
            result = self.recent(adjust="qfq")
            self.assertIsNone(result["rows"][0]["returnPct"])
            self.assertIn("复权因子", result["rows"][0]["reason"])

    def test_recent_excludes_unclosed_days_and_observes_file_updates(self):
        self.manager.clock = lambda: dt.datetime(2026, 1, 7, 14, tzinfo=TZ)
        self.assertEqual(self.recent(days=1)["end"], "2026-01-06")
        self.manager.clock = self.clock
        self.write_days(0, [("2026-01-05", 1000), ("2026-01-06", 500), ("2026-01-07", 1100)])
        self.assertAlmostEqual(self.recent()["rows"][0]["returnPct"], 10)

    def test_recent_uses_the_market_calendar_without_replacing_missing_stock_prices(self):
        index = self.home / "vipdoc/sh/lday/sh000001.day"
        index.write_bytes(b"".join(daily(day, 1000) for day in ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08"]))
        result = self.recent(days=1)
        self.assertEqual(result["calendar"], "上证指数")
        self.assertEqual(result["end"], "2026-01-08")
        self.assertIsNone(result["rows"][0]["returnPct"])

    def test_recent_rejects_invalid_sort_requests(self):
        for change in ({"days": True}, {"days": 0}, {"days": 3841}, {"days": 1.5}, {"reference": "999999"}, {"codes": []}, {"codes": ["600900", "600900"]}, {"adjust": []}, {"refresh": 1}):
            with self.subTest(change=change), self.assertRaises(DataError):
                self.recent(**change)

    def test_adjusted_close_ratios_use_common_base_and_do_not_round_prices(self):
        original = self.path(0).read_bytes()
        raw = self.query()["series"][0]
        self.assertEqual(raw["segments"], [[[0, 0.0], [1, -50.0], [2, 0.0]]])
        for mode in ("qfq", "hfq"):
            row = self.query(adjust=mode)["series"][0]
            self.assertEqual(row["segments"], [[[0, 0.0], [1, 0.0], [2, 100.0]]])
            self.assertEqual(row["lastAt"], self.timeline[-1])
        self.assertEqual(self.path(0).read_bytes(), original)
        self.assertEqual(self.provider.factors.call_args.args[2], {point[:10] for point in self.timeline})

    def test_missing_base_excluded_and_later_gaps_split_curves(self):
        self.write_days(0, [("2026-01-05", 1000), ("2026-01-07", 1100)])
        self.write_days(1, [("2026-01-06", 2000)])
        result = self.query(codes=[row["key"] for row in self.stocks])
        self.assertEqual(result["processed"], 3)
        self.assertEqual(result["series"][0]["count"], 2)
        self.assertEqual(result["series"][0]["missing"], 1)
        self.assertEqual([segment[0][0] for segment in result["series"][0]["segments"]], [0, 2])
        self.assertIn("缺少统一起点", result["issues"][0]["reason"])
        self.assertIn("缺少本地日线", result["issues"][1]["reason"])

    def test_factor_failure_does_not_substitute_unadjusted_prices(self):
        self.provider.factors.side_effect = DataError("Tushare 缺少复权因子。")
        result = self.query(adjust="qfq", refresh=True)
        self.assertEqual(result["series"], [])
        self.assertIn("复权因子", result["issues"][0]["reason"])
        self.assertTrue(self.provider.factors.call_args.args[3])

    def test_empty_incomplete_or_invalid_factor_results_never_become_raw_returns(self):
        for factors in ({}, {"2026-01-05": 1}, {"2026-01-05": 0, "2026-01-06": 2, "2026-01-07": 2}):
            with self.subTest(factors=factors):
                self.provider.factors.return_value = (factors, {})
                result = self.query(adjust="qfq")
                self.assertEqual(result["series"], [])
                self.assertIn("复权因子未完整覆盖", result["issues"][0]["reason"])

    def test_daily_cross_year_and_week_month_exact_close_dates(self):
        self.write_days(0, [("2025-12-31", 1000), ("2026-01-09", 1200), ("2026-01-12", 1800), ("2026-01-30", 1500)])
        for period, timeline in (("day", ["2025-12-31 15:00", "2026-01-09 15:00"]),
                                 ("week", ["2025-12-31 15:00", "2026-01-09 15:00"]),
                                 ("month", ["2025-12-31 15:00", "2026-01-30 15:00"])):
            with self.subTest(period=period):
                row = self.query(period=period, timeline=timeline)["series"][0]
                self.assertAlmostEqual(row["lastPct"], 50 if period == "month" else 20)
        # Trading later in the same week is never used as the reference close.
        result = self.query(period="week", timeline=["2026-01-08 15:00", "2026-01-16 15:00"])
        self.assertEqual(result["series"], [])
        self.assertIn("2026-01-08", result["issues"][0]["reason"])

    def test_all_minute_periods_reuse_complete_session_aggregation(self):
        day = dt.date(2026, 1, 5)
        times = [*range(575, 691, 5), *range(785, 901, 5)]
        self.path(0, True).write_bytes(b"".join(minute(day, time, (10 + i, 12 + i, 9 + i, 11 + i)) for i, time in enumerate(times)))
        for period in (5, 15, 30, 60, 120):
            with self.subTest(period=period):
                end = 570 + period
                timeline = [f"2026-01-05 {end // 60:02}:{end % 60:02}", "2026-01-05 15:00"]
                row = self.query(period=str(period), timeline=timeline)["series"][0]
                self.assertAlmostEqual(row["lastPct"], (58 / (10 + period // 5) - 1) * 100)
        self.path(0, True).write_bytes(b"".join(minute(day, time) for time in times if time != 580))
        result = self.query(period="30", timeline=["2026-01-05 10:00", "2026-01-05 15:00"])
        self.assertEqual(result["series"], [])

    def test_changed_file_is_read_again_on_refresh(self):
        self.assertEqual(self.query()["series"][0]["lastPct"], 0)
        self.write_days(0, [("2026-01-05", 1000), ("2026-01-06", 1000), ("2026-01-07", 2000)])
        self.assertEqual(self.query(refresh=True)["series"][0]["lastPct"], 100)

    def test_invalid_parameters_and_unclosed_timestamps_rejected(self):
        for values in ({"codes": []}, {"codes": ["600900"] * 9}, {"codes": ["000000"]}, {"codes": [None]},
                       {"period": "bad"}, {"adjust": "bad"}, {"maxPoints": True}, {"maxPoints": -1}, {"refresh": 1},
                       {"timeline": []}, {"timeline": self.timeline[::-1]}, {"timeline": [self.timeline[0]] * 2},
                       {"timeline": ["2026-04-09 15:00"]}, {"timeline": ["2026-01-05 14:01"]},
                       {"period": "week", "timeline": self.timeline}):
            with self.subTest(values=values), self.assertRaises(DataError):
                self.query(**values)
        self.manager.clock = lambda: dt.datetime(2026, 1, 5, 14, tzinfo=TZ)
        with self.assertRaises(DataError):
            self.query(timeline=["2026-01-05 15:00"])

    def test_sampling_keeps_peaks_endpoints_and_disconnected_segments(self):
        rows = [[i, 0.] for i in range(6000)]
        rows[501][1] = -45; rows[502][1] = 100
        segments = [rows[:2000], rows[2001:]]
        sampled = sample_segments(segments, 800)
        self.assertLess(sum(map(len, sampled)), 1000)
        self.assertEqual(len(sampled), 2)
        for before, after in zip(segments, sampled):
            self.assertEqual(after[0], before[0]); self.assertEqual(after[-1], before[-1])
        kept = {point[0]: point[1] for segment in sampled for point in segment}
        self.assertEqual(kept[501], -45); self.assertEqual(kept[502], 100)
        self.assertNotIn(2000, kept)
        self.assertEqual(sample_segments(segments, 0), segments)

    def test_http_route_and_static_asset(self):
        handler = make_handler(self.provider, types.SimpleNamespace(clock=self.clock), periods=object(), indicators=object())
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        self.addCleanup(server.server_close); self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"
        payload = {"codes": ["600900"], "period": "day", "adjust": "none", "timeline": self.timeline}
        def post(value, route="query"):
            return urlopen(Request(base + "/api/stock-comparison/" + route, data=json.dumps(value).encode(), headers={"Content-Type": "application/json"}))
        with post(payload) as response:
            self.assertEqual(json.load(response)["series"][0]["key"], "600900")
        with urlopen(base + "/stock-comparison.js") as response:
            self.assertIn(b"createStockComparison", response.read())
        with self.assertRaises(HTTPError) as error:
            post({**payload, "codes": []})
        self.assertEqual(error.exception.code, 422)
        with post({"codes": ["600900"], "reference": "600900", "days": 2, "adjust": "none"}, "recent") as response:
            self.assertEqual(json.load(response)["rows"][0]["returnPct"], 0)


if __name__ == "__main__":
    unittest.main()
