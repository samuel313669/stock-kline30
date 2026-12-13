"""Compare a neighboring-date request with and without completed idle prewarming."""
import argparse
import datetime as dt
import hashlib
import json
from pathlib import Path
import statistics
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from market_data import MarketData, TZ
from quote_analysis import QuoteAnalysis
from quotes import Quotes, fingerprint


def digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def measure(analysis, payload):
    started = time.perf_counter()
    job = analysis.start(payload)
    if not analysis.jobs[job["id"]]["done"].wait(300):
        analysis.cancel(job["id"])
        raise TimeoutError("Neighbor analysis did not finish")
    rows = []
    while True:
        value = analysis.results(job["id"], len(rows), limit=1000)
        if value["status"] != "complete":
            raise RuntimeError(value)
        rows.extend(value["rows"])
        if len(rows) == value["total"]:
            break
    elapsed = time.perf_counter() - started
    return {"seconds": elapsed, "cached": value["cached"], "rows": len(rows), "digest": digest(rows),
            "inputCache": analysis.memory.info()}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, default=5580)
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--workers", type=int, default=12)
    parser.add_argument("--factor-input", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if not 1 <= args.count <= 6000 or args.runs < 1 or not 1 <= args.workers <= 64:
        parser.error("count must be 1-6000, runs positive and workers 1-64")
    provider = MarketData()
    provider.stock = provider.factors = lambda *a, **k: (_ for _ in ()).throw(AssertionError("benchmark must stay local"))
    factor_path = None
    if args.factor_input:
        directory = args.factor_input.resolve()
        if not (directory / "factors").is_dir():
            parser.error("factor-input must contain a factors directory")
        provider.cache_dir = directory / "factors"
        factor_path = directory / "indicator-stats.sqlite"
    stocks = provider.catalog()["stocks"][:args.count]
    codes = [{"key": stock["key"]} for stock in stocks]
    clock = dt.datetime.now(TZ)
    calendar = Quotes(provider, factor_path=factor_path, clock=lambda: clock).calendar()
    if len(calendar["dates"]) < 2:
        raise RuntimeError("Need two local closed trading dates")
    target, current = calendar["dates"][-2:]
    paths = [provider.home / "vipdoc" / stock["exchange"] / directory / (stock["exchange"] + stock["code"][:6] + suffix)
             for stock in stocks for directory, suffix in (("lday", ".day"), ("fzline", ".lc5"))]
    version = digest([fingerprint(path) for path in paths])
    samples = {"onDemand": [], "prewarmed": []}
    expected = {}
    for run in range(args.runs):
        order = list(samples)
        if run % 2:
            order.reverse()
        for name in order:
            quotes = Quotes(provider, factor_path=factor_path, clock=lambda: clock)
            analysis = QuoteAnalysis(quotes, max_workers=args.workers)
            try:
                factor_version = analysis._factor_version()
                payload = {"codes": codes, "asOf": clock.isoformat(), "adjust": "qfq", "metricIds": ["macd"]}
                prime = measure(analysis, {**payload, "date": current})
                expected.setdefault("current", prime["digest"])
                assert prime["digest"] == expected["current"]
                warm = measure(analysis, {**payload, "date": target, "background": True}) if name == "prewarmed" else None
                foreground = measure(analysis, {**payload, "date": target})
                expected.setdefault("target", foreground["digest"])
                assert foreground["digest"] == expected["target"]
                if warm:
                    assert warm["digest"] == foreground["digest"]
                    assert foreground["cached"] == len(codes)
                if factor_version != analysis._factor_version():
                    raise RuntimeError("Factor inputs changed during the benchmark")
                sample = {"run": run + 1, "prime": prime, "background": warm, "foreground": foreground}
                samples[name].append(sample)
                print(json.dumps({"variant": name, **sample}), flush=True)
            finally:
                analysis.close()
    if version != digest([fingerprint(path) for path in paths]):
        raise RuntimeError("Price inputs changed during the benchmark")
    medians = {name: statistics.median(sample["foreground"]["seconds"] for sample in values) for name, values in samples.items()}
    report = {"count": len(codes), "runs": args.runs, "workers": args.workers,
              "current": current, "target": target, "asOf": clock.isoformat(), "priceVersion": version,
              "samples": samples, "foregroundMedianSeconds": medians,
              "backgroundMedianSeconds": statistics.median(sample["background"]["seconds"] for sample in samples["prewarmed"]),
              "foregroundImprovementPct": (1 - medians["prewarmed"] / medians["onDemand"]) * 100}
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: value for key, value in report.items() if key != "samples"}, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
