const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const settings = (method, extra = {}) => ({ ...indicators.priceLevelDefaults(), lookback: 7, confirmation: 1, method, ...extra });
const candles = prices => prices.map((c, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, time: '15:00', o: c, h: c + 1, l: c - 1, c, v: 100 }));
const history = () => candles([10, 9, 7, 9, 11, 10, 9, 10, 13, 11, 10, 11, 12, 11, 10]);

test('methods migrate old preferences, validate parameters and keep defaults', () => {
  const legacy = settings('swing');
  for (const key of ['method', 'volumeMultiplier', 'profileBins']) delete legacy[key];
  assert.deepEqual(indicators.normalizePriceLevels(legacy), settings('swing'));
  for (const method of Object.keys(indicators.priceLevelMethods)) {
    const config = settings(method);
    assert.deepEqual(indicators.normalizeSettings({ ...indicators.defaults(), priceLevels: config }).priceLevels, config);
  }
  for (const extra of [{ method: 'unknown' }, { method: null }, { method: ['swing'] }, { volumeMultiplier: 0 }, { volumeMultiplier: 21 },
    { volumeMultiplier: NaN }, { volumeMultiplier: '2' }, { profileBins: 3 }, { profileBins: 121 }, { profileBins: 8.5 }]) {
    assert.throws(() => indicators.normalizePriceLevels(settings('swing', extra)), /价位线/);
  }
  assert.equal(indicators.normalizePriceLevels(settings('pivot', { confirmation: 50 })).lookback, 7);
  assert.throws(() => indicators.normalizePriceLevels(settings('volumeSwing', { confirmation: 4 })), /至少/);
});

test('volume swings filter confirmed pivots by the left-side average, including threshold equality', () => {
  const bars = history(); bars[2].v = 150; bars[4].v = 200;
  const at = indicators.createPriceLevelCalculator(bars), options = settings('volumeSwing', { lookback: 15 });
  assert.deepEqual(at(14, settings('swing', { lookback: 15 })).values, { support: 9, resistance: 12, bottom: 6, top: 14 });
  assert.deepEqual(at(14, options).values, { support: 6, resistance: 12, bottom: 6, top: 14 });
  assert.equal(at(14, { ...options, volumeMultiplier: 1.6 }).values.support, null);
  assert.equal(at(14, { ...options, volumeMultiplier: 2.1 }).values.resistance, null);
  bars[1].v = 0;
  assert.equal(indicators.createPriceLevelCalculator(bars)(14, options).values.support, null);
});

test('volume profile uses typical-price bins and selects local volume peaks on each side', () => {
  const bars = [1, 2, 3, 4, 5, 6, 5].map((c, i) => ({ o: c, h: i === 6 ? 9 : c, l: c, c, v: [1, 9, 1, 1, 10, 1, 1][i] }));
  const at = indicators.createPriceLevelCalculator(bars), options = settings('volumeProfile', { profileBins: 4 });
  assert.deepEqual(at(6, options).values, { support: 2, resistance: 6, bottom: 1, top: 9 });
  const changed = bars.map((bar, i) => ({ ...bar, v: i === 2 ? 30 : bar.v }));
  assert.deepEqual(indicators.createPriceLevelCalculator(changed)(6, options).values, { support: 4, resistance: null, bottom: 1, top: 9 });
  assert.notDeepEqual(at(6, { ...options, profileBins: 8 }).values, at(6, options).values);
  assert.deepEqual(at(6, options).values, { support: 2, resistance: 6, bottom: 1, top: 9 });
});

test('profile merges flat volume peaks, handles the top boundary and a zero price range', () => {
  const options = settings('volumeProfile', { profileBins: 4 });
  const bars = [1, 3, 5, 7, 9, 5, 5].map((c, i) => ({ o: c, h: c, l: c, c, v: i < 5 ? [1, 10, 10, 1, 1][i] : 0 }));
  assert.deepEqual(indicators.createPriceLevelCalculator(bars)(6, options).values, { support: 5, resistance: 5, bottom: 1, top: 9 });
  bars[4].v = 20;
  const peaks = indicators.createPriceLevelCalculator(bars)(6, options).values;
  assert.equal(peaks.support, null); assert.equal(peaks.resistance, 8);
  bars[6] = { o: 9, h: 9, l: 9, c: 9, v: 0 };
  assert.equal(indicators.createPriceLevelCalculator(bars)(6, options).values.support, 8);
  const flat = Array.from({ length: 7 }, () => ({ o: 10, h: 10, l: 10, c: 10, v: 100 }));
  assert.deepEqual(indicators.createPriceLevelCalculator(flat)(6, options).values, { support: 10, resistance: 10, bottom: 10, top: 10 });
});

test('traditional pivots use only the previous current-period bar and filter nonpositive levels', () => {
  const bars = candles([10, 10, 10, 10, 10, 10, 11]);
  bars[5] = { ...bars[5], h: 12, l: 8 };
  const options = settings('pivot');
  for (const [close, support, resistance] of [[11, 10, 12], [10, 10, 10], [15, 14, 16], [17, 16, null], [3, null, 4]]) {
    bars[6] = { ...bars[6], o: close, h: close + 1, l: close - 1, c: close };
    const result = indicators.createPriceLevelCalculator(bars)(6, options);
    assert.equal(result.values.support, support); assert.equal(result.values.resistance, resistance);
  }
  bars[5] = { ...bars[5], o: 1, h: 10, l: 1, c: 1 };
  bars[6] = { ...bars[6], o: 2, h: 3, l: 1, c: 2 };
  assert.equal(indicators.createPriceLevelCalculator(bars)(6, options).values.support, null);
});

test('volume errors leave only volume-based support and resistance unavailable and recover with a clean window', () => {
  for (const method of ['volumeSwing', 'volumeProfile']) {
    for (const volume of [undefined, null, NaN, -1, Infinity]) {
      const bars = history(); bars[2].v = volume;
      const at = indicators.createPriceLevelCalculator(bars), result = at(6, settings(method));
      assert.deepEqual(result.values, { support: null, resistance: null, bottom: 6, top: 12 });
      assert.equal(result.reason, null); assert.match(result.levelReasons.support, /成交量缺失或无效/);
      assert.equal(at(9, settings(method)).levelReasons.support, undefined);
      assert.notEqual(at(6, settings('swing')).values.support, null);
    }
    const zero = history().map(bar => ({ ...bar, v: 0 }));
    assert.match(indicators.createPriceLevelCalculator(zero)(6, settings(method)).levelReasons.resistance, /总成交量为零/);
  }
});

test('every method preserves historical results, adjustment scaling and cache isolation', () => {
  const bars = history().map((bar, i) => ({ ...bar, v: i % 3 ? 100 : 400 }));
  const at = indicators.createPriceLevelCalculator(bars);
  for (const method of Object.keys(indicators.priceLevelMethods)) {
    const options = settings(method);
    for (let i = 6; i < bars.length; i++) {
      assert.deepEqual(at(i, options), indicators.createPriceLevelCalculator(bars.slice(0, i + 1))(i, options));
      const scaled = bars.map(bar => ({ ...bar, o: bar.o * 2, h: bar.h * 2, l: bar.l * 2, c: bar.c * 2 }));
      const expected = Object.fromEntries(Object.entries(at(i, options).values).map(([key, value]) => [key, value === null ? null : value * 2]));
      assert.deepEqual(indicators.createPriceLevelCalculator(scaled)(i, options).values, expected);
      assert.deepEqual(at(i, { ...options, enabled: false, visible: { support: false } }).values, at(i, options).values);
    }
    const broken = bars.map((bar, i) => ({ ...bar, adjacent: i !== 4 }));
    assert.match(indicators.createPriceLevelCalculator(broken)(6, options).reason, /缺失时段/);
  }
});

test('colors use the selected method at the previous endpoint, including volume failure reasons', () => {
  const bars = history().map((bar, i) => ({ ...bar, v: i % 3 ? 100 : 400 }));
  for (const method of Object.keys(indicators.priceLevelMethods)) {
    const options = settings(method), at = indicators.createPriceLevelCalculator(bars);
    for (const mode of ['supportBreakdown', 'resistanceBreakout', 'bottomBreakdown', 'topBreakout']) {
      const spec = indicators.priceLevelColorModes[mode];
      const result = indicators.priceLevelColorReferences(bars, mode, options, { period: 'day' });
      for (let i = 7; i < bars.length; i++) {
        const value = at(i - 1, options).values[spec.level];
        assert.equal(result[i].value, value);
        assert.equal(result[i].highlighted, value !== null && (spec.direction === 'down' ? bars[i].c < value : bars[i].c > value));
        assert.deepEqual(result[i], indicators.priceLevelColorReferences(bars.slice(0, i + 1), mode, options, { period: 'day' })[i]);
      }
    }
  }
  bars[2].v = null;
  const options = settings('volumeProfile');
  const support = indicators.priceLevelColorReferences(bars, 'supportBreakdown', options, { period: 'day' })[7];
  assert.equal(support.highlighted, false); assert.match(support.reason, /成交量缺失/);
  assert.equal(indicators.priceLevelColorReferences(bars, 'bottomBreakdown', options, { period: 'day' })[7].reason, null);
});
