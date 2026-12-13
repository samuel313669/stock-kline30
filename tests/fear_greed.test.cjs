const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const parameters = require('../frontend/indicator-parameters.js');
const kinds = ['fearGreedAtr', 'fearGreedBoll', 'fearGreedPercent'];
const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-9, `${value} != ${expected}`);
const barsFor = prices => prices.map((c, i) => ({ date: new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10),
  time: '15:00', o: c, h: c + 1, l: c - 1, c, v: 100 }));
function settingsFor(period = 3) {
  const settings = { ...indicators.defaults(), overlays: kinds };
  settings.dailyParameters.fearGreedAtr = { period, atrPeriod: 2, multiplier: 2 };
  settings.dailyParameters.fearGreedBoll = { period, multiplier: 2 };
  settings.dailyParameters.fearGreedPercent = { period, percent: 10 };
  return settings;
}
const calculate = (bars, settings = settingsFor(), options = {}) => indicators.calculateMain(bars, settings, { period: 'day', ...options });
const values = (data, kind, side = 'lower') => data.overlays.find(line => line.key === kind + side).values;

test('three fear/greed formulas use seeded EMA, Wilder ATR with gaps, and population deviation', () => {
  const bars = barsFor([10, 12, 11, 20, 18]);
  bars[0].previousClose = 8;
  const data = calculate(bars);
  assert.equal(data.overlays.length, 6);
  // TR = 3, 3, 2, 10, 3; ATR2 = -, 3, 2.5, 6.25, 4.625.
  // EMA3 = -, -, 11, 15.5, 16.75, seeded by the complete first window.
  assert.deepEqual(values(data, 'fearGreedAtr'), [null, null, 6, 3, 7.5]);
  assert.deepEqual(values(data, 'fearGreedAtr', 'upper'), [null, null, 16, 28, 26]);
  const deviation = Math.sqrt(2 / 3);
  near(values(data, 'fearGreedBoll')[2], 11 - 2 * deviation);
  near(values(data, 'fearGreedBoll', 'upper')[2], 11 + 2 * deviation);
  [9.9, 13.95, 15.075].forEach((expected, i) => near(values(data, 'fearGreedPercent')[i + 2], expected));
  near(values(data, 'fearGreedPercent', 'upper')[4], 18.425);
  assert.deepEqual(data.overlays.map(line => line.color), ['#45c791', '#f16b73', '#45c791', '#f16b73', '#45c791', '#f16b73']);
  assert.deepEqual(data.overlays.map(line => line.dash), [null, null, '6,4', '6,4', '1,4', '1,4']);
});

test('multipliers and percentages are independently adjustable and legacy BOLL remains unchanged', () => {
  const bars = barsFor([10, 12, 11, 20]), settings = settingsFor();
  settings.dailyParameters.fearGreedAtr.multiplier = 1.5;
  settings.dailyParameters.fearGreedBoll.multiplier = 3;
  settings.dailyParameters.fearGreedPercent.percent = 7.5;
  const data = calculate(bars, settings);
  near(values(data, 'fearGreedAtr')[2], 11 - 1.5 * 2.25);
  near(values(data, 'fearGreedBoll')[2], 11 - 3 * Math.sqrt(2 / 3));
  near(values(data, 'fearGreedPercent')[2], 11 * .925);
  const original = indicators.boll([10, 12, 11], 3);
  assert.deepEqual(original, indicators.boll([10, 12, 11], 3, 2));
  near(original.lower[2], 11 - 2 * Math.sqrt(2 / 3));
});

test('flat zero-range bars and insufficient warmup remain deterministic', () => {
  const bars = barsFor(Array(5).fill(10)).map(bar => ({ ...bar, h: 10, l: 10 }));
  const data = calculate(bars);
  for (const kind of kinds) assert.deepEqual(values(data, kind).slice(0, 2), [null, null]);
  assert.deepEqual(values(data, 'fearGreedAtr').slice(2), [10, 10, 10]);
  assert.deepEqual(values(data, 'fearGreedBoll').slice(2), [10, 10, 10]);
  assert.deepEqual(values(data, 'fearGreedPercent').slice(2), [9, 9, 9]);
  for (const count of [0, 1, 2]) assert.ok(calculate(bars.slice(0, count)).overlays.every(line => line.values.every(value => value === null)));
  const settings = settingsFor(2); settings.dailyParameters.fearGreedAtr.atrPeriod = 5;
  assert.deepEqual(values(calculate(bars, settings), 'fearGreedAtr'), [null, null, null, null, 10]);
});

test('missing selected prices restart all channels without using unrelated missing fields', () => {
  const bars = barsFor(Array(9).fill(10));
  bars[3].c = null;
  const data = calculate(bars);
  for (const kind of kinds) {
    assert.equal(values(data, kind)[2] !== null, true);
    assert.deepEqual(values(data, kind).slice(3, 6), [null, null, null]);
    assert.equal(values(data, kind)[6] !== null, true);
  }
  for (const invalid of [null, undefined, NaN, Infinity, 0, -1]) {
    const rows = barsFor(Array(8).fill(10)); rows[3].h = invalid;
    const missingHigh = calculate(rows);
    assert.deepEqual(values(missingHigh, 'fearGreedAtr').slice(3, 6), [null, null, null]);
    assert.ok(values(missingHigh, 'fearGreedBoll').slice(2).every(Number.isFinite));
    assert.ok(values(missingHigh, 'fearGreedPercent').slice(2).every(Number.isFinite));
  }
  const inverted = barsFor(Array(8).fill(10)); inverted[3].l = 12;
  assert.equal(values(calculate(inverted), 'fearGreedAtr')[3], null);
});

test('each channel honors its selected source while ATR always uses real high, low and close', () => {
  const bars = barsFor([10, 12, 11, 20, 18]).map((bar, i) => ({ ...bar, o: 20 + i, h: 30 + i, l: 5 }));
  const settings = settingsFor();
  settings.priceSources = { default: 'open', overrides: { fearGreedBoll: { price: 'low' }, atr: { high: 'low', low: 'high', price: 'open' } } };
  const data = calculate(bars, settings);
  const ema = indicators.ema(bars.map(bar => bar.o), 3), atr = indicators.atr(bars, 2);
  for (let i = 2; i < bars.length; i++) {
    near(values(data, 'fearGreedAtr')[i], ema[i] - 2 * atr[i]);
    near(values(data, 'fearGreedPercent')[i], ema[i] * .9);
    near(values(data, 'fearGreedBoll')[i], 5);
  }
  assert.match(data.overlays[0].label, /EMA3.*2×ATR2.*开盘价/);
  assert.match(data.overlays[2].label, /MA3.*2×标准差3.*最低价/);
  bars[3].o = null;
  assert.equal(values(calculate(bars, settings), 'fearGreedPercent')[3], null);
  assert.equal(values(calculate(bars, settings), 'fearGreedBoll')[3], 5);
});

test('known missing trading days, weeks and months restart warmup at the first observed bar', () => {
  const daily = barsFor(Array(9).fill(10)), settings = settingsFor(2);
  for (const period of ['day', 'week', 'month']) {
    const bars = daily.map((bar, i) => ({ ...bar, date: period === 'week'
      ? new Date(Date.UTC(2026, 0, 5 + i * 7)).toISOString().slice(0, 10)
      : period === 'month' ? `2026-${String(i + 1).padStart(2, '0')}-15` : bar.date }));
    const missing = [bars[0], bars[1], ...bars.slice(3)];
    const data = calculate(missing, settings, { period, calendar: bars.map(bar => bar.date) });
    for (const kind of kinds) {
      assert.equal(values(data, kind)[2], null);
      assert.ok(Number.isFinite(values(data, kind)[3]));
    }
  }
});

test('missing intraday slots, declared breaks and incomplete cycles never join channel history', () => {
  const times = ['10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00'];
  const bars = barsFor(Array(8).fill(10)).map((bar, i) => ({ ...bar, date: '2026-01-05', time: times[i] }));
  for (const kind of kinds) {
    const data = calculate([bars[0], bars[1], ...bars.slice(3)], settingsFor(2), { period: '30', times });
    assert.equal(values(data, kind)[2], null);
    assert.ok(Number.isFinite(values(data, kind)[3]));
  }
  const daily = barsFor(Array(8).fill(10)); daily[3].adjacent = false;
  const data = calculate(daily, settingsFor(1));
  assert.equal(data.overlays[4].breakBefore[3], true);
  assert.equal(values(data, 'fearGreedPercent')[3], 9, 'the first bar after a break remains a sample');
  for (const cycle of [{ missingCount: 1 }, { missingCount: 0, start: 'a', actualStart: 'b' }]) {
    const rows = barsFor(Array(8).fill(10)); rows[3].cycle = cycle;
    const result = calculate(rows, settingsFor(2), { period: 'cycle' });
    for (const kind of kinds) assert.deepEqual(values(result, kind).slice(3, 5), [null, null]);
  }
});

test('ATR restart uses the actual previous close and never substitutes yesterday for a missing intraday slot', () => {
  const times = ['10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00'];
  const bars = barsFor([10, 12, 20, 25, 30, 32, 34, 36]).map((bar, i) => ({ ...bar,
    date: '2026-01-05', time: times[i], previousClose: 5, previousPeriodClose: 5 }));
  const settings = settingsFor(1); settings.dailyParameters.fearGreedAtr.atrPeriod = 1;
  // A missing 11:00 slot resets both averages: first new TR is H-L, not H-yesterday.
  const gap = calculate([bars[0], bars[1], ...bars.slice(3)], settings, { period: '30', times });
  near(values(gap, 'fearGreedAtr')[2], 25 - 2 * 2);
  // The selected open can be missing while the previous real close is known.
  bars[2].o = null;
  settings.priceSources = { default: 'open', overrides: {} };
  const missingSource = calculate(bars, settings, { period: '30', times });
  near(values(missingSource, 'fearGreedAtr')[3], 25 - 2 * 6);
});

test('appending future data preserves every historical channel value, including gaps and invalid samples', () => {
  const bars = barsFor(Array.from({ length: 80 }, (_, i) => 20 + Math.sin(i / 3) + i * .1));
  bars[30].adjacent = false; bars[47].c = null;
  const settings = settingsFor(5);
  const snapshot = JSON.stringify(settings), full = calculate(bars, settings);
  for (const length of [1, 4, 5, 30, 32, 47, 51, 67]) {
    const prefix = calculate(bars.slice(0, length), settings);
    for (const line of full.overlays) assert.deepEqual(line.values.slice(0, length), prefix.overlays.find(row => row.key === line.key).values);
  }
  assert.equal(JSON.stringify(settings), snapshot);
});

test('old settings gain disabled channel defaults on every timeframe without duration scaling', () => {
  const old = indicators.defaults();
  for (const kind of kinds) delete old.dailyParameters[kind];
  const settings = indicators.normalizeSettings(old);
  assert.deepEqual(settings.overlays, []);
  for (const period of Object.keys(parameters.ratios)) {
    const resolved = parameters.resolveParameters(settings, period);
    assert.deepEqual(resolved.fearGreedAtr, { period: 20, atrPeriod: 14, multiplier: 2 });
    assert.deepEqual(resolved.fearGreedBoll, { period: 20, multiplier: 2 });
    assert.deepEqual(resolved.fearGreedPercent, { period: 20, percent: 10 });
  }
});

test('channel overrides stay isolated across algorithms, timeframes and daily baseline edits', () => {
  let settings = parameters.applyParameters(indicators.defaults(), '30', { fearGreedAtr: { period: 7, atrPeriod: 4, multiplier: 1.5 }, ma: { periods: [3] } });
  settings = parameters.applyParameters(settings, 'week', { fearGreedPercent: { period: 8, percent: 5 } });
  settings = parameters.applyParameters(settings, 'day', { fearGreedBoll: { period: 10, multiplier: 3 } });
  assert.equal(parameters.resolveParameters(settings, '30').fearGreedAtr.period, 7);
  assert.equal(parameters.resolveParameters(settings, '30').fearGreedBoll.period, 10);
  assert.deepEqual(settings.periodOverrides['30'].ma.periods, [3]);
  settings = parameters.applyParameters(settings, 'day', { ma: { periods: [10, 20] } });
  assert.equal(settings.periodOverrides['30'].ma, undefined);
  assert.equal(parameters.resolveParameters(settings, '30').fearGreedAtr.period, 7);
  assert.equal(parameters.resolveParameters(settings, 'week').fearGreedPercent.period, 8);
  const reset = parameters.clearOverrides(settings, '30', ['fearGreedAtr']);
  assert.equal(parameters.resolveParameters(reset, '30').fearGreedAtr.period, 20);
  assert.equal(parameters.resolveParameters(reset, 'week').fearGreedPercent.period, 8);
  assert.deepEqual(indicators.normalizeSettings(JSON.parse(JSON.stringify(settings))), indicators.normalizeSettings(settings));
  for (const value of [0, -1, 2.5, NaN, Infinity, '20']) assert.throws(() => parameters.applyParameters(settings, '30', { fearGreedBoll: { period: value, multiplier: 2 } }), /周期/);
  for (const value of [0, -1, NaN, Infinity, '2']) assert.throws(() => parameters.applyParameters(settings, 'day', { fearGreedAtr: { period: 20, atrPeriod: 14, multiplier: value } }), /倍数/);
});
