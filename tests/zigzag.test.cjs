const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const parameters = require('../frontend/indicator-parameters.js');
const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-8, `${value} != ${expected}`);

test('ZigZag confirms exact threshold reversals and keeps the current leg provisional', () => {
  const result = indicators.zigzag([100, 110, 104.5, 99, 103.95, 105, 104]);
  assert.deepEqual(result.pivots, [
    { index: 0, value: 100, confirmedAt: 1 },
    { index: 1, value: 110, confirmedAt: 2 },
    { index: 3, value: 99, confirmedAt: 4 }
  ]);
  assert.deepEqual(result.confirmed, [100, 110, 104.5, 99, null, null, null]);
  assert.deepEqual(result.pending, [null, null, null, 99, 102, 105, 104]);
  const later = indicators.zigzag([100, 110, 104.5, 99, 103.95, 105, 104, 98]);
  assert.deepEqual(later.pivots.slice(0, result.pivots.length), result.pivots);
  assert.deepEqual(later.pivots.at(-1), { index: 5, value: 105, confirmedAt: 7 });
  assert.notDeepEqual(later.confirmed.slice(0, 7), result.confirmed);
});

test('ZigZag filters small swings, starts at actual extremes, and handles flat and one-sided prices', () => {
  assert.deepEqual(indicators.zigzag([]).pivots, []);
  assert.deepEqual(indicators.zigzag([100]).pending, [100]);
  assert.deepEqual(indicators.zigzag([100, 101, 99, 102]).pivots, []);
  assert.deepEqual(indicators.zigzag([100, 100, 100]).pending, [100, 100, 100]);
  const rising = indicators.zigzag([100, 99, 98, 103, 110]);
  assert.deepEqual(rising.pivots, [{ index: 2, value: 98, confirmedAt: 3 }]);
  assert.equal(rising.pending[0], null);
  near(rising.pending[3], 104);
  const falling = indicators.zigzag([100, 101, 102, 96, 90]);
  assert.deepEqual(falling.pivots, [{ index: 2, value: 102, confirmedAt: 3 }]);
  assert.deepEqual(indicators.zigzag([100, 110, 110, 104.5]).pivots.at(-1), { index: 2, value: 110, confirmedAt: 3 });
});

test('ZigZag restarts at invalid prices and declared discontinuities without joining segments', () => {
  for (const invalid of [null, undefined, NaN, Infinity, 0, -1, '100']) {
    const result = indicators.zigzag([100, 110, invalid, 90, 95]);
    assert.equal(result.confirmed[2], null); assert.equal(result.pending[2], null);
    assert.deepEqual(result.pivots.map(row => row.index), [0, 3]);
    assert.deepEqual(result.pending, [100, 110, null, 90, 95]);
  }
  const result = indicators.zigzag([100, 110, 90, 95], 5, { contiguous: [true, true, false, true] });
  assert.deepEqual(result.pivots.map(row => row.index), [0, 2]);
  assert.equal(result.breakBefore[2], true);
  for (const invalid of [null, NaN, Infinity, 0, -.01, .001, 100, '5']) assert.throws(() => indicators.zigzag([100], invalid), /转向幅度/);
});

test('cursor references match the nearest plotted pivot without using the unfinished endpoint', () => {
  const result = indicators.zigzag([100, 110, 104.5, 99, 103.95, 105, 104]);
  assert.deepEqual(result.pivotByBar.map(pivot => pivot?.index), [0, 1, 1, 3, 3, 3, 3]);
  assert.equal(result.pivotByBar[6].value, 99, 'the unfinished 105 extreme is not a confirmed turning point');
  assert.equal(result.pivotByBar[1].confirmedAt, 2, 'confirmation time stays available for the retrospective label');
  assert.strictEqual(result.pivotByBar[4], result.pivots[2]);
  const early = indicators.zigzag([100, 110]);
  assert.equal(early.pivotByBar[1].index, 0);
  assert.equal(result.pivotByBar[1].index, 1, 'later confirmation updates the historical reading with the plotted pivot');
});

test('pivot cursor references clear at missing prices and continuity breaks and never fabricate an initial turn', () => {
  assert.deepEqual(indicators.zigzag([]).pivotByBar, []);
  assert.deepEqual(indicators.zigzag([100, 100, 101]).pivotByBar, [null, null, null]);
  assert.deepEqual(indicators.zigzag([100, 99, 98, 103, 110]).pivotByBar.map(pivot => pivot?.index ?? null), [null, null, 2, 2, 2]);
  for (const invalid of [null, undefined, NaN, Infinity, 0, -1]) {
    const result = indicators.zigzag([100, 110, invalid, 90, 91]);
    assert.deepEqual(result.pivotByBar.slice(2), [null, null, null]);
  }
  const broken = indicators.zigzag([100, 110, 90, 91, 95], 5, { contiguous: [true, true, false, true, true] });
  assert.deepEqual(broken.pivotByBar.map(pivot => pivot?.index), [0, 0, 2, 2, 2]);
  assert.equal(broken.pivotByBar[2].confirmedAt, 4);
});

test('ZigZag parameters migrate, retain percentages on every timeframe, and isolate overrides', () => {
  const old = indicators.defaults(); delete old.dailyParameters.zigzag;
  const settings = indicators.normalizeSettings(old);
  assert.equal(settings.dailyParameters.zigzag.deviation, 5);
  for (const period of Object.keys(parameters.ratios)) assert.equal(parameters.resolveParameters(settings, period).zigzag.deviation, 5);
  const edited = indicators.normalizeSettings(parameters.applyParameters(settings, '30', { zigzag: { deviation: 2.5 } }));
  assert.equal(parameters.resolveParameters(edited, '30').zigzag.deviation, 2.5);
  assert.equal(parameters.resolveParameters(edited, 'day').zigzag.deviation, 5);
  assert.equal(parameters.resolveParameters(edited, 'week').zigzag.deviation, 5);
  assert.equal(parameters.resolveParameters(parameters.clearOverrides(edited, '30'), '30').zigzag.deviation, 5);
  assert.throws(() => parameters.applyParameters(settings, 'day', { zigzag: { deviation: 0 } }), /转向幅度/);
});

test('main overlays honor price sources, trading-calendar gaps and incomplete cycles', () => {
  const prices = [100, 110, 104.5, 99, 103.95, 105, 104];
  const bars = prices.map((c, i) => ({ date: `2026-01-${String(i + 5).padStart(2, '0')}`, time: '15:00', o: 100,
    h: Math.max(100, c) + 2, l: Math.min(100, c) - 2, c, v: 100 }));
  const settings = { ...indicators.defaults(), overlays: ['zigzag'] };
  const data = indicators.calculateMain(bars, settings, { period: 'day' });
  assert.deepEqual(data.overlays.map(line => line.key), ['zigzag', 'zigzagPending']);
  assert.deepEqual(data.overlays[0].values, indicators.zigzag(prices).confirmed);
  assert.deepEqual(data.overlays[1].values, indicators.zigzag(prices).pending);
  assert.ok(data.overlays.every(line => line.repaints));
  assert.equal(data.overlays[1].dash, '5,4');
  assert.deepEqual(data.overlays[0].pivotByBar.map(pivot => pivot?.index), [0, 1, 1, 3, 3, 3, 3]);
  const open = indicators.calculateMain(bars, { ...settings,
    priceSources: { default: 'original', overrides: { zigzag: { price: 'open' } } } }, { period: 'day' });
  assert.deepEqual(open.overlays[0].values, prices.map(() => null));
  assert.ok(open.overlays[1].values.every(value => value === 100));
  assert.ok(open.overlays[0].pivotByBar.every(pivot => pivot === null));
  const gap = indicators.calculateMain([bars[0], bars[2], ...bars.slice(3)], settings, { period: 'day', calendar: bars.map(bar => bar.date) });
  assert.equal(gap.overlays[0].breakBefore[1], true);
  const cycle = indicators.calculateMain(bars.map((bar, i) => ({ ...bar, cycle: { missingCount: i === 2 ? 1 : 0 } })), settings, { period: 'cycle' });
  assert.equal(cycle.overlays[0].values[2], null); assert.equal(cycle.overlays[1].values[2], null);
  const partial = indicators.calculateMain(bars.map((bar, i) => i === 2 ? { ...bar,
    cycle: { start: '2026-01-06 15:00', actualStart: '2026-01-07 15:00', missingCount: 0 } } : bar), settings, { period: 'cycle' });
  assert.equal(partial.overlays[0].values[2], null); assert.equal(partial.overlays[1].values[2], null);
});
