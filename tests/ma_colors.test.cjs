const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');

const bar = (c, i, o = c - 1) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, time: '15:00',
  o, c, h: Math.max(c, o) + 1, l: Math.min(c, o) - 1, v: 100 });
const references = (bars, colorMaPeriod = 3, options = {}) => indicators.calculateMain(bars,
  { ...indicators.defaults(), colorMode: 'aboveMa', colorMaPeriod }, { period: 'day', ...options }).references;

test('above-MA configuration defaults to 20, migrates old settings, persists v4 and rejects invalid periods', () => {
  const settings = indicators.defaults();
  assert.equal(settings.colorMaPeriod, 20);
  assert.equal(settings.colorMode, 'previousClose');
  delete settings.colorMaPeriod;
  assert.equal(indicators.normalizeSettings(settings).colorMaPeriod, 20);
  for (const colorMaPeriod of [1, 20, 12000]) {
    const stored = indicators.normalizeSettings({ ...settings, colorMode: 'aboveMa', colorMaPeriod });
    assert.equal(stored.version, 4);
    assert.deepEqual(indicators.normalizeSettings(JSON.parse(JSON.stringify(stored))), stored);
  }
  for (const colorMaPeriod of [0, -1, 1.5, 12001, NaN, Infinity, null, '20']) {
    assert.throws(() => indicators.normalizeSettings({ ...settings, colorMaPeriod }), /配色均线周期须为1—12000的整数/);
  }
});

test('above-MA uses closing SMA including the current candle, with strict comparison and flat candles gray', () => {
  const closes = [10, 10, 13, 12, 11, 13, 13];
  const bars = closes.map((c, i) => bar(c, i, i === 3 ? 13 : i === 5 ? 13 : c - 1));
  const result = references(bars);
  assert.deepEqual(result.map(ref => ref.maValue), [null, null, 11, 35 / 3, 12, 12, 37 / 3]);
  assert.deepEqual(result.map(ref => ref.highlighted), [false, false, true, true, false, false, true]);
  assert.equal(result[3].comparisonValue, 12);
  assert.equal(result[3].value, 13, 'a qualifying bearish candle keeps its own open/close color basis');
  assert.equal(references([bar(10, 0), bar(10, 1), bar(10, 2)])[2].highlighted, false);
  assert.ok(references(bars, 1).every(ref => !ref.highlighted), 'MA1 equals the current close');
  assert.deepEqual(references(bars.slice(0, 4)), result.slice(0, 4), 'future candles do not change earlier references');
});

test('the default needs 20 observations, invalid closes restart warmup, and invalid current OHLC cannot highlight', () => {
  const bars = Array.from({ length: 25 }, (_, i) => bar(10 + i, i));
  const result = references(bars, 20);
  assert.equal(result[18].maValue, null);
  assert.equal(result[19].maValue, 19.5);
  assert.equal(result[19].highlighted, true);
  bars[19].c = null;
  const damaged = references(bars, 3);
  assert.equal(damaged[19].maValue, null);
  assert.equal(damaged[21].highlighted, false);
  assert.equal(damaged[22].maValue, 31);
  for (const change of [b => { b.o = null; }, b => { b.h = b.c - 1; }, b => { b.l = b.o + 1; }]) {
    const current = bar(50, 24); change(current);
    const reference = references([...bars.slice(0, 4), current]).at(-1);
    assert.equal(reference.highlighted, false);
    assert.equal(reference.value, null);
  }
});

test('MA color periods count current-timeframe candles independently of main overlays and backgrounds on every period', () => {
  const bars = [10, 12, 14, 16].map((c, i) => bar(c, i));
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month', 'cycle']) {
    const settings = { ...indicators.defaults(), colorMode: 'aboveMa', colorMaPeriod: 3, overlays: [], showBackgroundBlocks: false,
      records: { ...indicators.defaults().records, enabled: false, types: [] } };
    const result = indicators.calculateMain(bars, settings, { period }).references;
    assert.deepEqual(result.map(ref => ref.maValue), [null, null, 12, 14], period);
    assert.deepEqual(result.map(ref => ref.highlighted), [false, false, true, true], period);
    settings.overlays = ['sma']; settings.dailyParameters.ma.periods = [100];
    assert.deepEqual(indicators.calculateMain(bars, settings, { period }).references, result);
  }
});
