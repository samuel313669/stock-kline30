const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, stocks, dates, indicators, allTimeframesFixture, savedPreferences,
  tradingFixture, tradingStorage, tradingEngine } = require('./ui-fixture.cjs');

const preferences = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
const prices = [[10, 13, 9, 12], [8, 9.2, 7.8, 9], [11, 12, 9.5, 10], [9, 11.2, 8.8, 11],
  [11, 12, 10, 11], [10, 10.00000001, 10, 10.00000001], [13, 13, 12, 12]];
function fixture(req) {
  if (req.route !== '/api/stocks/000001' || new URL(req.url, 'http://localhost').searchParams.get('period') !== 'day') return allTimeframesFixture(req);
  return jsonResponse({ ...stocks[0], meta: { period: 'day' },
    bars: prices.map((row, i) => [dates[i], '15:00', ...row, 100, 1000]),
    previousCloses: Object.fromEntries(prices.slice(1).map((_, i) => [dates[i + 1], { date: dates[i],
      open: prices[i][0], high: prices[i][1], low: prices[i][2], close: prices[i][3] }])) });
}
const body = (ui, i) => ui.$(`[data-candle-body-index="${i}"]`);
const wick = (ui, i) => ui.$(`[data-candle-wick-index="${i}"]`);
async function ready(ui) {
  await waitFor(() => body(ui, 1) && ui.$('#app').getAttribute('aria-busy') === 'false');
}
async function style(ui, value) {
  ui.$(`[data-candle-style="${value}"]`).click();
  await new Promise(resolve => ui.window.requestAnimationFrame(resolve));
  await waitFor(() => ui.$('.candle-style-legend').textContent === 'K线：' + indicators.candleStyleNames[value]);
}
function outerRect(rect) {
  const border = Number(rect.getAttribute('stroke-width'));
  return { x: Number(rect.getAttribute('x')) - border / 2, y: Number(rect.getAttribute('y')) - border / 2,
    width: Number(rect.getAttribute('width')) + border, height: Number(rect.getAttribute('height')) + border };
}
function segments(path) {
  return [...path.getAttribute('d').matchAll(/M([^L]+)L([^M]+)/g)].map(match => [...match[1].split(','), ...match[2].split(',')].map(Number));
}
function assertOutsideBody(ui, index) {
  const outer = outerRect(body(ui, index));
  for (const [x1, y1, x2, y2] of segments(wick(ui, index))) {
    assert.equal(x1, x2);
    assert.ok(y1 <= y2, 'wick segments never reverse through tiny bodies');
    assert.ok(y2 <= outer.y + 1e-9 || y1 >= outer.y + outer.height - 1e-9, 'wick does not cross the hollow interior');
  }
}

test('candle shapes follow open/close independently of reference colors and keep cached nodes, footprint and wick gaps', async t => {
  const ui = setup(t, fixture, null, preferences);
  await ready(ui);
  const fills = prices.map((_, i) => body(ui, i).getAttribute('fill'));
  const rects = prices.map((_, i) => outerRect(body(ui, i)));
  const bodies = prices.map((_, i) => body(ui, i)), wicks = prices.map((_, i) => wick(ui, i));
  assert.equal(fills[0], '#91a1b8', 'missing reference remains gray');
  assert.equal(body(ui, 1).dataset.colorReferenceValue, '12', 'up candle is below its reference');
  assert.equal(body(ui, 2).dataset.colorReferenceValue, '9', 'down candle is above its reference');
  const crossing = ui.$(fills[3].slice(4, -1));
  assert.ok([...crossing.querySelectorAll('stop')].some(stop => stop.dataset.returnPct === '0'));
  const volumeBefore = [...ui.window.document.querySelectorAll('[data-volume-bar-index]')].map(node => node.outerHTML);
  assert.equal(volumeBefore.length, prices.length);
  for (const chosen of ['upHollow', 'hollow', 'solid', 'hollow', 'upHollow', 'solid']) {
    await style(ui, chosen);
    prices.forEach(([o, h, l, c], i) => {
      const hollow = o !== c && (chosen === 'hollow' || chosen === 'upHollow' && c > o);
      assert.equal(body(ui, i), bodies[i]); assert.equal(wick(ui, i), wicks[i]);
      assert.equal(wick(ui, i).tagName.toLowerCase(), 'path');
      assert.equal(body(ui, i).getAttribute('fill'), hollow ? 'none' : fills[i]);
      assert.equal(body(ui, i).getAttribute('stroke'), hollow ? fills[i] : 'none');
      const outer = outerRect(body(ui, i));
      for (const key of Object.keys(outer)) assert.ok(Math.abs(outer[key] - rects[i][key]) < 1e-9, `${chosen} keeps candle ${i} ${key}`);
      if (hollow) assertOutsideBody(ui, i);
      else assert.equal(segments(wick(ui, i)).length, 1);
    });
    assert.deepEqual([...ui.window.document.querySelectorAll('[data-volume-bar-index]')].map(node => node.outerHTML), volumeBefore);
  }
  await style(ui, 'hollow');
  ui.$('[data-color-mode="openVsPreviousOpen"]').click();
  await waitFor(() => body(ui, 1).dataset.colorReferenceKind === 'openVsPreviousOpen');
  assert.equal(body(ui, 1).getAttribute('fill'), 'none');
  assert.equal(body(ui, 1).getAttribute('stroke'), wick(ui, 1).getAttribute('stroke'));
  assert.equal(body(ui, 0).getAttribute('stroke'), '#91a1b8');
  ui.$('[data-chart-sub="amount"]').click(); await waitFor(() => ui.$('[data-amount-bar-index]'));
  const amountBefore = [...ui.window.document.querySelectorAll('[data-amount-bar-index]')].map(node => node.outerHTML);
  assert.equal(amountBefore.length, prices.length);
  await style(ui, 'solid');
  assert.deepEqual([...ui.window.document.querySelectorAll('[data-amount-bar-index]')].map(node => node.outerHTML), amountBefore);
  assert.deepEqual(ui.errors, []);
});

test('dense minute candles keep narrow hollow borders inside their original footprint at every base timeframe', async t => {
  const ui = setup(t, allTimeframesFixture, null, preferences), { $, window } = ui;
  await ready(ui);
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month']) {
    $(`[data-period="${period}"].chart-period-button`).click();
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.stock-view').stockData.meta.period === period);
    if (period === '5') {
      window.Element.prototype.getBoundingClientRect = () => ({ width: 280, height: 560, left: 0, top: 0, right: 280, bottom: 560 });
    }
    await style(ui, 'solid'); const original = outerRect(body(ui, 1));
    await style(ui, 'hollow'); const rect = body(ui, 1), outer = outerRect(rect), border = Number(rect.getAttribute('stroke-width'));
    assert.equal(rect.getAttribute('fill'), 'none'); assertOutsideBody(ui, 1);
    for (const key of Object.keys(outer)) assert.ok(Math.abs(outer[key] - original[key]) < 1e-9);
    assert.ok(border > 0 && border <= Math.min(1, outer.width / 4, outer.height / 4));
    if (period === '5') assert.ok(outer.width < 1, 'dense candles exercise fractional borders');
    assert.ok(Number(rect.getAttribute('width')) > 0);
  }
  assert.deepEqual(ui.errors, []);
});

test('style keyboard navigation preserves window, cursor and calculations, while Alt C cycles colors', async t => {
  const ui = setup(t, fixture, null, preferences), { $, window } = ui;
  await ready(ui);
  $('.stock-view').setDateWindow(1, 5); $('.stock-view').focusBar(3);
  await waitFor(() => $('.chart-date-cursor')?.dataset.cursorDate === dates[3]);
  const before = JSON.stringify($('.stock-view').captureState()), requests = ui.requests.length, cursor = $('.chart-date-cursor').dataset.cursorDate;
  let mainCalls = 0, subCalls = 0;
  const main = window.KlineIndicators.calculateMain, sub = window.KlineIndicators.calculateSub;
  window.KlineIndicators.calculateMain = (...args) => { mainCalls++; return main(...args); };
  window.KlineIndicators.calculateSub = (...args) => { subCalls++; return sub(...args); };
  const key = value => window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, altKey: value === 'c', bubbles: true, cancelable: true }));
  $('[data-candle-style="solid"]').focus(); key('ArrowRight');
  await waitFor(() => $('.candle-style-legend').textContent.includes('阳空阴实'));
  assert.equal(window.document.activeElement, $('[data-candle-style="upHollow"]'));
  key('End'); await waitFor(() => $('.candle-style-legend').textContent.includes('全空心'));
  key('Home'); await waitFor(() => $('.candle-style-legend').textContent === 'K线：实心');
  key('ArrowLeft'); await waitFor(() => $('.candle-style-legend').textContent.includes('全空心'));
  assert.equal($('[data-candle-style="hollow"]').tabIndex, 0);
  assert.equal($('[data-candle-style="solid"]').tabIndex, -1);
  assert.equal(mainCalls, 0); assert.equal(subCalls, 0);
  assert.equal(JSON.stringify($('.stock-view').captureState()), before);
  assert.equal($('.chart-date-cursor').dataset.cursorDate, cursor);
  assert.equal(ui.requests.length, requests, 'style does not request prices or statistics');
  key('Escape'); assert.equal(window.document.activeElement, $('.chart-scroll'));
  key('c'); await waitFor(() => body(ui, 1).dataset.colorReferenceKind === 'previousLow');
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).candleStyle, 'hollow');
  assert.deepEqual(ui.errors, []);
});

test('styles persist in preferences and schemes, migrate old schemes, reset and render log prices and cycles', async t => {
  const ui = setup(t, fixture, null, preferences), { $, window } = ui;
  await ready(ui); await style(ui, 'upHollow');
  $('[data-price-scale]').value = 'log'; $('[data-price-scale]').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.chart-svg').dataset.priceScale === 'log');
  assertOutsideBody(ui, 1); assertOutsideBody(ui, 5);
  $('.scheme-name').value = '空心K线'; $('.scheme-save').click();
  const record = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  assert.equal(record.settings.chart.indicators.candleStyle, 'upHollow');
  const reopened = setup(t, fixture, null, savedPreferences(ui));
  await ready(reopened); assert.equal(reopened.$('[data-candle-style="upHollow"]').getAttribute('aria-pressed'), 'true');
  assert.equal(body(reopened, 1).getAttribute('fill'), 'none');
  await style(ui, 'solid'); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('.candle-style-legend').textContent.includes('阳空阴实'));
  $('[data-cycle-toggle]').click();
  await waitFor(() => $('.stock-view').stockData.cycleContext && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal($('[data-candle-style="upHollow"]').getAttribute('aria-pressed'), 'true');
  assert.ok($('[data-cycle-candle-count-index]'));
  assert.equal(body(ui, 1).getAttribute('fill'), 'none'); assertOutsideBody(ui, 1);
  $('.indicator-reset').click(); await waitFor(() => $('.candle-style-legend').textContent === 'K线：实心');
  assert.notEqual(body(ui, 1).getAttribute('fill'), 'none');
  delete record.settings.chart.indicators.candleStyle;
  const legacy = setup(t, fixture, null, { ...preferences,
    'kline30.chart-indicators.v3': JSON.stringify({ ...indicators.defaults(), candleStyle: 'hollow' }),
    'kline30.research-schemes.v1': JSON.stringify([record]) });
  await ready(legacy); legacy.$('.scheme-list').value = record.id;
  legacy.$('.scheme-list').dispatchEvent(new legacy.window.Event('change', { bubbles: true })); legacy.$('.scheme-restore').click();
  await waitFor(() => legacy.$('.scheme-status').textContent.includes('方案已恢复') && legacy.$('.candle-style-legend').textContent === 'K线：实心');
  assert.deepEqual([...ui.errors, ...reopened.errors, ...legacy.errors], []);
});

test('strategy chart switches styles without recalculating the result or changing drafts, fills and window', async t => {
  const strategy = tradingEngine.template(); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  const ui = setup(t, tradingFixture, undefined, tradingStorage(strategy)), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-run').click(); const result = tradingEngine.runBacktest(workers[0].data.input);
  workers[0].onmessage({ data: { id: workers[0].data.id, result } });
  await waitFor(() => $('[data-trading-return]'));
  const before = JSON.stringify($('.stock-view').captureState()), storage = window.localStorage.getItem('kline30.trading-system.v1'), requests = ui.requests.length;
  const markers = [...window.document.querySelectorAll('[data-trading-marker]')].map(node => node.outerHTML);
  const candle = body(ui, 1);
  await style(ui, 'hollow'); assert.equal(body(ui, 1), candle); assert.equal(candle.getAttribute('fill'), 'none');
  assert.equal(workers.length, 1); assert.equal(ui.requests.length, requests);
  assert.equal(window.localStorage.getItem('kline30.trading-system.v1'), storage);
  assert.equal(JSON.stringify($('.stock-view').captureState()), before);
  assert.deepEqual([...window.document.querySelectorAll('[data-trading-marker]')].map(node => node.outerHTML), markers);
  assert.deepEqual(ui.errors, []);
});
