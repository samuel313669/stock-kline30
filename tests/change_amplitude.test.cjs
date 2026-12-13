const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');

const settings = filter => ({ ...indicators.defaults(), subIndicator: 'changeAmplitude',
  changeAmplitudeFilter: filter || { change: 0, amplitude: 0 } });
const candle = (c, h, l, previousClose = 100) => ({ c, h, l, previousClose, v: 100 });
const calculate = (bars, filter, options = { period: 'day' }) => indicators.calculate(bars, settings(filter), options).sub;
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

test('change and amplitude use the same baseline with signed returns, independent filters and inclusive boundaries', () => {
  const bars = [candle(110, 120, 100), candle(90, 110, 90), candle(100, 100, 100), candle(105, 108, 100)];
  const full = calculate(bars);
  assert.equal(full.name, '涨跌幅及振幅（1日）');
  assert.equal(full.unit, '%');
  assert.deepEqual(full.references, [0]);
  assert.deepEqual(full.rawValues, { change: [10, -10, 0, 5], amplitude: [20, 20, 0, 8] });
  assert.deepEqual(full.histogram, full.rawValues.change);
  assert.deepEqual(full.lines[0].values, full.rawValues.amplitude);
  const filtered = calculate(bars, { change: 10, amplitude: 8 });
  assert.deepEqual(filtered.histogram, [10, -10, null, null]);
  assert.deepEqual(filtered.lines[0].values, [20, 20, null, 8]);
  assert.deepEqual(filtered.rawValues, full.rawValues);
  assert.deepEqual(calculate(bars, { change: 11, amplitude: 0 }).histogram, Array(4).fill(null));
  assert.deepEqual(calculate(bars, { change: 0, amplitude: 21 }).histogram, full.histogram);
  assert.deepEqual(calculate(bars, { change: 0, amplitude: 21 }).lines[0].values, Array(4).fill(null));
});

test('minute baselines use earlier observed bars and exact daily closes at session starts without crossing missing starts', () => {
  const bars = [
    { ...candle(110, 120, 100), date: '2026-01-02', time: '10:00' },
    { ...candle(99, 110, 88, 999), date: '2026-01-02', time: '10:30' },
    { ...candle(99, 99, 99), date: '2026-01-02', time: '11:30' },
    { ...candle(120, 130, 110), date: '2026-01-05', time: '10:00' },
    { ...candle(110, 120, 100), date: '2026-01-06', time: '10:30' }
  ];
  const sub = calculate(bars, undefined, { period: '30' });
  assert.deepEqual(sub.histogram, [10, -10, 0, 20, null]);
  assert.deepEqual(sub.lines[0].values, [20, 20, 0, 20, null]);
  assert.equal(calculate(bars.slice(1, 3), undefined, { period: '30' }).histogram[0], null);
  assert.deepEqual(calculate(bars.slice(0, 3), undefined, { period: '30' }).rawValues.change, sub.rawValues.change.slice(0, 3));
});

test('every timeframe and adjustment scale keeps matching price baselines including the first loaded period', () => {
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month']) {
    const time = ['day', 'week', 'month'].includes(period) ? '15:00' : `${String(Math.floor((570 + Number(period)) / 60)).padStart(2, '0')}:${String((570 + Number(period)) % 60).padStart(2, '0')}`;
    for (const scale of [.5, 1, 2]) {
      const bar = { c: 110 * scale, h: 120 * scale, l: 100 * scale, previousClose: 100 * scale,
        previousPeriodClose: 100 * scale, date: '2026-01-02', time };
      if (['week', 'month'].includes(period)) bar.previousClose = 999 * scale;
      const sub = calculate([bar], undefined, { period, times: [time] });
      near(sub.histogram[0], 10); near(sub.lines[0].values[0], 20);
    }
  }
});

test('missing, invalid and nonpositive baselines remain unknown and broken OHLC only affects its own reading', () => {
  for (const baseline of [undefined, null, 0, -1, '100', NaN, Infinity]) {
    const sub = calculate([{ ...candle(110, 120, 100), previousClose: baseline }]);
    assert.deepEqual(sub.rawValues, { change: [null], amplitude: [null] });
  }
  const sub = calculate([candle(null, 120, 100), candle(110, null, 100), candle(110, 90, 100), candle(0, 120, 100)]);
  assert.deepEqual(sub.histogram, [null, 10, 10, null]);
  assert.deepEqual(sub.lines[0].values, [20, null, null, 20]);
  const week = calculate([candle(110, 120, 100)], undefined, { period: 'week' });
  assert.deepEqual(week.histogram, [null], 'daily close must not replace a missing previous-period close');
});

test('filter settings migrate, own their data, reject invalid inputs and do not alter applied indicator parameters', () => {
  const original = indicators.defaults(), { changeAmplitudeFilter, ...legacy } = original;
  assert.deepEqual(indicators.normalizeSettings(legacy).changeAmplitudeFilter, { change: 0, amplitude: 0 });
  const filter = { change: .25, amplitude: 1.75 }, normalized = indicators.normalizeSettings(settings(filter));
  filter.change = 99;
  assert.deepEqual(normalized.changeAmplitudeFilter, { change: .25, amplitude: 1.75 });
  assert.deepEqual(normalized.dailyParameters, original.dailyParameters);
  assert.deepEqual(indicators.normalizeSettings(normalized), normalized);
  for (const filter of [null, [], {}, { change: 0 }, { change: -1, amplitude: 0 }, { change: '1', amplitude: 0 },
    { change: Infinity, amplitude: 0 }, { change: 0, amplitude: NaN }, { change: 0, amplitude: 0, other: 1 }]) {
    assert.throws(() => indicators.normalizeSettings({ ...original, changeAmplitudeFilter: filter }), /阈值/);
  }
});

const rank = (sub, percent = 10, mode = 'both', indices = sub.rawValues.change.map((_, i) => i)) =>
  indicators.filterChangeAmplitudeTop(sub, { mode, percent }, indices);
const returnSub = (returns, filter) => calculate(returns.map(value => candle(value === null ? null : 100 + value, 120, 80)), filter);

test('top ranks each direction separately, rounds up, keeps boundary ties and omits flat or invalid returns', () => {
  const sub = returnSub([1, 8, 5, 5, -1, -9, -4, -4, 0, null]);
  const snapshot = structuredClone(sub);
  const top = rank(sub, 50);
  assert.deepEqual(top.histogram, [null, 8, 5, 5, null, -9, -4, -4, null, null]);
  assert.deepEqual(top.topSummary, { mode: 'both', percent: 50,
    up: { total: 4, cutoff: 5, displayed: 3 }, down: { total: 4, cutoff: 4, displayed: 3 } });
  assert.deepEqual(rank(sub, 50, 'up').histogram, [null, 8, 5, 5, null, null, null, null, null, null]);
  assert.deepEqual(rank(sub, 50, 'down').histogram, [null, null, null, null, null, -9, -4, -4, null, null]);
  assert.deepEqual(rank(sub, 100).histogram, [1, 8, 5, 5, -1, -9, -4, -4, null, null]);
  assert.deepEqual(rank(sub, 1).histogram, [null, 8, null, null, null, -9, null, null, null, null]);
  assert.deepEqual(rank(sub, Number.MIN_VALUE).histogram, rank(sub, 1).histogram);
  assert.equal(top.lines, sub.lines, 'amplitude filtering is independent');
  assert.deepEqual(sub, snapshot, 'ranking must not mutate cached values or states');
});

test('window ranking starts with raw samples before thresholds and never accumulates filters between windows', () => {
  const sub = returnSub([10, 9, 8, 7, -10, -9, -8, -7], { change: 9, amplitude: 0 });
  const full = rank(sub, 50);
  assert.deepEqual(full.histogram, [10, 9, null, null, -10, -9, null, null]);
  assert.equal(full.topSummary.up.total, 4, 'below-threshold raw samples still count');
  assert.equal(full.topSummary.up.cutoff, 9, 'ranking after thresholds would incorrectly retain only 10');
  assert.deepEqual(rank(sub, 50, 'both', [1, 2, 5, 6]).histogram, [null, 9, null, null, null, -9, null, null]);
  assert.deepEqual(rank(sub, 50, 'both', [2, 3, 6, 7]).histogram, Array(8).fill(null));
  assert.deepEqual(rank(sub, 50).histogram, full.histogram, 'restoring the first window must restore its columns');
  assert.deepEqual(rank(sub, 50, 'off', []).histogram, sub.histogram);
  assert.equal(rank(sub, 50, 'off', []).topSummary, null);
});

test('empty directions and visible samples return no columns while amplitude and original arrays remain available', () => {
  const sub = returnSub([1, 2, 0, null]);
  const down = rank(sub, 10, 'down');
  assert.deepEqual(down.histogram, Array(4).fill(null));
  assert.deepEqual(down.topSummary.down, { total: 0, cutoff: null, displayed: 0 });
  const empty = rank(sub, 10, 'both', []);
  assert.deepEqual(empty.histogram, Array(4).fill(null));
  assert.equal(empty.topSummary.up.total + empty.topSummary.down.total, 0);
  assert.equal(empty.lines, sub.lines);
  assert.deepEqual(rank(returnSub([0, null])).histogram, [null, null]);
  assert.deepEqual(rank(sub, 50, 'up', [0, 0, 1]).histogram, [null, 2, null, null], 'duplicate indices do not inflate sample counts');
});

test('top settings migrate independently, copy saved values and reject invalid directions and percentages', () => {
  const original = indicators.defaults(), { changeAmplitudeTop, ...legacy } = original;
  assert.deepEqual(changeAmplitudeTop, { mode: 'off', percent: 10 });
  assert.deepEqual(indicators.normalizeSettings(legacy).changeAmplitudeTop, changeAmplitudeTop);
  const top = { mode: 'down', percent: .25 };
  const normalized = indicators.normalizeSettings({ ...original, changeAmplitudeTop: top });
  top.percent = 100;
  assert.deepEqual(normalized.changeAmplitudeTop, { mode: 'down', percent: .25 });
  assert.deepEqual(normalized.changeAmplitudeFilter, original.changeAmplitudeFilter);
  assert.deepEqual(indicators.normalizeSettings(normalized), normalized);
  for (const value of [null, [], {}, { mode: 'mixed', percent: 10 }, { mode: 'up', percent: 0 },
    { mode: 'up', percent: -1 }, { mode: 'up', percent: 101 }, { mode: 'up', percent: Infinity },
    { mode: 'up', percent: '10' }, { mode: 'off', percent: NaN }, { mode: 'off', percent: 10, other: 1 }]) {
    assert.throws(() => indicators.normalizeSettings({ ...original, changeAmplitudeTop: value }), /Top/);
  }
});

test('window statistics count signed raw returns and average each direction using only finite visible samples', () => {
  const values = [10, 6, -9, -3, 0, null, undefined, NaN, Infinity];
  assert.deepEqual(indicators.summarizeChangeAmplitude(values, values.map((_, i) => i)), {
    total: 9, count: 5, missing: 4,
    up: { count: 2, rate: 40, minimum: 6, maximum: 10, average: 8, median: 8 },
    down: { count: 2, rate: 40, minimum: -3, maximum: -9, average: -6, median: -6 },
    flat: { count: 1, rate: 20, minimum: 0, maximum: 0, average: 0, median: 0 }
  });
  assert.deepEqual(indicators.summarizeChangeAmplitude(values, [0, 0, 2]), {
    total: 2, count: 2, missing: 0,
    up: { count: 1, rate: 50, minimum: 10, maximum: 10, average: 10, median: 10 },
    down: { count: 1, rate: 50, minimum: -9, maximum: -9, average: -9, median: -9 },
    flat: { count: 0, rate: 0, minimum: null, maximum: null, average: null, median: null }
  });
  const sub = returnSub([10, 6, -9, -3, 0, null], { change: 100, amplitude: 0 });
  const snapshot = structuredClone(sub);
  assert.deepEqual(rank(sub).windowSummary, rank(sub, 20, 'off').windowSummary);
  assert.equal(rank(sub).windowSummary.up.count, 2, 'thresholds and Top must not filter raw window counts');
  assert.equal(rank(sub).windowSummary.down.count, 2);
  assert.equal(rank(sub).windowSummary.flat.count, 1);
  assert.deepEqual(sub, snapshot);
});

test('empty, missing and all-flat windows report unavailable averages and avoid dividing by zero', () => {
  for (const [values, indices] of [[[], []], [[null, NaN], [0, 1]], [[1, -1], []]]) {
    const summary = indicators.summarizeChangeAmplitude(values, indices);
    assert.equal(summary.count, 0);
    assert.equal(summary.total, indices.length);
    assert.equal(summary.missing, indices.length);
    for (const direction of ['up', 'down', 'flat']) assert.deepEqual(summary[direction], { count: 0, rate: null,
      minimum: null, maximum: null, average: null, median: null });
  }
  const flat = indicators.summarizeChangeAmplitude([0, 0], [0, 1]);
  assert.deepEqual(flat.flat, { count: 2, rate: 100, minimum: 0, maximum: 0, average: 0, median: 0 });
  assert.deepEqual(flat.up, { count: 0, rate: 0, minimum: null, maximum: null, average: null, median: null });
});

test('direction statistics measure signed extrema by magnitude and compute odd, even and filtered Top medians', () => {
  const values = Object.freeze([9, 1, 5, 5, -8, -2, -4, 0, null]);
  const full = indicators.summarizeChangeAmplitude(values, values.map((_, i) => i));
  assert.deepEqual(full.up, { count: 4, rate: 50, minimum: 1, maximum: 9, average: 5, median: 5 });
  assert.equal(full.down.minimum, -2);
  assert.equal(full.down.maximum, -8);
  assert.equal(full.down.median, -4);
  near(full.down.average, -14 / 3);
  const pair = indicators.summarizeChangeAmplitude(values, [0, 1, 4, 5]);
  assert.equal(pair.up.median, 5);
  assert.equal(pair.down.median, -5);
  const sub = returnSub([10, 10, 5, -9, -4, 0, 5, -3, 2, -1], { change: 9.5, amplitude: 0 });
  const top = rank(sub, 20);
  assert.deepEqual(top.topStatistics.up, { count: 2, rate: 100, minimum: 10, maximum: 10, average: 10, median: 10 });
  assert.deepEqual(top.topStatistics.down, { count: 0, rate: 0, minimum: null, maximum: null, average: null, median: null });
  assert.deepEqual(top.windowSummary.up, { count: 5, rate: 50, minimum: 2, maximum: 10, average: 6.4, median: 5 });
  assert.equal(top.windowSummary.down.median, -3.5);
  assert.equal(rank(sub, 20, 'off').topStatistics, null);
  assert.equal(rank(sub, 20, 'both', []).topStatistics.up.median, null);
});
