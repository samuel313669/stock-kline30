const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const { setup, waitFor, jsonResponse, stocks, dates, savedPreferences } = require('./ui-fixture.cjs');

function fixture(req) {
  if (req.route !== '/api/stocks/000001') return;
  const params = new URL(req.url, 'http://localhost').searchParams, period = params.get('period') || '30';
  const basePeriod = period === 'cycle' ? params.get('basePeriod') : period;
  const minutes = Number(basePeriod), slots = minutes ? [570, 780].flatMap(start => Array.from({ length: 120 / minutes }, (_, i) => start + (i + 1) * minutes))
    .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
  const bars = dates.flatMap((date, day) => slots.map((time, slot) => {
    const i = day * slots.length + slot, c = [10, 14, 13, 8, 12][i % 5], o = c + [-1, 1, 0][i % 3];
    return [date, time, o, Math.max(o, c) + 1, Math.min(o, c) - 1, c, 100, 1000];
  }));
  const cycles = Object.fromEntries(bars.map((b, i) => [b[0] + ' ' + b[1], { start: b[0] + ' ' + b[1], end: b[0] + ' ' + b[1],
    labelStart: b[0] + ' ' + b[1], sourceCount: 1, observedCount: 1, missingCount: 0, direction: 1, forming: i === bars.length - 1,
    confirmedAt: i === bars.length - 1 ? null : bars[i + 1][0] + ' ' + bars[i + 1][1] }]));
  return jsonResponse({ ...stocks[0], bars, meta: { period, basePeriod },
    ...(period === 'cycle' ? { baseBars: bars, cycles, cycleContext: { reference: stocks[0].key, basePeriod, basis: 'close', adjust: 'none', signature: 'ma-color-cycles' } } : {}),
    previousCloses: Object.fromEntries(dates.map(date => [date, { date, close: 10 }])) });
}
function change(ui, selector, value) {
  const node = ui.$(selector); node.value = String(value); node.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
}
const paint = node => node.getAttribute('fill') === 'none' ? node.getAttribute('stroke') : node.getAttribute('fill');
const body = (ui, i) => ui.$(`[data-candle-body-index="${i}"]`);
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));

test('above-MA controls, per-candle body/wick/turnover colors and readouts work across all periods without extra requests', async t => {
  const ui = setup(t, fixture, null); await waitFor(() => body(ui, 20));
  ui.$('[data-color-mode="aboveMa"]').click(); await waitFor(() => body(ui, 0)?.dataset.colorReferenceKind === 'aboveMa');
  assert.equal(ui.$('.candle-ma-period').value, '20');
  assert.equal(ui.$('.candle-ma-settings').hidden, false);
  assert.equal(body(ui, 18).dataset.colorMaValue, '');
  assert.notEqual(body(ui, 19).dataset.colorMaValue, '');
  change(ui, '.candle-ma-period', 3);
  for (const period of ['30', '5', '15', '60', '120', 'day', 'week', 'month', 'cycle']) {
    if (period === 'cycle') ui.$('[data-cycle-toggle]').click();
    else ui.$(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => ui.$('#app').getAttribute('aria-busy') === 'false' && ui.$('.stock-view').stockData.meta.period === period);
    const bars = ui.$('.stock-view').stockData.bars, averages = indicators.sma(bars.map(b => b.c), 3), before = ui.requests.length;
    for (const style of ['solid', 'upHollow', 'hollow']) {
      ui.$(`[data-candle-style="${style}"]`).click(); await frame(ui);
      for (const hit of ui.window.document.querySelectorAll('[data-bar-index]')) {
        const i = Number(hit.dataset.barIndex), b = bars[i], color = paint(body(ui, i));
        const highlighted = averages[i] !== null && b.c > averages[i] && b.c !== b.o;
        assert.equal(body(ui, i).dataset.colorMaHighlighted, String(highlighted));
        assert.equal(body(ui, i).dataset.colorMaPeriod, '3');
        assert.equal(ui.$(`[data-candle-wick-index="${i}"]`).getAttribute('stroke'), color);
        assert.equal(paint(ui.$(`[data-volume-bar-index="${i}"]`)), color);
        if (!highlighted) assert.equal(color, '#91a1b8');
        else assert.ok(b.c > b.o ? parseInt(color.slice(1, 3), 16) > parseInt(color.slice(3, 5), 16) : parseInt(color.slice(3, 5), 16) > parseInt(color.slice(1, 3), 16));
      }
    }
    ui.$('[data-bar-index="4"]').dispatchEvent(new ui.window.MouseEvent('mousemove', { bubbles: true }));
    assert.match(ui.$('.tooltip').textContent, /均线之上 · MA3 11.00.*开收涨跌幅/);
    assert.match(ui.$('.ma-color-legend').textContent, /均线之上 · MA3 11.00/);
    ui.$('[data-chart-backgrounds]').click(); await frame(ui);
    assert.equal(ui.requests.length, before);
  }
  assert.deepEqual(ui.errors, []);
});

test('MA period validates input, restores schemes and preferences, keeps colors through zoom/slots and joins C cycling', async t => {
  const ui = setup(t, fixture, null); await waitFor(() => body(ui, 20));
  change(ui, '.candle-color-select', 'aboveMa'); change(ui, '.candle-ma-period', 3); await frame(ui);
  const before = ui.requests.length, color = paint(body(ui, 4));
  for (const value of ['', 0, 2.5, 12001]) {
    change(ui, '.candle-ma-period', value);
    assert.match(ui.$('.candle-ma-status').textContent, /1—12000.*保留上次有效/);
    assert.equal(JSON.parse(ui.window.localStorage.getItem('kline30.chart-indicators.v3')).colorMaPeriod, 3);
  }
  change(ui, '.candle-ma-period', 3);
  ui.$('.slot-toggle').click(); await frame(ui); assert.equal(paint(body(ui, 4)), color);
  ui.$('.stock-view').setDateWindow(0, 0); await frame(ui); assert.equal(paint(body(ui, 4)), color);
  const press = (key, shiftKey = false) => ui.$('.chart-scroll').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), shiftKey, bubbles: true, cancelable: true }));
  press('c'); assert.equal(ui.$('.candle-color-select').value, 'regression');
  press('C', true); assert.equal(ui.$('.candle-color-select').value, 'aboveMa');
  assert.equal(ui.requests.length, before);
  ui.$('.scheme-name').value = 'MA3配色'; ui.$('.scheme-save').click();
  change(ui, '.candle-ma-period', 5); ui.$('[data-color-mode="previousClose"]').click(); ui.$('.scheme-restore').click();
  await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复') && ui.$('.candle-ma-period').value === '3');
  assert.equal(ui.$('.candle-color-select').value, 'aboveMa');
  const restored = setup(t, fixture, null, savedPreferences(ui));
  await waitFor(() => body(restored, 4)?.dataset.colorReferenceKind === 'aboveMa');
  assert.equal(restored.$('.candle-ma-period').value, '3'); assert.equal(paint(body(restored, 4)), color);
  ui.$('.indicator-reset').click(); assert.equal(ui.$('.candle-ma-period').value, '20');
  assert.equal(ui.$('.candle-ma-settings').hidden, true);
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});
