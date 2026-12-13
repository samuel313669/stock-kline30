import _bootstrap  # noqa: F401
from contextlib import closing
import datetime as dt
import json
from pathlib import Path
import tempfile
import time
import unittest
from unittest.mock import patch

from indicator_stats import IndicatorStats
from market_data import DataError, MarketData, TZ
from market_stats import StatsNotReady
from test_board_indices import daily
from test_market_data import minute


class ListBreadthTests(unittest.TestCase):
    def test_macd_price_sources_share_formulas_and_isolate_cached_lists(self):
        import math
        self.path(1).write_bytes(b"".join(
            daily(day, 1500 + int(100 * math.sin(i / 3)), opening=1500 - int(100 * math.sin(i / 3)), high=1700, low=1300)
            for i, day in enumerate(self.days)))
        parameters = {"dailyParameters": {"macd": {"fast": 2, "slow": 4, "signal": 2}}}
        original_job, original = self.result(kind="macd", codes=["000001"], parameters=parameters)
        sources = {"default": "open", "overrides": {}}
        selected_job, selected = self.result(kind="macd", codes=["000001"], parameters={**parameters, "priceSources": sources})
        self.assertNotEqual(original_job["id"], selected_job["id"])
        self.assertNotEqual(original["series"][-1]["counts"], selected["series"][-1]["counts"])
        self.assertEqual(original["series"][-1]["counts"]["up"], selected["series"][-1]["counts"]["down"])
        self.assertEqual(selected["priceSources"], sources)
        with self.assertRaisesRegex(DataError, "价格|来源"):
            self.manager.start(self.body(kind="macd", parameters={**parameters, "priceSources": {"default": "invalid"}}))

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.home = Path(temporary.name)
        self.clock = dt.datetime(2026, 1, 20, 14, tzinfo=TZ)
        self.provider = MarketData(self.home, self.home / "factors")
        self.stocks = [dict(key=f"{i:06}", code=f"{i:06}.SZ", exchange="sz", name=f"股票{i}") for i in range(1, 4)]
        self.provider.catalog = lambda: {"stocks": self.stocks}
        self.manager = IndicatorStats(self.provider, self.home / "stats.sqlite", clock=lambda: self.clock)
        self.addCleanup(self.manager.close)
        self.days = []
        date = dt.date(2025, 10, 1)
        while date <= dt.date(2026, 1, 19):
            if date.weekday() < 5:
                self.days.append(date.isoformat())
            date += dt.timedelta(days=1)
        self.prices = {1: [1000 + i * 10 for i in range(len(self.days))],
                       2: [2000 - i * 10 for i in range(len(self.days))], 3: [1000] * len(self.days)}
        for key in self.prices:
            self.write(key)

    def path(self, key, minutes=False):
        path = self.home / "vipdoc/sz" / ("fzline" if minutes else "lday") / f"sz{key:06}.{'lc5' if minutes else 'day'}"
        path.parent.mkdir(parents=True, exist_ok=True)
        return path

    def write(self, key, skip=()):
        self.path(key).write_bytes(b"".join(daily(day, close, high=close + 20, low=close - 10)
                                          for day, close in zip(self.days, self.prices[key]) if day not in skip))

    def body(self, **extra):
        return {"consumer": "list-breadth", "kind": "baseline", "period": "day", "adjust": "none",
                "codes": [row["key"] for row in self.stocks], "start": self.days[0] + " 15:00", "end": self.days[-1] + " 15:00",
                "timeline": [day + " 15:00" for day in self.days], "baselineDate": "2026-01-08", **extra}

    def wait(self, job):
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            job = self.manager.status(job["id"])
            if job["status"] not in ("queued", "running"):
                self.assertEqual(job["status"], "complete", job)
                return job
            time.sleep(.01)
        self.fail("list task did not finish")

    def result(self, **extra):
        job = self.wait(self.manager.start(self.body(**extra)))
        return job, self.manager.query({"version": job["version"]})

    def save_factors(self, values):
        self.provider.cache_dir.mkdir(exist_ok=True)
        for stock in self.stocks:
            (self.provider.cache_dir / f"{stock['code']}-2026.json").write_text(json.dumps({
                "code": stock["code"], "source": "Tushare", "factors": values, "fetchedAt": self.clock.isoformat()}))

    def test_search_metadata_preserves_list_calculation_cache(self):
        from search_utils import pinyin_search_sources
        job, result = self.result()
        for stock in self.stocks:
            stock['searchPinyin'] = pinyin_search_sources(stock['name'])
        cached, repeated = self.result()
        self.assertEqual(cached['version'], job['version'])
        self.assertEqual(repeated, result)

    def test_baseline_counts_entire_history_and_exact_date_equal_denominator(self):
        _, result = self.result()
        self.assertEqual(result["scopeTotal"], 3)
        first, last = result["series"][0], result["series"][-1]
        self.assertEqual(first["counts"], dict(up=1, down=1, neutral=1))
        self.assertEqual(last["counts"], dict(up=1, down=1, neutral=1))
        baseline = next(row for row in result["series"] if row["at"][:10] == "2026-01-08")
        self.assertEqual(baseline["counts"], dict(up=0, down=0, neutral=3))
        self.assertEqual(first["eligible"], 3)
        self.assertAlmostEqual(first["rates"]["neutral"], 100 / 3)
        self.assertLess(first["at"], result["baselineDate"])

    def test_scope_deduplicates_codes_and_handles_empty_or_missing_baseline_without_fallback(self):
        _, result = self.result(codes=["000001", "000001"])
        self.assertEqual(result["scopeTotal"], 1)
        _, empty = self.result(codes=[])
        self.assertTrue(all(row["eligible"] == 0 and row["rates"]["up"] is None for row in empty["series"]))
        self.write(2, skip=("2026-01-08",))
        _, partial = self.result()
        self.assertEqual(partial["series"][-1]["eligible"], 2)
        self.assertEqual(partial["series"][-1]["missing"], 1)
        _, weekend = self.result(baselineDate="2026-01-10")
        self.assertTrue(all(row["eligible"] == 0 and row["missing"] == 3 for row in weekend["series"]))
        self.assertTrue(weekend["coverage"]["issues"])

    def test_missing_current_prices_do_not_carry_previous_reading(self):
        self.write(1, skip=(self.days[-1],))
        _, result = self.result()
        self.assertEqual(result["series"][-1]["eligible"], 2)
        self.assertEqual(result["series"][-1]["missing"], 1)

    def test_fixed_baseline_outside_loaded_range_and_unrelated_invalid_old_prices(self):
        raw = bytearray(daily("1999-01-01", 1000))
        raw[4:20] = b"\0" * 16
        self.path(1).write_bytes(bytes(raw) + self.path(1).read_bytes())
        selected = self.days[-5:]
        _, result = self.result(start=selected[0] + " 15:00", timeline=[day + " 15:00" for day in selected], baselineDate=self.days[0])
        self.assertEqual(result["series"][0]["eligible"], 3)

    def test_macd_matches_shared_formula_warmup_and_three_directions(self):
        _, result = self.result(kind="macd")
        self.assertEqual(result["parameters"], dict(fast=12, slow=26, signal=9))
        self.assertEqual(result["series"][0]["eligible"], 0)
        last = result["series"][-1]
        with closing(self.manager._connect()) as db:
            process = self.manager._launch()
            try:
                expected = dict(up=0, down=0, neutral=0)
                for key in self.prices:
                    data = self.manager._exchange(process, {"bars": [dict(date=day, time="15:00", c=price / 100) for day, price in zip(self.days, self.prices[key])],
                        "period": "day", "lookbacks": [5], "metricIds": ["macd"]})
                    import base64
                    state = int.from_bytes(base64.b64decode(data["states"]["macd"])[-2:], "little")
                    expected["up" if state & 2 else "down" if state & 4 else "neutral"] += 1
                self.assertEqual(last["counts"], expected)
                self.assertEqual(last["eligible"], 3)
            finally:
                self.manager._stop(process)

    def test_macd_independent_parameter_sets_and_source_reuse(self):
        first, _ = self.result(kind="macd")
        with patch("list_breadth.StockComparison._recent_days", side_effect=AssertionError("cached source reread")):
            second, data = self.result(kind="macd", parameters={"dailyParameters": {"macd": dict(fast=2, slow=3, signal=2)}})
        self.assertNotEqual(first["id"], second["id"])
        self.assertEqual(data["parameters"]["slow"], 3)

    def test_suspension_has_no_state_but_resumed_macd_uses_observed_chart_history(self):
        self.write(1, skip=(self.days[-2],))
        _, result = self.result(kind="macd")
        self.assertEqual(result["series"][-2]["eligible"], 2)
        self.assertEqual(result["series"][-1]["eligible"], 3)

    def test_cache_invalidates_prices_factor_files_shared_factors_and_at_eighteen(self):
        self.save_factors(dict.fromkeys(self.days, 1))
        initial, result = self.result(adjust="qfq")
        same, _ = self.result(adjust="qfq")
        self.assertEqual(same["id"], initial["id"])
        self.assertTrue(same["cacheHit"])
        with closing(self.manager._connect()) as db, db:
            db.execute("UPDATE factors SET value=2 WHERE code='000001.SZ' AND date=?", (self.days[-1],))
        with self.assertRaises(StatsNotReady):
            self.manager.query({"version": initial["version"]})
        updated, _ = self.result(adjust="qfq")
        self.assertNotEqual(updated["id"], initial["id"])
        self.clock = self.clock.replace(hour=18)
        with self.assertRaises(StatsNotReady):
            self.manager.query({"version": updated["version"]})
        self.save_factors(dict.fromkeys(self.days, 2))
        final, _ = self.result(adjust="qfq")
        self.prices[1][-1] += 20
        self.write(1)
        with self.assertRaises(StatsNotReady):
            self.manager.query({"version": final["version"]})

    def test_partial_factor_missing_only_excludes_affected_samples(self):
        missing = self.days[-2]
        self.save_factors({day: 1 for day in self.days if day != missing})
        with patch.object(self.provider, "factors", side_effect=DataError("缺少所需因子")):
            _, result = self.result(adjust="hfq")
        self.assertEqual(result["series"][-1]["eligible"], 3)
        self.assertEqual(result["series"][-2]["eligible"], 0)

    def test_cached_validation_does_not_rescan_historical_factor_values_and_restores_after_restart(self):
        self.save_factors(dict.fromkeys(self.days, 1))
        initial, _ = self.result(adjust="qfq")
        with patch.object(self.manager, "_factors", side_effect=AssertionError("full factor history reread")):
            self.manager.query({"version": initial["version"]})
            same = self.manager.start(self.body(adjust="qfq"))
        self.assertEqual(same["id"], initial["id"])
        replacement = IndicatorStats(self.provider, self.home / "stats.sqlite", clock=lambda: self.clock)
        self.addCleanup(replacement.close)
        with patch.object(replacement, "_factors", side_effect=AssertionError("restored factor history reread")):
            restored = replacement.start(self.body(adjust="qfq"))
            self.assertEqual(restored["status"], "complete")
            self.assertTrue(restored["cacheHit"])
            self.assertEqual(replacement.query({"version": restored["version"]})["scopeTotal"], 3)

    def test_shared_factor_revision_tracks_insert_update_delete_replace_and_rollback(self):
        self.save_factors(dict.fromkeys(self.days, 1))
        initial, _ = self.result(adjust="qfq")
        with closing(self.manager._connect()) as db:
            revision = lambda: db.execute("SELECT revision FROM factor_revisions WHERE code='000001.SZ'").fetchone()[0]
            first = revision()
            db.execute("UPDATE factors SET value=2 WHERE code='000001.SZ' AND date=?", (self.days[-1],))
            self.assertGreater(revision(), first)
            db.rollback()
            self.assertEqual(revision(), first)
            self.manager.query({"version": initial["version"]})
            with db:
                db.execute("DELETE FROM factors WHERE code='000001.SZ' AND date=?", (self.days[-1],))
            self.assertGreater(revision(), first)
            with self.assertRaises(StatsNotReady):
                self.manager.query({"version": initial["version"]})
            deleted = revision()
            with db:
                db.execute("INSERT INTO factors VALUES ('000001.SZ',?,3,'')", (self.days[-1],))
            self.assertGreater(revision(), deleted)
            inserted = revision()
            with db:
                db.execute("INSERT OR REPLACE INTO factors VALUES ('000001.SZ',?,4,'')", (self.days[-1],))
            self.assertGreater(revision(), inserted)

    def test_week_month_and_all_minute_periods_use_current_period_observations(self):
        for period in ("week", "month"):
            _, result = self.result(period=period, timeline=[])
            self.assertGreater(len(result["series"]), 1)
            self.assertEqual(result["series"][-1]["eligible"], 3)
        days = [dt.date(2026, 1, 5), dt.date(2026, 1, 6)]
        for key in self.prices:
            records = [minute(day, slot, prices=(10, 12, 9, 11)) for day in days for slot in (*range(575, 691, 5), *range(785, 901, 5))]
            self.path(key, minutes=True).write_bytes(b"".join(records))
        for period in ("5", "15", "30", "60", "120"):
            _, result = self.result(period=period, start="2026-01-05 09:35", end="2026-01-06 15:00", timeline=[])
            self.assertEqual(len(result["series"]), 480 // int(period))
            self.assertEqual(result["series"][-1]["eligible"], 3)

    def test_cycle_context_and_baseline_date_validation(self):
        from cycle_periods import resolve
        with patch("market_data.now", return_value=self.clock):
            _, intervals, context = resolve(self.provider, dict(reference="000001", basePeriod="day", basis="body", adjust="none"), "none", clock=self.clock)
            _, result = self.result(period="cycle", cycleContext=context, timeline=[row["end"] for row in intervals])
        self.assertEqual(len(result["series"]), len(intervals))
        self.assertEqual(result["series"][-1]["eligible"], 3)
        for changes in (dict(baselineDate="2026-01-20"), dict(baselineDate="2026-02-30"), dict(kind="invalid"), dict(codes=["index-sh-881001"]), dict(refresh="true")):
            with self.assertRaises(DataError):
                self.manager.start(self.body(**changes))


if __name__ == "__main__":
    unittest.main()
