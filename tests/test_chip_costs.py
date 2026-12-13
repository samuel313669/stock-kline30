import _bootstrap  # noqa: F401
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading
import types
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.request import urlopen

from market_data import DataError, MarketData, TZ
from runtime_support import NetworkGate
from test_board_indices import daily


def source_row(day, price=10):
    return {"ts_code": "600900.SH", "trade_date": day.replace("-", ""), "cost_5pct": price - 2,
            "cost_50pct": price, "cost_95pct": price + 2, "weight_avg": price + 1}


class ChipCostTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.provider = MarketData(home=self.root, cache_dir=self.root / "cache")
        self.provider.network_gate = NetworkGate(interval=0)
        self.stock = {"key": "600900", "code": "600900.SH", "exchange": "sh", "name": "测试股"}
        self.provider.catalog = lambda: {"stocks": [self.stock]}
        path = self.root / "vipdoc/sh/lday/sh600900.day"
        path.parent.mkdir(parents=True)
        path.write_bytes(daily("2025-12-31", 2000) + daily("2026-01-05", 1000) + daily("2026-01-06", 1000))
        self.as_of = dt.datetime(2026, 1, 6, 18, tzinfo=TZ)
        clock = patch("market_data.now", side_effect=lambda: self.as_of)
        clock.start(); self.addCleanup(clock.stop)
        self.rows = [source_row("2025-12-31", 20), source_row("2026-01-05"), source_row("2026-01-06")]
        self.fetch = Mock(side_effect=lambda **_: types.SimpleNamespace(to_dict=lambda _: self.rows))
        module = types.SimpleNamespace(pro_api=lambda token, timeout: types.SimpleNamespace(cyq_perf=self.fetch))
        mocked = patch.dict("sys.modules", {"tushare": module})
        mocked.start(); self.addCleanup(mocked.stop)
        env = patch.dict("os.environ", {"TUSHARE_TOKEN": "test-secret"})
        env.start(); self.addCleanup(env.stop)

    def load(self, adjustment="none", refresh=False, anchor="2026-01-06"):
        return self.provider.chip_costs("600900", 2026, adjustment, refresh, anchor, source="tushare")

    def test_fetch_covers_year_boundary_and_reuses_raw_cache_between_adjustments(self):
        raw = self.load()
        self.assertFalse(raw["meta"]["cache"])
        self.assertEqual(self.fetch.call_args.kwargs["start_date"], "20251231")
        factors = {"2025-12-31": 1, "2026-01-05": 2, "2026-01-06": 2}
        with patch.object(self.provider, "factors", return_value=(factors, {})) as fetch:
            forward, backward = self.load("qfq"), self.load("hfq")
        self.assertEqual(self.fetch.call_count, 1)
        self.assertIn("2025-12-31", fetch.call_args.args[2])
        self.assertEqual(forward["rows"][0]["cost50"], 10)
        self.assertEqual(backward["rows"][0]["cost50"], 20)
        self.assertEqual(backward["rows"][1]["cost50"], 20)
        self.assertTrue(forward["meta"]["cache"])
        self.assertEqual(self.load()["rows"][0]["cost50"], 20)
        self.assertEqual(forward["meta"]["anchorDate"], "2026-01-06")

    def test_chart_anchor_is_used_instead_of_latest_chip_record(self):
        factors = {"2025-12-31": 1, "2026-01-05": 2, "2026-01-06": 4}
        with patch.object(self.provider, "factors", return_value=(factors, {})):
            result = self.load("qfq", anchor="2026-01-05")
        self.assertEqual(result["rows"][-1]["date"], "2026-01-05")
        self.assertEqual(result["rows"][-1]["cost50"], 10)
        self.assertEqual(result["rows"][0]["cost50"], 10)

    def test_daily_cache_rechecks_after_19_and_next_day_and_manual_refresh(self):
        self.load(); self.load()
        self.assertEqual(self.fetch.call_count, 1)
        self.as_of = self.as_of.replace(hour=19)
        self.load(); self.load()
        self.assertEqual(self.fetch.call_count, 2)
        self.load(refresh=True)
        self.assertEqual(self.fetch.call_count, 3)
        self.as_of += dt.timedelta(days=1)
        self.load()
        self.assertEqual(self.fetch.call_count, 4)

    def test_refresh_failure_keeps_valid_cache_with_warning_and_redacts_token(self):
        self.load()
        self.fetch.side_effect = RuntimeError("权限不足 test-secret")
        result = self.load(refresh=True)
        self.assertTrue(result["meta"]["cache"])
        self.assertIn("权限", result["meta"]["warning"])
        self.assertNotIn("test-secret", json.dumps(result))
        self.assertEqual(len(result["rows"]), 3)

    def test_missing_token_and_permission_errors_are_explicit(self):
        with patch.dict("os.environ", {}, clear=True):
            with self.assertRaisesRegex(DataError, "TUSHARE_TOKEN"):
                self.load()
        self.fetch.side_effect = RuntimeError("没有cyq_perf权限 test-secret")
        with self.assertRaisesRegex(DataError, "接口权限") as error:
            self.load()
        self.assertNotIn("test-secret", str(error.exception))

    def test_missing_factor_fails_instead_of_returning_raw_prices(self):
        self.load()
        with patch.object(self.provider, "factors", side_effect=DataError("复权因子未覆盖日期")):
            with self.assertRaisesRegex(DataError, "复权因子"):
                self.load("qfq")

    def test_invalid_source_values_dates_and_identity_are_rejected(self):
        for update in [{"ts_code": "000001.SZ"}, {"trade_date": "20260230"}, {"trade_date": "20261231"},
                       {"cost_5pct": 100}, {"cost_50pct": float("inf")}, {"weight_avg": -1}, {"weight_avg": True}]:
            with self.subTest(update=update):
                self.rows = [{**source_row("2026-01-05"), **update}]
                with self.assertRaises(DataError):
                    self.load(refresh=True)

    def test_partial_values_are_gaps_and_empty_response_is_valid(self):
        self.rows = [{**source_row("2026-01-05"), "cost_50pct": float("nan"), "weight_avg": None}]
        result = self.load()
        self.assertIsNone(result["rows"][0]["cost50"])
        self.assertIsNone(result["rows"][0]["average"])
        self.rows = []
        result = self.load(refresh=True)
        self.assertEqual(result["rows"], [])
        self.assertIsNone(result["meta"]["dataEnd"])

    def test_missing_cost_columns_and_duplicate_dates_are_rejected(self):
        self.rows = [source_row("2026-01-05")]
        del self.rows[0]["weight_avg"]
        with self.assertRaisesRegex(DataError, "字段缺失"):
            self.load()
        self.rows = [source_row("2026-01-05"), source_row("2026-01-05")]
        with self.assertRaisesRegex(DataError, "重复"):
            self.load()

    def test_invalid_cache_is_not_used_as_fallback(self):
        self.load()
        path = self.provider.chip_store.cache_dir / "600900.SH-2026.json"
        for field, value in [("code", "000001.SZ"), ("startDate", "2026-01-05"), ("rows", [{"date": "2026-01-05", "cost50": -10}])]:
            with self.subTest(field=field):
                payload = json.loads(path.read_text())
                payload[field] = value
                path.write_text(json.dumps(payload))
                with patch.dict("os.environ", {}, clear=True):
                    with self.assertRaises(DataError):
                        self.load()

    def test_concurrent_requests_share_fetch(self):
        entered, release = threading.Event(), threading.Event()
        def fetch(**_):
            entered.set()
            if not release.wait(2):
                raise RuntimeError("test gate timed out")
            return types.SimpleNamespace(to_dict=lambda _: self.rows)
        self.fetch.side_effect = fetch
        with ThreadPoolExecutor(2) as pool:
            first = pool.submit(self.load)
            self.assertTrue(entered.wait(1))
            second = pool.submit(self.load)
            release.set()
            self.assertEqual(first.result(timeout=3)["rows"], second.result(timeout=3)["rows"])
        self.assertEqual(self.fetch.call_count, 1)

    def test_api_routes_validation_and_static_script(self):
        from server import make_handler
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.provider))
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"
        with urlopen(base + "/api/stocks/600900/chip-costs?year=2026&adjust=none&anchorDate=2026-01-06&source=tushare") as response:
            self.assertEqual(json.load(response)["rows"][-1]["cost50"], 10)
        with urlopen(base + "/chart-costs.js") as response:
            self.assertIn(b"createChartCosts", response.read())
        with urlopen(base + "/trading-chart-review.js") as response:
            self.assertIn(b"createTradingChartReview", response.read())
        for query in ["year=2025&adjust=none", "adjust=qfq", "adjust=bad", "adjust=none&anchorDate=2026-02-30"]:
            with self.subTest(query=query), self.assertRaises(HTTPError) as error:
                urlopen(base + "/api/stocks/600900/chip-costs?" + query)
            self.assertEqual(error.exception.code, 422)
        with self.assertRaises(HTTPError) as error:
            urlopen(base + "/api/stocks/000001/chip-costs?adjust=none")
        self.assertEqual(error.exception.code, 404)
