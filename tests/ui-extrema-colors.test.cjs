const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const { setup, waitFor, jsonResponse, stocks, dates, savedPreferences, tradingStorage } = require('./ui-fixture.cjs');

function fixture(req) {
  if (req.route !== '/api/stocks/000001') return;
  const params = new URL(req.url, 'http://localhost').searchParams, period = params.get('period') || '30';
  const n = Number(period), slots = n ? [570, 780].flatMap(start => Array.from({ length: 120 / n }, (_, i) => start + (i + 1) * n))
    .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
  const bars = dates.flatMap((date, day) => slots.map((time, j) => {
    const i = day * slots.length + j, p = i < 5 ? 1000 - i * 5 : 100 + i * 5;
    const c = p + (i % 3 - 1), v = i < 5 ? 1000 - i * 5 : 100 + i * 5;
    return [date, time, p, p + 2, p - 2, c, v, v * 10];
  }));
  const cycles = period === 'cycle' ? Object.fromEntries(bars.map((b, i) => [b[0] + ' ' + b[1], {
    start: b[0] + ' ' + b[1], end: b[0] + ' ' + b[1], labelStart: b[0] + ' ' + b[1], sourceCount: 1,
    observedCount: 1, missingCount: 0, direction: i ? i < 5 ? -1 : 1 : null, forming: i === bars.length - 1
  }])) : undefined;
  return jsonResponse({ ...stocks[0], bars, meta: { period, ...(period === 'cycle' ? { basePeriod: 'day' } : {}) },
    ...(cycles ? { baseBars: bars, cycles, cycleContext: { reference: '000001', basePeriod: 'day', basis: 'close', adjust: 'none', signature: 'extrema' } } : {}) });
}
const body = (ui, i) => ui.$(`[data-candle-body-index="${i}"]`);
const paint = node => node.getAttribute('fill') === 'none' ? node.getAttribute('stroke') : node.getAttribute('fill');
const change = (ui, selector, value) => { ui.$(selector).value = value; ui.$(selector).dispatchEvent(new ui.window.Event('change', { bubbles: true })); };
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(() => ui.window.requestAnimationFrame(resolve)));
const ready = ui => waitFor(() => body(ui, 4) && ui.$('#app').getAttribute('aria-busy') === 'false');

test('fixed extrema colors and hollow rules synchronize bodies, wicks, volume and amount on every period including cycles', async t => {
  const config = indicators.defaults();
  config.subPanes.forEach(pane => { pane.visible = ['volume', 'amount'].includes(pane.subIndicator); });
  const second = setup(t, fixture, null, { 'kline30.chart-indicators.v3': JSON.stringify(config) });
  await ready(second);
  for (const period of ['30', '5', '15', '60', '120', 'day', 'week', 'month', 'cycle']) {
    if (period === 'cycle') second.$('[data-cycle-toggle]').click();
    else second.$(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => second.$('.stock-view').stockData.meta.period === period && second.$('#app').getAttribute('aria-busy') === 'false');
    const before = second.requests.length;
    for (const mode of Object.keys(indicators.extremaColorModes)) {
      change(second, '.candle-color-select', mode); await frame(second);
      const bars = second.$('.stock-view').stockData.bars;
      const settings = JSON.parse(second.window.localStorage.getItem('kline30.chart-indicators.v3'));
      const result = indicators.calculateMain(bars, settings, { period, times: [...new Set(bars.map(b => b.time))] }).references;
      for (const style of ['solid', 'upHollow', 'hollow']) {
        second.$(`[data-candle-style="${style}"]`).click(); await frame(second);
        for (const i of [0, 3, 4, 8, 9]) {
          const b = bars[i], node = body(second, i), expected = result[i].highlighted ? result[i].fixedColor : '#91a1b8';
          assert.equal(paint(node), expected, period + '/' + mode + '/' + i);
          assert.equal(node.dataset.extremaHighlighted, String(result[i].highlighted));
          assert.equal(node.getAttribute('fill') === 'none', b.o !== b.c && (style === 'hollow' || style === 'upHollow' && b.c > b.o));
          assert.equal(second.$(`[data-candle-wick-index="${i}"]`).getAttribute('stroke'), expected);
          for (const sub of ['volume', 'amount']) {
            const column = second.$(`[data-${sub}-bar-index="${i}"]`);
            assert.equal(paint(column), expected); assert.equal(column.getAttribute('fill') === 'none', b.c > b.o);
          }
        }
      }
      second.$('.stock-view').focusBar(4);
      assert.match(second.$('#chart-information').textContent, new RegExp('实际验证' + result[4].priceRecord.length));
      assert.match(second.$('.extrema-color-legend').textContent, /价格范围3—480/);
    }
    assert.equal(second.requests.length, before);
  }
  assert.deepEqual(second.errors, []);
});

test('shared bases remain independent through mode changes, preferences, schemes, reset and full shortcut cycling in strategy charts', async t => {
  const ui = setup(t, fixture, null, { ...tradingStorage(), 'kline30.page-preferences.v1': JSON.stringify({ version: 1,
    stock: '000001', period: 'day', adjustment: 'none', view: 'trading' }) });
  let fullscreenElement = null;
  Object.defineProperty(ui.window.document, 'fullscreenElement', { configurable: true, get: () => fullscreenElement });
  ui.window.HTMLElement.prototype.requestFullscreen = async function () {
    fullscreenElement = this; ui.window.document.dispatchEvent(new ui.window.Event('fullscreenchange'));
  };
  ui.window.document.exitFullscreen = async () => { fullscreenElement = null; ui.window.document.dispatchEvent(new ui.window.Event('fullscreenchange')); };
  await ready(ui);
  let runs = 0; const original = ui.window.KlineTradingEngine.runBacktest;
  ui.window.KlineTradingEngine.runBacktest = (...args) => { runs++; return original(...args); };
  const before = ui.requests.length;
  change(ui, '.candle-color-select', 'stageHighNewLow');
  assert.equal(ui.$('.candle-extrema-settings').hidden, false); assert.equal(ui.$('.candle-price-volume-settings').hidden, true);
  change(ui, '.candle-extrema-comparison', 'crossField');
  change(ui, '.candle-color-select', 'priceVolumeHigh');
  assert.equal(ui.$('.candle-extrema-settings').hidden, true); assert.equal(ui.$('.candle-price-volume-settings').hidden, false);
  change(ui, '.candle-price-volume-price', 'close');
  change(ui, '.candle-color-select', 'stageLowNewHigh'); assert.equal(ui.$('.candle-extrema-comparison').value, 'crossField');
  change(ui, '.candle-color-select', 'priceVolumeLow'); assert.equal(ui.$('.candle-price-volume-price').value, 'close');
  ui.$('.scheme-name').value = '独立配色口径'; ui.$('.scheme-save').click();
  await frame(ui); const color = paint(body(ui, 4)); assert.equal(color, '#45c791');
  for (const selector of ['[data-chart-backgrounds]', '.record-enabled', '.slot-toggle']) {
    ui.$(selector)?.click(); await frame(ui); assert.equal(paint(body(ui, 4)), color);
  }
  const card = ui.$('.stock-view'), originalWindow = card.getDateWindow();
  for (const width of [390, 320]) {
    ui.window.innerWidth = width; ui.window.dispatchEvent(new ui.window.Event('resize'));
    ui.$('.chart-fullscreen').click(); await frame(ui); assert.equal(fullscreenElement, ui.$('#chart-fullscreen-root'));
    assert.equal(paint(body(ui, 4)), color); assert.deepEqual(card.getDateWindow(), originalWindow);
    ui.$('.chart-fullscreen').click(); await frame(ui); assert.equal(fullscreenElement, null);
  }
  const press = (key, shiftKey = false) => ui.$('.chart-scroll').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), shiftKey, bubbles: true, cancelable: true }));
  change(ui, '.candle-color-select', 'previousClose');
  for (const mode of indicators.colorModes.slice(1).concat('previousClose')) { press('c'); assert.equal(ui.$('.candle-color-select').value, mode); }
  for (const mode of [...Object.keys(indicators.priceLevelColorModes), ...Object.keys(indicators.candlePatternModes)].reverse()) {
    press('C', true); assert.equal(ui.$('.candle-color-select').value, mode);
  }
  press('C', true); assert.equal(ui.$('.candle-color-select').value, 'volumePattern');
  press('C', true); assert.equal(ui.$('.candle-color-select').value, 'amplitudeVsChange');
  press('C', true); assert.equal(ui.$('.candle-color-select').value, 'bodyChangeVsChange');
  press('C', true); assert.equal(ui.$('.candle-color-select').value, 'priceVolumeHigh');
  assert.equal(ui.requests.length, before); assert.equal(runs, 0);
  ui.$('.indicator-reset').click();
  assert.equal(ui.$('.candle-color-select').value, 'previousClose'); assert.equal(ui.$('.candle-extrema-comparison').value, 'sameField');
  assert.equal(ui.$('.candle-price-volume-price').value, 'highLow');
  ui.$('.scheme-restore').click(); await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复'));
  assert.equal(ui.$('.candle-color-select').value, 'priceVolumeLow'); assert.equal(ui.$('.candle-extrema-comparison').value, 'crossField');
  assert.equal(ui.$('.candle-price-volume-price').value, 'close');
  const restored = setup(t, fixture, null, savedPreferences(ui)); await ready(restored);
  assert.equal(restored.$('.candle-extrema-comparison').value, 'crossField'); assert.equal(restored.$('.candle-price-volume-price').value, 'close');
  assert.equal(runs, 0); assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('legacy stored bases migrate to defaults and invalid stored bases show an explicit error', async t => {
  const legacy = indicators.defaults(); delete legacy.extremaColorComparison; delete legacy.priceVolumeColorPrice;
  const ui = setup(t, fixture, null, { 'kline30.chart-indicators.v3': JSON.stringify(legacy) }); await ready(ui);
  const migrated = JSON.parse(ui.window.localStorage.getItem('kline30.chart-indicators.v3'));
  assert.equal(migrated.extremaColorComparison, 'sameField'); assert.equal(migrated.priceVolumeColorPrice, 'highLow');
  for (const field of ['extremaColorComparison', 'priceVolumeColorPrice']) {
    const invalid = setup(t, fixture, null, { 'kline30.chart-indicators.v3': JSON.stringify({ ...legacy, [field]: 'invalid' }) });
    await ready(invalid); assert.match(invalid.$('.indicator-status').textContent, /已保存图表设置无效.*配色.*口径/);
    assert.equal(invalid.$('.candle-color-select').value, 'previousClose'); assert.deepEqual(invalid.errors, []);
  }
  assert.deepEqual(ui.errors, []);
});
