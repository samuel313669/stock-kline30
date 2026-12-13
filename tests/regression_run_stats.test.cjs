const test = require('node:test');
const assert = require('node:assert/strict');
const chart = require('../frontend/chart-indicators.js');

const candle = (c, o = c, date = '2026-01-05') => ({ date, time: '15:00', o, c, h: Math.max(c, o) + 1, l: Math.min(c, o) - 1 });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

test('regression runs count consecutive observations and trading dates with interval returns and full high/low ranges', () => {
  const bars = [candle(10), candle(12, 10), candle(14, 12, '2026-01-06'),
    candle(9, 14, '2026-01-07'), candle(8, 9, '2026-01-08')];
  const rows = chart.regressionRunStats(bars, [null, 10, 10, 10, 10]);
  assert.equal(rows[0], null);
  assert.equal(rows[2].direction, 1);
  assert.equal(rows[2].count, 2); assert.equal(rows[2].days, 2);
  assert.equal(rows[2].startIndex, 1); assert.equal(rows[2].endIndex, 2);
  near(rows[2].changePct, 40); near(rows[2].amplitudePct, 60);
  assert.equal(rows[4].direction, -1);
  assert.equal(rows[4].count, 2); assert.equal(rows[4].startIndex, 3);
  near(rows[4].changePct, -600 / 14); near(rows[4].amplitudePct, 800 / 14);
});

test('same-day minute bars count once per date and a weekend does not add trading days', () => {
  const bars = [candle(12, 11, '2026-01-09'), candle(13, 12, '2026-01-09'), candle(14, 13, '2026-01-12')];
  const rows = chart.regressionRunStats(bars, [10, 10, 10]);
  assert.deepEqual(rows.map(row => row.days), [1, 1, 2]);
  assert.equal(rows[2].count, 3);
});

test('equal, numerically equal, invalid OHLC and missing regression values break runs without fabricated metrics', () => {
  const invalid = { ...candle(12), h: 11 };
  const bars = [candle(12), candle(10), candle(12), invalid, candle(12), candle(12), candle(10 + 1e-13), candle(12)];
  const rows = chart.regressionRunStats(bars, [10, 10, 10, 10, null, 10, 10, 10]);
  assert.equal(rows[1].direction, 0); assert.equal(rows[1].count, 0);
  assert.equal(rows[1].changePct, null); assert.equal(rows[1].amplitudePct, null);
  assert.equal(rows[2].count, 1);
  assert.equal(rows[3], null); assert.equal(rows[4], null);
  assert.equal(rows[5].count, 1); assert.equal(rows[6].direction, 0); assert.equal(rows[7].count, 1);
  assert.equal(chart.regressionRunStats([candle(12)], [0])[0], null);
});

test('rolling regression statistics use only history available at each bar', () => {
  const bars = [10, 10, 10, 12, 15, 19, 24, 23, 21, 18].map(c => candle(c, c - 1));
  const calculate = input => chart.regressionRunStats(input, chart.regression(input.map(bar => bar.c), 3));
  const rows = calculate(bars);
  assert.equal(rows[6].count, 4); assert.equal(rows[6].direction, 1);
  assert.equal(rows[9].count, 3); assert.equal(rows[9].direction, -1);
  for (let size = 1; size <= bars.length; size++) assert.deepEqual(calculate(bars.slice(0, size)), rows.slice(0, size));
});
