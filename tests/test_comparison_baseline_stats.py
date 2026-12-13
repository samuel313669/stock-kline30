import _bootstrap  # noqa: F401
import datetime as dt
import json
import struct
import tempfile
import threading
import types
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import Mock
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from market_data import DataError, MarketData, TZ
from server import make_handler
from stock_comparison import StockComparison


class BaselineStatsTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.home = Path(directory.name)
        self.provider = MarketData(self.home, self.home / "factors")
        self.stocks = [dict(key="600900", code="600900.SH", exchange="sh", name="股票甲")]
        self.provider.catalog = lambda: {"stocks": self.stocks}
        self.days = [(dt.date(2026, 1, 5) + dt.timedelta(days=i)).isoformat() for i in range(85)
                     if (dt.date(2026, 1, 5) + dt.timedelta(days=i)).weekday() < 5]
        self.clock = lambda: dt.datetime(2026, 4, 8, 16, tzinfo=TZ)
        self.manager = StockComparison(self.provider, self.clock)
        self.anchor = self.days[25]
        self.directory = self.home / "vipdoc/sh/lday"
        self.directory.mkdir(parents=True)
        self.path = self.directory / "sh600900.day"
        self.calendar = self.directory / "sh000001.day"
        self.records = [self.record(day, 1000 + i * 20, 100 + i, 1000 + i) for i, day in enumerate(self.days)]
        self.path.write_bytes(b"".join(self.records))
        self.calendar.write_bytes(b"".join(self.records))
        self.provider.factors = Mock(side_effect=lambda code, year, days, *args, **kwargs: (dict.fromkeys(days, 1), {}))

    def record(self, day, close, volume=100, amount=1000):
        return struct.pack("<IIIIIfII", int(day.replace("-", "")), close, close + 100, close - 100, close, amount, volume, 0)

    def query(self, **changes):
        return self.manager.baseline_stats({"codes": ["600900"], "reference": "600900", "anchorDate": self.anchor,
                                            "adjust": "none", **changes})

    def test_four_symmetric_intervals_exclude_the_start_day_from_totals(self):
        result = self.query()
        self.assertEqual(result["calendar"], "上证指数")
        self.assertEqual(set(result["ranges"]), {"5", "10", "15", "20"})
        for n in (5, 10, 15, 20):
            for side, first, last in (("before", 25 - n, 25), ("after", 25, 25 + n)):
                value = result["rows"][0]["windows"][str(n)][side]
                self.assertEqual(result["ranges"][str(n)][side], {"days": n, "start": self.days[first], "end": self.days[last]})
                self.assertAlmostEqual(value["returnPct"], ((1000 + last * 20) / (1000 + first * 20) - 1) * 100)
                segment_first, segment_last = (first, first + 5) if side == "before" else (last - 5, last)
                self.assertEqual(result["segmentRanges"][str(n)][side],
                                 {"days": 5, "start": self.days[segment_first], "end": self.days[segment_last]})
                self.assertAlmostEqual(value["segmentReturnPct"],
                                       ((1000 + segment_last * 20) / (1000 + segment_first * 20) - 1) * 100)
                self.assertEqual(value["volume"], sum(100 + i for i in range(first + 1, last + 1)))
                self.assertEqual(value["amount"], sum(1000 + i for i in range(first + 1, last + 1)))
                self.assertEqual(value["high"], (1000 + last * 20 + 100) / 100)
                self.assertEqual(value["low"], (1000 + (first + 1) * 20 - 100) / 100)
                self.assertAlmostEqual(value["amplitude"], (value["high"] - value["low"]) / value["startClose"] * 100)
                self.assertEqual(value["observedDays"], n)
                self.assertTrue(all(reason == "" for reason in value["reasons"].values()))

    def test_interior_gap_does_not_shift_days_or_discard_valid_endpoint_returns(self):
        self.path.write_bytes(b"".join(value for i, value in enumerate(self.records) if i != 23))
        result = self.query()
        value = result["rows"][0]["windows"]["5"]["before"]
        self.assertEqual(result["ranges"]["5"]["before"]["start"], self.days[20])
        self.assertIsNotNone(value["returnPct"])
        self.assertIsNotNone(value["segmentReturnPct"])
        for field in ("high", "low", "amplitude", "volume", "amount"):
            self.assertIsNone(value[field])
            self.assertIn(self.days[23], value["reasons"][field])
        self.assertEqual(value["observedDays"], 4)
        self.assertIsNotNone(result["rows"][0]["windows"]["5"]["after"]["volume"])

    def test_custom_horizons_preserve_both_sides_and_use_at_most_five_day_segments(self):
        for n in (1, 7, 20):
            with self.subTest(days=n):
                result = self.query(days=n)
                self.assertEqual(set(result["ranges"]), {str(n)})
                self.assertEqual(set(result["segmentRanges"]), {str(n)})
                self.assertEqual(set(result["rows"][0]["windows"]), {str(n)})
                for side, first, last in (("before", 25 - n, 25), ("after", 25, 25 + n)):
                    value = result["rows"][0]["windows"][str(n)][side]
                    self.assertEqual(result["ranges"][str(n)][side],
                                     {"days": n, "start": self.days[first], "end": self.days[last]})
                    self.assertAlmostEqual(value["returnPct"], ((1000 + last * 20) / (1000 + first * 20) - 1) * 100)
                    self.assertAlmostEqual(value["amplitude"],
                                           (200 + (last - first - 1) * 20) / (1000 + first * 20) * 100)
                    segment_first, segment_last = (first, first + min(5, n)) if side == "before" else (last - min(5, n), last)
                    self.assertEqual(result["segmentRanges"][str(n)][side],
                                     {"days": min(5, n), "start": self.days[segment_first], "end": self.days[segment_last]})
                    self.assertAlmostEqual(value["segmentReturnPct"],
                                           ((1000 + segment_last * 20) / (1000 + segment_first * 20) - 1) * 100)
        default = self.query()
        self.assertEqual(self.query(days=20), {**default,
            "ranges": {"20": default["ranges"]["20"]},
            "segmentRanges": {"20": default["segmentRanges"]["20"]},
            "rows": [{**default["rows"][0], "windows": {"20": default["rows"][0]["windows"]["20"]}}]})

    def test_top_30_40_day_returns_preserve_calendar_endpoints_and_missing_factors(self):
        start = dt.date(2025, 10, 1)
        days = [(start + dt.timedelta(days=i)).isoformat() for i in range(150)
                if (start + dt.timedelta(days=i)).weekday() < 5][:101]
        records = [self.record(day, 10000 + i * 100) for i, day in enumerate(days)]
        self.path.write_bytes(b"".join(records))
        self.calendar.write_bytes(b"".join(records))
        for n in (30, 40):
            with self.subTest(days=n):
                result = self.query(days=n, anchorDate=days[50], adjust="qfq")
                for side, first, last in (("before", 50 - n, 50), ("after", 50, 50 + n)):
                    self.assertEqual(result["ranges"][str(n)][side], {"days": n, "start": days[first], "end": days[last]})
                    self.assertAlmostEqual(result["rows"][0]["windows"][str(n)][side]["returnPct"],
                                           ((10000 + last * 100) / (10000 + first * 100) - 1) * 100)
        self.provider.factors.side_effect = lambda code, year, needed, *args, **kwargs: (
            {day: 1 for day in needed if day != days[10]}, {})
        missing = self.query(days=40, anchorDate=days[50], adjust="qfq")
        self.assertIsNone(missing["rows"][0]["windows"]["40"]["before"]["returnPct"])
        self.assertEqual(missing["ranges"]["40"]["before"]["start"], days[10])
        self.assertIsNotNone(missing["rows"][0]["windows"]["40"]["after"]["returnPct"])

    def test_custom_3840_days_requires_full_common_history_without_shortening(self):
        result = self.query(days=3840)
        self.assertEqual(set(result["ranges"]), {"3840"})
        self.assertIsNone(result["ranges"]["3840"]["before"]["start"])
        self.assertIsNone(result["ranges"]["3840"]["after"]["end"])
        for side in ("before", "after"):
            value = result["rows"][0]["windows"]["3840"][side]
            self.assertEqual(value["expectedDays"], 3840)
            self.assertIsNone(value["returnPct"])
            self.assertIsNone(value["amplitude"])
            self.assertTrue(value["reasons"]["returnPct"])
        self.provider.factors.assert_not_called()

    def test_custom_horizon_rejects_noninteger_and_out_of_range_values(self):
        for n in (None, True, False, "7", 7.0, 0, -1, 3841, [], {}):
            with self.subTest(days=n), self.assertRaisesRegex(DataError, "1—3840的整数"):
                self.query(days=n)

    def test_custom_maximum_horizon_calculates_full_3840_day_intervals(self):
        start = dt.date(1990, 1, 1)
        days = [(start + dt.timedelta(days=i)).isoformat() for i in range(12000)
                if (start + dt.timedelta(days=i)).weekday() < 5][:8001]
        records = [self.record(day, 10000 + i) for i, day in enumerate(days)]
        self.path.write_bytes(b"".join(records)); self.calendar.write_bytes(b"".join(records))
        result = self.query(days=3840, anchorDate=days[4000])
        for side, first, last in (("before", 160, 4000), ("after", 4000, 7840)):
            self.assertEqual(result["ranges"]["3840"][side], {"days": 3840, "start": days[first], "end": days[last]})
            value = result["rows"][0]["windows"]["3840"][side]
            self.assertEqual(value["observedDays"], 3840)
            self.assertAlmostEqual(value["returnPct"], ((10000 + last) / (10000 + first) - 1) * 100)
            self.assertAlmostEqual(value["amplitude"], (200 + 3839) / (10000 + first) * 100)

    def test_custom_returns_only_need_endpoints_but_amplitude_needs_all_prices_and_factors(self):
        for missing in ("price", "factor"):
            with self.subTest(missing=missing):
                self.path.write_bytes(b"".join(value for i, value in enumerate(self.records) if missing != "price" or i != 23))
                self.provider.factors.side_effect = lambda code, year, days, *args, **kwargs: (
                    {day: 1 for day in days if missing != "factor" or day != self.days[23]}, {})
                result = self.query(days=7, adjust="qfq")
                value = result["rows"][0]["windows"]["7"]["before"]
                self.assertIsNotNone(value["returnPct"])
                self.assertIsNone(value["amplitude"])
                self.assertTrue(value["reasons"]["amplitude"])
                self.assertEqual(result["ranges"]["7"]["before"]["start"], self.days[18])

    def test_factor_gaps_affect_only_dependent_metrics_and_never_change_volume(self):
        self.provider.factors.side_effect = lambda code, year, days, *args, **kwargs: ({day: 1 for day in days if day != self.days[23]}, {})
        value = self.query(adjust="qfq")["rows"][0]["windows"]["5"]["before"]
        self.assertIsNotNone(value["returnPct"])
        self.assertIsNotNone(value["segmentReturnPct"])
        self.assertIsNone(value["amplitude"])
        self.assertIsNone(value["high"])
        self.assertIsNotNone(value["volume"])
        self.assertIn("复权因子", value["reasons"]["high"])
        self.provider.factors.side_effect = DataError("缺少因子")
        missing = self.query(adjust="hfq")["rows"][0]["windows"]["5"]["before"]
        self.assertIsNone(missing["returnPct"])
        self.assertIsNotNone(missing["volume"])

    def test_adjacent_segments_compound_instead_of_subtracting_cumulative_returns(self):
        for index, close in ((15, 10000), (20, 11000), (25, 12100), (30, 13310), (35, 14641)):
            self.records[index] = self.record(self.days[index], close)
        self.path.write_bytes(b"".join(self.records))
        windows = self.query()["rows"][0]["windows"]
        for side in ("before", "after"):
            self.assertEqual(windows["5"][side]["segmentReturnPct"], 10)
            self.assertEqual(windows["10"][side]["segmentReturnPct"], 10)
            self.assertEqual(windows["10"][side]["returnPct"], 21)

    def test_missing_anchor_prices_or_factors_leave_all_remote_segments_independent(self):
        for missing in ("price", "factor"):
            with self.subTest(missing=missing):
                self.path.write_bytes(b"".join(value for i, value in enumerate(self.records) if missing != "price" or i != 25))
                self.provider.factors.side_effect = lambda code, year, days, *args, **kwargs: (
                    {day: 1 for day in days if missing != "factor" or day != self.anchor}, {})
                result = self.query(adjust="qfq")
                windows = result["rows"][0]["windows"]
                for n in (5, 10, 15, 20):
                    for side in ("before", "after"):
                        value = windows[str(n)][side]
                        self.assertIsNone(value["returnPct"])
                        if n == 5:
                            self.assertIsNone(value["segmentReturnPct"])
                            self.assertTrue(value["reasons"]["segmentReturnPct"])
                        else:
                            self.assertIsNotNone(value["segmentReturnPct"])
                            self.assertEqual(value["reasons"]["segmentReturnPct"], "")
                self.assertEqual(result["segmentRanges"]["10"]["before"]["end"], self.days[20])
                self.assertEqual(result["segmentRanges"]["10"]["after"]["start"], self.days[30])

    def test_missing_segment_endpoints_affect_only_the_two_adjacent_segments(self):
        for missing in ("price", "factor"):
            with self.subTest(missing=missing):
                self.path.write_bytes(b"".join(value for i, value in enumerate(self.records)
                                              if missing != "price" or i not in (20, 30)))
                self.provider.factors.side_effect = lambda code, year, days, *args, **kwargs: (
                    {day: 1 for day in days if missing != "factor" or day not in (self.days[20], self.days[30])}, {})
                result = self.query(adjust="hfq")
                for n in (5, 10, 15, 20):
                    for side in ("before", "after"):
                        value = result["rows"][0]["windows"][str(n)][side]
                        if n <= 10:
                            self.assertIsNone(value["segmentReturnPct"])
                            self.assertTrue(value["reasons"]["segmentReturnPct"])
                        else:
                            self.assertIsNotNone(value["segmentReturnPct"])
                self.assertEqual(result["segmentRanges"]["10"]["before"]["end"], self.days[20])
                self.assertEqual(result["segmentRanges"]["10"]["after"]["start"], self.days[30])

    def test_segment_returns_need_only_endpoint_factors_and_not_the_qfq_latest_anchor(self):
        endpoints = {self.days[i] for i in range(5, 46, 5)}

        def endpoint_factors(code, year, days, *args, **kwargs):
            if not set(days) <= endpoints:
                raise DataError("复权因子缺少非端点日期。")
            return {day: 1 + self.days.index(day) / 10 for day in days}, {}

        self.provider.factors.side_effect = endpoint_factors
        for mode in ("qfq", "hfq"):
            with self.subTest(mode=mode):
                windows = self.query(adjust=mode)["rows"][0]["windows"]
                for n in (5, 10, 15, 20):
                    for side, first, last in (("before", 25 - n, 30 - n), ("after", 20 + n, 25 + n)):
                        expected = ((1000 + last * 20) * (1 + last / 10) / ((1000 + first * 20) * (1 + first / 10)) - 1) * 100
                        self.assertAlmostEqual(windows[str(n)][side]["segmentReturnPct"], expected)
                if mode == "qfq":
                    self.assertIsNone(windows["5"]["before"]["startClose"])

    def test_qfq_hfq_use_the_same_returns_and_latest_closed_price_anchor(self):
        self.provider.factors.side_effect = lambda code, year, days, *args, **kwargs: ({day: 1 if day < self.anchor else 2 for day in days}, {})
        qfq = self.query(adjust="qfq")["rows"][0]["windows"]["5"]["before"]
        hfq = self.query(adjust="hfq")["rows"][0]["windows"]["5"]["before"]
        raw = self.query()["rows"][0]["windows"]["5"]["before"]
        self.assertAlmostEqual(qfq["returnPct"], hfq["returnPct"])
        self.assertAlmostEqual(qfq["amplitude"], hfq["amplitude"])
        self.assertNotEqual(raw["returnPct"], qfq["returnPct"])
        for field in ("startClose", "endClose", "high", "low"):
            self.assertAlmostEqual(qfq[field] * 2, hfq[field])
        self.assertEqual(qfq["volume"], raw["volume"])

    def test_missing_amount_does_not_discard_prices_or_volume(self):
        self.records[23] = self.record(self.days[23], 1460, amount=float("nan"))
        self.path.write_bytes(b"".join(self.records))
        value = self.query()["rows"][0]["windows"]["5"]["before"]
        self.assertIsNone(value["amount"])
        self.assertIsNotNone(value["volume"])
        self.assertIsNotNone(value["amplitude"])

    def test_adjusted_flat_returns_are_exactly_zero_for_summary_counts(self):
        self.records[20] = self.record(self.days[20], 200)
        self.records[25] = self.record(self.days[25], 600)
        self.path.write_bytes(b"".join(self.records))
        self.provider.factors.side_effect = lambda code, year, days, *args, **kwargs: (
            {day: 0.3 if day == self.days[20] else 0.1 if day == self.days[25] else 1 for day in days}, {})
        value = self.query(adjust="hfq")["rows"][0]["windows"]["5"]["before"]
        self.assertEqual(value["returnPct"], 0)
        self.assertEqual(value["segmentReturnPct"], 0)

    def test_future_unclosed_and_insufficient_history_do_not_shorten_intervals(self):
        day = dt.date.fromisoformat(self.days[33])
        self.manager.clock = lambda: dt.datetime(day.year, day.month, day.day, 14, tzinfo=TZ)
        result = self.query()
        self.assertIsNotNone(result["rows"][0]["windows"]["5"]["after"]["returnPct"])
        value = result["rows"][0]["windows"]["10"]["after"]
        self.assertTrue(all(value[field] is None for field in value["reasons"]))
        self.assertIsNone(result["ranges"]["10"]["after"]["end"])
        self.assertEqual(result["segmentRanges"]["10"]["after"], {"start": self.days[30], "end": None, "days": 5})
        self.assertEqual(result["segmentRanges"]["15"]["after"], {"start": None, "end": None, "days": 5})
        early = self.query(anchorDate=self.days[2])
        self.assertIsNone(early["rows"][0]["windows"]["5"]["before"]["returnPct"])
        self.assertEqual(early["segmentRanges"]["5"]["before"], {"start": None, "end": self.days[2], "days": 5})
        self.assertEqual(early["segmentRanges"]["10"]["before"], {"start": None, "end": None, "days": 5})

    def test_calendar_uses_dates_even_with_bad_prices_and_never_falls_back_on_corruption(self):
        record = bytearray(self.records[23])
        struct.pack_into("<I", record, 4, 0)
        self.calendar.write_bytes(b"".join(self.records[:23]) + record + b"".join(self.records[24:]))
        self.assertIsNotNone(self.query()["rows"][0]["windows"]["5"]["before"]["returnPct"])
        self.calendar.write_bytes(self.calendar.read_bytes() + b"x")
        with self.assertRaises(DataError):
            self.query()

    def test_invalid_parameters_and_nontrading_anchors_are_rejected(self):
        for changes in ({"codes": []}, {"codes": ["600900"] * 2}, {"reference": None}, {"adjust": []},
                        {"refresh": 1}, {"anchorDate": "2026-01-10"}, {"anchorDate": "2026-13-01"},
                        {"anchorDate": "2027-01-01"}, {"anchorDate": None}):
            with self.subTest(changes=changes), self.assertRaises(DataError):
                self.query(**changes)

    def test_cursor_uses_the_requested_closed_day_and_all_existing_intervals(self):
        fixed = self.query()
        cursor = self.query(anchorMode="onOrBefore")
        self.assertEqual(cursor, fixed)
        self.assertEqual(cursor["requestedAnchorDate"], self.anchor)

    def test_cursor_resolves_unclosed_dates_and_weekends_using_only_the_common_calendar(self):
        today = dt.date.fromisoformat(self.days[33])
        self.manager.clock = lambda: dt.datetime.combine(today, dt.time(14, 59), TZ)
        cursor = self.query(anchorMode="onOrBefore", anchorDate=today.isoformat())
        self.assertEqual(cursor["requestedAnchorDate"], self.days[33])
        self.assertEqual(cursor["anchorDate"], self.days[32])
        self.assertEqual(cursor["ranges"]["5"]["before"]["end"], self.days[32])
        self.assertIsNone(cursor["ranges"]["5"]["after"]["end"])
        with self.assertRaises(DataError):
            self.query(anchorDate=today.isoformat())
        self.manager.clock = lambda: dt.datetime.combine(today, dt.time(15), TZ)
        self.assertEqual(self.query(anchorMode="onOrBefore", anchorDate=self.days[33])["anchorDate"], self.days[33])
        weekend = "2026-02-08"
        cursor = self.query(anchorMode="onOrBefore", anchorDate=weekend)
        self.assertEqual(cursor["requestedAnchorDate"], weekend)
        self.assertEqual(cursor["anchorDate"], "2026-02-06")

    def test_cursor_never_moves_the_common_anchor_for_missing_stock_prices_or_factors(self):
        self.path.write_bytes(b"".join(value for i, value in enumerate(self.records) if i != 25))
        data = self.query(anchorMode="onOrBefore")
        self.assertEqual(data["anchorDate"], self.anchor)
        self.assertIsNone(data["rows"][0]["windows"]["5"]["before"]["returnPct"])
        self.assertIsNotNone(data["rows"][0]["windows"]["10"]["before"]["segmentReturnPct"])
        self.path.write_bytes(b"".join(self.records))
        self.provider.factors.side_effect = lambda code, year, days, *args, **kwargs: (
            {day: 1 for day in days if day != self.anchor}, {})
        data = self.query(anchorMode="onOrBefore", adjust="qfq")
        self.assertEqual(data["anchorDate"], self.anchor)
        value = data["rows"][0]["windows"]["5"]["before"]
        self.assertIsNone(value["returnPct"])
        self.assertIn("复权因子", value["reasons"]["returnPct"])
        self.assertIsNotNone(value["volume"])

    def test_cursor_reports_absent_common_history_and_does_not_fallback_on_corruption(self):
        with self.assertRaisesRegex(DataError, "没有可用的共同已收盘交易日"):
            self.query(anchorMode="onOrBefore", anchorDate="2025-12-31")
        data = self.query(anchorMode="onOrBefore", anchorDate=self.days[0])
        self.assertIsNone(data["ranges"]["5"]["before"]["start"])
        self.assertIn("光标前历史不足", data["rows"][0]["windows"]["5"]["before"]["reasons"]["returnPct"])
        self.calendar.write_bytes(b"")
        with self.assertRaisesRegex(DataError, "没有可用的共同已收盘交易日"):
            self.query(anchorMode="onOrBefore")
        self.calendar.write_bytes(b"broken")
        with self.assertRaisesRegex(DataError, "不完整"):
            self.query(anchorMode="onOrBefore")

    def test_cursor_rejects_invalid_dates_and_resolution_modes(self):
        for mode in (None, "", "nearest", [], True):
            with self.subTest(mode=mode), self.assertRaises(DataError):
                self.query(anchorMode=mode)
        for date in (None, "2026-2-09", "2026-02-30", 20260209):
            with self.subTest(date=date), self.assertRaises(DataError):
                self.query(anchorMode="onOrBefore", anchorDate=date)

    def test_indices_remain_raw_and_a_missing_stock_does_not_block_other_rows(self):
        config = self.home / "T0002/hq_cache/tdxzs3.cfg"
        config.parent.mkdir(parents=True)
        config.write_bytes("煤炭|881001|12|1\n".encode("gbk"))
        (self.directory / "sh881001.day").write_bytes(b"".join(self.records))
        data = self.query(codes=["index-sh-881001"], adjust="qfq")
        self.assertEqual(data["rows"][0]["meta"]["adjustmentKey"], "none")
        self.assertEqual(data["rows"][0]["windows"]["5"]["before"]["startClose"], 14)
        for n in (5, 10, 15, 20):
            for side, first, last in (("before", 25 - n, 30 - n), ("after", 20 + n, 25 + n)):
                self.assertAlmostEqual(data["rows"][0]["windows"][str(n)][side]["segmentReturnPct"],
                                       ((1000 + last * 20) / (1000 + first * 20) - 1) * 100)
        self.provider.factors.assert_not_called()
        self.stocks.append(dict(key="600901", code="600901.SH", exchange="sh", name="缺失股票"))
        data = self.query(codes=["600900", "600901"])
        self.assertIsNotNone(data["rows"][0]["windows"]["5"]["before"]["returnPct"])
        self.assertIsNone(data["rows"][1]["windows"]["5"]["before"]["returnPct"])
        self.assertIsNone(data["rows"][1]["windows"]["5"]["before"]["segmentReturnPct"])
        self.assertIn("本地日线", data["rows"][1]["windows"]["5"]["before"]["reasons"]["segmentReturnPct"])

    def test_reference_calendar_is_used_only_when_market_calendar_is_absent(self):
        self.calendar.unlink()
        self.assertEqual(self.query()["calendar"], "股票甲")
        self.path.unlink()
        with self.assertRaisesRegex(DataError, "共同交易日历"):
            self.query()

    def test_refresh_reads_changed_source_and_http_route_serves_the_new_script(self):
        before = self.query()["rows"][0]["windows"]["5"]["before"]["volume"]
        self.records[23] = self.record(self.days[23], 1460, volume=999)
        self.path.write_bytes(b"".join(self.records))
        self.assertNotEqual(self.query(refresh=True)["rows"][0]["windows"]["5"]["before"]["volume"], before)
        handler = make_handler(self.provider, types.SimpleNamespace(clock=self.clock), periods=object(), indicators=object())
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        self.addCleanup(server.server_close); self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"
        payload = {"codes": ["600900"], "reference": "600900", "anchorDate": self.anchor, "adjust": "none"}
        with urlopen(Request(base + "/api/stock-comparison/baseline-stats", data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})) as response:
            result = json.load(response)
            self.assertEqual(result["anchorDate"], self.anchor)
            self.assertEqual(result["segmentRanges"]["10"]["before"], {"start": self.days[15], "end": self.days[20], "days": 5})
            self.assertIsNotNone(result["rows"][0]["windows"]["10"]["before"]["segmentReturnPct"])
        with urlopen(base + "/comparison-baseline-stats.js") as response:
            self.assertIn(b"createComparisonBaselineStats", response.read())
        for n in (1, 7, 20, 3840):
            with self.subTest(days=n), urlopen(Request(base + "/api/stock-comparison/baseline-stats",
                    data=json.dumps({**payload, "days": n}).encode(), headers={"Content-Type": "application/json"})) as response:
                result = json.load(response)
                self.assertEqual(set(result["ranges"]), {str(n)})
                self.assertEqual(result["segmentRanges"][str(n)]["before"]["days"], min(5, n))
        for invalid in (0, 3841, True, "7", 7.5):
            with self.subTest(days=invalid), self.assertRaises(HTTPError) as raised:
                urlopen(Request(base + "/api/stock-comparison/baseline-stats", data=json.dumps({**payload, "days": invalid}).encode(),
                                headers={"Content-Type": "application/json"}))
            self.assertEqual(raised.exception.code, 422)
            self.assertIn("1—3840", json.load(raised.exception)["error"])
        payload.update(anchorMode="onOrBefore", anchorDate="2026-02-08")
        with urlopen(Request(base + "/api/stock-comparison/baseline-stats", data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})) as response:
            result = json.load(response)
            self.assertEqual(result["requestedAnchorDate"], "2026-02-08")
            self.assertEqual(result["anchorDate"], "2026-02-06")


if __name__ == "__main__":
    unittest.main()
