# Repository Guidelines

## Project Structure & Module Organization

This A-share app combines Tongdaxin prices with Tushare adjustment factors in a single-repo (monorepo) layout:

- `backend/` contains the Python backend: `server.py` serves static files and JSON APIs, `paths.py` defines canonical repo paths (`ROOT`, `FRONTEND_DIR`, `WORKERS_DIR`, `CACHE_DIR`, `DATA_DIR`), `market_data.py` reads prices and factors, and modules such as `market_stats.py`, `period_stats.py`, `board_indices.py`, and `segment_search.py` implement statistics and index analysis.
- `frontend/` contains `index.html`, `styles.css`, `app.js`, and feature scripts such as `market-stats.js` implementing the browser UI without a bundler.
- `workers/` contains Node.js calculation workers (`indicator-stats-worker.cjs`, `quote-analysis-worker.cjs`) spawned by the Python backend.
- `scripts/` contains standalone CLI utilities (`refresh_factors.py`, `refresh_data.py`).
- `design/` holds UI design specs and layout references (`layout-preview.html`, `layout-preview.png`, `replan-v2/`, `ui-upgrade-v1/`).
- `tests/` holds Python and JavaScript tests plus `benchmark_*.py`; `tests/_bootstrap.py` registers `backend/` and `scripts/` on `sys.path`.
- `.cache/` contains generated SQLite checkpoint/lookup caches, DuckDB OLAP read replicas (`market-stats.duckdb`, `period-stats.duckdb`; disable via `KLINE30_ANALYTICS_ENGINE=sqlite`), factor caches, and logs (ignored by Git); `.data/` stores persistent user data such as `stock-events.sqlite3` independently.

## Build, Test, and Development Commands

Run commands from the repository root with Python 3.10+ and Node.js:

- `python -m pip install -r requirements.txt`: install backend dependencies.
- `python backend/server.py`: serve the app at `http://127.0.0.1:18788`; use `--port 8766` to override.
- `powershell -ExecutionPolicy Bypass -File .\start.ps1` (or `02-run.bat`): start the service with logs under `.cache/`.
- `python scripts/refresh_factors.py` (or `03-refresh-factors.bat`): refresh local Tushare factor caches.
- `npm ci --ignore-scripts --no-audit --no-fund`: install locked test dependencies.
- `python -m unittest discover -s tests -v`: run Python regressions.
- `npm test`: run Node tests, including jsdom UI checks.

There is no separate build step.

## Coding Style & Naming Conventions

Use four-space Python indentation, `snake_case` functions/modules, and `PascalCase` classes. JavaScript uses two-space indentation, semicolons, and `camelCase`; feature filenames use hyphens. Follow nearby quote and formatting choices. No formatter or linter is configured. Preserve Chinese UI wording and explicit error messages.

## Testing Guidelines

Use `unittest` with `tests/test_*.py` and `test_*` methods for backend changes; use `tests/*.test.cjs` for JavaScript regressions. Prefer temporary data files, fixed clocks, and mocked requests over live market data or Tushare calls. No numerical coverage threshold is configured. Cover changed calculations, missing data, cache invalidation, and stale-request handling. Check layout changes in a real browser; jsdom does not validate rendering.

## Commit & Pull Request Guidelines

No commits exist yet, so no historical convention is established. Use concise imperative subjects, e.g. `Fix incomplete candle aggregation`. Keep changes focused. PR descriptions should explain behavior, reference applicable issues, list validation commands/results, and include screenshots for UI changes. Update `README.md` when APIs or data semantics change.

## Security & Data Integrity

Configure `TDX_HOME` and `TUSHARE_TOKEN` through backend environment variables; `TS_TOKEN` is also supported. Keep tokens out of source, browser code, and logs. Keep Tongdaxin files read-only and the service local. Preserve Beijing-time trading boundaries; never fabricate missing bars or silently substitute unadjusted prices when factors are unavailable.
