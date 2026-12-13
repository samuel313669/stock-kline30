const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const keys = Object.keys(indicators.volumePatterns);
const config = { ...indicators.volumePatternDefaults(), positionPeriod: 3, volumePeriod: 2, selected: keys };
const bar = (i, overrides = {}) => ({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
  time: '15:00', o: 150, h: 200, l: 100, c: 150, v: 100, ...overrides });
const rows = last => [bar(0), bar(1), bar(2, last)];
const refs = (bars, patch = {}, options = {}) => indicators.calculateMain(bars,
  { ...indicators.defaults(), colorMode: 'volumePattern', volumePatternColor: { ...config, ...patch } }, { period: 'day', ...options }).references;

test('12 registered patterns hit independently, reject the wrong volume and choose the selected priority', () => {
  const examples = {
    lowVolumeUp: { o: 109, c: 110, h: 111, l: 108, v: 200 },
    lowVolumeDown: { o: 111, c: 110, h: 112, l: 109, v: 200 },
    lowVolumeLowerShadow: { o: 114, c: 115, h: 116, l: 100, v: 200 },
    lowVolumeUpperShadow: { o: 106, c: 105, h: 125, l: 104, v: 200 },
    lowContractedDown: { o: 111, c: 110, h: 112, l: 109, v: 50 },
    lowVolumeStall: { o: 111, c: 110, h: 112, l: 109, v: 200 },
    highVolumeUp: { o: 189, c: 190, h: 191, l: 188, v: 200 },
    highVolumeDown: { o: 191, c: 190, h: 192, l: 189, v: 200 },
    highVolumeLowerShadow: { o: 194, c: 195, h: 196, l: 180, v: 200 },
    highVolumeUpperShadow: { o: 186, c: 185, h: 200, l: 184, v: 200 },
    highContractedUp: { o: 189, c: 190, h: 191, l: 188, v: 50 },
    highVolumeStall: { o: 189, c: 190, h: 191, l: 188, v: 200 }
  };
  assert.equal(keys.length, 12);
  for (const [key, example] of Object.entries(examples)) {
    const result = refs(rows(example), { selected: [key] }).at(-1);
    assert.equal(result.finalPattern, key);
    assert.equal(result.color, indicators.volumePatterns[key].color);
    assert.deepEqual(result.selectedMatches, [key]);
    assert.ok(result.matches.includes(key));
    assert.equal(result.averageVolume, 100);
    assert.equal(refs(rows({ ...example, v: 100 }), { selected: [key] }).at(-1).highlighted, false, key);
  }
  const overlap = rows(examples.highVolumeLowerShadow);
  assert.deepEqual(refs(overlap).at(-1).matches, ['highVolumeUp', 'highVolumeLowerShadow', 'highVolumeStall']);
  assert.equal(refs(overlap).at(-1).finalPattern, 'highVolumeLowerShadow');
  assert.equal(refs(overlap, { selected: ['highVolumeUp', 'highVolumeStall'] }).at(-1).finalPattern, 'highVolumeStall');
  assert.equal(refs(overlap, { selected: ['highVolumeUp'] }).at(-1).finalPattern, 'highVolumeUp');
  assert.equal(refs(overlap, { selected: [] }).at(-1).color, '#91a1b8');
});

test('inclusive position and volume thresholds use current high/low and only previous volumes', () => {
  for (const [key, close, direction] of [['lowVolumeUp', 120, 1], ['highVolumeUp', 180, -1]]) {
    const example = { o: close - 1, c: close, h: close + 1, l: close - 2, v: 200 };
    assert.equal(refs(rows(example), { selected: [key] }).at(-1).finalPattern, key);
    assert.equal(refs(rows({ ...example, c: close + direction * 1e-6 })).at(-1).matches.includes(key), false);
    assert.equal(refs(rows({ ...example, v: 200 - 1e-6 })).at(-1).matches.includes(key), false);
  }
  const result = refs(rows({ o: 110, c: 109, h: 111, l: 108, v: 500 })).at(-1);
  assert.equal(result.averageVolume, 100); assert.equal(result.volumeRatio, 5);
  assert.equal(refs(rows({ o: 111, c: 110, h: 112, l: 109, v: 50 })).at(-1).finalPattern, 'lowContractedDown');
  assert.equal(refs(rows({ o: 111, c: 110, h: 112, l: 109, v: 50.00001 })).at(-1).highlighted, false);
  const widened = refs(rows({ o: 119, c: 120, h: 300, l: 110, v: 200 })).at(-1);
  assert.equal(widened.rangeHigh, 300); assert.equal(widened.position, 10);
});

test('shadow boundaries, dojis, opposite-side strictness, flat candles and inclusive stall bands', () => {
  const exact = { o: 110, c: 112, h: 114, l: 106, v: 200 };
  let result = refs(rows(exact)).at(-1);
  assert.equal(result.finalPattern, 'lowVolumeLowerShadow');
  assert.equal(result.lowerShadowPct, 50); assert.equal(result.lowerShadowBodyRatio, 2);
  assert.equal(refs(rows({ ...exact, l: 106.00001 })).at(-1).matches.includes('lowVolumeLowerShadow'), false);
  result = refs(rows({ o: 110, c: 110, l: 100, h: 111, v: 200 })).at(-1);
  assert.equal(result.finalPattern, 'lowVolumeLowerShadow'); assert.equal(result.lowerShadowBodyRatio, null);
  assert.equal(result.matches.includes('lowVolumeUp'), false); assert.equal(result.matches.includes('lowVolumeDown'), false);
  result = refs(rows({ o: 110, c: 110, l: 100, h: 120, v: 200 })).at(-1);
  assert.equal(result.matches.some(key => key.includes('Shadow')), false);
  result = refs(rows({ o: 110, c: 110, l: 110, h: 110, v: 200 })).at(-1);
  assert.equal(result.finalPattern, 'lowVolumeStall'); assert.match(result.shadowReason, /无振幅/);
  const stallRows = close => [bar(0, { l: 80, h: 180 }), bar(1, { l: 80, h: 180 }), bar(2, { o: 100, c: close, l: 98, h: 101, v: 200 })];
  assert.ok(refs(stallRows(99)).at(-1).matches.includes('lowVolumeStall'));
  assert.equal(refs(stallRows(98.999999)).at(-1).matches.includes('lowVolumeStall'), false);
  const highRows = close => [bar(0, { l: 10, h: 110, o: 90, c: 90 }), bar(1, { l: 10, h: 110, o: 90, c: 90 }), bar(2, { o: 100, c: close, l: 99, h: 102, v: 200 })];
  assert.ok(refs(highRows(101)).at(-1).matches.includes('highVolumeStall'));
  assert.equal(refs(highRows(101.000001)).at(-1).matches.includes('highVolumeStall'), false);
  assert.ok(refs(highRows(100), { stallUpPct: 0 }).at(-1).matches.includes('highVolumeStall'));
});

test('invalid bars and incomplete cycles reset both histories; zero average and constant range explain gray', () => {
  for (const damage of [b => { b.v = null; }, b => { b.v = -1; }, b => { b.o = NaN; }, b => { b.h = b.c - 1; },
    b => { b.l = 0; }, b => { b.cycle = { missingCount: 1 }; }]) {
    const bars = Array.from({ length: 8 }, (_, i) => bar(i)); damage(bars[3]);
    const result = refs(bars);
    assert.match(result[3].reasons.join(), /无效|不完整/);
    assert.equal(result[5].position, null); assert.equal(result[5].averageVolume, null);
    assert.equal(result[6].position, 50); assert.equal(result[6].averageVolume, 100);
  }
  const zero = rows({ o: 110, c: 111, h: 112, l: 109, v: 200 }); zero[0].v = zero[1].v = 0;
  assert.match(refs(zero).at(-1).reasons.join(), /均量为零/); assert.equal(refs(zero).at(-1).highlighted, false);
  const constant = Array.from({ length: 3 }, (_, i) => bar(i, { o: 100, c: 100, h: 100, l: 100 }));
  assert.match(refs(constant).at(-1).reasons.join(), /高低价相同/);
  assert.match(refs(rows({}))[0].reasons.join(), /历史不足/);
});

test('every timeframe uses bar volume, resets at missing slots, duplicates and explicit gaps, and never reads future bars', () => {
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month', 'cycle']) {
    const n = Number(period), times = n ? [570, 780].flatMap(start => Array.from({ length: 120 / n }, (_, i) => start + (i + 1) * n))
      .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
    const bars = Array.from({ length: 10 }, (_, i) => bar(n ? Math.floor(i / times.length) : i,
      { time: times[i % times.length], v: (i + 1) * 100 }));
    const result = refs(bars, {}, { period, times });
    assert.equal(result[2].averageVolume, 150, period);
    assert.deepEqual(refs(bars.slice(0, 6), {}, { period, times }), result.slice(0, 6));
    const damaged = bars.map(b => ({ ...b })); damaged[2].adjacent = false;
    assert.equal(refs(damaged, {}, { period, times })[3].averageVolume, null);
    if (n) assert.equal(refs(bars.filter((_, i) => i !== 2), {}, { period, times })[2].position, null);
  }
  const bars = Array.from({ length: 6 }, (_, i) => bar(i)); bars[2].date = bars[1].date;
  assert.equal(refs(bars)[3].averageVolume, null);
  const cycles = Array.from({ length: 6 }, (_, i) => bar(0, { time: '10:' + String(i * 5).padStart(2, '0'), cycle: { missingCount: 0 } }));
  assert.equal(refs(cycles, {}, { period: 'cycle' })[2].averageVolume, 100);
  cycles[2].cycle.missingCount = 1;
  assert.equal(refs(cycles, {}, { period: 'cycle' })[4].averageVolume, null);
});

test('rolling extrema and sums match a brute-force oracle across window expiry and interruptions', () => {
  let seed = 139;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % 100;
  const bars = Array.from({ length: 7000 }, (_, i) => { const p = 101 + random(); return bar(i, { o: p, c: p + 1, l: p - random(), h: p + 1 + random(), v: random() }); });
  bars[800].adjacent = false; bars[1500].v = null;
  const result = refs(bars, { positionPeriod: 13, volumePeriod: 7 });
  let start = 0;
  bars.forEach((b, i) => {
    if (b.adjacent === false) start = i;
    if (b.v === null) { start = i + 1; return; }
    if (i - start >= 12) {
      const history = bars.slice(i - 12, i + 1), high = Math.max(...history.map(b => b.h)), low = Math.min(...history.map(b => b.l));
      assert.equal(result[i].position, (b.c - low) / (high - low) * 100);
    } else assert.equal(result[i].position, null);
    assert.equal(result[i].averageVolume, i - start >= 7 ? bars.slice(i - 7, i).reduce((sum, b) => sum + b.v, 0) / 7 : null);
  });
});

test('v4 defaults and partial migration are independent and all illegal parameters fail explicitly', () => {
  assert.equal(indicators.defaults().colorMode, 'previousClose');
  assert.equal(indicators.defaults().volumePatternColor.selected.length, 4);
  const legacy = indicators.defaults(); delete legacy.volumePatternColor;
  assert.deepEqual(indicators.normalizeSettings(legacy).volumePatternColor, indicators.volumePatternDefaults());
  assert.equal(indicators.normalizeSettings({ ...legacy, volumePatternColor: { selected: [] } }).volumePatternColor.selected.length, 0);
  assert.equal(indicators.colorModes.filter(mode => mode === 'volumePattern').length, 1);
  for (const value of [null, [], false, { selected: ['wrong'] }, { selected: null }, { positionPeriod: 1 }, { positionPeriod: 12001 },
    { volumePeriod: 0 }, { volumePeriod: 1.5 }, { lowThreshold: 80 }, { highThreshold: 101 }, { expansionRatio: 1 }, { contractionRatio: 0 },
    { contractionRatio: 1 }, { shadowBodyRatio: 0 }, { shadowRangePct: 0 }, { shadowRangePct: 101 }, { stallDownPct: -1 }, { stallUpPct: 101 }, { highThreshold: Infinity }]) {
    assert.throws(() => indicators.normalizeSettings({ ...legacy, volumePatternColor: value }), /量价形态/);
  }
  assert.equal(indicators.normalizeVolumePatternColor({ positionPeriod: 12000, volumePeriod: 12000, lowThreshold: 0, highThreshold: 100,
    shadowRangePct: 100, stallDownPct: 100, stallUpPct: 0 }).positionPeriod, 12000);
  const custom = indicators.defaults(); custom.volumePatternColor.selected.pop();
  assert.equal(indicators.defaults().volumePatternColor.selected.length, 4);
});

test('default warmup requires 60 current-period bars and global price sources never affect pattern data', () => {
  const bars = Array.from({ length: 61 }, (_, i) => bar(i));
  bars[59] = bar(59, { o: 110, c: 111, h: 112, l: 109, v: 200 });
  const settings = { ...indicators.defaults(), colorMode: 'volumePattern' };
  const result = indicators.calculateMain(bars, settings, { period: 'day' }).references;
  assert.equal(result[58].position, null);
  assert.equal(result[59].finalPattern, 'lowVolumeUp');
  assert.equal(result[59].averageVolume, 100);
  for (const source of ['open', 'high', 'low', 'close']) {
    const priceSources = { ...settings.priceSources, default: source };
    assert.deepEqual(indicators.calculateMain(bars, { ...settings, priceSources }, { period: 'day' }).references, result);
  }
  const maximum = refs(Array.from({ length: 12001 }, (_, i) => bar(i)), { positionPeriod: 12000, volumePeriod: 12000 });
  assert.equal(maximum[11998].position, null); assert.equal(maximum[11999].position, 50);
  assert.equal(maximum[11999].averageVolume, null); assert.equal(maximum[12000].averageVolume, 100);
});
