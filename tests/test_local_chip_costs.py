import _bootstrap  # noqa: F401
import datetime as dt
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import urlopen

from local_chip_costs import estimate_costs
from market_data import DataError, MarketData, TZ
from test_board_indices import daily


class LocalChipTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.provider = MarketData(home=self.root, cache_dir=self.root / "cache")
        self.stock = dict(key="600900", code="600900.SH", exchange="sh", name="测试股")
        self.provider.catalog = lambda: {"stocks": [self.stock]}
        self.path = self.root / "vipdoc/sh/lday/sh600900.day"
        self.path.parent.mkdir(parents=True)
        self.as_of = dt.datetime(2026, 2, 3, 16, tzinfo=TZ)
        clock = patch("market_data.now", side_effect=lambda: self.as_of)
        clock.start(); self.addCleanup(clock.stop)
        self.days = [(dt.date(2025, 12, 1) + dt.timedelta(days=i)).isoformat() for i in range(25)]
        self.write_days()

    def write_days(self):
        self.path.write_bytes(b"".join(daily(day, 1000, high=1000, low=1000) for day in self.days))

    def load(self, adjustment="none", **options):
        return self.provider.chip_costs("600900", 2026, adjustment, anchor_date=self.days[-1], lookback=20, **options)

    def test_weighted_quantiles_mean_and_warmup_are_hand_calculated(self):
        rows = [dict(date=f"2026-01-0{i + 1}", high=p, low=p, close=p, volume=v)
                for i, (p, v) in enumerate([(30, 1), (10, 18), (20, 1), (40, 0)])]
        result = estimate_costs(rows, 3)
        self.assertIsNone(result[1]["cost50"])
        self.assertEqual({key: result[2][key] for key in ("cost5", "cost50", "cost95", "average")},
                         dict(cost5=10, cost50=10, cost95=20, average=11.5))
        self.assertEqual(result[3]["average"], round(200 / 19, 6))
        self.assertEqual(estimate_costs(rows[:3] + [{**rows[3], "close": 400}], 3)[:3], result[:3])
        self.assertIsNone(estimate_costs([{**row, "volume": 0} for row in rows], 3)[-1]["average"])

    def test_default_local_source_needs_no_token_or_tushare_calls(self):
        original = self.path.read_bytes()
        with patch.dict("os.environ", {}, clear=True), patch.object(self.provider.chip_store, "raw") as remote, \
                patch.object(self.provider, "factors") as factors:
            result = self.load()
        remote.assert_not_called(); factors.assert_not_called()
        self.assertEqual(result["rows"][-1]["cost50"], 10)
        self.assertEqual(result["meta"]["sourceMode"], "local")
        self.assertTrue(result["meta"]["estimated"])
        self.assertEqual(result["meta"]["lookback"], 20)
        self.assertEqual(self.path.read_bytes(), original)

    def test_adjust_each_price_before_estimation_across_ex_right_boundary(self):
        self.path.write_bytes(b"".join(daily(day, 2000 if i < 12 else 1000,
                                           high=2000 if i < 12 else 1000, low=2000 if i < 12 else 1000)
                                       for i, day in enumerate(self.days)))
        factors = {day: 1 if i < 12 else 2 for i, day in enumerate(self.days)}
        with patch.object(self.provider, "factors", return_value=(factors, {})):
            forward, backward = self.load("qfq"), self.load("hfq")
        for key in ("cost5", "cost50", "cost95", "average"):
            self.assertEqual(forward["rows"][-1][key], 10)
            self.assertEqual(backward["rows"][-1][key], 20)

    def test_missing_factors_fail_without_substituting_unadjusted_prices(self):
        with patch.object(self.provider, "factors", return_value=({self.days[-1]: 1}, {})):
            with self.assertRaisesRegex(DataError, "复权因子未覆盖"):
                self.load("qfq")

    def test_cache_validates_file_and_factor_changes_and_corrupt_rows(self):
        self.assertFalse(self.load()["meta"]["cache"])
        self.assertTrue(self.load()["meta"]["cache"])
        self.assertFalse(self.load(refresh=True)["meta"]["cache"])
        self.days.append("2025-12-26"); self.write_days()
        self.assertFalse(self.load()["meta"]["cache"])
        cache = next(self.provider.chip_store.local_store.cache_dir.glob("*none*.json"))
        payload = json.loads(cache.read_text()); payload["rows"][-1]["cost50"] = -1
        cache.write_text(json.dumps(payload))
        self.assertEqual(self.load()["rows"][-1]["cost50"], 10)
        factors = {day: 1 for day in self.days}
        with patch.object(self.provider, "factors", side_effect=lambda *_: (factors, {})):
            self.load("hfq")
            self.assertTrue(self.load("hfq")["meta"]["cache"])
            factors = {day: 2 for day in self.days}
            changed = self.load("hfq")
        self.assertFalse(changed["meta"]["cache"])
        self.assertEqual(changed["rows"][-1]["cost50"], 20)

    def test_inflight_file_change_is_rejected_even_for_a_cache_hit(self):
        self.load()
        original = self.provider._daily_rows
        def changed(*args, **kwargs):
            result = original(*args, **kwargs)
            self.path.write_bytes(self.path.read_bytes() + daily("2025-12-26", 1000))
            return result
        with patch.object(self.provider, "_daily_rows", side_effect=changed):
            with self.assertRaisesRegex(DataError, "日线正在更新"):
                self.load()

    def test_cutoff_and_short_history_produce_explicit_gaps(self):
        self.days = ["2026-02-02", "2026-02-03"]; self.write_days()
        self.as_of = self.as_of.replace(hour=14)
        result = self.load()
        self.assertEqual([row["date"] for row in result["rows"]], ["2026-02-02"])
        self.assertIsNone(result["rows"][0]["average"])
        self.assertIn("历史样本不足20", result["meta"]["notice"])

    def test_local_api_defaults_and_invalid_options(self):
        from server import make_handler
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.provider))
        worker = threading.Thread(target=server.serve_forever, daemon=True); worker.start()
        self.addCleanup(server.server_close); self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}/api/stocks/600900/chip-costs?adjust=none"
        with patch.dict("os.environ", {}, clear=True), urlopen(base + "&lookback=20") as response:
            self.assertEqual(json.load(response)["rows"][-1]["average"], 10)
        for query in ("source=bad", "lookback=0", "lookback=21", "lookback=abc", "anchorDate=2026-02-30"):
            with self.subTest(query=query), self.assertRaises(HTTPError) as error:
                urlopen(base + "&" + query)
            self.assertEqual(error.exception.code, 422)
