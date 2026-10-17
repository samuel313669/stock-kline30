const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, year, dates, jsonResponse, allTimeframesFixture, savedPreferences } = require('./ui-fixture.cjs');

function storage(duplicate = false, defaultDate = false) {
  let settings = indicators.defaults();
  settings = indicators.updateSubPane(settings, 3, { subIndicator: 'listBaseline', visible: true, listBaselineDate: defaultDate ? null : dates[3] });
  settings = indicators.updateSubPane(settings, 4, { subIndicator: 'listMacd', visible: true });
  if (duplicate) settings = indicators.updateSubPane(settings, 6, { subIndicator: 'listBaseline', visible: true, listBaselineDate: dates[3] });
  settings.subPanes[0].visible = false;
  return { 'kline30.chart-indicators.v3': JSON.stringify(settings),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
}
function data(body, version) {
  const scopeTotal = body.codes.length;
  const series = body.timeline.map((at, i) => {
    const eligible = body.kind === 'macd' && !i ? 0 : scopeTotal;
    const up = eligible ? i % 2 ? Math.min(1, eligible) : 0 : 0;
    const down = eligible - up;
    const counts = { up, down, neutral: 0 };
    return { point: body.period === 'cycle' ? at : body.period === 'month' ? at.slice(0, 7) : at,
      at, total: scopeTotal, eligible, missing: scopeTotal - eligible, counts,
      rates: Object.fromEntries(Object.entries(counts).map(([key, n]) => [key, eligible ? n / eligible * 100 : null])) };
  });
  return { consumer: 'list-breadth', version, kind: body.kind, period: body.period, scopeTotal,
    baselineDate: body.baselineDate, parameters: { fast: 12, slow: 26, signal: 9 }, series, coverage: { success: scopeTotal, issues: [] } };
}
function fixture() {
  const tasks = new Map();
  const fetch = req => {
    if (req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'list-breadth') {
      const id = 'list-' + tasks.size; tasks.set(id, req.body);
      return jsonResponse({ id, version: id, status: 'complete' });
    }
    if (req.route === '/api/indicator-stats/query' && req.body.consumer === 'list-breadth') return jsonResponse(data(tasks.get(req.body.version), req.body.version));
    if (req.route.endsWith('/cancel')) return jsonResponse({ status: 'cancelled' });
    return allTimeframesFixture(req);
  };
  return { fetch, tasks };
}
const ready = ui => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false';
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(() => ui.window.requestAnimationFrame(resolve)));
const listJobs = ui => ui.requests.filter(req => req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'list-breadth');

test('list MACD aliases follow shared price sources while fixed-price statistics retain their subscriptions', async t => {
  const mock = fixture(), ui = setup(t, mock.fetch, null, storage());
  await waitFor(() => ready(ui) && listJobs(ui).length === 2);
  const source = ui.$('#chart-indicators [data-price-default]'); source.value = 'open';
  source.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await waitFor(() => listJobs(ui).filter(req => req.body.kind === 'macd').length === 2);
  assert.equal(listJobs(ui).at(-1).body.parameters.priceSources.default, 'open');
  assert.equal(listJobs(ui).filter(req => req.body.kind === 'baseline').length, 1);
  assert.match(ui.$('[data-sub-pane="4"] .sub-legend-title').textContent, /开盘价/);
  assert.deepEqual(ui.errors, []);
});

test('both list panes and aliases share tasks, draw count bars, and keep default information available', async t => {
  const mock = fixture(), ui = setup(t, mock.fetch, null, storage(true));
  await waitFor(() => ready(ui) && ui.$('[data-list-breadth-index]'));
  assert.equal(listJobs(ui).length, 2);
  assert.deepEqual(listJobs(ui).map(req => req.body.codes), [['000001', '000002'], ['000001', '000002']]);
  for (const number of [3, 4, 6]) {
    assert.ok(ui.$(`[data-sub-pane="${number}"] [data-list-breadth-index]`));
    assert.match(ui.$(`[data-tooltip-sub-pane="${number}"]`).textContent, /当前列表.*2只.*有效 2 \/ 2只/s);
  }
  assert.match(ui.$('[data-tooltip-sub-pane="3"]').textContent, /固定基准日期回看统计/);
  assert.match(ui.$('[data-tooltip-sub-pane="4"]').textContent, /DIF＞DEA 多头/);
  const requests = ui.requests.length;
  ui.$('button[data-opening-trend="highUp"]').click();
  ui.$('button[data-opening-trend="lowUp"]').click();
  ui.$('[data-color-mode="previousClose"]').click();
  ui.$('.candle-color-select').value = 'openingTrend';
  ui.$('.candle-color-select').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await frame(ui);
  assert.equal(listJobs(ui).length, 2, 'color selections reuse the existing list statistics subscriptions');
  assert.equal(ui.requests.length, requests);
  ui.$('.stock-view [data-toggle-sub-pane="6"]').click(); await frame(ui);
  assert.equal(listJobs(ui).length, 2);
  ui.$('.chart-scroll').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })); await frame(ui);
  assert.equal(ui.requests.length, requests);
  assert.deepEqual(ui.errors, []);
});

test('MACD aliases share the current effective parameters despite unrelated timeframe overrides', async t => {
  const saved = storage(), config = JSON.parse(saved['kline30.chart-indicators.v3']);
  const settings = indicators.updateSubPane(config, 6, { subIndicator: 'listMacd', visible: true,
    periodOverrides: { '30': { macd: { fast: 2, slow: 3, signal: 2 } } } });
  saved['kline30.chart-indicators.v3'] = JSON.stringify(settings);
  const mock = fixture(), ui = setup(t, mock.fetch, null, saved);
  await waitFor(() => ready(ui) && ui.$('[data-tooltip-sub-pane="6"]')?.textContent.includes('DIF＞DEA 多头'));
  assert.equal(listJobs(ui).length, 2);
  assert.equal(listJobs(ui).filter(req => req.body.kind === 'macd').length, 1);
  ui.$('.stock-view [data-toggle-sub-pane="6"]').click(); await frame(ui);
  assert.equal(ui.requests.some(req => req.route.endsWith('/cancel')), false);
  assert.deepEqual(ui.errors, []);
});

test('baseline initializes once, retains date when moving window and rejects future dates without changing saved settings', async t => {
  const mock = fixture(), ui = setup(t, mock.fetch, null, storage(false, true));
  await waitFor(() => ready(ui) && ui.$('[data-list-breadth-index]'));
  const stored = () => JSON.parse(ui.window.localStorage.getItem('kline30.chart-indicators.v3'));
  const original = stored().subPanes[2].listBaselineDate;
  assert.equal(original, dates[0]);
  ui.$('.active-sub-pane').value = '3'; ui.$('.active-sub-pane').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  const input = ui.$('.list-baseline-date');
  input.value = dates[4]; input.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await waitFor(() => listJobs(ui).some(req => req.body.baselineDate === dates[4]));
  assert.equal(stored().subPanes[2].listBaselineDate, dates[4]);
  const before = listJobs(ui).length;
  ui.$('.range-preset[data-days="1"]').click(); await frame(ui);
  assert.equal(stored().subPanes[2].listBaselineDate, dates[4]);
  assert.equal(listJobs(ui).length, before);
  input.value = `${year + 1}-01-05`; input.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  assert.equal(stored().subPanes[2].listBaselineDate, dates[4]);
  assert.match(ui.$('.list-baseline-status').textContent, /已收盘/);
  ui.$('[data-list-baseline-window]').click(); await frame(ui);
  assert.equal(stored().subPanes[2].listBaselineDate, ui.$('.stock-view').dataset.windowStart);
  assert.deepEqual(ui.errors, []);
});

test('search, favorites and restored schemes use the actual full list and keep independent pane dates', async t => {
  const mock = fixture(), ui = setup(t, mock.fetch, null, storage());
  await waitFor(() => ready(ui) && ui.$('[data-list-breadth-index]'));
  ui.$('.scheme-name').value = '列表副图'; ui.$('.scheme-save').click();
  ui.$('#stock-search').value = '股票甲'; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  await waitFor(() => listJobs(ui).filter(req => req.body.codes.length === 1).length === 2);
  await waitFor(() => ui.$('[data-tooltip-sub-pane="3"]').textContent.includes('全市场搜索“股票甲”'));
  assert.deepEqual(listJobs(ui).at(-1).body.codes, ['000001']);
  assert.match(ui.$('[data-tooltip-sub-pane="3"]').textContent, /全市场搜索“股票甲”/);
  ui.$('.scheme-restore').click();
  await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复'));
  await waitFor(() => listJobs(ui).at(-1).body.codes.length === 2);
  const restored = setup(t, fixture().fetch, null, savedPreferences(ui));
  await waitFor(() => ready(restored) && restored.$('[data-list-breadth-index]'));
  assert.equal(JSON.parse(restored.window.localStorage.getItem('kline30.chart-indicators.v3')).subPanes[2].listBaselineDate, dates[3]);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('empty favorites make no statistical requests and show empty scope; refresh rebuilds visible kinds', async t => {
  const mock = fixture(), saved = { ...storage(), 'kline30.favorite-groups.v2': JSON.stringify({ version: 2, active: 0, initialized: true,
    groups: Array.from({ length: 9 }, (_, i) => ({ name: '自选' + (i + 1), codes: [] })) }),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none', filters: { category: 'favorites', market: 'all' } }) };
  const ui = setup(t, mock.fetch, null, saved);
  await waitFor(() => ready(ui)); await frame(ui);
  assert.equal(listJobs(ui).length, 0);
  assert.match(ui.$('[data-tooltip-sub-pane="3"]').textContent, /当前列表无股票/);
  ui.$('#stock-other-tab').click(); await waitFor(() => listJobs(ui).length === 2);
  ui.$('[data-list-breadth-refresh]').click(); await waitFor(() => listJobs(ui).filter(req => req.body.refresh).length === 2);
  assert.deepEqual(ui.errors, []);
});
