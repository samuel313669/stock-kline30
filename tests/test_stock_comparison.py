import _bootstrap  # noqa: F401
import datetime as dt
import json
import math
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
from stock_comparison import StockComparison, build_curve, sample_segments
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

    def write_indices(self, rows):
        config = self.home / "T0002/hq_cache/tdxzs3.cfg"
        config.parent.mkdir(parents=True, exist_ok=True)
        config.write_bytes("煤炭|881001|12|1\n人工智能|880501|4|1\n".encode("gbk"))
        for code in ("881001", "880501"):
            path = self.home / "vipdoc/sh/lday" / f"sh{code}.day"
            path.write_bytes(b"".join(daily(day, close) for day, close in rows))
        return ["index-sh-881001", "index-sh-880501"]

    def test_mixed_curves_keep_indices_raw_and_stock_factors_independent(self):
        keys = self.write_indices([("2026-01-05", 10000), ("2026-01-06", 11000), ("2026-01-07", 12000)])
        for mode in ("none", "qfq", "hfq"):
            self.provider.factors.reset_mock()
            result = self.query(codes=["600900", *keys], adjust=mode)
            self.assertEqual([row["key"] for row in result["series"]], ["600900", *keys])
            self.assertEqual(result["series"][0]["lastPct"], 0 if mode == "none" else 100)
            for key, row in zip(keys, result["series"][1:]):
                self.assertAlmostEqual(row["lastPct"], 20)
                self.assertAlmostEqual(row["drawMetrics"]["maxAbsPct"], 20)
                self.assertAlmostEqual(row["drawMetrics"]["rangePct"], 20)
                self.assertAlmostEqual(row["drawMetrics"]["returnStdPct"], (10 - (12000 / 11000 - 1) * 100) / 2)
                self.assertEqual(row["meta"]["adjustmentKey"], "none")
                self.assertEqual(row["meta"]["instrumentType"], "concept-index" if "880501" in key else "industry-index")
            self.assertEqual(self.provider.factors.call_count, mode != "none")
            if mode != "none": self.assertEqual(self.provider.factors.call_args.args[0], "600900.SH")
            self.provider.factors.reset_mock()
            recent = self.recent(codes=["600900", *keys], adjust=mode)
            self.assertEqual(recent["rows"][0]["returnPct"], 0 if mode == "none" else 100)
            for row in recent["rows"][1:]: self.assertAlmostEqual(row["returnPct"], 20)
            self.assertEqual(self.provider.factors.call_count, mode != "none")
        self.provider.factors.side_effect = DataError("股票因子不可用")
        result = self.query(codes=["600900", *keys], adjust="qfq")
        self.assertEqual([row["key"] for row in result["series"]], keys)
        self.assertEqual(result["issues"][0]["key"], "600900")

    def test_market_indices_compare_raw_points_and_recent_returns_alongside_stocks(self):
        directory = self.home / 'T0002/hq_cache'
        directory.mkdir(parents=True)
        blob = bytearray(50)
        for code, name in [('000001', '上证指数'), ('880008', '全Ａ等权'), ('880009', '全Ａ中位')]:
            record = bytearray(360)
            record[:6] = code.encode('ascii')
            encoded = name.encode('gbk')
            record[31:31 + len(encoded)] = encoded
            blob.extend(record)
            (self.home / 'vipdoc/sh/lday' / ('sh' + code + '.day')).write_bytes(
                b''.join(daily(day, close) for day, close in [('2026-01-05', 10000), ('2026-01-06', 11000), ('2026-01-07', 12000)]))
        (directory / 'shs.tnf').write_bytes(blob)
        keys = ['index-sh-000001', 'index-sh-880008', 'index-sh-880009']
        for mode in ('none', 'qfq', 'hfq'):
            self.provider.factors.reset_mock()
            data = self.query(codes=['600900', *keys], adjust=mode)
            self.assertEqual(data['issues'], [])
            for row in data['series'][1:]:
                self.assertAlmostEqual(row['lastPct'], 20)
                self.assertEqual(row['meta']['instrumentType'], 'market-index')
                self.assertEqual(row['meta']['adjustmentKey'], 'none')
            self.assertEqual(self.provider.factors.call_count, int(mode != 'none'))
            self.provider.factors.reset_mock()
            recent = self.recent(codes=keys, reference=keys[0], days=1, adjust=mode)
            for row in recent['rows']:
                self.assertAlmostEqual(row['returnPct'], (12000 / 11000 - 1) * 100)
            self.provider.factors.assert_not_called()

    def test_index_recent_ranges_use_shared_dates_raw_ratios_and_index_reference_fallback(self):
        dates, prices = self.range_history(21)
        keys = self.write_indices(list(zip(dates, prices)))
        (self.home / "vipdoc/sh/lday/sh000001.day").unlink()
        self.provider.factors.side_effect = AssertionError("indices must not request factors")
        data = self.recent(codes=keys, reference=keys[1], adjust="qfq", days=6, includeRanges=True, endDate=dates[20])
        self.assertEqual(data["calendar"], "人工智能")
        pairs = {"recent3": (17, 20), "recent6": (14, 20), "recent10": (10, 20), "recent20": (0, 20), "days6to10": (10, 15), "days11to20": (0, 10)}
        for row in data["rows"]:
            for name, (before, after) in pairs.items():
                self.assertAlmostEqual(row["ranges"][name]["returnPct"], (prices[after] / prices[before] - 1) * 100)
        self.provider.factors.assert_not_called()

    def test_index_periods_missing_bars_and_file_updates_remain_explicit(self):
        dates = ["2026-01-05", "2026-01-12", "2026-02-02"]
        keys = self.write_indices(list(zip(dates, [10000, 11000, 12000])))
        self.provider.factors.side_effect = AssertionError("indices must not request factors")
        for period, timeline in (("day", dates), ("week", dates), ("month", [dates[0], dates[-1]])):
            result = self.query(codes=keys, period=period, timeline=[day + " 15:00" for day in timeline], adjust="hfq")
            self.assertEqual(len(result["series"]), 2)
            self.assertAlmostEqual(result["series"][0]["lastPct"], 20)
        path = self.home / "vipdoc/sh/lday/sh881001.day"
        path.write_bytes(daily(dates[0], 10000) + daily(dates[-1], 13000))
        result = self.query(codes=keys, timeline=[day + " 15:00" for day in dates], refresh=True)
        self.assertEqual(result["series"][0]["missing"], 1)
        self.assertEqual(len(result["series"][0]["segments"]), 2)
        self.assertAlmostEqual(result["series"][0]["lastPct"], 30)
        path.unlink()
        result = self.query(codes=keys, timeline=[day + " 15:00" for day in dates])
        self.assertEqual(result["series"][0]["key"], keys[1])
        self.assertIn("缺少本地", result["issues"][0]["reason"])
        for period in ("5", "15", "30", "60", "120"):
            result = self.query(codes=keys, period=period, timeline=["2026-01-05 15:00"])
            self.assertEqual(result["series"], [])
            self.assertTrue(all("5分钟" in row["reason"] for row in result["issues"]))

    def test_index_catalog_updates_and_invalid_identifiers_are_checked(self):
        keys = self.write_indices([("2026-01-05", 10000), ("2026-01-07", 12000)])
        self.assertEqual(len(self.query(codes=keys)["series"]), 2)
        config = self.home / "T0002/hq_cache/tdxzs3.cfg"
        config.write_bytes("煤炭|881001|12|1\n".encode("gbk"))
        for codes in ([keys[1]], [keys[0], keys[0]], ["sh:881001"], ["index-sh-../../x"], ["index-sh-000001"]):
            with self.subTest(codes=codes), self.assertRaises(DataError): self.query(codes=codes)

    def test_index_comparison_minutes_use_complete_sessions_without_factors(self):
        keys = self.write_indices([("2026-01-05", 10000)])
        for code in ("881001", "880501"):
            path = self.home / "vipdoc/sh/fzline" / f"sh{code}.lc5"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"".join(minute(dt.date(2026, 1, 5), time, (10 + i, 12 + i, 9 + i, 11 + i))
                                      for i, time in enumerate([*range(575, 691, 5), *range(785, 901, 5)])))
        self.provider.factors.side_effect = AssertionError("indices must not request factors")
        for period in (5, 15, 30, 60, 120):
            end = 570 + period
            result = self.query(codes=keys, period=str(period), adjust="qfq",
                                timeline=[f"2026-01-05 {end // 60:02}:{end % 60:02}", "2026-01-05 15:00"])
            self.assertEqual(len(result["series"]), 2)
            self.assertAlmostEqual(result["series"][0]["lastPct"], (58 / (10 + period // 5) - 1) * 100)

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

    def range_history(self, count=24):
        dates, day = [], dt.date(2025, 12, 15)
        while len(dates) < count:
            if day.weekday() < 5:
                dates.append(day.isoformat())
            day += dt.timedelta(days=1)
        prices = [1000 + i * i * 7 for i in range(count)]
        self.write_days(0, list(zip(dates, prices)))
        (self.home / "vipdoc/sh/lday/sh000001.day").write_bytes(b"".join(daily(day, 1000) for day in dates))
        return dates, prices

    def test_six_ranges_share_historical_cutoff_and_exact_adjusted_endpoint_ratios(self):
        dates, prices = self.range_history()
        factors = {day: 1 + i * .03 for i, day in enumerate(dates)}
        self.provider.factors.return_value = (factors, {"factorCache": True})
        pairs = {"recent3": (17, 20), "recent6": (14, 20), "recent10": (10, 20), "recent20": (0, 20),
                 "days6to10": (10, 15), "days11to20": (0, 10)}
        for mode in ("none", "qfq", "hfq"):
            self.provider.factors.reset_mock()
            data = self.recent(days=3, adjust=mode, endDate=dates[20], includeRanges=True)
            self.assertEqual(data["end"], dates[20])
            self.assertEqual(data["calendar"], "上证指数")
            for name, (before, after) in pairs.items():
                self.assertEqual((data["ranges"][name]["start"], data["ranges"][name]["end"]), (dates[before], dates[after]))
                ratio = prices[after] / prices[before]
                if mode != "none": ratio *= factors[dates[after]] / factors[dates[before]]
                self.assertAlmostEqual(data["rows"][0]["ranges"][name]["returnPct"], (ratio - 1) * 100)
            self.assertEqual(self.provider.factors.call_count, mode != "none")
        self.assertNotIn("ranges", self.recent())

    def test_range_history_shortage_does_not_discard_available_shorter_ranges(self):
        dates, _ = self.range_history(11)
        data = self.recent(days=30, includeRanges=True, endDate=dates[-1])
        row = data["rows"][0]
        self.assertIsNone(row["returnPct"])
        for name in ("recent3", "recent6", "recent10", "days6to10"):
            self.assertIsNotNone(row["ranges"][name]["returnPct"])
        for name in ("recent20", "days11to20"):
            self.assertIsNone(row["ranges"][name]["returnPct"])
            self.assertIn("收盘基准", row["ranges"][name]["reason"])

    def test_recent_three_and_six_days_require_their_own_prior_close(self):
        for count in (3, 4, 6, 7):
            dates, prices = self.range_history(count)
            data = self.recent(includeRanges=True, endDate=dates[-1])
            for days in (3, 6):
                name = f"recent{days}"
                with self.subTest(count=count, days=days):
                    value = data["rows"][0]["ranges"][name]["returnPct"]
                    if count > days:
                        self.assertEqual(data["ranges"][name]["start"], dates[-days - 1])
                        self.assertAlmostEqual(value, (prices[-1] / prices[-days - 1] - 1) * 100)
                    else:
                        self.assertIsNone(value)
                        self.assertIsNone(data["ranges"][name]["start"])
                        self.assertIn("收盘基准", data["rows"][0]["ranges"][name]["reason"])

    def test_suspension_or_missing_range_endpoint_only_excludes_dependent_columns(self):
        dates, prices = self.range_history(21)
        self.write_days(1, list(zip(dates[1:], prices[1:])))
        self.write_days(2, list(zip(dates[:-1], prices[:-1])))
        data = self.recent(codes=[stock["key"] for stock in self.stocks], includeRanges=True, endDate=dates[-1])
        old_missing, latest_missing = [row["ranges"] for row in data["rows"][1:]]
        for name in ("recent3", "recent6", "recent10", "days6to10"):
            self.assertIsNotNone(old_missing[name]["returnPct"])
        for name in ("recent20", "days11to20"):
            self.assertIsNone(old_missing[name]["returnPct"])
        for name in ("recent3", "recent6", "recent10", "recent20"):
            self.assertIsNone(latest_missing[name]["returnPct"])
        for name in ("days6to10", "days11to20"):
            self.assertIsNotNone(latest_missing[name]["returnPct"])

    def test_partial_factors_and_failed_union_preserve_independently_covered_ranges(self):
        dates, prices = self.range_history(21)
        factors = {day: 1 for day in dates[1:]}
        for fail_union in (False, True):
            def fetch(code, year, needed, *args, **kwargs):
                if fail_union and dates[0] in needed:
                    raise DataError("旧日期复权因子缺失")
                return factors, {"factorCache": True}
            self.provider.factors.side_effect = fetch
            row = self.recent(days=10, adjust="qfq", includeRanges=True, endDate=dates[-1])["rows"][0]
            self.assertAlmostEqual(row["returnPct"], (prices[20] / prices[10] - 1) * 100)
            for name in ("recent3", "recent6", "days6to10"):
                self.assertIsNotNone(row["ranges"][name]["returnPct"])
            for name in ("recent20", "days11to20"):
                self.assertIsNone(row["ranges"][name]["returnPct"])
                self.assertIn("复权因子", row["ranges"][name]["reason"])

    def test_range_cutoff_excludes_unclosed_or_later_prices_and_observes_updates(self):
        dates, prices = self.range_history(24)
        self.manager.clock = lambda: dt.datetime.fromisoformat(dates[21] + "T14:30:00").replace(tzinfo=TZ)
        data = self.recent(includeRanges=True, endDate=dates[21])
        self.assertEqual(data["ranges"]["recent10"]["end"], dates[20])
        before = data["rows"][0]["ranges"]["recent10"]["returnPct"]
        self.write_days(0, [(day, price * 2 if i == 20 else price) for i, (day, price) in enumerate(zip(dates, prices))])
        after = self.recent(includeRanges=True, endDate=dates[21])["rows"][0]["ranges"]["recent10"]["returnPct"]
        self.assertAlmostEqual(after + 100, (before + 100) * 2)
        # Later invalid prices cannot invalidate the bounded historical calculation.
        self.path(0).write_bytes(b"".join(daily(day, 0, opening=0, high=100, low=0) if i > 20 else daily(day, price)
                                         for i, (day, price) in enumerate(zip(dates, prices))))
        self.assertAlmostEqual(self.recent(includeRanges=True, endDate=dates[20])["rows"][0]["ranges"]["recent10"]["returnPct"], before)

    def test_invalid_range_flags_and_cutoff_dates_are_rejected(self):
        for change in ({"includeRanges": 1}, {"includeRanges": "true"}, {"includeFuture": 1}, {"includeFuture": "true"}, {"endDate": 20260101}, {"endDate": "2026-02-30"},
                       {"endDate": "20260101"}, {"endDate": "2026-01-01 15:00"}, {"endDate": "2026-04-09"}):
            with self.subTest(change=change), self.assertRaises(DataError):
                self.recent(**change)

    def test_forward_ranges_share_trading_dates_and_keep_mixed_index_prices_raw(self):
        dates, prices = self.range_history(45)
        keys = self.write_indices(list(zip(dates, prices)))
        self.write_days(1, [(day, 100000 - price) for day, price in zip(dates, prices)])
        factors = {day: 1 + i * .01 for i, day in enumerate(dates)}
        self.provider.factors.return_value = factors, {"factorCache": True}
        for mode in ("none", "qfq", "hfq"):
            self.provider.factors.reset_mock()
            data = self.recent(codes=["600900", "600901", *keys], days=3, adjust=mode,
                               endDate=dates[20], includeRanges=True, includeFuture=True)
            for distance in (1, 3, 5, 10, 20):
                name = f"future{distance}"
                self.assertEqual(data["forwardRanges"][name], {"days": distance, "start": dates[20], "end": dates[20 + distance]})
                for row in data["rows"]:
                    series = prices if row["key"] != "600901" else [100000 - price for price in prices]
                    ratio = series[20 + distance] / series[20]
                    if mode != "none" and not row["key"].startswith("index-"):
                        ratio *= factors[dates[20 + distance]] / factors[dates[20]]
                    self.assertAlmostEqual(row["forwardRanges"][name]["returnPct"], (ratio - 1) * 100)
                if mode == "none": self.assertLess(data["rows"][1]["forwardRanges"][name]["returnPct"], 0)
            self.assertEqual(self.provider.factors.call_count, 2 if mode != "none" else 0)
        self.assertNotIn("forwardRanges", self.recent())

    def test_forward_missing_prices_or_factors_only_blank_dependent_columns(self):
        dates, prices = self.range_history(45)
        self.write_days(0, [(day, price) for i, (day, price) in enumerate(zip(dates, prices)) if i != 23])
        self.write_days(1, [(day, price) for i, (day, price) in enumerate(zip(dates, prices)) if i != 20])
        factors = {day: 1 for i, day in enumerate(dates) if i != 25}
        def fetch(code, year, needed, *args, **kwargs):
            if dates[25] in needed: raise DataError("未来末点复权因子缺失")
            return factors, {"factorCache": True}
        self.provider.factors.side_effect = fetch
        data = self.recent(codes=["600900", "600901", "600902"], endDate=dates[20], adjust="qfq", includeRanges=True, includeFuture=True)
        row = data["rows"][0]
        self.assertIsNotNone(row["ranges"]["recent3"]["returnPct"])
        for name in ("future1", "future10", "future20"):
            self.assertIsNotNone(row["forwardRanges"][name]["returnPct"])
        for name in ("future3", "future5"):
            self.assertIsNone(row["forwardRanges"][name]["returnPct"])
            self.assertTrue(row["forwardRanges"][name]["reason"])
        for row in data["rows"][1:]:
            self.assertTrue(all(value["returnPct"] is None for value in row["forwardRanges"].values()))

    def test_forward_history_shortage_unclosed_days_and_weekends_use_actual_calendar(self):
        dates, prices = self.range_history(45)
        friday = next(i for i in range(20, 30) if dt.date.fromisoformat(dates[i]).weekday() == 4)
        weekend = (dt.date.fromisoformat(dates[friday]) + dt.timedelta(days=2)).isoformat()
        data = self.recent(endDate=weekend, includeFuture=True)
        self.assertEqual(data["forwardRanges"]["future1"]["start"], dates[friday])
        self.assertEqual(data["forwardRanges"]["future1"]["end"], dates[friday + 1])
        self.manager.clock = lambda: dt.datetime.fromisoformat(dates[23] + "T14:30:00").replace(tzinfo=TZ)
        data = self.recent(endDate=dates[20], includeFuture=True)
        self.assertIsNotNone(data["rows"][0]["forwardRanges"]["future1"]["returnPct"])
        for name in ("future3", "future5", "future10", "future20"):
            self.assertIsNone(data["rows"][0]["forwardRanges"][name]["returnPct"])
            self.assertIsNone(data["forwardRanges"][name]["end"])
        data = self.recent(endDate=dates[23], includeFuture=True)
        self.assertTrue(all(value["returnPct"] is None for value in data["rows"][0]["forwardRanges"].values()))

    def test_forward_reads_ignore_prices_beyond_requested_end_and_observe_file_updates(self):
        dates, prices = self.range_history(45)
        self.path(0).write_bytes(b"".join(daily(day, 0, opening=0, high=100, low=0) if i > 40 else daily(day, price)
                                         for i, (day, price) in enumerate(zip(dates, prices))))
        calendar = self.home / "vipdoc/sh/lday/sh000001.day"
        calendar.write_bytes(b"".join(daily(day, 0, opening=0, high=100, low=0) if i > 40 else daily(day, 1000) for i, day in enumerate(dates)))
        before = self.recent(endDate=dates[20], includeFuture=True)["rows"][0]["forwardRanges"]["future20"]["returnPct"]
        self.assertAlmostEqual(before, (prices[40] / prices[20] - 1) * 100)
        self.path(0).write_bytes(b"".join(daily(day, 0, opening=0, high=100, low=0) if i > 40 else daily(day, price * 2 if i == 40 else price)
                                         for i, (day, price) in enumerate(zip(dates, prices))))
        after = self.recent(endDate=dates[20], includeFuture=True)["rows"][0]["forwardRanges"]["future20"]["returnPct"]
        self.assertAlmostEqual(after + 100, (before + 100) * 2)

    def test_forward_result_does_not_require_a_valid_historical_return_range(self):
        data = self.recent(days=20, endDate="2026-01-05", includeFuture=True)
        self.assertIsNone(data["rows"][0]["returnPct"])
        self.assertAlmostEqual(data["rows"][0]["forwardRanges"]["future1"]["returnPct"], -50)
        self.assertIsNone(data["rows"][0]["forwardRanges"]["future3"]["returnPct"])

    def test_adjusted_close_ratios_use_common_base_and_do_not_round_prices(self):
        original = self.path(0).read_bytes()
        raw = self.query()["series"][0]
        self.assertEqual(raw["segments"], [[[0, 0.0], [1, -50.0], [2, 0.0]]])
        self.assertEqual(raw["drawMetrics"], {"maxAbsPct": 50.0, "rangePct": 50.0, "returnStdPct": 75.0})
        for mode in ("qfq", "hfq"):
            row = self.query(adjust=mode)["series"][0]
            self.assertEqual(row["segments"], [[[0, 0.0], [1, 0.0], [2, 100.0]]])
            self.assertEqual(row["lastAt"], self.timeline[-1])
            self.assertEqual(row["drawMetrics"], {"maxAbsPct": 100.0, "rangePct": 100.0, "returnStdPct": 50.0})
        self.assertEqual(self.path(0).read_bytes(), original)
        self.assertEqual(self.provider.factors.call_args.args[2], {point[:10] for point in self.timeline})

    def test_draw_metrics_use_only_visible_closes_with_an_external_baseline(self):
        self.write_days(0, [("2026-01-02", 200), ("2026-01-05", 1000), ("2026-01-06", 500),
                            ("2026-01-07", 1000), ("2026-01-08", 1600)])
        # Entirely positive / negative windows must not implicitly include the 0% anchor.
        for baseline, maximum, span in (("2026-01-02 15:00", 400.0, 250.0),
                                         ("2026-01-08 15:00", 68.75, 31.25)):
            with self.subTest(baseline=baseline):
                metrics = self.query(baselineAt=baseline)["series"][0]["drawMetrics"]
                self.assertEqual(metrics, {"maxAbsPct": maximum, "rangePct": span, "returnStdPct": 75.0})

    def test_draw_metrics_never_bridge_missing_observations(self):
        days = [f"2026-01-{day:02}" for day in range(5, 10)]
        self.write_days(0, [(days[i], price) for i, price in enumerate([1000, 1100, 0, 10000, 12000]) if price])
        row = self.query(timeline=[day + " 15:00" for day in days])["series"][0]
        self.assertEqual(len(row["segments"]), 2)
        self.assertEqual(row["drawMetrics"]["maxAbsPct"], 1100.0)
        self.assertEqual(row["drawMetrics"]["rangePct"], 1100.0)
        # Only 10% and 20%; neither the 1100 -> 10000 jump nor the missing close counts.
        self.assertAlmostEqual(row["drawMetrics"]["returnStdPct"], 5.0)

    def test_draw_metrics_short_and_flat_curves_distinguish_missing_from_zero(self):
        timeline = [f"2026-01-{day:02} 15:00" for day in range(5, 10)]
        for prices in ([10], [10, 11], [10, None, 12, None, 14], [10, 11, None, 14]):
            with self.subTest(prices=prices):
                stamps = timeline[:len(prices)]
                closes = {stamp: close for stamp, close in zip(stamps, prices) if close is not None}
                row = build_curve(stamps, closes, stamps[0], 0, "收盘行情")
                self.assertIsNone(row["drawMetrics"]["returnStdPct"])
        row = build_curve(timeline, dict.fromkeys(timeline, 10), timeline[0], 0, "收盘行情")
        self.assertEqual(row["drawMetrics"], {"maxAbsPct": 0.0, "rangePct": 0.0, "returnStdPct": 0.0})

    def test_draw_metrics_are_computed_before_sampling(self):
        timeline = [str(i) for i in range(1200)]
        closes = {stamp: 100 + (i % 7) ** 2 for i, stamp in enumerate(timeline)}
        del closes[timeline[600]]
        full = build_curve(timeline, closes, timeline[0], 0, "收盘行情")
        sampled = build_curve(timeline, closes, timeline[0], 8, "收盘行情")
        self.assertFalse(full["sampled"])
        self.assertTrue(sampled["sampled"])
        self.assertEqual(full["drawMetrics"], sampled["drawMetrics"])
        returns = [(closes[after] / closes[before] - 1) * 100 for before, after in zip(timeline, timeline[1:])
                   if before in closes and after in closes]
        mean = sum(returns) / len(returns)
        expected = math.sqrt(sum((value - mean) ** 2 for value in returns) / len(returns))
        self.assertAlmostEqual(sampled["drawMetrics"]["returnStdPct"], expected)
        self.assertAlmostEqual(sampled["drawMetrics"]["maxAbsPct"], 36.0)
        self.assertAlmostEqual(sampled["drawMetrics"]["rangePct"], 36.0)

    def test_draw_std_uses_visible_week_and_month_closes_without_intermediate_daily_returns(self):
        self.write_days(0, [("2025-12-31", 1000), ("2026-01-09", 1200), ("2026-01-12", 5000),
                            ("2026-01-30", 1500), ("2026-02-02", 200), ("2026-02-27", 1200)])
        for period, days, expected in (("week", ["2025-12-31", "2026-01-09", "2026-01-30"], 2.5),
                                       ("month", ["2025-12-31", "2026-01-30", "2026-02-27"], 35.0)):
            with self.subTest(period=period):
                row = self.query(period=period, timeline=[day + " 15:00" for day in days])["series"][0]
                self.assertAlmostEqual(row["drawMetrics"]["returnStdPct"], expected)

    def test_baseline_at_can_sit_inside_or_outside_the_visible_window(self):
        self.assertEqual(self.query()["baselineAt"], self.timeline[0])
        self.write_days(0, [("2026-01-02", 800), ("2026-01-05", 1000), ("2026-01-06", 500), ("2026-01-07", 1000), ("2026-01-08", 1600)])
        inside = self.query(baselineAt="2026-01-06 15:00")
        self.assertEqual(inside["baselineAt"], "2026-01-06 15:00")
        self.assertEqual(inside["series"][0]["segments"], [[[0, 100.0], [1, 0.0], [2, 100.0]]])
        before = self.query(baselineAt="2026-01-02 15:00")
        self.assertEqual(before["baselineAt"], "2026-01-02 15:00")
        self.assertAlmostEqual(before["series"][0]["segments"][0][0][1], (1000 / 800 - 1) * 100)
        self.assertTrue(all(point[1] != 0 for segment in before["series"][0]["segments"] for point in segment))
        after = self.query(baselineAt="2026-01-08 15:00")
        self.assertAlmostEqual(after["series"][0]["segments"][0][0][1], (1000 / 1600 - 1) * 100)
        self.assertNotIn(3, [point[0] for segment in after["series"][0]["segments"] for point in segment])
        self.provider.factors.return_value = ({"2026-01-02": 1, "2026-01-05": 1, "2026-01-06": 2, "2026-01-07": 2, "2026-01-08": 2}, {"factorCache": True})
        adjusted = self.query(adjust="qfq", baselineAt="2026-01-02 15:00")["series"][0]
        self.assertAlmostEqual(adjusted["segments"][0][0][1], (1000 / 800 - 1) * 100)
        self.assertAlmostEqual(adjusted["segments"][0][1][1], (1000 / 800 - 1) * 100)
        self.assertAlmostEqual(adjusted["segments"][0][2][1], (2000 / 800 - 1) * 100)
        self.assertIn("2026-01-02", self.provider.factors.call_args.args[2])
        self.write_days(0, [("2026-01-05", 1000), ("2026-01-06", 500), ("2026-01-07", 1000)])
        missing = self.query(baselineAt="2026-01-02 15:00")
        self.assertEqual(missing["series"], [])
        self.assertIn("缺少0轴 2026-01-02 15:00", missing["issues"][0]["reason"])
        for baseline in ("2026-01-05", "2026-04-09 15:00", "2026-01-05 14:01", 1, ""):
            with self.subTest(baseline=baseline), self.assertRaises(DataError):
                self.query(baselineAt=baseline)
        day, later = dt.date(2026, 1, 5), dt.date(2026, 1, 6)
        times = [*range(575, 691, 5), *range(785, 901, 5)]
        self.path(0, True).write_bytes(b"".join(minute(day, time, (20, 20, 20, 20)) for time in times)
                                       + b"".join(minute(later, time, (30, 30, 30, 30)) for time in times))
        minute_row = self.query(period="30", timeline=["2026-01-06 10:00", "2026-01-06 15:00"], baselineAt="2026-01-05 15:00")["series"][0]
        self.assertAlmostEqual(minute_row["segments"][0][0][1], 50)
        self.assertAlmostEqual(minute_row["lastPct"], 50)
        with self.assertRaises(DataError):
            self.query(period="30", timeline=["2026-01-06 10:00"], baselineAt="2025-01-05 10:00")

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
        index_keys = self.write_indices([("2026-01-05", 10000), ("2026-01-06", 11000), ("2026-01-07", 12000)])
        handler = make_handler(self.provider, types.SimpleNamespace(clock=self.clock), periods=object(), indicators=object())
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        self.addCleanup(server.server_close); self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"
        payload = {"codes": ["600900"], "period": "day", "adjust": "none", "timeline": self.timeline}
        def post(value, route="query"):
            return urlopen(Request(base + "/api/stock-comparison/" + route, data=json.dumps(value).encode(), headers={"Content-Type": "application/json"}))
        with post(payload) as response:
            row = json.load(response)["series"][0]
            self.assertEqual(row["key"], "600900")
            self.assertEqual(row["drawMetrics"], {"maxAbsPct": 50.0, "rangePct": 50.0, "returnStdPct": 75.0})
        with post({**payload, "codes": ["600900", *index_keys]}) as response:
            self.assertEqual(len(json.load(response)["series"]), 3)
        with post({**payload, "curveMode": "rolling", "lookback": 1, "calculationTimeline": self.timeline}) as response:
            result = json.load(response)
            self.assertIsNone(result["baselineAt"])
            self.assertEqual((result["curveMode"], result["lookback"]), ("rolling", 1))
            self.assertEqual(result["series"][0]["segments"], [[[1, -50], [2, 100]]])
        with self.assertRaises(HTTPError) as error:
            post({**payload, "curveMode": "rolling"})
        self.assertEqual(error.exception.code, 422)
        with urlopen(base + "/api/board-indices/" + index_keys[1] + "?period=day&adjust=none") as response:
            self.assertEqual(json.load(response)["meta"]["instrumentType"], "concept-index")
        with urlopen(base + "/api/board-indices/" + index_keys[1] + "/daily-returns?adjust=none") as response:
            self.assertEqual(json.load(response)["key"], index_keys[1])
        with urlopen(base + "/stock-comparison.js") as response:
            self.assertIn(b"createStockComparison", response.read())
        with self.assertRaises(HTTPError) as error:
            post({**payload, "codes": []})
        self.assertEqual(error.exception.code, 422)
        with post({"codes": ["600900"], "reference": "600900", "days": 2, "adjust": "none"}, "recent") as response:
            self.assertEqual(json.load(response)["rows"][0]["returnPct"], 0)
        with post({"codes": ["600900"], "reference": "600900", "days": 1, "adjust": "none", "endDate": "2026-01-06", "includeRanges": True}, "recent") as response:
            data = json.load(response)
            self.assertEqual(data["end"], "2026-01-06")
            self.assertEqual(len(data["rows"][0]["ranges"]), 6)


if __name__ == "__main__":
    unittest.main()
