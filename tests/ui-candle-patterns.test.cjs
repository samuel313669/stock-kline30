const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, savedPreferences, tradingStorage } = require('./ui-fixture.cjs');
const fixture = require('./candle-pattern-fixture.cjs');
const modes = ['bullishEngulfing', 'bearishEngulfing', 'stageShock'];
const key = 'kline30.chart-indicators.v3';
const preferences = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(() => ui.window.requestAnimationFrame(resolve)));
const ready = ui => waitFor(() => ui.$('[data-candle-body-index="4"]') && ui.$('#app').getAttribute('aria-busy') === 'false');
const stored = ui => JSON.parse(ui.window.localStorage.getItem(key));
const paint = node => node.getAttribute('fill') === 'none' ? node.getAttribute('stroke') : node.getAttribute('fill');
const input = (ui, field) => ui.$(`[data-stage-shock-param="${field}"]`);
const change = (ui, selector, value) => { ui.$(selector).value = value; ui.$(selector).dispatchEvent(new ui.window.Event('change', { bubbles: true })); };
const press = (ui, node, key, shiftKey = false) => node.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, shiftKey, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true }));
const config = () => {
  const value = indicators.defaults(); value.stageShockColor = { lookback: 1, threshold: 20, followBars: 3 };
  value.subPanes.forEach(pane => { pane.visible = ['volume', 'amount'].includes(pane.subIndicator); });
  return value;
};

test('three independent stage entries, shared immediate comparison, fixed preview, legend and cursor detail', async t => {
  const ui = setup(t, fixture, null, { ...preferences, [key]: JSON.stringify(config()) }); await ready(ui);
  const before = ui.requests.length;
  for (const mode of modes) {
    ui.$(`[data-color-mode="${mode}"]`).click(); await frame(ui);
    assert.equal(ui.$('[data-color-category="stage"]').getAttribute('aria-pressed'), 'true');
    assert.equal(ui.$(`[data-color-mode="${mode}"]`).dataset.colorGroup, 'stage');
    assert.equal(ui.$('.candle-engulfing-settings').hidden, mode === 'stageShock');
    assert.equal(ui.$('.candle-stage-shock-settings').hidden, mode !== 'stageShock');
    assert.equal(ui.$('.color-preview line[stroke="#ffd000"]'), null);
    for (const sample of ui.$('.color-preview').querySelectorAll('rect')) {
      if (sample.getAttribute('stroke') === '#f16b73') assert.equal(sample.dataset.direction, 'up');
      if (sample.getAttribute('stroke') === '#45c791') assert.equal(sample.dataset.direction, 'down');
    }
    assert.equal(ui.$('.color-depth-dot').parentElement.hidden, true);
    assert.equal(ui.$('.candle-pattern-legend').hidden, false);
    const index = mode === 'bullishEngulfing' ? 1 : 2;
    ui.$('.stock-view').focusBar(index);
    assert.match(ui.$('#chart-information').textContent, new RegExp(indicators.candlePatternModes[mode].label));
    if (mode === 'stageShock') {
      assert.match(ui.$('#chart-information').textContent, /最近先前触发柱.*触发首根前收.*触发振幅.*后续第1\/3根/);
      assert.match(ui.$('.candle-pattern-legend').textContent, /N=1.*振幅≥20%.*第1—3根/);
    } else assert.match(ui.$('#chart-information').textContent, /实体口径.*前根范围.*本根范围.*命中/);
  }
  change(ui, '.candle-color-select', 'bullishEngulfing'); change(ui, '.candle-engulfing-comparison', 'range'); await frame(ui);
  change(ui, '.candle-color-select', 'bearishEngulfing');
  assert.equal(ui.$('.candle-engulfing-comparison').value, 'range');
  ui.$('.stock-view').focusBar(2); assert.match(ui.$('#chart-information').textContent, /整根口径/);
  assert.equal(ui.requests.length, before); assert.deepEqual(ui.errors, []);
});

test('shock drafts apply atomically on click or Enter, reject invalid parameters and preserve the last result', async t => {
  const ui = setup(t, fixture, null, { ...preferences, [key]: JSON.stringify(config()) }); await ready(ui);
  ui.$('[data-color-mode="stageShock"]').click(); await frame(ui);
  const before = ui.requests.length, previous = stored(ui), color = paint(ui.$('[data-candle-body-index="2"]'));
  input(ui, 'lookback').value = '2'; input(ui, 'followBars').value = '0';
  input(ui, 'lookback').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  assert.deepEqual(stored(ui), previous); ui.$('.stage-shock-apply').click();
  assert.match(ui.$('.stage-shock-status').textContent, /后续M.*1—12000.*保留上次有效/);
  assert.deepEqual(stored(ui), previous); assert.equal(paint(ui.$('[data-candle-body-index="2"]')), color);
  ui.$('[data-candle-style="hollow"]').click(); assert.equal(input(ui, 'followBars').value, '0');
  input(ui, 'followBars').value = '4'; input(ui, 'threshold').value = '25';
  press(ui, input(ui, 'threshold'), 'Enter'); await frame(ui);
  assert.deepEqual(stored(ui).stageShockColor, { lookback: 2, threshold: 25, followBars: 4 });
  assert.match(ui.$('.stage-shock-status').textContent, /已应用/);
  const valid = stored(ui);
  for (const field of ['lookback', 'followBars', 'threshold']) {
    for (const value of ['', '0', '-1', ...(field === 'threshold' ? [] : ['1.5', '12001'])]) {
      input(ui, field).value = value; ui.$('.stage-shock-apply').click();
      assert.match(ui.$('.stage-shock-status').textContent, /阶段剧振.*保留上次有效/); assert.deepEqual(stored(ui), valid);
    }
    input(ui, field).value = String(valid.stageShockColor[field]);
  }
  assert.equal(ui.requests.length, before); assert.deepEqual(ui.errors, []);
});

test('all periods and candle styles synchronize body, wick and volume/amount; offscreen triggers and hidden bars still count', async t => {
  const ui = setup(t, fixture, null, { ...preferences, [key]: JSON.stringify(config()) }); await ready(ui);
  for (const period of ['day', '30', '5', '15', '60', '120', 'week', 'month', 'cycle']) {
    if (period === 'cycle') ui.$('[data-cycle-toggle]').click(); else ui.$(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => ui.$('.stock-view').stockData.meta.period === period && ui.$('#app').getAttribute('aria-busy') === 'false');
    // Keep all loaded history for calculation while drawing only enough bars for the assertions.
    const visibleDays = Number(period) ? Math.ceil(7 / (240 / Number(period))) : 7;
    ui.$('.stock-view').setDateWindow(0, visibleDays); await frame(ui);
    const before = ui.requests.length, bars = ui.$('.stock-view').stockData.bars;
    for (const mode of modes) {
      change(ui, '.candle-color-select', mode); await frame(ui);
      const expected = indicators.calculateMain(bars, stored(ui), { period, calendar: ui.$('.stock-view').stockData.calendar, times: [...new Set(bars.map(b => b.time))] }).references;
      for (const style of ['solid', 'upHollow', 'hollow']) {
        ui.$(`[data-candle-style="${style}"]`).click(); await frame(ui);
        for (const i of [0, 1, 2, 3, 5, 6]) {
          const body = ui.$(`[data-candle-body-index="${i}"]`);
          assert.equal(paint(body), expected[i].color, period + '/' + mode + '/' + i);
          assert.equal(body.dataset.candlePatternHighlighted, String(expected[i].highlighted));
          assert.equal(body.getAttribute('fill') === 'none', bars[i].o !== bars[i].c && (style === 'hollow' || style === 'upHollow' && bars[i].c > bars[i].o));
          assert.equal(ui.$(`[data-candle-wick-index="${i}"]`).getAttribute('stroke'), expected[i].color);
          for (const sub of ['volume', 'amount']) assert.equal(paint(ui.$(`[data-${sub}-bar-index="${i}"]`)), expected[i].color);
        }
      }
    }
    const color = paint(ui.$('[data-candle-body-index="5"]'));
    ui.$('[data-chart-backgrounds]').click(); await frame(ui); assert.equal(paint(ui.$('[data-candle-body-index="5"]')), color);
    if (period === '30') {
      ui.$('.slot-toggle').click(); await frame(ui); assert.equal(paint(ui.$('[data-candle-body-index="5"]')), color);
      ui.$('.slot-toggle').click();
      ui.$('.stock-view').setDateWindow(1, 2); await frame(ui);
      // The daily window has moved; these indices belong to an earlier day and no longer render.
      const first = [...ui.window.document.querySelectorAll('[data-candle-body-index]')].find(node => Number(node.dataset.candleBodyIndex) >= 8);
      assert.equal(paint(first), '#91a1b8');
    } else if (period === 'day') {
      ui.$('.stock-view').setDateWindow(3, 3); await frame(ui);
      assert.equal(paint(ui.$('[data-candle-body-index="5"]')), color);
      ui.$('.stock-view').focusBar(5); assert.match(ui.$('#chart-information').textContent, /最近先前触发柱.*后续第3\/3根/);
    }
    assert.equal(ui.requests.length, before);
  }
  assert.deepEqual(ui.errors, []);
});

test('preference refresh, research scheme, reset and forward/backward shortcuts save shared settings without backtests', async t => {
  const ui = setup(t, fixture, null, { ...tradingStorage(), ...preferences, [key]: JSON.stringify(config()),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none', view: 'trading' }) }); await ready(ui);
  let runs = 0; const run = ui.window.KlineTradingEngine.runBacktest;
  ui.window.KlineTradingEngine.runBacktest = (...args) => { runs++; return run(...args); };
  const before = ui.requests.length;
  change(ui, '.candle-color-select', 'bullishEngulfing'); change(ui, '.candle-engulfing-comparison', 'range');
  change(ui, '.candle-color-select', 'stageShock'); input(ui, 'lookback').value = '7'; ui.$('.stage-shock-apply').click();
  ui.$('.scheme-name').value = '包覆与剧振'; ui.$('.scheme-save').click();
  const restored = setup(t, fixture, null, savedPreferences(ui)); await ready(restored);
  assert.equal(restored.$('.candle-color-select').value, 'stageShock'); assert.equal(input(restored, 'lookback').value, '7');
  assert.equal(stored(restored).engulfingComparison, 'range');
  const window = ui.$('.stock-view').getDateWindow(); let index = indicators.colorModes.indexOf('stageShock');
  for (const step of [1, -1]) for (let i = 0; i < indicators.colorModes.length; i++) {
    press(ui, ui.$('.chart-scroll'), step > 0 ? 'c' : 'C', step < 0);
    index = (index + step + indicators.colorModes.length) % indicators.colorModes.length;
    assert.equal(ui.$('.candle-color-select').value, indicators.colorModes[index]);
  }
  assert.deepEqual(ui.$('.stock-view').getDateWindow(), window); assert.equal(ui.requests.length, before); assert.equal(runs, 0);
  ui.$('.indicator-reset').click(); assert.equal(ui.$('.candle-color-select').value, 'previousClose');
  assert.equal(stored(ui).engulfingComparison, 'body'); assert.deepEqual(stored(ui).stageShockColor, indicators.stageShockDefaults());
  ui.$('.scheme-restore').click(); await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复'));
  assert.equal(ui.$('.candle-color-select').value, 'stageShock'); assert.equal(input(ui, 'lookback').value, '7');
  assert.equal(stored(ui).engulfingComparison, 'range'); assert.equal(runs, 0); assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('legacy settings receive defaults and malformed saved settings report a clear error', async t => {
  const legacy = config(); delete legacy.engulfingComparison; delete legacy.stageShockColor;
  const ui = setup(t, fixture, null, { ...preferences, [key]: JSON.stringify(legacy) }); await ready(ui);
  assert.equal(stored(ui).engulfingComparison, 'body'); assert.deepEqual(stored(ui).stageShockColor, indicators.stageShockDefaults());
  const invalid = setup(t, fixture, null, { ...preferences, [key]: JSON.stringify({ ...legacy, stageShockColor: { threshold: 0 } }) }); await ready(invalid);
  assert.match(invalid.$('.indicator-status').textContent, /已保存图表设置无效.*阶段剧振阈值/);
  assert.deepEqual([...ui.errors, ...invalid.errors], []);
});
