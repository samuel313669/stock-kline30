const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, jsonResponse, stocks, dates, year, savedPreferences, tradingStorage } = require('./ui-fixture.cjs');
const storageKey = 'kline30.chart-indicators.v3';
const colors = indicators.gapContextColors;
const preferences = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
function fixture(req) {
  if (req.route !== '/api/stocks/000001') return;
  const params = new URL(req.url, 'http://localhost').searchParams, period = params.get('period') || '30';
  const basePeriod = period === 'cycle' ? params.get('basePeriod') : period;
  const minutes = Number(basePeriod), slots = minutes ? [570, 780].flatMap(start => Array.from({ length: 120 / minutes }, (_, i) => start + (i + 1) * minutes))
    .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
  const bars = dates.slice(0, minutes ? 2 : 8).flatMap((date, day) => slots.map((time, slot) => {
    const i = day * slots.length + slot, c = [10, 14, 8][Math.floor(i / 3) % 3], o = c + (i % 2 ? .05 : -.05);
    return [date, time, o, c + .1, c - .1, c, 100, 1000];
  }));
  const cycles = Object.fromEntries(bars.map((b, i) => [b[0] + ' ' + b[1], { start: b[0] + ' ' + b[1], end: b[0] + ' ' + b[1],
    labelStart: b[0] + ' ' + b[1], sourceCount: 1, observedCount: 1, missingCount: 0, direction: 1,
    forming: i === bars.length - 1, confirmedAt: i === bars.length - 1 ? null : bars[i + 1][0] + ' ' + bars[i + 1][1] }]));
  return jsonResponse({ ...stocks[0], bars, meta: { period, basePeriod },
    ...(period === 'cycle' ? { baseBars: bars, cycles, cycleContext: { reference: stocks[0].key, basePeriod, basis: 'close', adjust: 'none', signature: 'gap-color-cycles' } } : {}) });
}
const body = (ui, i) => ui.$(`[data-candle-body-index="${i}"]`);
const paint = node => node.getAttribute('fill') === 'none' ? node.getAttribute('stroke') : node.getAttribute('fill');
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
function change(ui, selector, value) {
  const node = ui.$(selector); node.value = String(value); node.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
}
async function ready(ui) { await waitFor(() => body(ui, 1) && ui.$('#app').getAttribute('aria-busy') === 'false'); }
function list(ui) {
  return [...ui.window.document.querySelectorAll('.gap-rows tr')].map(row => ({ i: Number(row.dataset.gapIndex),
    rank: Number(row.querySelector('.gap-number').textContent), direction: row.querySelector('.gap-number').classList.contains('gap-up') ? 'up' : 'down' }));
}

test('gap colors synchronize candles and turnover, preserve hollow rules and work across every period', async t => {
  const ui = setup(t, fixture, null, preferences), { $ } = ui;
  await ready(ui);
  assert.equal($('.candle-gap-settings').hidden, true);
  $('[data-color-mode="gapContext"]').click(); change(ui, '.candle-gap-span', 2); await frame(ui);
  assert.equal($('.candle-gap-settings').hidden, false); assert.equal($('.candle-gap-span').value, '2');
  assert.equal($('.candle-color-select').value, 'gapContext');
  assert.equal(paint(body(ui, 0)), colors.inactive); assert.equal(paint(body(ui, 2)), colors.before);
  assert.equal(paint(body(ui, 3)), colors.up); assert.equal(paint(body(ui, 4)), colors.up); assert.equal(paint(body(ui, 6)), colors.down);
  assert.match($('.gap-color-legend').textContent, /缺口前（蓝）.*向上缺口后（红）.*向下缺口后（绿）/);
  assert.equal($('.color-depth-dot').parentElement.hidden, true);
  for (const period of ['day', '5', '15', '30', '60', '120', 'week', 'month', 'cycle']) {
    if (period === 'cycle') $('[data-cycle-toggle]').click();
    else $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.stock-view').stockData.meta.period === period);
    const bars = $('.stock-view').stockData.bars, gaps = list(ui), before = ui.requests.length;
    const refs = indicators.gapContextReferences(bars, gaps, { span: 2 });
    for (const style of ['solid', 'upHollow', 'hollow']) {
      $(`[data-candle-style="${style}"]`).click(); await frame(ui);
      const nodes = attr => new Map([...ui.window.document.querySelectorAll(`[${attr}]`)].map(node => [Number(node.getAttribute(attr)), node]));
      const bodies = nodes('data-candle-body-index'), wicks = nodes('data-candle-wick-index'), volumes = nodes('data-volume-bar-index');
      for (const hit of ui.window.document.querySelectorAll('[data-bar-index]')) {
        const i = Number(hit.dataset.barIndex), b = bars[i], rect = bodies.get(i), color = refs[i].color;
        assert.equal(paint(rect), color); assert.equal(rect.dataset.colorReferenceKind, 'gapContext');
        assert.equal(wicks.get(i).getAttribute('stroke'), color);
        assert.equal(rect.getAttribute('fill') === 'none', style === 'hollow' || style === 'upHollow' && b.c > b.o);
        const volume = volumes.get(i);
        assert.equal(paint(volume), color); assert.equal(volume.getAttribute('fill') === 'none', b.c > b.o);
      }
    }
    $('[data-chart-sub="amount"]').click(); await waitFor(() => $('[data-amount-bar-index]'));
    for (const node of ui.window.document.querySelectorAll('[data-amount-bar-index]')) assert.equal(paint(node), refs[Number(node.dataset.amountBarIndex)].color);
    $('[data-chart-sub="volume"]').click(); await frame(ui);
    assert.equal(ui.requests.length, before, 'presentation changes reuse market data');
  }
  assert.deepEqual(ui.errors, []);
});

test('gap details, hidden slots, span edits and independent switches reuse cached calculations and keep the cursor', async t => {
  const ui = setup(t, fixture, null), { $, window } = ui;
  let currentFullscreen = null;
  Object.defineProperty(window.document, 'fullscreenElement', { configurable: true, get: () => currentFullscreen });
  window.HTMLElement.prototype.requestFullscreen = async function () {
    currentFullscreen = this; window.document.dispatchEvent(new window.Event('fullscreenchange'));
  };
  window.document.exitFullscreen = async () => { currentFullscreen = null; window.document.dispatchEvent(new window.Event('fullscreenchange')); };
  await ready(ui);
  $('[data-color-mode="gapContext"]').click(); change(ui, '.candle-gap-span', 2); await frame(ui);
  $('.stock-view').focusBar(3);
  const rank = body(ui, 3).dataset.colorGapRank;
  assert.match($('#chart-information').textContent, new RegExp('跳空缺口 · 缺口 ' + rank + ' · ' + dates[0] + ' 11:30'));
  assert.match($('#chart-information').textContent, /向上 · 缺口后第1根/);
  $('.stock-view').focusBar(2); assert.match($('#chart-information').textContent, /向上 · 缺口前第1根/);
  const before = ui.requests.length, state = JSON.stringify($('.stock-view').captureState()), calls = { main: 0, sub: 0, context: 0 };
  for (const [name, key] of [['calculateMain', 'main'], ['calculateSub', 'sub'], ['gapContextReferences', 'context']]) {
    const original = window.KlineIndicators[name]; window.KlineIndicators[name] = (...args) => { calls[key]++; return original(...args); };
  }
  const snapshot = () => [...window.document.querySelectorAll('[data-candle-body-index]')].map(node => [paint(node), node.dataset.colorGapDistance]);
  const original = snapshot();
  $('[data-chart-gaps]').click(); $('[data-chart-backgrounds]').click(); $('.slot-toggle').click(); await frame(ui);
  assert.deepEqual(snapshot(), original); assert.equal(calls.context, 0, 'visibility uses cached context');
  assert.equal($('.gap-color-legend').hidden, false); assert.equal($('.gap-up-dot').parentElement.hidden, true);
  change(ui, '.candle-gap-span', 1); await frame(ui);
  assert.equal(calls.context, 1); assert.equal(paint(body(ui, 1)), colors.inactive); assert.equal(body(ui, 2).dataset.colorGapDistance, '1');
  assert.match($('#chart-information').textContent, /缺口前第1根/);
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'inline');
  assert.equal(JSON.stringify($('.stock-view').captureState()), state);
  const narrowColors = snapshot();
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize')); await frame(ui);
  $('.chart-fullscreen').click(); await waitFor(() => currentFullscreen === $('#chart-fullscreen-root')); await frame(ui);
  assert.deepEqual(snapshot(), narrowColors);
  await window.document.exitFullscreen(); await frame(ui); assert.deepEqual(snapshot(), narrowColors);
  assert.deepEqual({ main: calls.main, sub: calls.sub }, { main: 0, sub: 0 }); assert.equal(ui.requests.length, before);
  assert.deepEqual(ui.errors, []);
});

test('gap quantity follows the list, includes filled gaps and excludes future gaps from a historical window', async t => {
  const denseFixture = req => {
    if (req.route !== '/api/stocks/000001') return;
    const rows = Array.from({ length: 64 }, (_, i) => {
      const date = new Date(Date.UTC(Number(year), 0, 5 + i)).toISOString().slice(0, 10), c = i < 32 ? 10 + i : 60 - (i - 32) * 1.2;
      return [date, '15:00', c - .05, c + .1, c - .1, c, 100, 1000];
    });
    return jsonResponse({ ...stocks[0], bars: rows, meta: { period: 'day' } });
  };
  const ui = setup(t, denseFixture, null, preferences), { $ } = ui; await ready(ui);
  $('[data-color-mode="gapContext"]').click(); change(ui, '.candle-gap-span', 1); await frame(ui);
  const before = ui.requests.length, calls = { main: 0, sub: 0 };
  for (const [name, key] of [['calculateMain', 'main'], ['calculateSub', 'sub']]) {
    const original = ui.window.KlineIndicators[name]; ui.window.KlineIndicators[name] = (...args) => { calls[key]++; return original(...args); };
  }
  assert.equal(paint(body(ui, 20)), colors.inactive);
  change(ui, '.stock-view .chart-gap-limit', 50); await frame(ui);
  assert.notEqual(paint(body(ui, 20)), colors.inactive);
  assert.equal($('.gap-rows tr[data-gap-index="31"]').dataset.gapStatus, 'filled');
  assert.notEqual(paint(body(ui, 31)), colors.inactive);
  change(ui, '.stock-view .chart-gap-limit', 5); await frame(ui);
  assert.equal(paint(body(ui, 20)), colors.inactive);
  $('.stock-view').setDateWindow(0, 32); await frame(ui);
  assert.equal($('.gap-rows tr[data-gap-index="31"]').dataset.gapStatus, 'open');
  assert.equal(body(ui, 31).dataset.colorGapIndex, '31'); assert.equal(body(ui, 31).dataset.colorGapSide, 'after');
  $('.stock-view').setDateWindow(0, 1); await frame(ui);
  assert.equal($('.gap-count').textContent, '0 / 0'); assert.equal(paint(body(ui, 0)), colors.inactive);
  $('.stock-view').focusBar(0); assert.match($('#chart-information').textContent, /当前窗口缺口列表范围外（灰色）/);
  assert.equal(ui.requests.length, before); assert.deepEqual(calls, { main: 0, sub: 0 }); assert.deepEqual(ui.errors, []);
});

test('span validation, browser/scheme restore, reset and C cycling also work in strategy charts without backtests', async t => {
  const ui = setup(t, fixture, null, { ...tradingStorage(), ...preferences,
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none', view: 'trading' }) });
  const { $, window } = ui; await ready(ui);
  const workers = []; window.Worker = class { constructor() { workers.push(this); } postMessage() {} terminate() {} };
  let runs = 0; const run = window.KlineTradingEngine.runBacktest;
  window.KlineTradingEngine.runBacktest = (...args) => { runs++; return run(...args); };
  const before = ui.requests.length;
  change(ui, '.candle-color-select', 'gapContext'); assert.equal($('.candle-gap-span').value, '10');
  change(ui, '.candle-gap-span', 2); await frame(ui);
  for (const value of ['', 0, -1, 1.5, 2401]) {
    change(ui, '.candle-gap-span', value);
    assert.match($('.candle-gap-status').textContent, /1—2400.*保留上次有效/);
    assert.equal(JSON.parse(window.localStorage.getItem(storageKey)).gapColorSpan, 2);
    assert.equal(body(ui, 3).dataset.colorGapDistance, '1');
  }
  change(ui, '.candle-gap-span', 2);
  $('.scheme-name').value = '缺口前后2根'; $('.scheme-save').click();
  const press = (key, shiftKey = false) => $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), shiftKey, bubbles: true, cancelable: true }));
  press('c'); assert.equal($('.candle-color-select').value, 'stageHighNewLow'); assert.equal($('.candle-gap-settings').hidden, true);
  press('C', true); assert.equal($('.candle-color-select').value, 'gapContext');
  assert.equal(ui.requests.length, before); assert.equal(runs, 0); assert.equal(workers.length, 0);
  change(ui, '.candle-gap-span', 5); $('.indicator-reset').click();
  assert.equal($('.candle-gap-span').value, '10'); assert.equal($('.candle-color-select').value, 'previousClose');
  $('.scheme-restore').click(); await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('.candle-gap-span').value === '2');
  assert.equal($('.candle-color-select').value, 'gapContext');
  const restored = setup(t, fixture, null, savedPreferences(ui)); await ready(restored);
  assert.equal(restored.$('.candle-gap-span').value, '2'); assert.equal(body(restored, 3).dataset.colorReferenceKind, 'gapContext');
  assert.equal(runs, 0); assert.deepEqual([...ui.errors, ...restored.errors], []);
});
