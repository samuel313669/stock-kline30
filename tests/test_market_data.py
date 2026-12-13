import _bootstrap  # noqa: F401
import datetime as dt
import json
from pathlib import Path
import struct
import tempfile
import types
import unittest
from unittest.mock import patch

from market_data import DataError, MarketData, TZ, adjust_bars, now, read_minute_bars, read_tnf


def minute(day, clock, prices=(10, 12, 9, 11), volume=100, amount=1000):
    packed = (day.year - 2004) * 2048 + day.month * 100 + day.day
    return struct.pack("<HHfffffII", packed, clock, *prices, amount, volume, 0)


class AggregationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / "test.lc5"
        self.day = dt.date(2026, 1, 5)
        self.as_of = dt.datetime(2026, 9, 25, 15, tzinfo=TZ)

    def read(self, records, as_of=None):
        self.path.write_bytes(b"".join(records))
        return read_minute_bars(self.path, 2026, as_of or self.as_of)

    def test_ohlcv_aggregation_not_average_or_rescaled_volume(self):
        prices = [(10, 12, 9, 11), (11, 13, 10, 12), (12, 14, 11, 13),
                  (13, 15, 12, 14), (14, 16, 13, 15), (15, 17, 14, 16)]
        bars, incomplete = self.read([minute(self.day, m, p, (i + 1) * 100)
                                      for i, (m, p) in enumerate(zip(range(575, 601, 5), prices))])
        self.assertEqual(bars, [["2026-01-05", "10:00", 10, 17, 9, 16, 2100, 6000]])
        self.assertEqual(incomplete, 0)

    def test_missing_interval_is_not_filled_or_joined_to_next_bucket(self):
        records = [minute(self.day, m) for m in range(575, 631, 5) if m != 580]
        bars, incomplete = self.read(records)
        self.assertEqual([b[1] for b in bars], ["10:30"])
        self.assertEqual(incomplete, 1)

    def test_lunch_boundary_and_year_future_filter(self):
        records = [minute(self.day, m) for m in [*range(665, 691, 5), *range(785, 811, 5)]]
        records += [minute(dt.date(2025, 12, 31), m) for m in range(575, 601, 5)]
        records += [minute(dt.date(2026, 12, 31), m) for m in range(575, 601, 5)]
        bars, _ = self.read(records)
        self.assertEqual([b[1] for b in bars], ["11:30", "13:30"])

    def test_current_unfinished_candle_and_duplicates(self):
        records = [minute(self.day, m) for m in range(575, 601, 5)]
        records.append(minute(self.day, 600, volume=500))
        bars, _ = self.read(records)
        self.assertEqual(bars[0][6], 1000)
        bars, incomplete = self.read(records, dt.datetime(2026, 1, 5, 9, 59, tzinfo=TZ))
        self.assertEqual(bars, [])
        self.assertEqual(incomplete, 1)

    def test_bad_price_or_partial_file_fails_explicitly(self):
        with self.assertRaises(DataError):
            self.read([minute(self.day, 575, (10, 9, 8, 11))])
        with self.assertRaises(DataError):
            self.read([b"unfinished"])

    def test_unordered_records_and_duplicates_preserve_all_periods_and_next_record(self):
        next_day = self.day + dt.timedelta(days=1)
        for period in (5, 15, 30, 60, 120):
            with self.subTest(period=period):
                records = [minute(day, slot) for day in (self.day, next_day)
                           for slot in (*range(575, 691, 5), *range(785, 901, 5))]
                # Earlier and non-trading future slots still determine when
                # coverage must be checked again, just as in the original reader.
                records += [minute(next_day, 572), minute(next_day, 560)]
                records = records[::2] + list(reversed(records[1::2]))
                records.append(minute(self.day, 600, volume=500))
                self.path.write_bytes(b''.join(records))
                meta = {}
                as_of = dt.datetime(2026, 1, 5, 15, tzinfo=TZ)
                bars, incomplete = read_minute_bars(self.path, 2026, as_of, meta, minutes=period)
                self.assertEqual(incomplete, 0)
                self.assertEqual(len(bars), 240 // period)
                self.assertEqual(sum(bar[6] for bar in bars), 5200)
                self.assertEqual(bars[0][:2], ['2026-01-05', f'{(570 + period) // 60:02}:{(570 + period) % 60:02}'])
                self.assertEqual(bars[-1][:2], ['2026-01-05', '15:00'])
                self.assertEqual(meta['nextRecordAt'], '2026-01-06T09:20:00+08:00')

    def test_invalid_date_in_the_current_year_is_rejected_before_filtering(self):
        packed = (2026 - 2004) * 2048 + 231
        self.path.write_bytes(struct.pack('<HHfffffII', packed, 600, 10, 12, 9, 11, 1000, 100, 0))
        with self.assertRaisesRegex(DataError, '无效日期'):
            read_minute_bars(self.path, 2026, dt.datetime(2026, 1, 5, 15, tzinfo=TZ))

    def test_amount_sums_raw_records_and_duplicates_use_the_last_amount(self):
        records = [minute(self.day, slot, amount=(i + 1) * 100.25) for i, slot in enumerate(range(575, 601, 5))]
        records.append(minute(self.day, 600, amount=1200.5))
        bars, _ = self.read(records)
        self.assertEqual(bars[0][7], sum((i + 1) * 100.25 for i in range(5)) + 1200.5)
        self.assertEqual(bars[0][6], 600)

    def test_invalid_amount_leaves_price_and_volume_available_without_partial_amount(self):
        for amount in (float("nan"), float("inf"), -1):
            with self.subTest(amount=amount):
                records = [minute(self.day, slot, amount=amount if slot == 580 else 1000) for slot in range(575, 601, 5)]
                bars, incomplete = self.read(records)
                self.assertEqual(bars[0][2:7], [10, 12, 9, 11, 600])
                self.assertIsNone(bars[0][7])
                self.assertEqual(incomplete, 0)
        bars, _ = self.read([minute(self.day, slot, amount=0) for slot in range(575, 601, 5)])
        self.assertEqual(bars[0][7], 0)


class AdjustmentTests(unittest.TestCase):
    def setUp(self):
        self.bars = [["2026-01-05", "10:00", 20, 22, 18, 20, 1000],
                     ["2026-01-06", "10:00", 10, 11, 9, 10, 2000]]
        self.factors = {"2026-01-05": 2, "2026-01-06": 4}

    def test_split_is_continuous_in_qfq_and_volume_unchanged(self):
        adjusted = adjust_bars(self.bars, self.factors, "qfq")
        self.assertEqual(adjusted[0][2:], [10, 11, 9, 10, 1000])
        self.assertEqual(adjusted[1], self.bars[1])
        self.assertEqual(self.bars[0][2], 20)
        self.assertEqual(adjust_bars(self.bars, self.factors, "hfq")[0][2:], [40, 44, 36, 40, 1000])
        self.assertEqual(adjust_bars(self.bars, {}, "none"), self.bars)

    def test_missing_factor_does_not_silently_use_raw_or_forward_fill(self):
        with self.assertRaises(DataError):
            adjust_bars(self.bars, {"2026-01-05": 2}, "qfq")

    def test_adjustment_preserves_raw_amount_and_volume(self):
        bars = [bar + [12345.25 * (i + 1)] for i, bar in enumerate(self.bars)]
        for mode in ("qfq", "hfq", "none"):
            self.assertEqual([bar[6:] for bar in adjust_bars(bars, self.factors, mode)], [bar[6:] for bar in bars])


class CatalogAndCacheTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def make_tnf(self, exchange, rows, modern=True):
        path = self.root / f"{exchange}{'s' if modern else 'm'}.tnf"
        size, offset = (360, 31) if modern else (314, 23)
        blob = bytearray(50)
        for code, name in rows:
            record = bytearray(size)
            record[:6] = code.encode("ascii")
            encoded = name.encode("gbk")
            record[offset:offset + len(encoded)] = encoded
            blob.extend(record)
        path.write_bytes(blob)
        return path

    def test_three_markets_filter_non_a_shares_in_both_tnf_versions(self):
        cases = {"sh": [("600900", "长江电力"), ("688001", "科创股"), ("510300", "基金"), ("900001", "B股"), ("000001", "上证指数")],
                 "sz": [("002407", "多氟多"), ("301001", "创业股"), ("399001", "指数"), ("200001", "B股")],
                 "bj": [("920000", "安徽凤凰"), ("830001", "北股"), ("899050", "指数")]}
        for modern in [True, False]:
            for exchange, rows in cases.items():
                found = read_tnf(self.make_tnf(exchange, rows, modern), exchange)
                self.assertEqual([s["key"] for s in found], [rows[0][0], rows[1][0]])
                self.assertEqual(found[0]["name"], rows[0][1])

    def test_factor_cache_identity_coverage_and_failure_fallback(self):
        provider = MarketData(home=self.root, cache_dir=self.root)
        clock = dt.datetime(2026, 1, 6, 18, tzinfo=TZ)
        code, year, day = "002407.SZ", clock.year, "2026-01-05"
        cache = self.root / f"{code}-{year}.json"
        payload = {"source": "Tushare", "code": code, "fetchedAt": clock.isoformat(), "fetchedDate": clock.date().isoformat(), "factors": {day: 2}}
        cache.write_text(json.dumps(payload))
        with patch.dict("os.environ", {}, clear=True), patch('market_data.now', return_value=clock):
            factors, meta = provider.factors(code, year, {day})
            self.assertEqual(factors[day], 2)
            self.assertTrue(meta["factorCache"])
            first_fingerprint = meta["factorCacheFingerprint"]
            self.assertEqual(first_fingerprint, [cache.stat().st_size, cache.stat().st_mtime_ns])
            payload["fetchedDate"] = "2000-01-01"
            payload["fetchedAt"] = "2000-01-01T18:00:00+08:00"
            cache.write_text(json.dumps(payload))
            warning_meta = provider.factors(code, year, {day})[1]
            self.assertIn("factorWarning", warning_meta)
            self.assertNotEqual(warning_meta["factorCacheFingerprint"], first_fingerprint)
            self.assertIn("factorWarning", provider.factors(code, year, {day}, refresh=True)[1])
            with self.assertRaises(DataError) as failed:
                provider.factors(code, year, {day, f"{year}-01-06"}, fill_missing=True)
            self.assertEqual(failed.exception.factorCacheFingerprint,
                             [cache.stat().st_size, cache.stat().st_mtime_ns])
            payload["code"] = "600900.SH"
            cache.write_text(json.dumps(payload))
            with self.assertRaises(DataError):
                provider.factors(code, year, {day})

    def test_catalog_exposes_local_pinyin_full_names_and_initials(self):
        rows = read_tnf(self.make_tnf("sz", [("000001", "平安银行"), ("000002", "重庆银行")]), "sz")
        self.assertEqual(rows[0]["searchKeys"], ["pinganyinhang", "payh"])
        self.assertEqual(rows[1]["searchKeys"], ["chongqingyinhang", "cqyh"])
        from search_utils import matches_stock
        self.assertIn("chong", rows[1]["searchPinyin"][0][0])
        self.assertIn("zhong", rows[1]["searchPinyin"][0][0])
        self.assertTrue(matches_stock(rows[1], "zqyx"))
        stock = read_tnf(self.make_tnf("sh", [("688001", "长鑫科技")]), "sh")[0]
        for query in ("cxkj", "zxkj", "changxinkeji", "zhangxinkeji"):
            self.assertTrue(matches_stock(stock, query))

    def test_new_factor_response_cached_without_token(self):
        provider = MarketData(home=self.root, cache_dir=self.root)
        code, year, day = "002407.SZ", now().year, f"{now().year}-01-05"
        calls = []
        def fetch(**kwargs):
            calls.append(kwargs)
            return types.SimpleNamespace(to_dict=lambda mode: [{"ts_code": code, "trade_date": day.replace("-", ""), "adj_factor": 2.5}])
        fake = types.SimpleNamespace(pro_api=lambda *args, **kwargs: types.SimpleNamespace(adj_factor=fetch))
        with patch.dict("os.environ", {"TUSHARE_TOKEN": "test-secret"}), patch.dict("sys.modules", {"tushare": fake}), \
                patch('market_data.now', return_value=dt.datetime(year, 2, 3, 18, tzinfo=TZ)):
            self.assertEqual(provider.factors(code, year, {day})[0][day], 2.5)
            provider.factors(code, year, {day})
        self.assertEqual(len(calls), 1)
        self.assertNotIn("test-secret", (self.root / f"{code}-{year}.json").read_text())


if __name__ == "__main__":
    unittest.main()
