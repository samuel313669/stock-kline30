const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const { setup, waitFor, jsonResponse, stocks, dates, savedPreferences } = require('./ui-fixture.cjs');

function fixture(req) {
  if (req.route !== '/api/stocks/000001') return;
  const params = new URL(req.url, 'http://localhost').searchParams, period = params.get('period') || '30';
  const minutes = Number(period), slots = minutes ? [570, 780].flatMap(start => Array.from({ length: 120 / minutes }, (_, i) => start + (i + 1) * minutes))
    .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
  const bars = dates.slice(0, 6).flatMap((date, day) => slots.map((time, i) => {
    const index = day * slots.length + i;
    return [date, time, 10, 12 + index * .02, 8 - index * .005, index % 2 ? 9 : 11, 100, 1000];
  }));
  return jsonResponse({ ...stocks[0], bars, meta: { period }, previousCloses: Object.fromEntries(dates.map(date => [date, { date, close: 10 }])) });
}
const change = (ui, selector, value) => { const el = ui.$(selector); el.value = value; el.dispatchEvent(new ui.window.Event('change', { bubbles: true })); };
const body = (ui, i) => ui.$(`[data-candle-body-index="${i}"]`);
const paint = node => node.getAttribute('fill') === 'none' ? node.getAttribute('stroke') : node.getAttribute('fill');
async function mode(ui, value) {
  change(ui, '.candle-color-select', value);
  await waitFor(() => body(ui, 3)?.dataset.colorReferenceKind === value);
}

test('four stage modes paint each candle, wick and volume independently through every timeframe and candle style', async t => {
  const ui = setup(t, fixture, null); await waitFor(() => body(ui, 3));
  const modes = Object.keys(indicators.stageColorModes);
  for (const period of ['30', '5', '15', '60', '120', 'day', 'week', 'month']) {
    ui.$(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => ui.$('#app').getAttribute('aria-busy') === 'false' && ui.$('.stock-view').stockData.meta.period === period);
    const before = ui.requests.length;
    for (const value of modes) {
      await mode(ui, value);
      const bullish = value.endsWith('Bull');
      for (const style of ['solid', 'upHollow', 'hollow']) {
        ui.$(`[data-candle-style="${style}"]`).click();
        await waitFor(() => (body(ui, 4).getAttribute('fill') === 'none') === (style !== 'solid'));
        for (const i of [0, 2, 3, 4, 5]) {
          const color = paint(body(ui, i)), hit = i >= 3 && (bullish ? i % 2 === 0 : i % 2 === 1);
          assert.equal(body(ui, i).dataset.stageHighlighted, String(hit), period + ' ' + value + ' ' + i);
          assert.equal(body(ui, i).dataset.stageLength, String(i));
          assert.equal(ui.$(`[data-candle-wick-index="${i}"]`).getAttribute('stroke'), color);
          assert.equal(paint(ui.$(`[data-volume-bar-index="${i}"]`)), color);
          if (!hit) assert.equal(color, '#91a1b8');
          else assert.ok(bullish ? parseInt(color.slice(1, 3), 16) > parseInt(color.slice(3, 5), 16) : parseInt(color.slice(3, 5), 16) > parseInt(color.slice(1, 3), 16));
        }
      }
      ui.$('[data-bar-index="4"]').dispatchEvent(new ui.window.MouseEvent('mousemove', { bubbles: true }));
      assert.match(ui.$('.tooltip').textContent, new RegExp(indicators.stageColorModes[value].label));
      assert.match(ui.$('.tooltip').textContent, /实际比较4.*开收涨跌幅 \+10.00%/);
      assert.match(ui.$('.stage-color-legend').textContent, /范围3—480.*实际比较4/);
      assert.equal(ui.$('.stage-color-legend').hidden, false);
    }
    assert.equal(ui.requests.length, before, 'color and style changes make no requests');
  }
  assert.deepEqual(ui.errors, []);
});

test('stage coloring ignores all background switches, survives hidden slots and viewport changes and restores with schemes and C shortcuts', async t => {
  const ui = setup(t, fixture, null); await waitFor(() => body(ui, 4)); await mode(ui, 'stageHighBull');
  const before = ui.requests.length, color = paint(body(ui, 4));
  for (const selector of ['.record-enabled', '[data-chart-backgrounds]', '.record-type[data-record-type="high"]']) {
    ui.$(selector).click(); await new Promise(resolve => ui.window.requestAnimationFrame(resolve));
    assert.equal(paint(body(ui, 4)), color);
  }
  ui.$('.slot-toggle').click(); await new Promise(resolve => ui.window.requestAnimationFrame(resolve));
  assert.equal(paint(body(ui, 4)), color);
  ui.$('.range-preset[data-days="1"]').click();
  await waitFor(() => ui.$('.stock-view').getDateWindow().start === dates[5]);
  ui.$('.stock-view').setDateWindow(0, 0);
  await waitFor(() => body(ui, 4)); assert.equal(paint(body(ui, 4)), color);
  ui.$('.range-preset[data-days="6"]').click();
  const press = (key, shiftKey = false) => ui.$('.chart-svg').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), shiftKey, bubbles: true, cancelable: true }));
  press('c'); await waitFor(() => ui.$('.candle-color-select').value === 'stageHighBear');
  press('C', true); await waitFor(() => ui.$('.candle-color-select').value === 'stageHighBull');
  assert.equal(ui.requests.length, before);
  ui.$('.scheme-name').value = '阶段阳线'; ui.$('.scheme-save').click();
  ui.$('[data-color-mode="previousClose"]').click(); ui.$('.scheme-restore').click();
  await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复') && ui.$('.candle-color-select').value === 'stageHighBull');
  const restored = setup(t, fixture, null, savedPreferences(ui));
  await waitFor(() => restored.$('.candle-color-select')?.value === 'stageHighBull' && body(restored, 4));
  assert.equal(paint(body(restored, 4)), color);
  assert.equal(JSON.parse(restored.window.localStorage.getItem('kline30.chart-indicators.v3')).version, 4);
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});
