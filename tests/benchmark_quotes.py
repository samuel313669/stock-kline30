"""Read-only local quote/analysis benchmark; no factor updates or synthetic jobs."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import sys
import time

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from market_data import MarketData
from quotes import Quotes
from quote_analysis import QuoteAnalysis


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--count", type=int, default=5580)
    parser.add_argument("--adjust", choices=("none", "qfq", "hfq"), default="qfq")
    args = parser.parse_args()
    provider = MarketData()
    provider.factors = lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("benchmark must not fetch factors"))
    quotes = Quotes(provider)
    analysis = QuoteAnalysis(quotes)
    codes = [{"key": stock["key"]} for stock in provider.catalog()["stocks"][:args.count]]
    cutoff = quotes.calendar()["asOf"]
    results = {"count": len(codes), "asOf": cutoff, "adjust": args.adjust}
    for mode in ("cold", "hot"):
        started = time.monotonic()
        batches = [codes[i:i + 300] for i in range(0, len(codes), 300)]
        with ThreadPoolExecutor(max_workers=2) as executor:
            snapshots = list(executor.map(lambda batch: quotes.query({"codes": batch, "asOf": cutoff}), batches))
        results[mode + "QuotesSeconds"] = round(time.monotonic() - started, 3)
        started = time.monotonic()
        job = analysis.start({"codes": codes, "asOf": cutoff, "metricIds": ["macd"], "adjust": args.adjust})
        last = -1
        while job["status"] in ("queued", "running"):
            time.sleep(.25)
            job = analysis.status(job["id"])
            progress = job["completed"] // 500
            if progress != last:
                print(json.dumps({"mode": mode, "progress": job["completed"], "total": job["total"], "elapsed": round(time.monotonic() - started, 2)}), flush=True)
                last = progress
        results[mode + "AnalysisSeconds"] = round(time.monotonic() - started, 3)
        results[mode + "Job"] = job
        # Read complete-list results in the same batches as the UI.
        rows = []
        for offset in range(0, len(codes), 300):
            rows.extend(analysis.results(job["id"], offset)["rows"])
        results[mode + "Rows"] = len(rows)
        results[mode + "Window3Valid"] = sum(bool(row.get("windows", {}).get("3")) for row in rows)
    job = analysis.start({"codes": codes, "metricIds": ["macd"], "adjust": args.adjust})
    deadline = time.monotonic() + 8
    while job["completed"] == 0 and job["status"] in ("queued", "running") and time.monotonic() < deadline:
        time.sleep(.01)
        job = analysis.status(job["id"])
    started = time.monotonic()
    analysis.cancel(job["id"])
    results["cancelMilliseconds"] = round((time.monotonic() - started) * 1000, 3)
    results["cancelAfterRows"] = job["completed"]
    while analysis.jobs[job["id"]]["process"] is not None and time.monotonic() - started < 5:
        time.sleep(.01)
    results["cancelWorkerStopSeconds"] = round(time.monotonic() - started, 3)
    analysis.close()
    print(json.dumps(results, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
