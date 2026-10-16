const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, savedPreferences, tradingFixture, tradingStorage, tradingEngine, stocks, dates, times, year } = require('./ui-fixture.cjs');
const change = (ui, selector, value) => {
  const input = ui.$(selector); assert.ok(input, selector);
  input.value = value; input.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
};
const chartSource = '#chart-indicators [data-price-default]';
const chartRole = (kind, role = 'price') => `#chart-indicators [data-price-kind="${kind}"][data-price-role="${role}"]`;

test('global and role overrides survive reload, schemes and reset independently of periods', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  change(ui, chartSource, 'open'); change(ui, chartRole('regression', 'price2'), 'low'); change(ui, chartRole('kdj', 'high'), 'inherit');
  assert.equal($('#chart-indicators [data-price-effective="kdj:high"]').textContent, '实际：开盘价');
  $('.scheme-name').value = '价格来源方案'; $('.scheme-save').click();
  $('.indicator-reset').click();
  assert.equal($(chartSource).value, 'original'); assert.equal($(chartRole('regression', 'price2')).value, 'inherit');
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复'));
  assert.equal($(chartSource).value, 'open'); assert.equal($(chartRole('regression', 'price2')).value, 'low');
  const restored = setup(t, undefined, undefined, savedPreferences(ui));
  await waitFor(() => restored.$('.chart-svg'));
  assert.equal(restored.$(chartSource).value, 'open'); assert.equal(restored.$(chartRole('kdj', 'high')).value, 'inherit');
  restored.$('#chart-indicators .price-source-reset').click();
  assert.equal(restored.$(chartSource).value, 'original');
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('whole-source candle, volume and amount colors agree per bar and fixed opening presets keep their meaning', async t => {
  const ui = setup(t, req => {
    if (req.route !== '/api/stocks/000001') return;
    return jsonResponse({ ...stocks[0], bars: dates.flatMap(date => times.map((time, i) => [date, time, 11, 13, 9 + i * .2, 12, 100, 1000])),
      previousCloses: Object.fromEntries(dates.map(date => [date, { date: `${year}-01-02`, close: 10, open: 10, high: 11, low: 9 }])), meta: { period: '30' } });
  }), { $, window } = ui;
  await waitFor(() => $('[data-candle-body-index]'));
  change(ui, chartSource, 'low'); change(ui, '.candle-color-style', 'whole');
  await waitFor(() => $('[data-candle-body-index]')?.dataset.colorComparisonValue === '9');
  const body = $('[data-candle-body-index]'), index = body.dataset.candleBodyIndex;
  const volume = $(`[data-volume-bar-index="${index}"]`);
  assert.equal(body.getAttribute('fill'), volume.getAttribute('stroke'));
  assert.equal(body.dataset.colorComparisonValue, '9');
  const next = $(`[data-candle-body-index="${Number(index) + 1}"]`);
  assert.notEqual(next.getAttribute('fill'), body.getAttribute('fill'), 'same-day candles use their own selected price');
  $(`.sub-indicator-button[data-sub-mode="amount"]`).click();
  await waitFor(() => $(`[data-amount-bar-index="${index}"]`));
  assert.equal($(`[data-amount-bar-index="${index}"]`).getAttribute('stroke'), body.getAttribute('fill'));
  $(`[data-bar-index="${index}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
  assert.match($('.tooltip').textContent, /最低价 9.00/);
  assert.match($('.chart-legend').textContent, /整根按最低价/);
  $('.candle-color-button[data-color-mode="openVsPreviousOpen"]').click();
  await waitFor(() => body.dataset.colorComparisonValue === '11');
  assert.equal(body.dataset.colorComparisonValue, '11');
  $(`[data-bar-index="${index}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
  assert.match($('.tooltip').textContent, /开盘/);
  assert.deepEqual(ui.errors, []);
});

test('strategy prices import from chart, save independently and remain on exported strategy snapshots', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage(tradingEngine.template('breakout'))), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  change(ui, chartSource, 'high'); change(ui, chartRole('recordLow'), 'open');
  $('.trading-import').click();
  let saved = JSON.parse(window.localStorage.getItem('kline30.trading-system.v1'));
  assert.equal(saved.draft.parameters.priceSources.default, 'high');
  assert.equal(saved.draft.parameters.priceSources.overrides.recordLow.price, 'open');
  change(ui, '#trading-settings [data-price-default]', 'low');
  assert.equal($(chartSource).value, 'high');
  saved = JSON.parse(window.localStorage.getItem('kline30.trading-system.v1'));
  assert.equal(saved.draft.parameters.priceSources.default, 'low');
  assert.equal(saved.draft.entry.conditions[0].left, 'price:selected');
  $('.trading-run').click();
  await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  $('.trading-viewed-parameters').click();
  assert.match($('.trading-review-snapshot').textContent, /所选价格 · 最低价/);
  const restored = setup(t, tradingFixture, undefined, savedPreferences(ui));
  await waitFor(() => !restored.$('.trading-run').disabled);
  assert.equal(restored.$('#trading-settings [data-price-default]').value, 'low');
  assert.equal(restored.$(chartSource).value, 'high');
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});
