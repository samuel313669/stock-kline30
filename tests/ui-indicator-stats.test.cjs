const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../frontend/indicator-stats-core.js');
const { setup, waitFor, jsonResponse, dates, year, stocks, allTimeframesFixture, referenceFixture, tradingFixture, tradingStorage, tradingEngine, savedPreferences } = require('./ui-fixture.cjs');

function statisticsFixture() {
  let sequence = 0;
  const jobs = new Map();
  return req => {
    if (req.route === '/api/indicator-stats/jobs') {
      const id = 'indicator-' + (++sequence), catalog = core.catalog(req.body.parameters, req.body.period, req.body.lookbacks);
      jobs.set(id, { ...req.body, ...catalog });
      return jsonResponse({ id, version: id, status: 'complete', total: 2, processed: 2, metrics: catalog.metrics, warnings: [] });
    }
    if (req.route.endsWith('/cancel')) return jsonResponse({ status: 'cancelled' });
    if (req.route === '/api/indicator-stats/query') {
      const config = jobs.get(req.body.version), at = req.body.at || dates.at(-1) + ' 15:00';
      const summary = config.metrics.map(metric => ({ ...metric, eligible: 2, crossEligible: 2, scopeTotal: 2, unavailable: 0,
        counts: Object.fromEntries(metric.states.map(state => [state, 1])), denominators: Object.fromEntries(metric.states.map(state => [state, 2])), rates: Object.fromEntries(metric.states.map(state => [state, 50])) }));
      const metric = summary.find(row => row.id === req.body.metric) || summary[0];
      return jsonResponse({ version: req.body.version, period: config.period, adjust: config.adjust, at, times: dates.map(day => day + ' 15:00'), summary,
        metric: metric.id, series: dates.map(day => ({ at: day + ' 15:00', ...metric })), coverage: { total: 2, success: 2, issues: [], incompleteBars: 0 }, warnings: [] });
    }
    if (req.route === '/api/indicator-stats/stocks') return jsonResponse({ ...req.body, total: 1, page: 1, pageSize: 60, metricName: req.body.metric, stocks: [{ ...stocks[0], dataEnd: dates.at(-1), values: { '比较数值': 11 }, reason: '' }] });
    return allTimeframesFixture(req);
  };
}
const change = (ui, selector, value) => { ui.$(selector).value = value; ui.$(selector).dispatchEvent(new ui.window.Event('change', { bubbles: true })); };

test('price-source edits invalidate statistics jobs and late responses cannot replace the selected source', async t => {
  const fixture = statisticsFixture(); let pending, oldVersion;
  const ui = setup(t, req => {
    const response = fixture(req);
    if (req.route === '/api/indicator-stats/query' && !oldVersion) {
      oldVersion = req.body.version;
      return new Promise(resolve => { pending = () => resolve(response); });
    }
    return response;
  });
  await waitFor(() => ui.$('.stock-view'));
  ui.$('[data-view="statistics"]').click(); ui.$('[data-statistics-tab="indicators"]').click();
  await waitFor(() => pending);
  change(ui, '#chart-indicators [data-price-default]', 'open');
  await waitFor(() => ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').length === 2 && !ui.$('[data-indicator-results]').hidden);
  const jobs = ui.requests.filter(req => req.route === '/api/indicator-stats/jobs');
  assert.equal(jobs[1].body.parameters.priceSources.default, 'open');
  assert.match(ui.$('[data-indicator-summary]').textContent, /开盘价/);
  pending();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.match(ui.$('[data-indicator-summary]').textContent, /开盘价/);
  assert.notEqual(ui.requests.filter(req => req.route === '/api/indicator-stats/query').at(-1).body.version, oldVersion);
  assert.deepEqual(ui.errors, []);
});
async function enter(ui) {
  await waitFor(() => ui.$('.stock-view'));
  ui.$('[data-view="statistics"]').click(); ui.$('[data-statistics-tab="indicators"]').click();
  await waitFor(() => !ui.$('[data-indicator-results]').hidden);
}

test('statistics stay lazy, share applied parameters, drill down, export and open the selected chart time', async t => {
  const ui = setup(t, statisticsFixture()), { $, window } = ui;
  await waitFor(() => $('.stock-view'));
  assert.equal(ui.requests.filter(row => row.route.startsWith('/api/indicator-stats')).length, 0);
  assert.equal(window.document.querySelectorAll('[data-indicator-period] option').length, 9);
  await enter(ui);
  const job = ui.requests.find(row => row.route === '/api/indicator-stats/jobs');
  assert.equal(job.body.codes, null); assert.equal(job.body.period, 'day');
  assert.equal(JSON.stringify(job.body.parameters.dailyParameters), JSON.stringify(window.KlineIndicators.defaults().dailyParameters));
  assert.ok($('[data-indicator-summary]').textContent.includes('50.00%'));
  $('[data-indicator-hit="record:20"][data-indicator-state="high"]').click();
  await waitFor(() => $('[data-indicator-stock="000001"]'));
  $('[data-indicator-search]').value = 'gupiao'; $('[data-indicator-search]').dispatchEvent(new window.Event('input'));
  await waitFor(() => ui.requests.some(row => row.route.endsWith('/stocks') && row.body.search === 'gupiao'));
  $('[data-indicator-export="indicator-stocks"]').click();
  await waitFor(() => ui.downloads.length);
  const exported = ui.requests.find(row => row.route === '/api/exports/csv');
  assert.equal(exported.body.type, 'indicator-stocks'); assert.equal(exported.body.query.search, 'gupiao');
  $('[data-indicator-plot]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  $('[data-indicator-plot]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await waitFor(() => $('[data-indicator-asof]').textContent === dates[0] + ' 15:00');
  $('[data-indicator-stock="000001"]').click();
  await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === 'day' && $('[data-cursor-date]')?.dataset.cursorDate === dates[0]);
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).events.enabled, true);
  assert.deepEqual(ui.errors, []);
});

test('list scope and inactive condition edits invalidate results and recompute on return', async t => {
  const ui = setup(t, statisticsFixture()); await enter(ui);
  change(ui, '[data-indicator-scope]', 'list');
  await waitFor(() => ui.requests.filter(row => row.route === '/api/indicator-stats/jobs').length === 2 && !ui.$('[data-indicator-results]').hidden);
  assert.deepEqual(ui.requests.filter(row => row.route === '/api/indicator-stats/jobs').at(-1).body.codes, stocks.map(row => row.key));
  ui.$('[data-view="chart"]').click();
  ui.$('#adjustment').value = 'none'; ui.$('#adjustment').dispatchEvent(new ui.window.Event('change'));
  const before = ui.requests.filter(row => row.route === '/api/indicator-stats/jobs').length;
  ui.$('[data-view="statistics"]').click();
  await waitFor(() => ui.requests.filter(row => row.route === '/api/indicator-stats/jobs').length > before && !ui.$('[data-indicator-results]').hidden);
  assert.equal(ui.requests.filter(row => row.route === '/api/indicator-stats/jobs').at(-1).body.adjust, 'none');
  assert.deepEqual(ui.errors, []);
});

test('rapid period and lookback edits restart the debounce and compute only the final conditions', async t => {
  const ui = setup(t, statisticsFixture()); await enter(ui);
  const jobs = () => ui.requests.filter(req => req.route === '/api/indicator-stats/jobs');
  const initial = jobs().length;
  change(ui, '[data-indicator-period]', 'week');
  change(ui, '[data-indicator-period]', 'month');
  for (const [lookback, checked] of [[3, true], [60, false]]) {
    const input = ui.$(`[data-indicator-lookback="${lookback}"]`);
    input.checked = checked; input.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  }
  await waitFor(() => jobs().length === initial + 1 && !ui.$('[data-indicator-results]').hidden);
  assert.equal(jobs().at(-1).body.period, 'month'); assert.deepEqual(jobs().at(-1).body.lookbacks, [3, 5, 20]);
  assert.ok(ui.$('[data-indicator-status]').textContent.startsWith('月线'));
  assert.deepEqual(ui.errors, []);
});

test('statistics adjustment changes update prices and calculations while keeping the statistics view', async t => {
  const ui = setup(t, statisticsFixture()); await enter(ui);
  for (const adjustment of ['none', 'hfq', 'qfq']) {
    change(ui, '[data-indicator-adjust]', adjustment);
    await waitFor(() => ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').at(-1).body.adjust === adjustment
      && !ui.$('[data-indicator-results]').hidden && ui.$('#app').getAttribute('aria-busy') !== 'true');
    assert.equal(ui.$('[data-view="statistics"]').getAttribute('aria-pressed'), 'true');
    assert.equal(ui.$('#statistics-workspace').hidden, false); assert.equal(ui.$('#app').hidden, true);
    assert.equal(ui.$('#adjustment').value, adjustment, ui.$('.stock-load-toast').textContent);
    assert.ok(ui.requests.some(req => req.route === '/api/stocks/000001' && new URL(req.url, 'http://localhost').searchParams.get('adjust') === adjustment));
  }
  assert.deepEqual(ui.errors, []);
});

test('late queries cannot replace a newer period and a cancelled pending start is cancelled after receiving its ID', async t => {
  const fixture = statisticsFixture(); let releaseQuery, releaseStart, blockQuery = false, blockStart = false;
  const ui = setup(t, req => {
    const response = fixture(req);
    if (req.route === '/api/indicator-stats/query' && blockQuery) { blockQuery = false; return new Promise(resolve => { releaseQuery = () => resolve(response); }); }
    if (req.route === '/api/indicator-stats/jobs' && blockStart) { blockStart = false; return new Promise(resolve => { releaseStart = () => resolve(response); }); }
    return response;
  }); await enter(ui);
  blockQuery = true; change(ui, '[data-indicator-metric]', 'macd'); await waitFor(() => releaseQuery);
  change(ui, '[data-indicator-period]', 'week');
  await waitFor(() => !ui.$('[data-indicator-results]').hidden && ui.$('[data-indicator-status]').textContent.startsWith('周线'));
  releaseQuery(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(ui.$('[data-indicator-status]').textContent.startsWith('周线'));
  blockStart = true; ui.$('[data-indicator-refresh]').click(); await waitFor(() => releaseStart);
  ui.$('[data-indicator-cancel]').click(); releaseStart();
  await waitFor(() => ui.requests.some(req => req.route === '/api/indicator-stats/jobs/indicator-3/cancel'));
  assert.equal(ui.$('[data-indicator-results]').hidden, true); assert.deepEqual(ui.errors, []);
});

test('one persisted style controls indicator, reference, signal, fill and comparison markers without rerunning calculations', async t => {
  const strategy = tradingEngine.template(); strategy.entry = { mode: 'all', conditions: [{ left: 'price:c', operator: 'gt', right: { value: 0 } }] };
  strategy.exit = { mode: 'all', conditions: [{ left: 'price:c', operator: 'gt', right: { value: 1000 } }] }; strategy.risk.maxBars = 1;
  const prefs = tradingStorage(strategy);
  const ui = setup(t, req => referenceFixture(req) || tradingFixture(req), undefined, prefs), { $, window } = ui;
  await waitFor(() => $('.stock-view') && !$('.trading-run').disabled && $('[data-reference-marker-date]'));
  $('.indicator-event-enabled').checked = true; $('.indicator-event-enabled').dispatchEvent(new window.Event('change', { bubbles: true }));
  change(ui, '.indicator-event-metric', 'record:5');
  await waitFor(() => $('[data-indicator-event]'));
  $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  $('.trading-add-comparison').click();
  await waitFor(() => $('[data-trading-fill]') && $('[data-comparison-event]'));
  const calls = ui.requests.length, count = window.document.querySelectorAll('[data-trading-fill]').length;
  for (const style of ['triangle', 'line']) {
    change(ui, '.marker-style', style);
    await waitFor(() => $('[data-indicator-event]')?.dataset.eventStyle === style);
    assert.equal($('.event-marker-style').value, style); assert.equal($('.trading-marker-style').value, style);
    for (const selector of ['[data-indicator-event]', '[data-reference-marker-date]', '[data-trading-signal]', '[data-trading-fill]', '[data-comparison-event]', '[data-comparison-reference-date] [data-event-style]']) {
      assert.ok($(selector), selector); assert.equal($(selector).tagName.toLowerCase(), style === 'line' ? 'line' : 'path', selector);
      assert.equal($(selector).dataset.eventStyle, style);
    }
    assert.equal(window.document.querySelectorAll('[data-trading-fill]').length, count);
    assert.equal(ui.requests.length, calls);
  }
  const restored = setup(t, req => referenceFixture(req) || tradingFixture(req), undefined, savedPreferences(ui));
  await waitFor(() => restored.$('[data-indicator-event]'));
  assert.equal(restored.$('.event-marker-style').value, 'line'); assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('changing conditions cancels the active backend job before starting its replacement', async t => {
  const fixture = statisticsFixture(); let first = true;
  const ui = setup(t, req => {
    const response = fixture(req);
    if (req.route === '/api/indicator-stats/jobs' && first) {
      first = false;
      return response.json().then(job => jsonResponse({ ...job, status: 'running', processed: 0 }));
    }
    return response;
  });
  await waitFor(() => ui.$('.stock-view'));
  ui.$('[data-view="statistics"]').click(); ui.$('[data-statistics-tab="indicators"]').click();
  await waitFor(() => ui.$('[data-indicator-progress] p').textContent.includes('复用'));
  change(ui, '[data-indicator-period]', '5');
  await waitFor(() => !ui.$('[data-indicator-results]').hidden);
  const cancelled = ui.requests.findIndex(req => req.route === '/api/indicator-stats/jobs/indicator-1/cancel');
  const next = ui.requests.findIndex(req => req.route === '/api/indicator-stats/jobs' && req.body.period === '5');
  assert.ok(cancelled >= 0 && next > cancelled);
  assert.deepEqual(ui.errors, []);
});
