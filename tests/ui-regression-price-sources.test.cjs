const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, savedPreferences, jsonResponse } = require('./ui-fixture.cjs');
function fixture(req) {
  const response = allTimeframesFixture(req);
  return response?.json().then(data => {
    const closes = [10, 12, 11, 15, 14, 13, 16], opens = [10, 12, 12, 13, 15, 12, 16];
    data.bars = data.bars.map((row, i) => {
      const c = closes[i % closes.length], o = opens[i % opens.length];
      return [row[0], row[1], o, Math.max(o, c) + 1, Math.min(o, c) - 1, c, 100, 1000];
    });
    return jsonResponse(data);
  });
}
const ready = ui => ui.$('[data-bar-index]') && ui.$('#app').getAttribute('aria-busy') === 'false';
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const body = (ui, i) => ui.$(`[data-candle-body-index="${i}"]`);
const paint = node => node.getAttribute('fill') === 'none' ? node.getAttribute('stroke') : node.getAttribute('fill');
const direction = color => color === '#91a1b8' ? 0 : parseInt(color.slice(1, 3), 16) > parseInt(color.slice(3, 5), 16) ? 1 : -1;
const saved = ui => JSON.parse(ui.window.localStorage.getItem('kline30.chart-indicators.v3'));
async function change(ui, selector, value) {
  const node = ui.$(selector); node.value = String(value); node.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await frame(ui);
}

test('all five regression rules synchronize candle, wick and amount colors across candle styles', async t => {
  const ui = setup(t, fixture, null); await waitFor(() => ready(ui));
  const requests = ui.requests.length, viewport = ui.$('.stock-view').getDateWindow();
  await change(ui, '.candle-color-select', 'regression'); await change(ui, '.candle-regression-period', 3);
  assert.equal(ui.$('.candle-regression-settings').hidden, false);
  assert.equal(ui.$('.candle-regression-basis').options.length, 5);
  const expected = { price: [0, 0, -1, 1, -1, 0, 1], open: [0, 0, 1, -1, 1, -1, 1],
    high: [0, 0, 1, 1, 1, 1, 1], low: [0, 0, -1, -1, -1, -1, -1], slope: [0, 0, 0, 1, 1, -1, 1] };
  for (const [basis, directions] of Object.entries(expected)) {
    await change(ui, '.candle-regression-basis', basis);
    for (const style of ['solid', 'upHollow', 'hollow']) {
      ui.$(`[data-candle-style="${style}"]`).click(); await frame(ui);
      for (let i = 0; i < directions.length; i++) {
        const color = paint(body(ui, i));
        assert.equal(body(ui, i).dataset.colorRegressionBasis, basis);
        assert.equal(body(ui, i).dataset.colorRegressionPeriod, '3');
        assert.equal(direction(color), directions[i], `${basis}/${style}/${i}`);
        assert.equal(ui.$(`[data-candle-wick-index="${i}"]`).getAttribute('stroke'), color);
        assert.equal(paint(ui.$(`[data-volume-bar-index="${i}"]`)), color);
      }
    }
    ui.$('[data-bar-index="4"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    const label = ui.$('.candle-regression-basis').selectedOptions[0].textContent;
    assert.ok(ui.$('.regression-color-legend').textContent.includes(label));
    assert.ok(ui.$('.tooltip').textContent.includes(label));
    assert.doesNotMatch(ui.$('.tooltip').textContent, /undefined|NaN/);
  }
  const color = paint(body(ui, 4));
  ui.$('[data-sub-mode="amount"]').click(); await frame(ui);
  assert.equal(paint(ui.$('[data-amount-bar-index="4"]')), color);
  await change(ui, '.candle-color-style', 'whole');
  assert.equal(paint(body(ui, 4)), color);
  assert.equal(ui.requests.length, requests);
  assert.deepEqual(ui.$('.stock-view').getDateWindow(), viewport);
  assert.deepEqual(ui.errors, []);
});

test('price rules restore from schemes and reload; invalid periods retain the last valid result', async t => {
  const ui = setup(t, fixture, null); await waitFor(() => ready(ui));
  await change(ui, '.candle-color-select', 'regression'); await change(ui, '.candle-regression-period', 3);
  for (const basis of ['open', 'high', 'low']) {
    await change(ui, '.candle-regression-basis', basis);
    const color = paint(body(ui, 4));
    for (const n of ['', 0, 1, 1.5, 12001]) {
      await change(ui, '.candle-regression-period', n);
      assert.match(ui.$('.candle-regression-status').textContent, /2—12000.*保留上次有效/);
      assert.equal(saved(ui).colorRegressionPeriod, 3);
      assert.equal(paint(body(ui, 4)), color);
    }
    await change(ui, '.candle-regression-period', 3);
    ui.$('.scheme-name').value = '回归' + basis; ui.$('.scheme-save').click();
    await change(ui, '.candle-regression-basis', 'price'); await change(ui, '.candle-regression-period', 5);
    ui.$('.scheme-restore').click();
    await waitFor(() => ready(ui) && ui.$('.scheme-status').textContent.includes('方案已恢复'));
    assert.equal(ui.$('.candle-regression-basis').value, basis);
    assert.equal(ui.$('.candle-regression-period').value, '3');
    const restored = setup(t, fixture, null, savedPreferences(ui)); await waitFor(() => ready(restored));
    assert.equal(restored.$('.candle-regression-basis').value, basis);
    assert.equal(restored.$('.candle-regression-period').value, '3');
    assert.deepEqual(restored.errors, []);
  }
  ui.$('.indicator-reset').click(); await frame(ui);
  assert.equal(saved(ui).colorRegressionBasis, 'price'); assert.equal(saved(ui).colorRegressionPeriod, 20);
  assert.equal(ui.$('.candle-regression-settings').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('new comparison prices keep their rules and bar-count periods across chart timeframes', async t => {
  const ui = setup(t, fixture, null); await waitFor(() => ready(ui));
  ui.$('[data-color-mode="regression"]').click(); await frame(ui);
  await change(ui, '.candle-regression-period', 3);
  for (const period of ['day', 'week', 'month', '30', 'cycle']) {
    if (period === 'cycle') ui.$('[data-cycle-toggle]').click(); else ui.$(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.meta.period === period);
    for (const [basis, expected] of [['open', 1], ['high', 1], ['low', -1]]) {
      await change(ui, '.candle-regression-basis', basis);
      assert.equal(body(ui, 0).dataset.colorRegressionPeriod, '3');
      assert.equal(body(ui, 0).dataset.colorRegressionBasis, basis);
      if (period !== 'cycle') assert.equal(direction(paint(body(ui, 4))), expected);
      assert.doesNotMatch(ui.$('.chart-svg').innerHTML, /NaN|Infinity/);
    }
  }
  assert.deepEqual(ui.errors, []);
});
