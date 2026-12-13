const test = require('node:test');
const assert = require('node:assert/strict');
const chart = require('../frontend/chart-indicators.js');
const params = require('../frontend/indicator-parameters.js');
const analysis = require('../frontend/quote-analysis-core.js');
const bars = [10, 12, 9, 10].map((c, i) => ({ o: 10, c, h: 13, l: 8, date: `2026-01-0${i + 1}`, time: '15:00' }));
const near = (a, b) => assert.ok(Number.isFinite(a) && Math.abs(a - b) < 1e-10, `${a} != ${b}`);
const calculate = (data, n, period = 'day', extra = {}) => chart.calculateSub(data, {
  ...chart.defaults().subPanes[0], subIndicator: 'bodyChange', bodyChangePeriods: { [period]: n }, ...extra
}, { period });

test('body return uses real endpoints including current bar, independent of baselines and price sources in every period', () => {
  for (const period of Object.keys(params.periodNames)) {
    const one = calculate(bars, 1, period);
    [0, 20, -10, 0].forEach((v, i) => near(one.histogram[i], v));
    assert.deepEqual(one.references, [0]);
    assert.equal(one.unit, '%');
    assert.match(one.name, /实体涨幅.*N=1/);
    const two = calculate(bars, 2, period, { priceSources: { default: 'high', overrides: {} }, colorMode: 'todayOpen' });
    assert.equal(two.histogram[0], null);
    [20, -10, 0].forEach((v, i) => near(two.histogram[i + 1], v));
    assert.deepEqual(calculate(bars, 12000, period).histogram, [null, null, null, null]);
    assert.deepEqual(calculate(bars.slice(0, 3), 2, period).histogram, two.histogram.slice(0, 3));
  }
  near(calculate([{ ...bars[0], o: 5 }, ...bars.slice(1)], 3).histogram[2], 80);
});

test('invalid opening, missing adjusted endpoint and incomplete cycles remain missing; internal factors are unnecessary to endpoint ratio', () => {
  for (const o of [0, -1, null, undefined, NaN, Infinity, '10']) {
    assert.equal(calculate([{ ...bars[0], o }, bars[1]], 2).histogram[1], null);
  }
  for (const c of [0, -1, null, NaN, Infinity]) {
    assert.equal(calculate([bars[0], { ...bars[1], c }], 2).histogram[1], null);
  }
  near(calculate([bars[0], { ...bars[1], o: null, c: null }, bars[2]], 3).histogram[2], -10);
  for (const cycle of [{ missingCount: 1 }, { actualStart: 'later', start: 'start' }]) {
    assert.equal(calculate([{ ...bars[0], cycle }, bars[1]], 2, 'cycle').histogram[1], null);
  }
  assert.equal(calculate([bars[0], { ...bars[1], cycle: { actualEnd: 'earlier', end: 'end' } }], 2, 'cycle').histogram[1], null);
});

test('daily windows expose body return without previous close, with separate reasons and exact window lengths', () => {
  const single = analysis.calculate({ bars: [bars[1]], fields: ['windows'] });
  near(single.windows[1].bodyChangePct, 20);
  assert.equal(single.windows[1].changePct, null);
  assert.match(single.missing['window:1:changePct'], /前收/);
  assert.equal(single.missing['window:1:bodyChangePct'], undefined);
  assert.equal(single.windows[3], null);
  const result = analysis.calculate({ bars, fields: ['windows'] });
  near(result.windows.prev.bodyChangePct, -10);
  near(result.windows[3].bodyChangePct, 0);
  near(result.windows[3].changePct, 0);
  const missing = analysis.calculate({ bars: [bars[0], { ...bars[1], o: null }], fields: ['windows'] });
  assert.equal(missing.windows[1].bodyChangePct, null);
  near(missing.windows[1].changePct, 20);
  assert.match(missing.missing['window:1:bodyChangePct'], /开盘价/);
});

test('body N maps validate, own their objects, roundtrip per slot and period and preserve nine defaults', () => {
  const settings = chart.defaults();
  assert.deepEqual(settings.subPanes.map(p => p.subIndicator), chart.subPaneOrder);
  const mapping = { day: 12000, 30: 8 };
  let next = chart.updateSubPane(settings, 2, { subIndicator: 'bodyChange', bodyChangePeriods: mapping });
  next = chart.updateSubPane(next, 4, { subIndicator: 'bodyChange', bodyChangePeriods: { day: 3 } });
  mapping.day = 99;
  next = chart.activateSubPane(next, 2);
  const restored = chart.normalizeSettings(JSON.parse(JSON.stringify(next)));
  assert.deepEqual(restored.bodyChangePeriods, { day: 12000, 30: 8 });
  assert.deepEqual(restored.subPanes[3].bodyChangePeriods, { day: 3 });
  assert.equal(chart.bodyChangePeriod(restored, 'week'), 1);
  assert.deepEqual(chart.normalizeSubPane({ ...settings.subPanes[0], bodyChangePeriods: undefined }).bodyChangePeriods, {});
  for (const invalid of [null, [], { day: 0 }, { day: 12001 }, { week: 1.5 }, { unknown: 2 }]) {
    assert.throws(() => chart.normalizeBodyChangePeriods(invalid), /实体涨幅/);
  }
});
