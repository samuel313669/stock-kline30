import _bootstrap  # noqa: F401
import datetime as dt
import json
import re
from pathlib import Path
import tempfile
import sqlite3
import threading
import time
import types
import unittest
from unittest.mock import patch
from http.server import ThreadingHTTPServer
from urllib.request import Request, urlopen
from urllib.error import HTTPError

from market_data import DataError, TZ, adjust_bars, read_minute_bars
from market_stats import MarketStats, StatsNotReady
from server import make_handler
from test_market_data import minute
from test_board_indices import daily


class StatisticsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.as_of = dt.datetime(2026, 9, 26, 16, tzinfo=TZ)
        self.stocks = [{"key": f"{i:06}", "code": f"{i:06}.SZ", "exchange": "sz", "name": f"股票{i}"} for i in range(1, 7)]
        self.provider = types.SimpleNamespace(home=self.home, catalog=lambda: {"stocks": self.stocks})
        self.path = self.home / "statistics.sqlite"
        self.manager = MarketStats(self.provider, self.path, clock=lambda: self.as_of)
        self.write(1, [("2026-01-05", "up"), ("2026-01-06", "flat"), ("2026-01-07", "down")])
        self.write(2, [("2026-01-07", "up")])
        self.write(3, [])  # Empty file.
        self.file(4).write_bytes(b"broken")
        # Stock 5 is missing; stock 6 has an incomplete candle only.
        self.file(6).write_bytes(minute(dt.date(2026, 1, 5), 575))

    def file(self, number):
        path = self.home / "vipdoc/sz/fzline" / f"sz{number:06}.lc5"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def write(self, number, records):
        prices = {"up": (10, 12, 9, 11), "flat": (10, 12, 9, 10), "down": (10, 12, 9, 9)}
        self.file(number).write_bytes(b"".join(minute(dt.date.fromisoformat(day), m, prices[tone])
                                             for day, tone in records for m in range(575, 601, 5)))

    def build(self, manager=None):
        manager = manager or self.manager
        job = manager.start()
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            status = manager.status(job["id"])
            if status["status"] != "running":
                self.assertEqual(status["status"], "complete", status)
                return status
            time.sleep(.01)
        self.fail("Statistics job did not finish")

    def test_sample_weighting_flat_denominator_and_coverage(self):
        job = self.build()
        self.assertEqual([job[k] for k in ("success", "missing", "empty", "error")], [2, 1, 2, 1])
        result = self.manager.query({})
        summary = result["summary"][0]
        self.assertEqual((summary["count"], summary["up"], summary["down"], summary["flat"]), (4, 2, 1, 1))
        self.assertEqual(summary["upRate"], 50)  # Stock-equal would be 66.67%.
        self.assertEqual(summary["avgReturn"], 2.5)
        self.assertEqual(summary["avgAmplitude"], 30)
        self.assertEqual(summary["totalVolume"], 2400)
        self.assertEqual(summary["avgVolume"], 600)
        self.assertEqual(len(result["summary"]), 8)
        self.assertIsNone(result["summary"][1]["upRate"])
        self.assertEqual(result["coverage"]["noSamples"], 4)
        self.assertEqual(len(result["coverage"]["issues"]), 4)
        self.assertEqual([r["key"] for r in result["ranking"]], ["000002", "000001"])

    def test_scope_and_ranking_filters_are_separate(self):
        self.build()
        result = self.manager.query({"search": "000001", "minSamples": 2, "pageSize": 1, "page": 99})
        self.assertEqual(result["summary"][0]["count"], 4)
        self.assertEqual(result["total"], 1)
        self.assertEqual(result["page"], 1)
        result = self.manager.query({"codes": ["000001", "000001", "999999"], "start": "2026-01-06", "end": "2026-01-07"})
        self.assertEqual(result["coverage"]["total"], 1)
        self.assertEqual(result["summary"][0]["count"], 2)
        self.assertEqual(result["summary"][0]["upRate"], 0)
        self.assertEqual(self.manager.query({"codes": []})["coverage"]["total"], 0)
        self.assertEqual(self.manager.query({"slot": "15:00"})["total"], 0)

    def test_polyphonic_legacy_ranking_and_export_are_consistent(self):
        self.stocks[0]["name"] = "长鑫科技"
        self.stocks[1]["name"] = "重庆银行"
        self.build()
        summary = self.manager.query({})["summary"]
        for query, expected in [(q, "000001") for q in ("cxkj", "zxkj", "changxinkeji", "zhangxinkeji")] + [("zqyx", "000002")]:
            for export in (False, True):
                result = self.manager.query({"search": query}, export=export)
                self.assertEqual([row["key"] for row in result["ranking"]], [expected])
                self.assertEqual(result["summary"], summary)

    def test_pinyin_ranking_and_export_keep_unfiltered_summary(self):
        self.stocks[0]["name"] = "平安银行"
        self.stocks[1]["name"] = "重庆银行"
        self.build()
        original = self.manager.query({})["summary"]
        for query in ("平安", "000001", "PAYH", "ｐｉｎｇ ａｎ'ｙｉｎ-ｈａｎｇ"):
            with self.subTest(query=query):
                result = self.manager.query({"search": query}, export=True)
                self.assertEqual([row["key"] for row in result["ranking"]], ["000001"])
                self.assertEqual(result["summary"], original)
        self.assertEqual(self.manager.query({"search": "cqyh"})["ranking"][0]["key"], "000002")

    def test_incremental_retry_restart_and_one_file_change(self):
        self.build()
        restarted = MarketStats(self.provider, self.path, clock=lambda: self.as_of)
        with patch("market_stats.read_minute_bars", wraps=read_minute_bars) as reader:
            job = self.build(restarted)
            self.assertEqual(job["cached"], 5)
            self.assertEqual(reader.call_count, 1)  # Retry previous failure only.
            self.write(2, [("2026-01-08", "down")])
            reader.reset_mock()
            job = self.build(restarted)
            self.assertEqual(reader.call_count, 2)
            self.assertEqual(job["cached"], 4)
        self.assertEqual(restarted.query({})["summary"][0]["count"], 4)
        self.assertEqual(restarted.query({})["summary"][0]["upRate"], 25)

    def test_job_reuse_and_no_partial_results(self):
        entered, release = threading.Event(), threading.Event()
        def blocked(*args, **kwargs):
            entered.set()
            release.wait(5)
            return read_minute_bars(*args, **kwargs)
        with patch("market_stats.read_minute_bars", side_effect=blocked):
            first = self.manager.start()
            self.assertTrue(entered.wait(3))
            self.assertEqual(self.manager.start()["id"], first["id"])
            with self.assertRaises(StatsNotReady):
                self.manager.query({})
            release.set()
            deadline = time.monotonic() + 5
            while self.manager.status(first["id"])["status"] == "running" and time.monotonic() < deadline:
                time.sleep(.01)
        self.assertEqual(self.manager.status(first["id"])["status"], "complete")

    def test_default_common_calendar_not_per_stock_last_sixty(self):
        days = [dt.date(2026, 1, 1) + dt.timedelta(days=i) for i in range(70)]
        self.write(1, [(d.isoformat(), "up") for d in days])
        self.write(2, [(days[0].isoformat(), "up")])
        self.build()
        result = self.manager.query({})
        self.assertEqual(result["start"], days[10].isoformat())
        self.assertEqual(result["tradingDays"], 60)
        self.assertEqual(result["total"], 1)
        self.assertIn("所选日期无有效样本", [r["reason"] for r in result["coverage"]["issues"]])

    def test_time_cutoff_advances_without_file_change_and_new_year(self):
        self.as_of = dt.datetime(2026, 1, 5, 9, 59, tzinfo=TZ)
        self.build()
        self.assertEqual(self.manager.query({})["summary"][0]["count"], 0)
        self.as_of = dt.datetime(2026, 1, 5, 10, tzinfo=TZ)
        self.build()
        self.assertEqual(self.manager.query({})["summary"][0]["count"], 1)
        self.as_of = dt.datetime(2027, 1, 5, 16, tzinfo=TZ)
        with self.assertRaises(StatsNotReady):
            self.manager.query({})
        self.build()
        self.assertEqual(self.manager.query({})["summary"][0]["count"], 0)

    def test_raw_and_adjusted_statistics_agree(self):
        self.build()
        bars, _ = read_minute_bars(self.file(1), 2026, self.as_of)
        factors = {b[0]: 2 ** i for i, b in enumerate(bars)}
        row = next(r for r in self.manager.query({})["ranking"] if r["key"] == "000001")
        for mode in ("none", "qfq", "hfq"):
            adjusted = adjust_bars(bars, factors, mode)
            self.assertAlmostEqual(row["avgReturn"], sum((b[5] - b[2]) / b[2] * 100 for b in adjusted) / len(adjusted))
            self.assertAlmostEqual(row["avgAmplitude"], sum((b[3] - b[4]) / b[2] * 100 for b in adjusted) / len(adjusted))
            self.assertEqual(row["up"], sum(b[5] > b[2] for b in adjusted))

    def test_input_validation(self):
        self.build()
        for query in ({"start": "2025-01-01"}, {"start": "2026-02-01", "end": "2026-01-01"},
                      {"end": "2026-12-31"}, {"days": 1}, {"slot": []}, {"sort": []},
                      {"minSamples": -1}, {"pageSize": 0}, {"page": True}, {"codes": "all"}):
            with self.subTest(query=query), self.assertRaises(DataError):
                self.manager.query(query)

    def test_sort_ties_cache_reuse_and_removed_catalog_member(self):
        self.write(2, [("2026-01-05", "up"), ("2026-01-06", "flat"), ("2026-01-07", "down")])
        self.build()
        result = self.manager.query({})
        self.assertEqual([r["key"] for r in result["ranking"]], ["000001", "000002"])
        with patch.object(self.manager, "_connect", side_effect=AssertionError("Must reuse aggregate cache")):
            self.manager.query({"slot": "15:00", "search": "stock", "page": 2, "sort": "avgReturn"})
            self.manager.query({"codes": ["000001"]})
        self.stocks.pop(1)
        self.build()
        result = self.manager.query({})
        self.assertEqual(result["coverage"]["total"], 5)
        self.assertEqual(result["summary"][0]["count"], 3)

    def test_failed_build_commits_can_resume_after_restart(self):
        db = self.manager._connect()
        self.manager._schema(db)
        db.execute("""CREATE TRIGGER fail_second BEFORE INSERT ON sources WHEN NEW.key='000002'
                      BEGIN SELECT RAISE(ABORT, 'simulated disk failure'); END""")
        db.close()
        job = self.manager.start()
        deadline = time.monotonic() + 5
        while self.manager.status(job["id"])["status"] == "running" and time.monotonic() < deadline:
            time.sleep(.01)
        self.assertEqual(self.manager.status(job["id"])["status"], "failed")
        with self.assertRaises(StatsNotReady):
            self.manager.query({})
        with sqlite3.connect(self.path) as db:
            db.execute("DROP TRIGGER fail_second")
        db.close()
        restarted = MarketStats(self.provider, self.path, clock=lambda: self.as_of)
        result = self.build(restarted)
        self.assertEqual(result["cached"], 1)
        self.assertEqual(restarted.query({})["summary"][0]["count"], 4)

    def test_all_segment_summaries_match_individual_queries_and_scope(self):
        self.build()
        result = {"version": self.manager.snapshot["version"], "segments": [
            {"start": "2026-01-05", "end": "2026-01-06", "number": 1},
            {"start": "2026-01-07", "end": "2026-01-07", "number": 2}]}
        for scope in ({}, {"codes": ["000001"]}, {"codes": []}):
            batch = self.manager.with_segment_summaries(result, scope)
            self.assertEqual(len(batch["segments"]), 2)
            for segment in batch["segments"]:
                self.assertEqual(len(segment["summary"]), 8)
                single = self.manager.query({**scope, "start": segment["start"], "end": segment["end"]})
                self.assertEqual(segment["summary"], single["summary"])
                self.assertEqual(segment["overallSummary"], single["overallSummary"])
            self.assertEqual(batch["scopeTotal"], 6 if not scope else len(scope["codes"]))
        with patch.object(self.manager, "_connect", side_effect=AssertionError("Cached batch should not scan again")):
            self.assertEqual(self.manager.with_segment_summaries(result, {"search": "nothing", "minSamples": 999}),
                             self.manager.with_segment_summaries(result, {}))
        with self.assertRaises(StatsNotReady):
            self.manager.with_segment_summaries({**result, "version": "stale"}, {})

    def test_overall_summary_deduplicates_stocks_and_weights_samples(self):
        with self.file(1).open("ab") as stream:
            stream.write(b"".join(minute(dt.date(2026, 1, 5), m, (10, 12, 9, 11)) for m in range(605, 631, 5)))
        self.build()
        data = self.manager.query({})
        self.assertEqual(sum(row["stocks"] for row in data["summary"]), 3)
        total = data["overallSummary"]
        self.assertEqual((total["stocks"], total["count"], total["up"], total["down"], total["flat"]), (2, 5, 3, 1, 1))
        self.assertEqual(total["upRate"], 60)
        self.assertAlmostEqual(total["avgReturn"], 4)
        self.assertEqual(total["totalVolume"], 3000)

    def test_compare_weighting_deltas_and_shared_scope(self):
        self.build()
        a = {"start": "2026-01-05", "end": "2026-01-05"}
        b = {"start": "2026-01-06", "end": "2026-01-07"}
        result = self.manager.compare({"a": a, "b": b, "search": "not-a-stock", "minSamples": 999})
        self.assertEqual(result["scopeTotal"], 6)
        self.assertEqual((result["a"]["tradingDays"], result["b"]["tradingDays"]), (1, 2))
        for key, period in (("a", a), ("b", b)):
            self.assertEqual(result[key]["summary"], self.manager.query(period)["summary"])
        diff = result["difference"][0]
        self.assertEqual((diff["count"], diff["stocks"], diff["up"], diff["down"], diff["flat"]), (2, 1, 0, 1, 1))
        self.assertAlmostEqual(diff["upRate"], -200 / 3)
        self.assertEqual(diff["avgReturn"], -10)
        self.assertEqual(diff["avgAmplitude"], 0)
        self.assertEqual((diff["totalVolume"], diff["avgVolume"]), (1200, 0))
        self.assertIsNone(result["difference"][1]["upRate"])
        scoped = self.manager.compare({"a": a, "b": b, "codes": ["000001", "000001", "999999"]})
        self.assertEqual(scoped["scopeTotal"], 1)
        self.assertEqual(scoped["b"]["summary"][0]["upRate"], 0)
        self.assertEqual(scoped["difference"][0]["avgReturn"], -15)

    def test_compare_overlaps_reversed_periods_empty_samples_and_cache(self):
        self.build()
        a = {"start": "2026-01-05", "end": "2026-01-06"}
        b = {"start": "2026-01-06", "end": "2026-01-07"}
        result = self.manager.compare({"a": a, "b": b})
        self.assertEqual([result[key]["summary"][0]["count"] for key in ("a", "b")], [2, 3])
        with patch.object(self.manager, "_connect", side_effect=AssertionError("Swapping should reuse date caches")):
            swapped = self.manager.compare({"a": b, "b": a})
        for normal, reverse in zip(result["difference"], swapped["difference"]):
            for key, value in normal.items():
                self.assertEqual(reverse[key], value if key == "slot" or value is None else -value)
        empty = self.manager.compare({"a": a, "b": b, "codes": []})
        self.assertEqual(empty["scopeTotal"], 0)
        self.assertTrue(all(r["count"] == 0 and r["avgReturn"] is None for r in empty["difference"]))
        no_data = self.manager.compare({"a": a, "b": {"start": "2026-02-01", "end": "2026-02-02"}})
        self.assertEqual(no_data["b"]["tradingDays"], 0)
        self.assertEqual(no_data["difference"][0]["count"], -2)
        self.assertIsNone(no_data["difference"][0]["avgReturn"])

    def test_compare_validation_and_version(self):
        a = {"start": "2026-01-05", "end": "2026-01-07"}
        with self.assertRaises(StatsNotReady):
            self.manager.compare({"a": a, "b": a})
        self.build()
        for payload in ([], {}, {"a": a}, {"a": a, "b": []}, {"a": a, "b": {"start": a["start"]}},
                        {"a": a, "b": {"start": "2026-01-07", "end": "2026-01-05"}},
                        {"a": a, "b": {"start": "2025-01-01", "end": "2026-01-05"}},
                        {"a": a, "b": {"start": "2026-01-01", "end": "2026-12-31"}},
                        {"a": a, "b": a, "codes": "all"}):
            with self.subTest(payload=payload), self.assertRaises(DataError):
                self.manager.compare(payload)
        with self.assertRaises(StatsNotReady):
            self.manager.compare({"a": a, "b": a, "version": "stale"})
        version = self.manager.snapshot["version"]
        identical = self.manager.compare({"a": a, "b": a, "version": version})
        self.assertEqual(identical["version"], version)
        self.assertTrue(all(value == 0 for key, value in identical["difference"][0].items() if key != "slot"))

    def test_http_post_poll_query_and_file_origin_cors(self):
        config = self.home / "T0002/hq_cache/tdxzs3.cfg"
        config.parent.mkdir(parents=True)
        config.write_bytes("煤炭|881001|12|1|0|X10".encode("gbk"))
        daily_path = self.home / "vipdoc/sh/lday/sh881001.day"
        daily_path.parent.mkdir(parents=True)
        daily_path.write_bytes(daily("2025-12-31") + daily("2026-01-05", 10400) + daily("2026-01-07", 10400))
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.provider, self.manager))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"
        with urlopen(base + "/") as response:
            page = response.read().decode("utf-8")
        scripts = re.findall(r'<script src="([^"]+)"', page)
        self.assertTrue(scripts)
        for script in scripts:
            with self.subTest(script=script), urlopen(base + "/" + script) as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(response.headers.get_content_type(), "text/javascript")
                self.assertTrue(response.read())
        req = Request(base + "/api/market-stats/query", method="OPTIONS", headers={"Origin": "null"})
        with urlopen(req) as response:
            self.assertEqual(response.status, 204)
            self.assertEqual(response.headers["Access-Control-Allow-Origin"], "null")
        def post(path, payload, origin="null"):
            return urlopen(Request(base + path, data=json.dumps(payload).encode(),
                                   headers={"Content-Type": "application/json", "Origin": origin}))
        with self.assertRaises(HTTPError) as error:
            post("/api/market-stats/query", {})
        self.assertEqual(error.exception.code, 409)
        error.exception.close()
        with post("/api/board-indices/markers", {"boardIds": ["sh:881001"], "threshold": 3}) as response:
            self.assertEqual(json.load(response)["markers"][0]["date"], "2026-01-05")
            self.assertEqual(response.headers["Access-Control-Allow-Origin"], "null")
        self.build()
        with urlopen(base + "/api/board-indices") as response:
            self.assertEqual(json.load(response)["indices"][0]["id"], "sh:881001")
        with patch('market_data.now', return_value=self.as_of):
            with urlopen(base + "/api/industry-indices/index-sh-881001?period=day&historyDays=2") as response:
                chart = json.load(response)
                self.assertEqual(chart['key'], 'index-sh-881001')
                self.assertEqual(chart['meta']['adjustmentKey'], 'none')
                self.assertTrue(chart['bars'])
            with urlopen(base + "/api/industry-indices/index-sh-881001/daily-returns?historyDays=2") as response:
                self.assertEqual(json.load(response)['key'], 'index-sh-881001')
        for suffix, expected in [('index-sh-881001?adjust=qfq', 422), ('index-sh-999999', 404)]:
            with self.assertRaises(HTTPError) as error: urlopen(base + '/api/industry-indices/' + suffix)
            self.assertEqual(error.exception.code, expected)
            error.exception.close()
        with post("/api/market-stats/segments", {"boardId": "sh:881001"}) as response:
            segments = json.load(response)
            self.assertEqual(segments["segments"][0]["end"], "2026-01-05")
            self.assertNotIn("summary", segments["segments"][0])
        with post("/api/market-stats/segments", {"boardId": "sh:881001", "includeSummaries": True}) as response:
            batch = json.load(response)
            self.assertEqual(len(batch["segments"]), 2)
            self.assertEqual([len(s["summary"]) for s in batch["segments"]], [8, 8])
            self.assertEqual([s["summary"][0]["count"] for s in batch["segments"]], [1, 3])
        selected = segments["segments"][0]
        params = {"start": selected["start"], "end": selected["end"], "version": segments["version"]}
        with post("/api/market-stats/query", params) as response:
            selected_stats = json.load(response)
        self.assertEqual(selected_stats["summary"], self.manager.query({"start": selected["start"], "end": selected["end"]})["summary"])
        with self.assertRaises(HTTPError) as error:
            post("/api/market-stats/query", {**params, "version": "stale"})
        self.assertEqual(error.exception.code, 409)
        error.exception.close()
        with post("/api/market-stats/query", {}) as response:
            self.assertEqual(json.load(response)["summary"][0]["count"], 4)
        with post("/api/market-stats/compare", {"a": params, "b": {"start": "2026-01-06", "end": "2026-01-07"}}) as response:
            comparison = json.load(response)
            self.assertEqual(response.headers["Access-Control-Allow-Origin"], "null")
            self.assertEqual(len(comparison["difference"]), 8)
            self.assertEqual(comparison["difference"][0]["avgReturn"], -10)
        with self.assertRaises(HTTPError) as error:
            post("/api/market-stats/compare", {"a": params})
        self.assertEqual(error.exception.code, 422)
        error.exception.close()
        with self.assertRaises(HTTPError) as error:
            post("/api/market-stats/jobs", {}, "https://example.com")
        self.assertEqual(error.exception.code, 403)
        error.exception.close()

    def test_slot_matrix_pagination_missing_slots_cache_and_export(self):
        # Give stock 1 both 10:00 and 10:30 bars on 2026-01-07 while stock 2 only has 10:00.
        day = dt.date(2026, 1, 7)
        slot1 = b"".join(minute(day, m, (10, 12, 9, 11)) for m in range(575, 601, 5))
        slot2 = b"".join(minute(day, m, (10, 12, 9, 9)) for m in range(605, 631, 5))
        self.file(1).write_bytes(slot1 + slot2)
        self.build()

        page1 = self.manager.query({"page": 1, "pageSize": 1})
        self.assertEqual([r["key"] for r in page1["slotMatrix"]], ["000001"])
        s1_slots = page1["slotMatrix"][0]["slots"]
        self.assertEqual(set(s1_slots), {"10:00", "10:30", "11:00", "11:30", "13:30", "14:00", "14:30", "15:00"})
        self.assertEqual(s1_slots["10:00"]["avgReturn"], 10.0)
        self.assertEqual(s1_slots["10:30"]["avgReturn"], -10.0)
        for empty_slot in ("11:00", "11:30", "13:30", "14:00", "14:30", "15:00"):
            self.assertIsNone(s1_slots[empty_slot])

        page2 = self.manager.query({"page": 2, "pageSize": 1})
        self.assertEqual([r["key"] for r in page2["slotMatrix"]], ["000002"])
        s2_slots = page2["slotMatrix"][0]["slots"]
        self.assertEqual(s2_slots["10:00"]["avgReturn"], 10.0)
        self.assertIsNone(s2_slots["10:30"])

        # Cache hit preserves identical slotMatrix, while export omits it.
        cached_page2 = self.manager.query({"page": 2, "pageSize": 1})
        self.assertEqual(cached_page2["slotMatrix"], page2["slotMatrix"])
        exported = self.manager.query({}, export=True)
        self.assertNotIn("slotMatrix", exported)

        # Scope / search filtering and snapshot rebuild update slotMatrix cleanly.
        filtered = self.manager.query({"codes": ["000001"], "search": "000001"})
        self.assertEqual([r["key"] for r in filtered["slotMatrix"]], ["000001"])
        self.file(2).write_bytes(slot1 + slot2)
        self.build()
        rebuilt = self.manager.query({"codes": ["000002"]})
        self.assertEqual(rebuilt["slotMatrix"][0]["slots"]["10:30"]["avgReturn"], -10.0)


if __name__ == "__main__":
    unittest.main()
