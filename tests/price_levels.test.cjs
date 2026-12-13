const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const settings = (lookback = 7, confirmation = 1) => ({ ...indicators.priceLevelDefaults(), lookback, confirmation });
const candles = values => values.map(c => ({ o: c, h: c + 1, l: c - 1, c }));
const blank = { support: null, resistance: null, bottom: null, top: null };

test('price levels default, migrate, validate and preserve independent visibility', () => {
  const defaults = indicators.priceLevelDefaults(), legacy = indicators.defaults();
  assert.deepEqual(legacy.priceLevels, defaults);
  delete legacy.priceLevels;
  assert.deepEqual(indicators.normalizeSettings(legacy).priceLevels, defaults);
  const custom = { ...settings(101, 50), enabled: false, visible: { ...defaults.visible, support: false, top: false } };
  assert.deepEqual(indicators.normalizeSettings({ ...legacy, priceLevels: custom }).priceLevels, custom);
  assert.deepEqual(indicators.normalizePriceLevels({}), defaults);
  assert.equal(indicators.normalizePriceLevels(settings(12000, 50)).lookback, 12000);
  for (const value of [null, [], false, { enabled: 1 }, { visible: null }, { visible: { support: 'true' } },
    { visible: { unknown: true } }, settings(6), settings(12001), settings(7.5), settings(NaN), settings(7, 0), settings(120, 51), settings(7, 4)]) {
    assert.throws(() => indicators.normalizePriceLevels(value), /价位线/);
  }
});

test('support and resistance select nearest price rather than newest pivot, with inclusive close comparisons', () => {
  const bars = candles([10, 9, 7, 9, 11, 10, 9, 10, 13, 11, 10, 11, 12, 11, 10]);
  const result = indicators.createPriceLevelCalculator(bars)(14, settings(15));
  assert.equal(result.reason, null);
  assert.deepEqual(result.values, { support: 9, resistance: 12, bottom: 6, top: 14 });
  const equalLow = bars.map((bar, i) => i === 14 ? { ...bar, c: 9 } : bar);
  assert.equal(indicators.createPriceLevelCalculator(equalLow)(14, settings(15)).values.support, 9);
  const equalHigh = bars.map((bar, i) => i === 14 ? { ...bar, o: 12, c: 12, h: 13 } : bar);
  assert.equal(indicators.createPriceLevelCalculator(equalHigh)(14, settings(15)).values.resistance, 12);
  for (const [close, key] of [[2, 'support'], [20, 'resistance']]) {
    const breakout = [...bars.slice(0, -1), ...candles([close])];
    assert.equal(indicators.createPriceLevelCalculator(breakout)(14, settings(15)).values[key], null);
  }
});

test('plateaus and monotone prices have no strict pivots; extrema still include current bar', () => {
  for (const prices of [Array(7).fill(10), [5, 6, 7, 8, 9, 10, 11]]) {
    const result = indicators.createPriceLevelCalculator(candles(prices))(6, settings());
    assert.deepEqual(result.values, { support: null, resistance: null, bottom: Math.min(...prices) - 1, top: Math.max(...prices) + 1 });
  }
  const bars = candles([11, 11, 3, 11, 11, 11, 11, 11, 11]);
  assert.deepEqual(indicators.createPriceLevelCalculator(bars)(8, settings()).values,
    { support: null, resistance: null, bottom: 2, top: 12 }); // Pivot's left neighbour is outside the window.
});

test('right confirmation is delayed and adding future bars cannot change any historical result', () => {
  const lows = [9, 9, 9, 9, 8, 7, 6, 1, 6, 7, 8, 0.5, 3, 4, 5];
  const bars = lows.map(l => ({ o: 10, c: 10, h: 20, l }));
  const at = indicators.createPriceLevelCalculator(bars), options = settings(7, 3);
  assert.equal(at(9, options).values.support, null);
  assert.equal(at(10, options).values.support, 1);
  for (let i = 0; i < bars.length; i++) {
    assert.deepEqual(at(i, options), indicators.createPriceLevelCalculator(bars.slice(0, i + 1))(i, options));
  }
});

test('insufficient and invalid data leave all prices blank, recovering only once the window is clean', () => {
  const bars = candles(Array(130).fill(10));
  assert.match(indicators.createPriceLevelCalculator(bars)(118).reason, /历史不足120根/);
  assert.equal(indicators.createPriceLevelCalculator(bars)(119).reason, null);
  for (const bad of [null, { ...bars[0], c: NaN }, { ...bars[0], l: 12 }, { ...bars[0], o: 0 }, { ...bars[0], cycle: { missingCount: 1 } }]) {
    const damaged = bars.map((bar, i) => i === 2 ? bad : bar), at = indicators.createPriceLevelCalculator(damaged);
    assert.deepEqual(at(6, settings()).values, blank);
    assert.match(at(6, settings()).reason, /无效行情/);
    assert.equal(at(9, settings()).reason, null);
  }
  const discontinuous = bars.map((bar, i) => ({ ...bar, adjacent: i !== 3 }));
  const at = indicators.createPriceLevelCalculator(discontinuous);
  assert.match(at(8, settings()).reason, /缺失时段/);
  assert.equal(at(9, settings()).reason, null); // A gap before the left edge is irrelevant.
  assert.match(at(-1, settings()).reason, /无可见K线/);
});

test('minute gaps, known missing trading days and incomplete cycles are rejected without discarding hidden history', () => {
  const times = ['10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00'];
  const minute = candles(Array(16).fill(10)).map((bar, i) => ({ ...bar, date: `2026-01-0${5 + Math.floor(i / 8)}`, time: times[i % 8] }));
  assert.equal(indicators.createPriceLevelCalculator(minute, { times, period: '30' })(15, settings()).reason, null);
  const missing = minute.filter((_, i) => i !== 12);
  assert.match(indicators.createPriceLevelCalculator(missing, { times, period: '30' })(14, settings()).reason, /缺失时段/);
  const calendar = Array.from({ length: 9 }, (_, i) => `2026-01-${String(5 + i).padStart(2, '0')}`);
  const daily = candles(Array(8).fill(10)).map((bar, i) => ({ ...bar, date: calendar[i < 3 ? i : i + 1], time: '15:00' }));
  assert.match(indicators.createPriceLevelCalculator(daily, { calendar })(6, settings()).reason, /缺失时段/);
  const cycle = minute.map((bar, i) => ({ ...bar, cycle: { missingCount: i === 10 ? 1 : 0 } }));
  assert.match(indicators.createPriceLevelCalculator(cycle, { times, period: 'cycle' })(15, settings()).reason, /无效行情/);
});

test('cached rolling extrema and pivots match a direct trailing-window calculation across parameter changes', () => {
  let seed = 23;
  const bars = candles(Array.from({ length: 220 }, () => { seed = seed * 16807 % 2147483647; return 10 + seed % 20; }));
  const at = indicators.createPriceLevelCalculator(bars);
  for (const [lookback, confirmation] of [[7, 1], [11, 3], [25, 4], [120, 3], [101, 50], [15, 2], [7, 1]]) {
    const options = settings(lookback, confirmation);
    for (let end = lookback - 1; end < bars.length; end++) {
      const start = end - lookback + 1, window = bars.slice(start, end + 1), close = bars[end].c;
      const expected = { ...blank, bottom: Math.min(...window.map(bar => bar.l)), top: Math.max(...window.map(bar => bar.h)) };
      for (let i = start + confirmation; i <= end - confirmation; i++) {
        const neighbours = bars.slice(i - confirmation, i).concat(bars.slice(i + 1, i + confirmation + 1));
        if (neighbours.every(bar => bars[i].l < bar.l) && bars[i].l <= close) expected.support = Math.max(expected.support ?? -Infinity, bars[i].l);
        if (neighbours.every(bar => bars[i].h > bar.h) && bars[i].h >= close) expected.resistance = Math.min(expected.resistance ?? Infinity, bars[i].h);
      }
      assert.deepEqual(at(end, options).values, expected);
    }
  }
});
