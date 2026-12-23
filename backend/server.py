"""Local-only HTTP app; Tushare credentials stay in the Python process."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import socket
import sys
import time
import uuid

_BACKEND_DIR = str(Path(__file__).resolve().parent)
if _BACKEND_DIR not in sys.path:
    sys.path.insert(0, _BACKEND_DIR)

from runtime_support import configure_logging, request_context
from csv_exports import export_csv
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from paths import CACHE_DIR, FRONTEND_DIR
from market_data import DataError, MarketData, now
from market_stats import MarketStats, StatsNotReady
from board_indices import BoardIndices
from period_stats import PeriodStats
from period_metrics import difference, INDEX_FIELDS
from segment_search import SegmentSearch
from strategy_context import load_strategy_context
from strategy_signals import StrategySignals
from ma_bull_stats import MaBullStats
from indicator_stats import IndicatorStats
from stock_comparison import StockComparison
from stock_events import StockEvents
from cycle_periods import chart as cycle_chart
from quotes import Quotes
from quote_analysis import QuoteAnalysis


class LocalHTTPServer(ThreadingHTTPServer):
    # Windows SO_REUSEADDR can let an unrelated server receive our requests.
    allow_reuse_address = os.name != "nt"

    def server_bind(self):
        if os.name == "nt":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()

STATIC = {"/exports.js": ("exports.js", "text/javascript"),
          "/quote-analysis-core.js": ("quote-analysis-core.js", "text/javascript"),
          "/quotes.js": ("quotes.js", "text/javascript"),
          "/custom-time-markers.js": ("custom-time-markers.js", "text/javascript"),
          "/list-breadth.js": ("list-breadth.js", "text/javascript"),
          "/industry-breadth.js": ("industry-breadth.js", "text/javascript"),
          "/stock-event-markers.js": ("stock-event-markers.js", "text/javascript"),
          "/stock-comparison.js": ("stock-comparison.js", "text/javascript"),
          "/comparison-baseline-stats.js": ("comparison-baseline-stats.js", "text/javascript"),
          "/comparison-stats.js": ("comparison-stats.js", "text/javascript"),
          "/comparison-filter.js": ("comparison-filter.js", "text/javascript"),
          "/indicator-stats-core.js": ("indicator-stats-core.js", "text/javascript"),
          "/indicator-statistics.js": ("indicator-statistics.js", "text/javascript"),
          "/ma-bull-stats.js": ("ma-bull-stats.js", "text/javascript"),
          "/chart-statistics-markers.js": ("chart-statistics-markers.js", "text/javascript"),
          "/trading-engine.js": ("trading-engine.js", "text/javascript"),
          "/trading-chart-review.js": ("trading-chart-review.js", "text/javascript"),
          "/strategy-signals.js": ("strategy-signals.js", "text/javascript"),
          "/trading-system.js": ("trading-system.js", "text/javascript"),
          "/trading-worker.js": ("trading-worker.js", "text/javascript"),
          "/research-tools.js": ("research-tools.js", "text/javascript"),
          "/research-basket.js": ("research-basket.js", "text/javascript"),
          "/request-client.js": ("request-client.js", "text/javascript"),
          "/search-utils.js": ("search-utils.js", "text/javascript"),
          "/global-stock-search.js": ("global-stock-search.js", "text/javascript"),
          "/stock-search-window.js": ("stock-search-window.js", "text/javascript"),
          "/data-status.js": ("data-status.js", "text/javascript"),
          "/": ("index.html", "text/html"), "/index.html": ("index.html", "text/html"),
          "/app.js": ("app.js", "text/javascript"), "/market-stats.js": ("market-stats.js", "text/javascript"),
          "/period-comparison.js": ("period-comparison.js", "text/javascript"),
          "/period-stats.js": ("period-stats.js", "text/javascript"),
          "/daily-returns.js": ("daily-returns.js", "text/javascript"),
          "/chart-markers.js": ("chart-markers.js", "text/javascript"),
          "/chart-indicators.js": ("chart-indicators.js", "text/javascript"),
          "/indicator-parameters.js": ("indicator-parameters.js", "text/javascript"),
          "/indicator-parameter-editor.js": ("indicator-parameter-editor.js", "text/javascript"),
          "/chart-costs.js": ("chart-costs.js", "text/javascript"),
          "/segment-search.js": ("segment-search.js", "text/javascript"),
          "/styles.css": ("styles.css", "text/css")}


def make_handler(provider, statistics=None, periods=None, indicators=None, stock_events=None):
    statistics = statistics or MarketStats(provider)
    periods = periods or PeriodStats(provider, statistics)
    indicators = indicators or IndicatorStats(provider, clock=statistics.clock)
    boards = BoardIndices(provider.home, clock=statistics.clock, industry=getattr(indicators, "industry_indices", None),
                          provider=provider, bank_resonance=getattr(indicators, "bank_resonance", None))
    if hasattr(indicators, "boards"):
        indicators.boards = boards
    if hasattr(indicators, "comparison_stats"):
        indicators.comparison_stats.manager.boards = boards
    factor_path = getattr(indicators, "path", None)
    quotes = Quotes(provider, boards, factor_path=factor_path if isinstance(factor_path, (str, os.PathLike)) else None,
                    clock=statistics.clock)
    quote_analysis = QuoteAnalysis(quotes)
    search = SegmentSearch(boards, statistics)
    stock_comparison = StockComparison(provider, clock=statistics.clock, boards=boards)
    stock_events = stock_events or StockEvents(provider, clock=statistics.clock)
    strategy_signals = StrategySignals(provider, quotes, clock=statistics.clock)
    ma_bull_stats = MaBullStats(provider, quotes, clock=statistics.clock)
    logger = configure_logging(CACHE_DIR)
    def cycle_request(key, query, adjustment):
        if int(query.get("year", [str(statistics.clock().year)])[0]) != statistics.clock().year:
            raise DataError("涨跌段仅提供当前已加载行情，请选择今年。")
        descriptor = {"reference": query.get("reference", [key])[0],
                      "basePeriod": query.get("basePeriod", ["day"])[0],
                      "basis": query.get("basis", ["close"])[0],
                      "adjust": query.get("referenceAdjust", [adjustment])[0],
                      "signature": query.get("cycleSignature", [None])[0]}
        descriptor["baselineDate"] = query.get("baselineDate", [None])[0]
        return cycle_chart(provider, key, adjustment, descriptor, boards=boards, clock=statistics.clock(),
                           refresh=query.get("refresh") == ["1"])
    def compare_payload(payload):
        with statistics.read_snapshot():
            result = statistics.compare(payload)
            if payload.get("includePeriodStats") is True:
                if payload.get("boardId"):
                    try:
                        board, rows = boards.daily(payload["boardId"])
                        if payload.get("boardSignature") is not None and payload["boardSignature"] != board["dailySignature"]:
                            raise StatsNotReady("参考指数日线已更新，请重新比较后导出。")
                        result["referenceIndex"] = board
                        for key in ("a", "b"):
                            result[key]["indexStats"] = boards.range_metrics(rows, statistics.snapshot["dates"], result[key]["start"], result[key]["end"])
                        result["indexDifference"] = difference(result["a"]["indexStats"], result["b"]["indexStats"], INDEX_FIELDS)
                    except StatsNotReady:
                        raise
                    except DataError as exc:
                        result["indexError"] = str(exc)
                try:
                    result["periodStats"] = periods.compare({**payload, "version": result["version"]})
                    result["periodStatus"] = "complete"
                except StatsNotReady:
                    if payload.get("periodVersion"):
                        raise
                    result["periodStatus"] = "pending"
            return result
    class Handler(BaseHTTPRequestHandler):
        def handle_one_request(self):
            self.request_id = uuid.uuid4().hex
            request_context.request_id = self.request_id
            self.response_status = None
            started = time.monotonic()
            try:
                super().handle_one_request()
            finally:
                raw_path = getattr(self, "path", "")
                try:
                    log_path = urlparse(raw_path).path
                except ValueError:
                    log_path = str(raw_path)
                logger.info("request id=%s method=%s path=%s status=%s elapsed_ms=%.1f",
                            self.request_id, getattr(self, "command", "?"), log_path,
                            self.response_status, (time.monotonic() - started) * 1000)
                del request_context.request_id

        def local_request(self):
            host = self.headers.get("Host", "").split(":")[0]
            origin = self.headers.get("Origin")
            allowed = origin in (None, "null") or origin == f"http://{self.headers.get('Host')}"
            if host not in {"127.0.0.1", "localhost"} or not allowed:
                self.json(403, {"error": "仅允许本机页面访问。"})
                return False
            return True

        def send_body(self, status, body, mime="application/json"):
            self.response_status = status
            self.send_response(status)
            self.send_header("X-Request-ID", self.request_id)
            self.send_header("Content-Type", mime + "; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            # Direct file:// opening is supported via the loopback API.
            origin = self.headers.get("Origin")
            if origin == "null":
                self.send_header("Access-Control-Allow-Origin", "null")
                self.send_header("Vary", "Origin")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

        def json(self, status, payload):
            self.send_body(status, json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8"))

        def do_OPTIONS(self):
            if self.local_request():
                self.send_body(204, b"")

        def do_POST(self):
            if not self.local_request():
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 300000 or self.headers.get("Content-Type", "").split(";")[0] != "application/json":
                    raise DataError("请提交不超过300KB的 JSON 查询。")
                payload = json.loads(self.rfile.read(length))
                if not isinstance(payload, dict):
                    raise DataError("请求必须为 JSON 对象。")
                path = urlparse(self.path).path
                if path == "/api/quotes/query":
                    with quote_analysis.foreground():
                        self.json(200, quotes.query(payload))
                elif path == "/api/quotes/patterns":
                    self.json(200, quotes.patterns(payload))
                elif path == "/api/quotes/analysis/jobs":
                    self.json(202, quote_analysis.start(payload))
                elif path.startswith("/api/quotes/analysis/jobs/") and path.endswith("/cancel"):
                    self.json(200, quote_analysis.cancel(path.removeprefix("/api/quotes/analysis/jobs/").removesuffix("/cancel")))
                elif path == "/api/market-stats/jobs":
                    self.json(202, statistics.start())
                elif path == "/api/indicator-stats/jobs":
                    self.json(202, indicators.start(payload))
                elif path == "/api/indicator-stats/query":
                    self.json(200, indicators.query(payload))
                elif path == "/api/indicator-stats/stocks":
                    self.json(200, indicators.stocks(payload))
                elif path.startswith("/api/indicator-stats/jobs/") and path.endswith("/cancel"):
                    self.json(200, indicators.cancel(path.removeprefix("/api/indicator-stats/jobs/").removesuffix("/cancel")))
                elif path == "/api/market-stats/query":
                    self.json(200, statistics.query(payload))
                elif path == "/api/stock-comparison/query":
                    self.json(200, stock_comparison.query(payload))
                elif path == "/api/stock-comparison/recent":
                    self.json(200, stock_comparison.recent(payload))
                elif path == "/api/stock-comparison/baseline-stats":
                    self.json(200, stock_comparison.baseline_stats(payload))
                elif path == "/api/stock-comparison/filter-metrics":
                    self.json(200, stock_comparison.filter_metrics(payload))
                elif path == "/api/stock-events/jobs":
                    self.json(202, stock_events.start(payload))
                elif path == "/api/strategy-signals/jobs":
                    self.json(202, strategy_signals.start(payload))
                elif path.startswith("/api/strategy-signals/jobs/") and path.endswith("/cancel"):
                    self.json(200, strategy_signals.cancel(path.removeprefix("/api/strategy-signals/jobs/").removesuffix("/cancel")))
                elif path == "/api/ma-bull-stats/jobs":
                    self.json(202, ma_bull_stats.start(payload))
                elif path.startswith("/api/ma-bull-stats/jobs/") and path.endswith("/cancel"):
                    self.json(200, ma_bull_stats.cancel(path.removeprefix("/api/ma-bull-stats/jobs/").removesuffix("/cancel")))
                elif path == "/api/ma-bull-stats/query":
                    self.json(200, ma_bull_stats.query(payload))
                elif path == "/api/ma-bull-stats/stocks":
                    self.json(200, ma_bull_stats.stocks(payload))
                elif path == "/api/ma-bull-stats/export":
                    self.send_body(200, ma_bull_stats.export_csv(payload), "text/csv")
                elif path.startswith("/api/stock-events/") and path.endswith("/override"):
                    self.json(200, stock_events.override(path.removeprefix("/api/stock-events/").removesuffix("/override"), payload))
                elif path == "/api/board-indices/markers":
                    self.json(200, boards.marker_dates(payload))
                elif path == "/api/market-stats/compare":
                    self.json(200, compare_payload(payload))
                elif path == "/api/exports/csv":
                    body = indicators.export(payload) if isinstance(payload.get("type"), str) and payload["type"].startswith("indicator-") else export_csv(payload, statistics, periods, compare_payload)
                    self.send_body(200, body, "text/csv")
                elif path == "/api/period-stats/jobs":
                    self.json(202, periods.start(payload))
                elif path == "/api/period-stats/query":
                    self.json(200, periods.query(payload))
                elif path == "/api/market-stats/segment-search/jobs":
                    self.json(202, search.start(payload))
                elif path.startswith("/api/market-stats/segment-search/jobs/") and path.endswith("/cancel"):
                    identity = path.removeprefix("/api/market-stats/segment-search/jobs/").removesuffix("/cancel")
                    self.json(200, search.cancel(identity))
                elif path == "/api/market-stats/segments":
                    result = boards.segments(payload, statistics.segment_context(payload))
                    if payload.get("includeSummaries") is True:
                        result = statistics.with_segment_summaries(result, payload)
                    self.json(200, result)
                else:
                    self.json(404, {"error": "接口不存在。"})
            except KeyError:
                self.json(404, {"error": "统计任务不存在。"})
            except StatsNotReady as exc:
                self.json(409, {"error": str(exc)})
            except (DataError, ValueError, UnicodeDecodeError) as exc:
                self.json(422, {"error": str(exc)})
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            except Exception:
                logger.exception("request failed id=%s", self.request_id)
                self.json(500, {"error": "统计请求失败，请刷新统计后重试。"})

        def do_GET(self):
            # Reject non-loopback hostnames; never expose arbitrary workspace files.
            if not self.local_request():
                return
            try:
                parsed = urlparse(self.path)
                if parsed.path in STATIC:
                    filename, mime = STATIC[parsed.path]
                    self.send_body(200, (FRONTEND_DIR / filename).read_bytes(), mime)
                elif parsed.path == "/api/health":
                    self.json(200, {"ok": True, "app": "kline30", "year": now().year,
                                    "quoteAnalysisWorkers": quote_analysis.max_workers,
                                    "quoteAnalysisMemory": quote_analysis.memory.info()})
                elif parsed.path == "/api/stocks":
                    self.json(200, provider.catalog())
                elif parsed.path == "/api/groups":
                    self.json(200, provider.groups())
                elif parsed.path == "/api/bank-resonance":
                    if not hasattr(indicators, "bank_resonance"):
                        raise DataError("银行共振服务未初始化。")
                    self.json(200, indicators.bank_resonance.summary())
                elif parsed.path == "/api/board-indices":
                    self.json(200, boards.chart_catalog())
                elif parsed.path.startswith(("/api/industry-indices/", "/api/board-indices/")):
                    industry_only = parsed.path.startswith("/api/industry-indices/")
                    key = parsed.path.removeprefix("/api/industry-indices/" if industry_only else "/api/board-indices/")
                    daily = key.endswith("/daily-returns")
                    if daily:
                        key = key.removesuffix("/daily-returns")
                    query = parse_qs(parsed.query)
                    if not daily and query.get("period") == ["cycle"]:
                        self.json(200, cycle_request(key, query, query.get("adjust", ["none"])[0]))
                        return
                    self.json(200, boards.index_chart(key, int(query.get("year", [str(now().year)])[0]),
                              query.get("adjust", ["none"])[0], query.get("refresh") == ["1"],
                              query.get("period", ["day"])[0],
                              int(query["historyDays"][0]) if "historyDays" in query else None,
                              daily=daily, all_history=query.get("allHistory") == ["1"], industry_only=industry_only,
                              baseline_date=query.get("baselineDate", [None])[0]))
                elif parsed.path == "/api/quotes/calendar":
                    self.json(200, quotes.calendar())
                elif parsed.path.startswith("/api/quotes/history/"):
                    query = parse_qs(parsed.query)
                    self.json(200, quote_analysis.history(parsed.path.removeprefix("/api/quotes/history/"),
                              {"date": query.get("date", [None])[0], "adjust": query.get("adjust", ["qfq"])[0]}))
                elif parsed.path == "/api/quotes/analysis/catalog":
                    query = parse_qs(parsed.query)
                    self.json(200, quote_analysis.catalog(json.loads(query.get("parameters", ["{}"]) [0])))
                elif parsed.path.startswith("/api/quotes/analysis/jobs/"):
                    identity = parsed.path.removeprefix("/api/quotes/analysis/jobs/")
                    if identity.endswith("/results"):
                        query = parse_qs(parsed.query)
                        self.json(200, quote_analysis.results(identity.removesuffix("/results"), int(query.get("offset", ["0"])[0]), int(query.get("limit", ["300"])[0])))
                    else:
                        self.json(200, quote_analysis.status(identity))
                elif parsed.path.startswith("/api/stock-events/jobs/"):
                    self.json(200, stock_events.status(parsed.path.removeprefix("/api/stock-events/jobs/")))
                elif parsed.path.startswith("/api/strategy-signals/jobs/"):
                    identity = parsed.path.removeprefix("/api/strategy-signals/jobs/")
                    query = parse_qs(parsed.query)
                    if identity.endswith("/events"):
                        self.json(200, strategy_signals.events(
                            identity.removesuffix("/events"),
                            date=query.get("date", [None])[0],
                            search=query.get("search", [""])[0],
                            offset=int(query.get("offset", ["0"])[0]),
                            limit=int(query.get("limit", ["200"])[0]),
                        ))
                    elif identity.endswith("/export"):
                        body = strategy_signals.export_csv(
                            identity.removesuffix("/export"),
                            kind=query.get("kind", ["timeline"])[0],
                            date=query.get("date", [None])[0],
                        )
                        self.send_body(200, body, "text/csv")
                    else:
                        self.json(200, strategy_signals.status(identity))
                elif parsed.path.startswith("/api/indicator-stats/jobs/"):
                    self.json(200, indicators.status(parsed.path.removeprefix("/api/indicator-stats/jobs/")))
                elif parsed.path.startswith("/api/ma-bull-stats/jobs/"):
                    self.json(200, ma_bull_stats.status(parsed.path.removeprefix("/api/ma-bull-stats/jobs/")))
                elif parsed.path.startswith("/api/market-stats/jobs/"):
                    self.json(200, statistics.status(parsed.path.removeprefix("/api/market-stats/jobs/")))
                elif parsed.path.startswith("/api/period-stats/jobs/"):
                    self.json(200, periods.status(parsed.path.removeprefix("/api/period-stats/jobs/")))
                elif parsed.path.startswith("/api/market-stats/segment-search/jobs/"):
                    self.json(200, search.status(parsed.path.removeprefix("/api/market-stats/segment-search/jobs/")))
                elif parsed.path.startswith("/api/stocks/"):
                    key = parsed.path.removeprefix("/api/stocks/")
                    daily = key.endswith("/daily-returns")
                    chips = key.endswith("/chip-costs")
                    strategy_context = key.endswith("/strategy-context")
                    if daily:
                        key = key.removesuffix("/daily-returns")
                    elif chips:
                        key = key.removesuffix("/chip-costs")
                    elif strategy_context:
                        key = key.removesuffix("/strategy-context")
                    if len(key) != 6 or not key.isascii() or not key.isdigit():
                        self.json(404, {"error": "股票不存在。"})
                        return
                    query = parse_qs(parsed.query)
                    year = int(query.get("year", [str(now().year)])[0])
                    mode = query.get("adjust", ["qfq"])[0]
                    method = provider.chip_costs if chips else provider.daily_returns if daily else provider.stock
                    period = query.get("period", ["30"])[0]
                    options = {}
                    if not (daily or chips or strategy_context) and period == "cycle":
                        self.json(200, cycle_request(key, query, mode))
                        return
                    if strategy_context:
                        self.json(200, load_strategy_context(provider, boards, key, year, mode, period,
                                                            query.get("anchorDate", [None])[0], query.get("refresh") == ["1"]))
                        return
                    if chips:
                        options = {"anchor_date": query.get("anchorDate", [None])[0], "source": query.get("source", ["local"])[0],
                                   "lookback": int(query.get("lookback", ["120"])[0])}
                    elif daily:
                        if "historyDays" in query:
                            options["history_days"] = int(query["historyDays"][0])
                        if query.get("allHistory") == ["1"]:
                            options["all_history"] = True
                    elif not daily:
                        options = {"period": period}
                        if "historyDays" in query:
                            options["history_days"] = int(query["historyDays"][0])
                    self.json(200, method(key, year, mode, query.get("refresh") == ["1"], **options))
                else:
                    self.json(404, {"error": "页面不存在。"})
            except KeyError:
                self.json(404, {"error": "股票或统计任务不存在。"})
            except StatsNotReady as exc:
                self.json(409, {"error": str(exc)})
            except (DataError, ValueError) as exc:
                self.json(422, {"error": str(exc)})
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass
            except Exception:
                logger.exception("request failed id=%s", self.request_id)
                self.json(500, {"error": "行情读取失败，请检查通达信本地文件后重试。"})

        def log_message(self, format, *args):
            pass
    Handler.quote_analysis = quote_analysis
    return Handler


def main():
    parser = argparse.ArgumentParser(description="通达信行情 + Tushare复权，本地30分钟K线研究台")
    parser.add_argument("--port", type=int, default=18788)
    args = parser.parse_args()
    # Web service only reads local factor cache; use 03-refresh-factors.bat to fetch.
    provider = MarketData(allow_factor_network=False)
    indicators = IndicatorStats(provider)
    try:
        server = LocalHTTPServer(("127.0.0.1", args.port), make_handler(provider, indicators=indicators))
    except OSError as exc:
        raise SystemExit(f"无法启动本机行情服务，端口{args.port}可能已被占用；请关闭重复服务或使用 --port 指定其他端口。") from exc
    print(f"K线研究台：http://127.0.0.1:{args.port} · 通达信 {provider.home}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.RequestHandlerClass.quote_analysis.close()
        indicators.close()
        server.server_close()


if __name__ == "__main__":
    main()
