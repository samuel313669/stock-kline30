const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const parameters = require('../frontend/indicator-parameters.js');

const series = (key, values) => ({ key, label: key, color: '#fff', values });
const sample = () => ({ id: 'rangeReturn', states: [{ labels: ['原始状态'] }],
  dailyHistogram: series('dailyReturn', [1, 8, 5, 5, -1, -9, -4, -4, 0, null]),
  histograms: [series('rangeReturn5', [9, 5, 5, 1, -12, -6, -6, -2, 0, null]),
    series('rangeReturn9', [-8, -1, 0, null, 2, 3, 10, 10, null, null]),
    series('rangeReturn20', [null, null, null, null, null, null, null, null, 0, null]),
    series('rangeReturn30', [null, null, null, null, null, null, null, null, null, null])] });
const rank = (sub, percent = 50, mode = 'both', indices = Array.from({ length: 10 }, (_, i) => i)) =>
  indicators.filterRangeReturnTop(sub, { mode, percent }, indices);

test('daily and every interval rank separately, retain boundary ties and keep cached values and states', () => {
  const sub = sample(), snapshot = structuredClone(sub), top = rank(sub);
  assert.deepEqual(top.dailyHistogram.values, [null, 8, 5, 5, null, -9, -4, -4, null, null]);
  assert.deepEqual(top.histograms[0].values, [9, 5, 5, null, -12, -6, -6, null, null, null]);
  assert.deepEqual(top.histograms[1].values, [-8, null, null, null, null, null, 10, 10, null, null]);
  assert.deepEqual(top.histograms[0].topSummary, { mode: 'both', percent: 50,
    up: { total: 4, cutoff: 5, displayed: 3 }, down: { total: 4, cutoff: 6, displayed: 3 } });
  assert.deepEqual(top.histograms[1].topSummary, { mode: 'both', percent: 50,
    up: { total: 4, cutoff: 10, displayed: 2 }, down: { total: 2, cutoff: 8, displayed: 1 } });
  assert.equal(top.dailyHistogram.rawValues, sub.dailyHistogram.values);
  assert.equal(top.histograms[0].rawValues, sub.histograms[0].values);
  assert.equal(top.states, sub.states);
  assert.deepEqual(sub, snapshot);
});

test('direction, fractional percentage, empty samples and restored windows do not accumulate filtering', () => {
  const sub = sample(), full = rank(sub);
  assert.deepEqual(rank(sub, 50, 'up').dailyHistogram.values, [null, 8, 5, 5, null, null, null, null, null, null]);
  assert.deepEqual(rank(sub, 50, 'down').dailyHistogram.values, [null, null, null, null, null, -9, -4, -4, null, null]);
  assert.deepEqual(rank(sub, .25).dailyHistogram.values, [null, 8, null, null, null, -9, null, null, null, null]);
  assert.deepEqual(rank(sub, Number.MIN_VALUE).dailyHistogram.values, rank(sub, .25).dailyHistogram.values);
  assert.deepEqual(rank(sub, 100).dailyHistogram.values, [1, 8, 5, 5, -1, -9, -4, -4, null, null]);
  assert.deepEqual(rank(sub, 50, 'both', [0, 0, 1, 4, 5]).dailyHistogram.values,
    [null, 8, null, null, null, -9, null, null, null, null]);
  assert.equal(rank(sub, 50, 'both', [0, 0, 1]).dailyHistogram.topSummary.up.total, 2);
  const empty = rank(sub, 50, 'both', []);
  for (const item of [empty.dailyHistogram, ...empty.histograms]) {
    assert.deepEqual(item.values, Array(10).fill(null));
    assert.equal(item.topSummary.up.cutoff, null);
    assert.equal(item.topStatistics.up.rate, null);
  }
  assert.deepEqual(rank(rank(sub, 50, 'up', [0, 1]), 50), full);
  const off = rank(full, 17, 'off', []);
  assert.deepEqual(off.dailyHistogram.values, sub.dailyHistogram.values);
  assert.equal(off.dailyHistogram.topSummary, null);
  assert.equal(off.dailyHistogram.topStatistics, null);
});

test('full statistics use each retained group, signed extrema, independent denominators and even medians', () => {
  const top = rank(sample()), stats = top.histograms[0].topStatistics;
  assert.equal(stats.count, 6);
  assert.deepEqual(stats.up, { count: 3, rate: 50, minimum: 5, maximum: 9, average: 19 / 3, median: 5 });
  assert.deepEqual(stats.down, { count: 3, rate: 50, minimum: -6, maximum: -12, average: -8, median: -6 });
  const second = top.histograms[1].topStatistics;
  assert.equal(second.count, 3);
  assert.ok(Math.abs(second.up.rate - 200 / 3) < 1e-10);
  assert.ok(Math.abs(second.down.rate - 100 / 3) < 1e-10);
  const even = rank(sample(), 100).dailyHistogram.topStatistics;
  assert.equal(even.up.median, 5);
  assert.equal(even.down.median, -4);
  assert.equal(even.flat.count, 0);
  for (const item of top.histograms.slice(2)) {
    assert.equal(item.topStatistics.count, 0);
    assert.deepEqual(item.topStatistics.down, { count: 0, rate: null, minimum: null, maximum: null, average: null, median: null });
  }
});

test('range Top settings migrate old schemes, own their objects and remain isolated by pane and indicator', () => {
  const config = indicators.defaults();
  delete config.rangeReturnTop;
  config.subPanes.forEach(pane => { delete pane.rangeReturnTop; });
  const migrated = indicators.normalizeSettings(config);
  assert.deepEqual(migrated.rangeReturnTop, { mode: 'off', percent: 10 });
  assert.ok(migrated.subPanes.every(pane => pane.rangeReturnTop.mode === 'off'));
  const top = { mode: 'down', percent: .25 };
  const updated = indicators.updateSubPane(migrated, 3, { rangeReturnTop: top });
  top.percent = 99;
  const active = indicators.activateSubPane(updated, 3);
  assert.deepEqual(active.rangeReturnTop, { mode: 'down', percent: .25 });
  assert.deepEqual(active.changeAmplitudeTop, { mode: 'off', percent: 10 });
  assert.deepEqual(active.subPanes[4].rangeReturnTop, { mode: 'off', percent: 10 });
  assert.deepEqual(indicators.normalizeSettings(JSON.parse(JSON.stringify(active))), active);
  const { subPanes, activeSubPane, ...legacy } = active;
  assert.deepEqual(indicators.normalizeSettings({ ...legacy, version: 3 }).subPanes[2].rangeReturnTop, active.rangeReturnTop);
  for (const rangeReturnTop of [null, [], {}, { mode: 'mixed', percent: 10 }, { mode: 'up', percent: 0 },
    { mode: 'up', percent: -1 }, { mode: 'up', percent: 101 }, { mode: 'up', percent: Infinity },
    { mode: 'up', percent: '10' }, { mode: 'off', percent: NaN }, { mode: 'off', percent: 10, extra: 1 }]) {
    assert.throws(() => indicators.updateSubPane(active, 3, { rangeReturnTop }), /Top/);
    assert.throws(() => indicators.normalizeSettings({ ...active, rangeReturnTop }), /Top/);
  }
});

test('all timeframes preserve raw warmup and period-end daily baselines while Top only selects visible values', () => {
  const config = indicators.defaults().subPanes[2];
  const bars = Array.from({ length: 36 }, (_, i) => ({ c: 20 + Math.sin(i / 3) * 2, previousClose: 20,
    date: '2026-01-05', time: '15:00', h: 23, l: 17, v: 100 }));
  for (const period of Object.keys(parameters.ratios)) {
    const sub = indicators.calculateSub(bars, config, { period }), snapshot = structuredClone(sub);
    const top = indicators.filterRangeReturnTop(sub, { mode: 'both', percent: 10 }, [30, 31, 32, 33, 34, 35]);
    assert.deepEqual(top.dailyHistogram.values.slice(0, 30), Array(30).fill(null));
    assert.deepEqual(top.histograms.map(item => item.rawValues), sub.histograms.map(item => item.values));
    assert.equal(top.dailyHistogram.label, ['week', 'month', 'cycle'].includes(period) ? '期末日涨跌' : '当日涨跌');
    assert.deepEqual(sub, snapshot);
  }
});
