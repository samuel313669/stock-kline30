import _bootstrap  # noqa: F401
import datetime as dt
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import struct
import tempfile
import threading
import types
import unittest
from unittest.mock import Mock, patch
import urllib.request

from market_data import DataError, TZ
from quotes import Quotes, SLOTS


def daily(day, close=1000, volume=100, amount=1000):
    return struct.pack("<IIIIIfII", int(day.replace("-", "")), close, close + 100, close - 100, close, amount, volume, 0)


def minute(day, clock, close=11, volume=100, amount=1000):
    date = dt.date.fromisoformat(day)
    return struct.pack("<HHfffffII", (date.year - 2004) * 2048 + date.month * 100 + date.day,
                       clock, close, close + 1, close - 1, close, amount, volume, 0)


class QuoteTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.stocks = [{"key": "000001", "code": "000001.SZ", "exchange": "sz", "name": "甲"},
                       {"key": "000002", "code": "000002.SZ", "exchange": "sz", "name": "乙"}]
        self.provider = types.SimpleNamespace(home=self.home, cache_dir=self.home / "factors", catalog=lambda: {"stocks": self.stocks},
                                              stock=Mock(side_effect=AssertionError("K线读取")), factors=Mock(side_effect=AssertionError("联网因子")))
        self.clock = dt.datetime(2026, 1, 5, 10, tzinfo=TZ)
        self.path = self.home / "factors.sqlite"
        self.quotes = Quotes(self.provider, factor_path=self.path, clock=lambda: self.clock)
        self.write("lday", "000001", daily("2025-12-31") + daily("2026-01-05", 1200))

    def write(self, directory, key, data):
        path = self.home / "vipdoc/sz" / directory / ("sz" + key + (".day" if directory == "lday" else ".lc5"))
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return path

    def query(self, *keys, refresh=False):
        return self.quotes.query({"codes": [{"key": key} for key in (keys or ("000001",))], "refresh": refresh})["rows"]

    def factors(self, code="000001.SZ", fetched="2026-01-05T18:00:00+08:00", **values):
        for year in {day[:4] for day in values}:
            path = self.provider.cache_dir / f"{code}-{year}.json"
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(json.dumps({"source": "Tushare", "code": code, "fetchedAt": fetched,
                                        "factors": {day: value for day, value in values.items() if day.startswith(year)}}), encoding="utf-8")

    def test_daily_must_be_closed_and_latest_minute_wins_until_daily_tie(self):
        self.write("fzline", "000001", b"".join(minute("2026-01-05", m) for m in SLOTS))
        row = self.query()[0]
        self.assertEqual((row["source"], row["asOf"], row["latest"], row["volume"]), ("minute", "2026-01-05T10:00:00+08:00", 11, 600))
        self.clock = self.clock.replace(hour=15)
        row = self.query()[0]
        self.assertEqual((row["source"], row["latest"]), ("daily", 12))

    def test_cross_year_ex_rights_reference_and_original_prices(self):
        self.clock = self.clock.replace(hour=16)
        self.factors(**{"2025-12-31": 1, "2026-01-05": 2})
        row = self.query()[0]
        self.assertEqual((row["latest"], row["open"], row["previousDate"], row["previousClose"], row["change"], row["changePct"]),
                         (12, 12, "2025-12-31", 5, 7, 140))
        self.assertEqual(row["units"]["volume"], "股")
        self.assertEqual(row["amplitude"], 40)
        self.assertEqual(row["units"]["amplitude"], "%")
        self.provider.stock.assert_not_called()
        self.provider.factors.assert_not_called()

    def test_missing_factors_or_previous_close_keep_other_fields(self):
        self.clock = self.clock.replace(hour=16)
        row = self.query()[0]
        self.assertEqual(row["latest"], 12)
        for field in ("previousClose", "change", "changePct", "amplitude"):
            self.assertIsNone(row[field])
            self.assertIn("因子", row["missing"][field])
        self.write("lday", "000001", daily("2026-01-05"))
        self.assertIn("上一", self.query()[0]["missing"]["previousClose"])

    def test_minute_gaps_preserve_last_and_known_open_without_fabricating_totals(self):
        self.write("fzline", "000001", b"".join(minute("2026-01-05", m) for m in (575, 585, 600)))
        row = self.query()[0]
        self.assertEqual((row["latest"], row["open"]), (11, 11))
        for field in ("high", "low", "volume", "amount"):
            self.assertIsNone(row[field])
            self.assertIn("缺段", row["missing"][field])
        self.write("fzline", "000001", minute("2026-01-05", 600))
        self.assertIsNone(self.query()[0]["open"])

    def test_future_records_become_available_without_file_change(self):
        self.write("fzline", "000001", minute("2026-01-05", 575, 11) + minute("2026-01-05", 580, 13) + minute("2027-01-05", 575, 90))
        self.clock = self.clock.replace(hour=9, minute=35)
        self.assertEqual(self.query()[0]["latest"], 11)
        self.clock = self.clock.replace(minute=40)
        self.assertEqual(self.query()[0]["latest"], 13)
        self.assertEqual(self.query()[0]["asOf"], "2026-01-05T09:40:00+08:00")

    def test_latest_date_matches_full_quotes_with_duplicates_invalid_prices_and_cutoffs(self):
        import random
        rng = random.Random(4319)
        days = ["2025-12-30", "2025-12-31", "2026-01-05", "2026-01-06"]
        clocks = [dt.datetime.fromisoformat(value + "+08:00") for value in
                  ("2025-12-29T16:00", "2026-01-05T09:34", "2026-01-05T09:35", "2026-01-05T10:00",
                   "2026-01-05T14:59", "2026-01-05T15:00", "2026-01-06T10:00", "2026-03-01T16:00")]
        for sample in range(24):
            daily_rows = [daily(rng.choice(days + ["2026-02-30"]), close=rng.choice([100, 1000, 1200])) for _ in range(12)]
            minute_rows = []
            for _ in range(30):
                row = list(struct.unpack("<HHfffffII", minute(rng.choice(days), rng.choice([575, 580, 600, 900, 901]))))
                if rng.random() < .4:
                    row[rng.choice([2, 3, 4, 5])] = rng.choice([0, -1, float("inf"), float("nan")])
                minute_rows.append(struct.pack("<HHfffffII", *row))
            self.write("lday", "000001", b"".join(daily_rows))
            self.write("fzline", "000001", b"".join(minute_rows))
            for clock in clocks:
                full = Quotes(self.provider, factor_path=self.path)
                try:
                    expected = full._raw(self.stocks[0], clock, True)["date"]
                except DataError:
                    expected = None
                actual = self.quotes.latest_date(self.stocks[0], clock)
                self.assertEqual(actual[3], expected, (sample, clock))
                self.assertLessEqual(actual[1], clock)
                self.assertGreater(actual[2], clock)
        self.provider.stock.assert_not_called()
        self.provider.factors.assert_not_called()

    def test_latest_date_shares_quote_snapshot_and_does_not_cache_read_failure(self):
        self.write("fzline", "000001", minute("2026-01-05", 575))
        row = self.query()[0]
        with patch.object(self.quotes, "_read", side_effect=AssertionError("quote snapshot was reread")):
            self.assertEqual(self.quotes.latest_date(self.stocks[0], self.clock)[3], row["date"])
        self.quotes._raw_cache.clear()
        reader = self.quotes._read

        def failing(path, dtype):
            if path.suffix == ".lc5":
                raise OSError("temporary read failure")
            return reader(path, dtype)

        with patch.object(self.quotes, "_read", side_effect=failing):
            snapshot = self.quotes.latest_date(self.stocks[0], self.clock)
        self.assertEqual(snapshot[3], "2025-12-31")
        self.assertEqual(snapshot[1], snapshot[2])
        self.assertEqual(self.quotes.latest_date(self.stocks[0], self.clock)[3], "2026-01-05")

    def test_file_updates_refresh_and_partial_failure(self):
        self.clock = self.clock.replace(hour=16)
        self.assertEqual(self.query()[0]["latest"], 12)
        self.write("lday", "000001", daily("2026-01-05", 1400))
        rows = self.query("000002", "000001", "missing", "index-industry-equal-X1")
        self.assertEqual(rows[1]["latest"], 14)
        self.assertTrue(rows[0]["missing"])
        self.assertIn("合成", rows[3]["missing"]["latest"])
        self.assertEqual(self.query(refresh=True)[0]["latest"], 14)

    def test_shared_and_json_factors_resolve_by_timestamp_and_value_updates(self):
        self.clock = self.clock.replace(hour=16)
        self.factors(**{"2025-12-31": 1, "2026-01-05": 2})
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("CREATE TABLE factors(code,date,value,fetched,PRIMARY KEY(code,date))")
            db.executemany("INSERT INTO factors VALUES (?,?,?,?)", [("000001.SZ", day, value, "2026-01-05T18:00:00+08:00") for day, value in (("2025-12-31", 1), ("2026-01-05", 4))])
        self.assertEqual(self.query()[0]["previousClose"], 2.5)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("UPDATE factors SET value=5 WHERE date='2026-01-05'")
        self.assertEqual(self.query()[0]["previousClose"], 2)
        self.factors(fetched="2026-01-06T10:00:00+08:00", **{"2025-12-31": 1, "2026-01-05": 2})
        self.assertEqual(self.query()[0]["previousClose"], 5)
        path = self.provider.cache_dir / "days/2026-01-05.json"
        path.parent.mkdir()
        path.write_text(json.dumps({"source": "Tushare", "date": "2026-01-05", "fetchedAt": "2026-01-07T00:00:00+08:00", "factors": {"000001.SZ": 10}}), encoding="utf-8")
        self.assertEqual(self.query()[0]["previousClose"], 1)

    def test_dense_and_sparse_factor_queries_exclude_unrequested_dates_and_keep_priority(self):
        start = dt.date(2025, 1, 1)
        days = [(start + dt.timedelta(days=i)).isoformat() for i in range(80)]
        sparse = [(start + dt.timedelta(days=i * 100)).isoformat() for i in range(40)]
        needs = {"000001.SZ": set(days[::2]), "000002.SZ": set(sparse)}
        self.factors(**{day: 3 for day in days})
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("CREATE TABLE factors(code,date,value,fetched,PRIMARY KEY(code,date))")
            db.executemany("INSERT INTO factors VALUES (?,?,?,?)", [
                ("000001.SZ", day, 2, "2026-01-05T18:00:00+08:00") for day in days])
            db.executemany("INSERT INTO factors VALUES (?,?,?,?)", [
                ("000002.SZ", day, -1 if i == 1 else 4, "2026-01-05T18:00:00+08:00") for i, day in enumerate(sparse)])
            db.execute("INSERT INTO factors VALUES (?,?,?,?)", ("000002.SZ", days[1], 99, "2026-01-06T18:00:00+08:00"))
        result = self.quotes._factors(needs)
        expected = {("000001.SZ", day): 2 for day in days[::2]}
        expected.update({("000002.SZ", day): 4 for i, day in enumerate(sparse) if i != 1})
        self.assertEqual(result, expected)
        self.factors(fetched="2026-01-06T18:00:00+08:00", **{day: 3 for day in days})
        self.assertEqual(self.quotes._factors(needs)[("000001.SZ", days[0])], 3)

    def test_raw_index_needs_no_factors(self):
        self.clock = self.clock.replace(hour=16)
        self.quotes.boards = types.SimpleNamespace(catalog=lambda: {"indices": [{"id": "sz:000001", **self.stocks[0]}]})
        row = self.query("index-sz-000001")[0]
        self.assertEqual((row["previousClose"], row["changePct"]), (10, 20))
        self.assertEqual(row["units"]["price"], "点")
        self.assertEqual(row["amplitude"], 20)

    def test_amplitude_uses_unrounded_quote_reference_and_reports_units(self):
        self.clock = self.clock.replace(hour=16)
        self.factors(**{"2025-12-31": 3, "2026-01-05": 7})
        result = self.quotes.query({"codes": [{"key": "000001"}]})
        row = result["rows"][0]
        self.assertAlmostEqual(row["amplitude"], 2 / (10 * 3 / 7) * 100)
        self.assertNotEqual(row["amplitude"], round(row["amplitude"], 2))
        self.assertEqual(result["units"]["amplitude"], "%")

    def test_amplitude_is_zero_for_flat_day_and_missing_for_incomplete_intraday(self):
        self.factors(**{"2025-12-31": 1, "2026-01-05": 1})
        self.write("fzline", "000001", minute("2026-01-05", 575) + minute("2026-01-05", 585))
        row = self.query()[0]
        self.assertIsNone(row["amplitude"])
        self.assertIn("缺段", row["missing"]["amplitude"])
        self.write("fzline", "000001", minute("2026-01-05", 575))
        self.assertAlmostEqual(self.query()[0]["amplitude"], 20)
        self.clock = self.clock.replace(hour=16)
        self.write("lday", "000001", daily("2025-12-31") + struct.pack("<IIIIIfII", 20260105, 1000, 1000, 1000, 1000, 1000, 100, 0))
        self.assertEqual(self.query()[0]["amplitude"], 0)

    def test_minute_previous_close_can_use_prior_completed_day_even_if_incomplete(self):
        self.write("lday", "000001", b"")
        self.write("fzline", "000001", minute("2025-12-31", 900, 10) + minute("2026-01-05", 575, 11))
        self.factors(**{"2025-12-31": 1, "2026-01-05": 1})
        self.assertEqual(self.query()[0]["previousClose"], 10)

    def test_minute_close_between_daily_dates_supplies_previous_close(self):
        self.clock = self.clock.replace(hour=16)
        self.write("lday", "000001", daily("2025-12-29", 800) + daily("2025-12-30", 900) + daily("2026-01-05", 1200))
        self.write("fzline", "000001", minute("2026-01-05", 900, 99) + minute("2025-12-31", 900, 10)
                   + minute("2025-12-30", 900, 88))
        self.factors(**{"2025-12-31": 1, "2026-01-05": 1})
        row = self.query()[0]
        self.assertEqual((row["source"], row["latest"], row["previousDate"], row["previousClose"]),
                         ("daily", 12, "2025-12-31", 10))

    def test_duplicate_daily_dates_keep_older_minute_previous_close(self):
        self.clock = self.clock.replace(hour=16)
        self.write("lday", "000001", daily("2026-01-05", 1100) * 2 + daily("2026-01-05", 1200))
        self.write("fzline", "000001", minute("2025-12-31", 900, 10) + minute("2026-01-05", 900, 99))
        self.factors(**{"2025-12-31": 1, "2026-01-05": 1})
        row = self.query()[0]
        self.assertEqual((row["latest"], row["previousClose"]), (12, 10))

    def test_newer_intraday_quote_uses_latest_daily_close_as_previous(self):
        self.clock = self.clock.replace(day=6)
        self.write("fzline", "000001", minute("2025-12-31", 900, 99) + minute("2026-01-05", 900, 88)
                   + minute("2026-01-06", 575, 13))
        self.factors(**{"2026-01-05": 1, "2026-01-06": 1})
        row = self.query()[0]
        self.assertEqual((row["source"], row["latest"], row["previousDate"], row["previousClose"]),
                         ("minute", 13, "2026-01-05", 12))

    def test_daily_preference_preserves_corrupt_minute_file_warning(self):
        self.clock = self.clock.replace(hour=16)
        self.write("fzline", "000001", minute("2026-01-05", 900) + b"partial")
        row = self.query()[0]
        self.assertEqual((row["source"], row["latest"]), ("daily", 12))
        self.assertIn("不完整", row["warnings"][0])

    def test_unsorted_duplicate_minute_slots_use_last_record_and_wide_volume(self):
        self.write("fzline", "000001", minute("2026-01-05", 580, 12, 4294967295)
                   + minute("2026-01-05", 575, 11, 4294967295) + minute("2026-01-05", 580, 13, 4294967295))
        row = self.query()[0]
        self.assertEqual((row["latest"], row["open"], row["high"], row["low"], row["volume"], row["amount"]),
                         (13, 11, 14, 10, 8589934590, 2000))
        self.write("fzline", "000001", minute("2026-01-05", 575, 11) + minute("2026-01-05", 580, 12)
                   + minute("2026-01-05", 580, float("nan")) + minute("2026-01-05", 585, 13))
        row = self.query()[0]
        self.assertEqual(row["latest"], 13)
        self.assertIsNone(row["volume"])
        self.assertIn("缺段", row["missing"]["volume"])

    def test_invalid_amount_preserves_prices_and_invalid_dates_are_skipped(self):
        self.write("fzline", "000001", minute("2026-01-05", 575, 11, amount=float("inf")))
        row = self.query()[0]
        self.assertEqual((row["latest"], row["volume"]), (11, 100))
        self.assertIsNone(row["amount"])
        self.clock = self.clock.replace(hour=16)
        invalid = struct.pack("<IIIIIfII", 20251301, 1000, 1100, 900, 1000, 1000, 100, 0)
        self.write("lday", "000001", daily("2025-12-31") + invalid + daily("2026-01-05", amount=-1))
        row = self.query()[0]
        self.assertEqual((row["date"], row["source"], row["latest"]), ("2026-01-05", "daily", 10))
        self.assertIsNone(row["amount"])

    def test_minute_summary_reuses_covered_file_and_invalidates_on_change(self):
        path = self.write("fzline", "000001", minute("2026-01-05", 900, 99))
        self.query()  # The daily close and the last minute slot are still in the future.
        self.clock = self.clock.replace(hour=16)
        original_read = self.quotes._read
        with patch.object(self.quotes, "_read", wraps=original_read) as read:
            self.assertEqual(self.query()[0]["source"], "daily")
            self.assertEqual([call.args[0].suffix for call in read.call_args_list], [".day"])
            read.reset_mock()
            self.query(refresh=True)
            self.assertEqual([call.args[0].suffix for call in read.call_args_list], [".day", ".lc5"])
        path.write_bytes(path.read_bytes() + b"partial")
        row = self.query()[0]
        self.assertIn("不完整", row["warnings"][0])

    def test_minute_summary_keeps_uncovered_previous_day_and_backward_cutoffs(self):
        self.clock = self.clock.replace(hour=16)
        self.write("lday", "000001", daily("2025-12-29") + daily("2026-01-05", 1200))
        self.write("fzline", "000001", minute("2025-12-31", 900, 10) + minute("2026-01-05", 575, 11))
        self.factors(**{"2025-12-31": 1, "2026-01-05": 1})
        self.assertEqual(self.query()[0]["previousDate"], "2025-12-31")
        self.clock = self.clock.replace(day=6)
        self.assertEqual(self.query()[0]["previousDate"], "2025-12-31")
        self.clock = self.clock.replace(day=5, hour=10)
        row = self.query()[0]
        self.assertEqual((row["source"], row["latest"], row["previousDate"]), ("minute", 11, "2025-12-31"))

    def test_validation_and_invalid_factors(self):
        for payload in ({"codes": None}, {"codes": [{}] * 6001}, {"codes": [], "refresh": 1}):
            with self.assertRaises(DataError):
                self.quotes.query(payload)
        self.clock = self.clock.replace(hour=16)
        self.factors(**{"2025-12-31": -1, "2026-01-05": 2})
        self.assertIsNone(self.query()[0]["previousClose"])
        self.assertEqual(self.quotes.query({"codes": [None, "000001", {"key": []}]})["rows"][0]["latest"], None)

    def test_http_batch_is_local_only_and_never_starts_statistics(self):
        from server import LocalHTTPServer, make_handler
        statistics = Mock(clock=lambda: self.clock)
        indicators = Mock(path=self.path)
        handler = make_handler(self.provider, statistics=statistics, periods=Mock(), indicators=indicators, stock_events=Mock())
        with LocalHTTPServer(("127.0.0.1", 0), handler) as server:
            worker = threading.Thread(target=server.serve_forever, daemon=True)
            worker.start()
            try:
                with patch("factor_sync.fetch_day_factors", side_effect=AssertionError("联网因子")) as fetch, \
                        patch("market_data.MarketData.factors", side_effect=AssertionError("下载因子")) as factors:
                    request = urllib.request.Request(f"http://127.0.0.1:{server.server_port}/api/quotes/query",
                                                     data=json.dumps({"codes": [{"key": "000001"}, {"key": "000002"}, {"key": "index-industry-equal-X1"}]}).encode(),
                                                     headers={"Content-Type": "application/json"})
                    with urllib.request.urlopen(request) as response:
                        result = json.load(response)
                        self.assertEqual(response.status, 200)
                    self.assertEqual(len(result["rows"]), 3)
                    self.assertIsNotNone(result["rows"][0]["latest"])
                    self.assertIsNone(result["rows"][1]["latest"])
                    fetch.assert_not_called()
                    factors.assert_not_called()
                    statistics.start.assert_not_called()
                    indicators.start.assert_not_called()
                    self.provider.stock.assert_not_called()
                    self.provider.factors.assert_not_called()
            finally:
                server.shutdown()
                worker.join()


if __name__ == "__main__":
    unittest.main()
