const test = require('node:test');
const assert = require('node:assert/strict');
const chart = require('../frontend/chart-indicators.js');
const parameters = require('../frontend/indicator-parameters.js');
const near = (a, b) => assert.ok(Number.isFinite(a) && Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const barFor = (body, change) => ({ date: '2026-01-05', time: '15:00', o: 100 / (1 + body / 100), c: 100,
  h: 120, l: 80, previousClose: 100 / (1 + change / 100), previousPeriodClose: 100 / (1 + change / 100) });

test('color comparison keeps signed raw percentages, zeroes and established floating tolerance', () => {
  for (const [body, change, result] of [[5, 2, 'greater'], [-2, -5, 'greater'], [-5, -2, 'less'],
    [-2, 1, 'less'], [1, -2, 'greater'], [-2, -2, 'equal'], [0, 0, 'equal'], [0, -2, 'greater'],
    [-2, 0, 'less'], [.1 + .2, .3, 'equal'], [1.0004, 1.0003, 'greater'], [-1.0004, -1.0003, 'less']]) {
    const [ref] = chart.bodyChangeColorReferences([barFor(body, change)], 1, 'day');
    near(ref.bodyChangePct, body); near(ref.changePct, change); near(ref.difference, body - change);
    assert.equal(ref.comparison, result);
    assert.equal(ref.value, null, 'percentages must not enter the chart price scale');
    assert.equal(Object.hasOwn(ref, 'comparisonValue'), false);
  }
});

test('color N owns its timeframe map, migrates old settings without a version bump and stays separate from panes', () => {
  const defaults = chart.defaults();
  assert.equal(defaults.colorMode, 'previousClose');
  assert.deepEqual(defaults.colorBodyChangePeriods, {});
  delete defaults.colorBodyChangePeriods;
  assert.deepEqual(chart.normalizeSettings(defaults).colorBodyChangePeriods, {});
  assert.equal(chart.normalizeSettings(defaults).version, 4);
  const map = { day: 7, 30: 2, cycle: 12000 };
  const settings = chart.normalizeSettings({ ...defaults, colorMode: 'bodyChangeVsChange', colorBodyChangePeriods: map });
  map.day = 9;
  assert.equal(chart.colorBodyChangePeriod(settings, 'day'), 7);
  assert.equal(chart.colorBodyChangePeriod(settings, 'week'), 1);
  const updated = chart.updateSubPane(settings, 3, { subIndicator: 'bodyChange', bodyChangePeriods: { day: 3 } });
  assert.deepEqual(updated.colorBodyChangePeriods, settings.colorBodyChangePeriods);
  assert.equal(updated.subPanes[2].bodyChangePeriods.day, 3);
  assert.equal(chart.normalizeSettings(JSON.parse(JSON.stringify(updated))).colorBodyChangePeriods.day, 7);
  for (const invalid of [null, [], 2, { day: 0 }, { day: 1.5 }, { day: 12001 }, { day: '2' }, { bad: 1 }]) {
    assert.throws(() => chart.normalizeSettings({ ...defaults, colorBodyChangePeriods: invalid }), /配色N须为1—12000/);
  }
});

test('all timeframes reuse body and reference calculations on full adjusted bars across days and window boundaries', () => {
  for (const period of Object.keys(parameters.periodNames)) {
    const first = ({ 5: '09:35', 15: '09:45', 30: '10:00', 60: '10:30', 120: '11:30' })[period] || '15:00';
    const bars = Array.from({ length: 4 }, (_, i) => ({ ...barFor(i - 2, i + 1),
      date: `2026-01-0${5 + Math.floor(i / 2)}`, time: i % 2 ? '15:00' : first }));
    for (const n of [1, 2, 3, 12000]) {
      const settings = { ...chart.defaults(), colorMode: 'bodyChangeVsChange', colorBodyChangePeriods: { [period]: n },
        bodyChangePeriods: { [period]: 17 }, changeAmplitudeFilter: { change: 999, amplitude: 999 },
        priceSources: { default: 'high', overrides: {} }, colorStyle: 'whole' };
      const refs = chart.calculateMain(bars, settings, { period, times: [first, '15:00'] }).references;
      const sub = chart.calculateSub(bars, { ...chart.defaults().subPanes[0], subIndicator: 'bodyChange', bodyChangePeriods: { [period]: n } }, { period, times: [first, '15:00'] });
      refs.forEach((ref, i) => {
        assert.equal(ref.lookback, n);
        assert.equal(ref.bodyChangePct, sub.histogram[i]);
        assert.equal(ref.changePct, sub.comparisonChangePct[i]);
        assert.equal(ref.comparison, chart.compareBodyChange(sub.histogram[i], sub.comparisonChangePct[i]));
        if (i >= n - 1) assert.equal(ref.start, bars[i - n + 1].date + ' ' + bars[i - n + 1].time);
      });
      assert.deepEqual(chart.bodyChangeColorReferences(bars.slice(0, 3), n, period, [first, '15:00']), refs.slice(0, 3));
      const adjusted = chart.bodyChangeColorReferences(bars.map(b => ({ ...b, o: b.o * .5, c: b.c * .5,
        previousClose: b.previousClose * .5, previousPeriodClose: b.previousPeriodClose * .5 })), n, period, [first, '15:00']);
      adjusted.forEach((ref, i) => {
        assert.equal(ref.comparison, refs[i].comparison);
        assert.equal(ref.difference, refs[i].difference);
      });
    }
  }
});

test('missing required prices, adjusted baselines and incomplete cycle endpoints remain missing', () => {
  const base = barFor(-2, -5);
  for (const field of ['o', 'c', 'previousClose']) for (const invalid of [null, undefined, 0, -1, NaN, Infinity]) {
    const [ref] = chart.bodyChangeColorReferences([{ ...base, [field]: invalid }], 1, 'day');
    assert.equal(ref.comparison, 'missing'); assert.equal(ref.difference, null);
  }
  const laterSlot = [{ ...base, time: '10:30' }, { ...base, time: '11:00' }];
  assert.equal(chart.bodyChangeColorReferences(laterSlot, 2, '30')[1].comparison, 'missing');
  const cycle = { ...base, cycle: { start: 'start', labelStart: 'label', end: 'end', actualEnd: 'earlier' } };
  const [incomplete] = chart.bodyChangeColorReferences([cycle], 1, 'cycle');
  assert.equal(incomplete.comparison, 'missing');
  assert.equal(incomplete.start, 'label'); assert.equal(incomplete.end, 'end');
});
