"""Read-only, same-input date-switch benchmark. Never fetches prices or factors."""
import argparse
import ctypes
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import datetime as dt
import hashlib
import importlib.util
import json
from pathlib import Path
import statistics
import shutil
import sqlite3
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'backend'))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from market_data import MarketData, TZ
from quotes import Quotes, fingerprint
from quote_analysis import QuoteAnalysis


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def process_memory():
    """Current Python working set; excludes short-lived calculation workers."""
    if sys.platform == "win32":
        class Counters(ctypes.Structure):
            _fields_ = [("cb", ctypes.c_ulong), ("faults", ctypes.c_ulong),
                        *[(name, ctypes.c_size_t) for name in ("peak", "working", "pool_peak", "pool", "nonpaged_peak", "nonpaged", "pagefile", "pagefile_peak")]]
        counters = Counters()
        counters.cb = ctypes.sizeof(counters)
        handle = ctypes.windll.kernel32.GetCurrentProcess
        handle.restype = ctypes.c_void_p
        query = ctypes.windll.psapi.GetProcessMemoryInfo
        query.argtypes = [ctypes.c_void_p, ctypes.POINTER(Counters), ctypes.c_ulong]
        if query(handle(), ctypes.byref(counters), counters.cb):
            return {"workingSetBytes": counters.working, "peakWorkingSetBytes": counters.peak}
    return {}


def snapshot(quotes, analysis, codes, date, adjust, parallel, analysis_only=False, metric_ids=None, parameters=None, result_limit=300):
    started = time.perf_counter()
    cpu_started = time.process_time()
    cutoff = quotes.calendar()["asOf"]
    payload = {"codes": codes, "date": date, "asOf": cutoff, "adjust": adjust, "metricIds": metric_ids or ["macd"],
               "parameters": parameters or {}}
    batches = [codes[i:i + 300] for i in range(0, len(codes), 300)]

    def load_quotes():
        begin = time.perf_counter()
        with ThreadPoolExecutor(max_workers=2) as executor:
            responses = list(executor.map(lambda batch: quotes.query({**payload, "codes": batch}), batches))
        return time.perf_counter() - begin, [row for response in responses for row in response["rows"]]

    def load_analysis():
        begin = time.perf_counter()
        job = analysis.start(payload)
        rows, polls, pages = [], 0, 0
        while True:
            result = analysis.results(job["id"], len(rows), limit=result_limit)
            polls += 1
            pages += bool(result["rows"])
            rows.extend(result["rows"])
            if result["status"] in ("failed", "cancelled"):
                raise RuntimeError(result)
            if result["status"] == "complete" and len(rows) == len(codes):
                break
            if len(rows) >= result["completed"]:
                time.sleep(.01)
        return time.perf_counter() - begin, rows, result, polls, pages

    if analysis_only:
        quote_seconds, quote_rows = 0, []
        analysis_seconds, rows, job, polls, pages = load_analysis()
    elif parallel:
        with ThreadPoolExecutor(max_workers=2) as executor:
            quote_future, analysis_future = executor.submit(load_quotes), executor.submit(load_analysis)
            quote_seconds, quote_rows = quote_future.result()
            analysis_seconds, rows, job, polls, pages = analysis_future.result()
    else:
        quote_seconds, quote_rows = load_quotes()
        analysis_seconds, rows, job, polls, pages = load_analysis()
    elapsed, cpu_seconds = time.perf_counter() - started, time.process_time() - cpu_started
    return {"overallSeconds": elapsed, "quotesSeconds": quote_seconds,
            "analysisSeconds": analysis_seconds, "cached": job["cached"], "rows": len(rows),
            "resultLimit": result_limit, "progressPolls": polls, "pagesWithRows": pages,
            "window3Valid": sum(bool(row.get("windows", {}).get("3")) for row in rows),
            "digest": digest([quote_rows, rows]), "processMemory": process_memory(),
            "pythonCpuSeconds": cpu_seconds,
            "inputCache": analysis.memory.info() if hasattr(analysis, "memory") else None}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, default=5580)
    parser.add_argument("--adjust", choices=("none", "qfq", "hfq"), default="qfq")
    parser.add_argument("--runs", type=int, default=3)
    parser.add_argument("--baseline", type=Path, help="Saved pre-change quote_analysis.py; uses the old sequential frontend schedule")
    parser.add_argument("--baseline-quotes", type=Path, help="Saved pre-change quotes.py; compares parallel scheduling with unchanged analysis")
    parser.add_argument("--baseline-parallel", action="store_true", help="Use parallel quotes/analysis for an already-parallel baseline")
    parser.add_argument("--workers", type=int, help="Override optimized analysis workers (1-64)")
    parser.add_argument("--worker-counts", type=int, nargs="+", help="Compare worker limits in one run, e.g. 12 16 24; rotates execution order")
    parser.add_argument("--metric-ids", default="macd", help="Comma-separated analysis metrics, defaults to macd")
    parser.add_argument("--switch-metrics", help="Also measure different comma-separated metrics on the first date; use these on subsequent phases")
    parser.add_argument("--switch-price-source", choices=("open", "close"), help="Also measure changing the price source after the hot phase")
    parser.add_argument("--require-anchor", action="store_true", help="Benchmark qfq stocks with cached anchors on both dates; selection is outside timing")
    parser.add_argument("--include-latest", action="store_true", help="Also measure first and repeated latest-date discovery after the historical phases")
    parser.add_argument("--result-limit", type=int, default=300, help="Optimized result page size (1-1000); a saved baseline keeps 300")
    parser.add_argument("--snapshot-factors", type=Path, help="Copy local factor JSON and SQLite into a new directory for a fixed-input run")
    parser.add_argument("--factor-input", type=Path, help="Reuse an existing snapshot-factors directory")
    parser.add_argument("--analysis-only", action="store_true", help="Measure analysis without concurrent base quote loading")
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.runs < 1 or args.count < 1:
        parser.error("count and runs must be positive")
    if not 1 <= args.result_limit <= 1000:
        parser.error("result-limit must be between 1 and 1000")
    if args.require_anchor and args.adjust != "qfq":
        parser.error("require-anchor is only valid with qfq")
    if args.workers is not None and not 1 <= args.workers <= 64:
        parser.error("workers must be between 1 and 64")
    if args.worker_counts:
        if any(not 1 <= count <= 64 for count in args.worker_counts) or len(set(args.worker_counts)) != len(args.worker_counts):
            parser.error("worker-counts must contain distinct integers between 1 and 64")
        if args.workers is not None or args.baseline or args.baseline_quotes or args.baseline_parallel:
            parser.error("worker-counts cannot be combined with workers or baseline options")
    metric_ids = list(dict.fromkeys(part.strip() for part in args.metric_ids.split(",") if part.strip()))
    if not metric_ids:
        parser.error("metric-ids must contain at least one metric")
    switched_ids = list(dict.fromkeys(part.strip() for part in (args.switch_metrics or "").split(",") if part.strip()))
    if args.switch_metrics is not None and not switched_ids:
        parser.error("switch-metrics must contain at least one metric")
    if args.snapshot_factors and args.factor_input:
        parser.error("snapshot-factors and factor-input are mutually exclusive")
    provider = MarketData()
    provider.factors = provider.stock = lambda *a, **k: (_ for _ in ()).throw(AssertionError("benchmark must remain local and read-only"))
    factor_path = None
    if args.snapshot_factors:
        snapshot_dir = args.snapshot_factors.resolve()
        source_directory = provider.cache_dir.resolve()
        if snapshot_dir == source_directory or source_directory in snapshot_dir.parents:
            parser.error("snapshot-factors must be outside the source factor directory")
        if snapshot_dir.exists():
            parser.error("snapshot-factors must name a new directory")
        snapshot_dir.mkdir(parents=True)
        if source_directory.is_dir():
            shutil.copytree(source_directory, snapshot_dir / "factors")
        else:
            (snapshot_dir / "factors").mkdir()
        original_path = Quotes(provider).factor_path
        factor_path = snapshot_dir / "indicator-stats.sqlite"
        if original_path.is_file():
            with closing(sqlite3.connect(original_path.resolve().as_uri() + "?mode=ro", uri=True)) as source, \
                    closing(sqlite3.connect(factor_path)) as target:
                source.backup(target)
                target.execute("PRAGMA journal_mode=DELETE")
        provider.cache_dir = snapshot_dir / "factors"
    elif args.factor_input:
        snapshot_dir = args.factor_input.resolve()
        if not (snapshot_dir / "factors").is_dir():
            parser.error("factor-input must contain a factors directory")
        provider.cache_dir = snapshot_dir / "factors"
        factor_path = snapshot_dir / "indicator-stats.sqlite"
    stocks = provider.catalog()["stocks"]
    clock = dt.datetime.now(TZ)
    calendar = Quotes(provider, factor_path=factor_path, clock=lambda: clock).calendar()
    if len(calendar["dates"]) < 2:
        raise RuntimeError("相邻日期基准至少需要两个本地交易日")
    dates = calendar["dates"][-2:]
    if args.require_anchor:
        selector = Quotes(provider, factor_path=factor_path, clock=lambda: clock)
        anchors = selector._factors({stock["code"]: set(dates) for stock in stocks})
        stocks = [stock for stock in stocks if all((stock["code"], date) in anchors for date in dates)]
        del selector, anchors
    stocks = stocks[:args.count]
    if not stocks:
        raise RuntimeError("没有符合条件的本地股票")
    codes = [{"key": stock["key"]} for stock in stocks]
    phases = [("cold", dates[0], metric_ids, {})]
    if switched_ids:
        phases.append(("switchMetrics", dates[0], switched_ids, {}))
    subsequent_ids = switched_ids or metric_ids
    phases.extend((phase, dates[1], subsequent_ids, {}) for phase in ("adjacent", "hot"))
    if args.switch_price_source:
        phases.append(("switchParameters", dates[1], subsequent_ids,
                       {"priceSources": {"default": args.switch_price_source, "overrides": {}}}))
    if args.include_latest:
        phases.extend((phase, "latest", subsequent_ids, {}) for phase in ("firstLatest", "hotLatest"))
    phase_names = [phase[0] for phase in phases]
    versions = {"optimized": (Quotes, QuoteAnalysis, True)}
    worker_limits = {}
    if args.worker_counts:
        versions = {f"workers-{count}": (Quotes, QuoteAnalysis, True) for count in args.worker_counts}
        worker_limits = dict(zip(versions, args.worker_counts))
    if args.baseline or args.baseline_quotes:
        quote_cls, analysis_cls = Quotes, QuoteAnalysis
        if args.baseline_quotes:
            spec = importlib.util.spec_from_file_location("baseline_quotes", args.baseline_quotes.resolve())
            baseline_quotes = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(baseline_quotes)
            quote_cls = baseline_quotes.Quotes
        if args.baseline:
            spec = importlib.util.spec_from_file_location("baseline_quote_analysis", args.baseline.resolve())
            baseline = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(baseline)
            analysis_cls = baseline.QuoteAnalysis
        versions = {"baseline": (quote_cls, analysis_cls, args.baseline_parallel or not args.baseline), **versions}
    paths = [provider.home / "vipdoc" / stock["exchange"] / directory / (stock["exchange"] + stock["code"][:6] + suffix)
             for stock in stocks for directory, suffix in (("lday", ".day"), ("fzline", ".lc5"))]
    price_version = digest([fingerprint(path) for path in paths])
    report = {"count": len(codes), "adjust": args.adjust, "runs": args.runs, "dates": dates,
              "asOf": clock.isoformat(), "priceVersion": price_version,
              "factorSnapshot": str((args.snapshot_factors or args.factor_input).resolve()) if args.snapshot_factors or args.factor_input else None,
              "analysisOnly": args.analysis_only, "metricIds": metric_ids, "requireAnchor": args.require_anchor,
              "codesDigest": digest(codes),
              "phases": [{"name": phase, "date": date, "metricIds": selected, "parameters": parameters}
                         for phase, date, selected, parameters in phases],
              "workers": {}, "samples": {name: [] for name in versions}}
    expected = {}
    for repeat in range(args.runs):
        # Rotate sweeps so each limit occupies every position over a full cycle.
        order = list(versions)
        if worker_limits:
            position = repeat % len(order)
            order = order[position:] + order[:position]
        elif repeat % 2:
            order.reverse()
        for name in order:
            quote_cls, cls, parallel = versions[name]
            quotes = quote_cls(provider, factor_path=factor_path, clock=lambda: clock)
            override_workers = args.workers is not None and (name == "optimized" or not args.baseline)
            limit = worker_limits.get(name, args.workers if override_workers else None)
            analysis = cls(quotes, max_workers=limit) if limit is not None else cls(quotes)
            try:
                report["workers"][name] = getattr(analysis, "max_workers", 1)
                factor_version = analysis._factor_version()
                sample = {}
                for phase, date, selected, parameters in phases:
                    value = snapshot(quotes, analysis, codes, date, args.adjust, parallel, args.analysis_only, selected, parameters,
                                     300 if name == "baseline" else args.result_limit)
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
                          for phase in phase_names} for name, samples in report["samples"].items()}
    if "baseline" in versions:
        report["overallImprovementPct"] = {
            phase: round((1 - statistics.median(sample[phase]["overallSeconds"] for sample in report["samples"]["optimized"]) /
                          statistics.median(sample[phase]["overallSeconds"] for sample in report["samples"]["baseline"])) * 100, 2)
            for phase in phase_names}
    if worker_limits:
        reference = next(iter(worker_limits))
        report["workerImprovementPct"] = {name: {
            phase: round((1 - report["medians"][name][phase]["analysisSeconds"] /
                          report["medians"][reference][phase]["analysisSeconds"]) * 100, 2)
            for phase in phase_names} for name in worker_limits}
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({key: value for key, value in report.items() if key != "samples"}, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
