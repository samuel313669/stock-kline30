const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, savedPreferences } = require('./ui-fixture.cjs');
function fixture(req) {
  const response = allTimeframesFixture(req);
  return response?.json().then(data => {
    const closes = [10, 12, 11, 15, 14, 13, 16];
    data.bars = data.bars.map((row, i) => {
      const c = closes[i % closes.length];
      return [row[0], row[1], c - .2, c + 1, c - 1, c, 100, 1000];
    });
    return new Response(JSON.stringify(data));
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

test('regression rules synchronize candle bodies, wicks and volume/amount across candle styles and preserve quotes and requests', async t => {
  const ui = setup(t, fixture, null); await waitFor(() => ready(ui));
  const requests = ui.requests.length, viewport = ui.$('.stock-view').getDateWindow();
  ui.$('[data-color-mode="regression"]').click(); await frame(ui);
  assert.equal(ui.$('.candle-regression-settings').hidden, false);
  assert.equal(ui.$('.candle-regression-period').value, '20');
  await change(ui, '.candle-regression-period', 3);
  for (const [basis, directions] of [['price', [0, 0, -1, 1, -1, 0, 1]], ['slope', [0, 0, 0, 1, 1, -1, 1]]]) {
    await change(ui, '.candle-regression-basis', basis);
    for (const style of ['solid', 'upHollow', 'hollow']) {
      ui.$(`[data-candle-style="${style}"]`).click(); await frame(ui);
      for (let i = 0; i < directions.length; i++) {
        const color = paint(body(ui, i));
        assert.equal(body(ui, i).dataset.colorReferenceKind, 'regression');
        assert.equal(body(ui, i).dataset.colorRegressionBasis, basis);
        assert.equal(body(ui, i).dataset.colorRegressionPeriod, '3');
        assert.equal(direction(color), directions[i], `${basis}/${style}/${i}`);
        assert.equal(ui.$(`[data-candle-wick-index="${i}"]`).getAttribute('stroke'), color);
        assert.equal(paint(ui.$(`[data-volume-bar-index="${i}"]`)), color);
      }
    }
    ui.$('[data-bar-index="4"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    assert.match(ui.$('.regression-color-legend').textContent, new RegExp(basis === 'price' ? '收盘价与回归线比较' : '回归线方向'));
    assert.match(ui.$('.tooltip').textContent, /配色：回归线 · 3根/);
  }
  const color = paint(body(ui, 4));
  ui.$('[data-chart-sub="amount"]').click(); await frame(ui);
  assert.equal(paint(ui.$('[data-amount-bar-index="4"]')), color);
  ui.$('[data-chart-backgrounds]').click(); await frame(ui);
  assert.equal(paint(body(ui, 4)), color);
  assert.equal(ui.requests.length, requests);
  assert.deepEqual(ui.$('.stock-view').getDateWindow(), viewport);
  assert.deepEqual(ui.errors, []);
});

test('invalid regression settings preserve the last valid result and rules/periods restore through schemes and refresh', async t => {
  const ui = setup(t, fixture, null); await waitFor(() => ready(ui));
  await change(ui, '.candle-color-select', 'regression');
  await change(ui, '.candle-regression-period', 3); await change(ui, '.candle-regression-basis', 'slope');
  const color = paint(body(ui, 4));
  for (const n of ['', 0, 1, 1.5, 12001]) {
    await change(ui, '.candle-regression-period', n);
    assert.match(ui.$('.candle-regression-status').textContent, /2—12000.*保留上次有效/);
    assert.equal(saved(ui).colorRegressionPeriod, 3);
    assert.equal(paint(body(ui, 4)), color);
  }
  await change(ui, '.candle-regression-period', 3);
  ui.$('.scheme-name').value = '回归线方向'; ui.$('.scheme-save').click();
  await change(ui, '.candle-regression-period', 5); await change(ui, '.candle-regression-basis', 'price');
  ui.$('.scheme-restore').click();
  await waitFor(() => ready(ui) && ui.$('.scheme-status').textContent.includes('方案已恢复'));
  assert.equal(ui.$('.candle-regression-period').value, '3');
  assert.equal(ui.$('.candle-regression-basis').value, 'slope');
  const reopened = setup(t, fixture, null, savedPreferences(ui)); await waitFor(() => ready(reopened));
  assert.equal(saved(reopened).colorRegressionBasis, 'slope');
  assert.equal(saved(reopened).colorRegressionPeriod, 3);
  assert.equal(body(reopened, 4).dataset.colorReferenceKind, 'regression');
  ui.$('.chart-scroll').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'c', altKey: true, shiftKey: true, bubbles: true, cancelable: true }));
  assert.equal(ui.$('.candle-color-select').value, 'aboveMa');
  ui.$('.chart-scroll').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'c', altKey: true, bubbles: true, cancelable: true }));
  assert.equal(ui.$('.candle-color-select').value, 'regression');
  assert.deepEqual(ui.errors, []); assert.deepEqual(reopened.errors, []);
});

test('regression controls and stored candle counts apply across minute, daily, weekly, monthly and cycle views without future repainting', async t => {
  const ui = setup(t, fixture, null); await waitFor(() => ready(ui));
  await change(ui, '.candle-color-select', 'regression'); await change(ui, '.candle-regression-period', 3);
  for (const p of ['day', 'week', 'month', '30', 'cycle']) {
    if (p === 'cycle') ui.$('[data-cycle-toggle]').click(); else ui.$(`.chart-period-button[data-period="${p}"]`).click();
    await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.meta.period === p);
    assert.equal(body(ui, 0).dataset.colorRegressionPeriod, '3');
    assert.equal(body(ui, 0).dataset.colorReferenceKind, 'regression');
    if (p !== 'cycle') assert.equal(direction(paint(body(ui, 4))), -1);
    assert.doesNotMatch(ui.$('.chart-svg').innerHTML, /NaN|Infinity/);
  }
  assert.deepEqual(ui.errors, []);
});
