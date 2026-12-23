import _bootstrap  # noqa: F401
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import json
import math
from pathlib import Path
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch

from analytics_store import HAS_DUCKDB, connect_duckdb, resolve_engine
from market_data import TZ
from market_stats import MarketStats
from period_stats import PeriodStats
from test_board_indices import daily
from test_market_data import minute


def _wait_job(manager, job):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        status = manager.status(job["id"])
        if status["status"] != "running":
            if status["status"] != "complete":
                raise AssertionError(f"Job did not complete: {status}")
            return status
        time.sleep(0.01)
    raise AssertionError("Job timed out")


@unittest.skipUnless(HAS_DUCKDB, "duckdb is not installed")
class DuckDBAnalyticsTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        self.as_of = dt.datetime(2026, 9, 26, 16, tzinfo=TZ)
        self.stocks = [
            {"key": f"{i:06}", "code": f"{i:06}.SZ", "exchange": "sz", "name": f"股票{i}"}
            for i in range(1, 6)
        ]
        self.factors_dir = self.home / "factors"
        self.factors_dir.mkdir()
        self.provider = types.SimpleNamespace(
            home=self.home,
            cache_dir=self.factors_dir,
            allow_factor_network=False,
            catalog=lambda: {"stocks": self.stocks},
        )
        self.days = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08"]
        self.prev_day = "2025-12-31"
        self._seed_files()

    def _lc5(self, number):
        path = self.home / "vipdoc/sz/fzline" / f"sz{number:06}.lc5"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def _day(self, number):
        path = self.home / "vipdoc/sz/lday" / f"sz{number:06}.day"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def _write_minutes(self, number, records):
        prices = {"up": (10, 12, 9, 11), "flat": (10, 12, 9, 10), "down": (10, 12, 9, 9)}
        chunks = []
        for day, slot_minute, tone in records:
            chunks.append(b"".join(
                minute(dt.date.fromisoformat(day), m, prices[tone])
                for m in range(slot_minute - 25, slot_minute + 1, 5)
            ))
        self._lc5(number).write_bytes(b"".join(chunks))

    def _write_factor_day(self, day, values):
        day_dir = self.factors_dir / "days"
        day_dir.mkdir(parents=True, exist_ok=True)
        (day_dir / f"{day}.json").write_text(json.dumps({
            "source": "Tushare",
            "date": day,
            "fetchedAt": self.as_of.isoformat(timespec="seconds"),
            "factors": values,
        }), encoding="utf-8")

    def _seed_files(self):
        # Stock 1: full minute + daily + factors (with one exact-flat day and one near-zero gain)
        self._write_minutes(1, [
            ("2026-01-05", 600, "up"), ("2026-01-05", 630, "down"),
            ("2026-01-06", 600, "flat"), ("2026-01-07", 600, "up"), ("2026-01-08", 600, "down"),
        ])
        # Stock 2: missing 2026-01-07 daily bar (suspension gap)
        self._write_minutes(2, [("2026-01-05", 600, "up"), ("2026-01-08", 600, "up")])
        # Stock 3: missing factor on 2026-01-06
        self._write_minutes(3, [("2026-01-06", 600, "down"), ("2026-01-07", 600, "up")])
        # Stock 4: missing previous close (2025-12-31)
        self._write_minutes(4, [("2026-01-05", 600, "up")])
        # Stock 5: empty / missing daily & minute

        self._day(1).write_bytes(
            daily(self.prev_day, 1000)
            + daily("2026-01-05", 1000)   # exact flat (rel/abs tolerance)
            + daily("2026-01-06", 1100)   # up
            + daily("2026-01-07", 1050)   # down
            + daily("2026-01-08", 1000)   # down back to 1000 -> periodReturn = 0.0
        )
        self._day(2).write_bytes(
            daily(self.prev_day, 1000)
            + daily("2026-01-05", 1050)
            + daily("2026-01-06", 1080)
            # 2026-01-07 missing
            + daily("2026-01-08", 1120)
        )
        self._day(3).write_bytes(
            daily(self.prev_day, 1000)
            + daily("2026-01-05", 1020)
            + daily("2026-01-06", 1040)
            + daily("2026-01-07", 1060)
            + daily("2026-01-08", 1080)
        )
        self._day(4).write_bytes(
            daily("2026-01-05", 1020)
            + daily("2026-01-06", 1040)
            + daily("2026-01-07", 1060)
            + daily("2026-01-08", 1080)
        )
        self._write_factor_day(self.prev_day, {"000001.SZ": 1.0, "000002.SZ": 1.0, "000003.SZ": 1.0, "000004.SZ": 1.0})
        self._write_factor_day("2026-01-05", {"000001.SZ": 1.0, "000002.SZ": 1.0, "000003.SZ": 1.0, "000004.SZ": 1.0})
        self._write_factor_day("2026-01-06", {"000001.SZ": 1.0, "000002.SZ": 1.0, "000004.SZ": 1.0})  # 000003 missing
        self._write_factor_day("2026-01-07", {"000001.SZ": 1.0, "000003.SZ": 1.0, "000004.SZ": 1.0})
        self._write_factor_day("2026-01-08", {"000001.SZ": 1.0, "000002.SZ": 1.0, "000003.SZ": 1.0, "000004.SZ": 1.0})

    def test_resolve_engine_overrides_and_env(self):
        self.assertEqual(resolve_engine("sqlite"), "sqlite")
        self.assertEqual(resolve_engine("duckdb"), "duckdb")
        with patch.dict("os.environ", {"KLINE30_ANALYTICS_ENGINE": "sqlite"}):
            self.assertEqual(resolve_engine(), "sqlite")
            self.assertEqual(resolve_engine("duckdb"), "duckdb")
        with patch.dict("os.environ", {"KLINE30_ANALYTICS_ENGINE": "invalid"}):
            with self.assertRaises(ValueError):
                resolve_engine()

    def test_market_stats_duckdb_matches_sqlite_and_json_serializable(self):
        sqlite_mgr = MarketStats(self.provider, self.home / "ms-sqlite.sqlite", clock=lambda: self.as_of, engine="sqlite")
        duck_mgr = MarketStats(self.provider, self.home / "ms-duck.sqlite", clock=lambda: self.as_of, engine="duckdb")
        _wait_job(sqlite_mgr, sqlite_mgr.start())
        _wait_job(duck_mgr, duck_mgr.start())
        self.assertTrue(duck_mgr._use_duckdb())
        self.assertTrue(duck_mgr.analytics_path.is_file())

        for payload in (
            {},
            {"start": "2026-01-05", "end": "2026-01-06"},
            {"codes": ["000001", "000002"]},
            {"codes": []},
            {"days": 20, "slot": "10:30"},
        ):
            with self.subTest(payload=payload):
                s_res = sqlite_mgr.query(payload)
                d_res = duck_mgr.query(payload)
                # Ensure no Decimal/HUGEINT leaked
                json.dumps(d_res)
                self.assertEqual(d_res["summary"], s_res["summary"])
                self.assertEqual(d_res["overallSummary"], s_res["overallSummary"])
                self.assertEqual(d_res["ranking"], s_res["ranking"])
                self.assertEqual(d_res["slotMatrix"], s_res["slotMatrix"])

        cmp_payload = {"a": {"start": "2026-01-05", "end": "2026-01-06"}, "b": {"start": "2026-01-07", "end": "2026-01-08"}}
        self.assertEqual(duck_mgr.compare(cmp_payload)["difference"], sqlite_mgr.compare(cmp_payload)["difference"])

        for scope in ({}, {"codes": ["000001", "000003"]}, {"codes": []}):
            base_seg = {"segments": [{"start": "2026-01-05", "end": "2026-01-06", "number": 1},
                                     {"start": "2026-01-07", "end": "2026-01-08", "number": 2}]}
            s_seg = sqlite_mgr.with_segment_summaries({**base_seg, "version": sqlite_mgr.snapshot["version"]}, scope)
            d_seg = duck_mgr.with_segment_summaries({**base_seg, "version": duck_mgr.snapshot["version"]}, scope)
            json.dumps(d_seg)
            self.assertEqual(d_seg["segments"], s_seg["segments"])

        # Empty ranges guard
        empty_seg = duck_mgr.with_segment_summaries({"version": duck_mgr.snapshot["version"], "segments": []}, {})
        self.assertEqual(empty_seg["segments"], [])

        # Cache hit must not reopen DuckDB
        with patch.object(duck_mgr, "_read_connect", side_effect=AssertionError("Must reuse cache")):
            duck_mgr.query({"days": 20, "slot": "10:30"})

    def test_period_stats_duckdb_matches_sqlite_including_all_issue_reasons(self):
        s_market = MarketStats(self.provider, self.home / "pm-s.sqlite", clock=lambda: self.as_of, engine="sqlite")
        d_market = MarketStats(self.provider, self.home / "pm-d.sqlite", clock=lambda: self.as_of, engine="duckdb")
        _wait_job(s_market, s_market.start())
        _wait_job(d_market, d_market.start())

        s_period = PeriodStats(self.provider, s_market, self.home / "ps-s.sqlite", engine="sqlite")
        d_period = PeriodStats(self.provider, d_market, self.home / "ps-d.sqlite", engine="duckdb")
        _wait_job(s_period, s_period.start({}))
        _wait_job(d_period, d_period.start({}))
        self.assertTrue(d_period._use_duckdb())
        self.assertTrue(d_period.analytics_path.is_file())

        spans = [
            {"start": "2026-01-05", "end": "2026-01-08"},
            {"start": "2026-01-05", "end": "2026-01-05"},
            {"start": "2026-01-06", "end": "2026-01-08"},
        ]
        s_batch = s_period.query({"ranges": spans})
        d_batch = d_period.query({"ranges": spans})
        json.dumps(d_batch)
        self.assertEqual(d_batch["periods"], s_batch["periods"])

        for span in spans:
            with self.subTest(span=span):
                s_q = s_period.query(span)
                d_q = d_period.query(span)
                json.dumps(d_q)
                self.assertEqual(d_q["summary"], s_q["summary"])
                self.assertEqual(d_q["ranking"], s_q["ranking"])
                self.assertEqual(d_q["issues"], s_q["issues"])

        # Check specific Chinese diagnostics match contract
        issues = {row["key"]: row["reason"] for row in d_period.query(spans[0])["issues"]}
        self.assertIn("2026-01-07", issues["000002"])
        self.assertIn("2026-01-06", issues["000003"])
        self.assertEqual(issues["000004"], "缺少区间首日前一交易日收盘")

        # Cache hit must not touch DuckDB
        with patch.object(d_period, "_read_connect", side_effect=AssertionError("Must reuse cache")):
            d_period.query(spans[0])

    def test_market_stats_incremental_sync_corruption_recovery_and_fallback(self):
        mgr = MarketStats(self.provider, self.home / "ms-inc.sqlite", clock=lambda: self.as_of, engine="duckdb")
        _wait_job(mgr, mgr.start())
        self.assertEqual(mgr.query({"codes": ["000001"]})["summary"][0]["count"], 4)

        # Incremental update: add a day to stock 1
        self._write_minutes(1, [
            ("2026-01-05", 600, "up"), ("2026-01-06", 600, "flat"),
            ("2026-01-07", 600, "up"), ("2026-01-08", 600, "down"), ("2026-01-09", 600, "up"),
        ])
        job2 = _wait_job(mgr, mgr.start())
        self.assertEqual(job2["cached"], 4)
        self.assertEqual(mgr.query({"codes": ["000001"]})["summary"][0]["count"], 5)

        # Corrupt .duckdb replica -> auto-rebuilds cleanly
        mgr.analytics_path.write_bytes(b"corrupted-not-duckdb")
        _wait_job(mgr, mgr.start())
        self.assertTrue(mgr._use_duckdb())
        self.assertEqual(mgr.query({"codes": ["000001"]})["summary"][0]["count"], 5)

        # DuckDB connect failure -> graceful fallback to SQLite
        with patch.object(mgr, "_analytics_connect", side_effect=RuntimeError("duckdb unavailable")):
            _wait_job(mgr, mgr.start())
        self.assertFalse(mgr._use_duckdb())
        self.assertEqual(mgr.query({"codes": ["000001"]})["summary"][0]["count"], 5)

    def test_period_stats_incremental_sync_and_corruption_recovery(self):
        market = MarketStats(self.provider, self.home / "pm-rec.sqlite", clock=lambda: self.as_of, engine="duckdb")
        _wait_job(market, market.start())
        period = PeriodStats(self.provider, market, self.home / "ps-rec.sqlite", engine="duckdb")
        _wait_job(period, period.start({}))
        self.assertEqual(period.query({"start": "2026-01-05", "end": "2026-01-08"})["ranking"][0]["periodReturn"], 0.0)

        # Update factor day 2026-01-08 for stock 1 -> return changes
        self._write_factor_day("2026-01-08", {"000001.SZ": 1.1, "000002.SZ": 1.0, "000003.SZ": 1.0, "000004.SZ": 1.0})
        _wait_job(period, period.start({"refresh": True}))
        row = period.query({"start": "2026-01-05", "end": "2026-01-08"})["ranking"][0]
        self.assertTrue(math.isclose(row["periodReturn"], 10.0, rel_tol=1e-9))

        # Corrupt .duckdb replica -> auto-rebuilds cleanly
        period.analytics_path.write_bytes(b"corrupted-not-duckdb")
        _wait_job(period, period.start({"refresh": True}))
        self.assertTrue(period._use_duckdb())
        row2 = period.query({"start": "2026-01-05", "end": "2026-01-08"})["ranking"][0]
        self.assertTrue(math.isclose(row2["periodReturn"], 10.0, rel_tol=1e-9))

    def test_duckdb_concurrent_read_and_incremental_write_no_lock_errors(self):
        mgr = MarketStats(self.provider, self.home / "ms-conc.sqlite", clock=lambda: self.as_of, engine="duckdb")
        _wait_job(mgr, mgr.start())
        errors = []
        stop = threading.Event()

        def reader():
            while not stop.is_set():
                try:
                    mgr.cache.clear()
                    mgr.rank_cache.clear()
                    mgr.query({})
                except Exception as exc:
                    if exc.__class__.__name__ != "StatsNotReady":
                        errors.append(repr(exc))

        with ThreadPoolExecutor(3) as pool:
            futures = [pool.submit(reader) for _ in range(2)]
            time.sleep(0.05)
            self._write_minutes(2, [("2026-01-05", 600, "down"), ("2026-01-06", 600, "up")])
            _wait_job(mgr, mgr.start())
            stop.set()
            for f in futures:
                f.result()
        self.assertEqual(errors, [])


if __name__ == "__main__":
    unittest.main()
