import _bootstrap  # noqa: F401
import copy
import csv
from concurrent.futures import Future, ThreadPoolExecutor
import datetime as dt
import io
import json
import logging
import sys
import threading
import time
import types
import unittest
from unittest.mock import patch
from http.server import ThreadingHTTPServer
from urllib.request import Request, urlopen

from board_indices import BoardIndices, parse_daily
from csv_exports import export_csv
from market_data import MarketData, DataError
from market_stats import StatsNotReady
from runtime_support import NetworkGate, SecretFilter
from segment_search import compute_search, percentile
import test_market_stats as market_fixture
import test_segment_search as search_fixture
import test_period_stats as period_fixture
from test_board_indices import daily


class OptimizationTests(unittest.TestCase):
    def setUp(self):
        self.fixture = market_fixture.StatisticsTests("test_input_validation")
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.manager = self.fixture.manager

    def test_index_migration_keeps_rows_and_cache_versions(self):
        self.fixture.build()
        first = self.manager.query({})
        with self.manager._connect() as db:
            before = db.execute("SELECT COUNT(*) FROM candles").fetchone()[0]
            self.manager._schema(db)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM candles").fetchone()[0], before)
            self.assertIn("candles_date_cover", [row[1] for row in db.execute("PRAGMA index_list(candles)")])
        self.fixture.build()
        second = self.manager.query({})
        self.assertNotEqual(first["version"], second["version"])
        self.assertEqual(first["summary"], second["summary"])
        self.assertTrue(all(key[0] == second["version"] for key in self.manager.cache))

    def test_heavy_query_leaves_status_free_and_refresh_rejects_old_result(self):
        job = self.fixture.build()
        entered, release = threading.Event(), threading.Event()
        original = self.manager._read_connect
        class Connection:
            def __init__(self, wrapped): self.wrapped = wrapped
            def __getattr__(self, name): return getattr(self.wrapped, name)
            def __enter__(self): self.wrapped.__enter__(); return self
            def __exit__(self, *args): return self.wrapped.__exit__(*args)
            def execute(self, sql, *args):
                if "SELECT key, slot, COUNT(*)" in sql:
                    entered.set()
                    if not release.wait(5): raise RuntimeError("query gate timed out")
                return self.wrapped.execute(sql, *args)
            def close(self): self.wrapped.close()
        with patch.object(self.manager, "_read_connect", side_effect=lambda: Connection(original())):
            with ThreadPoolExecutor(2) as pool:
                old = pool.submit(self.manager.query, {})
                try:
                    self.assertTrue(entered.wait(2))
                    self.assertEqual(pool.submit(self.manager.status, job["id"]).result(timeout=.2)["status"], "complete")
                    fresh = self.manager.start()
                finally:
                    release.set()
                with self.assertRaises(StatsNotReady): old.result(timeout=3)
        deadline = time.monotonic() + 3
        while self.manager.status(fresh["id"])["status"] == "running" and time.monotonic() < deadline: time.sleep(.01)
        self.assertEqual(self.manager.status(fresh["id"])["status"], "complete")

    def test_equal_aggregate_requests_share_one_database_read(self):
        self.fixture.build()
        entered, waiting, release = threading.Event(), threading.Event(), threading.Event()
        original, reads = self.manager._read_connect, []
        class SharedFuture(Future):
            def result(self, *args, **kwargs): waiting.set(); return super().result(*args, **kwargs)
        class Connection:
            def __init__(self, wrapped): self.wrapped = wrapped
            def __getattr__(self, name): return getattr(self.wrapped, name)
            def execute(self, sql, *args):
                if "SELECT key, slot, COUNT(*)" in sql:
                    reads.append(sql); entered.set()
                    if not release.wait(5): raise RuntimeError("query gate timed out")
                return self.wrapped.execute(sql, *args)
            def close(self): self.wrapped.close()
        with patch("market_stats.Future", SharedFuture), patch.object(self.manager, "_read_connect", side_effect=lambda: Connection(original())):
            with ThreadPoolExecutor(2) as pool:
                first = pool.submit(self.manager.query, {})
                self.assertTrue(entered.wait(2))
                second = pool.submit(self.manager.query, {"pageSize": 1})
                try: self.assertTrue(waiting.wait(2))
                finally: release.set()
                self.assertEqual(first.result()["total"], second.result()["total"])
        self.assertEqual(len(reads), 1)

    def test_export_includes_all_pages_and_quoted_names(self):
        fx = self.fixture
        fx.stocks = [dict(key=f"{i:06}", code=f"{i:06}.SZ", name='股票, "测试"' if i == 1 else f"股票{i}", exchange="sz") for i in range(1, 76)]
        for stock in fx.stocks: fx.write(int(stock["key"]), [("2026-01-05", "up")])
        fx.build()
        version = self.manager.snapshot["version"]
        body = export_csv({"type": "market-ranking", "query": {"version": version, "pageSize": 1, "page": 2}}, self.manager, None, None)
        self.assertTrue(body.startswith(b"\xef\xbb\xbf"))
        rows = list(csv.DictReader(io.StringIO(body.decode("utf-8-sig"))))
        self.assertEqual(len(rows), 75)
        self.assertEqual(rows[0]["股票代码"], "000001")
        self.assertEqual(rows[0]["股票名称"], '股票, "测试"')
        self.assertTrue(all(row["行情版本"] == version for row in rows))
        with self.assertRaises(StatsNotReady): export_csv({"type": "market-ranking", "query": {"version": "old"}}, self.manager, None, None)

    def test_csv_http_route_and_request_id(self):
        self.fixture.build()
        from server import make_handler
        server = ThreadingHTTPServer(("127.0.0.1", 0), make_handler(self.fixture.provider, self.manager))
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        try:
            request = Request(f"http://127.0.0.1:{server.server_port}/api/exports/csv", data=json.dumps({"type": "market-ranking", "query": {"version": self.manager.snapshot["version"]}}).encode(), headers={"Content-Type": "application/json", "Origin": "null"})
            with urlopen(request) as response:
                self.assertIn("text/csv", response.headers["Content-Type"])
                self.assertEqual(len(response.headers["X-Request-ID"]), 32)
                self.assertEqual(response.headers["Access-Control-Allow-Origin"], "null")
                self.assertTrue(response.read().startswith(b"\xef\xbb\xbf"))
        finally: server.shutdown(); server.server_close(); thread.join(2)

    def test_different_stock_factors_do_not_wait_for_each_other(self):
        provider = MarketData(home=self.fixture.home, cache_dir=self.fixture.home / "factors")
        provider.network_gate = NetworkGate(interval=0)
        entered, release = threading.Event(), threading.Event()
        calls = []
        def fetch(**kwargs):
            code = kwargs["ts_code"]; calls.append(code)
            if code == "000001.SZ":
                entered.set()
                if not release.wait(5): raise RuntimeError("factor gate timed out")
            return types.SimpleNamespace(to_dict=lambda _: [dict(ts_code=code, trade_date="20260105", adj_factor=1.)])
        fake = types.SimpleNamespace(pro_api=lambda *args, **kwargs: types.SimpleNamespace(adj_factor=fetch))
        with patch.dict(sys.modules, {"tushare": fake}), patch.dict("os.environ", {"TUSHARE_TOKEN": "fake-test-token"}), patch("market_data.now", return_value=self.fixture.as_of.replace(hour=18)):
            with ThreadPoolExecutor(3) as pool:
                first = pool.submit(provider.factors, "000001.SZ", 2026, {"2026-01-05"})
                self.assertTrue(entered.wait(2))
                duplicate = pool.submit(provider.factors, "000001.SZ", 2026, {"2026-01-05"})
                try:
                    second = pool.submit(provider.factors, "000002.SZ", 2026, {"2026-01-05"})
                    self.assertEqual(second.result(timeout=.5)[0]["2026-01-05"], 1.)
                finally: release.set()
                self.assertEqual(first.result()[0], duplicate.result()[0])
        self.assertEqual(calls.count("000001.SZ"), 1)


class ValidationTests(unittest.TestCase):
    def test_holdout_scores_do_not_depend_on_validation_prices(self):
        days = [(dt.date(2026, 1, 5) + dt.timedelta(days=i)).isoformat() for i in range(10)]
        def rows(last):
            blob = daily("2025-12-31", 10000)
            for i, day in enumerate(days): blob += daily(day, 10100 + i * 100 if i < 7 else last[i - 7])
            return parse_daily(blob, dt.date(2026, 1, 14))
        context = dict(dates=days, start=days[0], end=days[-1], version="v")
        payload = dict(validation="holdout70", horizon=1, minSamples=1, ranges={key: dict(min=.5, max=3, step=.5) for key in ("up", "down", "amplitude")})
        first = compute_search(BoardIndices, rows([11000, 12000, 13000]), context, payload, days[-1])
        second = compute_search(BoardIndices, rows([9000, 8000, 7000]), context, payload, days[-1])
        self.assertEqual(first["trainingRange"]["end"], days[6])
        self.assertEqual(first["validationRange"]["start"], days[7])
        self.assertEqual([(row["thresholds"], row["score"], row["metrics"], row["stability"]) for row in first["candidates"]],
                         [(row["thresholds"], row["score"], row["metrics"], row["stability"]) for row in second["candidates"]])
        self.assertNotEqual(first["candidates"][0]["validationMetrics"], second["candidates"][0]["validationMetrics"])

    def test_boundary_exclusions_and_short_ranges(self):
        fixture = search_fixture.SearchCalculationTests("test_grid_decimal_precision_validation_and_size_bound"); fixture.setUp()
        payload = {**fixture.payload, "validation": "holdout70"}
        result = compute_search(BoardIndices, fixture.rows, fixture.context, payload, fixture.days[-1])
        self.assertEqual(result["baseline"]["metrics"]["1"]["excludedReasons"]["boundary"], 1)
        with self.assertRaises(DataError): compute_search(BoardIndices, fixture.rows, {**fixture.context, "end": fixture.days[0]}, payload, fixture.days[-1])
        self.assertEqual(percentile([1, 2, 3, 4], .5), 2.5)
        self.assertAlmostEqual(percentile([1, 2, 3, 4], .1), 1.3)
        self.assertIsNone(percentile([], .5))

    def test_logs_redact_message_and_exception(self):
        with patch.dict("os.environ", {"TUSHARE_TOKEN": "secret-test-token"}):
            try: raise ValueError("secret-test-token exception")
            except ValueError: record = logging.LogRecord("test", logging.ERROR, __file__, 1, "secret-test-token message", (), sys.exc_info())
            SecretFilter().filter(record)
            self.assertNotIn("secret-test-token", record.getMessage())
            self.assertNotIn("secret-test-token", record.exc_text)


class PeriodOptimizationTests(unittest.TestCase):
    def setUp(self):
        self.fixture = period_fixture.PeriodStatisticsTests("test_invalid_requests_and_no_query_network")
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.fixture.build()

    def test_batch_reads_daily_rows_once_and_matches_individual_windows(self):
        fx = self.fixture
        spans = [{"start": fx.days[0], "end": fx.days[-1]}, {"start": fx.days[1], "end": fx.days[-1]},
                 {"start": fx.days[-1], "end": fx.days[-1]}]
        statements = []
        connect = fx.manager._read_connect
        class TracingConnection:
            def __init__(self, wrapped): self.wrapped = wrapped
            def __getattr__(self, name): return getattr(self.wrapped, name)
            def execute(self, sql, *args):
                statements.append(sql)
                return self.wrapped.execute(sql, *args)
            def close(self): self.wrapped.close()
        with patch.object(fx.manager, "_read_connect", side_effect=lambda: TracingConnection(connect())):
            batch = fx.manager.query({"ranges": spans, "codes": ["000001", "000002"]})
        self.assertEqual(sum("FROM daily" in sql for sql in statements), 1)
        for span, row in zip(spans, batch["periods"]):
            fx.manager.cache.clear()
            single = fx.manager.query({**span, "codes": ["000001", "000002"]})
            self.assertEqual(row["summary"], single["summary"])
        self.assertEqual(batch["dataMeta"]["dataEnd"], fx.days[-1])
        self.assertEqual(batch["dataMeta"]["factorFetchedAt"], fx.now.isoformat(timespec='seconds'))

    def test_period_export_all_pages_and_stale_factor_version(self):
        fx = self.fixture
        query = {"version": fx.market.snapshot["version"], "periodVersion": fx.manager.snapshot["version"],
                 "pageSize": 1, "page": 2}
        body = export_csv({"type": "period-ranking", "query": query}, fx.market, fx.manager, None)
        rows = list(csv.DictReader(io.StringIO(body.decode("utf-8-sig"))))
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["股票代码"], "000001")
        self.assertTrue(all(row["区间版本"] == query["periodVersion"] for row in rows))
        with self.assertRaises(StatsNotReady):
            export_csv({"type": "period-ranking", "query": {**query, "periodVersion": "stale"}}, fx.market, fx.manager, None)

    def test_comparison_csv_units_and_pending_fields(self):
        fx = self.fixture
        query = {"version": fx.market.snapshot["version"], "includePeriodStats": True,
                 "a": {"start": fx.days[0], "end": fx.days[0]},
                 "b": {"start": fx.days[-1], "end": fx.days[-1]}}
        def compare(payload):
            return {**fx.market.compare(payload), "periodStatus": "pending", "indexError": "缺少指数日线"}
        rows = list(csv.DictReader(io.StringIO(export_csv({"type": "comparison", "query": query}, fx.market, fx.manager, compare).decode("utf-8-sig"))))
        daily = [row for row in rows if row["数据类型"] == "股票整段"]
        self.assertTrue(daily)
        self.assertTrue(all(row["状态"] == "pending" and row["A"] == row["B"] == row["差值B-A"] == "" for row in daily))
        rate = next(row for row in rows if row["指标"] == "上涨占比")
        self.assertEqual((rate["单位"], rate["差值单位"]), ("%", "百分点"))
        self.assertTrue(any("缺少指数日线" in row["状态"] for row in rows))
