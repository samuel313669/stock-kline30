const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, savedPreferences, tradingStorage } = require('./ui-fixture.cjs');
const fixture = require('./amplitude-change-fixture.cjs');
const key = 'kline30.chart-indicators.v3';
const preferences = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(() => ui.window.requestAnimationFrame(resolve)));
const ready = ui => waitFor(() => ui.$('[data-candle-body-index="4"]') && ui.$('#app').getAttribute('aria-busy') === 'false');
const stored = ui => JSON.parse(ui.window.localStorage.getItem(key));
const paint = node => node.getAttribute('fill') === 'none' ? node.getAttribute('stroke') : node.getAttribute('fill');
const input = (ui, field) => ui.$(`[data-amplitude-change-param="${field}"]`);
const press = (ui, node, key, shiftKey = false) => node.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, shiftKey, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true }));
const config = () => {
  const value = indicators.defaults(); value.amplitudeChangeColor.positionPeriod = 3;
  value.subPanes.forEach(pane => { pane.visible = ['volume', 'amount'].includes(pane.subIndicator); });
  return value;
};

test('trend mode, immediate independent checkboxes, fixed preview and detailed signed comparison', async t => {
  const ui = setup(t, fixture, null, { ...preferences, [key]: JSON.stringify(config()) }); await ready(ui);
  const before = ui.requests.length;
  ui.$('[data-color-mode="amplitudeVsChange"]').click(); await frame(ui);
  assert.equal(ui.$('[data-color-category="trend"]').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.$('[data-color-mode="amplitudeVsChange"]').dataset.colorGroup, 'trend');
  assert.equal(ui.$('.candle-amplitude-change-settings').hidden, false);
  assert.equal(ui.window.document.querySelectorAll('[data-amplitude-change]:checked').length, 2);
  assert.equal(paint(ui.$('[data-candle-body-index="2"]')), '#f16b73');
  assert.equal(paint(ui.$('[data-candle-body-index="4"]')), '#45c791');
  ui.$('.stock-view').focusBar(2);
  assert.match(ui.$('#chart-information').textContent, /实际比较区间.*振幅.*涨跌幅 -26\.6667%.*绝对涨跌幅 26\.6667%.*位置L=3.*命中低位/);
  ui.$('.stock-view').focusBar(4);
  assert.match(ui.$('#chart-information').textContent, /涨跌幅 \+26\.6667%.*命中高位/);
  assert.match(ui.$('.amplitude-change-legend').textContent, /振幅 > 绝对涨跌幅.*N=1.*低位≤20%.*高位≥80%/);
  assert.equal(ui.$('.color-depth-dot').parentElement.hidden, true);
  assert.equal(ui.$('.color-preview line[stroke="#ffd000"]'), null);
  assert.deepEqual(new Set([...ui.$('.color-preview').querySelectorAll('rect')].map(node => node.getAttribute('stroke'))), new Set(['#f16b73', '#45c791', '#91a1b8']));
  ui.$('[data-amplitude-change="low"]').click(); await frame(ui);
  assert.deepEqual(stored(ui).amplitudeChangeColor.selected, ['high']);
  assert.equal(paint(ui.$('[data-candle-body-index="2"]')), '#91a1b8');
  assert.equal(paint(ui.$('[data-candle-body-index="4"]')), '#45c791');
  ui.$('.stock-view').focusBar(2); assert.match(ui.$('#chart-information').textContent, /低位未勾选/);
  ui.$('[data-amplitude-change="high"]').click(); await frame(ui);
  assert.equal(ui.$('.candle-color-select').value, 'amplitudeVsChange');
  assert.deepEqual(stored(ui).amplitudeChangeColor.selected, []);
  for (const node of ui.window.document.querySelectorAll('[data-candle-body-index]')) assert.equal(paint(node), '#91a1b8');
  for (const node of ui.$('.color-preview').querySelectorAll('rect')) assert.equal(node.getAttribute('stroke'), '#91a1b8');
  assert.match(ui.$('.color-preview-chips').textContent, /全部灰色/);
  assert.match(ui.$('.flat-dot').parentElement.textContent, /全部灰色/);
  ui.$('[data-amplitude-change="low"]').click(); await frame(ui);
  assert.equal(paint(ui.$('[data-candle-body-index="2"]')), '#f16b73');
  assert.equal(paint(ui.$('[data-candle-body-index="4"]')), '#91a1b8');
  assert.equal(ui.requests.length, before); assert.deepEqual(ui.errors, []);
});

test('numeric parameters apply atomically on click or Enter; invalid drafts preserve chart and unrelated settings', async t => {
  const ui = setup(t, fixture, null, { ...preferences, [key]: JSON.stringify(config()) }); await ready(ui);
  ui.$('[data-color-mode="amplitudeVsChange"]').click(); await frame(ui);
  const before = ui.requests.length, previous = stored(ui), color = paint(ui.$('[data-candle-body-index="2"]'));
  input(ui, 'lookback').value = '2'; input(ui, 'positionPeriod').value = '1';
  input(ui, 'lookback').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  assert.deepEqual(stored(ui), previous);
  ui.$('.amplitude-change-apply').click();
  assert.match(ui.$('.amplitude-change-status').textContent, /位置周期L.*2—12000.*保留上次有效/);
  assert.deepEqual(stored(ui), previous); assert.equal(paint(ui.$('[data-candle-body-index="2"]')), color);
  input(ui, 'positionPeriod').value = '4'; input(ui, 'lowThreshold').value = '85';
  press(ui, input(ui, 'lowThreshold'), 'Enter');
  assert.match(ui.$('.amplitude-change-status').textContent, /低位<高位/); assert.deepEqual(stored(ui), previous);
  input(ui, 'lowThreshold').value = '15'; press(ui, input(ui, 'lowThreshold'), 'Enter'); await frame(ui);
  assert.match(ui.$('.amplitude-change-status').textContent, /已应用/);
  assert.deepEqual(stored(ui).amplitudeChangeColor, { selected: ['low', 'high'], periods: { day: 2 }, positionPeriod: 4, lowThreshold: 15, highThreshold: 80 });
  assert.deepEqual(stored(ui).volumePatternColor, previous.volumePatternColor);
  assert.deepEqual(stored(ui).subPanes, previous.subPanes);
  const valid = stored(ui);
  for (const n of ['', '0', '1.5', '12001']) {
    input(ui, 'lookback').value = n; ui.$('.amplitude-change-apply').click();
    assert.match(ui.$('.amplitude-change-status').textContent, /配色N.*1—12000/); assert.deepEqual(stored(ui), valid);
  }
  input(ui, 'lookback').value = '2'; input(ui, 'highThreshold').value = '';
  ui.$('.amplitude-change-apply').click(); assert.match(ui.$('.amplitude-change-status').textContent, /有限数值/);
  assert.deepEqual(stored(ui), valid); assert.equal(ui.requests.length, before); assert.deepEqual(ui.errors, []);
});

test('all periods and candle styles synchronize bodies, wicks, volume and amount; display changes preserve judgment', async t => {
  const settings = config(); settings.colorMode = 'amplitudeVsChange';
  const ui = setup(t, fixture, null, { ...preferences, [key]: JSON.stringify(settings) }); await ready(ui);
  for (const period of ['day', '30', '5', '15', '60', '120', 'week', 'month', 'cycle']) {
    if (period === 'cycle') ui.$('[data-cycle-toggle]').click();
    else ui.$(`[data-period="${period}"].chart-period-button`).click();
    await waitFor(() => ui.$('.stock-view').stockData.meta.period === period && ui.$('#app').getAttribute('aria-busy') === 'false');
    ui.$('.stock-view').setDateWindow(0, 10); await frame(ui);
    assert.equal(input(ui, 'lookback').value, '1');
    input(ui, 'lookback').value = '2'; ui.$('.amplitude-change-apply').click(); await frame(ui);
    const before = ui.requests.length, bars = ui.$('.stock-view').stockData.bars;
    const expected = indicators.calculateMain(bars, stored(ui), { period, times: [...new Set(bars.map(b => b.time))] }).references;
    for (const style of ['solid', 'upHollow', 'hollow']) {
      ui.$(`[data-candle-style="${style}"]`).click(); await frame(ui);
      for (const i of [0, 2, 4]) {
        const body = ui.$(`[data-candle-body-index="${i}"]`);
        assert.equal(paint(body), expected[i].color, period + '/' + style + '/' + i);
        assert.equal(body.dataset.amplitudeChangeHighlighted, String(expected[i].highlighted));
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
    assert.equal(ui.requests.length, before);
  }
  assert.deepEqual(stored(ui).amplitudeChangeColor.periods, Object.fromEntries(['day', '30', '5', '15', '60', '120', 'week', 'month', 'cycle'].map(period => [period, 2])));
  assert.deepEqual(ui.errors, []);
});

test('refresh, research scheme, reset and Alt+C cycling preserve independent settings without requests or backtests', async t => {
  const ui = setup(t, fixture, null, { ...tradingStorage(), ...preferences, [key]: JSON.stringify(config()),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none', view: 'trading' }) }); await ready(ui);
  let runs = 0; const original = ui.window.KlineTradingEngine.runBacktest;
  ui.window.KlineTradingEngine.runBacktest = (...args) => { runs++; return original(...args); };
  const before = ui.requests.length;
  ui.$('[data-color-mode="amplitudeVsChange"]').click();
  ui.$('[data-amplitude-change="low"]').click(); ui.$('[data-amplitude-change="high"]').click();
  input(ui, 'lookback').value = '7'; input(ui, 'positionPeriod').value = '9'; ui.$('.amplitude-change-apply').click();
  ui.$('.scheme-name').value = '振幅配色空选择'; ui.$('.scheme-save').click();
  const restored = setup(t, fixture, null, savedPreferences(ui)); await ready(restored);
  assert.equal(restored.$('.candle-color-select').value, 'amplitudeVsChange');
  assert.deepEqual(stored(restored).amplitudeChangeColor.selected, []);
  assert.equal(input(restored, 'lookback').value, '7'); assert.equal(input(restored, 'positionPeriod').value, '9');
  ui.$('[data-amplitude-change="low"]').click(); await frame(ui);
  const window = ui.$('.stock-view').getDateWindow();
  let index = indicators.colorModes.indexOf('amplitudeVsChange');
  for (const step of [1, -1]) for (let i = 0; i < indicators.colorModes.length; i++) {
    press(ui, ui.$('.chart-scroll'), step > 0 ? 'c' : 'C', step < 0);
    index = (index + step + indicators.colorModes.length) % indicators.colorModes.length;
    assert.equal(ui.$('.candle-color-select').value, indicators.colorModes[index]);
  }
  assert.deepEqual(ui.$('.stock-view').getDateWindow(), window);
  assert.equal(ui.requests.length, before); assert.equal(runs, 0);
  ui.$('.indicator-reset').click();
  assert.equal(ui.$('.candle-color-select').value, 'previousClose');
  assert.deepEqual(stored(ui).amplitudeChangeColor, indicators.amplitudeChangeDefaults());
  ui.$('.scheme-restore').click(); await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复'));
  assert.equal(ui.$('.candle-color-select').value, 'amplitudeVsChange');
  assert.deepEqual(stored(ui).amplitudeChangeColor.selected, []);
  assert.equal(input(ui, 'lookback').value, '7'); assert.equal(input(ui, 'positionPeriod').value, '9');
  assert.equal(runs, 0); assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('price sources, whole-candle setting and subchart N/filters leave the price-only judgment unchanged', async t => {
  const settings = config(); settings.colorMode = 'amplitudeVsChange';
  const ui = setup(t, fixture, null, { ...preferences, [key]: JSON.stringify(settings) }); await ready(ui);
  const before = ui.requests.length;
  const expected = [2, 4].map(i => paint(ui.$(`[data-candle-body-index="${i}"]`)));
  const change = (selector, value, type = 'change') => {
    const node = ui.$(selector); node.value = String(value); node.dispatchEvent(new ui.window.Event(type, { bubbles: true }));
  };
  for (const source of ['open', 'high', 'low', 'close', 'original']) {
    change('#chart-indicators [data-price-default]', source); change('.candle-color-style', 'whole'); await frame(ui);
    assert.deepEqual([2, 4].map(i => paint(ui.$(`[data-candle-body-index="${i}"]`))), expected);
  }
  ui.$('[data-chart-sub="changeAmplitude"]').click(); await frame(ui);
  change('.change-amplitude-periods', 7, 'input');
  for (const key of ['change', 'amplitude']) change(`[data-change-amplitude-threshold="${key}"]`, 10000, 'input');
  await frame(ui);
  assert.deepEqual([2, 4].map(i => paint(ui.$(`[data-candle-body-index="${i}"]`))), expected);
  assert.deepEqual(stored(ui).amplitudeChangeColor, settings.amplitudeChangeColor);
  assert.equal(ui.requests.length, before); assert.deepEqual(ui.errors, []);
});
