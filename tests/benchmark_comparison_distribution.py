"""Measure 1/2/4/8 loaders with isolated prices and a simulated factor API.

No live requests or writes to the user's Tongdaxin/factor files are made.
Run: python tests/benchmark_comparison_distribution.py --runs 3
"""
import argparse
import datetime as dt
import hashlib
import json
from pathlib import Path
import statistics
import struct
import sys
import tempfile
import threading
import time
import types
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'backend'))
sys.path.insert(0, str(ROOT))
from indicator_stats import IndicatorStats
from market_data import MarketData, TZ


def record(day, close):
    return struct.pack("<IIIIIfII", int(day.replace("-", "")), close, close + 20, close - 10, close, 1000., 100, 0)


def run(workers, count, latency):
    with tempfile.TemporaryDirectory(prefix="comparison-benchmark-") as directory:
        root = Path(directory)
        provider = MarketData(root, root / "factors")
        stocks = [dict(key=f"{i:06}", code=f"{i:06}.SZ", exchange="sz", name=f"模拟{i}") for i in range(1, count + 1)]
        provider.catalog = lambda: {"stocks": stocks}
        days = [(dt.date(2026, 1, 1) + dt.timedelta(days=i)).isoformat() for i in range(180)
                if (dt.date(2026, 1, 1) + dt.timedelta(days=i)).weekday() < 5]
        prices = root / "vipdoc/sz/lday"
        prices.mkdir(parents=True)
        for i, stock in enumerate(stocks):
            (prices / f"sz{stock['key']}.day").write_bytes(b"".join(record(day, 1000 + j * (i % 7 + 1)) for j, day in enumerate(days)))
        clock = dt.datetime(2026, 7, 1, 16, tzinfo=TZ)
        calls, active, peak, lock = [], 0, 0, threading.Lock()

        def fetch(**kwargs):
            nonlocal active, peak
            with lock:
                calls.append(time.perf_counter())
                active += 1
                peak = max(peak, active)
            try:
                time.sleep(latency)
                records = [dict(ts_code=kwargs["ts_code"], trade_date=day.replace("-", ""), adj_factor=1.) for day in days]
                return types.SimpleNamespace(to_dict=lambda _: records)
            finally:
                with lock:
                    active -= 1

        sdk = types.SimpleNamespace(pro_api=lambda *args, **kwargs: types.SimpleNamespace(adj_factor=fetch))
        manager = IndicatorStats(provider, root / "stats.sqlite", clock=lambda: clock)
        body = dict(consumer="comparison-stats", codes=[s["key"] for s in stocks], reference=stocks[0]["key"],
                    period="day", adjust="qfq", metric="amplitude", amplitudeAlgorithm="mean", comparisonMode="relative",
                    timeline=[day + " 15:00" for day in days[-60:]], windows=[1, 5, 20])
        stages = {}
        try:
            with patch("comparison_stats.DISTRIBUTION_WORKERS", workers), \
                    patch.dict("sys.modules", {"tushare": sdk}), \
                    patch.dict("os.environ", {"TUSHARE_TOKEN": "benchmark-placeholder"}):
                for stage, changes in (("firstBackfill", {}), ("completeFactors", {"refresh": True}),
                                       ("thresholdReuse", {"thresholds": dict(greater=5, less=5)})):
                    before = len(calls)
                    started = time.perf_counter()
                    job = manager.start({**body, **changes})
                    while job["status"] in ("queued", "running"):
                        time.sleep(.002)
                        job = manager.status(job["id"])
                    if job["status"] != "complete":
                        raise RuntimeError(job)
                    result = manager.query(dict(consumer="comparison-stats", version=job["id"]))
                    elapsed = time.perf_counter() - started
                    result.pop("version")
                    digest = hashlib.sha256(json.dumps(result, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
                    stages[stage] = dict(seconds=elapsed, factorCalls=len(calls) - before,
                        checksum=digest, **manager.comparison_stats.timings[job["id"]])
        finally:
            manager.close()
        return dict(workers=workers, stages=stages, networkPeak=peak,
                    minStartGap=min((b - a for a, b in zip(calls, calls[1:])), default=None),
                    retainedBytes=manager.comparison_stats.input_cache.bytes)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, default=16)
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--latency", type=float, default=1.)
    parser.add_argument("--output", type=Path, default=ROOT / ".cache/comparison-distribution-benchmark.json")
    args = parser.parse_args()
    if not 1 <= args.count <= 2000 or args.runs < 1 or args.latency < 0:
        parser.error("Use positive count/runs and nonnegative latency.")
    rows = []
    for repeat in range(args.runs):
        # Rotate the execution order to avoid always timing four loaders last.
        order = [1, 2, 4, 8]
        order = order[repeat % 4:] + order[:repeat % 4]
        for workers in order:
            row = run(workers, args.count, args.latency)
            row["run"] = repeat + 1
            rows.append(row)
            print(json.dumps(row), flush=True)
    stages = ("firstBackfill", "completeFactors", "thresholdReuse")
    for stage in stages:
        if len({row["stages"][stage]["checksum"] for row in rows}) != 1:
            raise RuntimeError(f"Results differed for {stage}")
    for row in rows:
        if (row["networkPeak"] > 4 or row["retainedBytes"] > 128 * 1024 * 1024
                or row["stages"]["firstBackfill"]["factorCalls"] != args.count
                or row["stages"]["completeFactors"]["factorCalls"] != 0
                or row["stages"]["thresholdReuse"]["factorCalls"] != 0
                or row["stages"]["thresholdReuse"]["cached"] != args.count):
            raise RuntimeError("Concurrency, cache reuse or memory budget validation failed.")
    summary = {str(workers): {stage: statistics.median(row["stages"][stage]["seconds"]
        for row in rows if row["workers"] == workers) for stage in stages} for workers in (1, 2, 4, 8)}
    report = dict(kind="synthetic-local-prices-and-simulated-factor-api", count=args.count, runs=args.runs,
                  simulatedLatencySeconds=args.latency, networkConcurrency=4, networkStartInterval=.35,
                  summary=summary, measurements=rows)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(summary, indent=2), flush=True)


if __name__ == "__main__":
    main()
