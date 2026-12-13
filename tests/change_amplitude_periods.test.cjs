const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const parameters = require('../frontend/indicator-parameters.js');

const candle = (c, h, l, previousClose = 100) => ({ c, h, l, previousClose, v: 100 });
const calculate = (bars, n, period = 'day', extra = {}) => indicators.calculateSub(bars, {
  ...indicators.defaults().subPanes[1], changeAmplitudePeriods: { [period]: n }, ...extra
}, { period, times: [({ 5: '09:35', 15: '09:45', 30: '10:00', 60: '10:30', 120: '11:30' }[period] || '15:00')] });
const near = (actual, expected) => assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

test('N=1 stays identical; N=2 and N=3 use the first bar baseline and rolling highs/lows in every timeframe', () => {
  for (const period of Object.keys(parameters.periodNames)) {
    const bars = [candle(110, 125, 95), candle(99, 112, 90, 110), candle(120, 122, 98, 99), candle(105, 130, 100, 120)]
      .map((bar, i) => ({ ...bar, previousPeriodClose: bar.previousClose, date: '2026-01-05',
        time: i ? '15:00' : ({ 5: '09:35', 15: '09:45', 30: '10:00', 60: '10:30', 120: '11:30' }[period] || '15:00') }));
    const original = indicators.calculateSub(bars, indicators.defaults().subPanes[1], { period, times: [bars[0].time] });
    assert.deepEqual(calculate(bars, 1, period), original);
    const two = calculate(bars, 2, period), three = calculate(bars, 3, period);
    assert.equal(two.rawValues.change[0], null);
    assert.equal(two.rawValues.amplitude[0], null);
    near(two.rawValues.change[1], -1);
    near(two.rawValues.change[2], (120 - 110) / 110 * 100);
    near(two.rawValues.amplitude[1], 35);
    near(two.rawValues.amplitude[2], 32 / 110 * 100);
    near(two.rawValues.amplitude[3], 32 / 99 * 100);
    assert.deepEqual(three.rawValues.change.slice(0, 2), [null, null]);
    near(three.rawValues.change[2], 20);
    near(three.rawValues.amplitude[2], 35);
    near(three.rawValues.change[3], -5 / 110 * 100);
    near(three.rawValues.amplitude[3], 40 / 110 * 100);
    assert.match(three.name, new RegExp(`3${indicators.periodUnit(period)}`));
    assert.deepEqual(calculate(bars.slice(0, 3), 2, period).rawValues.change, two.rawValues.change.slice(0, 3));
  }
});

test('minute windows span trading days and retain the interval start original baseline, including missing session starts', () => {
  const bars = [
    { ...candle(110, 120, 100), date: '2026-01-02', time: '10:00' },
    { ...candle(99, 115, 88, 999), date: '2026-01-02', time: '15:00' },
    { ...candle(120, 130, 110, 99), date: '2026-01-05', time: '10:00' },
    { ...candle(125, 135, 115), date: '2026-01-06', time: '10:30' },
    { ...candle(130, 140, 120), date: '2026-01-06', time: '11:00' }
  ];
  const two = calculate(bars, 2, '30');
  near(two.rawValues.change[2], 10 / 110 * 100);
  near(two.rawValues.amplitude[2], 42 / 110 * 100);
  near(two.rawValues.change[3], 26 / 99 * 100);
  assert.equal(two.rawValues.change[4], null, 'a missing start baseline stays unknown');
  assert.equal(two.rawValues.amplitude[4], null);
  assert.equal(calculate(bars.slice(1), 2, '30').rawValues.change[1], null, 'a slice cannot invent the offscreen baseline');
  near(calculate(bars, 3, '30').rawValues.change[2], 20);
});

test('insufficient history, invalid start baselines and missing prices stay blank without shortening N', () => {
  const bars = [candle(110, 120, 100), candle(null, 130, 90, 110), candle(120, 125, 110, 110), candle(130, 140, 120, 120)];
  const two = calculate(bars, 2);
  assert.deepEqual(two.rawValues.change.slice(0, 2), [null, null]);
  near(two.rawValues.change[2], 10 / 110 * 100);
  near(two.rawValues.amplitude[1], 40);
  for (const invalid of [undefined, null, 0, -1, '100', NaN, Infinity]) {
    const bad = calculate([{ ...bars[0], previousClose: invalid }, ...bars.slice(1)], 3);
    assert.equal(bad.rawValues.change[2], null);
    assert.equal(bad.rawValues.amplitude[2], null);
  }
  for (const patch of [{ h: null }, { l: 0 }, { h: 80, l: 90 }, { l: NaN }, { h: Infinity }]) {
    const bad = calculate([bars[0], { ...bars[1], ...patch }, ...bars.slice(2)], 2);
    assert.equal(bad.rawValues.amplitude[1], null);
    assert.equal(bad.rawValues.amplitude[2], null);
    assert.ok(Number.isFinite(bad.rawValues.amplitude[3]), 'amplitude recovers once the invalid bar leaves the interval');
    near(bad.rawValues.change[2], two.rawValues.change[2]);
  }
  const insufficient = calculate(bars, 12000);
  assert.deepEqual(insufficient.rawValues, { change: Array(4).fill(null), amplitude: Array(4).fill(null) });
});

test('multi-segment amplitude rejects missing data anywhere in its interval and change checks the actual endpoint', () => {
  const bars = Array.from({ length: 4 }, (_, i) => ({ ...candle(110 + i, 120 + i, 100), previousPeriodClose: 100,
    cycle: { actualEnd: 'end', end: 'end', missingCount: i === 1 ? 1 : 0 } }));
  bars[2].cycle.actualEnd = 'earlier';
  const two = calculate(bars, 2, 'cycle');
  assert.deepEqual(two.rawValues.amplitude.slice(0, 3), [null, null, null]);
  assert.equal(two.rawValues.amplitude[3], 23);
  assert.equal(two.rawValues.change[1], 11);
  assert.equal(two.rawValues.change[2], null);
  assert.equal(two.rawValues.change[3], 13);
});

test('period maps validate, migrate, own their data and roundtrip independently per pane without changing storage version', () => {
  const original = indicators.defaults();
  assert.deepEqual(original.changeAmplitudePeriods, {});
  assert.ok(original.subPanes.every(pane => Object.keys(pane.changeAmplitudePeriods).length === 0));
  original.subPanes[1].changeAmplitudePeriods.day = 5;
  assert.deepEqual(original.subPanes[3].changeAmplitudePeriods, {});
  assert.deepEqual(original.changeAmplitudePeriods, {});
  const periods = { day: 5, 30: 8 };
  let next = indicators.updateSubPane(original, 2, { changeAmplitudePeriods: periods });
  periods.day = 99;
  next = indicators.activateSubPane(next, 2);
  assert.deepEqual(next.changeAmplitudePeriods, { day: 5, 30: 8 });
  assert.equal(indicators.changeAmplitudePeriod(next, 'week'), 1);
  assert.equal(indicators.changeAmplitudePeriod(indicators.activateSubPane(next, 4), 'day'), 1);
  const restored = indicators.activateSubPane(indicators.normalizeSettings(JSON.parse(JSON.stringify(next))));
  assert.deepEqual(restored.changeAmplitudePeriods, next.changeAmplitudePeriods);
  assert.equal(restored.version, 4);
  const legacy = { ...original, version: 3, subIndicator: 'changeAmplitude', changeAmplitudePeriods: { day: 3 } };
  delete legacy.subPanes; delete legacy.activeSubPane;
  assert.deepEqual(indicators.activateSubPane(indicators.normalizeSettings(legacy)).changeAmplitudePeriods, { day: 3 });
  delete legacy.changeAmplitudePeriods;
  assert.deepEqual(indicators.activateSubPane(indicators.normalizeSettings(legacy)).changeAmplitudePeriods, {});
  for (const pane of original.subPanes) delete pane.changeAmplitudePeriods;
  assert.ok(indicators.normalizeSettings(original).subPanes.every(pane => Object.keys(pane.changeAmplitudePeriods).length === 0));
  for (const invalid of [null, [], '5', 5, { year: 2 }, { day: 0 }, { day: -1 }, { day: 1.5 }, { day: 12001 }, { day: '5' }, { day: Infinity }, { day: NaN }]) {
    assert.throws(() => indicators.normalizeSettings({ ...original, changeAmplitudePeriods: invalid }), /计算周期数N/);
    assert.throws(() => indicators.normalizeSubPane({ ...original.subPanes[1], changeAmplitudePeriods: invalid }), /计算周期数N/);
  }
  assert.equal(indicators.normalizeChangeAmplitudePeriods({ cycle: 12000 }).cycle, 12000);
});
