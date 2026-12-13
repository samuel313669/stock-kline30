const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const parameters = require('../frontend/indicator-parameters.js');
const bar = (i, patch = {}) => ({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), time: '15:00',
  o: 150, h: 200, l: 100, c: 150, previousClose: 150, previousPeriodClose: 150, ...patch });
const refs = (bars, patch = {}, options = {}) => indicators.calculateMain(bars,
  { ...indicators.defaults(), colorMode: 'amplitudeVsChange', amplitudeChangeColor: { ...indicators.amplitudeChangeDefaults(), positionPeriod: 3, ...patch } },
  { period: 'day', ...options }).references;
const near = (actual, expected) => assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('rising, falling and flat returns compare unrounded amplitude to absolute change with tolerance', () => {
  for (const [close, baseline, amplitude, comparison] of [
    [120, 110, 20 / 110 * 100, 'greater'], [180, 190, 20 / 190 * 100, 'greater'],
    [120, 120, 20 / 120 * 100, 'greater'], [120, 100, 20, 'equal'], [180, 200, 10, 'equal'],
    [120, 90, 20 / 90 * 100, 'less'], [180, 210, 20 / 210 * 100, 'less'],
    [120, 100 - 1e-11, 20 / (100 - 1e-11) * 100, 'equal'],
    [120, 100.00001, 20 / 100.00001 * 100, 'greater']
  ]) {
    const bars = [bar(0), bar(1), bar(2, { o: close, c: close, h: close + 10, l: close - 10, previousClose: baseline })];
    const result = refs(bars).at(-1);
    near(result.amplitudePct, amplitude); near(result.changePct, (close - baseline) / baseline * 100);
    assert.equal(result.comparison, comparison);
    assert.equal(result.highlighted, comparison === 'greater');
    assert.equal(result.color, comparison !== 'greater' ? '#91a1b8' : close === 120 ? '#f16b73' : '#45c791');
  }
  const zero = refs([bar(0), bar(1), bar(2, { o: 120, h: 120, l: 120, c: 120, previousClose: 120 })]).at(-1);
  assert.equal(zero.comparison, 'equal'); assert.equal(zero.highlighted, false);
});

test('inclusive low/high boundaries, middle, independent selections and distinct N/L windows', () => {
  for (const [close, color, zone] of [[120, '#f16b73', 'low'], [180, '#45c791', 'high'], [120.00001, '#91a1b8', 'middle'], [179.99999, '#91a1b8', 'middle']]) {
    const bars = [bar(0), bar(1), bar(2, { o: close, c: close, h: close + 10, l: close - 10, previousClose: close })];
    const result = refs(bars).at(-1);
    assert.equal(result.color, color); assert.equal(result.positionZone, zone);
    assert.equal(refs(bars, { selected: [] }).at(-1).color, '#91a1b8');
    if (zone !== 'middle') {
      assert.equal(refs(bars, { selected: [zone] }).at(-1).color, color);
      assert.match(refs(bars, { selected: [zone === 'low' ? 'high' : 'low'] }).at(-1).outcome, /未勾选/);
    }
  }
  const bars = Array.from({ length: 5 }, (_, i) => bar(i, { h: 160 + i, l: 140 - i, c: 150 + i, previousClose: 147 + i }));
  const result = refs(bars, { periods: { day: 2 }, positionPeriod: 4 });
  assert.equal(result[0].changePct, null); assert.equal(result[2].position, null);
  near(result[3].changePct, (153 - 149) / 149 * 100); near(result[3].amplitudePct, (163 - 137) / 149 * 100);
  near(result[3].position, (153 - 137) / (163 - 137) * 100);
  assert.equal(result[3].start, bars[2].date + ' 15:00');
  const longerN = refs(bars, { periods: { day: 5 }, positionPeriod: 2 });
  assert.equal(longerN[3].changePct, null); assert.ok(Number.isFinite(longerN[3].position));
  near(longerN[4].amplitudePct, (164 - 136) / 147 * 100);
});

test('all timeframes share baseline rules, include current bars and keep historical results causal', () => {
  for (const period of Object.keys(parameters.periodNames)) {
    const n = Number(period), times = n ? [570, 780].flatMap(start => Array.from({ length: 120 / n }, (_, i) => start + (i + 1) * n))
      .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
    const bars = Array.from({ length: Math.max(15, times.length + 2) }, (_, i) => bar(n ? Math.floor(i / times.length) : i,
      { time: times[i % times.length], c: 145 + i, previousClose: 130 + i, previousPeriodClose: 120 + i }));
    const result = refs(bars, { periods: { [period]: 2 } }, { period, times });
    for (let i = 1; i < bars.length; i++) {
      const first = bars[i - 1];
      const baseline = ['week', 'month', 'cycle'].includes(period) ? first.previousPeriodClose
        : period === 'day' || first.time === times[0] ? first.previousClose : bars[i - 2].c;
      near(result[i].changePct, (bars[i].c - baseline) / baseline * 100);
      near(result[i].amplitudePct, 100 / baseline * 100);
    }
    assert.deepEqual(refs(bars.slice(0, 8), { periods: { [period]: 2 } }, { period, times }), result.slice(0, 8));
    const single = refs(bars, {}, { period, times });
    if (n) {
      near(single[times.length].baseline, bars[times.length].previousClose);
      near(single[1].baseline, bars[0].c);
      const missingFirst = bars.slice(1);
      assert.equal(refs(missingFirst, {}, { period, times })[0].changePct, null);
      const gap = bars.filter((_, i) => i !== 2);
      const damaged = refs(gap, {}, { period, times });
      assert.equal(damaged[2].position, null); assert.match(damaged[2].outcome, /不连续|中断/);
    }
  }
});

test('invalid prices, missing baseline, incomplete segments, missing calendar days and constant ranges explain gray', () => {
  for (const damage of [b => { b.o = null; }, b => { b.c = NaN; }, b => { b.l = 0; }, b => { b.h = b.c - 1; },
    b => { b.cycle = { missingCount: 1 }; }, b => { b.cycle = { start: 'a', actualStart: 'b' }; }, b => { b.cycle = { end: 'a', actualEnd: 'b' }; }]) {
    const bars = Array.from({ length: 8 }, (_, i) => bar(i)); damage(bars[3]);
    const result = refs(bars);
    assert.equal(result[3].color, '#91a1b8'); assert.match(result[3].outcome, /无效|不完整|缺失/);
    assert.equal(result[5].position, null); assert.equal(result[6].position, 50);
  }
  const bars = Array.from({ length: 7 }, (_, i) => bar(i));
  for (const baseline of [null, 0, Infinity, -10]) {
    bars[3].previousClose = baseline;
    const result = refs(bars, { periods: { day: 2 } });
    assert.equal(result[4].changePct, null); assert.match(result[4].outcome, /前收基准/);
  }
  const interrupted = bars.map(b => ({ ...b })); interrupted[3].adjacent = false;
  assert.equal(refs(interrupted)[4].position, null); assert.equal(refs(interrupted)[5].position, 50);
  const cycles = bars.map(b => ({ ...b })); cycles[1].cycle = { missingCount: 1 };
  const cycleResults = refs(cycles, { periods: { cycle: 3 }, positionPeriod: 2 }, { period: 'cycle' });
  assert.equal(cycleResults[4].changePct, null); assert.match(cycleResults[4].outcome, /前序行情中断/);
  assert.equal(cycleResults[5].changePct, 0);
  const duplicate = bars.map(b => ({ ...b })); duplicate[3].date = duplicate[2].date;
  assert.equal(refs(duplicate)[4].position, null);
  const calendar = bars.map(b => b.date);
  const missing = refs(bars.filter((_, i) => i !== 3), {}, { calendar });
  assert.equal(missing[4].position, null); assert.match(missing[3].outcome, /缺失交易日/);
  const constant = Array.from({ length: 4 }, (_, i) => bar(i, { o: 100, c: 100, h: 100, l: 100 }));
  assert.match(refs(constant)[3].outcome, /高低价相同/);
  for (const [period, calendar] of [['week', ['2026-01-02', '2026-01-09', '2026-01-16', '2026-01-23']],
    ['month', ['2026-01-30', '2026-02-27', '2026-03-31', '2026-04-30']]]) {
    const rows = calendar.map((date, i) => bar(i, { date }));
    const result = refs(rows.filter((_, i) => i !== 1), { periods: { [period]: 2 }, positionPeriod: 2 }, { period, calendar });
    assert.match(result[1].outcome, /缺失交易日/);
    assert.equal(result[2].position, 50); assert.equal(result[2].changePct, null);
    assert.match(result[2].outcome, /前序行情中断/);
  }
  // A missing volume/amount is immaterial to this price-only mode.
  assert.equal(refs(bars.map(b => ({ ...b, v: null, amount: null })))[2].position, 50);
});

test('rolling windows match a direct oracle across expiry, interruptions and maximum supported periods', () => {
  let seed = 113;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % 100;
  const bars = Array.from({ length: 7000 }, (_, i) => { const c = 101 + random(); return bar(i, { o: c, c, h: c + random(), l: c - random() }); });
  bars[210].adjacent = false; bars[510].h = null;
  const result = refs(bars, { periods: { day: 7 }, positionPeriod: 13 });
  let start = 0;
  bars.forEach((b, i) => {
    if (b.adjacent === false) start = i;
    if (b.h === null) { start = i + 1; return; }
    for (const [n, field] of [[7, 'amplitudePct'], [13, 'position']]) {
      if (i - start + 1 < n) { assert.equal(result[i][field], null); continue; }
      const window = bars.slice(i - n + 1, i + 1), h = Math.max(...window.map(b => b.h)), l = Math.min(...window.map(b => b.l));
      near(result[i][field], field === 'position' ? (b.c - l) / (h - l) * 100 : (h - l) / 150 * 100);
    }
  });
  const maximum = refs(Array.from({ length: 12001 }, (_, i) => bar(i)), { periods: { day: 12000 }, positionPeriod: 12000 });
  assert.equal(maximum[11998].position, null); assert.equal(maximum[11998].amplitudePct, null);
  assert.equal(maximum[11999].position, 50); near(maximum[11999].amplitudePct, 100 / 150 * 100);
});

test('v4 migration, registration, independent defaults and strict configuration validation', () => {
  const old = indicators.defaults(); delete old.amplitudeChangeColor;
  assert.equal(old.version, 4); assert.equal(old.colorMode, 'previousClose');
  assert.deepEqual(indicators.normalizeSettings(old).amplitudeChangeColor, indicators.amplitudeChangeDefaults());
  assert.equal(indicators.colorModes.filter(mode => mode === 'amplitudeVsChange').length, 1);
  assert.deepEqual(indicators.normalizeAmplitudeChangeColor({ selected: [] }).selected, []);
  for (const value of [null, [], false, { selected: null }, { selected: ['wrong'] }, { periods: null }, { periods: { day: 0 } },
    { periods: { '10': 2 } }, { periods: { day: 12001 } }, { periods: { day: 1.5 } }, { positionPeriod: 1 }, { positionPeriod: 12001 },
    { lowThreshold: 80 }, { lowThreshold: -1 }, { highThreshold: 101 }, { highThreshold: Infinity }]) {
    assert.throws(() => indicators.normalizeSettings({ ...old, amplitudeChangeColor: value }), /振幅大于涨幅/);
  }
  assert.equal(indicators.normalizeAmplitudeChangeColor({ periods: { day: 12000 }, positionPeriod: 12000, lowThreshold: 0, highThreshold: 100 }).positionPeriod, 12000);
  const defaults = indicators.defaults(); defaults.amplitudeChangeColor.selected.pop(); defaults.amplitudeChangeColor.periods.day = 7;
  assert.deepEqual(indicators.defaults().amplitudeChangeColor, indicators.amplitudeChangeDefaults());
  const bars = Array.from({ length: 61 }, (_, i) => bar(i, { c: 110, o: 110 }));
  const settings = { ...indicators.defaults(), colorMode: 'amplitudeVsChange' };
  const expected = indicators.calculateMain(bars, settings, { period: 'day' }).references;
  assert.equal(expected[58].position, null); assert.equal(expected[59].color, '#f16b73');
  for (const source of ['open', 'high', 'low', 'close']) {
    assert.deepEqual(indicators.calculateMain(bars, { ...settings, priceSources: { ...settings.priceSources, default: source },
      changeAmplitudePeriods: { day: 20 }, changeAmplitudeFilter: { change: 100, amplitude: 100 }, volumePatternColor: { ...settings.volumePatternColor, positionPeriod: 2 } },
    { period: 'day' }).references, expected);
  }
});
