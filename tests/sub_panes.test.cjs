const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const parameters = require('../frontend/indicator-parameters.js');

test('industry price statistics restore at every pane number without changing configuration version or old defaults', () => {
  const defaults = indicators.defaults();
  assert.equal(defaults.subPanes.some(pane => pane.subIndicator === 'industryPriceChange'), false);
  let settings = defaults;
  for (let number = 1; number <= 9; number++) settings = indicators.updateSubPane(settings, number, {
    subIndicator: 'industryPriceChange', visible: true, listBaselineDate: '2026-01-05',
    listPriceStats: { comparisonMode: number % 2 ? 'relative' : 'fixed', windows: [20, number], changeThreshold: number, amplitudeThreshold: 0 }
  });
  const restored = indicators.normalizeSettings(JSON.parse(JSON.stringify(settings)));
  assert.equal(restored.version, defaults.version);
  for (let number = 1; number <= 9; number++) {
    const active = indicators.activateSubPane(restored, number);
    assert.equal(active.subIndicator, 'industryPriceChange');
    assert.equal(active.listBaselineDate, '2026-01-05');
    assert.deepEqual(active.listPriceStats.windows, [number, 20]);
    assert.equal(active.listPriceStats.changeThreshold, number);
    const sub = indicators.calculateSub([], active.subPanes[number - 1], { period: 'day' });
    assert.equal(sub.name, '行业涨跌幅统计'); assert.equal(sub.unit, '%');
    assert.deepEqual(sub.bounds, [-100, 100]); assert.deepEqual(sub.references, [0]);
  }
});

test('list price settings migrate with independent defaults and survive pane serialization', () => {
  const legacy = indicators.defaults();
  for (const pane of legacy.subPanes) delete pane.listPriceStats;
  const migrated = indicators.normalizeSettings(legacy);
  assert.deepEqual(migrated.subPanes[2].listPriceStats, { comparisonMode: 'relative', windows: [1, 3, 6, 10, 20], changeThreshold: 0, amplitudeThreshold: 0 });
  migrated.subPanes[2].listPriceStats.windows.push(30);
  assert.equal(migrated.subPanes[3].listPriceStats.windows.length, 5);
  const next = indicators.updateSubPane(migrated, 3, { subIndicator: 'listChange', listPriceStats: {
    comparisonMode: 'fixed', windows: [20, 1], changeThreshold: 3, amplitudeThreshold: 5 }, listBaselineDate: '2026-01-05' });
  const restored = indicators.activateSubPane(indicators.normalizeSettings(JSON.parse(JSON.stringify(next))), 3);
  assert.deepEqual(restored.listPriceStats.windows, [1, 20]);
  assert.equal(restored.listPriceStats.amplitudeThreshold, 5);
  for (const patch of [{ windows: [] }, { windows: [1, 1] }, { windows: [3841] }, { changeThreshold: Infinity }]) {
    assert.throws(() => indicators.normalizeListPriceStats({ ...restored.listPriceStats, ...patch }), /列表统计/);
  }
});

test('nine defaults have stable numbers, independent objects and only amount visible', () => {
  const settings = indicators.defaults();
  assert.deepEqual(settings.subPanes.map(pane => pane.subIndicator),
    ['amount', 'changeAmplitude', 'rangeReturn', 'volume', 'macd', 'kdj', 'rsi', 'cci', 'obv']);
  assert.deepEqual(settings.subPanes.map(pane => pane.visible), [true, ...Array(8).fill(false)]);
  assert.equal(settings.activeSubPane, 1);
  settings.subPanes[0].dailyParameters.macd.fast = 3;
  assert.equal(settings.subPanes[4].dailyParameters.macd.fast, 12);
  assert.equal(settings.dailyParameters.macd.fast, 12);
});

test('legacy settings migrate to the matching number or nine and retain all applied configuration', () => {
  for (const [kind, number] of [['volume', 4], ['rsi', 7], ['psy', 9]]) {
    const old = { ...indicators.defaults(), version: 3, subIndicator: kind,
      periodOverrides: { '30': { macd: { fast: 8, slow: 20, signal: 5 } } },
      subDisplay: { references: false, states: true }, changeAmplitudeFilter: { change: 3, amplitude: 2 },
      changeAmplitudeTop: { mode: 'both', percent: 15 } };
    delete old.subPanes; delete old.activeSubPane;
    const snapshot = JSON.stringify(old), settings = indicators.normalizeSettings(old);
    assert.equal(settings.activeSubPane, number);
    assert.equal(settings.subPanes[number - 1].subIndicator, kind);
    assert.deepEqual(settings.subPanes[number - 1].periodOverrides, old.periodOverrides);
    assert.deepEqual(settings.subPanes[number - 1].subDisplay, old.subDisplay);
    assert.deepEqual(settings.subPanes[number - 1].changeAmplitudeFilter, old.changeAmplitudeFilter);
    assert.deepEqual(settings.subPanes[number - 1].changeAmplitudeTop, old.changeAmplitudeTop);
    assert.equal(settings.subPanes.filter(pane => pane.visible).length, 1);
    assert.equal(JSON.stringify(old), snapshot);
  }
});

test('all-hidden roundtrip preserves duplicate indicators, parameters and active editor', () => {
  let settings = indicators.defaults();
  settings = indicators.updateSubPane(settings, 6, { subIndicator: 'macd', dailyParameters:
    { ...parameters.defaults(), macd: { fast: 3, slow: 8, signal: 4 } } });
  settings = indicators.activateSubPane(settings, 6);
  settings.subPanes.forEach(pane => { pane.visible = false; });
  assert.deepEqual(indicators.normalizeSettings(JSON.parse(JSON.stringify(settings))), indicators.normalizeSettings(settings));
  assert.throws(() => indicators.normalizeSettings({ ...settings, subPanes: settings.subPanes.slice(1) }), /固定9/);
  assert.throws(() => indicators.normalizeSettings({ ...settings, activeSubPane: 10 }), /1—9/);
});

test('calculateSub isolates duplicate MACD periods, conversion and warmup while legacy calculate still works', () => {
  const bars = Array.from({ length: 160 }, (_, i) => ({ c: 20 + Math.sin(i / 4) * 3 + i / 10,
    h: 24 + i / 10, l: 16 + i / 10, o: 20 + i / 10, v: 100, date: '2026-01-01', time: '15:00' }));
  const settings = indicators.defaults(), a = settings.subPanes[4];
  const b = indicators.normalizeSubPane({ ...a, dailyParameters: { ...a.dailyParameters, macd: { fast: 3, slow: 8, signal: 4 } } });
  const snapshot = JSON.stringify(a);
  for (const period of ['day', '30', 'week', 'month']) {
    const actual = indicators.calculateSub(bars, b, { period });
    const expected = indicators.calculate(bars, { ...settings, ...b }, { period }).sub;
    assert.deepEqual(actual, expected);
    if (period !== 'month') assert.notDeepEqual(actual.lines[0].values, indicators.calculateSub(bars, a, { period }).lines[0].values);
    assert.deepEqual(indicators.calculateSub(bars.slice(0, 90), b, { period }).lines[0].values, actual.lines[0].values.slice(0, 90));
  }
  assert.equal(JSON.stringify(a), snapshot);
  assert.equal(indicators.calculateMain(bars, settings).sub, null);
});
