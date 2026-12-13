import _bootstrap  # noqa: F401
import datetime as dt
from http.server import ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from market_data import DataError, MarketData, TZ
from server import make_handler
from stock_events import StockEvents, announcement, classify_title
from test_board_indices import daily


class StockEventsTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.provider = MarketData(self.home, self.home / "factors")
        self.stock = {"key": "600900", "code": "600900.SH", "name": "股票甲", "exchange": "sh"}
        self.provider.catalog = lambda: {"stocks": [self.stock]}
        self.at = dt.datetime(2026, 4, 8, 16, tzinfo=TZ)
        self.fetch = Mock(return_value=[])
        self.manager = self.manager_for(self.fetch)

    def manager_for(self, fetch):
        manager = StockEvents(self.provider, clock=lambda: self.at, path=self.home / "events.sqlite3", fetch=fetch)
        self.addCleanup(manager.close)
        return manager

    def row(self, title="2026年度业绩预增公告", date="20260105", **changes):
        return {"ts_code": self.stock["code"], "ann_date": date, "title": title,
                "url": "https://example.com/notice.pdf", "rec_time": "2026-01-05 18:00:00", **changes}

    def start(self, **changes):
        job = self.manager.start({"key": self.stock["key"], "start": "2026-01-05", "end": "2026-01-08", **changes})
        return self.finish(job)

    def finish(self, job):
        deadline = time.monotonic() + 3
        while job["status"] in ("queued", "running"):
            if time.monotonic() > deadline:
                self.fail("Announcement job did not finish")
            time.sleep(.005)
            job = self.manager.status(job["id"])
        return job

    def test_direction_rules_and_major_labels_are_explainable(self):
        positives = ("年度业绩预增公告", "年度业绩扭亏为盈公告", "签订重大合同公告", "中标重大项目公告", "撤销退市风险警示公告")
        negatives = ("年度业绩预亏公告", "年度业绩首亏公告", "年度业绩续亏公告", "年度业绩预减公告",
                     "关于收到证监会立案告知书的公告", "收到行政处罚决定书公告", "实施退市风险警示公告", "终止上市公告", "重大合同终止公告", "终止签订重大合同公告")
        for title in positives:
            self.assertEqual(classify_title(title)[0], "bullish", title)
        for title in negatives:
            self.assertEqual(classify_title(title)[0], "bearish", title)
        self.assertTrue(classify_title("关于收到立案告知书的公告")[1])
        self.assertFalse(classify_title("收到行政处罚决定书公告")[1])
        self.assertIn("合同", classify_title("签订重大合同公告")[2])

    def test_denials_progress_generic_titles_and_conflicts_remain_unknown(self):
        for title in ("业绩预告公告", "风险提示公告", "否认业绩预亏的公告", "不存在终止上市风险", "未收到行政处罚决定书",
                      "立案调查进展公告", "签订重大合同进展情况的公告", "业绩预增更正公告", "业绩预增与重大合同终止公告",
                      "关于收到撤销行政处罚决定书的公告", "关于终止立案调查的公告", "关于免予行政处罚的公告"):
            self.assertIsNone(classify_title(title)[0], title)

    def test_publication_time_uses_beijing_and_date_only_is_end_of_day(self):
        self.assertEqual(announcement(self.row(rec_time="2026-01-05T02:10:00+00:00"), self.stock["code"])["publishedAt"], "2026-01-05 10:10:00")
        for value in (None, "NaT", "nan", "bad", "2026-01-05"):
            event = announcement(self.row(rec_time=value), self.stock["code"])
            self.assertEqual((event["publishedAt"], event["precision"]), ("2026-01-05 23:59:59", "date"))
        self.assertEqual(announcement(self.row(url="javascript:alert(1)"), self.stock["code"])["url"], "")
        for changes in ({"ts_code": "000001.SZ"}, {"ann_date": "20260230"}, {"title": ""}):
            with self.assertRaises(DataError):
                announcement(self.row(**changes), self.stock["code"])

    def test_duplicates_and_refresh_preserve_corrections_across_restart(self):
        self.fetch.return_value = [self.row(), self.row()]
        result = self.start()
        self.assertEqual(len(result["events"]), 1)
        event = self.manager.override(result["events"][0]["id"], {"direction": "bearish", "hidden": True, "note": " 自己核对 "})
        self.assertEqual((event["direction"], event["hidden"], event["note"]), ("bearish", True, "自己核对"))
        self.fetch.return_value = [self.row(title="更正后的业绩预增公告")]
        refreshed = self.start(refresh=True)["events"][0]
        self.assertEqual(refreshed["direction"], "bearish")
        self.assertTrue(refreshed["corrected"])
        restarted = self.manager_for(self.fetch)
        job = self.finish(restarted.start({"key": "600900", "start": "2026-01-05", "end": "2026-01-08"}))
        self.assertEqual(job["events"][0]["note"], "自己核对")
        reset = restarted.override(event["id"], {"reset": True})
        self.assertEqual(reset["direction"], "bullish")
        self.assertFalse(reset["hidden"])
        self.assertFalse(reset["corrected"])

    def test_history_reuse_and_missing_intervals_do_not_repeat_fetches(self):
        self.start()
        self.start()
        self.assertEqual(self.fetch.call_count, 1)
        self.start(start="2026-01-03", end="2026-01-10")
        self.assertEqual([(call.args[1], call.args[2]) for call in self.fetch.call_args_list],
                         [("2026-01-05", "2026-01-08"), ("2026-01-03", "2026-01-04"), ("2026-01-09", "2026-01-10")])

    def test_previous_local_trading_day_is_included_without_adjustment_calls(self):
        path = self.home / "vipdoc/sh/lday/sh600900.day"
        path.parent.mkdir(parents=True)
        path.write_bytes(daily("2026-01-02", 1000) + daily("2026-01-05", 1000))
        self.provider.factors = Mock(side_effect=AssertionError("Events must not fetch prices/factors"))
        result = self.start()
        self.assertEqual(result["start"], "2026-01-02")
        self.assertEqual(self.fetch.call_args.args[1], "2026-01-02")
        self.provider.factors.assert_not_called()

    def test_recent_range_refreshes_after_fifteen_minutes_only(self):
        self.start(start="2026-03-01", end="2026-04-08")
        count = self.fetch.call_count
        self.at += dt.timedelta(minutes=14)
        self.start(start="2026-03-01", end="2026-04-08")
        self.assertEqual(self.fetch.call_count, count)
        self.at += dt.timedelta(minutes=2)
        self.start(start="2026-03-01", end="2026-04-08")
        self.assertEqual(self.fetch.call_args.args[1:], ("2026-04-02", "2026-04-08"))

    def test_limit_splits_ranges_and_saturated_single_day_remains_incomplete(self):
        def fetch(code, start, end):
            return [{}] * 2000 if start != end else []
        self.manager.fetch = Mock(side_effect=fetch)
        self.assertEqual(self.start()["status"], "complete")
        self.assertEqual(self.manager.fetch.call_count, 7)
        self.manager.fetch = lambda *args: [{}] * 2000
        result = self.start(start="2026-02-01", end="2026-02-01")
        self.assertEqual(result["status"], "error")
        self.assertFalse(result["coverageComplete"])
        self.assertIn("上限", result["error"])

    def test_failed_refresh_keeps_cached_events_and_success_time(self):
        self.fetch.return_value = [self.row()]
        before = self.start()
        self.fetch.side_effect = DataError("公告权限不足")
        result = self.start(refresh=True)
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["events"], before["events"])
        self.assertEqual(result["lastUpdated"], before["lastUpdated"])
        count = self.fetch.call_count
        self.assertEqual(self.start()["status"], "error")
        self.assertEqual(self.fetch.call_count, count)

    def test_successful_refresh_supersedes_old_failure_cooldown_and_reuses_coverage(self):
        self.fetch.side_effect = DataError("首次获取失败")
        failed = self.start()
        self.assertEqual(failed["status"], "error")
        self.assertEqual(self.start()["id"], failed["id"])
        self.assertEqual(self.fetch.call_count, 1)
        self.fetch.side_effect = None
        self.fetch.return_value = [self.row()]
        refreshed = self.start(refresh=True)
        self.assertEqual(refreshed["status"], "complete")
        self.assertTrue(refreshed["coverageComplete"])
        self.assertEqual(self.fetch.call_count, 2)
        for _ in range(2):
            cached = self.start()
            self.assertEqual(cached["status"], "complete")
            self.assertTrue(cached["coverageComplete"])
            self.assertEqual(cached["events"], refreshed["events"])
        self.assertEqual(self.fetch.call_count, 2)
        self.assertEqual(self.manager.status(failed["id"])["status"], "error", "Historical status is retained")
        self.fetch.side_effect = DataError("再次刷新失败")
        latest = self.start(refresh=True)
        self.assertEqual(latest["status"], "error")
        self.assertEqual(self.start()["id"], latest["id"], "The newest failure still has a cooldown")
        self.assertEqual(self.fetch.call_count, 3)

    def test_success_in_another_range_does_not_clear_failure_cooldown(self):
        self.fetch.side_effect = DataError("获取失败")
        failed = self.start()
        self.fetch.side_effect = None
        self.assertEqual(self.start(start="2026-02-01", end="2026-02-02", refresh=True)["status"], "complete")
        self.assertEqual(self.start()["id"], failed["id"])
        self.assertEqual(self.fetch.call_count, 2)

    def test_inflight_jobs_coalesce_and_late_poll_reads_latest_override(self):
        entered, release = threading.Event(), threading.Event()
        def fetch(*args):
            entered.set()
            release.wait(2)
            return [self.row()]
        self.manager.fetch = fetch
        payload = {"key": "600900", "start": "2026-01-05", "end": "2026-01-08"}
        first = self.manager.start(payload)
        self.assertTrue(entered.wait(1))
        self.assertEqual(self.manager.start(payload)["id"], first["id"])
        release.set()
        result = self.finish(first)
        self.manager.override(result["events"][0]["id"], {"hidden": True})
        self.assertTrue(self.manager.status(first["id"])["events"][0]["hidden"])

    def test_invalid_requests_and_override_fields_are_rejected(self):
        for changes in ({"key": "000001"}, {"start": "2026-02-30"}, {"start": "2026-01-10"}, {"refresh": "true"}):
            with self.assertRaises(DataError):
                self.start(**changes)
        self.fetch.return_value = [self.row()]
        identity = self.start()["events"][0]["id"]
        for payload in ({"direction": "up"}, {"hidden": 1}, {"note": "a" * 501}, {"unknown": True}):
            with self.assertRaises(DataError):
                self.manager.override(identity, payload)

    def test_missing_token_and_network_errors_redact_credentials(self):
        manager = self.manager_for(None)
        with patch.dict("os.environ", {"TUSHARE_TOKEN": "", "TS_TOKEN": ""}):
            with self.assertRaisesRegex(DataError, "未设置"):
                manager._fetch("600900.SH", "2026-01-05", "2026-01-08")
        fake = Mock()
        fake.pro_api.return_value.anns_d.side_effect = RuntimeError("failed secret-token")
        with patch.dict("os.environ", {"TUSHARE_TOKEN": "secret-token"}), patch.dict("sys.modules", {"tushare": fake}):
            with self.assertRaises(DataError) as caught:
                manager._fetch("600900.SH", "2026-01-05", "2026-01-08")
            self.assertNotIn("secret-token", str(caught.exception))

    def test_http_jobs_status_override_and_local_access(self):
        self.fetch.return_value = [self.row()]
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.provider, stock_events=self.manager))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"
        def post(path, body, origin=None):
            headers = {"Content-Type": "application/json"}
            if origin:
                headers["Origin"] = origin
            with urlopen(Request(base + path, data=json.dumps(body).encode(), headers=headers), timeout=3) as response:
                return json.load(response)
        job = self.finish(post("/api/stock-events/jobs", {"key": "600900", "start": "2026-01-05", "end": "2026-01-08"}))
        identity = job["events"][0]["id"]
        self.assertTrue(post(f"/api/stock-events/{identity}/override", {"hidden": True})["hidden"])
        with urlopen(base + "/api/stock-events/jobs/" + job["id"]) as response:
            self.assertTrue(json.load(response)["events"][0]["hidden"])
        with self.assertRaises(HTTPError) as caught:
            post("/api/stock-events/jobs", {}, "https://example.com")
        self.assertEqual(caught.exception.code, 403)
