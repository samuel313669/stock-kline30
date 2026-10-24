const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, savedPreferences, tradingStorage } = require('./ui-fixture.cjs');
const fixture = require('./volume-pattern-fixture.cjs');
const key = 'kline30.chart-indicators.v3';
const preferences = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(() => ui.window.requestAnimationFrame(resolve)));
const ready = ui => waitFor(() => ui.$('[data-candle-body-index="4"]') && ui.$('#app').getAttribute('aria-busy') === 'false');
const stored = ui => JSON.parse(ui.window.localStorage.getItem(key));
const paint = node => node.getAttribute('fill') === 'none' ? node.getAttribute('stroke') : node.getAttribute('fill');
const input = (ui, field) => ui.$(`[data-volume-pattern-param="${field}"]`);
const change = (ui, selector, value) => { ui.$(selector).value = value; ui.$(selector).dispatchEvent(new ui.window.Event('change', { bubbles: true })); };
const press = (ui, node, key, shiftKey = false) => node.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, shiftKey, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true }));
const config = () => {
  const value = indicators.defaults(); value.volumePatternColor = { ...value.volumePatternColor, positionPeriod: 3, volumePeriod: 1 };
  value.subPanes.forEach(pane => { pane.visible = ['volume', 'amount'].includes(pane.subIndicator); });
  return value;
};

test('multi-select, clear, atomic validation, preview and detailed matches reuse loaded data', async t => {
  const ui = setup(t, fixture, null, { ...preferences, [key]: JSON.stringify(config()) }); await ready(ui);
  const before = ui.requests.length;
  ui.$('[data-color-mode="volumePattern"]').click(); await frame(ui);
  assert.equal(ui.$('[data-color-category="stage"]').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.$('[data-color-mode="volumePattern"]').hidden, false);
  assert.equal(ui.$('.candle-volume-pattern-settings').hidden, false);
  assert.deepEqual(stored(ui).volumePatternColor.selected, indicators.volumePatternDefaults().selected);
  assert.equal(ui.window.document.querySelectorAll('[data-volume-pattern]:checked').length, 4);
  ui.$('[data-volume-pattern="lowVolumeLowerShadow"]').click(); await frame(ui);
  assert.equal(paint(ui.$('[data-candle-body-index="2"]')), '#548de0');
  ui.$('.stock-view').focusBar(2);
  assert.match(ui.$('#chart-information').textContent, /位置3根（含本根）.*此前1根均量.*量比.*实体涨跌幅.*全部命中：低位放量上涨、低位放量长下影线.*最终显色：低位放量长下影线/);
  assert.match(ui.$('.color-preview-chips').textContent, /低位放量长下影线/);
  assert.match(ui.$('.volume-pattern-legend').textContent, /低位放量长下影线/);
  assert.match(ui.$('.volume-pattern-legend').textContent, /低位≤20%.*高位≥80%.*放量≥2倍.*缩量≤0.5倍.*长影线≥实体2倍且占振幅≥50%/);
  ui.$('[data-volume-pattern-action="all"]').click();
  assert.equal(stored(ui).volumePatternColor.selected.length, 12);
  assert.deepEqual(new Set([...ui.$('.color-preview').querySelectorAll('rect')].map(node => node.getAttribute('stroke'))),
    new Set([...Object.values(indicators.volumePatterns).map(spec => spec.color), '#91a1b8']));
  ui.$('[data-volume-pattern-action="clear"]').click(); await frame(ui);
  assert.equal(ui.$('.candle-color-select').value, 'volumePattern');
  for (const node of ui.window.document.querySelectorAll('[data-candle-body-index]')) assert.equal(paint(node), '#91a1b8');
  for (const node of ui.$('.color-preview').querySelectorAll('rect')) assert.equal(node.getAttribute('stroke'), '#91a1b8');
  assert.match(ui.$('.flat-dot').parentElement.textContent, /全部灰色/);
  assert.match(ui.$('.color-preview-chips').textContent, /全部灰色/);
  const lastValid = stored(ui).volumePatternColor;
  input(ui, 'positionPeriod').value = '1'; input(ui, 'volumePeriod').value = '2';
  input(ui, 'volumePeriod').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  assert.deepEqual(stored(ui).volumePatternColor, lastValid, 'editing alone never applies a partial parameter set');
  ui.$('.volume-pattern-apply').click();
  assert.match(ui.$('.volume-pattern-status').textContent, /位置周期.*2—12000/);
  assert.deepEqual(stored(ui).volumePatternColor, lastValid);
  input(ui, 'positionPeriod').value = '4'; input(ui, 'lowThreshold').value = '85';
  press(ui, input(ui, 'lowThreshold'), 'Enter');
  assert.match(ui.$('.volume-pattern-status').textContent, /低位<高位/);
  assert.deepEqual(stored(ui).volumePatternColor, lastValid);
  input(ui, 'lowThreshold').value = '15'; press(ui, input(ui, 'lowThreshold'), 'Enter');
  assert.equal(stored(ui).volumePatternColor.positionPeriod, 4); assert.equal(stored(ui).volumePatternColor.volumePeriod, 2);
  assert.equal(stored(ui).volumePatternColor.lowThreshold, 15);
  assert.match(ui.$('.volume-pattern-status').textContent, /已应用/);
  const valid = stored(ui).volumePatternColor;
  input(ui, 'expansionRatio').value = ''; ui.$('.volume-pattern-apply').click();
  assert.match(ui.$('.volume-pattern-status').textContent, /有限数值/); assert.deepEqual(stored(ui).volumePatternColor, valid);
  assert.equal(ui.requests.length, before); assert.deepEqual(ui.errors, []);
});

test('all periods and candle styles share exact colors with wicks and volume/amount, including dojis and empty history', async t => {
  const settings = config(); settings.colorMode = 'volumePattern'; settings.volumePatternColor.selected = Object.keys(indicators.volumePatterns);
  const ui = setup(t, fixture, null, { ...preferences, [key]: JSON.stringify(settings) }); await ready(ui);
  for (const period of ['day', '30', '5', '15', '60', '120', 'week', 'month', 'cycle']) {
    if (period === 'cycle') ui.$('[data-cycle-toggle]').click();
    else ui.$(`[data-period="${period}"].chart-period-button`).click();
    await waitFor(() => ui.$('.stock-view').stockData.meta.period === period && ui.$('#app').getAttribute('aria-busy') === 'false');
    ui.$('.stock-view').setDateWindow(0, 10); await frame(ui);
    const before = ui.requests.length, bars = ui.$('.stock-view').stockData.bars;
    const expected = indicators.calculateMain(bars, stored(ui), { period, times: [...new Set(bars.map(b => b.time))] }).references;
    for (const style of ['solid', 'upHollow', 'hollow']) {
      ui.$(`[data-candle-style="${style}"]`).click(); await frame(ui);
      for (const i of [0, 2, 4]) {
        const body = ui.$(`[data-candle-body-index="${i}"]`);
        assert.equal(paint(body), expected[i].color, period + '/' + style + '/' + i);
        assert.equal(body.dataset.volumePatternFinal, expected[i].finalPattern || '');
        assert.equal(body.getAttribute('fill') === 'none', bars[i].o !== bars[i].c && (style === 'hollow' || style === 'upHollow' && bars[i].c > bars[i].o));
        assert.equal(ui.$(`[data-candle-wick-index="${i}"]`).getAttribute('stroke'), expected[i].color);
        for (const sub of ['volume', 'amount']) assert.equal(paint(ui.$(`[data-${sub}-bar-index="${i}"]`)), expected[i].color);
      }
    }
    ui.$('.stock-view').focusBar(0); assert.match(ui.$('#chart-information').textContent, /历史不足/);
    const color = paint(ui.$('[data-candle-body-index="2"]'));
    ui.$('[data-chart-backgrounds]').click(); await frame(ui); assert.equal(paint(ui.$('[data-candle-body-index="2"]')), color);
    if (period === '30') {
      ui.$('.slot-toggle').click(); await frame(ui); assert.equal(paint(ui.$('[data-candle-body-index="2"]')), color);
      ui.$('.slot-toggle').click();
      ui.$('.stock-view').setDateWindow(0, 2); await frame(ui); assert.equal(paint(ui.$('[data-candle-body-index="2"]')), color);
    }
    assert.equal(input(ui, 'positionPeriod').value, '3'); assert.equal(ui.requests.length, before);
  }
  assert.deepEqual(ui.errors, []);
});

test('preferences, empty research scheme, reset and C cycling retain independent settings without backtests', async t => {
  const ui = setup(t, fixture, null, { ...tradingStorage(), ...preferences, [key]: JSON.stringify(config()),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none', view: 'trading' }) }); await ready(ui);
  let runs = 0; const original = ui.window.KlineTradingEngine.runBacktest;
  ui.window.KlineTradingEngine.runBacktest = (...args) => { runs++; return original(...args); };
  const before = ui.requests.length;
  ui.$('[data-color-mode="volumePattern"]').click(); ui.$('[data-volume-pattern-action="clear"]').click();
  input(ui, 'positionPeriod').value = '7'; input(ui, 'shadowRangePct').value = '60'; ui.$('.volume-pattern-apply').click();
  ui.$('.scheme-name').value = '量价形态空选择'; ui.$('.scheme-save').click();
  const restored = setup(t, fixture, null, savedPreferences(ui)); await ready(restored);
  assert.equal(restored.$('.candle-color-select').value, 'volumePattern');
  assert.deepEqual(stored(restored).volumePatternColor.selected, []); assert.equal(input(restored, 'positionPeriod').value, '7');
  assert.match(restored.$('.flat-dot').parentElement.textContent, /全部灰色/);
  ui.$('[data-volume-pattern-action="all"]').click(); await frame(ui);
  ui.$('.stock-view').focusBar(2);
  const dateWindow = ui.$('.stock-view').getDateWindow();
  let index = indicators.colorModes.indexOf('volumePattern');
  for (const step of [1, -1]) for (let i = 0; i < indicators.colorModes.length; i++) {
    press(ui, ui.$('.chart-scroll'), step > 0 ? 'c' : 'C', step < 0);
    index = (index + step + indicators.colorModes.length) % indicators.colorModes.length;
    assert.equal(ui.$('.candle-color-select').value, indicators.colorModes[index]);
  }
  assert.equal(stored(ui).volumePatternColor.selected.length, 12); assert.deepEqual(ui.$('.stock-view').getDateWindow(), dateWindow);
  assert.equal(ui.requests.length, before); assert.equal(runs, 0);
  ui.$('.indicator-reset').click();
  assert.equal(ui.$('.candle-color-select').value, 'previousClose'); assert.deepEqual(stored(ui).volumePatternColor, indicators.volumePatternDefaults());
  ui.$('.scheme-restore').click(); await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复'));
  assert.equal(ui.$('.candle-color-select').value, 'volumePattern');
  assert.deepEqual(stored(ui).volumePatternColor.selected, []); assert.equal(input(ui, 'positionPeriod').value, '7');
  assert.equal(runs, 0); assert.deepEqual([...ui.errors, ...restored.errors], []);
});
