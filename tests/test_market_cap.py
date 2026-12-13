import _bootstrap  # noqa: F401
import datetime as dt
import os
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import Mock, patch

from market_cap import MarketCaps, read_total_shares
from market_data import DataError, MarketData, TZ
from stock_comparison import StockComparison
from test_board_indices import daily


def shares_dbf(rows, fields=None):
    fields = fields or [("GPDM", 6), ("SC", 1), ("GXRQ", 8), ("ZGB", 14)]
    header_size, record_size = 33 + 32 * len(fields), 1 + sum(size for _, size in fields)
    blob = bytearray(header_size)
    blob[0] = 3
    struct.pack_into("<IHH", blob, 4, len(rows), header_size, record_size)
    for i, (name, size) in enumerate(fields):
        offset = 32 + i * 32
        blob[offset:offset + len(name)] = name.encode("ascii")
        blob[offset + 11] = ord("C" if name in ("SC", "GPDM") else "N")
        blob[offset + 16] = size
    blob[-1] = 13
    for row in rows:
        blob.extend(b"*" if row.get("deleted") else b" ")
        for name, size in fields:
            blob.extend(str(row.get(name, "")).encode("ascii").rjust(size))
    return bytes(blob) + b"\x1a"


class MarketCapTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.base = self.home / "T0002/hq_cache/base.dbf"
        self.base.parent.mkdir(parents=True)
        self.stock = dict(key="600900", code="600900.SH", exchange="sh", name="测试")
        self.clock = dt.datetime(2026, 1, 7, 16, tzinfo=TZ)
        self.path = self.home / "vipdoc/sh/lday/sh600900.day"
        self.path.parent.mkdir(parents=True)
        self.base.write_bytes(shares_dbf([dict(SC="1", GPDM="600900", ZGB="20000.25", GXRQ="20260101")]))
        self.write_prices()
        self.caps = MarketCaps(self.home)

    def write_prices(self, latest=1200):
        self.path.write_bytes(b"".join(daily(day, price) for day, price in
                                     [("2026-01-05", 1000), ("2026-01-06", 1100), ("2026-01-07", latest), ("2026-01-08", 1900)]))

    def row(self, **kwargs):
        return self.caps.rows([self.stock], kwargs.pop("clock", self.clock), **kwargs)[0]

    def manager(self):
        provider = MarketData(self.home, self.home / "factors")
        provider.catalog = lambda: {"stocks": [self.stock]}
        provider.factors = Mock(return_value=({"2026-01-05": 1, "2026-01-06": 2, "2026-01-07": 2}, {}))
        return StockComparison(provider, lambda: self.clock)

    def test_current_total_cap_is_raw_price_times_ten_thousand_shares_and_files_stay_read_only(self):
        before = self.base.read_bytes(), self.path.read_bytes()
        row = self.row()
        self.assertEqual(row["totalShares"], 200002500)
        self.assertEqual(row["price"], 12)
        self.assertEqual(row["totalMarketCap"], 2400030000)
        self.assertEqual(row["priceDate"], "2026-01-07")
        self.assertEqual(row["sharesDate"], "2026-01-01")
        self.assertEqual(row["reason"], "")
        self.assertEqual(before, (self.base.read_bytes(), self.path.read_bytes()))

    def test_price_cache_expires_at_beijing_close_and_new_day(self):
        row = self.row(clock=self.clock.replace(hour=14, minute=59))
        self.assertEqual(row["priceDate"], "2026-01-06")
        self.assertEqual(self.row(clock=self.clock.replace(hour=15))["priceDate"], "2026-01-07")
        self.assertEqual(self.row(clock=self.clock + dt.timedelta(days=1))["priceDate"], "2026-01-08")

    def test_price_and_share_file_changes_invalidate_cached_cap(self):
        self.assertEqual(self.row()["price"], 12)
        self.write_prices(1400)
        self.assertEqual(self.row()["price"], 14)
        old = self.base.stat()
        self.base.write_bytes(shares_dbf([dict(SC="1", GPDM="600900", ZGB="30000.25", GXRQ="20260102")]))
        os.utime(self.base, ns=(old.st_atime_ns, old.st_mtime_ns + 1000000000))
        row = self.row()
        self.assertEqual(row["totalMarketCap"], 300002500 * 14)
        self.assertEqual(row["sharesDate"], "2026-01-02")

    def test_unchanged_files_reuse_price_and_share_reads_but_refresh_rechecks(self):
        self.row()
        with patch.object(Path, "read_bytes", side_effect=AssertionError("cache must avoid reading files")):
            self.assertEqual(self.row()["price"], 12)
        with patch("market_cap.read_total_shares", wraps=read_total_shares) as read:
            self.row(refresh=True)
            self.assertEqual(read.call_count, 1)

    def test_missing_and_invalid_share_samples_have_explicit_reasons_and_recover(self):
        for value in ("0", "-1", "nan", "inf", "bad"):
            self.base.write_bytes(shares_dbf([dict(SC="1", GPDM="600900", ZGB=value, GXRQ="20260101")]))
            row = self.row(refresh=True)
            self.assertIsNone(row["totalMarketCap"])
            self.assertIn("股本", row["reason"])
        self.base.unlink()
        self.assertIn("缺少", self.row()["reason"])
        self.base.write_bytes(shares_dbf([dict(SC="1", GPDM="600900", ZGB="20000.25", GXRQ="20260101")]))
        self.assertEqual(self.row()["price"], 12)

    def test_descriptor_order_three_markets_deleted_and_conflicting_records(self):
        rows = [dict(SC=str(i), GPDM="600900", ZGB=str(i + 1), GXRQ="20260101") for i in range(3)]
        rows.append(dict(SC="1", GPDM="600900", ZGB="999", GXRQ="20260101", deleted=True))
        self.base.write_bytes(shares_dbf(rows, [("ZGB", 14), ("GXRQ", 8), ("SC", 1), ("GPDM", 6)]))
        parsed = read_total_shares(self.base)
        self.assertEqual([parsed[(exchange, "600900")]["totalShares"] for exchange in ("sz", "sh", "bj")], [10000, 20000, 30000])
        rows.append(dict(SC="1", GPDM="600900", ZGB="4", GXRQ="20260101"))
        self.base.write_bytes(shares_dbf(rows))
        self.assertIn("冲突", self.row(refresh=True)["reason"])

    def test_invalid_structure_future_shares_missing_stock_and_indices_are_not_substituted(self):
        self.base.write_bytes(self.base.read_bytes()[:-40])
        self.assertIsNone(self.row()["totalMarketCap"])
        self.base.write_bytes(shares_dbf([dict(SC="1", GPDM="600900", ZGB="1", GXRQ="20260108")]))
        self.assertIn("晚于", self.row(refresh=True)["reason"])
        self.base.write_bytes(shares_dbf([dict(SC="0", GPDM="600900", ZGB="1", GXRQ="20260101")]))
        self.assertIn("没有", self.row(refresh=True)["reason"])
        index = {**self.stock, "key": "index-sh-881001", "instrumentType": "industry-index"}
        self.assertIn("指数", self.caps.rows([index], self.clock)[0]["reason"])

    def test_unordered_prices_duplicates_and_irrelevant_old_invalid_prices(self):
        old_bad = struct.pack("<IIIIIfII", 19990101, 0, 0, 0, 0, 0, 0, 0)
        self.path.write_bytes(old_bad + daily("2026-01-07", 1200) + daily("2026-01-05", 1000)
                              + daily("2026-01-07", 1300) + daily("2026-01-08", 1900))
        self.assertEqual(self.row()["price"], 13)
        self.path.write_bytes(self.path.read_bytes() + b"broken")
        self.assertIsNone(self.row()["totalMarketCap"])
        self.write_prices()
        self.assertEqual(self.row()["price"], 12)

    def test_query_cap_is_independent_of_adjustment_window_and_curve_failure(self):
        manager = self.manager()
        for mode in ("none", "qfq", "hfq"):
            payload = dict(codes=["600900"], period="day", adjust=mode,
                           timeline=["2026-01-05 15:00", "2026-01-06 15:00"], includeMarketCaps=True)
            result = manager.query(payload)
            self.assertEqual(result["marketCaps"][0]["totalMarketCap"], 2400030000)
            self.assertEqual(result["marketCaps"][0]["priceDate"], "2026-01-07")
            self.assertEqual(len(result["series"]), 1)
        payload["timeline"] = ["2026-01-04 15:00"]
        result = manager.query(payload)
        self.assertEqual(len(result["issues"]), 1)
        self.assertEqual(result["marketCaps"][0]["price"], 12)
        payload["includeMarketCaps"] = "true"
        with self.assertRaisesRegex(DataError, "布尔值"):
            manager.query(payload)

    def test_cycle_query_includes_same_caps_and_old_requests_remain_compatible(self):
        from cycle_periods import resolve
        manager = self.manager()
        payload = dict(codes=["600900"], period="day", adjust="none", timeline=["2026-01-05 15:00"])
        self.assertNotIn("marketCaps", manager.query(payload))
        with patch("market_data.now", return_value=self.clock):
            _, intervals, context = resolve(manager.provider,
                dict(reference="600900", basePeriod="day", basis="close", adjust="none"),
                "none", boards=manager.boards, clock=self.clock)
            result = manager.query({**payload, "period": "cycle", "includeMarketCaps": True,
                                    "timeline": [row["end"] for row in intervals], "cycleContext": context})
        self.assertEqual(len(result["series"]), 1)
        self.assertEqual(result["marketCaps"][0]["price"], 12)


if __name__ == "__main__":
    unittest.main()
