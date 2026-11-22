const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, savedPreferences, tradingStorage } = require('./ui-fixture.cjs');
const { samples, fixtureFor } = require('./structural-candle-fixture.cjs');
const modes = Object.keys(indicators.structuralCandleModes);
const key = 'kline30.chart-indicators.v3';
const preferences = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
const settings = (patch = {}) => {
  const value = indicators.defaults();
  value.subPanes = value.subPanes.map(pane => ({ ...pane, visible: ['volume', 'amount'].includes(pane.subIndicator) }));
  return { ...value, ...patch };
};
const storage = (patch = {}) => ({ ...preferences, [key]: JSON.stringify(settings(patch)) });
const ready = ui => waitFor(() => ui.$('[data-candle-body-index="4"]') && ui.$('#app').getAttribute('aria-busy') === 'false');
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(() => ui.window.requestAnimationFrame(resolve)));
const stored = ui => JSON.parse(ui.window.localStorage.getItem(key));
const paint = node => node.getAttribute('fill') === 'none' ? node.getAttribute('stroke') : node.getAttribute('fill');
const input = (ui, field) => ui.$(`[data-candle-pattern-param="${field}"]`);
const change = (ui, selector, value) => { ui.$(selector).value = value; ui.$(selector).dispatchEvent(new ui.window.Event('change', { bubbles: true })); };

function assertPreview(ui, mode) {
  const nodes = [...ui.$('.color-preview').querySelectorAll('rect')];
  const bars = nodes.map((node, i) => ({ date: '2000-01-0' + (i + 1), time: '15:00',
    ...Object.fromEntries(['o', 'h', 'l', 'c'].map(k => [k, Number(node.dataset[k])])) }));
  const expected = indicators.candlePatternReferences(bars, mode, stored(ui).candlePatternColor, { period: 'day' });
  nodes.forEach((node, i) => assert.equal(paint(node), expected[i].color, mode + '/preview/' + i));
  return expected;
}

test('thirteen stage entries have independent valid samples, accurate previews, fixed synchronized styles, legends and full cursor details', async t => {
  for (const mode of modes) await t.test(mode, async t => {
    const ui = setup(t, fixtureFor(mode), null, storage()); await ready(ui);
    const before = ui.requests.length, spec = indicators.structuralCandleModes[mode], last = samples[mode].length - 1;
    ui.$(`[data-color-mode="${mode}"]`).click(); await frame(ui);
    assert.equal(ui.$('.candle-color-select').options.length, 44);
    assert.equal(ui.$('[data-color-category="stage"]').getAttribute('aria-pressed'), 'true');
    assert.equal(ui.$(`[data-color-mode="${mode}"]`).dataset.colorGroup, 'stage');
    assert.equal(ui.$('.candle-structure-settings').hidden, false);
    assert.equal(ui.$('.candle-engulfing-settings').hidden, true); assert.equal(ui.$('.candle-stage-shock-settings').hidden, true);
    assert.equal(ui.$('.candle-pattern-legend').hidden, false);
    assert.match(ui.$('.candle-pattern-legend').textContent, new RegExp('固定' + spec.colorLabel));
    assert.doesNotMatch(ui.$('.candle-pattern-legend').children[1].textContent, /平盘/);
    assert.equal(assertPreview(ui, mode)[spec.bars - 1].highlighted, true);
    const bars = ui.$('.stock-view').stockData.bars;
    for (const style of ['solid', 'upHollow', 'hollow']) {
      ui.$(`[data-candle-style="${style}"]`).click(); await frame(ui);
      for (let i = 0; i <= last + 1; i++) {
        const color = i === last ? spec.color : '#91a1b8', body = ui.$(`[data-candle-body-index="${i}"]`);
        assert.equal(paint(body), color, mode + '/' + style + '/' + i);
        assert.equal(body.dataset.candlePatternHighlighted, String(i === last));
        assert.equal(body.getAttribute('fill') === 'none', bars[i].o !== bars[i].c && (style === 'hollow' || style === 'upHollow' && bars[i].c > bars[i].o));
        assert.equal(ui.$(`[data-candle-wick-index="${i}"]`).getAttribute('stroke'), color);
        for (const sub of ['volume', 'amount']) assert.equal(paint(ui.$(`[data-${sub}-bar-index="${i}"]`)), color);
      }
      assertPreview(ui, mode);
    }
    ui.$('.stock-view').focusBar(last);
    assert.match(ui.$('#chart-information').textContent, new RegExp(spec.label + '.*根区间.*实体中点.*最高／最低.*实体/振幅.*实体/首根.*上影.*下影.*命中（固定' + spec.colorLabel));
    assert.match(ui.$('.candle-pattern-readout').textContent, /开／高／低／收/);
    ui.$('.stock-view').focusBar(last + 1);
    assert.match(ui.$('#chart-information').textContent, /未命中（灰色）/);
    assert.equal(ui.requests.length, before); assert.deepEqual(ui.errors, []);
  });
});

test('six fields apply atomically on click or Enter, reject invalid drafts and retain drafts across mode/period changes', async t => {
  const ui = setup(t, fixtureFor('bullishHarami'), null, storage({ colorMode: 'bullishHarami' })); await ready(ui);
  const original = stored(ui).candlePatternColor;
  const draft = { longBodyPct: 95, smallBodyPct: 40, dojiBodyPct: 9, shortShadowPct: 8, longShadowPct: 70, closeExtremePct: 15 };
  for (const [field, value] of Object.entries(draft)) input(ui, field).value = String(value);
  assert.deepEqual(stored(ui).candlePatternColor, original);
  assert.equal(paint(ui.$('[data-candle-body-index="1"]')), '#f16b73');
  change(ui, '.candle-color-select', 'previousClose'); change(ui, '.candle-color-select', 'morningStar');
  ui.$('.chart-period-button[data-period="30"]').click();
  await waitFor(() => ui.$('.stock-view').stockData.meta.period === '30' && ui.$('#app').getAttribute('aria-busy') === 'false');
  for (const [field, value] of Object.entries(draft)) assert.equal(input(ui, field).value, String(value));
  change(ui, '.candle-color-select', 'bullishHarami');
  const before = ui.requests.length;
  ui.$('.candle-structure-apply').click(); await frame(ui);
  assert.deepEqual(stored(ui).candlePatternColor, draft);
  assert.equal(paint(ui.$('[data-candle-body-index="1"]')), '#91a1b8');
  assert.equal(assertPreview(ui, 'bullishHarami')[1].highlighted, false);
  assert.match(ui.$('.candle-pattern-rule').textContent, /95%.*40%/);
  const valid = stored(ui), colors = [...ui.window.document.querySelectorAll('[data-candle-body-index]')].map(paint);
  for (const [field, bad] of [['longBodyPct', '0'], ['longBodyPct', '101'], ['smallBodyPct', '100'], ['smallBodyPct', '0'],
    ['dojiBodyPct', '95'], ['shortShadowPct', '50'], ['longShadowPct', '50'], ['closeExtremePct', '51'], ['longBodyPct', '']]) {
    input(ui, field).value = bad; ui.$('.candle-structure-apply').click(); await frame(ui);
    assert.match(ui.$('.candle-structure-status').textContent, /K线形态.*保留上次有效/);
    assert.deepEqual(stored(ui), valid); assert.deepEqual([...ui.window.document.querySelectorAll('[data-candle-body-index]')].map(paint), colors);
    input(ui, field).value = String(draft[field]);
  }
  for (const [field, value] of Object.entries(original)) input(ui, field).value = String(value);
  input(ui, 'longBodyPct').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await frame(ui);
  assert.deepEqual(stored(ui).candlePatternColor, original);
  assert.match(ui.$('.candle-structure-status').textContent, /已应用/);
  assert.equal(paint(ui.$('[data-candle-body-index="1"]')), '#f16b73');
  assert.equal(ui.requests.length, before); assert.deepEqual(ui.errors, []);
});

test('new patterns use every period and retain results across hidden slots, windows and background settings', async t => {
  for (const mode of ['risingThreeMethods', 'dragonflyDoji']) await t.test(mode, async t => {
    const ui = setup(t, fixtureFor(mode), null, storage({ colorMode: mode })); await ready(ui);
    for (const period of ['day', '5', '15', '30', '60', '120', 'week', 'month', 'cycle']) {
      if (period === 'cycle') ui.$('[data-cycle-toggle]').click(); else ui.$(`.chart-period-button[data-period="${period}"]`).click();
      await waitFor(() => ui.$('.stock-view').stockData.meta.period === period && ui.$('#app').getAttribute('aria-busy') === 'false');
      const last = samples[mode].length - 1, before = ui.requests.length;
      assert.equal(paint(ui.$(`[data-candle-body-index="${last}"]`)), indicators.structuralCandleModes[mode].color, period + '/' + mode);
      if (period === 'day' && last > 0) {
        ui.$('.stock-view').setDateWindow(3, 3); await frame(ui);
        assert.equal(paint(ui.$(`[data-candle-body-index="${last}"]`)), indicators.structuralCandleModes[mode].color);
        ui.$('.stock-view').setDateWindow(0, 7); await frame(ui);
      }
      if (period === '30') { ui.$('.slot-toggle').click(); await frame(ui); assert.equal(paint(ui.$(`[data-candle-body-index="${last}"]`)), indicators.structuralCandleModes[mode].color); ui.$('.slot-toggle').click(); }
      ui.$('[data-chart-backgrounds]').click(); await frame(ui);
      assert.equal(paint(ui.$(`[data-candle-body-index="${last}"]`)), indicators.structuralCandleModes[mode].color);
      assert.equal(ui.requests.length, before);
    }
    assert.deepEqual(ui.errors, []);
  });
});

test('new shared config survives refresh, scheme restore and reset, without triggering a backtest or quote request', async t => {
  const ui = setup(t, fixtureFor('doji'), null, { ...tradingStorage(), ...storage({ colorMode: 'doji' }) }); await ready(ui);
  let runs = 0; const run = ui.window.KlineTradingEngine.runBacktest;
  ui.window.KlineTradingEngine.runBacktest = (...args) => { runs++; return run(...args); };
  const before = ui.requests.length;
  input(ui, 'dojiBodyPct').value = '3'; ui.$('.candle-structure-apply').click();
  ui.$('.scheme-name').value = '13种结构形态'; ui.$('.scheme-save').click();
  assert.equal(ui.requests.length, before);
  const restored = setup(t, fixtureFor('doji'), null, savedPreferences(ui)); await ready(restored);
  assert.equal(restored.$('.candle-color-select').value, 'doji'); assert.equal(input(restored, 'dojiBodyPct').value, '3');
  ui.$('.indicator-reset').click();
  assert.equal(stored(ui).colorMode, 'previousClose'); assert.deepEqual(stored(ui).candlePatternColor, indicators.candlePatternDefaults());
  assert.equal(ui.requests.length, before);
  input(ui, 'smallBodyPct').value = '77';
  ui.$('.scheme-restore').click(); await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复'));
  assert.equal(stored(ui).colorMode, 'doji'); assert.equal(input(ui, 'dojiBodyPct').value, '3'); assert.equal(input(ui, 'smallBodyPct').value, '50');
  assert.equal(runs, 0); assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('old and partial saved v4 configs persist missing defaults and invalid shared params show a clear error', async t => {
  for (const partial of [undefined, { smallBodyPct: 45 }]) await t.test(String(partial), async t => {
    const legacy = settings(); delete legacy.candlePatternColor;
    if (partial) legacy.candlePatternColor = partial;
    const ui = setup(t, fixtureFor('doji'), null, { ...preferences, [key]: JSON.stringify(legacy) }); await ready(ui);
    assert.deepEqual(stored(ui).candlePatternColor, { ...indicators.candlePatternDefaults(), ...partial });
  });
  const ui = setup(t, fixtureFor('doji'), null, storage({ candlePatternColor: { dojiBodyPct: 60 } })); await ready(ui);
  assert.match(ui.$('.indicator-status').textContent, /已保存图表设置无效.*十字实体/);
});
