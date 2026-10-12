const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, stocks, dates, savedPreferences, indicators, allTimeframesFixture } = require('./ui-fixture.cjs');

const preferences = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
function fixture(prices = [10, 20, 40]) {
  return req => {
    if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return;
    const period = new URL(req.url, 'http://localhost').searchParams.get('period');
    if (period !== 'day') return allTimeframesFixture(req);
    return jsonResponse({ ...stocks.find(row => row.key === req.route.split('/').at(-1)), meta: { period: 'day' },
      bars: prices.map((c, i) => [dates[i], '15:00', c, c * 1.1, c * .9, c, 100]),
      previousCloses: Object.fromEntries(prices.map((c, i) => [dates[i], { date: dates[Math.max(0, i - 1)], close: i ? prices[i - 1] : c / 2 }])) });
  };
}
function changeScale(ui, value) {
  const input = ui.$('[data-price-scale]');
  input.value = value; input.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
}

test('logarithmic Kline prices give equal percentage moves equal height while preserving candles, subcharts and requests', async t => {
  const ui = setup(t, fixture(), null, preferences), { $, window } = ui;
  await waitFor(() => $('.chart-svg')?.dataset.priceScale === 'linear' && $('#app').getAttribute('aria-busy') === 'false');
  const view = $('.stock-view'), original = JSON.stringify(view.stockData.bars), reads = ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
  const positions = () => [0, 1, 2].map(index => Number($(`[data-candle-body-index="${index}"]`).getAttribute('y')));
  const linear = positions(), sub = $('.chart-svg g[data-sub-pane]').outerHTML;
  assert.ok(Math.abs((linear[1] - linear[2]) / (linear[0] - linear[1]) - 2) < 1e-10);
  view.focusBar(2);
  const reading = $('.tooltip').textContent;
  changeScale(ui, 'log');
  await waitFor(() => $('.chart-svg').dataset.priceScale === 'log');
  const log = positions();
  assert.ok(Math.abs(log[0] - log[1] - (log[1] - log[2])) < 1e-8);
  const ticks = [...window.document.querySelectorAll('[data-price-axis-tick]')].map(node => Number(node.dataset.priceAxisTick));
  const ratio = ticks[1] / ticks[0];
  assert.ok(ticks.slice(1).every((value, i) => Math.abs(value / ticks[i] - ratio) < 1e-10));
  assert.equal($('.stock-view'), view);
  assert.equal(JSON.stringify(view.stockData.bars), original);
  assert.equal($('.chart-svg g[data-sub-pane]').outerHTML, sub);
  assert.equal($('.tooltip').textContent, reading);
  assert.equal(ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length, reads);
  assert.match($('[data-price-axis-label]').textContent, /对数/);
  changeScale(ui, 'linear');
  await waitFor(() => $('.chart-svg').dataset.priceScale === 'linear');
  assert.deepEqual(positions(), linear);
  assert.deepEqual(ui.errors, []);
});

test('log price scale persists in browser and schemes, defaults old schemes to linear and supports composite candles', async t => {
  const ui = setup(t, fixture(), null, preferences), { $, window } = ui;
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  changeScale(ui, 'log'); await waitFor(() => $('.chart-svg').dataset.priceScale === 'log');
  $('.scheme-name').value = '对数价格'; $('.scheme-save').click();
  const record = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  assert.equal(record.settings.chart.priceScale, 'log');
  const stored = savedPreferences(ui);
  assert.equal(JSON.parse(stored['kline30.page-preferences.v1']).priceScale, 'log');
  const reopened = setup(t, fixture(), null, stored);
  await waitFor(() => reopened.$('.chart-svg')?.dataset.priceScale === 'log');
  assert.equal(reopened.$('[data-price-scale]').value, 'log');
  changeScale(ui, 'linear'); await waitFor(() => $('.chart-svg').dataset.priceScale === 'linear');
  $('.scheme-restore').click(); await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复'));
  await waitFor(() => $('.chart-svg').dataset.priceScale === 'log');
  $('[data-cycle-toggle]').click();
  await waitFor(() => $('.stock-view').stockData.cycleContext && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal($('.chart-svg').dataset.priceScale, 'log');
  assert.ok($('[data-cycle-candle-count-index]'));
  delete record.settings.chart.priceScale;
  const legacy = setup(t, fixture(), null, { 'kline30.page-preferences.v1': JSON.stringify({ ...JSON.parse(preferences['kline30.page-preferences.v1']), priceScale: 'log' }),
    'kline30.research-schemes.v1': JSON.stringify([record]) });
  await waitFor(() => legacy.$('.chart-svg')?.dataset.priceScale === 'log');
  legacy.$('.scheme-list').value = record.id;
  legacy.$('.scheme-list').dispatchEvent(new legacy.window.Event('change', { bubbles: true })); legacy.$('.scheme-restore').click();
  await waitFor(() => legacy.$('.scheme-status').textContent.includes('方案已恢复'));
  assert.equal(legacy.$('[data-price-scale]').value, 'linear');
  assert.deepEqual([...ui.errors, ...reopened.errors, ...legacy.errors], []);
});

test('nonpositive price overlays are omitted from logarithmic geometry without changing actual overlay values', async t => {
  const settings = indicators.defaults(); settings.records.enabled = false; settings.overlays = ['boll']; settings.dailyParameters.boll.period = 2;
  const ui = setup(t, fixture([10, 100, 1000]), null, { ...preferences, 'kline30.chart-indicators.v3': JSON.stringify(settings) }), { $, window } = ui;
  await waitFor(() => $('[data-main-indicator="bolllower"]'));
  changeScale(ui, 'log'); await waitFor(() => $('.chart-svg').dataset.priceScale === 'log');
  for (const node of window.document.querySelectorAll('.chart-svg path')) assert.doesNotMatch(node.getAttribute('d'), /NaN|Infinity/);
  assert.equal($('[data-main-indicator="bolllower"]').getAttribute('d'), '');
  assert.ok($('[data-main-indicator="bollupper"]').getAttribute('d').startsWith('M'));
  assert.deepEqual(ui.errors, []);
});
