const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../chart-indicators.js');

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
const candle = (c, v = 100) => ({ h: c, l: c, c, v });

test('MA and EMA use complete windows and restart after unavailable values', () => {
  assert.deepEqual(indicators.sma([10, 12, 8, 14, 16], 3), [null, null, 10, 34 / 3, 38 / 3]);
  assert.deepEqual(indicators.ema([10, 12, 8, 14, 16], 3), [null, null, 10, 12, 14]);
  for (const calculation of [indicators.sma, indicators.ema]) {
    assert.deepEqual(calculation([1, 2, 3, null, 5, 6, 7, 8], 3), [null, null, 2, null, null, null, 6, 7]);
    assert.deepEqual(calculation([1, 2], 3), [null, null]);
    assert.deepEqual(calculation([1, 2], 1), [1, 2]);
    assert.throws(() => calculation([1, 2], 0), /周期/);
  }
});

test('rolling regression projects to the current endpoint and BOLL uses population deviation', () => {
  const linear = Array.from({ length: 12 }, (_, i) => 2 + 3 * i);
  const regression = indicators.regression(linear, 5);
  assert.deepEqual(regression.slice(0, 4), Array(4).fill(null));
  regression.slice(4).forEach((value, i) => near(value, linear[i + 4]));
  near(indicators.regression([1, 2, 4], 3)[2], 23 / 6);
  assert.throws(() => indicators.regression([1, 2], 1), /周期/);
  const bands = indicators.boll([1, 2, 3], 3);
  near(bands.middle[2], 2);
  near(bands.upper[2], 2 + 2 * Math.sqrt(2 / 3));
  near(bands.lower[2], 2 - 2 * Math.sqrt(2 / 3));
});

test('MACD waits for both price EMAs and nine DIF values to seed DEA', () => {
  const result = indicators.macd(Array.from({ length: 70 }, (_, i) => i + 1));
  assert.equal(result.dif[24], null);
  near(result.dif[25], 7);
  assert.equal(result.dea[32], null);
  near(result.dea[33], 7);
  near(result.histogram[33], 0);
  const flat = indicators.macd(Array(70).fill(10));
  near(flat.dif[69], 0); near(flat.dea[69], 0); near(flat.histogram[69], 0);
});

test('WMA weights recent closes and ATR and BIAS retain their price and percentage units', () => {
  const weighted = indicators.wma([10, 20, 30, null, 4, 5, 6], 3);
  assert.deepEqual(weighted.slice(0, 2), [null, null]);
  near(weighted[2], 70 / 3); near(weighted[6], 16 / 3);
  assert.equal(weighted[3], null);
  near(indicators.bias([10, 20, 30], 3)[2], 50);
  assert.deepEqual(indicators.bias([0, 0, 0], 3), [null, null, null]);
  const bars = [{ h: 12, l: 10, c: 11, previousClose: 8 }, { h: 13, l: 10, c: 12 },
    { h: 15, l: 13, c: 14 }, { h: 20, l: 18, c: 19 }];
  const values = indicators.atr(bars, 3);
  assert.deepEqual(values.slice(0, 2), [null, null]);
  near(values[2], 10 / 3); near(values[3], 38 / 9);
  near(indicators.atr(Array.from({ length: 15 }, () => candle(10)))[14], 0);
  assert.throws(() => indicators.atr(bars, 0), /周期/);
});

test('oscillators handle known values, flat prices, and warm-up periods', () => {
  const bars = Array.from({ length: 20 }, () => ({ h: 12, l: 8, c: 11, v: 100 }));
  const kdj = indicators.kdj(bars);
  assert.equal(kdj.k[7], null);
  near(kdj.k[8], 175 / 3); near(kdj.d[8], 475 / 9); near(kdj.j[8], 625 / 9);
  const flat = Array.from({ length: 20 }, () => candle(10));
  near(indicators.kdj(flat).j[19], 50);
  near(indicators.rsi([1, 2, 1, 3, 2], 3)[3], 75);
  near(indicators.rsi([1, 2, 1, 3, 2], 3)[4], 600 / 11);
  near(indicators.rsi(Array(20).fill(10))[19], 50);
  near(indicators.rsi(Array.from({ length: 20 }, (_, i) => i))[19], 100);
  near(indicators.rsi(Array.from({ length: 20 }, (_, i) => 20 - i))[19], 0);
  near(indicators.cci([candle(1), candle(2), candle(3)], 3)[2], 100);
  near(indicators.cci(flat)[19], 0);
  assert.equal(indicators.williams(bars)[12], null);
  near(indicators.williams(bars)[13], -25);
  near(indicators.williams(flat)[19], -50);
  assert.deepEqual(indicators.obv([candle(10, 100), candle(11, 200), candle(9, 300), candle(9, 400)]), [0, 200, -100, -100]);
});

test('CCI keeps flat decimal windows at zero without suppressing small real price changes', () => {
  for (const price of [10.1, .1, 123.45]) {
    const values = indicators.cci(Array.from({ length: 24 }, () => candle(price)));
    assert.deepEqual(values.slice(0, 19), Array(19).fill(null));
    assert.deepEqual(values.slice(19), Array(5).fill(0));
  }
  near(indicators.cci([candle(10.1), candle(10.2), candle(10.3)], 3)[2], 100);
  const tinyChange = Array.from({ length: 20 }, (_, i) => candle(i === 19 ? 10.1 + 1e-10 : 10.1));
  near(indicators.cci(tinyChange)[19], 2000 / 3);
  const flatTypical = Array.from({ length: 20 }, () => ({ h: 10.3, l: 9.9, c: 10.1 }));
  assert.equal(indicators.cci(flatTypical)[19], 0);
});

test('all plotted values are causal and GMMA has six short and six long EMAs', () => {
  const history = Array.from({ length: 80 }, (_, i) => ({ ...candle(10 + Math.sin(i / 3), 100 + i),
    h: 12 + Math.sin(i / 3), l: 8 + Math.sin(i / 3), date: '2026-01-05', time: i ? '10:30' : '10:00', previousClose: 10 }));
  for (const subIndicator of Object.keys(indicators.subNames)) {
    const settings = { ...indicators.defaults(), overlays: Object.keys(indicators.overlayNames), subIndicator };
    const prefix = indicators.calculate(history.slice(0, 65), settings), full = indicators.calculate(history, settings);
    assert.equal(full.overlays.filter(line => line.key.startsWith('gmmaShort')).length, 6);
    assert.equal(full.overlays.filter(line => line.key.startsWith('gmmaLong')).length, 6);
    full.overlays.forEach((line, i) => assert.deepEqual(line.values.slice(0, 65), prefix.overlays[i].values));
    full.sub.lines.forEach((line, i) => assert.deepEqual(line.values.slice(0, 65), prefix.sub.lines[i].values));
    if (full.sub.histogram) assert.deepEqual(full.sub.histogram.slice(0, 65), prefix.sub.histogram);
  }
});

test('first-candle color modes retain yesterday for 10:00 and never replace a missing first candle', () => {
  const bars = [
    { date: '2026-01-05', time: '10:00', h: 12, l: 8, previousClose: 10 },
    { date: '2026-01-05', time: '10:30', h: 13, l: 9, previousClose: 10 },
    { date: '2026-01-06', time: '10:30', h: 15, l: 12, previousClose: 11 },
    { date: '2026-01-07', time: '10:00', h: 17, l: 13, previousClose: null },
    { date: '2026-01-07', time: '10:30', h: 20, l: 15, previousClose: null }
  ];
  assert.deepEqual(indicators.colorReferences(bars, 'firstHigh').map(row => row.value), [10, 12, null, null, 17]);
  assert.deepEqual(indicators.colorReferences(bars, 'firstLow').map(row => row.value), [10, 8, null, null, 13]);
  assert.deepEqual(indicators.colorReferences(bars, 'previousClose').map(row => row.value), [10, 10, 11, null, null]);
  assert.throws(() => indicators.colorReferences(bars, 'unknown'), /配色/);
});

const daySlots = ['10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00'];
function recordDay(i, high = 10, low = 8, volume = 100) {
  const date = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
  return daySlots.map(time => ({ date, time, h: high, l: low, c: (high + low) / 2, v: volume / 8 }));
}

test('daily backgrounds compare prior complete days strictly and retain independent periods and signals', () => {
  const bars = Array.from({ length: 60 }, (_, i) => recordDay(i, i ? 10 : 100, i ? 8 : 0, i ? 100 : 1000)).flat();
  bars.push(...recordDay(60, 11, 7, 90), ...recordDay(61, 101, -1, 1001), ...recordDay(62, 101, -1, 1001));
  const values = indicators.dailyRecords(bars);
  assert.equal(values.has(recordDay(4)[0].date), false);
  assert.deepEqual(values.get(recordDay(60)[0].date), { high: [5, 20], low: [5, 20], volumeLow: [5, 20, 60], volumeHigh: [] });
  assert.deepEqual(values.get(recordDay(61)[0].date), { high: [5, 20, 60], low: [5, 20, 60], volumeLow: [], volumeHigh: [5, 20, 60] });
  assert.equal(values.has(recordDay(62)[0].date), false, 'equal extrema and volumes are not new records');
  const settings = { enabled: true, periods: [20, 5, 5], types: ['volumeLow'] };
  assert.deepEqual(indicators.dailyRecords(bars, settings).get(recordDay(60)[0].date), { volumeLow: [5, 20] });
  assert.equal(indicators.dailyRecords(bars, { ...settings, enabled: false }).size, 0);
  assert.equal(indicators.dailyRecords(bars, { ...settings, periods: [] }).size, 0);
  assert.equal(indicators.dailyRecords(bars, { ...settings, types: [] }).size, 0);
  const legacy = indicators.defaults(); delete legacy.records;
  assert.deepEqual(indicators.normalizeSettings(legacy).records, indicators.defaults().records);
  assert.throws(() => indicators.normalizeSettings({ ...legacy, records: { ...settings, periods: [10] } }), /日背景/);
  assert.throws(() => indicators.normalizeSettings({ ...legacy, records: { ...settings, types: ['invented'] } }), /日背景/);
  assert.throws(() => indicators.normalizeSettings({ ...legacy, records: { ...settings, enabled: 'true' } }), /日背景/);
});

test('partial, duplicated or invalid daily bars invalidate lookbacks and daily backgrounds never anticipate unfinished days', () => {
  const history = Array.from({ length: 65 }, (_, i) => recordDay(i, 10 + i, 8 - i, 100 + i)).flat();
  const full = indicators.dailyRecords(history), partial = indicators.dailyRecords(history.slice(0, -1));
  assert.equal(partial.has(history.at(-1).date), false);
  for (const [date, signals] of partial) assert.deepEqual(signals, full.get(date));
  for (const invalidDay of [recordDay(10).slice(0, 7), recordDay(10).map((bar, i) => ({ ...bar, time: i === 7 ? '10:00' : bar.time })),
    recordDay(10).map((bar, i) => ({ ...bar, v: i ? bar.v : -1 }))]) {
    const damaged = [...history.slice(0, 80), ...invalidDay, ...history.slice(88)];
    const result = indicators.dailyRecords(damaged);
    assert.equal(result.has(recordDay(10)[0].date), false);
    assert.equal(result.has(recordDay(15)[0].date), false, 'incomplete prior day must not be skipped');
    assert.deepEqual(result.get(recordDay(16)[0].date).high, [5], 'five complete days allow five-day records again');
    assert.deepEqual(result.get(recordDay(30)[0].date).high, [5], '20-day lookback still includes the damaged day');
    assert.deepEqual(result.get(recordDay(31)[0].date).high, [5, 20]);
    assert.deepEqual(result.get(recordDay(64)[0].date).high, [5, 20], '60-day lookback remains unavailable');
  }
});
