# Repository Guidelines

## Project Structure & Module Organization

This A-share app combines Tongdaxin prices with Tushare adjustment factors. Sources live at the root:

- `server.py` serves static files and JSON APIs; `market_data.py` reads prices and factors.
- `market_stats.py`, `period_stats.py`, `board_indices.py`, and `segment_search.py` implement statistics and index analysis.
- `index.html`, `styles.css`, `app.js`, and feature scripts such as `market-stats.js` implement the browser UI without a bundler.
- `tests/` holds Python and JavaScript tests plus `benchmark_market.py`; `layout-preview.html` and `layout-preview.png` provide layout references.
- `.cache/` contains generated SQLite databases, factor caches, and logs; it is ignored by Git.

## Build, Test, and Development Commands

Run commands from the repository root with Python 3.10+ and Node.js:

- `python -m pip install -r requirements.txt`: install backend dependencies.
- `python server.py`: serve the app at `http://127.0.0.1:18788`; use `--port 8766` to override.
- `powershell -ExecutionPolicy Bypass -File .\start.ps1`: start the service in the background with logs under `.cache/`.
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
