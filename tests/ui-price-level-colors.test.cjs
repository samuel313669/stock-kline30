const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const { setup, waitFor, savedPreferences, tradingStorage } = require('./ui-fixture.cjs');
const { fixture } = require('./price-level-color-fixture.cjs');
const modes = Object.keys(indicators.priceLevelColorModes);
const config = () => {
  const settings = indicators.defaults();
  settings.priceLevels.lookback = 7; settings.priceLevels.confirmation = 1;
  settings.subPanes.forEach(pane => { pane.visible = ['volume', 'amount'].includes(pane.subIndicator); });
  return settings;
};
const saved = (settings = config(), view = 'chart') => ({ 'kline30.chart-indicators.v3': JSON.stringify(settings),
  'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none', view }) });
const body = (ui, i) => ui.$(`[data-candle-body-index="${i}"]`);
const paint = node => node.getAttribute('fill') === 'none' ? node.getAttribute('stroke') : node.getAttribute('fill');
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(() => ui.window.requestAnimationFrame(resolve)));
const ready = ui => waitFor(() => body(ui, 12) && ui.$('#app').getAttribute('aria-busy') === 'false');
const stored = ui => JSON.parse(ui.window.localStorage.getItem('kline30.chart-indicators.v3'));
const change = (ui, selector, value) => { ui.$(selector).value = value; ui.$(selector).dispatchEvent(new ui.window.Event('change', { bubbles: true })); };
const draft = (ui, key, value) => {
  const input = ui.$(`[data-price-level-param="${key}"]`); input.value = value;
  input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
};
const apply = async ui => { ui.$('.price-level-settings button[type="submit"]').click(); await frame(ui); };

test('four trend entries synchronize fixed bodies, wicks, volume and amount across periods and candle styles', async t => {
  const ui = setup(t, fixture, null, saved()); await ready(ui);
  let calculatorCalls = 0;
  const original = ui.window.KlineIndicators.createPriceLevelCalculator;
  ui.window.KlineIndicators.createPriceLevelCalculator = (...args) => { calculatorCalls++; return original(...args); };
  for (const period of ['day', '30', '5', '15', '60', '120', 'week', 'month', 'cycle']) {
    if (period === 'cycle') ui.$('[data-cycle-toggle]').click();
    else ui.$(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => ui.$('.stock-view').stockData.meta.period === period && ui.$('#app').getAttribute('aria-busy') === 'false');
    ui.$('.stock-view').setDateWindow(0, new Set(ui.$('.stock-view').stockData.bars.map(bar => bar.date)).size);
    await frame(ui);
    const before = ui.requests.length, beforeCalculators = calculatorCalls;
    for (const mode of modes) {
      const button = ui.$(`[data-color-mode="${mode}"]`);
      assert.equal(button.dataset.colorGroup, 'trend');
      button.click(); await frame(ui);
      assert.equal(button.hidden, false); assert.equal(button.getAttribute('aria-pressed'), 'true');
      assert.equal(ui.$('[data-color-category="trend"]').getAttribute('aria-pressed'), 'true');
      assert.equal(ui.$('.extrema-color-legend').hidden, true);
      assert.equal(ui.$('.color-depth-dot').parentElement.hidden, true);
      const stock = ui.$('.stock-view').stockData, bars = stock.bars;
      const result = indicators.calculateMain(bars, stored(ui), { period, times: [...new Set(bars.map(b => b.time))], calendar: stock.calendar }).references;
      assert.ok(result.some(r => r.highlighted), period + '/' + mode + ' should have hits');
      for (const style of period === 'day' ? ['solid', 'upHollow', 'hollow'] : ['upHollow']) {
        ui.$(`[data-candle-style="${style}"]`).click(); await frame(ui);
        for (const i of new Set([0, 6, 7, 8, 12, result.findIndex(r => r.highlighted), result.findIndex((r, i) => i >= 7 && !r.highlighted)])) {
          const node = body(ui, i); if (!node) continue;
          const expected = result[i].highlighted ? result[i].fixedColor : '#91a1b8', b = bars[i];
          assert.equal(paint(node), expected, period + '/' + mode + '/' + i);
          assert.equal(node.dataset.priceLevelHighlighted, String(result[i].highlighted));
          assert.equal(node.getAttribute('fill') === 'none', b.o !== b.c && (style === 'hollow' || style === 'upHollow' && b.c > b.o));
          assert.equal(ui.$(`[data-candle-wick-index="${i}"]`).getAttribute('stroke'), expected);
          for (const sub of ['volume', 'amount']) {
            const column = ui.$(`[data-${sub}-bar-index="${i}"]`);
            assert.equal(paint(column), expected);
            assert.equal(column.getAttribute('fill') === 'none', b.c > b.o);
          }
        }
      }
      const index = result.findIndex(r => r.highlighted);
      ui.$('.stock-view').focusBar(index);
      assert.match(ui.$('#chart-information').textContent, /上一根参考时点.*本根收盘.*命中（固定/);
      assert.match(ui.$('.price-level-color-legend').textContent, new RegExp(bars[index - 1].date + ' ' + bars[index - 1].time));
      assert.match(ui.$('.color-preview-chips').textContent, /命中（固定.*未命中／相等／缺数据/);
      const colors = [...ui.window.document.querySelectorAll('.color-preview rect')].map(node => node.getAttribute('stroke'));
      assert.deepEqual([...new Set(colors)].sort(), ['#91a1b8', indicators.priceLevelColorModes[mode].color].sort());
    }
    assert.equal(calculatorCalls, beforeCalculators); // Settings and styles reuse the series' line calculator.
    assert.equal(ui.requests.length, before);
  }
  assert.deepEqual(ui.errors, []);
});

test('applied lookback and confirmation invalidate color cache; drafts, visibility, chart window and hidden slots do not', async t => {
  const ui = setup(t, fixture, null, saved()); await ready(ui);
  change(ui, '.candle-color-select', 'supportBreakdown'); await frame(ui);
  const before = ui.requests.length, view = ui.$('.stock-view');
  assert.equal(paint(body(ui, 7)), '#45c791');
  let calculations = 0; const original = ui.window.KlineIndicators.calculateMain;
  ui.window.KlineIndicators.calculateMain = (...args) => { calculations++; return original(...args); };
  draft(ui, 'lookback', '9'); draft(ui, 'confirmation', '3'); await frame(ui);
  assert.equal(paint(body(ui, 7)), '#45c791'); assert.equal(calculations, 0);
  for (const selector of ['[data-price-level-enabled]', '[data-price-level-visible="support"]', '[data-chart-backgrounds]', '[data-chart-gaps]']) {
    ui.$(selector).click(); await frame(ui); assert.equal(paint(body(ui, 7)), '#45c791');
  }
  assert.equal(calculations, 0); assert.equal(stored(ui).priceLevels.lookback, 7);
  await apply(ui); assert.equal(calculations, 1);
  assert.equal(paint(body(ui, 7)), '#91a1b8'); assert.match(body(ui, 7).dataset.priceLevelReason, /历史不足9根/);
  draft(ui, 'lookback', '7'); draft(ui, 'confirmation', '1'); await apply(ui);
  assert.equal(calculations, 2); assert.equal(paint(body(ui, 7)), '#45c791');
  draft(ui, 'confirmation', '3'); await apply(ui);
  assert.equal(calculations, 3); assert.equal(paint(body(ui, 7)), '#91a1b8'); assert.match(body(ui, 7).dataset.priceLevelReason, /无合格已确认波段/);
  draft(ui, 'confirmation', '4'); await apply(ui);
  assert.equal(calculations, 3); assert.equal(stored(ui).priceLevels.confirmation, 3);
  assert.match(ui.$('.price-level-status').textContent, /至少.*保留上一组有效设置/);
  draft(ui, 'confirmation', '1'); await apply(ui);
  view.focusBar(7); view.setDateWindow(5, 15); await frame(ui);
  assert.equal(paint(body(ui, 7)), '#45c791'); assert.equal(calculations, 4);
  view.setDateWindow(0, 30); await frame(ui); assert.equal(paint(body(ui, 7)), '#45c791');
  assert.equal(ui.requests.length, before);
  ui.$('.chart-period-button[data-period="30"]').click();
  await waitFor(() => ui.$('.stock-view').stockData.meta.period === '30' && ui.$('#app').getAttribute('aria-busy') === 'false');
  ui.$('.stock-view').setDateWindow(0, 40); await frame(ui);
  const color = paint(body(ui, 7)), reference = body(ui, 7).dataset.colorReferenceValue;
  const toggle = ui.window.document.querySelectorAll('.slot-toggle')[2]; toggle.click(); await frame(ui);
  assert.equal(paint(body(ui, 7)), color); assert.equal(body(ui, 7).dataset.colorReferenceValue, reference);
  assert.deepEqual(ui.errors, []);
});

test('calendar context rejects a current missing trading day, and cursor explains missing history and missing pivots', async t => {
  const settings = config(); settings.colorMode = 'bottomBreakdown';
  const ui = setup(t, req => {
    const response = fixture(req); if (!response) return;
    return response.json().then(data => {
      data.bars.splice(6, 1); // Remove the trading day immediately before the first breakout.
      return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });
    });
  }, null, saved(settings));
  await ready(ui);
  const node = body(ui, 6); assert.equal(paint(node), '#91a1b8'); assert.match(node.dataset.priceLevelReason, /缺失交易日/);
  ui.$('.stock-view').focusBar(6); assert.match(ui.$('#chart-information').textContent, /缺失交易日.*灰色/);
  ui.$('.stock-view').focusBar(1); assert.match(ui.$('.price-level-color-legend').textContent, /历史不足7根/);
  assert.deepEqual(ui.errors, []);
});

test('preferences, schemes, full shortcut cycling, adjustment and strategy view restore the modes and applied parameters', async t => {
  const ui = setup(t, fixture, null, { ...tradingStorage(), ...saved(config(), 'trading') }); await ready(ui);
  let runs = 0; const original = ui.window.KlineTradingEngine.runBacktest;
  ui.window.KlineTradingEngine.runBacktest = (...args) => { runs++; return original(...args); };
  const before = ui.requests.length;
  for (const mode of modes) { ui.$(`[data-color-mode="${mode}"]`).click(); await frame(ui); assert.equal(stored(ui).colorMode, mode); }
  ui.$('.scheme-name').value = '上一根价位突破'; ui.$('.scheme-save').click();
  const restored = setup(t, fixture, null, savedPreferences(ui)); await ready(restored);
  assert.equal(restored.$('.candle-color-select').value, 'topBreakout'); assert.equal(stored(restored).priceLevels.lookback, 7);
  const press = reverse => ui.$('.chart-scroll').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: reverse ? 'C' : 'c', altKey: true, shiftKey: reverse, bubbles: true, cancelable: true }));
  for (const reverse of [false, true]) {
    let index = indicators.colorModes.indexOf(stored(ui).colorMode);
    for (let i = 0; i < indicators.colorModes.length; i++) {
      press(reverse); index = (index + (reverse ? -1 : 1) + indicators.colorModes.length) % indicators.colorModes.length;
      assert.equal(ui.$('.candle-color-select').value, indicators.colorModes[index]);
    }
  }
  assert.equal(ui.requests.length, before); assert.equal(runs, 0);
  ui.$('.indicator-reset').click(); assert.equal(stored(ui).colorMode, 'previousClose');
  ui.$('.scheme-restore').click(); await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复'));
  assert.equal(stored(ui).colorMode, 'topBreakout'); assert.equal(stored(ui).priceLevels.confirmation, 1);
  assert.equal(runs, 0);
  change(restored, '#adjustment', 'qfq');
  await waitFor(() => restored.$('.stock-view').stockData.meta.adjustmentKey === 'qfq' && restored.$('#app').getAttribute('aria-busy') === 'false');
  await frame(restored);
  assert.equal(body(restored, 12).dataset.colorReferenceValue, String(Number(body(ui, 12).dataset.colorReferenceValue) * 2));
  assert.equal(paint(body(restored, 12)), paint(body(ui, 12)));
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});
