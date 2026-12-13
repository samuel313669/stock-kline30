import _bootstrap  # noqa: F401
import datetime as dt
import json
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import Mock
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from market_data import DataError, MarketData, TZ
from server import make_handler
from stock_comparison import StockComparison
from test_board_indices import daily
from test_market_data import minute


class ComparisonFilterTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.provider = MarketData(self.home, self.home / "factors")
        self.stocks = [dict(key="600900", code="600900.SH", exchange="sh", name="样本")]
        self.provider.catalog = lambda: {"stocks": self.stocks}
        self.clock = lambda: dt.datetime(2026, 4, 8, 16, tzinfo=TZ)
        self.manager = StockComparison(self.provider, self.clock)
        self.days = ["2026-01-02", "2026-01-05", "2026-01-06", "2026-01-07"]
        self.rows = [daily(self.days[0], 1000), daily(self.days[1], 1000, high=1200, low=900),
                     daily(self.days[2], 1200, high=1400, low=1000), daily(self.days[3], 1100, high=1500, low=1000)]
        self.write(self.rows)
        self.provider.factors = Mock(return_value=(dict.fromkeys(self.days, 1), {"factorCache": True}))

    def path(self, code="600900", suffix="day"):
        path = self.home / "vipdoc/sh" / ("lday" if suffix == "day" else "fzline") / f"sh{code}.{suffix}"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def write(self, rows):
        self.path().write_bytes(b"".join(rows))
        self.path("000001").write_bytes(b"".join(rows))

    def query(self, **changes):
        return self.manager.filter_metrics({"codes": ["600900"], "reference": "600900", "start": self.days[1],
                                            "end": self.days[-1], "period": "day", "adjust": "none", **changes})

    def test_daily_metrics_use_signed_endpoints_and_all_three_amplitudes(self):
        data = self.query()
        row = data["rows"][0]
        self.assertEqual((data["start"], data["end"], data["calendar"]), (self.days[1], self.days[-1], "上证指数"))
        self.assertAlmostEqual(row["returnPct"], 10)
        self.assertAlmostEqual(row["amplitude"], 60)
        amplitudes = [30, 40, 500 / 1200 * 100]
        self.assertAlmostEqual(row["maxAmplitude"], max(amplitudes))
        self.assertAlmostEqual(row["avgAmplitude"], sum(amplitudes) / 3)
        self.assertEqual(row["coverage"]["validAmplitudes"], 3)
        self.assertTrue(all(not reason for reason in row["reasons"].values()))
        self.provider.factors.assert_not_called()
        one = self.query(start=self.days[-1])["rows"][0]
        self.assertEqual(one["returnPct"], 0)
        self.write([*self.rows[:-1], daily(self.days[-1], 900, high=1000, low=800)])
        self.assertAlmostEqual(self.query()["rows"][0]["returnPct"], -10)

    def test_stock_adjustment_and_raw_industry_concept_indices_are_independent(self):
        config = self.home / "T0002/hq_cache/tdxzs3.cfg"
        config.parent.mkdir(parents=True)
        config.write_bytes("煤炭|881001|12|1\n人工智能|880501|4|1".encode("gbk"))
        for code in ("881001", "880501"):
            self.path(code).write_bytes(b"".join(self.rows))
        self.provider.factors.return_value = ({self.days[0]: 1, self.days[1]: 1, self.days[2]: 2, self.days[3]: 2}, {})
        for mode in ("qfq", "hfq"):
            self.provider.factors.reset_mock()
            rows = self.query(codes=["600900", "index-sh-881001", "index-sh-880501"], adjust=mode)["rows"]
            self.assertAlmostEqual(rows[0]["returnPct"], 120)
            self.assertAlmostEqual(rows[0]["amplitude"], 210)
            for row in rows[1:]:
                self.assertAlmostEqual(row["returnPct"], 10)
                self.assertAlmostEqual(row["amplitude"], 60)
                self.assertEqual(row["meta"]["adjustmentKey"], "none")
            self.assertEqual(self.provider.factors.call_count, 1)

    def test_missing_middle_prices_factors_and_previous_base_preserve_endpoint_return(self):
        self.path().write_bytes(self.rows[0] + self.rows[1] + self.rows[3])
        row = self.query()["rows"][0]
        self.assertAlmostEqual(row["returnPct"], 10)
        for field in ("amplitude", "maxAmplitude", "avgAmplitude"):
            self.assertIsNone(row[field]); self.assertTrue(row["reasons"][field])
        adjusted = self.query(adjust="qfq")["rows"][0]
        self.assertIn("日线行情", adjusted["reasons"]["amplitude"])
        self.assertAlmostEqual(adjusted["returnPct"], 10)
        self.path().write_bytes(b"".join(self.rows))
        self.provider.factors.return_value = ({self.days[1]: 1, self.days[3]: 1}, {})
        row = self.query(adjust="qfq")["rows"][0]
        self.assertAlmostEqual(row["returnPct"], 10)
        self.assertIsNone(row["amplitude"])
        def fetch(code, year, needed, *args, **kwargs):
            if self.days[2] in needed: raise DataError("中间日期因子缺失")
            return dict.fromkeys(needed, 1), {}
        self.provider.factors.side_effect = fetch
        row = self.query(adjust="qfq")["rows"][0]
        self.assertAlmostEqual(row["returnPct"], 10)
        self.assertIsNone(row["avgAmplitude"])
        self.provider.factors.side_effect = None
        self.path().write_bytes(b"".join(self.rows[1:]))
        row = self.query()["rows"][0]
        self.assertAlmostEqual(row["returnPct"], 10); self.assertAlmostEqual(row["amplitude"], 60)
        self.assertIsNone(row["maxAmplitude"])

    def test_week_month_aggregation_clips_both_boundaries(self):
        for period, days in (("week", ["2026-01-02", "2026-01-05", "2026-01-08", "2026-01-09", "2026-01-12", "2026-01-13", "2026-01-14"]),
                             ("month", ["2025-12-31", "2026-01-05", "2026-01-29", "2026-01-30", "2026-02-02", "2026-02-03", "2026-02-04"])):
            self.write([daily(day, 1000 + i * 100, high=10000 if i in (1, 6) else 1100 + i * 100, low=900 + i * 100) for i, day in enumerate(days)])
            row = self.query(start=days[2], end=days[5], period=period)["rows"][0]
            self.assertAlmostEqual(row["returnPct"], 25)
            self.assertAlmostEqual(row["amplitude"], 500 / 1200 * 100)
            self.assertAlmostEqual(row["maxAmplitude"], 30)
            self.assertAlmostEqual(row["avgAmplitude"], (300 / 1000 * 100 + 300 / 1300 * 100) / 2)
            self.assertEqual(row["coverage"]["validBars"], 2)

    def test_all_minute_periods_require_complete_sessions_and_keep_daily_metrics_if_missing(self):
        points = [*range(575, 691, 5), *range(785, 901, 5)]
        blob = b"".join(minute(dt.date.fromisoformat(day), time, (10, 11, 9, 10)) for day in self.days[1:] for time in points)
        self.path(suffix="lc5").write_bytes(blob)
        for period in ("5", "15", "30", "60", "120"):
            row = self.query(period=period)["rows"][0]
            self.assertIsNotNone(row["maxAmplitude"])
            self.assertEqual(row["coverage"]["validBars"], 3 * 240 // int(period))
            self.assertAlmostEqual(row["maxAmplitude"], 20)
        self.path(suffix="lc5").write_bytes(blob[32:])
        row = self.query(period="30")["rows"][0]
        self.assertIsNone(row["avgAmplitude"])
        self.assertAlmostEqual(row["returnPct"], 10); self.assertAlmostEqual(row["amplitude"], 60)
        self.path(suffix="lc5").unlink()
        self.assertIn("5分钟", self.query(period="30")["rows"][0]["reasons"]["maxAmplitude"])

    def test_non_trading_dates_unclosed_days_old_bad_prices_and_file_updates(self):
        self.path().write_bytes(daily("2025-12-30", 0, opening=0, high=100, low=0) + b"".join(self.rows))
        data = self.query(start="2026-01-03", end="2026-01-08")
        self.assertEqual(data["start"], self.days[1]); self.assertEqual(data["end"], self.days[-1])
        self.assertAlmostEqual(data["rows"][0]["returnPct"], 10)
        self.manager.clock = lambda: dt.datetime(2026, 1, 7, 14, tzinfo=TZ)
        data = self.query(); self.assertEqual(data["end"], self.days[2])
        self.assertAlmostEqual(data["rows"][0]["returnPct"], 20)
        self.path().write_bytes(self.rows[0] + self.rows[1] + daily(self.days[2], 1300))
        self.assertAlmostEqual(self.query()["rows"][0]["returnPct"], 30)
        self.assertIsNone(self.query(start="2026-01-03", end="2026-01-04")["start"])

    def test_return_only_does_not_read_minute_files_and_invalid_requests_fail(self):
        row = self.query(period="30", includeAmplitude=False)["rows"][0]
        self.assertAlmostEqual(row["returnPct"], 10); self.assertIsNone(row["amplitude"])
        for changes in ({"codes": []}, {"codes": ["600900", "600900"]}, {"codes": ["../x"]}, {"reference": []},
                        {"period": "x"}, {"adjust": []}, {"includeAmplitude": 1}, {"refresh": "yes"},
                        {"start": "2026-02-30"}, {"start": "2026-01-08"}, {"end": "2026-04-09"}):
            with self.subTest(changes=changes), self.assertRaises(DataError): self.query(**changes)

    def test_cross_year_minutes_and_factors_use_bounded_history(self):
        days = ["2025-12-30", "2025-12-31", "2026-01-02"]
        self.write([daily(days[0], 1000), daily(days[1], 1000), daily(days[2], 1100)])
        points = [*range(575, 691, 5), *range(785, 901, 5)]
        records = [minute(dt.date(2025, 1, 2), 575, (0, 0, 0, 0))]
        records.extend(minute(dt.date.fromisoformat(day), time, (10, 11, 9, 10)) for day in days[1:] for time in points)
        self.path(suffix="lc5").write_bytes(b"".join(records))
        self.provider.factors.return_value = (dict.fromkeys(days, 1), {})
        row = self.query(start=days[1], end=days[-1], period="30", adjust="qfq")["rows"][0]
        self.assertAlmostEqual(row["returnPct"], 10)
        self.assertAlmostEqual(row["maxAmplitude"], 20)
        self.assertEqual(row["coverage"]["validAmplitudes"], 16)
        self.assertTrue(set(days).issubset(self.provider.factors.call_args.args[2]))

    def test_http_filter_route_and_script_are_served(self):
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.provider))
        self.addCleanup(httpd.server_close)
        worker = threading.Thread(target=httpd.serve_forever, daemon=True); worker.start()
        self.addCleanup(httpd.shutdown)
        base = "http://127.0.0.1:" + str(httpd.server_port)
        payload = {"codes": ["600900"], "reference": "600900", "start": self.days[1], "end": self.days[-1], "period": "day", "adjust": "none"}
        result = json.load(urlopen(Request(base + "/api/stock-comparison/filter-metrics", data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"})))
        self.assertAlmostEqual(result["rows"][0]["returnPct"], 10)
        self.assertIn(b"ComparisonFilter", urlopen(base + "/comparison-filter.js").read())
        payload["end"] = "not-a-date"
        with self.assertRaises(HTTPError) as caught:
            urlopen(Request(base + "/api/stock-comparison/filter-metrics", data=json.dumps(payload).encode(), headers={"Content-Type": "application/json"}))
        self.assertEqual(caught.exception.code, 422)
