const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, jsonResponse, indicators, year, savedPreferences } = require('./ui-fixture.cjs');

function fixture(req) {
  return allTimeframesFixture(req)?.json().then(data => {
    const closes = [10, 10, 10, 12, 15, 19, 24, 23, 21, 18];
    data.bars = data.bars.map((row, i) => {
      const c = closes[i % closes.length];
      return [row[0], row[1], c - 1, c + 2, c - 2, c, 100];
    });
    return jsonResponse(data);
  });
}
const storage = () => ({
  'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day', adjustment: 'none' }),
  'kline30.chart-indicators.v3': JSON.stringify({ ...indicators.defaults(),
    dailyParameters: { ...indicators.defaults().dailyParameters, regression: { period: 3, period2: 5 } } })
});
const ready = ui => waitFor(() => ui.$('[data-bar-index]') && ui.$('#app').getAttribute('aria-busy') === 'false');
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const line = (ui, key) => ui.$(`[data-regression-line="${key}"]`);
const values = (ui, key = 1) => ['count', 'change', 'amplitude'].map(field => line(ui, key).querySelector(`[data-regression-run-${field}]`).textContent);
const point = (ui, i) => ui.$(`[data-bar-index="${i}"]`).dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));

test('top regression summaries follow the cursor, keyboard and clear with exact run returns and amplitudes', async t => {
  const ui = setup(t, fixture, null, storage()); await ready(ui);
  assert.equal(ui.window.document.querySelectorAll('.stock-heading .regression-run').length, 2);
  assert.equal(line(ui, 1).dataset.regressionPeriod, '3'); assert.equal(line(ui, 2).dataset.regressionPeriod, '5');
  assert.deepEqual(values(ui), ['连续线下 3天', '-18.18%', '40.91%']);
  const reads = ui.requests.length;
  point(ui, 6);
  assert.deepEqual(values(ui), ['连续线上 4天', '+118.18%', '145.45%']);
  assert.match(line(ui, 1).title, /首根开盘/);
  ui.$('.chart-scroll').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  assert.deepEqual(values(ui), ['连续线下 1天', '+4.55%', '18.18%']);
  ui.$('.chart-scroll').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.deepEqual(values(ui), ['连续线下 3天', '-18.18%', '40.91%']);
  point(ui, 1); assert.deepEqual(values(ui), ['—', '—', '—']);
  point(ui, 2); assert.deepEqual(values(ui), ['贴线 · 0天', '—', '—']);
  assert.equal(ui.requests.length, reads); assert.deepEqual(ui.errors, []);
});

test('zoom preserves full run history, hidden slots clear values, and refresh restores configured regressions', async t => {
  const ui = setup(t, fixture, null, storage()); await ready(ui);
  const expected = values(ui);
  ui.$('[data-days="1"]').click(); await frame(ui);
  assert.deepEqual(values(ui), expected);
  ui.$('.hide-all').click(); await frame(ui);
  assert.deepEqual(values(ui), ['—', '—', '—']);
  ui.$('.show-all').click(); await frame(ui);
  assert.deepEqual(values(ui), expected);
  const restored = setup(t, fixture, null, savedPreferences(ui)); await ready(restored);
  assert.deepEqual(values(restored), expected);
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('regression input prices, applied periods and timeframe units stay synchronized with the main chart', async t => {
  const saved = storage(), settings = JSON.parse(saved['kline30.chart-indicators.v3']);
  settings.priceSources = { default: 'original', overrides: { regression: { price: 'high', price2: 'low' } } };
  saved['kline30.chart-indicators.v3'] = JSON.stringify(settings);
  const ui = setup(t, fixture, null, saved); await ready(ui);
  assert.match(line(ui, 1).textContent, /最高价/); assert.match(line(ui, 2).textContent, /最低价/);
  assert.deepEqual(values(ui), ['连续线下 8天', '+100.00%', '200.00%']);
  const main = ui.$('.main-indicator-select'); main.value = 'regression'; main.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  const input = ui.$('.indicator-regression-period'); input.value = '6'; input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  ui.$('.indicator-apply').click();
  await waitFor(() => line(ui, 1).dataset.regressionPeriod === '6');
  for (const [period, unit] of [['week', '周'], ['month', '月'], ['30', '天']]) {
    ui.$(`.chart-period-button[data-period="${period}"]`).click();
    await ready(ui);
    assert.match(values(ui)[0], new RegExp(unit));
    if (period === '30') assert.match(values(ui)[0], /根/);
  }
  assert.deepEqual(ui.errors, []);
});
