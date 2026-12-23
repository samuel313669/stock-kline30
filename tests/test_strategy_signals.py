import _bootstrap  # noqa: F401
import datetime as dt
import json
from pathlib import Path
import struct
import tempfile
import threading
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from market_data import MarketData, TZ
from quotes import Quotes
from server import LocalHTTPServer, make_handler
from strategy_signals import StrategySignals, evaluate_stock_series, normalize_params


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


def write_daily_bars(path, bars):
    chunks = []
    for day, open_p, high_p, low_p, close_p in bars:
        chunks.append(struct.pack("<IIIIIfII", day, round(open_p * 100), round(high_p * 100),
                                  round(low_p * 100), round(close_p * 100), 1_000_000.0, 10_000, 0))
    path.write_bytes(b"".join(chunks))


def weekdays(start, count):
    days = []
    cur = start
    while len(days) < count:
        if cur.weekday() < 5:
            days.append(cur)
        cur += dt.timedelta(days=1)
    return days


def pullback_closes():
    # 90 bars: rising trend for 70 bars so MA60 is strictly rising and MA5 > MA10,
    # then a 2-bar pullback on index 70-71 so MA5 converges toward MA10 within [0%, 1%],
    # followed by recovery and another late pullback near the end (index 86) for pending T+4..T+10.
    closes = [10.0 + i * 0.12 for i in range(70)]
    # Index 69: close=18.28; MA5 ~18.04, MA10 ~17.74 (+1.69% gap).
    # Drop on index 70 and 71 so MA5 pulls back to ~MA10 without crossing below.
    closes.append(17.10)  # 70: MA5 drops, still > MA10
    closes.append(16.65)  # 71: MA5 converges tightly near MA10 (~0..1% above)
    for j in range(13):
        closes.append(17.20 + j * 0.15)  # 72..84
    closes.append(18.00)  # 85
    closes.append(17.15)  # 86: late pullback with T+1..T+3 valid, T+4..T+10 pending
    closes.append(17.50)  # 87
    closes.append(17.80)  # 88
    closes.append(18.10)  # 89
    return closes


def make_fixture(root):
    (root / "T0002" / "hq_cache").mkdir(parents=True)
    (root / "vipdoc" / "sh" / "lday").mkdir(parents=True)
    (root / "vipdoc" / "sz" / "lday").mkdir(parents=True)
    (root / "vipdoc" / "bj" / "lday").mkdir(parents=True)
    write_stock_list(root / "T0002" / "hq_cache" / "shs.tnf", [
        ("600000", "浦发银行"),
        ("600001", "*ST测试"),
    ])
    write_stock_list(root / "T0002" / "hq_cache" / "szs.tnf", [
        ("000001", "平安银行"),
        ("000002", "万科A"),
    ])
    write_stock_list(root / "T0002" / "hq_cache" / "bjs.tnf", [
        ("830001", "北交测试"),
    ])

    days = weekdays(dt.date(2026, 7, 1), 90)
    sh_index_bars = [(int(d.strftime("%Y%m%d")), 3000.0, 3010.0, 2990.0, 3005.0) for d in days]
    write_daily_bars(root / "vipdoc" / "sh" / "lday" / "sh000001.day", sh_index_bars)

    pb_closes = pullback_closes()
    pb_bars = [(int(d.strftime("%Y%m%d")), c, c + 0.1, c - 0.1, c) for d, c in zip(days, pb_closes)]
    write_daily_bars(root / "vipdoc" / "sh" / "lday" / "sh600000.day", pb_bars)
    write_daily_bars(root / "vipdoc" / "sh" / "lday" / "sh600001.day", pb_bars)
    write_daily_bars(root / "vipdoc" / "bj" / "lday" / "bj830001.day", pb_bars)

    # 000001: falling trend (MA60 down) -> never triggers
    down_bars = [(int(d.strftime("%Y%m%d")), 25.0 - i * 0.1, 25.2 - i * 0.1, 24.8 - i * 0.1, 25.0 - i * 0.1)
                 for i, d in enumerate(days)]
    write_daily_bars(root / "vipdoc" / "sz" / "lday" / "sz000001.day", down_bars)

    # 000002: same pullback as 600000, but suspended on index 74 (3 days after index 71)
    suspended_bars = [bar for i, bar in enumerate(pb_bars) if i != 74]
    write_daily_bars(root / "vipdoc" / "sz" / "lday" / "sz000002.day", suspended_bars)
    return days, pb_closes


class StrategySignalsTests(unittest.TestCase):
    def test_evaluate_stock_series_rules_and_returns(self):
        days = weekdays(dt.date(2026, 7, 1), 90)
        cal = [d.isoformat() for d in days]
        cal_pos = {d: i for i, d in enumerate(cal)}
        closes = pullback_closes()
        ordered_bars = [(d, c) for d, c in zip(cal, closes)]
        stock = {"key": "600000", "code": "600000.SH", "name": "浦发银行"}
        params = normalize_params({"adjust": "none", "nearPct": 1.2, "belowPct": 0.2, "days": 30})
        timeline_set = set(cal[-30:])

        eligible, events = evaluate_stock_series(stock, ordered_bars, {}, params, cal, cal_pos, timeline_set)
        self.assertEqual(len(eligible), 30)
        hit_dates = [ev["date"] for ev in events]
        self.assertIn(cal[71], hit_dates)
        self.assertIn(cal[86], hit_dates)

        ev_71 = next(ev for ev in events if ev["date"] == cal[71])
        expected_r10 = (closes[71] / closes[61] - 1.0) * 100.0
        self.assertEqual(ev_71["recent10"]["status"], "valid")
        self.assertAlmostEqual(ev_71["recent10"]["returnPct"], expected_r10, places=6)
        for k in range(1, 11):
            fw = ev_71["forward"][str(k)]
            self.assertEqual(fw["status"], "valid")
            self.assertEqual(fw["targetDate"], cal[71 + k])
            self.assertAlmostEqual(fw["returnPct"], (closes[71 + k] / closes[71] - 1.0) * 100.0, places=6)

        ev_86 = next(ev for ev in events if ev["date"] == cal[86])
        for k in (1, 2, 3):
            self.assertEqual(ev_86["forward"][str(k)]["status"], "valid")
        for k in range(4, 11):
            self.assertEqual(ev_86["forward"][str(k)]["status"], "pending")

        # Falling MA60 must not trigger
        down_bars = [(d, 30.0 - i * 0.1) for i, d in enumerate(cal)]
        _, down_events = evaluate_stock_series(stock, down_bars, {}, params, cal, cal_pos, timeline_set)
        self.assertEqual(down_events, [])

    def test_scanner_excludes_st_bj_respects_missing_factors_and_suspension(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            days, _ = make_fixture(root)
            provider = MarketData(root, cache_dir=root / "factors")
            clock = lambda: dt.datetime(2026, 12, 14, 16, 0, tzinfo=TZ)
            quotes = Quotes(provider, factor_path=root / "empty.sqlite", clock=clock)
            scanner = StrategySignals(provider, quotes, clock=clock)

            # Without cached factors, qfq must NOT silently fall back to unadjusted prices.
            job_qfq_missing = scanner.start({"adjust": "qfq", "days": 30, "nearPct": 1.2, "belowPct": 0.2})
            for _ in range(50):
                status = scanner.status(job_qfq_missing["id"])
                if status["status"] == "complete":
                    break
                time.sleep(0.02)
            self.assertEqual(status["status"], "complete")
            self.assertEqual(status["overall"]["totalEvents"], 0)
            self.assertEqual(status["meta"]["excluded"], 2)  # *ST测试 + 北交测试

            # With unadjusted mode, 600000 and 000002 trigger; 000002 has suspended T+3 -> missing (not shifted).
            job_none = scanner.start({"adjust": "none", "days": 30, "nearPct": 1.2, "belowPct": 0.2})
            for _ in range(50):
                status = scanner.status(job_none["id"])
                if status["status"] == "complete":
                    break
                time.sleep(0.02)
            self.assertEqual(status["status"], "complete")
            self.assertGreaterEqual(status["overall"]["totalEvents"], 2)
            day71 = days[71].isoformat()
            ev_res = scanner.events(job_none["id"], date=day71)
            by_key = {row["key"]: row for row in ev_res["rows"]}
            self.assertIn("600000", by_key)
            self.assertIn("000002", by_key)
            self.assertNotIn("600001", by_key)
            self.assertNotIn("830001", by_key)
            self.assertNotIn("000001", by_key)
            self.assertEqual(by_key["000002"]["forward"]["3"]["status"], "missing")
            self.assertEqual(by_key["000002"]["forward"]["4"]["status"], "valid")

            # Write valid cached factors for 600000 -> qfq computes cleanly.
            (root / "factors").mkdir(parents=True, exist_ok=True)
            (root / "factors" / "600000.SH-2026.json").write_text(json.dumps({
                "source": "Tushare",
                "code": "600000.SH",
                "factors": {d.isoformat(): 1.5 for d in days},
            }), encoding="utf-8")
            job_qfq_ok = scanner.start({"adjust": "qfq", "days": 30, "nearPct": 1.2, "belowPct": 0.2,
                                        "codes": ["600000"], "refresh": True})
            for _ in range(50):
                status = scanner.status(job_qfq_ok["id"])
                if status["status"] == "complete":
                    break
                time.sleep(0.02)
            self.assertEqual(status["status"], "complete")
            self.assertGreaterEqual(status["overall"]["totalEvents"], 1)

    def test_dedupe_consecutive_and_http_endpoints(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            days, _ = make_fixture(root)
            provider = MarketData(root, cache_dir=root / "factors")
            clock = lambda: dt.datetime(2026, 12, 14, 16, 0, tzinfo=TZ)
            quotes = Quotes(provider, factor_path=root / "empty.sqlite", clock=clock)
            scanner = StrategySignals(provider, quotes, clock=clock)

            # Broaden nearPct to catch multiple consecutive days on 600000, verify dedupeConsecutive reduces hits.
            j_all = scanner.start({"adjust": "none", "days": 30, "nearPct": 2.5, "belowPct": 0.5,
                                   "codes": ["600000"], "dedupeConsecutive": False})
            j_dedupe = scanner.start({"adjust": "none", "days": 30, "nearPct": 2.5, "belowPct": 0.5,
                                      "codes": ["600000"], "dedupeConsecutive": True})
            for _ in range(50):
                s_all = scanner.status(j_all["id"])
                s_ded = scanner.status(j_dedupe["id"])
                if s_all["status"] == "complete" and s_ded["status"] == "complete":
                    break
                time.sleep(0.02)
            self.assertGreater(s_all["overall"]["totalEvents"], s_ded["overall"]["totalEvents"])

            # HTTP server integration
            handler = make_handler(provider)
            server = LocalHTTPServer(("127.0.0.1", 0), handler)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                base = f"http://127.0.0.1:{server.server_address[1]}"
                with urlopen(f"{base}/strategy-signals.js", timeout=5) as resp:
                    self.assertEqual(resp.status, 200)

                bad_req = Request(f"{base}/api/strategy-signals/jobs",
                                  data=json.dumps({"fast": 10, "mid": 5, "trend": 60}).encode(),
                                  headers={"Content-Type": "application/json"}, method="POST")
                with self.assertRaises(HTTPError) as ctx:
                    urlopen(bad_req, timeout=5)
                self.assertEqual(ctx.exception.code, 422)

                req = Request(f"{base}/api/strategy-signals/jobs",
                              data=json.dumps({"adjust": "none", "days": 30, "nearPct": 1.2, "belowPct": 0.2}).encode(),
                              headers={"Content-Type": "application/json"}, method="POST")
                with urlopen(req, timeout=5) as resp:
                    self.assertEqual(resp.status, 202)
                    started = json.loads(resp.read().decode())

                payload = None
                for _ in range(50):
                    with urlopen(f"{base}/api/strategy-signals/jobs/{started['id']}", timeout=5) as resp:
                        payload = json.loads(resp.read().decode())
                    if payload["status"] == "complete":
                        break
                    time.sleep(0.02)
                self.assertEqual(payload["status"], "complete")
                self.assertEqual(len(payload["timeline"]), 30)

                day71 = days[71].isoformat()
                with urlopen(f"{base}/api/strategy-signals/jobs/{started['id']}/events?date={day71}", timeout=5) as resp:
                    ev = json.loads(resp.read().decode())
                self.assertGreaterEqual(ev["total"], 1)

                with urlopen(f"{base}/api/strategy-signals/jobs/{started['id']}/export?kind=timeline", timeout=5) as resp:
                    csv_timeline = resp.read().decode("utf-8-sig")
                self.assertIn("当日触发次数", csv_timeline)
                self.assertIn("T+10均值%", csv_timeline)

                with urlopen(f"{base}/api/strategy-signals/jobs/{started['id']}/export?kind=events&date={day71}", timeout=5) as resp:
                    csv_events = resp.read().decode("utf-8-sig")
                self.assertIn("浦发银行", csv_events)
            finally:
                server.shutdown()
                server.server_close()


if __name__ == "__main__":
    unittest.main()
