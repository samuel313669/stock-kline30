const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const parameters = require('../frontend/indicator-parameters.js');
const { samples, slotsFor, barsFor } = require('./structural-candle-fixture.cjs');
const modes = ['bullishHarami', 'bearishHarami', 'piercingLine', 'darkCloudCover', 'morningStar', 'eveningStar',
  'threeWhiteSoldiers', 'threeBlackCrows', 'risingThreeMethods', 'fallingThreeMethods', 'doji', 'dragonflyDoji', 'gravestoneDoji'];
const refs = (mode, rows = samples[mode], patch = {}, options = {}) => indicators.candlePatternReferences(barsFor(rows), mode, patch, { period: 'day', ...options });
const hit = (mode, rows, patch) => refs(mode, rows, patch).at(-1).highlighted;
const mirrored = rows => rows.map(([o, h, l, c]) => [240 - o, 240 - l, 240 - h, 240 - c]);

test('all thirteen independent structures match on completion only, with fixed colors and causal history in every period', () => {
  assert.deepEqual(Object.keys(indicators.structuralCandleModes), modes);
  assert.deepEqual(indicators.colorModes.slice(-13), modes);
  assert.equal(indicators.colorModes.length, 44);
  for (const mode of modes) for (const period of Object.keys(parameters.periodNames)) {
    const bars = barsFor(samples[mode], period), options = { period, times: slotsFor(period) };
    const settings = { ...indicators.defaults(), colorMode: mode };
    const result = indicators.calculateMain(bars, settings, options).references;
    const spec = indicators.structuralCandleModes[mode];
    assert.equal(result.at(-1).highlighted, true, mode + '/' + period);
    assert.equal(result.at(-1).color, spec.color);
    assert.ok(result.slice(0, -1).every(r => !r.highlighted), mode);
    assert.deepEqual(indicators.candlePatternReferences(bars, mode, undefined, options), result);
    for (let n = 1; n <= bars.length; n++) assert.deepEqual(indicators.candlePatternReferences(bars.slice(0, n), mode, undefined, options), result.slice(0, n));
    const changed = indicators.calculateMain(bars.map(b => ({ ...b, v: null, amount: null, previousClose: null, previousPeriodClose: null })),
      { ...settings, priceSources: { default: 'low', overrides: {} }, colorStyle: 'whole', changeAmplitudeFilter: { change: 9999, amplitude: 9999 } }, options).references;
    assert.deepEqual(changed, result);
  }
});

test('harami handles inclusive endpoints, strict inner shrink, small body threshold and nonflat direction', () => {
  for (const [mode, flip] of [['bullishHarami', false], ['bearishHarami', true]]) {
    const check = (rows, p) => hit(mode, flip ? mirrored(rows) : rows, p);
    const first = [120, 121, 99, 100];
    for (const [last, expected] of [
      [[100, 111, 99, 110], true], [[110, 121, 109, 120], true], [[101, 112, 100, 111], true],
      [[100, 121, 99, 120], false], [[99, 110, 98, 109], false], [[111, 122, 110, 121], false],
      [[105, 106, 104, 105], false], [[110, 111, 101, 102], false], [[101, 113, 100, 112], false]
    ]) assert.equal(check([first, last]), expected, mode + '/' + last);
    assert.equal(check([first, [101, 113, 100, 112]], { smallBodyPct: 55 }), true);
    assert.equal(check([first, [101, 113, 100, 112]], { smallBodyPct: 54.999 }), false);
    assert.equal(check([[120, 125, 95, 100], [101, 110, 100, 109]], { longBodyPct: 200 / 3 }), true);
    assert.equal(check([[120, 125, 95, 100], [101, 110, 100, 109]], { longBodyPct: 66.667 }), false);
  }
});

test('piercing and dark cloud require strict midpoint crossing and close inside first opening, with long endpoints', () => {
  for (const [mode, flip] of [['piercingLine', false], ['darkCloudCover', true]]) {
    const check = last => hit(mode, flip ? mirrored([[120, 121, 99, 100], last]) : [[120, 121, 99, 100], last]);
    for (const [last, expected] of [
      [[104, 117, 103, 116], true], [[104, 111, 103, 110], false], [[110, 117, 109, 116], false],
      [[111, 117, 110, 116], false], [[104, 121, 103, 120], false], [[104, 122, 103, 121], false],
      [[104, 130, 90, 116], false], [[116, 117, 103, 104], false]
    ]) assert.equal(check(last), expected, mode + '/' + last);
  }
});

test('stars allow flat and zero-range middle candles and inclusive middle boundary but strict final midpoint', () => {
  for (const [mode, flip] of [['morningStar', false], ['eveningStar', true]]) {
    const check = (middle, last = [103, 117, 102, 116]) => {
      const rows = [[120, 121, 99, 100], middle, last];
      return hit(mode, flip ? mirrored(rows) : rows);
    };
    assert.equal(check([110, 110, 110, 110]), true);
    assert.equal(check([110, 113, 108, 110]), true);
    assert.equal(check([100, 111, 99, 110]), true);
    assert.equal(check([110, 112, 109, 111]), false);
    assert.equal(check([99, 111, 98, 110]), false);
    assert.equal(check([105, 105, 105, 105], [103, 111, 102, 110]), false);
    assert.equal(check([105, 105, 105, 105], [103, 130, 90, 116]), false);
  }
});

test('soldiers and crows require monotone closes, contained opens, each long body and each close extreme threshold', () => {
  for (const [mode, flip] of [['threeWhiteSoldiers', false], ['threeBlackCrows', true]]) {
    const check = (rows, patch) => hit(mode, flip ? mirrored(rows) : rows, patch);
    const rows = [[100, 125, 100, 120], [120, 145, 120, 140], [140, 165, 140, 160]];
    assert.equal(check(rows), true); // opening boundary and exactly 20% from high
    assert.equal(check(rows, { closeExtremePct: 19.999 }), false);
    for (const [i, patch] of [[1, [120, 126, 119, 120]], [1, [121, 145, 120, 140]], [2, [140, 190, 130, 160]], [0, [120, 125, 99, 100]]]) {
      const bad = rows.map(b => b.slice()); bad[i] = patch; assert.equal(check(bad), false, mode + '/' + patch);
    }
    assert.equal(check([[100, 110, 100, 110], [100, 120, 100, 120], [100, 130, 100, 130]], { longBodyPct: 100, closeExtremePct: 0 }), true);
  }
});

test('three methods allow mixed/flat/zero-range middles, inclusive whole-bar envelope and strict final breakout', () => {
  for (const [mode, flip] of [['risingThreeMethods', false], ['fallingThreeMethods', true]]) {
    const rows = [[100, 121, 99, 120], [120, 121, 99, 110], [108, 121, 99, 118], [110, 110, 110, 110], [110, 127, 109, 126]];
    const check = data => hit(mode, flip ? mirrored(data) : data);
    assert.equal(check(rows), true);
    for (const [i, patch] of [[1, [120, 122, 99, 110]], [2, [108, 121, 98, 118]], [2, [107, 121, 99, 118]], [4, [110, 122, 109, 121]],
      [4, [110, 127, 109, 120]], [4, [126, 127, 109, 110]], [0, [100, 160, 99, 120]]]) {
      const bad = rows.map(b => b.slice()); bad[i] = patch; assert.equal(check(bad), false, mode + '/' + patch);
    }
  }
});

test('doji subtypes overlap, include flats, exclude zero range and honor inclusive ratio edges with floating tolerance', () => {
  assert.equal(hit('doji', [[109, 110, 100, 110]]), true);
  assert.equal(hit('doji', [[108.999, 110, 100, 110]]), false);
  assert.equal(hit('dragonflyDoji', [[109, 110, 100, 109]]), true);
  assert.equal(hit('gravestoneDoji', [[101, 110, 100, 101]]), true);
  for (const mode of modes.slice(-3)) {
    assert.equal(hit(mode, [[110, 110, 110, 110]]), false);
    assert.equal(hit(mode, [[100, 110, 100, 110]]), false);
  }
  for (const rows of [samples.dragonflyDoji, samples.gravestoneDoji]) assert.equal(hit('doji', rows), true);
  assert.equal(hit('dragonflyDoji', [[109, 110, 100, 109]], { shortShadowPct: 9.999 }), false);
  assert.equal(hit('gravestoneDoji', [[101, 110, 100, 101]], { shortShadowPct: 9.999 }), false);
  assert.equal(hit('dragonflyDoji', [[109, 110, 100, 109]], { longShadowPct: 90 }), true);
  assert.equal(hit('dragonflyDoji', [[109, 110, 100, 109]], { longShadowPct: 90.001 }), false);
  assert.equal(hit('gravestoneDoji', [[101, 110, 100, 101]], { longShadowPct: 90.001 }), false);
  assert.equal(hit('doji', [[1.1, 1.2, .2, 1.2]]), true);
  assert.equal(hit('doji', [[110, 120, 100, 110]], { dojiBodyPct: 0 }), true);
});

test('invalid OHLC, incomplete cycles and gaps interrupt combinations and valid history recovers', () => {
  for (const mode of modes) {
    const source = barsFor([...samples[mode], ...samples[mode]]), n = samples[mode].length;
    for (const patch of [{ o: null }, { c: NaN }, { h: 0 }, { l: -1 }, { h: 1 }, { cycle: { missingCount: 1 } },
      { cycle: { start: 'a', actualStart: 'b' } }, { cycle: { end: 'a', actualEnd: 'b' } }]) {
      const bars = source.map((b, i) => i === n - 1 ? { ...b, ...patch } : b);
      const result = indicators.candlePatternReferences(bars, mode, undefined, { period: 'day' });
      assert.equal(result[n - 1].highlighted, false, mode); assert.match(result[n - 1].reason, /OHLC/);
      assert.equal(result.at(-1).highlighted, true, mode);
    }
    if (n === 1) continue;
    for (let j = 1; j < n; j++) {
      const result = indicators.candlePatternReferences(source.map((b, i) => i === j ? { ...b, adjacent: false } : b), mode, undefined, { period: 'day' });
      assert.equal(result[n - 1].highlighted, false, mode); assert.match(result[n - 1].reason, /中断/);
      assert.equal(result.at(-1).highlighted, true);
    }
    for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month']) {
      const bars = barsFor(samples[mode], period);
      const times = slotsFor(period), calendar = [];
      if (Number(period)) {
        bars[1].date = '2026-08-08'; // a broken intraday sequence, including 120-minute overnight boundary
      } else {
        const dates = period === 'month' ? ['2025-01-31', '2025-03-31', '2025-04-30', '2025-05-30', '2025-06-30']
          : period === 'week' ? ['2025-01-03', '2025-01-17', '2025-01-24', '2025-01-31', '2025-02-07']
            : ['2025-01-02', '2025-01-06', '2025-01-07', '2025-01-08', '2025-01-09'];
        bars.forEach((b, i) => b.date = dates[i]);
        calendar.push(dates[0], period === 'month' ? '2025-02-28' : period === 'week' ? '2025-01-10' : '2025-01-03', ...dates.slice(1));
      }
      assert.equal(indicators.candlePatternReferences(bars, mode, undefined, { period, times, calendar }).at(-1).highlighted, false, mode + '/' + period);
    }
  }
});

test('v4 normalization migrates defaults and validates all six finite percent ranges together', () => {
  const old = indicators.defaults(); delete old.candlePatternColor;
  const migrated = indicators.normalizeSettings(old);
  assert.equal(migrated.version, 4); assert.equal(migrated.colorMode, 'previousClose');
  assert.deepEqual(migrated.candlePatternColor, { longBodyPct: 60, smallBodyPct: 50, dojiBodyPct: 10, shortShadowPct: 10, longShadowPct: 60, closeExtremePct: 20 });
  for (const bad of [null, [], false, '60']) assert.throws(() => indicators.normalizeCandlePatternColor(bad), /K线形态/);
  for (const key of Object.keys(indicators.candlePatternDefaults())) for (const bad of [null, '10', NaN, Infinity, -Infinity, -1])
    assert.throws(() => indicators.normalizeCandlePatternColor({ [key]: bad }), /K线形态/, key + '/' + bad);
  for (const bad of [{ longBodyPct: 0 }, { longBodyPct: 101 }, { smallBodyPct: 0 }, { smallBodyPct: 100 }, { dojiBodyPct: 60 },
    { shortShadowPct: 50 }, { longShadowPct: 50 }, { longShadowPct: 101 }, { closeExtremePct: 50.01 }])
    assert.throws(() => indicators.normalizeSettings({ ...old, candlePatternColor: bad }), /K线形态/);
  assert.deepEqual(indicators.normalizeCandlePatternColor({ longBodyPct: 100, smallBodyPct: 99.99, dojiBodyPct: 0, shortShadowPct: 0, longShadowPct: 100, closeExtremePct: 50 }),
    { longBodyPct: 100, smallBodyPct: 99.99, dojiBodyPct: 0, shortShadowPct: 0, longShadowPct: 100, closeExtremePct: 50 });
  migrated.candlePatternColor.longBodyPct = 99; assert.equal(indicators.defaults().candlePatternColor.longBodyPct, 60);
});

test('strict midpoint and breakout prices retain sub-display precision; ratio tolerance does not relax price comparisons', () => {
  const epsilon = 1e-9;
  for (const [mode, flip] of [['piercingLine', false], ['darkCloudCover', true]]) {
    const rows = [[120, 121, 99, 100], [104, 111, 103, 110 + epsilon]];
    assert.equal(hit(mode, flip ? mirrored(rows) : rows), true);
    rows[1][3] = 110;
    assert.equal(hit(mode, flip ? mirrored(rows) : rows), false);
  }
  const rows = [[100, 121, 99, 120], [110, 120, 99, 115], [110, 116, 109, 111], [109, 110, 108, 109], [105, 122, 104, 121 + epsilon]];
  assert.equal(hit('risingThreeMethods', rows), true);
  rows.at(-1)[3] = 121;
  assert.equal(hit('risingThreeMethods', rows), false);
  const harami = [[120, 121, 99, 100], [100 - epsilon, 110, 99, 105]];
  assert.equal(hit('bullishHarami', harami), false);
});
