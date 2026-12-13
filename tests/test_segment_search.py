import _bootstrap  # noqa: F401
import copy
import datetime as dt
from fractions import Fraction
import itertools
from pathlib import Path
import tempfile
import threading
import time
import types
import unittest
from unittest.mock import patch

from board_indices import BoardIndices, parse_daily, split_dates, thresholds_from
from market_data import DataError, TZ
from market_stats import MarketStats, StatsNotReady
from segment_search import SegmentSearch, compute_search, search_settings
from test_board_indices import daily


class SearchCalculationTests(unittest.TestCase):
    def setUp(self):
        self.days = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08"]
        self.rows = parse_daily(daily("2025-12-31", 10000) + daily(self.days[0], 10300) +
                               daily(self.days[1], 10900) + daily(self.days[2], 10400) + daily(self.days[3], 10400), dt.date(2026, 1, 8))
        self.context = dict(dates=self.days, start=self.days[0], end=self.days[-1], version="v1")
        self.payload = dict(horizon=1, minSamples=1, ranges={
            "up": dict(min=3, max=3, step=1), "down": dict(min=4, max=4, step=1), "amplitude": dict(min=8, max=8, step=1)},
            thresholds={"up": 3, "down": 4, "amplitude": 8})

    def search(self, payload=None, rows=None, context=None):
        return compute_search(BoardIndices, rows or self.rows, context or self.context, payload or self.payload, self.days[-1])

    def test_hand_calculated_best_candidate_ties_and_all_seven_combinations(self):
        result = self.search()
        self.assertEqual(result["combinations"], 7)
        self.assertEqual(result["uniqueTriggers"], 4)
        self.assertEqual(result["eligibleCombinations"], 3)
        best = result["candidates"][0]
        self.assertEqual(best["thresholds"], {"up": None, "down": 4, "amplitude": None})
        self.assertEqual(best["triggerDates"], ["2026-01-07"])
        self.assertEqual(best["score"], 0)
        self.assertEqual(best["metrics"]["1"]["upRate"], 0)
        baseline = result["baseline"]
        self.assertEqual(baseline["triggerDates"], self.days[1:3])
        self.assertAlmostEqual(baseline["score"], ((10400 / 10900 - 1) * 100) / 2)
        self.assertEqual(len({tuple(c["triggerDates"]) for c in result["candidates"]}), 3)

    def test_every_candidate_matches_production_segmentation_and_following(self):
        payload = copy.deepcopy(self.payload)
        payload["ranges"] = {k: dict(min=0, max=8, step=.5) for k in ("up", "down", "amplitude")}
        for row in self.search(payload)["candidates"]:
            segments = split_dates(self.rows, self.days, self.days[0], self.days[-1], thresholds_from(row))["segments"]
            self.assertEqual(row["triggerDates"], [s["triggerDate"] for s in segments if s["triggerDate"]])
            self.assertEqual(row["segmentCount"], len(segments))
            for h in (1, 3, 6, 10):
                values = [next(v for v in BoardIndices.following_metrics(self.rows, self.days, d, self.days[-1]) if v["horizon"] == h)["indexStats"]["periodReturn"] for d in row["triggerDates"]]
                valid = [v for v in values if v is not None]
                self.assertEqual(row["metrics"][str(h)]["count"], len(valid))
                if valid:
                    self.assertAlmostEqual(row["metrics"][str(h)]["avgReturn"], sum(valid) / len(valid))

    def test_observation_can_extend_past_search_range_but_not_missing_or_unclosed(self):
        context = {**self.context, "end": self.days[1]}
        result = self.search(context=context)
        self.assertEqual(result["candidates"][0]["triggerDates"], [self.days[1]])
        self.assertAlmostEqual(result["candidates"][0]["score"], (10400 / 10900 - 1) * 100)
        missing = self.search(rows=[r for r in self.rows if r["date"] != self.days[2]])
        self.assertFalse(missing["candidates"])
        self.assertEqual([i["date"] for i in missing["issues"]], self.days[2:])
        long = self.search({**self.payload, "horizon": 6})
        self.assertFalse(long["candidates"])
        self.assertIn("没有达到", long["notice"])
        strict = self.search({**self.payload, "minSamples": 3})
        self.assertFalse(strict["candidates"])

    def test_grid_decimal_precision_validation_and_size_bound(self):
        grid, count, horizon, minimum = search_settings({})
        self.assertEqual(count, 1935)
        self.assertEqual((horizon, minimum), (6, 5))
        valid = {**self.payload, "ranges": {k: dict(min=.1, max=.3, step=.1) for k in grid}}
        self.assertEqual(search_settings(valid)[0]["up"], [None, Fraction(1, 10), Fraction(1, 5), Fraction(3, 10)])
        for spec in (dict(min=2, max=1, step=1), dict(min=0, max=1, step=0), dict(min=0, max=100, step=.00001), dict(min=True, max=2, step=1), dict(min=0, max=float("inf"), step=1)):
            payload = copy.deepcopy(self.payload)
            payload["ranges"]["up"] = spec
            with self.assertRaises(DataError):
                search_settings(payload)
        for extra in ({"horizon": 2}, {"horizon": True}, {"minSamples": 0}, {"minSamples": 1.2}):
            with self.assertRaises(DataError):
                search_settings({**self.payload, **extra})


class SearchJobTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.home = Path(self.temp.name)
        cfg = self.home / "T0002/hq_cache/tdxzs3.cfg"
        cfg.parent.mkdir(parents=True)
        cfg.write_bytes("煤炭|881001|12\n".encode("gbk"))
        self.path = self.home / "vipdoc/sh/lday/sh881001.day"
        self.path.parent.mkdir(parents=True)
        self.path.write_bytes(daily("2025-12-31") + daily("2026-01-05", 10400) + daily("2026-01-06", 10500))
        self.as_of = dt.datetime(2026, 1, 6, 16, tzinfo=TZ)
        provider = types.SimpleNamespace(home=self.home)
        self.market = MarketStats(provider, self.home / "unused.sqlite", clock=lambda: self.as_of)
        self.market.snapshot = dict(version="v1", year=2026, dates=["2026-01-05", "2026-01-06"])
        self.boards = BoardIndices(self.home, clock=lambda: self.as_of)
        self.search = SegmentSearch(self.boards, self.market)
        self.payload = dict(boardId="sh:881001", days=0, horizon=1, minSamples=1, version="v1")

    def wait(self, identity):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            job = self.search.status(identity)
            if job["status"] != "running":
                return job
            time.sleep(.01)
        self.fail("Search did not finish")

    def test_completed_job_signature_and_market_version_reject_stale_application(self):
        job = self.wait(self.search.start(self.payload)["id"])
        self.assertEqual(job["status"], "complete")
        apply = {**self.payload, "thresholds": job["result"]["candidates"][0]["thresholds"], "boardSignature": job["boardSignature"]}
        generated = self.boards.segments(apply, self.market.segment_context(apply))
        self.assertEqual([s["triggerDate"] for s in generated["segments"] if s["triggerDate"]], job["result"]["candidates"][0]["triggerDates"])
        self.market.snapshot["version"] = "v2"
        self.assertEqual(self.search.status(job["id"])["status"], "stale")
        with self.assertRaises(StatsNotReady):
            self.market.segment_context(apply)
        self.market.snapshot["version"] = "v1"
        self.path.write_bytes(self.path.read_bytes() + daily("2026-01-07", 10600))
        with self.assertRaises(StatsNotReady):
            self.boards.segments(apply, self.market.segment_context(apply))

    def test_cancellation_cannot_publish_late_result(self):
        started, release, finished = threading.Event(), threading.Event(), threading.Event()
        def delayed(*args, **kwargs):
            started.set()
            release.wait(3)
            finished.set()
            return {}
        with patch("segment_search.compute_search", delayed):
            job = self.search.start(self.payload)
            self.assertTrue(started.wait(2))
            self.assertEqual(self.search.cancel(job["id"])["status"], "cancelled")
            release.set()
            self.assertTrue(finished.wait(2))
        self.assertEqual(self.search.status(job["id"])["status"], "cancelled")
        self.assertNotIn("result", self.search.status(job["id"]))


if __name__ == "__main__":
    unittest.main()
