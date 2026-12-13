const test = require('node:test');
const assert = require('node:assert/strict');
const chart = require('../frontend/chart-indicators.js');
const analysis = require('../frontend/quote-analysis-core.js');
const params = require('../frontend/indicator-parameters.js');
const near = (a, b) => assert.ok(Number.isFinite(a) && Math.abs(a - b) < 1e-10, `${a} != ${b}`);
const firstTime = period => ({ 5: '09:35', 15: '09:45', 30: '10:00', 60: '10:30', 120: '11:30' }[period] || '15:00');
const calculate = (bars, n = 1, period = 'day', extra = {}) => chart.calculateSub(bars, {
  ...chart.defaults().subPanes[0], subIndicator: 'bodyChange', bodyChangePeriods: { [period]: n }, ...extra
}, { period, times: [firstTime(period)] });
const bars = [110, 99, 120, 105].map((c, i) => ({ o: [100, 120, 95, 130][i], c, h: 140, l: 80,
  previousClose: [90, 90, 99, 99][i], previousPeriodClose: [80, 110, 99, 120][i], date: `2026-01-0${2 + Math.floor(i / 2)}` }));

test('shared comparison uses signed raw values, scale-aware tolerance and no display rounding', () => {
  assert.equal(analysis.compareBodyChange, chart.compareBodyChange);
  assert.equal(analysis.bodyChangeComparison, chart.bodyChangeComparison);
  for (const [body, change, expected] of [
    [5, 2, 'greater'], [2, 5, 'less'], [-2, -5, 'greater'], [-5, -2, 'less'],
    [1, -1, 'greater'], [-1, 1, 'less'], [0, -1, 'greater'], [0, 1, 'less'],
    [1, 0, 'greater'], [-1, 0, 'less'], [0, -0, 'equal'], [2, 2, 'equal'], [-5, -5, 'equal'],
    [.1 + .2, .3, 'equal'], [0, 5e-11, 'equal'], [0, 2e-10, 'less'],
    [1e10 + .5, 1e10, 'equal'], [1e10 + 2, 1e10, 'greater'],
    [1.0004, 1.0003, 'greater'], [-1.0004, -1.0003, 'less']
  ]) assert.equal(chart.compareBodyChange(body, change), expected, `${body} vs ${change}`);
  assert.equal((1.0004).toFixed(2), (1.0003).toFixed(2));
  for (const missing of [null, undefined, NaN, Infinity, -Infinity, '2']) {
    assert.equal(chart.compareBodyChange(missing, 2), 'missing');
    assert.equal(chart.compareBodyChange(2, missing), 'missing');
  }
});

test('every timeframe compares the same N real bars using its established start baseline', () => {
  for (const period of Object.keys(params.periodNames)) {
    const minute = !['day', 'week', 'month', 'cycle'].includes(period);
    const data = bars.map((bar, i) => ({ ...bar, time: i % 2 && minute ? '15:00' : firstTime(period) }));
    const baselines = period === 'day' ? [90, 90, 99, 99] : minute ? [90, 110, 99, 120] : [80, 110, 99, 120];
    for (const n of [1, 2, 3]) {
      const sub = calculate(data, n, period, { priceSources: { default: 'high', overrides: {} },
        changeAmplitudePeriods: { [period]: 12000 }, changeAmplitudeFilter: { change: 999, amplitude: 999 } });
      for (let i = 0; i < data.length; i++) {
        if (i < n - 1) {
          assert.equal(sub.histogram[i], null); assert.equal(sub.comparisonChangePct[i], null);
        } else {
          near(sub.histogram[i], (data[i].c / data[i - n + 1].o - 1) * 100);
          near(sub.comparisonChangePct[i], (data[i].c / baselines[i - n + 1] - 1) * 100);
        }
      }
      assert.deepEqual(calculate(data.slice(0, 3), n, period).comparisonChangePct, sub.comparisonChangePct.slice(0, 3));
    }
    assert.deepEqual(calculate(data, 12000, period).comparisonChangePct, [null, null, null, null]);
  }
});

test('missing references, factors, session starts and cycle endpoints never invent comparison values or suppress a valid body', () => {
  for (const missing of [null, undefined, 0, -1, NaN, Infinity]) {
    const sub = calculate([{ ...bars[0], previousClose: missing }, bars[1]], 2);
    near(sub.histogram[1], -1); assert.equal(sub.comparisonChangePct[1], null);
  }
  const minute = bars.map((bar, i) => ({ ...bar, time: i % 2 ? '15:00' : '10:00' }));
  near(calculate(minute, 2, '30').comparisonChangePct[2], (120 / 110 - 1) * 100);
  const missingFirstSlot = [{ ...minute[0], time: '10:30' }, minute[1]];
  assert.equal(calculate(missingFirstSlot, 2, '30').comparisonChangePct[1], null);
  assert.equal(calculate(minute.slice(1), 2, '30').comparisonChangePct[1], null);
  const missingOpen = calculate([{ ...bars[0], o: null }, bars[1]], 2);
  assert.equal(missingOpen.histogram[1], null); near(missingOpen.comparisonChangePct[1], 10);
  const missingClose = calculate([bars[0], { ...bars[1], c: null }], 2);
  assert.equal(missingClose.histogram[1], null); assert.equal(missingClose.comparisonChangePct[1], null);
  const cycle = calculate([bars[0], { ...bars[1], cycle: { actualEnd: 'earlier', end: 'end' } }], 2, 'cycle');
  assert.equal(cycle.histogram[1], null); assert.equal(cycle.comparisonChangePct[1], null);
  const noPreviousCycle = calculate([{ ...bars[0], previousPeriodClose: null }, bars[1]], 2, 'cycle');
  near(noPreviousCycle.histogram[1], -1); assert.equal(noPreviousCycle.comparisonChangePct[1], null);
});
