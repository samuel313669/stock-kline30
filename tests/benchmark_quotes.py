"""Read-only, same-input date-switch benchmark. Never fetches prices or factors."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import hashlib
import importlib.util
import json
from pathlib import Path
import statistics
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from market_data import MarketData, TZ
from quotes import Quotes, fingerprint
from quote_analysis import QuoteAnalysis


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def snapshot(quotes, analysis, codes, date, adjust, parallel):
    started = time.perf_counter()
    cutoff = quotes.calendar()["asOf"]
    payload = {"codes": codes, "date": date, "asOf": cutoff, "adjust": adjust, "metricIds": ["macd"]}
    batches = [codes[i:i + 300] for i in range(0, len(codes), 300)]

    def load_quotes():
        begin = time.perf_counter()
        with ThreadPoolExecutor(max_workers=2) as executor:
            responses = list(executor.map(lambda batch: quotes.query({**payload, "codes": batch}), batches))
        return time.perf_counter() - begin, [row for response in responses for row in response["rows"]]

    def load_analysis():
        begin = time.perf_counter()
        job = analysis.start(payload)
        rows = []
        while True:
            result = analysis.results(job["id"], len(rows))
            rows.extend(result["rows"])
            if result["status"] in ("failed", "cancelled"):
                raise RuntimeError(result)
            if result["status"] == "complete" and len(rows) == len(codes):
                break
            if len(rows) >= result["completed"]:
                time.sleep(.01)
        return time.perf_counter() - begin, rows, result

    if parallel:
        with ThreadPoolExecutor(max_workers=2) as executor:
            quote_future, analysis_future = executor.submit(load_quotes), executor.submit(load_analysis)
            quote_seconds, quote_rows = quote_future.result()
            analysis_seconds, rows, job = analysis_future.result()
    else:
        quote_seconds, quote_rows = load_quotes()
        analysis_seconds, rows, job = load_analysis()
    return {"overallSeconds": time.perf_counter() - started, "quotesSeconds": quote_seconds,
            "analysisSeconds": analysis_seconds, "cached": job["cached"], "rows": len(rows),
            "window3Valid": sum(bool(row.get("windows", {}).get("3")) for row in rows),
            "digest": digest([quote_rows, rows])}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, default=5580)
    parser.add_argument("--adjust", choices=("none", "qfq", "hfq"), default="qfq")
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--baseline", type=Path, help="Saved pre-change quote_analysis.py; uses the old sequential frontend schedule")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.runs < 1 or args.count < 1:
        parser.error("count and runs must be positive")
    provider = MarketData()
    provider.factors = provider.stock = lambda *a, **k: (_ for _ in ()).throw(AssertionError("benchmark must remain local and read-only"))
    stocks = provider.catalog()["stocks"][:args.count]
    codes = [{"key": stock["key"]} for stock in stocks]
    clock = dt.datetime.now(TZ)
    calendar = Quotes(provider, clock=lambda: clock).calendar()
    if len(calendar["dates"]) < 2:
        raise RuntimeError("相邻日期基准至少需要两个本地交易日")
    dates = calendar["dates"][-2:]
    versions = {"optimized": (QuoteAnalysis, True)}
    if args.baseline:
        spec = importlib.util.spec_from_file_location("baseline_quote_analysis", args.baseline.resolve())
        baseline = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(baseline)
        versions = {"baseline": (baseline.QuoteAnalysis, False), **versions}
    paths = [provider.home / "vipdoc" / stock["exchange"] / directory / (stock["exchange"] + stock["code"][:6] + suffix)
             for stock in stocks for directory, suffix in (("lday", ".day"), ("fzline", ".lc5"))]
    price_version = digest([fingerprint(path) for path in paths])
    report = {"count": len(codes), "adjust": args.adjust, "runs": args.runs, "dates": dates,
              "asOf": clock.isoformat(), "priceVersion": price_version, "samples": {name: [] for name in versions}}
    expected = {}
    for repeat in range(args.runs):
        # Alternate order to reduce filesystem-warming and background-load bias.
        for name in list(versions)[::1 if repeat % 2 == 0 else -1]:
            cls, parallel = versions[name]
            quotes = Quotes(provider, clock=lambda: clock)
            analysis = cls(quotes)
            try:
                factor_version = analysis._factor_version()
                sample = {}
                for phase, date in (("cold", dates[0]), ("adjacent", dates[1]), ("hot", dates[1])):
                    value = snapshot(quotes, analysis, codes, date, args.adjust, parallel)
                    expected.setdefault(phase, value["digest"])
                    if expected[phase] != value["digest"]:
                        raise AssertionError(f"Result mismatch: {name}, run {repeat + 1}, {phase}")
                    sample[phase] = value
                    print(json.dumps({"version": name, "run": repeat + 1, "phase": phase, **value}), flush=True)
                if factor_version != analysis._factor_version():
                    raise RuntimeError("因子缓存在基准过程中发生变化，请重跑")
                report["samples"][name].append(sample)
            finally:
                analysis.close()
    if price_version != digest([fingerprint(path) for path in paths]):
        raise RuntimeError("行情文件在基准过程中发生变化，请重跑")
    report["medians"] = {name: {phase: {metric: round(statistics.median(sample[phase][metric] for sample in samples), 4)
                             for metric in ("overallSeconds", "quotesSeconds", "analysisSeconds")}
                          for phase in ("cold", "adjacent", "hot")} for name, samples in report["samples"].items()}
    if args.baseline:
        report["overallImprovementPct"] = {
            phase: round((1 - statistics.median(sample[phase]["overallSeconds"] for sample in report["samples"]["optimized"]) /
                          statistics.median(sample[phase]["overallSeconds"] for sample in report["samples"]["baseline"])) * 100, 2)
            for phase in ("cold", "adjacent", "hot")}
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: value for key, value in report.items() if key != "samples"}, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
