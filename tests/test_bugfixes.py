import _bootstrap  # noqa: F401
import datetime as dt
import json
from pathlib import Path
import sqlite3
import struct
import tempfile
import types
import unittest
from unittest.mock import MagicMock, Mock, patch

from bank_resonance import BankResonance, is_custom_key, valid_day_factor_payload
from board_indices import BoardIndices
from comparison_baseline_stats import baseline_stats
from csv_exports import csv_bytes
from factor_cache import import_factor_files
from factor_sync import cached_day_factors, fetch_day_factors
from indicator_stats import IndicatorStats, StatsNotReady
from market_data import DataError, MarketData, TZ
from market_stats import MarketStats
from period_stats import PeriodStats
from quote_analysis import QuoteAnalysis
from quotes import Quotes
from runtime_support import NetworkGate
from stock_comparison import StockComparison, build_curve
from stock_groups import read_block_dat, read_industries
from strategy_context import load_strategy_context


def write_tnf(root, exchange, rows):
    path = root / "T0002/hq_cache" / f"{exchange}m.tnf"
    path.parent.mkdir(parents=True, exist_ok=True)
    header = bytearray(50)
    header[48:50] = struct.pack("<H", 0)
    body = bytearray()
    for code, name in rows:
        record = bytearray(314)
        record[0:6] = code.encode("ascii")
        encoded = name.encode("gbk")
        record[23:23 + len(encoded)] = encoded
        body.extend(record)
    path.write_bytes(bytes(header) + bytes(body))


def write_day(root, exchange, code, bars):
    path = root / "vipdoc" / exchange / "lday" / f"{exchange}{code}.day"
    path.parent.mkdir(parents=True, exist_ok=True)
    blob = bytearray()
    for day, o, h, l, c, amount, vol in bars:
        date_int = int(day.replace("-", ""))
        blob.extend(struct.pack("<5If2I", date_int, int(round(o * 100)), int(round(h * 100)),
                                int(round(l * 100)), int(round(c * 100)), float(amount), int(vol), 0))
    path.write_bytes(bytes(blob))


class CoreBackendBugfixTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.cache_dir = self.root / "factors"
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        write_tnf(self.root, "sz", [("000001", "平安银行")])
        write_tnf(self.root, "sh", [("000001", "上证指数"), ("600000", "浦发银行")])
        write_tnf(self.root, "bj", [])
        write_day(self.root, "sh", "000001", [
            ("2025-12-31", 3000, 3010, 2990, 3000, 1e9, 10000),
            ("2026-01-05", 3000, 3020, 2995, 3015, 1e9, 10000),
            ("2026-01-06", 3015, 3030, 3005, 3025, 1e9, 10000),
        ])
        write_day(self.root, "sz", "000001", [
            ("2025-12-31", 10.0, 10.2, 9.9, 10.0, 1e7, 10000),
            ("2026-01-05", 10.0, 10.5, 9.9, 10.4, 1e7, 10000),
            ("2026-01-06", 10.4, 10.8, 10.2, 10.6, 1e7, 10000),
        ])
        self.clock = dt.datetime(2026, 1, 6, 18, 30, tzinfo=TZ)

    def test_offline_provider_raises_data_error_while_cache_only_stays_partial(self):
        provider = MarketData(home=self.root, cache_dir=self.cache_dir, allow_factor_network=False)
        with self.assertRaisesRegex(DataError, "复权因子"):
            provider.factors("000001.SZ", 2026, {"2026-01-05", "2026-01-06"}, as_of=self.clock)
        partial, meta = provider.factors("000001.SZ", 2026, {"2026-01-05"}, as_of=self.clock, cache_only=True)
        self.assertEqual(partial, {})
        self.assertEqual(meta.get("factorMissing"), ["2026-01-05"])

        with patch("market_data.now", return_value=self.clock):
            with self.assertRaisesRegex(DataError, "复权因子"):
                provider.daily_returns("000001", year=2026, adjustment="qfq")

        boards = BoardIndices(self.root, clock=lambda: self.clock, provider=provider)
        with patch("strategy_context.now", return_value=self.clock), patch("market_data.now", return_value=self.clock):
            ctx = load_strategy_context(provider, boards, "000001", 2026, "qfq", "day", anchor_date="2026-01-06")
        self.assertEqual(ctx["stockDaily"]["bars"], [])
        self.assertTrue(any("复权因子" in str(issue) for issue in ctx["issues"]))

    def test_year_zero_is_rejected_and_empty_year_daily_returns_returns_no_rows(self):
        provider = MarketData(home=self.root, cache_dir=self.cache_dir, allow_factor_network=False)
        with patch("market_data.now", return_value=self.clock):
            for fn in (
                lambda: provider.stock("000001", year=0, adjustment="none"),
                lambda: provider.daily_returns("000001", year=0, adjustment="none"),
                lambda: provider.chip_costs("000001", year=0, adjustment="none"),
            ):
                with self.assertRaises(DataError):
                    fn()

            write_day(self.root, "sh", "600000", [
                ("2025-12-30", 10.0, 10.1, 9.9, 10.0, 1e7, 10000),
                ("2025-12-31", 10.0, 10.2, 9.9, 10.1, 1e7, 10000),
            ])
            result = provider.daily_returns("600000", year=2026, adjustment="none")
            self.assertEqual(result["rows"], [])

    def test_empty_day_factors_response_rejected_and_never_poisons_cache(self):
        fetch = Mock(return_value={})
        with self.assertRaisesRegex(DataError, "未返回.*复权因子"):
            cached_day_factors("2026-01-05", self.cache_dir, self.clock, fetch)
        day_file = self.cache_dir / "days/2026-01-05.json"
        if day_file.exists():
            saved = json.loads(day_file.read_text(encoding="utf-8"))
            self.assertFalse(saved.get("factors"))

        day_file.parent.mkdir(parents=True, exist_ok=True)
        day_file.write_text(json.dumps({
            "source": "Tushare", "date": "2026-01-05",
            "fetchedAt": "2026-01-06T18:00:00+08:00", "fetchedDate": "2026-01-06",
            "factors": {},
        }), encoding="utf-8")
        with self.assertRaisesRegex(DataError, "缓存|复权因子"):
            cached_day_factors("2026-01-05", self.cache_dir, self.clock, fetch, cache_only=True)

        conflict_df = types.SimpleNamespace(to_dict=lambda _: [
            {"ts_code": "000001.SZ", "trade_date": "20260105", "adj_factor": 1.0},
            {"ts_code": "000001.SZ", "trade_date": "20260105", "adj_factor": 2.0},
        ])
        module = types.SimpleNamespace(pro_api=lambda *a, **k: types.SimpleNamespace(adj_factor=lambda **kw: conflict_df))
        with patch.dict("os.environ", {"TUSHARE_TOKEN": "secret-token-xyz"}), patch.dict("sys.modules", {"tushare": module}):
            with self.assertRaisesRegex(DataError, "格式无效"):
                fetch_day_factors("2026-01-05", NetworkGate(interval=0))

    def test_backfill_preserves_original_timestamps_during_sqlite_import(self):
        code = "000001.SZ"
        factor_file = self.cache_dir / f"{code}-2026.json"
        factor_file.write_text(json.dumps({
            "source": "Tushare", "code": code,
            "fetchedAt": "2026-01-06T18:00:00+08:00",
            "fetchedDate": "2026-01-06",
            "factors": {"2026-01-05": 1.0},
        }), encoding="utf-8")

        db_path = self.root / "factors.sqlite"
        db = sqlite3.connect(db_path)
        self.addCleanup(db.close)
        db.execute("CREATE TABLE factors (code TEXT, date TEXT, value REAL, fetched TEXT, PRIMARY KEY (code, date))")
        db.execute("CREATE TABLE factor_imports (path TEXT PRIMARY KEY, signature TEXT, dates TEXT)")
        db.execute("INSERT INTO factors VALUES (?,?,?,?)", (code, "2026-01-05", 9.9, "2026-01-07T18:00:00+08:00"))
        db.commit()

        provider = MarketData(home=self.root, cache_dir=self.cache_dir)
        provider.network_gate = NetworkGate(interval=0)
        backfill_df = types.SimpleNamespace(to_dict=lambda _: [
            {"ts_code": code, "trade_date": "20251231", "adj_factor": 0.9},
        ])
        module = types.SimpleNamespace(pro_api=lambda *a, **k: types.SimpleNamespace(adj_factor=lambda **kw: backfill_df))
        clock_later = dt.datetime(2026, 1, 8, 18, 30, tzinfo=TZ)
        with patch.dict("os.environ", {"TUSHARE_TOKEN": "tok"}), patch.dict("sys.modules", {"tushare": module}):
            factors, _ = provider.factors(code, 2026, {"2025-12-31", "2026-01-05"}, as_of=clock_later, missing_only=True)
        self.assertEqual(factors["2025-12-31"], 0.9)
        self.assertEqual(factors["2026-01-05"], 1.0)

        import_factor_files(db, {factor_file: (code, None)})
        rows = dict(db.execute("SELECT date, value FROM factors WHERE code=?", (code,)).fetchall())
        self.assertAlmostEqual(rows["2026-01-05"], 9.9)
        self.assertAlmostEqual(rows["2025-12-31"], 0.9)

    def test_csv_exports_escape_control_and_whitespace_prefixed_formulas(self):
        raw = csv_bytes([["\t=1+1", " =2+2", "\n+CMD", "  -3+4", "\r@SUM", "normal"]]).decode("utf-8-sig")
        self.assertIn("'\t=1+1", raw)
        self.assertIn("' =2+2", raw)
        self.assertIn("'\n+CMD", raw)
        self.assertIn("'  -3+4", raw)
        self.assertIn("'\r@SUM", raw)
        self.assertNotIn("'normal", raw)

    def test_stock_groups_survive_truncated_gbk_names(self):
        block = bytearray(386 + 2813)
        block[384:386] = struct.pack("<H", 1)
        block[386:395] = "银行板块".encode("gbk") + b"\xc4"
        block[395:397] = struct.pack("<H", 1)
        block[399:405] = b"000001"
        block_path = self.root / "block_gn.dat"
        block_path.write_bytes(bytes(block))
        groups = read_block_dat(block_path, {"000001"})
        self.assertEqual(len(groups), 1)
        self.assertEqual(groups[0]["codes"], ["000001"])

        hy_path = self.root / "tdxhy.cfg"
        names_path = self.root / "tdxzs3.cfg"
        hy_path.write_bytes(b"0|000001|T01|||\n")
        # Invalid GBK byte sequence inside name followed by ASCII delimiter
        names_path.write_bytes("银行".encode("gbk") + b"\xff|880001|2|0|0|T01\n")
        result = read_industries(hy_path, names_path, {"000001": {"exchange": "sz"}})
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["codes"], ["000001"])

    def test_build_curve_preserves_interior_zero_axis_anchor_under_sampling(self):
        timeline = [f"2026-01-{d:02d} 15:00" for d in range(1, 31)] + [f"2026-02-{d:02d} 15:00" for d in range(1, 11)]
        closes = {at: 10.0 + i * 0.25 + (0.5 if i % 3 == 0 else -0.2) for i, at in enumerate(timeline)}
        anchor = timeline[20]
        curve = build_curve(timeline, closes, anchor, 8, "0轴")
        self.assertTrue(curve["sampled"])
        points = [pt for seg in curve["segments"] for pt in seg]
        self.assertIn([20, 0.0], points)

    def test_bank_resonance_return_ratio_is_percentage_and_custom_key_in_comparison_and_baseline_stats(self):
        self.assertTrue(is_custom_key("index-custom-equal-bank-resonance"))
        self.assertTrue(StockComparison._valid_key("index-custom-equal-bank-resonance"))

        provider = MarketData(home=self.root, cache_dir=self.cache_dir, allow_factor_network=False)
        owner = IndicatorStats(provider, self.root / "ind.sqlite", clock=lambda: self.clock)
        br = BankResonance(owner)
        snap = {
            "version": "v1",
            "computedAt": self.clock.isoformat(),
            "asOf": self.clock.isoformat(),
            "window": {"days": 240, "thresholdPct": 60},
            "diagnostics": {"calendarSource": "sh000001.day"},
            "groups": {
                "bank-resonance": {"key": "index-custom-equal-bank-resonance", "name": "银行同向指数", "category": "自定义", "codes": ["000001"]},
            },
            "indices": {
                "index-custom-equal-bank-resonance": {
                    "baseline": "2025-12-30",
                    "memberTotal": 1,
                    "bars": [
                        ["2025-12-31", "15:00", 1000.0, 1020.0, 990.0, 1000.0, 1000, 1e6],
                        ["2026-01-05", "15:00", 1000.0, 1050.0, 990.0, 1040.0, 1000, 1e6],
                        ["2026-01-07", "15:00", 1040.0, 1080.0, 1020.0, 1080.0, 1000, 1e6],
                    ],
                    "coverage": [
                        {"date": "2025-12-31", "eligible": 1, "missing": 0, "issues": []},
                        {"date": "2026-01-05", "eligible": 1, "missing": 0, "issues": []},
                        {"date": "2026-01-06", "eligible": 0, "missing": 1, "issues": [{"code": "000001", "reason": "缺行情"}]},
                        {"date": "2026-01-07", "eligible": 1, "missing": 0, "issues": []},
                    ],
                }
            },
        }
        with patch.object(br, "latest_snapshot", return_value=snap):
            chart = br.chart("index-custom-equal-bank-resonance", daily=True)
        self.assertEqual(chart["meta"]["dataEnd"], "2026-01-07")
        self.assertEqual(chart["meta"]["cutoff"], "2026-01-06")
        # 2026-01-06 gap must NOT be bridged to compute a 2026-01-07 daily return
        by_date = {r["date"]: r for r in chart["rows"]}
        ratio = by_date["2026-01-05"]["returnRatio"]
        self.assertAlmostEqual(int(ratio[0]) / int(ratio[1]), 4.0)
        self.assertIsNone(by_date["2026-01-06"]["returnRatio"])
        self.assertIsNone(by_date["2026-01-07"]["returnRatio"])

        # Comparison baseline_stats keeps synthetic index prices at full point scale (not / 100)
        days12 = [(dt.date(2026, 1, 1) + dt.timedelta(days=i)).isoformat() for i in range(12)]
        write_day(self.root, "sh", "000001", [(d, 3000, 3010, 2990, 3000, 1e9, 10000) for d in days12])
        synth_bars = [[d, "15:00", 1000.0 + i * 10, 1020.0 + i * 10,
                       990.0 + i * 10, 1010.0 + i * 10, 1000, 1e6]
                      for i, d in enumerate(days12)]
        synth_snap = {
            **snap,
            "asOf": "2026-01-12T18:30:00+08:00",
            "indices": {
                "index-custom-equal-bank-resonance": {
                    "baseline": days12[0],
                    "memberTotal": 1,
                    "bars": synth_bars,
                    "coverage": [{"date": d, "eligible": 1, "missing": 0, "issues": []} for d in days12],
                }
            },
        }
        clock12 = dt.datetime(2026, 1, 12, 18, 30, tzinfo=TZ)
        owner12 = IndicatorStats(provider, self.root / "ind12.sqlite", clock=lambda: clock12)
        boards = BoardIndices(self.root, clock=lambda: clock12, provider=provider)
        boards.bank_resonance = BankResonance(owner12)
        comp = StockComparison(provider, clock=lambda: clock12, boards=boards)
        with patch.object(boards.bank_resonance, "latest_snapshot", return_value=synth_snap):
            result = baseline_stats(comp, {
                "codes": ["index-custom-equal-bank-resonance"],
                "reference": "index-sh-000001",
                "anchorDate": days12[6],
                "adjust": "none",
                "days": 5,
            })
        before = result["rows"][0]["windows"]["5"]["before"]
        self.assertGreater(before["startClose"], 500.0)
        self.assertAlmostEqual(before["endClose"], 1070.0)

    def test_quotes_patterns_unmatched_fit_none_explicit_target_and_prior_year_factors(self):
        days = [(dt.date(2025, 12, 1) + dt.timedelta(days=i)).isoformat() for i in range(40)]
        flat_bars = [(d, 10.0, 10.1, 9.9, 10.0, 1e7, 1000) for d in days]
        write_day(self.root, "sz", "000001", flat_bars)
        write_day(self.root, "sh", "000001", flat_bars)
        (self.cache_dir / "000001.SZ-2026.json").write_text(json.dumps({
            "source": "Tushare", "code": "000001.SZ",
            "fetchedAt": "2026-01-10T18:00:00+08:00", "fetchedDate": "2026-01-10",
            "factors": {d: 1.0 for d in days},
        }), encoding="utf-8")

        clock = dt.datetime(2026, 1, 10, 18, 30, tzinfo=TZ)
        provider = MarketData(home=self.root, cache_dir=self.cache_dir, allow_factor_network=False)
        quotes = Quotes(provider, factor_path=self.root / "q.sqlite", clock=lambda: clock)
        loaded = quotes._factors({"000001.SZ": {"2025-12-15"}})
        self.assertEqual(loaded.get(("000001.SZ", "2025-12-15")), 1.0)

        res = quotes.patterns({"codes": [{"key": "000001"}], "window": 20, "adjust": "qfq", "date": days[-1]})
        self.assertEqual(len(res["rows"]), 1)
        row = res["rows"][0]
        self.assertIsNone(row.get("primary"))
        self.assertIsNone(row["fitPct"])
        self.assertIsNone(row["depthPct"])
        self.assertIsNone(row["recoveryPct"])

        # Explicit target after stock's last observed day must NOT silently scan earlier date
        write_day(self.root, "sh", "000001", flat_bars + [("2026-01-10", 3000, 3010, 2990, 3000, 1e9, 1000)])
        quotes._calendar_cache = None
        res_missing = quotes.patterns({"codes": [{"key": "000001"}], "window": 20, "adjust": "none", "date": "2026-01-10"})
        self.assertEqual(len(res_missing["rows"]), 1)
        self.assertEqual(res_missing["rows"][0]["status"], "unavailable")
        self.assertIn("2026-01-10", res_missing["rows"][0]["reason"])

    def test_period_stats_offline_continues_after_three_missing_days(self):
        days = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09"]
        bars = [(d, 10.0, 10.5, 9.8, 10.2, 1e7, 1000) for d in days]
        write_day(self.root, "sz", "000001", bars)
        write_day(self.root, "sh", "000001", bars)
        day_dir = self.cache_dir / "days"
        day_dir.mkdir(parents=True, exist_ok=True)
        (day_dir / "2026-01-09.json").write_text(json.dumps({
            "source": "Tushare", "date": "2026-01-09",
            "fetchedAt": "2026-01-09T18:30:00+08:00", "fetchedDate": "2026-01-09",
            "factors": {"000001.SZ": 1.25},
        }), encoding="utf-8")

        clock = dt.datetime(2026, 1, 9, 18, 30, tzinfo=TZ)
        provider = MarketData(home=self.root, cache_dir=self.cache_dir, allow_factor_network=False)
        market = MarketStats(provider, self.root / "market.sqlite", clock=lambda: clock)
        market.snapshot = {"version": "m1", "year": 2026, "dates": days,
                           "stocks": {"000001": {"key": "000001", "code": "000001.SZ", "name": "平安银行", "exchange": "sz"}},
                           "cutoff": clock.isoformat()}
        periods = PeriodStats(provider, market, self.root / "period.sqlite")
        periods.clock = lambda: clock
        periods.job = {"id": "p1", "status": "running"}
        with patch.object(market, "read_snapshot", return_value=MagicMock()):
            periods._build("p1", list(market.snapshot["stocks"].values()), dict(market.snapshot), clock)
        db = sqlite3.connect(self.root / "period.sqlite")
        self.addCleanup(db.close)
        row = db.execute("SELECT value FROM factors WHERE code='000001.SZ' AND date='2026-01-09'").fetchone()
        self.assertIsNotNone(row)
        self.assertAlmostEqual(row[0], 1.25)

    def test_indicator_stats_missing_snapshot_raises_409(self):
        provider = MarketData(home=self.root, cache_dir=self.cache_dir, allow_factor_network=False)
        stats = IndicatorStats(provider, self.root / "ind.sqlite", clock=lambda: self.clock)
        with self.assertRaises(StatsNotReady):
            stats.query({"version": "nonexistent"})

    def test_quote_analysis_pre_15_latest_excludes_today(self):
        clock_1430 = dt.datetime(2026, 1, 6, 14, 30, tzinfo=TZ)
        provider = MarketData(home=self.root, cache_dir=self.cache_dir, allow_factor_network=False)
        quotes = Quotes(provider, factor_path=self.root / "q.sqlite", clock=lambda: clock_1430)
        qa = QuoteAnalysis(quotes)
        with patch.object(qa, "catalog", return_value={"metrics": [{"id": "macd"}], "signature": "sig"}), \
                patch.object(qa, "_run", return_value=None):
            job = qa._start({"codes": [{"key": "000001"}], "date": "latest", "adjust": "none", "fields": ["windows"]}, background=False)
        self.assertEqual(job["date"], "2026-01-05")

    def test_second_and_failed_backfill_preserve_base_and_date_timestamps(self):
        code = "000001.SZ"
        factor_file = self.cache_dir / f"{code}-2026.json"
        factor_file.write_text(json.dumps({
            "source": "Tushare", "code": code,
            "fetchedAt": "2026-01-05T18:00:00+08:00",
            "fetchedDate": "2026-01-05",
            "factors": {"2026-01-05": 1.0},
        }), encoding="utf-8")

        provider = MarketData(home=self.root, cache_dir=self.cache_dir)
        provider.network_gate = NetworkGate(interval=0)

        def make_mod(rows):
            df = types.SimpleNamespace(to_dict=lambda _: rows)
            return types.SimpleNamespace(pro_api=lambda *a, **k: types.SimpleNamespace(adj_factor=lambda **kw: df))

        t1 = dt.datetime(2026, 1, 6, 18, 30, tzinfo=TZ)
        with patch.dict("os.environ", {"TUSHARE_TOKEN": "tok"}), patch.dict("sys.modules", {"tushare": make_mod([
            {"ts_code": code, "trade_date": "20260104", "adj_factor": 0.95},
        ])}):
            provider.factors(code, 2026, {"2026-01-04", "2026-01-05"}, as_of=t1, missing_only=True)

        t2 = dt.datetime(2026, 1, 7, 18, 30, tzinfo=TZ)
        with patch.dict("os.environ", {"TUSHARE_TOKEN": "tok"}), patch.dict("sys.modules", {"tushare": make_mod([
            {"ts_code": code, "trade_date": "20260103", "adj_factor": 0.90},
        ])}):
            provider.factors(code, 2026, {"2026-01-03", "2026-01-04", "2026-01-05"}, as_of=t2, missing_only=True)

        saved = json.loads(factor_file.read_text(encoding="utf-8"))
        self.assertEqual(saved["baseFetchedAt"], "2026-01-05T18:00:00+08:00")
        self.assertEqual(saved["dateFetchedAt"]["2026-01-04"], t1.isoformat(timespec="seconds"))
        self.assertEqual(saved["dateFetchedAt"]["2026-01-03"], t2.isoformat(timespec="seconds"))

        # Failed backfill must also preserve baseFetchedAt and dateFetchedAt
        t3 = dt.datetime(2026, 1, 8, 18, 30, tzinfo=TZ)
        with patch.dict("os.environ", {"TUSHARE_TOKEN": "tok"}), patch.dict("sys.modules", {"tushare": make_mod([])}):
            with self.assertRaises(DataError):
                provider.factors(code, 2026, {"2026-01-02", "2026-01-05"}, as_of=t3, missing_only=True)

        after_fail = json.loads(factor_file.read_text(encoding="utf-8"))
        self.assertEqual(after_fail["baseFetchedAt"], "2026-01-05T18:00:00+08:00")
        self.assertEqual(after_fail["dateFetchedAt"]["2026-01-04"], t1.isoformat(timespec="seconds"))
        self.assertEqual(after_fail["dateFetchedAt"]["2026-01-03"], t2.isoformat(timespec="seconds"))

    def test_comparison_stats_receives_bank_resonance_from_indicator_stats(self):
        provider = MarketData(home=self.root, cache_dir=self.cache_dir, allow_factor_network=False)
        stats = IndicatorStats(provider, self.root / "ind-h2.sqlite", clock=lambda: self.clock)
        self.assertIsNotNone(stats.bank_resonance)
        self.assertIs(stats.comparison_stats.manager.boards.bank_resonance, stats.bank_resonance)

    def test_offline_indicator_sync_factors_does_not_clobber_newer_sqlite_rows(self):
        code = "000001.SZ"
        factor_file = self.cache_dir / f"{code}-2026.json"
        factor_file.write_text(json.dumps({
            "source": "Tushare", "code": code,
            "fetchedAt": "2026-01-05T18:00:00+08:00",
            "fetchedDate": "2026-01-05",
            "factors": {"2026-01-05": 1.0, "2026-01-06": 1.0},
        }), encoding="utf-8")

        provider = MarketData(home=self.root, cache_dir=self.cache_dir, allow_factor_network=False)
        stats = IndicatorStats(provider, self.root / "ind-h3.sqlite", clock=lambda: self.clock)
        db = stats._connect()
        self.addCleanup(db.close)
        db.execute("INSERT INTO factors VALUES (?,?,?,?)", (code, "2026-01-05", 2.5, "2026-01-06T18:10:00+08:00"))
        db.commit()

        stocks = {"000001": {"key": "000001", "code": code, "name": "平安银行", "exchange": "sz"}}
        entries = {"000001": {"source": "s1", "dates": {"2026-01-05", "2026-01-06"}}}
        config = {"adjust": "qfq", "period": "day", "codes": ["000001"], "refresh": False}
        with patch.object(stats, "_check"), patch.object(stats, "_progress"):
            stats._sync_factors(db, "j-h3", entries, stocks, config, self.clock)
        rows = dict(db.execute("SELECT date, value FROM factors WHERE code=?", (code,)).fetchall())
        self.assertAlmostEqual(rows["2026-01-05"], 2.5)
        self.assertAlmostEqual(rows["2026-01-06"], 1.0)

    def test_quote_analysis_chips_rejects_divergent_stock_factor_cache(self):
        import hashlib
        code = "000001.SZ"
        stale_factors = {"2025-12-31": 1.0, "2026-01-05": 1.0, "2026-01-06": 1.0}
        (self.cache_dir / f"{code}-2026.json").write_text(json.dumps({
            "source": "Tushare", "code": code,
            "fetchedAt": "2026-01-05T18:00:00+08:00",
            "factors": stale_factors,
        }), encoding="utf-8")
        stale_digest = hashlib.sha256(json.dumps(stale_factors, sort_keys=True).encode()).hexdigest()
        chip_dir = self.cache_dir / "chip-costs/local"
        chip_dir.mkdir(parents=True, exist_ok=True)
        (chip_dir / f"{code}-2026-qfq-120.json").write_text(json.dumps({
            "version": 1,
            "signature": [96, 123, "2026-01-06", "2026-01-06", stale_digest],
            "rows": [{"date": "2026-01-06", "average": 10.0, "cost50": 10.0}],
        }), encoding="utf-8")

        provider = MarketData(home=self.root, cache_dir=self.cache_dir, allow_factor_network=False)
        quotes = Quotes(provider, factor_path=self.root / "q-h4.sqlite", clock=lambda: self.clock)
        qa = QuoteAnalysis(quotes)
        stock = {"key": "000001", "code": code, "exchange": "sz"}
        raw = {"2026-01-05": {}, "2026-01-06": {}}
        # Matching resolved factors hits cache (extra 2025-12-31 in stock JSON is allowed when required dates match)
        matched = qa._chips(stock, "2026-01-06", "qfq",
                            {"chipSource": "local", "chipLookback": 120},
                            {"2026-01-05": 1.0, "2026-01-06": 1.0}, ((96, 123), None), raw)
        self.assertEqual(len(matched), 1)
        # Divergent resolved factors (2026-01-06 updated to 2.0 via day snapshot/SQLite) must NOT hit stale cache
        diverged = qa._chips(stock, "2026-01-06", "qfq",
                             {"chipSource": "local", "chipLookback": 120},
                             {"2026-01-05": 1.0, "2026-01-06": 2.0}, ((96, 123), None), raw)
        self.assertEqual(diverged, [])

    def test_quotes_patterns_rejects_suspended_gap_and_stale_latest_stock(self):
        days = [(dt.date(2025, 11, 1) + dt.timedelta(days=i)).isoformat() for i in range(40)]
        market_bars = [(d, 3000.0, 3010.0, 2990.0, 3000.0, 1e9, 10000) for d in days]
        write_day(self.root, "sh", "000001", market_bars)
        # 000001 has a 1-day suspension gap in the middle of the last 20 market days
        gapped_days = [d for i, d in enumerate(days) if i != 30]
        write_day(self.root, "sz", "000001", [(d, 10.0, 10.2, 9.8, 10.0, 1e7, 1000) for d in gapped_days])
        # 600000 stopped trading 5 days before the market's latest closed day
        write_day(self.root, "sh", "600000", [(d, 10.0, 10.2, 9.8, 10.0, 1e7, 1000) for d in days[:-5]])

        clock = dt.datetime(2025, 12, 11, 18, 0, tzinfo=TZ)
        provider = MarketData(home=self.root, cache_dir=self.cache_dir, allow_factor_network=False)
        quotes = Quotes(provider, factor_path=self.root / "q-m1.sqlite", clock=lambda: clock)
        res = quotes.patterns({"codes": [{"key": "000001"}, {"key": "600000"}], "window": 20, "adjust": "none"})
        by_key = {row["key"]: row for row in res["rows"]}
        self.assertEqual(by_key["000001"]["status"], "unavailable")
        self.assertIn("停牌", by_key["000001"]["reason"])
        self.assertEqual(by_key["600000"]["status"], "unavailable")
        self.assertIn(days[-1], by_key["600000"]["reason"])

    def test_bank_resonance_rejects_empty_day_factors_and_aligns_daily_coverage(self):
        self.assertFalse(valid_day_factor_payload("2026-01-05", {
            "source": "Tushare", "date": "2026-01-05", "fetchedAt": "2026-01-05T18:00:00+08:00", "factors": {},
        }))
        self.assertFalse(valid_day_factor_payload("2026-01-05", {
            "source": "Tushare", "date": "2026-01-05", "factors": {"000001.SZ": 1.0},
        }))
        self.assertTrue(valid_day_factor_payload("2026-01-05", {
            "source": "Tushare", "date": "2026-01-05", "fetchedAt": "2026-01-05T18:00:00+08:00", "factors": {"000001.SZ": 1.0},
        }))

        provider = MarketData(home=self.root, cache_dir=self.cache_dir, allow_factor_network=False)
        owner = IndicatorStats(provider, self.root / "ind-l1.sqlite", clock=lambda: self.clock)
        br = BankResonance(owner)
        snap = {
            "version": "v1", "computedAt": self.clock.isoformat(), "asOf": self.clock.isoformat(),
            "window": {"days": 240, "thresholdPct": 60}, "diagnostics": {"calendarSource": "sh000001.day"},
            "groups": {"bank-resonance": {"key": "index-custom-equal-bank-resonance", "name": "银行同向指数", "category": "自定义", "codes": ["000001"]}},
            "indices": {
                "index-custom-equal-bank-resonance": {
                    "baseline": "2025-12-30", "memberTotal": 1,
                    "bars": [
                        ["2025-12-31", "15:00", 1000.0, 1020.0, 990.0, 1000.0, 1000, 1e6],
                        ["2026-01-05", "15:00", 1000.0, 1050.0, 990.0, 1040.0, 1000, 1e6],
                        ["2026-01-07", "15:00", 1040.0, 1080.0, 1020.0, 1080.0, 1000, 1e6],
                    ],
                    "coverage": [
                        {"date": "2025-12-31", "eligible": 1, "missing": 0, "issues": []},
                        {"date": "2026-01-05", "eligible": 1, "missing": 0, "issues": []},
                        {"date": "2026-01-06", "eligible": 0, "missing": 1, "issues": [{"code": "000001", "reason": "缺行情"}]},
                        {"date": "2026-01-07", "eligible": 1, "missing": 0, "issues": []},
                    ],
                }
            },
        }
        with patch.object(br, "latest_snapshot", return_value=snap):
            chart = br.chart("index-custom-equal-bank-resonance", daily=True, history_days=2)
        self.assertEqual([r["date"] for r in chart["rows"]], ["2026-01-06", "2026-01-07"])
        self.assertEqual([c["date"] for c in chart["coverage"]], ["2026-01-06", "2026-01-07"])

    def test_strategy_context_empty_rows_under_qfq_reports_missing_daily_bars(self):
        # 600000 has only bars strictly after anchor_date -> filtered rows is empty
        write_day(self.root, "sh", "600000", [("2026-01-06", 10.0, 10.2, 9.9, 10.1, 1e7, 1000)])
        provider = MarketData(home=self.root, cache_dir=self.cache_dir, allow_factor_network=False)
        boards = BoardIndices(self.root, clock=lambda: self.clock, provider=provider)
        with patch("strategy_context.now", return_value=self.clock), patch("market_data.now", return_value=self.clock):
            ctx = load_strategy_context(provider, boards, "600000", 2026, "qfq", "day", anchor_date="2026-01-05")
        self.assertEqual(ctx["stockDaily"]["bars"], [])
        self.assertIn("缺少已完成的个股参考日线", ctx["stockDaily"]["error"])


if __name__ == "__main__":
    unittest.main()
