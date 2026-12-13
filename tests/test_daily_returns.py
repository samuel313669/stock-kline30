import _bootstrap  # noqa: F401
import datetime as dt
from fractions import Fraction
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading
import types
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import urlopen

from market_data import MarketData, DataError, TZ
from server import make_handler
from test_board_indices import daily


class DailyReturnTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.provider = MarketData(home=self.home, cache_dir=self.home / "factors")
        self.stock = dict(key="600900", code="600900.SH", exchange="sh", name="测试股")
        self.provider.catalog = lambda: {"stocks": [self.stock]}
        self.path = self.home / "vipdoc/sh/lday/sh600900.day"
        self.path.parent.mkdir(parents=True)
        self.path.write_bytes(daily("2025-12-31", 2000) + daily("2026-01-05", 1000) + daily("2026-01-06", 1030))
        self.as_of = dt.datetime(2026, 1, 6, 16, tzinfo=TZ)
        self.clock = patch("market_data.now", lambda: self.as_of)
        self.clock.start()
        self.addCleanup(self.clock.stop)

    def test_adjusted_daily_returns_include_year_boundary_and_exact_ratio(self):
        factors = {"2025-12-31": 1, "2026-01-05": 2, "2026-01-06": 2}
        with patch.object(self.provider, "factors", return_value=(factors, {})) as fetch:
            qfq = self.provider.daily_returns("600900")
            hfq = self.provider.daily_returns("600900", adjustment="hfq")
        self.assertEqual(qfq["rows"], hfq["rows"])
        self.assertEqual([r["returnPct"] for r in qfq["rows"]], [0, 3])
        self.assertEqual(qfq["rows"][1]["returnRatio"], ["3", "1"])
        self.assertEqual(qfq["rows"][0]["baselineDate"], "2025-12-31")
        self.assertIn("2025-12-31", fetch.call_args.args[2])
        raw = self.provider.daily_returns("600900", adjustment="none")
        self.assertEqual([r["returnPct"] for r in raw["rows"]], [-50, 3])

    def test_missing_baseline_intraday_and_missing_file_do_not_fabricate_samples(self):
        self.path.write_bytes(daily("2026-01-05", 1000) + daily("2026-01-06", 1030))
        self.as_of = self.as_of.replace(hour=14)
        result = self.provider.daily_returns("600900", adjustment="none")
        self.assertEqual(len(result["rows"]), 1)
        self.assertIsNone(result["rows"][0]["returnPct"])
        self.assertIn("缺少", result["rows"][0]["reason"])
        self.assertEqual(result["meta"]["validDays"], 0)
        self.path.unlink()
        with self.assertRaisesRegex(DataError, "缺少通达信个股日线"):
            self.provider.daily_returns("600900")

    def test_factor_fetch_extends_start_date_and_failure_does_not_use_raw_prices(self):
        self.as_of = self.as_of.replace(hour=18)
        calls = []
        def fetch(**kwargs):
            calls.append(kwargs)
            return types.SimpleNamespace(to_dict=lambda _: [
                {"ts_code": "600900.SH", "trade_date": day, "adj_factor": value}
                for day, value in [("20251231", 1), ("20260105", 2), ("20260106", 2)]])
        fake = types.SimpleNamespace(pro_api=lambda *args, **kwargs: types.SimpleNamespace(adj_factor=fetch))
        with patch.dict("os.environ", {"TUSHARE_TOKEN": "test-secret"}), patch.dict("sys.modules", {"tushare": fake}):
            self.provider.daily_returns("600900")
            self.provider.daily_returns("600900")
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["start_date"], "20251231")
        with patch.object(self.provider, "factors", side_effect=DataError("缺少因子")):
            with self.assertRaisesRegex(DataError, "缺少因子"):
                self.provider.daily_returns("600900")

    def test_all_history_returns_are_not_limited_and_keep_the_first_missing_baseline(self):
        first = self.as_of.date() - dt.timedelta(days=4001)
        self.path.write_bytes(b"".join(daily((first + dt.timedelta(days=i)).isoformat(), 1000 + i) for i in range(4002)))
        result = self.provider.daily_returns("600900", adjustment="none", all_history=True)
        self.assertEqual(len(result["rows"]), 4002)
        self.assertEqual(result["meta"]["validDays"], 4001)
        self.assertTrue(result["meta"]["allHistory"])
        self.assertEqual(result["meta"]["dataStart"], first.isoformat())
        self.assertIsNone(result["rows"][0]["returnPct"])
        self.assertEqual(result["rows"][1]["baselineDate"], first.isoformat())
        self.assertEqual(result["rows"][1]["returnRatio"], ["1", "10"])
        with self.assertRaisesRegex(DataError, "不能同时指定"):
            self.provider.daily_returns("600900", adjustment="none", history_days=480, all_history=True)

    def test_all_history_adjustment_covers_historical_baselines_and_excludes_unfinished_days(self):
        self.path.write_bytes(daily("2024-12-31", 2000) + daily("2025-01-09", 1000)
                              + daily("2025-01-10", 1100) + daily("2026-01-05", 1200)
                              + daily("2026-01-06", 1300))
        self.as_of = self.as_of.replace(hour=14)
        factors = {"2024-12-31": 1, "2025-01-09": 2, "2025-01-10": 2, "2026-01-05": 2}
        with patch.object(self.provider, "factors", return_value=(factors, {})) as fetch:
            qfq = self.provider.daily_returns("600900", all_history=True)
            hfq = self.provider.daily_returns("600900", adjustment="hfq", all_history=True)
        self.assertEqual(qfq["rows"], hfq["rows"])
        self.assertEqual(fetch.call_args.args[2], set(factors))
        historical = qfq["rows"][1]
        self.assertEqual(historical["date"], "2025-01-09")
        self.assertEqual(historical["baselineDate"], "2024-12-31")
        self.assertEqual(historical["returnRatio"], ["0", "1"])
        self.assertEqual(qfq["rows"][-1]["date"], "2026-01-05")
        with patch.object(self.provider, "factors", side_effect=DataError("缺少历史因子")):
            with self.assertRaisesRegex(DataError, "缺少历史因子"):
                self.provider.daily_returns("600900", all_history=True)

    def test_daily_http_route_and_validation(self):
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.provider))
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        def cleanup():
            server.shutdown()
            server.server_close()
            worker.join(2)
        self.addCleanup(cleanup)
        base = f"http://127.0.0.1:{server.server_port}"
        with urlopen(base + "/api/stocks/600900/daily-returns?adjust=none&year=2026") as response:
            self.assertEqual(json.load(response)["rows"][1]["returnPct"], 3)
        with urlopen(base + "/api/stocks/600900/daily-returns?adjust=none&year=2026&allHistory=1") as response:
            result = json.load(response)
            self.assertEqual(result["rows"][0]["date"], "2025-12-31")
            self.assertEqual(result["rows"][1]["baselineDate"], "2025-12-31")
            self.assertTrue(result["meta"]["allHistory"])
        for path, code in [("/api/stocks/nope/daily-returns", 404),
                           ("/api/stocks/600900/daily-returns?year=2025", 422),
                           ("/api/stocks/600900/daily-returns?year=2026&allHistory=1&historyDays=480", 422),
                           ("/api/stocks/600900/daily-returns?adjust=bad", 422)]:
            with self.assertRaises(HTTPError) as error:
                urlopen(base + path)
            self.assertEqual(error.exception.code, code)


if __name__ == "__main__":
    unittest.main()
