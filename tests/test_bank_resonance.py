import _bootstrap  # noqa: F401
import datetime as dt
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from http.server import ThreadingHTTPServer
from urllib.request import urlopen

from bank_resonance import ALGORITHM_VERSION, is_custom_key, is_st_name
from board_indices import BoardIndices
from indicator_stats import IndicatorStats
from market_data import MarketData, TZ
from server import make_handler
from test_board_indices import daily


class BankResonanceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.clock = dt.datetime(2026, 11, 24, 9, tzinfo=TZ)
        self.provider = MarketData(self.home, self.home / "factors")
        self.bank = [
            dict(key="000001", code="000001.SZ", exchange="sz", name="平安银行"),
            dict(key="600036", code="600036.SH", exchange="sh", name="招商银行"),
        ]
        self.stocks = [
            *self.bank,
            dict(key="600111", code="600111.SH", exchange="sh", name="同向测试"),
            dict(key="600222", code="600222.SH", exchange="sh", name="反向测试"),
            dict(key="600333", code="600333.SH", exchange="sh", name="边界测试"),
            dict(key="600444", code="600444.SH", exchange="sh", name="中间测试"),
            dict(key="600555", code="600555.SH", exchange="sh", name="ST测试"),
            dict(key="830001", code="830001.BJ", exchange="bj", name="北交测试"),
        ]
        self.provider.catalog = lambda: {"stocks": self.stocks, "meta": {"counts": {}}}
        self.provider.groups = lambda: {"groups": {"industry": [
            {"id": "industry:X50", "name": "银行", "section": "行业大类",
             "codes": [stock["key"] for stock in self.bank]}],
            "concept": [], "board": [], "style": []}, "watchlist": [], "meta": {"warnings": {}}}
        self.days = []
        day = dt.date(2026, 11, 23)
        while len(self.days) < 241:
            if day.weekday() < 5:
                self.days.append(day.isoformat())
            day -= dt.timedelta(days=1)
        self.days.reverse()
        self.assertEqual(self.days[-1], "2026-11-23")
        self.manager = IndicatorStats(self.provider, self.home / "stats.sqlite", clock=lambda: self.clock)
        self.addCleanup(self.manager.close)
        self.write_index()
        self.write_stock_series()
        self.save_factor_days()

    def write_index(self):
        path = self.home / "vipdoc/sh/lday/sh000001.day"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"".join(daily(day, 10000) for day in self.days))

    def write_stock_series(self):
        directions = [1 if i % 2 == 0 else -1 for i in range(240)]
        bank_closes = self.make_prices(directions)
        same = self.make_prices([*directions[:150], *(-value for value in directions[150:])])
        opposite = self.make_prices([*(-value for value in directions[:150]), *directions[150:]])
        boundary = self.make_prices([*directions[:144], *(-value for value in directions[144:])])
        middle = self.make_prices([*directions[:120], *(-value for value in directions[120:])])
        series = {
            "000001": bank_closes,
            "600036": bank_closes,
            "600111": same,
            "600222": opposite,
            "600333": boundary,
            "600444": middle,
            "600555": middle,
            "830001": middle,
        }
        for stock in self.stocks:
            path = self.home / "vipdoc" / stock["exchange"] / "lday" / (
                f"{stock['exchange']}{stock['key']}.day")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(b"".join(
                daily(day, close) for day, close in
                zip(self.days, [1000, *series[stock["key"]]])))

    @staticmethod
    def make_prices(directions, start=1000):
        closes = [start]
        for direction in directions:
            closes.append(closes[-1] + direction)
        return closes[1:]

    def save_factor_days(self, skip=()):
        path = self.provider.cache_dir / "days"
        path.mkdir(parents=True, exist_ok=True)
        factors = {stock["code"]: 1.0 for stock in self.stocks}
        for day in self.days:
            if day in skip:
                continue
            (path / f"{day}.json").write_text(json.dumps({
                "source": "Tushare", "date": day, "fetchedAt": self.clock.isoformat(),
                "factors": factors}))

    def wait(self, job):
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            job = self.manager.status(job["id"])
            if job["status"] not in ("queued", "running"):
                return job
            time.sleep(.02)
        self.fail("bank-resonance job did not finish")

    def run_refresh(self):
        with patch("bank_resonance.fetch_day_factors", side_effect=AssertionError("unexpected factor fetch")):
            return self.wait(self.manager.start({"consumer": "bank-resonance", "refresh": True}))

    def test_exact_threshold_forced_banks_exclusions_and_disjoint_groups(self):
        self.assertEqual(self.run_refresh()["status"], "complete")
        summary = self.manager.bank_resonance.summary()
        self.assertTrue(summary["generated"])
        self.assertEqual(summary["window"]["days"], 240)
        self.assertEqual(summary["window"]["thresholdPct"], 60)
        self.assertEqual(summary["diagnostics"]["excludedBj"], 1)
        self.assertEqual(summary["diagnostics"]["excludedSt"], 1)
        self.assertEqual(summary["oilGrouping"]["status"], "unavailable")
        resonant = summary["groups"]["bank-resonance"]
        opposite = summary["groups"]["bank-opposite"]
        remainder = summary["groups"]["bank-remainder"]
        self.assertEqual(resonant["codes"], ["000001", "600036", "600111"])
        self.assertEqual(opposite["codes"], ["600222"])
        self.assertEqual(remainder["codes"], ["600333", "600444"])
        self.assertNotIn("600555", [row["key"] for group in summary["groups"].values()
                                    for row in group["members"]])
        self.assertNotIn("830001", [row["key"] for group in summary["groups"].values()
                                    for row in group["members"]])
        all_codes = [code for group in summary["groups"].values() for code in group["codes"]]
        self.assertEqual(len(all_codes), len(set(all_codes)))
        boundary = next(row for row in remainder["members"] if row["key"] == "600333")
        self.assertAlmostEqual(boundary["samePct"], 60.0)
        self.assertEqual(boundary["reason"], "同向与反向占比均未超过60%")
        self.assertFalse(boundary["forcedBank"])
        self.assertTrue(all(row["forcedBank"] for row in resonant["members"][:2]))

    def test_oil_groups_partition_only_bank_remainder_with_strict_threshold(self):
        industry = self.provider.groups()
        industry["groups"]["industry"].append({"id": "industry:X11", "name": "石油",
            "section": "行业大类", "codes": ["600444"]})
        self.provider.groups = lambda: industry
        bank = [1 if i % 2 == 0 else -1 for i in range(240)]
        oil = [*bank[:120], *(-value for value in bank[120:])]
        for code, directions in {
            "600666": [-value for value in oil],
            "600777": [value if index % 120 < 72 else -value for index, value in enumerate(oil)],
            "600888": oil[:200],
        }.items():
            self.stocks.append(dict(key=code, code=code + ".SH", exchange="sh", name=code))
            path = self.home / "vipdoc/sh/lday" / f"sh{code}.day"
            path.write_bytes(b"".join(daily(day, close) for day, close in
                                      zip(self.days, [1000, *self.make_prices(directions)])))
        self.save_factor_days()
        self.assertEqual(self.run_refresh()["status"], "complete")

        summary = self.manager.bank_resonance.summary()
        grouping = summary["oilGrouping"]
        self.assertEqual(grouping["parentGroupId"], "bank-remainder")
        self.assertEqual(grouping["reference"], {"id": "industry:X11", "name": "石油 · 等权", "memberTotal": 1})
        groups = grouping["groups"]
        self.assertEqual(groups["oil-resonance"]["codes"], ["600444", "600333"])
        self.assertEqual(groups["oil-opposite"]["codes"], ["600666"])
        self.assertEqual(groups["oil-remainder"]["codes"], ["600777", "600888"])
        self.assertEqual(groups["oil-remainder"]["members"][0]["samePct"], 60)
        self.assertLess(groups["oil-remainder"]["members"][1]["commonDays"], 240)
        all_codes = [code for group in groups.values() for code in group["codes"]]
        self.assertCountEqual(all_codes, summary["groups"]["bank-remainder"]["codes"])

    def test_group_indices_chart_weekly_and_daily_returns(self):
        self.assertEqual(self.run_refresh()["status"], "complete")
        key = "index-custom-equal-bank-resonance"
        chart = self.manager.bank_resonance.chart(key, period="day", history_days=240)
        self.assertEqual(len(chart["bars"]), 240)
        self.assertEqual(chart["bars"][0][0], self.days[-240])
        self.assertAlmostEqual(chart["bars"][0][5], 1001.0, places=6)
        self.assertEqual(chart["meta"]["memberTotal"], 3)
        weekly = self.manager.bank_resonance.chart(key, period="week", history_days=240)
        self.assertGreater(len(weekly["bars"]), 40)
        returns = self.manager.bank_resonance.chart(key, period="day", daily=True, history_days=10)
        self.assertEqual(len(returns["rows"]), 10)
        self.assertTrue(all(row["returnPct"] is not None for row in returns["rows"]))

    def test_insufficient_240_day_history_stays_in_remainder(self):
        directions = [1 if i % 2 == 0 else -1 for i in range(240)]
        closes = self.make_prices([*directions[:120], *(-value for value in directions[120:])])
        path = self.home / "vipdoc/sh/lday/sh600444.day"
        path.write_bytes(b"".join(daily(day, close) for day, close in
                                  zip(self.days[:201], [1000, *closes[:200]])))
        status = self.run_refresh()
        self.assertEqual(status["status"], "complete")
        summary = self.manager.bank_resonance.summary()
        remainder = next(row for row in summary["groups"]["bank-remainder"]["members"]
                         if row["key"] == "600444")
        self.assertLess(remainder["commonDays"], 240)
        self.assertIn("240日有效样本不足", remainder["reason"])

    def test_explicit_refresh_backfills_historical_factor_before_eighteen(self):
        self.assertEqual(self.run_refresh()["status"], "complete")
        previous = self.manager.bank_resonance.latest_snapshot()
        missing = self.days[20]
        (self.provider.cache_dir / "days" / f"{missing}.json").unlink()
        self.clock = self.clock.replace(hour=14)
        with patch("bank_resonance.fetch_day_factors",
                   return_value={stock["code"]: 1.0 for stock in self.stocks}) as fetch:
            status = self.wait(self.manager.start({"consumer": "bank-resonance", "refresh": True}))
        self.assertEqual(status["status"], "complete")
        self.assertEqual(fetch.call_count, 1)
        self.assertTrue((self.provider.cache_dir / "days" / f"{missing}.json").is_file())
        self.assertNotEqual(self.manager.bank_resonance.latest_snapshot()["version"], previous["version"])

    def test_missing_factor_is_backfilled_by_trade_date_after_eighteen(self):
        missing = self.days[20]
        (self.provider.cache_dir / "days" / f"{missing}.json").unlink()
        self.clock = self.clock.replace(hour=19)
        fetched = []

        def fetcher(day, gate):
            fetched.append((day, gate))
            return {stock["code"]: 1.0 for stock in self.stocks}

        with patch("bank_resonance.fetch_day_factors", side_effect=fetcher) as fetch:
            status = self.wait(self.manager.start({"consumer": "bank-resonance", "refresh": True}))
        self.assertEqual(status["status"], "complete")
        self.assertEqual(fetched, [(missing, self.provider.network_gate)])
        self.assertEqual(fetch.call_count, 1)
        payload = json.loads((self.provider.cache_dir / "days" / f"{missing}.json").read_text())
        self.assertEqual(payload["date"], missing)
        self.assertEqual(self.manager.bank_resonance.summary()["diagnostics"]["factorBackfilled"], 1)

    def test_empty_snapshot_catalog_and_persistence(self):
        summary = self.manager.bank_resonance.summary()
        self.assertFalse(summary["generated"])
        self.assertTrue(all(not row["hasDailyData"] for row in summary["indices"]))
        self.assertEqual(self.run_refresh()["status"], "complete")
        version = self.manager.bank_resonance.latest_snapshot()["version"]
        replacement = IndicatorStats(self.provider, self.home / "stats.sqlite", clock=lambda: self.clock)
        self.addCleanup(replacement.close)
        self.assertEqual(replacement.bank_resonance.latest_snapshot()["version"], version)

    def test_legacy_snapshot_keeps_its_name_and_threshold_until_refresh(self):
        self.assertEqual(self.run_refresh()["status"], "complete")
        resonance = self.manager.bank_resonance
        key = "index-custom-equal-bank-resonance"
        previous = resonance.latest_snapshot()
        previous["window"]["thresholdPct"] = 65
        previous["groups"]["bank-resonance"]["name"] = "银行共振65+"
        previous["groups"]["bank-opposite"]["name"] = "银行反向65+"
        resonance._save_snapshot(previous)

        summary = resonance.summary()
        self.assertEqual(summary["refreshThresholdPct"], 60)
        self.assertEqual(summary["indices"][0]["name"], "银行共振65+ · 等权")
        chart = resonance.chart(key)
        self.assertEqual(chart["meta"]["thresholdPct"], 65)
        self.assertEqual(chart["name"], "银行共振65+ · 等权")

        self.assertEqual(self.run_refresh()["status"], "complete")
        self.assertEqual(resonance.catalog()[0]["name"], "银行共振60+ · 等权")
        chart = resonance.chart(key)
        self.assertEqual(chart["name"], "银行共振60+ · 等权")
        self.assertEqual(chart["meta"]["thresholdPct"], 60)

    def test_cancel_after_synthesis_preserves_previous_snapshot(self):
        self.assertEqual(self.run_refresh()["status"], "complete")
        resonance = self.manager.bank_resonance
        previous_version = resonance.latest_snapshot()["version"]
        synthesize = resonance._synthesize_group

        def cancel_after_last_group(job_id, group_id, *args):
            result = synthesize(job_id, group_id, *args)
            if group_id == "bank-remainder":
                self.manager.cancel(job_id)
            return result

        with patch.object(resonance, "_synthesize_group", side_effect=cancel_after_last_group):
            job = self.run_refresh()
            worker = self.manager.workers[-1]
            worker.join(timeout=5)
        self.assertFalse(worker.is_alive())
        self.assertEqual(self.manager.status(job["id"])["status"], "cancelled")
        self.assertEqual(resonance.latest_snapshot()["version"], previous_version)

    def test_st_name_and_custom_key_validation(self):
        for name in ("ST测试", "*ST测试", " st测试"):
            self.assertTrue(is_st_name(name))
        for name in ("测试ST", "平安银行", ""):
            self.assertFalse(is_st_name(name))
        self.assertTrue(is_custom_key("index-custom-equal-bank-resonance"))
        self.assertFalse(is_custom_key("index-custom-equal-bank-unknown"))
        self.assertEqual(ALGORITHM_VERSION, self.manager.bank_resonance.summary()["algorithmVersion"])

    def test_board_catalog_and_chart_route_expose_custom_indices(self):
        self.assertEqual(self.run_refresh()["status"], "complete")
        boards = BoardIndices(self.home, clock=lambda: self.clock,
                              industry=self.manager.industry_indices, provider=self.provider,
                              bank_resonance=self.manager.bank_resonance)
        catalog = boards.chart_catalog()["indices"]
        rows = [row for row in catalog if row.get("custom")]
        self.assertEqual([row["id"] for row in rows], [
            "index-custom-equal-bank-resonance", "index-custom-equal-bank-opposite",
            "index-custom-equal-bank-remainder"])
        self.assertTrue(rows[0]["generated"])
        self.assertTrue(rows[1]["hasDailyData"])
        self.assertEqual(rows[1]["memberTotal"], 1)
        chart = boards.index_chart("index-custom-equal-bank-resonance", period="day", history_days=20)
        self.assertEqual(len(chart["bars"]), 20)
        self.assertEqual(chart["meta"]["group"], "bank-resonance")

    def test_http_summary_and_custom_index_routes(self):
        self.assertEqual(self.run_refresh()["status"], "complete")
        handler = make_handler(self.provider, indicators=self.manager)
        server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        thread.start()
        base = f"http://127.0.0.1:{server.server_port}"
        with urlopen(base + "/api/bank-resonance", timeout=10) as response:
            summary = json.load(response)
        self.assertTrue(summary["generated"])
        self.assertEqual(summary["groups"]["bank-resonance"]["count"], 3)
        with urlopen(base + "/api/industry-indices/index-custom-equal-bank-resonance"
                     "?period=day&historyDays=5", timeout=10) as response:
            chart = json.load(response)
        self.assertEqual(len(chart["bars"]), 5)
        self.assertTrue(chart["meta"]["custom"])
