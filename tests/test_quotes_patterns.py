import _bootstrap  # noqa: F401
import datetime as dt
import json
from pathlib import Path
import struct
import tempfile
import threading
import unittest
from urllib.request import Request, urlopen

from market_data import MarketData, TZ
from quotes import Quotes
from server import LocalHTTPServer, make_handler


def write_stock_list(path, entries):
    header = bytearray(50)
    header[:4] = len(entries).to_bytes(4, "little")
    body = bytearray()
    for code, name in entries:
        row = bytearray(360)
        row[:6] = code.encode("ascii")
        raw_name = name.encode("gbk")
        row[31:31 + len(raw_name)] = raw_name
        body.extend(row)
    path.write_bytes(bytes(header) + bytes(body))


def write_daily_bars(path, bars):
    chunks = []
    for day, open_p, high_p, low_p, close_p in bars:
        chunks.append(struct.pack("<IIIIIfII", day, round(open_p * 100), round(high_p * 100),
                                  round(low_p * 100), round(close_p * 100), 1_000_000.0, 10_000, 0))
    path.write_bytes(b"".join(chunks))


def make_fixture(root):
    (root / "T0002" / "hq_cache").mkdir(parents=True)
    (root / "vipdoc" / "sh" / "lday").mkdir(parents=True)
    (root / "vipdoc" / "sz" / "lday").mkdir(parents=True)
    (root / "vipdoc" / "bj" / "lday").mkdir(parents=True)
    write_stock_list(root / "T0002" / "hq_cache" / "shs.tnf", [("600000", "浦发银行")])
    write_stock_list(root / "T0002" / "hq_cache" / "szs.tnf", [("000001", "平安银行"), ("000002", "万科A")])
    write_stock_list(root / "T0002" / "hq_cache" / "bjs.tnf", [])
    start = dt.date(2026, 7, 1)
    days = []
    cur = start
    while len(days) < 60:
        if cur.weekday() < 5:
            days.append(cur)
        cur += dt.timedelta(days=1)
    rounding_bars = []
    short_bars = []
    for i, day in enumerate(days):
        packed = int(day.strftime("%Y%m%d"))
        x = 2 * i / 59 - 1
        close = 10.0 + 4.0 * (x * x)
        rounding_bars.append((packed, close, close + 0.1, close - 0.1, close))
        if i < 20:
            short_bars.append((packed, 10.0, 10.2, 9.8, 10.0))
    write_daily_bars(root / "vipdoc" / "sh" / "lday" / "sh600000.day", rounding_bars)
    write_daily_bars(root / "vipdoc" / "sz" / "lday" / "sz000001.day", short_bars)
    return days


class QuotesPatternsTests(unittest.TestCase):
    def test_patterns_detects_shape_handles_missing_files_short_bars_and_missing_factors(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            days = make_fixture(root)
            provider = MarketData(root, cache_dir=root / "factors")
            quotes = Quotes(provider, factor_path=root / "empty.sqlite",
                            clock=lambda: dt.datetime(2026, 12, 11, 16, 0, tzinfo=TZ))

            none_adj = quotes.patterns({"codes": [{"key": "600000"}, {"key": "000001"}, {"key": "000002"}],
                                        "window": 60, "adjust": "none"})
            by_key = {row["key"]: row for row in none_adj["rows"]}
            self.assertEqual(by_key["600000"]["matched"], True)
            self.assertEqual(by_key["600000"]["type"], "rounding-bottom")
            self.assertGreater(by_key["600000"]["fitPct"], 95.0)
            self.assertEqual(by_key["000001"]["status"], "unavailable")
            self.assertIsNone(by_key["000001"]["fitPct"])
            self.assertEqual(by_key["000002"]["status"], "unavailable")
            self.assertIn("日线", by_key["000002"]["reason"])

            # Without cached factors, qfq must not silently fall back to unadjusted prices.
            qfq_missing = quotes.patterns({"codes": [{"key": "600000"}], "window": 60, "adjust": "qfq"})
            self.assertEqual(qfq_missing["rows"][0]["status"], "unavailable")
            self.assertFalse(qfq_missing["rows"][0]["matched"])
            self.assertIsNone(qfq_missing["rows"][0]["fitPct"])
            self.assertIn("复权因子", qfq_missing["rows"][0]["reason"])

            # With complete cached factors, qfq computes normally.
            (root / "factors").mkdir(parents=True, exist_ok=True)
            (root / "factors" / "600000.SH-2026.json").write_text(json.dumps({
                "source": "Tushare",
                "code": "600000.SH",
                "factors": {day.isoformat(): 1.25 for day in days},
            }), encoding="utf-8")
            qfq_ok = quotes.patterns({"codes": [{"key": "600000"}], "window": 60, "adjust": "qfq"})
            self.assertEqual(qfq_ok["rows"][0]["matched"], True)
            self.assertEqual(qfq_ok["rows"][0]["type"], "rounding-bottom")

    def test_http_endpoint_serves_patterns_and_research_basket_static(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_fixture(root)
            provider = MarketData(root, cache_dir=root / "factors")
            quotes = Quotes(provider, factor_path=root / "empty.sqlite",
                            clock=lambda: dt.datetime(2026, 12, 11, 16, 0, tzinfo=TZ))
            provider_mock = provider
            handler = make_handler(provider_mock)
            server = LocalHTTPServer(("127.0.0.1", 0), handler)
            server.quotes = quotes
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                base = f"http://127.0.0.1:{server.server_address[1]}"
                req = Request(f"{base}/api/quotes/patterns",
                              data=json.dumps({"codes": [{"key": "600000"}], "window": 60, "adjust": "none"}).encode(),
                              headers={"Content-Type": "application/json"}, method="POST")
                with urlopen(req, timeout=5) as resp:
                    payload = json.loads(resp.read().decode())
                self.assertEqual(resp.status, 200)
                self.assertEqual(payload["rows"][0]["type"], "rounding-bottom")
                with urlopen(f"{base}/research-basket.js", timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
