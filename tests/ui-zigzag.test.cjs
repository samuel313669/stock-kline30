const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, jsonResponse, dates, indicators, savedPreferences } = require('./ui-fixture.cjs');

const prices = [100, 110, 104.5, 99, 103.95, 105, 104, 97, 102, 101];
function fixture(req) {
  if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return;
  return allTimeframesFixture(req).json().then(data => jsonResponse({ ...data,
    bars: dates.map((date, i) => [date, '15:00', 100, Math.max(100, prices[i]) + 2, Math.min(100, prices[i]) - 2, prices[i], 100]),
    previousCloses: Object.fromEntries(dates.map(date => [date, { date: date.slice(0, 8) + '02', close: 100 }])) }));
}
const storage = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
const ready = ui => ui.$('[data-bar-index]') && ui.$('#app').getAttribute('aria-busy') === 'false';
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(() => ui.window.requestAnimationFrame(resolve)));
const path = (ui, pending = false) => ui.$(`[data-main-indicator="zigzag${pending ? 'Pending' : ''}"]`);

test('ZigZag is selectable, distinguishes provisional legs and updates parameters without price requests', async t => {
  const ui = setup(t, fixture, null, storage), { $, window } = ui;
  await waitFor(() => ready(ui));
  const reads = ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
  $('.main-indicator-select').value = 'zigzag';
  $('.main-indicator-select').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => path(ui)?.getAttribute('d').includes('L'));
  assert.equal($('[data-chart-overlay="zigzag"]').getAttribute('aria-pressed'), 'true');
  assert.equal(path(ui).getAttribute('stroke-dasharray'), 'none');
  assert.equal(path(ui, true).getAttribute('stroke-dasharray'), '5,4');
  assert.match($('.indicator-legend').textContent, /ZigZag 5%.*已确认.*待确认（可重绘）/);
  assert.match($('.main-indicator-description').textContent, /回补历史转折/);
  $('[data-bar-index="1"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.tooltip').textContent, /ZigZag 5%.*110\.00/);
  const before = path(ui).getAttribute('d');
  $('[data-parameter-group="zigzag"][data-parameter-field="deviation"]').value = '15';
  $('.main-parameter-editor .indicator-apply').click();
  await frame(ui);
  assert.notEqual(path(ui).getAttribute('d'), before);
  assert.match($('.indicator-legend').textContent, /ZigZag 15%/);
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).dailyParameters.zigzag.deviation, 15);
  $('[data-parameter-group="zigzag"]').value = '0';
  $('.main-parameter-editor .indicator-apply').click();
  assert.match($('.indicator-status').textContent, /转向幅度/);
  assert.match($('.indicator-legend').textContent, /ZigZag 15%/);
  assert.equal(ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length, reads);
  assert.deepEqual(ui.errors, []);
});

test('ZigZag supports combined overlays, source changes and cached stock restoration', async t => {
  const ui = setup(t, fixture, null, storage), { $, window } = ui;
  await waitFor(() => ready(ui));
  $('[data-chart-overlay="zigzag"]').click(); await waitFor(() => path(ui));
  const toggle = $('.chart-overlay[data-overlay="sma"]');
  toggle.checked = true; toggle.dispatchEvent(new window.Event('change', { bubbles: true })); await frame(ui);
  assert.ok(path(ui)); assert.ok($('[data-main-indicator="sma5"]'));
  const select = $('[data-price-kind="zigzag"][data-price-role="price"]');
  select.value = 'open'; select.dispatchEvent(new window.Event('change', { bubbles: true })); await frame(ui);
  assert.ok(!path(ui).getAttribute('d').includes('L'));
  assert.ok(path(ui, true).getAttribute('d').includes('L'));
  assert.match($('.indicator-legend').textContent, /ZigZag.*开盘价/);
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => ready(ui) && $('.stock-name h2').textContent === '股票乙');
  assert.ok(path(ui));
  $('.stock-nav[data-key="000001"]').click(); await waitFor(() => ready(ui) && $('.stock-name h2').textContent === '股票甲');
  assert.match($('.indicator-legend').textContent, /ZigZag.*开盘价/);
  assert.deepEqual(ui.errors, []);
});

const saved = ui => JSON.parse(ui.window.localStorage.getItem('kline30.chart-indicators.v3'));
function applyZigzag(ui, deviation, source) {
  ui.$('[data-zigzag-deviation]').value = String(deviation);
  if (source) ui.$('[data-zigzag-source]').value = source;
  ui.$('.zigzag-settings').dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));
}

test('visible ZigZag settings and legend shortcut edit threshold and price independently of the active subchart', async t => {
  const ui = setup(t, fixture, null, storage), { $, window } = ui;
  await waitFor(() => ready(ui));
  assert.equal($('.zigzag-settings').hidden, true);
  $('[data-chart-overlay="zigzag"]').click(); await waitFor(() => path(ui));
  assert.equal($('.zigzag-settings').hidden, false);
  assert.equal($('[data-zigzag-deviation]').value, '5');
  assert.equal($('[data-zigzag-source]').value, 'inherit');
  const reads = ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
  $('.sub-indicator-button[data-sub-mode="bodyChange"]').click(); await frame(ui);
  $('[data-zigzag-edit]').click();
  assert.equal($('#tool-tab-primary').getAttribute('aria-selected'), 'true');
  assert.equal(window.document.activeElement, $('[data-zigzag-deviation]'));
  const before = path(ui).getAttribute('d');
  applyZigzag(ui, 15, 'open'); await frame(ui);
  assert.equal(saved(ui).dailyParameters.zigzag.deviation, 15);
  assert.equal(saved(ui).priceSources.overrides.zigzag.price, 'open');
  assert.equal($('[data-price-kind="zigzag"][data-price-role="price"]').value, 'open');
  assert.equal($('[data-parameter-group="zigzag"]').value, '15');
  assert.notEqual(path(ui).getAttribute('d'), before);
  assert.match($('.zigzag-effective').textContent, /15%.*开盘价/);
  assert.match($('.indicator-legend').textContent, /ZigZag 15%.*开盘价/);
  // The generic editors and the direct form share the same saved values.
  $('[data-parameter-group="zigzag"]').value = '3'; $('.main-parameter-editor .indicator-apply').click();
  assert.equal($('[data-zigzag-deviation]').value, '3');
  const source = $('[data-price-kind="zigzag"][data-price-role="price"]');
  source.value = 'close'; source.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('[data-zigzag-source]').value, 'close');
  assert.equal(ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length, reads);
  $('[data-chart-overlay="zigzag"]').click(); await frame(ui);
  assert.equal($('.zigzag-settings').hidden, true);
  assert.equal($('[data-zigzag-edit]'), null);
  assert.deepEqual(ui.errors, []);
});

test('direct ZigZag edits isolate timeframe overrides, retain other indicators and survive schemes and reload', async t => {
  const settings = { ...indicators.defaults(), overlays: ['zigzag', 'sma'], periodOverrides: { '30': { ma: { periods: [3, 5] } } } };
  const ui = setup(t, allTimeframesFixture, null, { 'kline30.chart-indicators.v3': JSON.stringify(settings) }), { $, window } = ui;
  await waitFor(() => ready(ui));
  applyZigzag(ui, 2.5, 'high'); await frame(ui);
  assert.equal(saved(ui).periodOverrides['30'].zigzag.deviation, 2.5);
  assert.equal(saved(ui).dailyParameters.zigzag.deviation, 5);
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => ready(ui) && $('[data-zigzag-deviation]').value === '5');
  applyZigzag(ui, 8); await frame(ui);
  assert.equal(saved(ui).dailyParameters.zigzag.deviation, 8);
  assert.equal(saved(ui).periodOverrides['30'].zigzag.deviation, 2.5);
  assert.deepEqual(saved(ui).periodOverrides['30'].ma.periods, [3, 5]);
  $('.chart-period-button[data-period="30"]').click();
  await waitFor(() => ready(ui) && $('[data-zigzag-deviation]').value === '2.5');
  $('.scheme-name').value = 'ZigZag自定义参数'; $('.scheme-save').click();
  const snapshot = saved(ui);
  $('.indicator-reset').click(); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && path(ui));
  assert.deepEqual(saved(ui), snapshot);
  assert.equal($('[data-zigzag-deviation]').value, '2.5');
  assert.equal($('[data-zigzag-source]').value, 'high');
  const reopened = setup(t, allTimeframesFixture, null, savedPreferences(ui));
  await waitFor(() => ready(reopened) && path(reopened));
  assert.equal(reopened.$('[data-zigzag-deviation]').value, '2.5');
  assert.equal(reopened.$('[data-zigzag-source]').value, 'high');
  assert.deepEqual(saved(reopened), snapshot);
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
});

test('invalid ZigZag form drafts preserve saved values and valid thresholds apply with explicit submission', async t => {
  const ui = setup(t, fixture, null, storage), { $, window } = ui;
  await waitFor(() => ready(ui));
  $('[data-chart-overlay="zigzag"]').click(); await waitFor(() => path(ui));
  const snapshot = saved(ui), before = path(ui).getAttribute('d');
  for (const invalid of ['', 0, -1, 100]) {
    applyZigzag(ui, invalid, 'low'); await frame(ui);
    assert.deepEqual(saved(ui), snapshot);
    assert.equal(path(ui).getAttribute('d'), before);
    assert.match($('.zigzag-status').textContent, /转向幅度.*保留上次有效参数/);
  }
  $('[data-zigzag-deviation]').value = '2.5';
  $('.sub-indicator-button[data-sub-mode="macd"]').click(); await frame(ui);
  assert.equal($('[data-zigzag-deviation]').value, '2.5', 'unrelated rendering retains an unapplied draft');
  assert.equal(saved(ui).dailyParameters.zigzag.deviation, 5);
  applyZigzag(ui, 2.5, 'close'); await frame(ui);
  assert.equal(saved(ui).dailyParameters.zigzag.deviation, 2.5);
  assert.match($('.zigzag-status').textContent, /参数已应用/);
  assert.deepEqual(ui.errors, []);
});

const reading = ui => ui.$('[data-zigzag-cursor-return] [data-zigzag-change-pct]');
test('ZigZag cursor returns show signed gains, losses, zero, pivot time and retrospective confirmation in both locations', async t => {
  const ui = setup(t, fixture, null, storage), { $, window } = ui;
  await waitFor(() => ready(ui));
  $('[data-chart-overlay="zigzag"]').click(); await waitFor(() => path(ui));
  const reads = ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
  for (const [index, pivotIndex, expected, css] of [[4, 3, 5, 'up'], [2, 1, -5, 'down'], [1, 1, 0, 'flat']]) {
    $('.stock-view').focusBar(index);
    const node = reading(ui);
    assert.equal(node.dataset.zigzagPivotIndex, String(pivotIndex));
    assert.ok(Math.abs(Number(node.dataset.zigzagChangePct) - expected) < 1e-9);
    assert.ok(node.querySelector('b').classList.contains(css));
    assert.ok(node.textContent.includes(dates[pivotIndex] + ' 15:00'));
    assert.match(node.title, /当前收盘价÷转向点价格/);
    const detail = $('.tooltip [data-zigzag-change-pct]');
    assert.equal(detail.dataset.zigzagChangePct, node.dataset.zigzagChangePct);
    assert.equal(detail.dataset.zigzagPivotIndex, node.dataset.zigzagPivotIndex);
  }
  assert.match(reading(ui).textContent, /0.00%.*回溯确认/);
  assert.match(reading(ui).title, /光标时点之后确认/);
  $('.stock-view').focusBar(4);
  $('.range-preset[data-days="1"]').click(); await frame(ui);
  $('.stock-view').focusBar(4); // Locate the same candle in the smaller window; its pivot is offscreen.
  assert.ok(Math.abs(Number(reading(ui).dataset.zigzagChangePct) - 5) < 1e-9);
  assert.equal(ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length, reads);
  $('[data-chart-overlay="zigzag"]').click(); await frame(ui);
  assert.equal($('[data-zigzag-cursor-return]'), null);
  assert.equal($('.tooltip [data-zigzag-change-pct]'), null);
  assert.deepEqual(ui.errors, []);
});

test('ZigZag cursor compares actual close to the configured pivot price and recalculates after parameter changes', async t => {
  const ui = setup(t, fixture, null, storage), { $ } = ui;
  await waitFor(() => ready(ui));
  $('[data-chart-overlay="zigzag"]').click(); await waitFor(() => path(ui));
  applyZigzag(ui, 5, 'high'); await frame(ui);
  $('.stock-view').focusBar(2);
  const expected = (104.5 / 112 - 1) * 100;
  assert.ok(Math.abs(Number(reading(ui).dataset.zigzagChangePct) - expected) < 1e-9);
  assert.match(reading(ui).textContent, /最高价 112.00 → 收盘 104.50/);
  applyZigzag(ui, 5, 'open'); await frame(ui);
  assert.match(reading(ui).textContent, /涨跌幅 —.*暂无有效转向点/);
  assert.equal(reading(ui).dataset.zigzagPivotIndex, undefined);
  applyZigzag(ui, 15, 'close'); await frame(ui);
  $('.stock-view').focusBar(4);
  assert.equal(reading(ui).dataset.zigzagPivotIndex, undefined, 'no pivot is invented below the configured threshold');
  assert.deepEqual(ui.errors, []);
});

test('ZigZag readout keeps hidden and offscreen anchors and remains consistent when returning to a cached stock', async t => {
  const minuteFixture = req => {
    if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return;
    return allTimeframesFixture(req).json().then(data => jsonResponse({ ...data, bars: data.bars.map((row, i) => {
      const close = prices[i % prices.length];
      return [row[0], row[1], 100, Math.max(100, close) + 2, Math.min(100, close) - 2, close, 100];
    }) }));
  };
  const ui = setup(t, minuteFixture, null), { $, window } = ui;
  await waitFor(() => ready(ui));
  $('[data-chart-overlay="zigzag"]').click(); await waitFor(() => path(ui));
  $('.stock-view').focusBar(79);
  const expected = (101 / 97 - 1) * 100;
  assert.ok(Math.abs(Number(reading(ui).dataset.zigzagChangePct) - expected) < 1e-9);
  assert.equal(reading(ui).dataset.zigzagPivotIndex, '77');
  const hidden = [...window.document.querySelectorAll('.slot-toggle')].find(node => node.textContent.includes('14:00'));
  assert.ok(hidden); hidden.click();
  $('.range-preset[data-days="1"]').click(); await frame(ui);
  assert.ok(Math.abs(Number(reading(ui).dataset.zigzagChangePct) - expected) < 1e-9);
  assert.equal(reading(ui).dataset.zigzagPivotIndex, '77');
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => ready(ui) && $('.stock-name h2').textContent === '股票乙');
  $('.stock-nav[data-key="000001"]').click(); await waitFor(() => ready(ui) && $('.stock-name h2').textContent === '股票甲');
  $('.stock-view').focusBar(79);
  assert.ok(Math.abs(Number(reading(ui).dataset.zigzagChangePct) - expected) < 1e-9);
  assert.deepEqual(ui.errors, []);
});

test('a missing trading day clears the cursor anchor instead of measuring from the previous segment', async t => {
  const gapFixture = req => {
    if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return;
    return allTimeframesFixture(req).json().then(data => jsonResponse({ ...data, calendar: dates, bars: dates.flatMap((date, i) => {
      const close = i < 2 ? 100 + i * 10 : 100 + i * .1;
      return i === 2 ? [] : [[date, '15:00', close, close + 1, close - 1, close, 100]];
    }) }));
  };
  const ui = setup(t, gapFixture, null, storage), { $ } = ui;
  await waitFor(() => ready(ui));
  $('[data-chart-overlay="zigzag"]').click(); await waitFor(() => path(ui));
  $('.stock-view').focusBar(1);
  assert.equal(reading(ui).dataset.zigzagPivotIndex, '0');
  $('.stock-view').focusBar(2);
  assert.equal(reading(ui).dataset.zigzagPivotIndex, undefined);
  assert.match(reading(ui).textContent, /涨跌幅 —/);
  assert.match($('.tooltip [data-zigzag-change-pct]').textContent, /涨跌幅 —/);
  assert.deepEqual(ui.errors, []);
});
