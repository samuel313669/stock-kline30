const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, year, stocks, jsonResponse, allTimeframesFixture, savedPreferences,
  tradingFixture, tradingStorage, tradingEngine } = require('./ui-fixture.cjs');
const storageKey = 'kline30.chart-indicators.v3';
const rows = Array.from({ length: 60 }, (_, i) => {
  const date = new Date(Date.UTC(Number(year), 0, 5 + i)).toISOString().slice(0, 10);
  const close = i < 30 ? 10 + i * .4 : 30 - (i - 30) * .3;
  const volume = i < 30 ? 100 + i * 10 : 500 - (i - 30) * 10;
  return [date, '15:00', close - .15, close + .3, close - .3, close, volume, volume * close];
});
function fixture(req) {
  if (req.route !== '/api/stocks/000001' || new URL(req.url, 'http://localhost').searchParams.get('period') !== 'day') return allTimeframesFixture(req);
  return jsonResponse({ ...stocks[0], meta: { period: 'day' }, bars: rows, dailyBars: rows,
    previousCloses: Object.fromEntries(rows.map((row, i) => [row[0], { date: i ? rows[i - 1][0] : `${year}-01-02`, close: i ? rows[i - 1][5] : 10 }])),
    signalContext: { dates: rows.map(row => row[0]), priorFiveReturns: Object.fromEntries(rows.map((row, i) => [row[0], {
      returnPct: i >= 6 ? (rows[i - 1][5] / rows[i - 6][5] - 1) * 100 : null, reason: i < 6 ? '历史样本不足' : null }])) } });
}
function storage() {
  let settings = indicators.defaults();
  settings.subPanes[0].subIndicator = 'volume'; settings.subIndicator = 'volume';
  settings = indicators.updateSubPane(settings, 2, { subIndicator: 'changeAmplitude', visible: true,
    changeAmplitudeTop: { mode: 'both', percent: 30 } });
  return { [storageKey]: JSON.stringify(settings),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
}
async function ready(ui) {
  await waitFor(() => ui.$('[data-candle-body-index]') && ui.$('#app').getAttribute('aria-busy') === 'false');
}
async function toggle(ui, value, sidebar = false) {
  if (sidebar) {
    const input = ui.$('.chart-background-enabled'); input.checked = value;
    input.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  } else if ((ui.$('[data-chart-backgrounds]').getAttribute('aria-pressed') === 'true') !== value) ui.$('[data-chart-backgrounds]').click();
  await waitFor(() => ui.$('[data-background-layer="records"]').getAttribute('display') === (value ? 'inline' : 'none'));
}
const layers = ui => [...ui.window.document.querySelectorAll('[data-background-layer]')];
function assertVisibility(ui, visible) {
  assert.ok(layers(ui).length >= 2);
  for (const layer of layers(ui)) {
    assert.equal(layer.getAttribute('display'), visible ? 'inline' : 'none');
    assert.equal(layer.getAttribute('aria-hidden'), String(!visible));
  }
  assert.equal(ui.$('[data-chart-backgrounds]').getAttribute('aria-pressed'), String(visible));
  assert.equal(ui.$('[data-chart-backgrounds]').textContent, '背景色块：' + (visible ? '开' : '关'));
  assert.equal(ui.$('.chart-background-enabled').checked, visible);
  assert.equal(ui.$('.gap-up-dot').parentElement.hidden, false);
  assert.equal(ui.$('.gap-down-dot').parentElement.hidden, false);
}

test('background switch hides record and signal blocks while keeping independent gaps without changing data, calculations, geometry or gap selection', async t => {
  const ui = setup(t, fixture, null, storage()), { $, window } = ui;
  await ready(ui);
  $('.stock-view').setDateWindow(20, 20); await waitFor(() => $('.zoom-size').textContent.startsWith('20 /'));
  for (const type of ['high', 'low', 'volumeHigh', 'volumeLow']) assert.ok($(`.chart-svg [data-record-type="${type}"]`), type);
  assert.ok($('[data-record-label]')); assert.ok($('[data-gap-band]')); assert.ok($('[data-gap-label]'));
  assert.ok($('[data-sub-signal-band]')); assert.ok($('[data-sub-signal-label]'));
  $('[data-gap-index] button').click();
  $('.stock-view').focusBar(30);
  await waitFor(() => $('.chart-date-cursor')?.dataset.cursorDate === rows[30][0]);
  const requests = ui.requests.length, settings = JSON.parse(window.localStorage.getItem(storageKey));
  const before = JSON.stringify($('.stock-view').captureState()), cursor = $('.chart-date-cursor').dataset.cursorDate;
  const candle = $('[data-candle-body-index="30"]'), candleAttrs = candle.outerHTML, histogram = $('[data-sub-histogram-index]')?.outerHTML;
  const axes = [...window.document.querySelectorAll('[data-price-axis-tick], [data-sub-axis-pane]')].map(node => node.outerHTML);
  const gap = $('[data-gap-band]'), gapAttrs = gap.outerHTML, active = $('.gap-location').textContent;
  const signal = $('[data-sub-signal-index]'), record = $('.chart-svg [data-record-type="high"]');
  const readings = $('[data-tooltip-sub-pane="2"]').textContent, calculations = { main: 0, sub: 0 };
  for (const [name, field] of [['calculateMain', 'main'], ['calculateSub', 'sub']]) {
    const original = window.KlineIndicators[name]; window.KlineIndicators[name] = (...args) => { calculations[field]++; return original(...args); };
  }
  assertVisibility(ui, true);
  for (const [visible, sidebar] of [[false, false], [true, true], [false, true], [true, false]]) {
    await toggle(ui, visible, sidebar); assertVisibility(ui, visible);
    assert.equal($('.record-legend').hidden, !visible);
    assert.equal($('[data-candle-body-index="30"]'), candle); assert.equal(candle.outerHTML, candleAttrs);
    assert.equal($('[data-sub-histogram-index]')?.outerHTML, histogram);
    assert.deepEqual([...window.document.querySelectorAll('[data-price-axis-tick], [data-sub-axis-pane]')].map(node => node.outerHTML), axes);
    assert.equal($('[data-gap-band]'), gap); assert.equal(gap.outerHTML, gapAttrs);
    assert.equal($('[data-sub-signal-index]'), signal); assert.equal($('.chart-svg [data-record-type="high"]'), record);
    assert.equal($('.gap-location').textContent, active); assert.equal($('.chart-date-cursor').dataset.cursorDate, cursor);
    assert.equal(JSON.stringify($('.stock-view').captureState()), before);
    assert.equal($('[data-tooltip-sub-pane="2"]').textContent, readings);
    const saved = JSON.parse(window.localStorage.getItem(storageKey));
    assert.deepEqual(saved.records, settings.records); assert.deepEqual(saved.subPanes, settings.subPanes);
  }
  assert.deepEqual(calculations, { main: 0, sub: 0 }); assert.equal(ui.requests.length, requests);
  const svgChildren = [...$('.chart-svg').children];
  assert.ok(svgChildren.indexOf($('[data-gap-layer="gaps"]')) < svgChildren.indexOf(candle), 'gaps remain behind candles');
  assert.deepEqual(ui.errors, []);
});

test('background switch persists in browser and schemes, restores old schemes to on and retains the original records switch', async t => {
  const ui = setup(t, fixture, null, storage()), { $, window } = ui;
  await ready(ui); await toggle(ui, false);
  $('.record-type[data-record-type="low"]').click();
  await waitFor(() => !$('.chart-svg [data-record-type="low"]'));
  $('.scheme-name').value = '关闭背景色块'; $('.scheme-save').click();
  const scheme = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  assert.equal(scheme.settings.chart.indicators.showBackgroundBlocks, false);
  const restored = setup(t, fixture, null, savedPreferences(ui));
  await ready(restored); assertVisibility(restored, false);
  await toggle(ui, true); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('[data-chart-backgrounds]').getAttribute('aria-pressed') === 'false');
  assertVisibility(ui, false); assert.equal($('.record-type[data-record-type="low"]').checked, false);
  $('.chart-scroll').focus(); $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'b', altKey: true, bubbles: true, cancelable: true }));
  assert.equal($('.record-enabled').checked, false); assert.equal($('.chart-background-enabled').checked, false);
  await toggle(ui, true); assert.equal($('.record-enabled').checked, false); assert.equal($('.record-legend').hidden, true);
  await waitFor(() => !$('.chart-svg [data-record-type]'));
  assert.equal($('[data-gap-layer="gaps"]').getAttribute('display'), 'inline');
  $('.indicator-reset').click(); await waitFor(() => $('.record-enabled').checked && $('.chart-svg [data-record-type]'));
  assertVisibility(ui, true);
  delete scheme.settings.chart.indicators.showBackgroundBlocks;
  const old = setup(t, fixture, null, { ...storage(), [storageKey]: JSON.stringify({ ...indicators.defaults(), showBackgroundBlocks: false }),
    'kline30.research-schemes.v1': JSON.stringify([scheme]) });
  await ready(old); old.$('.scheme-list').value = scheme.id;
  old.$('.scheme-list').dispatchEvent(new old.window.Event('change', { bubbles: true })); old.$('.scheme-restore').click();
  await waitFor(() => old.$('.scheme-status').textContent.includes('方案已恢复') && old.$('[data-chart-backgrounds]').getAttribute('aria-pressed') === 'true');
  assertVisibility(old, true);
  assert.deepEqual([...ui.errors, ...restored.errors, ...old.errors], []);
});

test('background visibility stays off across periods, candle styles and log prices while preserving keyboard focus', async t => {
  const ui = setup(t, allTimeframesFixture, null, storage()), { $, window } = ui;
  await ready(ui); $('[data-chart-backgrounds]').focus(); await toggle(ui, false);
  assert.equal(window.document.activeElement, $('[data-chart-backgrounds]'));
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month']) {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.stock-view').stockData.meta.period === period);
    assertVisibility(ui, false);
  }
  $('[data-cycle-toggle]').click();
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.stock-view').stockData.meta.period === 'cycle');
  assertVisibility(ui, false);
  for (const style of ['solid', 'upHollow', 'hollow']) {
    $(`[data-candle-style="${style}"]`).click(); await waitFor(() => $('.candle-style-legend').textContent === 'K线：' + indicators.candleStyleNames[style]);
    assertVisibility(ui, false);
  }
  $('[data-price-scale]').value = 'log'; $('[data-price-scale]').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.chart-svg').dataset.priceScale === 'log'); assertVisibility(ui, false);
  await toggle(ui, true); assertVisibility(ui, true);
  assert.deepEqual(ui.errors, []);
});

test('strategy results, buy and sell markers and drafts survive background switching without new backtests', async t => {
  const strategy = tradingEngine.template(); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  const ui = setup(t, tradingFixture, undefined, tradingStorage(strategy)), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-run').disabled); $('.trading-run').click();
  const result = tradingEngine.runBacktest(workers[0].data.input);
  workers[0].onmessage({ data: { id: workers[0].data.id, result } }); await waitFor(() => $('[data-trading-return]'));
  const markers = [...window.document.querySelectorAll('[data-trading-fill], [data-trading-marker], [data-trading-return]')].map(node => node.outerHTML);
  assert.ok(markers.length);
  const before = JSON.stringify($('.stock-view').captureState()), saved = window.localStorage.getItem('kline30.trading-system.v1'), requests = ui.requests.length;
  await toggle(ui, false); assertVisibility(ui, false); await toggle(ui, true); assertVisibility(ui, true);
  assert.equal(workers.length, 1); assert.equal(ui.requests.length, requests);
  assert.equal(window.localStorage.getItem('kline30.trading-system.v1'), saved);
  assert.equal(JSON.stringify($('.stock-view').captureState()), before);
  assert.deepEqual([...window.document.querySelectorAll('[data-trading-fill], [data-trading-marker], [data-trading-return]')].map(node => node.outerHTML), markers);
  assert.deepEqual(ui.errors, []);
});
