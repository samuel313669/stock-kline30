import _bootstrap  # noqa: F401
import datetime as dt
import json
import math
from pathlib import Path
import struct
import tempfile
import threading
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import numpy as np

from ma_bull_stats import (
    BIT_BULL_ELIGIBLE,
    BIT_BULL_HIT,
    BIT_BULL_PB_HIT,
    BIT_PB_HIT,
    MaBullStats,
    adjust_and_aggregate_bars,
    build_calendar_buckets,
    compute_ema,
    compute_sma,
    evaluate_stock_ma_series,
    normalize_params,
)
from market_data import DataError, MarketData, TZ
from quotes import Quotes
from server import LocalHTTPServer, make_handler


def write_stock_list(path, entries):
    header = bytearray(50)
    header[:4] = len(entries).to_bytes(4, "little")
    body = bytearray()
    for code, name in entries:
        row = bytearray(360)
        row[:6] = code.encode("ascii")
        raw_name = name.encode("gbk")
        row[31:31 + len(raw_name)] = raw_name
        body.extend(row)
    path.write_bytes(bytes(header) + bytes(body))


def write_block_dat(path, groups):
    blob = bytearray(386)
    struct.pack_into("<H", blob, 384, len(groups))
    for name, codes in groups:
        rec = bytearray(2813)
        raw_name = name.encode("gbk")[:9]
        rec[:len(raw_name)] = raw_name
        struct.pack_into("<H", rec, 9, len(codes))
        for i, code in enumerate(codes):
            rec[13 + i * 7:19 + i * 7] = code.encode("ascii")
        blob.extend(rec)
    path.write_bytes(bytes(blob))


def write_daily_bars(path, bars):
    chunks = []
    for day, open_p, high_p, low_p, close_p in bars:
        chunks.append(struct.pack(
            "<IIIIIfII",
            day,
            round(open_p * 100),
            round(high_p * 100),
            round(low_p * 100),
            round(close_p * 100),
            1_000_000.0,
            10_000,
            0,
        ))
    path.write_bytes(b"".join(chunks))


def weekdays(start, count):
    days = []
    cur = start
    while len(days) < count:
        if cur.weekday() < 5:
            days.append(cur)
        cur += dt.timedelta(days=1)
    return days


def wait_complete(engine, job_id, timeout=10.0):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        st = engine.status(job_id)
        if st["status"] in ("complete", "failed", "cancelled"):
            return st
        time.sleep(0.02)
    raise AssertionError("job did not complete in time")


def make_fixture(root):
    cache = root / "T0002" / "hq_cache"
    cache.mkdir(parents=True)
    (root / "vipdoc" / "sh" / "lday").mkdir(parents=True)
    (root / "vipdoc" / "sz" / "lday").mkdir(parents=True)
    (root / "vipdoc" / "bj" / "lday").mkdir(parents=True)

    write_stock_list(cache / "shs.tnf", [
        ("600000", "浦发银行"),
        ("688001", "科创芯片"),
        ("600001", "*ST测试"),
    ])
    write_stock_list(cache / "szs.tnf", [
        ("000001", "平安银行"),
        ("300001", "创业算力"),
    ])
    write_stock_list(cache / "bjs.tnf", [
        ("830001", "北交测试"),
    ])

    # Industries (modern X-code format)
    (cache / "tdxzs3.cfg").write_text(
        "金融|880001|12|0|0|X01\n"
        "银行|880002|12|0|0|X0101\n"
        "科技|880003|12|0|0|X02\n"
        "半导体|880004|12|0|0|X0201\n",
        encoding="gbk",
    )
    (cache / "tdxhy.cfg").write_text(
        "1|600000|0|0|0|X0101\n"
        "0|000001|0|0|0|X0101\n"
        "1|688001|0|0|0|X0201\n"
        "0|300001|0|0|0|X0201\n",
        encoding="gbk",
    )
    # Concepts
    write_block_dat(cache / "block_gn.dat", [
        ("人工智能", ["688001", "300001"]),
        ("高股息", ["600000", "000001"]),
    ])

    days = weekdays(dt.date(2026, 7, 1), 80)
    sh_index = [(int(d.strftime("%Y%m%d")), 3000.0, 3010.0, 2990.0, 3005.0) for d in days]
    write_daily_bars(root / "vipdoc" / "sh" / "lday" / "sh000001.day", sh_index)

    # 600000: strictly rising trend -> bullish MA5 > MA10 > MA20 throughout tail;
    # on day index 75, low dips to MA10 and closes above MA10 (price pullback low_hold!)
    bull_bars = []
    closes_600000 = [10.0 + i * 0.25 for i in range(80)]
    for i, (d, c) in enumerate(zip(days, closes_600000)):
        low = c - 0.1
        high = c + 0.1
        if i == 75:
            ma10_75 = sum(closes_600000[66:76]) / 10.0
            low = ma10_75 + 0.02  # within +1.5% of MA10 and close > MA10
        bull_bars.append((int(d.strftime("%Y%m%d")), c, high, low, c))
    write_daily_bars(root / "vipdoc" / "sh" / "lday" / "sh600000.day", bull_bars)

    # 688001: accelerating uptrend with MA5 pulling back to MA10 on index 77 (ma_to_ma pullback!)
    closes_688001 = [20.0 + i * 0.30 for i in range(74)]
    closes_688001.extend([41.9, 41.2, 40.3, 40.0, 41.0, 42.2])  # 74..79
    bars_688001 = [(int(d.strftime("%Y%m%d")), c, c + 0.2, c - 0.2, c) for d, c in zip(days, closes_688001)]
    write_daily_bars(root / "vipdoc" / "sh" / "lday" / "sh688001.day", bars_688001)

    # 300001: pure steady uptrend (bullish MA, no deep pullback)
    bars_300001 = [(int(d.strftime("%Y%m%d")), 15.0 + i * 0.2, 15.1 + i * 0.2, 14.95 + i * 0.2, 15.0 + i * 0.2)
                   for i, d in enumerate(days)]
    write_daily_bars(root / "vipdoc" / "sz" / "lday" / "sz300001.day", bars_300001)

    # 000001: steady downtrend (never bullish)
    bars_000001 = [(int(d.strftime("%Y%m%d")), 30.0 - i * 0.15, 30.1 - i * 0.15, 29.9 - i * 0.15, 30.0 - i * 0.15)
                   for i, d in enumerate(days)]
    write_daily_bars(root / "vipdoc" / "sz" / "lday" / "sz000001.day", bars_000001)

    # 600001 (*ST) & 830001 (BJ): steady uptrend
    write_daily_bars(root / "vipdoc" / "sh" / "lday" / "sh600001.day", bars_300001)
    write_daily_bars(root / "vipdoc" / "bj" / "lday" / "bj830001.day", bars_300001)

    return days


class MaBullStatsTests(unittest.TestCase):
    def test_normalize_params_validation(self):
        p = normalize_params({
            "maType": "ema",
            "maPeriods": [21, 8, 55, 8],
            "requireCloseAbove": "shortest",
            "slopeMode": "all",
            "slopeDays": 3,
            "pullbacks": [
                {"kind": "price_to_ma", "target": 21, "priceBasis": "low_hold", "nearPct": 2.0, "belowPct": 0.5},
                {"kind": "ma_to_ma", "fast": 8, "target": 21, "nearPct": 1.0, "belowPct": 0.2},
            ],
            "pullbackLogic": "all",
        })
        self.assertEqual(p["maPeriods"], [8, 21, 55])
        self.assertEqual(p["maType"], "ema")
        self.assertEqual(len(p["pullbacks"]), 2)
        self.assertIn("EMA21", p["pullbacks"][0]["label"])
        self.assertEqual(p["pullbacks"][1]["label"], "EMA8回踩EMA21")

        with self.assertRaises(DataError):
            normalize_params({"maPeriods": []})
        with self.assertRaises(DataError):
            normalize_params({"maPeriods": [0, 5]})
        with self.assertRaises(DataError):
            normalize_params({"pullbacks": [{"kind": "ma_to_ma", "fast": 10, "target": 10}]})
        with self.assertRaises(DataError):
            normalize_params({"startDate": "2026-10-10", "endDate": "2026-10-01"})

    def test_sma_ema_never_bridge_invalid_bars(self):
        vals = [10.0, 11.0, 12.0, math.nan, 14.0, 15.0, 16.0]
        sma3 = compute_sma(vals, 3)
        self.assertAlmostEqual(float(sma3[2]), 11.0, places=6)
        self.assertTrue(math.isnan(float(sma3[3])))
        self.assertTrue(math.isnan(float(sma3[4])))
        self.assertTrue(math.isnan(float(sma3[5])))
        self.assertAlmostEqual(float(sma3[6]), 15.0, places=6)

        ema3 = compute_ema(vals, 3)
        self.assertAlmostEqual(float(ema3[2]), 11.0, places=6)
        self.assertTrue(math.isnan(float(ema3[4])))
        self.assertAlmostEqual(float(ema3[6]), 15.0, places=6)

    def test_daily_adjustment_before_weekly_aggregation_and_missing_factors(self):
        # Mon..Fri of same week: 2-for-1 split on Wednesday (factor jumps 1.0 -> 2.0, raw price halves 20 -> 10)
        raw = [
            ("2026-08-03", 20.0, 22.0, 19.0, 20.0),
            ("2026-08-04", 20.0, 21.0, 19.5, 20.0),
            ("2026-08-05", 10.0, 10.5, 9.5, 10.0),
            ("2026-08-06", 10.0, 10.8, 9.8, 10.4),
            ("2026-08-07", 10.4, 11.0, 10.0, 10.5),
        ]
        factors = {
            "2026-08-03": 1.0,
            "2026-08-04": 1.0,
            "2026-08-05": 2.0,
            "2026-08-06": 2.0,
            "2026-08-07": 2.0,
        }
        weekly = adjust_and_aggregate_bars(raw, factors, "qfq", "week")
        self.assertEqual(len(weekly), 1)
        bkey, end_day, o, h, l, c, mf = weekly[0]
        self.assertEqual(end_day, "2026-08-07")
        self.assertFalse(mf)
        # Monday adjusted open = 20 * (1/2) = 10.0, high = 22 * (1/2) = 11.0; Friday close = 10.5
        self.assertAlmostEqual(o, 10.0, places=5)
        self.assertAlmostEqual(h, 11.0, places=5)
        self.assertAlmostEqual(l, 9.5, places=5)
        self.assertAlmostEqual(c, 10.5, places=5)

        # Missing one day's factor must invalidate the week rather than falling back to unadjusted price
        incomplete_factors = dict(factors)
        del incomplete_factors["2026-08-04"]
        weekly_bad = adjust_and_aggregate_bars(raw, incomplete_factors, "qfq", "week")
        self.assertIsNone(weekly_bad[0][5])
        self.assertTrue(weekly_bad[0][6])

    def test_evaluate_arbitrary_ma_and_pullback_combinations(self):
        days = [d.isoformat() for d in weekdays(dt.date(2026, 7, 1), 40)]
        closes = [10.0 + i * 0.25 for i in range(40)]
        # On day 35, create a clean low pullback to MA8 that closes above MA8
        ma8_35 = sum(closes[28:36]) / 8.0
        bars = []
        for i, (day, c) in enumerate(zip(days, closes)):
            low = ma8_35 + 0.01 if i == 35 else c - 0.05
            bars.append((day, day, c, c + 0.1, low, c, False))
        timeline_pos = {d: i for i, d in enumerate(days[-10:])}

        # Combination with 2 pullback rules: OR vs AND
        p_or = normalize_params({
            "maPeriods": [3, 8, 21],
            "pullbacks": [
                {"kind": "price_to_ma", "target": 8, "priceBasis": "low_hold", "nearPct": 1.0, "belowPct": 0.2},
                {"kind": "price_to_ma", "target": 21, "priceBasis": "low_hold", "nearPct": 0.5, "belowPct": 0.0},
            ],
            "pullbackLogic": "any",
        })
        res_or = evaluate_stock_ma_series(bars, p_or, timeline_pos)
        idx35 = timeline_pos[days[35]]
        self.assertTrue(bool(res_or["mask"][idx35] & BIT_BULL_ELIGIBLE))
        self.assertTrue(bool(res_or["mask"][idx35] & BIT_BULL_HIT))
        self.assertTrue(bool(res_or["mask"][idx35] & BIT_PB_HIT))
        self.assertTrue(bool(res_or["mask"][idx35] & BIT_BULL_PB_HIT))
        self.assertEqual(int(res_or["pbBits"][idx35]), 1)  # rule 0 hit, rule 1 did not

        p_and = normalize_params({**p_or, "pullbackLogic": "all"})
        res_and = evaluate_stock_ma_series(bars, p_and, timeline_pos)
        self.assertFalse(bool(res_and["mask"][idx35] & BIT_PB_HIT))
        self.assertTrue(bool(res_and["mask"][idx35] & BIT_BULL_HIT))

    def test_full_scan_scope_slicing_breakdown_compare_cache_invalidation_and_cutoff(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            days = make_fixture(root)
            day_strs = [d.isoformat() for d in days]
            cache_dir = root / "factors"
            cache_dir.mkdir()
            # Cutoff at 14:30 on last day -> must exclude last day (not yet closed at 15:00!)
            clock_before_close = dt.datetime.combine(days[-1], dt.time(14, 30), TZ)
            clock_after_close = dt.datetime.combine(days[-1], dt.time(15, 30), TZ)
            current_clock = [clock_before_close]

            provider = MarketData(root, cache_dir=cache_dir, allow_factor_network=False)
            quotes = Quotes(provider, factor_path=root / "indicator-stats.sqlite", clock=lambda: current_clock[0])
            engine = MaBullStats(provider, quotes, clock=lambda: current_clock[0])

            # 1. Verify Beijing 15:00 cutoff boundary
            job_pre = engine.start({"adjust": "none", "maPeriods": [5, 10, 20], "days": 20})
            st_pre = wait_complete(engine, job_pre["id"])
            self.assertEqual(st_pre["status"], "complete")
            self.assertEqual(st_pre["endDate"], day_strs[-2])  # last day excluded before 15:00

            # Advance clock past 15:00
            current_clock[0] = clock_after_close
            job_full = engine.start({
                "adjust": "none",
                "maPeriods": [5, 10, 20],
                "days": 20,
                "excludeSt": True,
                "excludeBj": True,
                "pullbacks": [
                    {"kind": "price_to_ma", "target": 10, "priceBasis": "low_hold", "nearPct": 1.5, "belowPct": 0.5},
                    {"kind": "ma_to_ma", "fast": 5, "target": 10, "nearPct": 1.5, "belowPct": 0.5},
                ],
                "pullbackLogic": "any",
            })
            st_full = wait_complete(engine, job_full["id"])
            self.assertEqual(st_full["status"], "complete")
            self.assertEqual(st_full["endDate"], day_strs[-1])
            self.assertTrue(st_full["isFullUniverse"])

            # 2. Query full market on index 75 (where 600000 hits price_to_ma pullback!)
            q_all = engine.query({
                "version": job_full["id"],
                "date": day_strs[75],
                "breakdownCategory": "concept",
            })
            # Universe excluding ST(600001) & BJ(830001) = 4 stocks: 600000, 688001, 300001 (bullish), 000001 (bearish)
            self.assertEqual(q_all["scopeTotal"], 4)
            self.assertEqual(q_all["snapshot"]["eligible"], 4)
            self.assertEqual(q_all["snapshot"]["bullCount"], 3)
            self.assertGreaterEqual(q_all["snapshot"]["bullPullbackCount"], 1)

            # Check concept breakdown on index 75
            by_name = {row["name"]: row for row in q_all["breakdown"]}
            self.assertIn("人工智能", by_name)
            self.assertIn("高股息", by_name)
            self.assertEqual(by_name["人工智能"]["bullCount"], 2)  # 688001 & 300001
            self.assertEqual(by_name["高股息"]["bullCount"], 1)  # 600000 only (000001 downtrend)
            self.assertEqual(by_name["高股息"]["bullPullbackCount"], 1)

            # 3. Instant slice into concept & board & industry + multi-group compare overlay
            ai_id = by_name["人工智能"]["id"]
            div_id = by_name["高股息"]["id"]
            q_concept = engine.query({
                "version": job_full["id"],
                "scopeType": "concept",
                "groupId": ai_id,
                "date": day_strs[75],
                "compareGroupIds": [ai_id, div_id],
                "breakdownCategory": "board",
            })
            self.assertEqual(q_concept["scopeTotal"], 2)
            self.assertEqual(q_concept["snapshot"]["bullCount"], 2)
            self.assertEqual(len(q_concept["compareSeries"]), 2)
            board_names = {r["name"] for r in q_concept["breakdown"]}
            self.assertIn("科创板", board_names)
            self.assertIn("创业板", board_names)

            # Industry breakdown + pinyin search
            q_ind = engine.query({
                "version": job_full["id"],
                "date": day_strs[75],
                "breakdownCategory": "industry",
                "breakdownSearch": "bdt",
            })
            self.assertEqual([r["name"] for r in q_ind["breakdown"]], ["半导体"])

            # 4. Stocks detail pagination & bucket check (both price_to_ma on 600000 & ma_to_ma on 688001 hit!)
            st_pb = engine.stocks({
                "version": job_full["id"],
                "date": day_strs[75],
                "bucket": "bull_pullback",
            })
            self.assertEqual(st_pb["total"], 2)
            pb_by_key = {row["key"]: row for row in st_pb["rows"]}
            self.assertIn("600000", pb_by_key)
            self.assertIn("688001", pb_by_key)
            self.assertIn("回踩MA10站上", pb_by_key["600000"]["matchedPullbacks"])
            self.assertIn("MA5回踩MA10", pb_by_key["688001"]["matchedPullbacks"])

            # 5. Cache hit when re-starting identical scan, then invalidation when .day file changes
            job_hit = engine.start({
                "adjust": "none",
                "maPeriods": [5, 10, 20],
                "days": 20,
                "excludeSt": True,
                "excludeBj": True,
                "pullbacks": [
                    {"kind": "price_to_ma", "target": 10, "priceBasis": "low_hold", "nearPct": 1.5, "belowPct": 0.5},
                    {"kind": "ma_to_ma", "fast": 5, "target": 10, "nearPct": 1.5, "belowPct": 0.5},
                ],
                "pullbackLogic": "any",
            })
            self.assertTrue(job_hit["cacheHit"])

            # Mutate 000001.day to become an uptrend -> cache must invalidate!
            up_000001 = [(int(d.strftime("%Y%m%d")), 12.0 + i * 0.2, 12.1 + i * 0.2, 11.9 + i * 0.2, 12.0 + i * 0.2)
                         for i, d in enumerate(days)]
            p000001 = root / "vipdoc" / "sz" / "lday" / "sz000001.day"
            write_daily_bars(p000001, up_000001)
            # Bump mtime explicitly so fast filesystems observe change
            st_stat = p000001.stat()
            import os
            os.utime(p000001, ns=(st_stat.st_atime_ns, st_stat.st_mtime_ns + 5_000_000))

            job_after = engine.start({
                "adjust": "none",
                "maPeriods": [5, 10, 20],
                "days": 20,
                "excludeSt": True,
                "excludeBj": True,
                "pullbacks": [
                    {"kind": "price_to_ma", "target": 10, "priceBasis": "low_hold", "nearPct": 1.5, "belowPct": 0.5},
                    {"kind": "ma_to_ma", "fast": 5, "target": 10, "nearPct": 1.5, "belowPct": 0.5},
                ],
                "pullbackLogic": "any",
            })
            self.assertFalse(job_after["cacheHit"])
            wait_complete(engine, job_after["id"])
            q_after = engine.query({"version": job_after["id"], "date": day_strs[75]})
            self.assertEqual(q_after["snapshot"]["bullCount"], 4)

            # 6. Missing factors under qfq must mark unavailable, never silently substitute unadjusted;
            # also when only the trailing day lacks factors, defaultDate automatically selects the latest eligible day.
            job_qfq = engine.start({"adjust": "qfq", "maPeriods": [5, 10], "days": 10})
            wait_complete(engine, job_qfq["id"])
            q_qfq = engine.query({"version": job_qfq["id"], "date": day_strs[-1]})
            self.assertEqual(q_qfq["snapshot"]["eligible"], 0)
            st_unavail = engine.stocks({"version": job_qfq["id"], "date": day_strs[-1], "bucket": "unavailable"})
            self.assertGreater(st_unavail["total"], 0)
            self.assertIn("复权因子缺失", st_unavail["rows"][0]["reason"])

            # Populate cached factors for 600000 for all days EXCEPT the very last day -> defaultDate snaps to day_strs[-2]
            factor_file = cache_dir / f"600000.SH-{days[-1].year}.json"
            factor_file.write_text(json.dumps({
                "source": "Tushare",
                "code": "600000.SH",
                "fetchedAt": clock_after_close.isoformat(),
                "factors": {d: 1.0 for d in day_strs[:-1]},
            }), encoding="utf-8")
            job_qfq2 = engine.start({"adjust": "qfq", "maPeriods": [5, 10], "days": 10})
            self.assertFalse(job_qfq2["cacheHit"])  # factor cache file added -> must invalidate cache!
            wait_complete(engine, job_qfq2["id"])
            q_qfq2 = engine.query({"version": job_qfq2["id"]})
            self.assertEqual(q_qfq2["defaultDate"], day_strs[-2])
            self.assertEqual(q_qfq2["date"], day_strs[-2])
            self.assertEqual(q_qfq2["trailingUnavailableDates"], [day_strs[-1]])
            self.assertEqual(q_qfq2["snapshot"]["bullCount"], 1)

            # 7. Weekly period aggregation
            job_week = engine.start({"period": "week", "adjust": "none", "maPeriods": [3, 5], "days": 10})
            st_week = wait_complete(engine, job_week["id"])
            self.assertEqual(st_week["status"], "complete")
            q_week = engine.query({"version": job_week["id"]})
            self.assertEqual(q_week["meta"]["periodLabel"], "周线")
            self.assertGreaterEqual(q_week["snapshot"]["bullCount"], 1)

            # 8. CSV exports
            for kind in ("timeline", "breakdown", "stocks"):
                blob = engine.export_csv({"version": job_full["id"], "kind": kind, "date": day_strs[75], "breakdownCategory": "concept"})
                text = blob.decode("utf-8-sig")
                self.assertGreater(len(text.splitlines()), 1)

    def test_http_endpoints(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            days = make_fixture(root)
            clock = dt.datetime.combine(days[-1], dt.time(16, 0), TZ)
            provider = MarketData(root, cache_dir=root / "factors", allow_factor_network=False)
            from market_stats import MarketStats
            stats = MarketStats(provider, cache_path=root / "market.sqlite", clock=lambda: clock)
            handler = make_handler(provider, statistics=stats)
            server = LocalHTTPServer(("127.0.0.1", 0), handler)
            port = server.server_address[1]
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            base = f"http://127.0.0.1:{port}"
            try:
                def post_json(path, body):
                    req = Request(
                        base + path,
                        data=json.dumps(body).encode("utf-8"),
                        headers={"Content-Type": "application/json"},
                        method="POST",
                    )
                    with urlopen(req, timeout=5) as resp:
                        return resp.status, json.loads(resp.read().decode("utf-8"))

                with urlopen(base + "/ma-bull-stats.js", timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertIn("createMaBullStatistics", resp.read().decode("utf-8"))

                code, started = post_json("/api/ma-bull-stats/jobs", {
                    "adjust": "none",
                    "maPeriods": [5, 10, 20],
                    "days": 20,
                    "pullbacks": [{"kind": "price_to_ma", "target": 10, "priceBasis": "low_hold"}],
                })
                self.assertEqual(code, 202)
                job_id = started["id"]

                deadline = time.monotonic() + 10
                st = None
                while time.monotonic() < deadline:
                    with urlopen(f"{base}/api/ma-bull-stats/jobs/{job_id}", timeout=5) as resp:
                        st = json.loads(resp.read().decode("utf-8"))
                    if st["status"] == "complete":
                        break
                    time.sleep(0.03)
                self.assertEqual(st["status"], "complete")

                code, q = post_json("/api/ma-bull-stats/query", {"version": job_id, "breakdownCategory": "concept"})
                self.assertEqual(code, 200)
                self.assertEqual(len(q["timeline"]), 20)
                self.assertGreaterEqual(len(q["breakdown"]), 2)

                code, stocks_res = post_json("/api/ma-bull-stats/stocks", {
                    "version": job_id,
                    "date": q["date"],
                    "bucket": "bull",
                })
                self.assertEqual(code, 200)
                self.assertGreater(stocks_res["total"], 0)

                export_req = Request(
                    base + "/api/ma-bull-stats/export",
                    data=json.dumps({"version": job_id, "kind": "timeline"}).encode("utf-8"),
                    headers={"Content-Type": "application/json"},
                    method="POST",
                )
                with urlopen(export_req, timeout=5) as resp:
                    self.assertEqual(resp.status, 200)
                    self.assertIn("多头均线数量", resp.read().decode("utf-8-sig"))

                with self.assertRaises(HTTPError) as ctx:
                    post_json("/api/ma-bull-stats/jobs", {"maPeriods": []})
                self.assertEqual(ctx.exception.code, 422)
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
