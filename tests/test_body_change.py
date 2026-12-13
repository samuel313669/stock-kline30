import _bootstrap  # noqa: F401
import struct
import unittest

import test_quotes as fixtures
import test_quote_analysis as analysis_fixtures


def body_day(day, opening, close):
    return struct.pack("<IIIIIfII", int(day.replace("-", "")), opening,
                       max(opening, close) + 100, max(0, min(opening, close) - 100), close, 1000, 100, 0)


class BodyQuoteTests(unittest.TestCase):
    setUp = fixtures.QuoteTests.setUp
    write = fixtures.QuoteTests.write
    query = fixtures.QuoteTests.query
    factors = fixtures.QuoteTests.factors

    def test_body_quotes_need_no_previous_close_or_factor_and_keep_signed_raw_precision(self):
        self.clock = self.clock.replace(hour=16)
        for close in (1200, 800, 1000, 1001):
            with self.subTest(close=close):
                self.write("lday", "000001", body_day("2026-01-05", 1000, close))
                row = self.query(refresh=True)[0]
                self.assertAlmostEqual(row["bodyChangePct"], (close / 1000 - 1) * 100)
                self.assertIsNone(row["changePct"])
                self.assertNotIn("bodyChangePct", row["missing"])
        self.provider.stock.assert_not_called()
        self.provider.factors.assert_not_called()

    def test_body_quote_is_available_when_previous_factor_is_missing_and_invalid_open_stays_blank(self):
        self.clock = self.clock.replace(hour=16)
        self.write("lday", "000001", fixtures.daily("2025-12-31") + body_day("2026-01-05", 1000, 1200))
        row = self.query()[0]
        self.assertIsNone(row["changePct"])
        self.assertAlmostEqual(row["bodyChangePct"], 20)
        self.write("lday", "000001", body_day("2026-01-05", 0, 1200))
        invalid = self.query(refresh=True)[0]
        self.assertIsNone(invalid["bodyChangePct"])
        self.assertIn("bodyChangePct", invalid["missing"])


class BodyAnalysisTests(unittest.TestCase):
    setUp = analysis_fixtures.QuoteAnalysisTests.setUp
    write = fixtures.QuoteTests.write
    factors = fixtures.QuoteTests.factors
    run_job = analysis_fixtures.QuoteAnalysisTests.run_job

    def test_body_window_does_not_require_previous_close_factor_and_cache_refreshes(self):
        target = self.days[40]
        self.factors(**{day: 1 if i < 39 else 2 for i, day in enumerate(self.days) if i != 37})
        for adjustment in ("qfq", "hfq"):
            with self.subTest(adjustment=adjustment):
                _, row = self.run_job(date=target, adjust=adjustment, fields=["windows"])
                self.assertIsNone(row["windows"]["3"]["changePct"])
                self.assertAlmostEqual(row["windows"]["3"]["bodyChangePct"], (14 * 2 / 13.8 - 1) * 100)
                self.assertIn("window:3:changePct", row["missing"])
                self.assertNotIn("window:3:bodyChangePct", row["missing"])
                cached, same = self.run_job(date=target, adjust=adjustment, fields=["windows"])
                self.assertEqual(cached["cached"], 1)
                self.assertEqual(row, same)
        self.factors(**{day: 1 if i < 39 else 2 for i, day in enumerate(self.days) if i != 38})
        _, row = self.run_job(date=target, adjust="qfq", fields=["windows"])
        self.assertIsNone(row["windows"]["3"])
        self.assertIn("window:3", row["missing"])
        self.provider.stock.assert_not_called()
        self.provider.factors.assert_not_called()

    def test_one_day_history_has_body_and_insufficient_long_windows_remain_missing(self):
        target = self.days[-1]
        self.write("lday", "000001", body_day(target, 1000, 1100))
        _, row = self.run_job(date=target, fields=["windows"])
        self.assertAlmostEqual(row["windows"]["1"]["bodyChangePct"], 10)
        self.assertIsNone(row["windows"]["1"]["changePct"])
        self.assertIsNone(row["windows"]["prev"])
        self.assertIsNone(row["windows"]["3"])
