const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, savedPreferences, dates, stocks, allTimeframesFixture, indicators } = require('./ui-fixture.cjs');
const favorites = { 'kline30.favorites.v1': '["000001","000002"]' };
const ready = ui => waitFor(() => ui.$('.stock-view') && ui.$('#app').getAttribute('aria-busy') === 'false');
const settled = ui => waitFor(() => !ui.$('#stock-quotes').hidden && ui.$('#stock-quotes').getAttribute('aria-busy') === 'false');
const key = (ui, key, options = {}, target = ui.window.document.body) => target.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
const change = (ui, selector, value) => { const node = ui.$(selector); node.value = value; node.dispatchEvent(new ui.window.Event('change', { bubbles: true })); };
const requests = (ui, route) => ui.requests.filter(req => req.route === route);
function quotes(req) {
  if (req.route === '/api/quotes/query') return jsonResponse({ rows: req.body.codes.map(({ key }) => ({ key, latest: 10, changePct: 0, missing: {}, asOf: '2026-10-16T15:00:00+08:00' })) });
}

test('date navigation uses one cutoff, intercepts editing/IME/modifiers and restores date, view and selected indicators', async t => {
  const ui = setup(t, quotes, null, favorites); await ready(ui); key(ui, 'F6'); await settled(ui);
  const cutoff = requests(ui, '/api/quotes/calendar').at(-1);
  key(ui, '['); await settled(ui);
  assert.equal(requests(ui, '/api/quotes/query').at(-1).body.date, dates.at(-1));
  assert.equal(requests(ui, '/api/quotes/query').at(-1).body.asOf, `${new Date().getFullYear()}-10-17T16:00:00+08:00`);
  const count = requests(ui, '/api/quotes/query').length;
  for (const options of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { ctrlKey: true }, { altKey: true }]) key(ui, '[', options);
  key(ui, '[', {}, ui.$('[data-quote-date]'));
  ui.$('#shortcuts-enabled').checked = false; key(ui, '['); ui.$('#shortcuts-enabled').checked = true;
  assert.equal(requests(ui, '/api/quotes/query').length, count);
  key(ui, '['); await settled(ui);
  assert.equal(ui.$('[data-quote-date]').value, dates.at(-2));
  change(ui, '[data-quote-view]', 'indicators'); await settled(ui);
  const search = ui.$('[data-quote-metric-search]'); search.value = 'ATR'; search.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  assert.equal(ui.window.document.querySelectorAll('[data-quote-metric]').length, 1);
  ui.$('[data-quote-metric="atr"]').click(); await settled(ui);
  ui.$('[data-quote-key="000002"]').click();
  const restored = setup(t, quotes, null, savedPreferences(ui)); await settled(restored);
  assert.equal(restored.$('[data-quote-date]').value, dates.at(-2));
  assert.equal(restored.$('[data-quote-view]').value, 'indicators');
  assert.equal(restored.$('[data-quote-metric="atr"]').checked, true);
  assert.equal(restored.$('[data-quote-key="000002"]').getAttribute('aria-selected'), 'true');
  key(restored, 'Home'); await settled(restored); assert.equal(restored.$('[data-quote-date]').value, '');
  assert.ok(cutoff); assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('late job creation is cancelled and late result requests cannot overwrite a newer date', async t => {
  let releaseCreate, releaseResults, job = 0;
  const ui = setup(t, req => {
    const quote = quotes(req); if (quote) return quote;
    if (req.route === '/api/quotes/analysis/jobs') {
      const id = 'late-' + ++job;
      if (job === 1) return new Promise(resolve => { releaseCreate = () => resolve(jsonResponse({ id })); });
      return jsonResponse({ id });
    }
    if (req.route.endsWith('/late-2/results')) return new Promise(resolve => { releaseResults = () => resolve(jsonResponse({ status: 'complete', total: 2,
      rows: stocks.map(stock => ({ key: stock.key, windows: { 3: { changePct: 999, amplitude: 999 } }, missing: {} })) })); });
    if (req.route.endsWith('/late-3/results')) return jsonResponse({ status: 'complete', total: 2, rows: stocks.map(stock => ({ key: stock.key,
      windows: { 3: { changePct: 3, amplitude: 4 } }, missing: {} })) });
  }, null, favorites); await ready(ui); key(ui, 'F6'); await waitFor(() => releaseCreate);
  key(ui, '['); await waitFor(() => releaseResults);
  releaseCreate(); await waitFor(() => requests(ui, '/api/quotes/analysis/jobs/late-1/cancel').length === 1);
  const old = requests(ui, '/api/quotes/analysis/jobs/late-2/results')[0];
  key(ui, '['); await settled(ui);
  assert.equal(old.signal.aborted, true);
  assert.equal(requests(ui, '/api/quotes/analysis/jobs/late-2/cancel').length, 1);
  releaseResults(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(ui.$('[data-quote-key="000001"] [data-field="w3:changePct"]').textContent, '3.00%');
  assert.deepEqual(ui.errors, []);
});

test('column keyboard/drag movement respects the fixed boundary and does not sort; view preferences stay independent', async t => {
  const ui = setup(t, quotes, null, favorites); await ready(ui); key(ui, 'F6'); await settled(ui);
  const order = () => [...ui.window.document.querySelectorAll('[data-quote-column]')].map(node => node.dataset.quoteColumn);
  key(ui, 'ArrowLeft', { altKey: true }, ui.$('[data-quote-sort="name"]'));
  assert.deepEqual(order().slice(0, 3), ['order', 'name', 'code']);
  key(ui, 'ArrowLeft', { altKey: true }, ui.$('[data-quote-sort="latest"]'));
  assert.deepEqual(order().slice(0, 4), ['order', 'name', 'code', 'latest']);
  const start = ui.$('[data-quote-column="high"]'), destination = ui.$('[data-quote-column="open"]');
  start.dispatchEvent(new ui.window.Event('dragstart', { bubbles: true })); destination.dispatchEvent(new ui.window.Event('drop', { bubbles: true, cancelable: true }));
  ui.$('[data-quote-sort="high"]').click();
  assert.equal(ui.$('[data-quote-column="order"]').getAttribute('aria-sort'), 'ascending');
  assert.ok(order().indexOf('high') < order().indexOf('open'));
  ui.$('[data-quote-visible="amount"]').click(); await settled(ui); assert.equal(ui.$('[data-quote-column="amount"]'), null);
  change(ui, '[data-quote-view]', 'basic'); await settled(ui); assert.ok(ui.$('[data-quote-column="amount"]'));
  change(ui, '[data-quote-view]', 'all'); await settled(ui); assert.equal(ui.$('[data-quote-column="amount"]'), null);
  ui.$('[data-quote-reset-columns]').click(); await settled(ui); assert.deepEqual(order().slice(0, 3), ['order', 'code', 'name']);
  assert.deepEqual(ui.errors, []);
});

test('analysis columns sort only after complete-list results load and adjustment stays synchronized', async t => {
  let release;
  const chart = indicators.defaults();
  chart.subPanes[4].dailyParameters.macd = { fast: 3, slow: 7, signal: 2 };
  const ui = setup(t, req => {
    const quote = quotes(req); if (quote) return quote;
    if (req.route.endsWith('/quotes-0/results')) return new Promise(resolve => { release = () => resolve(jsonResponse({ status: 'complete', total: 2,
      rows: [{ key: '000001', windows: { 3: { changePct: null } }, missing: { 'window:3': '缺因子' } }, { key: '000002', windows: { 3: { changePct: -3 } }, missing: {} }] })); });
  }, null, { ...favorites, 'kline30.chart-indicators.v3': JSON.stringify(chart) }); await ready(ui); key(ui, 'F6'); await waitFor(() => release);
  assert.equal(requests(ui, '/api/quotes/analysis/jobs').at(-1).body.parameters.quoteParameters.macd.dailyParameters.macd.fast, 3);
  assert.equal(ui.$('[data-quote-sort="w3:changePct"]').disabled, true);
  release(); await settled(ui); ui.$('[data-quote-sort="w3:changePct"]').click();
  assert.deepEqual([...ui.window.document.querySelectorAll('[data-quote-key]')].map(node => node.dataset.quoteKey), ['000002', '000001']);
  assert.match(ui.$('[data-quote-key="000001"] [data-field="w3:changePct"]').title, /因子/);
  change(ui, '[data-quote-adjust]', 'hfq'); await settled(ui);
  assert.equal(ui.$('#adjustment').value, 'hfq');
  assert.equal(requests(ui, '/api/quotes/analysis/jobs').at(-1).body.adjust, 'hfq');
  assert.deepEqual(ui.errors, []);
});

test('historical quote outside minute/daily history loads a bounded local daily window and pins the chosen date', async t => {
  const target = '2025-12-31';
  const ui = setup(t, req => {
    const quote = quotes(req); if (quote) return quote;
    if (req.route === '/api/quotes/calendar') return jsonResponse({ dates: [target, ...dates], asOf: '2026-10-17T16:00:00+08:00' });
    if (req.route === '/api/quotes/history/000001') return jsonResponse({ ...stocks[0], meta: { period: 'day', historyDays: 3840, quoteDate: target },
      bars: [[target, '15:00', 10, 11, 9, 10, 100]] });
    return allTimeframesFixture(req);
  }, null, favorites); await ready(ui); key(ui, 'F6'); await settled(ui);
  change(ui, '[data-quote-date]', target); await settled(ui); key(ui, 'Enter');
  await waitFor(() => ui.$('.stock-view')?.stockData.meta.quoteDate === target && ui.$('.chart-date-cursor')?.dataset.cursorDate === target);
  assert.equal(ui.window.document.body.dataset.workspaceView, 'chart');
  assert.match(ui.$('#data-status').textContent, /已切换日线并定位/);
  assert.equal(requests(ui, '/api/quotes/history/000001').length, 1);
  assert.deepEqual(ui.errors, []);
});

test('calendar failure shows reasons without silently mixing latest quotes into a historical date', async t => {
  const ui = setup(t, req => {
    if (req.route === '/api/quotes/calendar') return jsonResponse({ error: '日历不可用' }, 422);
    return quotes(req);
  }, null, favorites); await ready(ui); key(ui, 'F6'); await settled(ui);
  assert.equal(requests(ui, '/api/quotes/query').length, 0);
  assert.match(ui.$('[data-quote-status]').textContent, /日历/);
  assert.match(ui.$('[data-field="latest"]').title, /日历/);
  assert.deepEqual(ui.errors, []);
});

test('view and column changes and returning to the quote workspace reuse the existing snapshot', async t => {
  const ui = setup(t, quotes, null, favorites); await ready(ui); key(ui, 'F6'); await settled(ui);
  const counts = () => ['/api/quotes/calendar', '/api/quotes/query', '/api/quotes/analysis/jobs'].map(route => requests(ui, route).length);
  const initial = counts();
  assert.deepEqual(initial, [1, 1, 1]);
  change(ui, '[data-quote-view]', 'basic'); await settled(ui);
  change(ui, '[data-quote-view]', 'all'); await settled(ui);
  ui.$('[data-quote-visible="amplitude"]').click(); await settled(ui);
  ui.$('[data-quote-visible="amplitude"]').click(); await settled(ui);
  assert.deepEqual(counts(), initial);
  key(ui, 'Escape'); await ready(ui); key(ui, 'F6'); await settled(ui);
  assert.deepEqual(counts(), initial);
  ui.$('[data-quote-refresh]').click(); await settled(ui);
  assert.deepEqual(counts(), [2, 2, 2]);
  assert.deepEqual(ui.errors, []);
});

test('column filter dialog preserves keyboard context, updates quote selection and saves numeric rules', async t => {
  const ui = setup(t, quotes, null, favorites); await ready(ui); key(ui, 'F6'); await settled(ui);
  const initial = requests(ui, '/api/quotes/query').length;
  ui.$('[data-quote-filter-open="changePct"]').click();
  assert.equal(ui.$('[data-quote-filter-dialog]').open, true);
  key(ui, 'Escape');
  assert.equal(ui.window.document.body.dataset.workspaceView, 'quotes');
  ui.$('[data-quote-filter-value]').value = '1';
  ui.$('[data-quote-filter-form]').dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));
  assert.equal(ui.window.document.querySelectorAll('[data-quote-key]').length, 0);
  assert.match(ui.$('.quotes-empty').textContent, /没有股票符合/);
  assert.equal(ui.$('[data-quote-selection]').textContent, '选择股票或指数');
  await waitFor(() => JSON.parse(ui.window.localStorage.getItem('kline30.page-preferences.v1'))?.quotes?.filters?.changePct?.value === 1);
  ui.$('[data-quote-filter-clear]').click(); key(ui, 'ArrowDown');
  assert.equal(ui.$('[data-quote-key="000002"]').getAttribute('aria-selected'), 'true');
  assert.equal(requests(ui, '/api/quotes/query').length, initial);
  assert.deepEqual(ui.errors, []);
});
