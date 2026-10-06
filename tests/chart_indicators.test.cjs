const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../chart-indicators.js');
const parameters = require('../indicator-parameters.js');
const legacySettings = () => ({ overlays: [], periods: [5, 10, 20, 60], regressionPeriod: 20, subIndicator: 'volume', colorMode: 'previousClose' });

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
const candle = (c, v = 100) => ({ h: c, l: c, c, v });

test('range return columns compare closes 5, 9, 20 and 30 days earlier with independent warmup and signed percentages', () => {
  const closes = Array.from({ length: 36 }, (_, i) => 10 + i);
  closes[24] = 10;
  closes[25] = closes[20];
  const sub = indicators.calculate(closes.map(c => candle(c)), { ...indicators.defaults(), subIndicator: 'rangeReturn' }, { period: 'day' }).sub;
  assert.equal(sub.name, '区间涨幅 (5/9/20/30)');
  assert.deepEqual(sub.lines, []);
  assert.deepEqual(sub.references, [0]);
  assert.deepEqual(sub.histograms.map(series => series.label), ['5日涨幅', '9日涨幅', '20日涨幅', '30日涨幅']);
  assert.deepEqual(sub.histograms.map(series => series.color), ['#f5f5f5', '#ffd000', '#da48d6', '#23dc87']);
  for (const series of sub.histograms) {
    const n = series.period;
    assert.deepEqual(series.values.slice(0, n), Array(n).fill(null));
    near(series.values[n], n * 10);
    if (n <= 24) {
      near(series.values[24], (10 / closes[24 - n] - 1) * 100);
      assert.ok(series.values[24] < 0);
    }
  }
  assert.equal(sub.histograms[0].values[25], 0);
});

test('range return windows stay empty after missing prices and never invent a zero-denominator return', () => {
  const settings = { ...indicators.defaults(), subIndicator: 'rangeReturn' };
  settings.dailyParameters.rangeReturn.periods = [1, 2, 3];
  const values = [10, 20, null, 30, 40, 50, 60, 0, 10];
  const { histograms } = indicators.calculate(values.map(c => candle(c)), settings, { period: 'day' }).sub;
  assert.deepEqual(histograms[0].values.slice(2, 4), [null, null]);
  assert.deepEqual(histograms[1].values.slice(2, 5), [null, null, null]);
  assert.deepEqual(histograms[2].values.slice(2, 6), [null, null, null, null]);
  near(histograms[2].values[6], 100);
  assert.equal(histograms[0].values[8], null);
  assert.ok(histograms.every(series => series.values.every(value => value === null || Number.isFinite(value))));
});

test('daily return uses the exact yesterday close at every timeframe without warmup or fabricated baselines', () => {
  const bars = [
    { c: 11, previousClose: 10 }, { c: 9, previousClose: 10 }, { c: 10, previousClose: 10 },
    { c: 20, previousClose: 16 }, { c: 8, previousClose: null, previousPeriodClose: 4 },
    { c: 8, previousClose: 0 }, { c: 8, previousClose: -2 }, { c: null, previousClose: 8 },
    { c: 0, previousClose: 8 }, { c: Infinity, previousClose: 8 }
  ].map(bar => ({ h: bar.c, l: bar.c, v: 100, ...bar }));
  const expected = [10, -10, 0, 25, null, null, null, null, null, null];
  for (const period of Object.keys(parameters.ratios)) {
    const data = indicators.calculate(bars, { ...indicators.defaults(), subIndicator: 'rangeReturn' }, { period });
    const daily = data.sub.dailyHistogram;
    assert.equal(daily.label, ['week', 'month'].includes(period) ? '期末日涨跌' : '当日涨跌');
    daily.values.forEach((value, i) => expected[i] === null ? assert.equal(value, null) : near(value, expected[i]));
    const prefix = indicators.calculate(bars.slice(0, 4), { ...indicators.defaults(), subIndicator: 'rangeReturn' }, { period });
    assert.deepEqual(daily.values.slice(0, 4), prefix.sub.dailyHistogram.values);
  }
});

test('volume and OBV averages use observed values, include the current candle and warm up again after invalid data', () => {
  const bars = [candle(10, 10), candle(11, 20), candle(12, 30), candle(13, 40)];
  const settings = indicators.defaults();
  settings.dailyParameters.volume.periods = [2, 3]; settings.dailyParameters.obv.signal = 2;
  const volume = indicators.calculate(bars, settings, { period: 'day' }).sub;
  assert.deepEqual(volume.lines[0].values, [null, 15, 25, 35]);
  assert.deepEqual(volume.lines[1].values, [null, null, 20, 30]);
  near(volume.states[3].metrics[0].value, 40 / 35);
  assert.deepEqual(volume.lines.map(line => line.color), ['#f5f5f5', '#ffd000']);
  const obv = indicators.calculate(bars, { ...settings, subIndicator: 'obv' }, { period: 'day' }).sub;
  assert.deepEqual(obv.lines[0].values, [0, 20, 50, 90]);
  assert.deepEqual(obv.lines[1].values, [null, 10, 35, 70]);
  const broken = [...bars.slice(0, 2), candle(12, null), ...bars.slice(2)];
  assert.deepEqual(indicators.calculate(broken, settings, { period: 'day' }).sub.lines[0].values, [null, 15, null, null, 35]);
  const zeros = indicators.calculate([candle(10, 0), candle(10, 0)], settings, { period: 'day' }).sub;
  assert.equal(zeros.states[1].metrics[0].value, null); assert.deepEqual(zeros.states[1].labels, []);
});

test('state events handle equality, missing values and missing observed time slots without looking across gaps', () => {
  const bars = Array.from({ length: 8 }, (_, i) => ({ c: 10, v: 100 }));
  const sub = { id: 'macd', lines: [{ label: 'DIF', values: [-1, 0, 0, 1, null, -1, 1, -1] },
    { label: 'DEA', values: Array(8).fill(0) }], histogram: [-2, 0, 0, 2, null, -2, 2, -2] };
  const states = indicators.subStates(sub, bars);
  assert.ok(states[1].labels.every(label => !label.includes('穿')));
  assert.ok(states[2].labels.every(label => !label.includes('穿')));
  assert.ok(states[3].labels.includes('DIF上穿DEA')); assert.ok(states[3].labels.includes('MACD柱转正'));
  assert.ok(states[5].labels.every(label => !label.includes('穿') && !label.includes('转负')));
  assert.ok(states[6].labels.includes('DIF上穿DEA')); assert.ok(states[7].labels.includes('DIF下穿DEA'));
  const gap = indicators.subStates({ ...sub, lines: sub.lines.map(line => ({ ...line, values: line.values.slice(5, 7) })), histogram: [-2, 2] },
    [{ date: '2026-01-05', time: '10:00' }, { date: '2026-01-05', time: '11:00' }]);
  assert.ok(gap[1].labels.every(label => !label.includes('穿') && !label.includes('转正') && !label.includes('扩大')));
  assert.deepEqual(indicators.subStates(sub, bars.slice(0, 6)), states.slice(0, 6));
});

test('threshold states include boundaries and ATR percentages never divide by invalid closes', () => {
  const bars = Array(6).fill({ c: 10, v: 100 });
  const rsi = indicators.subStates({ id: 'rsi', lines: [{ label: 'RSI6', values: [29, 30, 31, 69, 70, 71] }] }, bars);
  assert.deepEqual(rsi.map(state => state.labels[0]), ['RSI6：超卖区', 'RSI6：超卖区', 'RSI6：中间区', 'RSI6：中间区', 'RSI6：超买区', 'RSI6：超买区']);
  const wr = indicators.subStates({ id: 'wr', lines: [{ label: 'W&R6', values: [-80, -50, -20] }] }, bars.slice(0, 3));
  assert.deepEqual(wr.map(state => state.labels[0]), ['W&R6：超卖区', 'W&R6：中间区', 'W&R6：超买区']);
  const atr = indicators.subStates({ id: 'atr', lines: [{ label: 'ATR14', values: [1, 2, 1, 1] }] },
    [{ c: 10 }, { c: 20 }, { c: 0 }, { c: null }]);
  assert.deepEqual(atr.map(state => state.metrics[0].value), [10, 10, null, null]);
  assert.deepEqual(atr.map(state => state.labels), [[], ['ATR扩大'], ['ATR缩小'], ['ATR持平']]);
  const direction = indicators.subStates({ id: 'bias', lines: [{ values: [1, 1, 0, null] }, { values: [2, -1, 0, 1] }] }, bars.slice(0, 4));
  assert.deepEqual(direction.map(state => state.labels), [['有效周期同正'], ['有效周期分化'], ['有效周期均为零'], []]);
});

test('VWMA weights actual volume, warms up and restarts after invalid data', () => {
  const bars = [candle(10, 1), candle(20, 3), candle(50, 0), candle(30, 2)];
  assert.deepEqual(indicators.vwma(bars, 2), [null, 17.5, 20, 30]);
  assert.deepEqual(indicators.vwma([candle(10, 0), candle(20, 0)], 2), [null, null]);
  for (const bad of [candle(null, 1), candle(12, -1), candle(12, null)]) {
    const values = indicators.vwma([candle(10), candle(20), bad, candle(30), candle(40)], 2);
    assert.deepEqual(values, [null, 15, null, null, 35]);
  }
  const settings = { ...legacySettings(), overlays: ['sma', 'vwma'], periods: [2], vwmaPeriods: [3] };
  assert.deepEqual(indicators.calculate(bars, settings, { period: 'day' }).overlays.map(line => line.label), ['MA2', 'VWMA3']);
  const full = indicators.vwma(bars, 2);
  assert.deepEqual(full.slice(0, 3), indicators.vwma(bars.slice(0, 3), 2));
});

test('cost settings migrate independently and reject invalid VWMA periods and chip lines', () => {
  const legacy = legacySettings();
  const migrated = indicators.normalizeSettings(legacy);
  assert.deepEqual(migrated.dailyParameters.vwma.periods, [5, 20, 60]);
  assert.deepEqual(migrated.chipLines, ['cost5', 'cost50', 'cost95', 'average']);
  assert.deepEqual(indicators.normalizeSettings({ ...legacy, vwmaPeriods: [60, 5, 5], chipLines: [] }).dailyParameters.vwma.periods, [5, 60]);
  for (const periods of [[], [0], [251], [2.5], ['5'], Array(9).fill(5)]) assert.throws(() => indicators.normalizeSettings({ ...legacy, vwmaPeriods: periods }), /VWMA/);
  assert.throws(() => indicators.normalizeSettings({ ...legacy, chipLines: ['cost70'] }), /筹码/);
});

test('minute chips match the exact prior trading date without future data or filling gaps', () => {
  const rows = ['2025-12-31', '2026-01-05', '2026-01-07'].map((date, i) => ({ date, cost5: 10 + i, cost50: 20 + i, cost95: 30 + i, average: 21 + i }));
  const bars = [{ date: '2026-01-05', previousCloseDate: '2025-12-31' }, { date: '2026-01-05', previousCloseDate: '2025-12-31' },
    { date: '2026-01-06', previousCloseDate: '2026-01-05' }, { date: '2026-01-07', previousCloseDate: '2026-01-06' },
    { date: '2026-01-07', previousCloseDate: '2026-01-07' }].map(bar => ({ ...candle(25), ...bar }));
  const settings = { ...indicators.defaults(), overlays: ['chipCost'] };
  for (const period of ['5', '15', '30', '60', '120']) {
    const data = indicators.calculate(bars, settings, { chipRows: rows, period });
    assert.deepEqual(data.chipDates, ['2025-12-31', '2025-12-31', '2026-01-05', null, null]);
    assert.deepEqual(data.overlays.find(line => line.key === 'chipCostcost50').values, [20, 20, 21, null, null]);
    assert.equal(data.overlays[0].step, true);
    assert.equal(data.overlays[0].dash, '5,4');
  }
  for (const period of ['day', 'week', 'month']) {
    const data = indicators.calculate(bars.slice(0, 4), settings, { chipRows: rows, period });
    assert.deepEqual(data.chipDates, ['2026-01-05', '2026-01-05', null, '2026-01-07']);
  }
  assert.equal(indicators.calculate(bars, { ...settings, chipLines: [] }, { chipRows: rows }).overlays.length, 0);
});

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

test('two independent regression lines retain legacy settings and their own warm-up windows', () => {
  const legacy = legacySettings();
  assert.equal(indicators.normalizeSettings(legacy).dailyParameters.regression.period2, 60);
  const settings = indicators.normalizeSettings({ ...legacy, overlays: ['regression'], regressionPeriod: 3, regressionPeriod2: 5 });
  const bars = [1, 2, 4, 3, 6, 8].map(value => candle(value));
  const lines = indicators.calculate(bars, settings, { period: 'day' }).overlays;
  assert.deepEqual(lines.map(line => line.key), ['regression', 'regression2']);
  assert.deepEqual(lines.map(line => line.label), ['回归3', '回归5']);
  assert.notEqual(lines[0].color, lines[1].color);
  assert.deepEqual(lines[0].values.slice(0, 2), [null, null]);
  assert.deepEqual(lines[1].values.slice(0, 4), [null, null, null, null]);
  near(lines[0].values[2], 23 / 6); near(lines[1].values[4], 5.4);
  assert.notEqual(lines[0].values.at(-1), lines[1].values.at(-1));
  for (const period of [null, 1, 251, 3.5, '20']) assert.throws(() => indicators.normalizeSettings({ ...legacy, regressionPeriod2: period }), /周期/);
});

test('HMA, DEMA, TEMA and BBI use complete causal windows and declared rounding', () => {
  const linear = Array.from({ length: 30 }, (_, i) => i + 1);
  const hull = indicators.hma(linear, 4), double = indicators.dema(linear, 3), triple = indicators.tema(linear, 3);
  assert.deepEqual(hull.slice(0, 4), Array(4).fill(null));
  hull.slice(4).forEach((value, i) => near(value, linear[i + 4]));
  assert.deepEqual(double.slice(0, 4), Array(4).fill(null));
  double.slice(4).forEach((value, i) => near(value, linear[i + 4]));
  assert.deepEqual(triple.slice(0, 6), Array(6).fill(null));
  triple.slice(6).forEach((value, i) => near(value, linear[i + 6]));
  near(indicators.hma(linear, 11)[12], linear[12] - 2 / 3);
  assert.equal(indicators.bbi(linear)[22], null);
  near(indicators.bbi(linear)[23], (23 + 21.5 + 18.5 + 12.5) / 4);
  for (const calculate of [indicators.hma, indicators.dema, indicators.tema]) {
    assert.deepEqual(calculate([1, 2, 3], 1), [1, 2, 3]);
    assert.throws(() => calculate(linear, 0), /周期/);
    const damaged = calculate([...linear, null, ...linear], 3);
    assert.equal(damaged[30], null);
    assert.equal(damaged[31], null);
    assert.equal(damaged[32], null);
    near(damaged.at(-1), calculate(linear, 3).at(-1));
  }
});

test('Donchian channels exclude the current candle and wait for intact prior windows', () => {
  const bars = [{ h: 12, l: 8 }, { h: 13, l: 9 }, { h: 50, l: 40 }];
  const channel = indicators.donchian(bars, 2);
  assert.deepEqual(channel.upper, [null, null, 13]);
  assert.deepEqual(channel.lower, [null, null, 8]);
  near(channel.middle[2], 10.5);
  assert.ok(bars[2].h > channel.upper[2]);
  const damaged = indicators.donchian([...bars, { h: null, l: 1 }, ...bars], 2);
  assert.deepEqual(damaged.upper.slice(3), [null, null, null, 13]);
  assert.throws(() => indicators.donchian(bars, 0), /周期/);
});

test('DMI smooths directional moves, handles ties and resets ADX and ADXR across gaps', () => {
  const up = Array.from({ length: 10 }, (_, i) => ({ h: 12 + i, l: 8 + i, c: 10 + i }));
  const values = indicators.dmi(up, 2);
  assert.deepEqual(values.pdi.slice(0, 2), [null, null]);
  values.pdi.slice(2).forEach(value => near(value, 25));
  assert.equal(values.adx[2], null);
  near(values.adx[3], 100);
  assert.equal(values.adxr[4], null);
  near(values.adxr[5], 100);
  const down = indicators.dmi([...up].reverse(), 2);
  near(down.mdi.at(-1), 25); near(down.pdi.at(-1), 0); near(down.adx.at(-1), 100);
  const ties = indicators.dmi([{ h: 12, l: 8, c: 10 }, { h: 13, l: 7, c: 10 }, { h: 14, l: 6, c: 10 }], 1);
  assert.deepEqual(ties.pdi, [null, 0, 0]); assert.deepEqual(ties.mdi, [null, 0, 0]);
  const flat = indicators.dmi(Array.from({ length: 50 }, () => candle(10.1)));
  near(flat.adx.at(-1), 0); near(flat.adxr.at(-1), 0);
  const damaged = indicators.dmi([...up, candle(null), ...up], 2);
  assert.deepEqual(damaged.adx.slice(10, 14), [null, null, null, null]);
  assert.deepEqual(damaged.adxr.slice(10, 16), Array(6).fill(null));
  near(damaged.adxr[16], 100);
  assert.throws(() => indicators.dmi(up, 0), /周期/);
});

test('ROC, MTM, TRIX and PSY have correct units, warm-up and flat-price behavior', () => {
  assert.deepEqual(indicators.roc([10, 20, 30, 40], 2), [null, null, 200, 100]);
  assert.deepEqual(indicators.mtm([10, 20, 30, 40], 2), [null, null, 20, 20]);
  assert.deepEqual(indicators.roc([0, 0, 0], 2), [null, null, null]);
  const psychology = indicators.psy([10, 11, 11, 10, 12], 3);
  assert.deepEqual(psychology.slice(0, 3), [null, null, null]);
  near(psychology[3], 100 / 3); near(psychology[4], 100 / 3);
  const values = indicators.trix(Array.from({ length: 12 }, (_, i) => i + 1), 3, 2);
  assert.deepEqual(values.trix.slice(0, 7), Array(7).fill(null));
  near(values.trix[7], 25); near(values.trix[8], 20);
  assert.equal(values.signal[7], null); near(values.signal[8], 22.5);
  const flat = Array(50).fill(10.1);
  near(indicators.trix(flat).trix.at(-1), 0); near(indicators.trix(flat).signal.at(-1), 0);
  near(indicators.roc(flat).at(-1), 0); near(indicators.mtm(flat).at(-1), 0); near(indicators.psy(flat).at(-1), 0);
  for (const calculation of [indicators.roc, indicators.mtm, indicators.psy]) {
    assert.deepEqual(calculation([10, 11, null, 12, 13, 14, 15], 2).slice(2, 5), [null, null, null]);
    assert.throws(() => calculation(flat, 0), /周期/);
  }
});

test('MFI and CMF weight observed volume and distinguish flat prices from missing or zero volume', () => {
  const flows = [candle(1, 100), candle(2, 200), candle(1, 300), candle(3, 400)];
  const money = indicators.mfi(flows, 2);
  assert.deepEqual(money.slice(0, 2), [null, null]);
  near(money[2], 400 / 7); near(money[3], 80);
  near(indicators.mfi(Array.from({ length: 20 }, (_, i) => candle(i + 1))).at(-1), 100);
  near(indicators.mfi(Array.from({ length: 20 }, (_, i) => candle(20 - i))).at(-1), 0);
  near(indicators.mfi(Array.from({ length: 20 }, () => candle(10.1))).at(-1), 50);
  assert.equal(indicators.mfi(Array.from({ length: 20 }, () => candle(10, 0))).at(-1), null);
  const bars = [{ h: 12, l: 8, c: 11, v: 100 }, { h: 12, l: 8, c: 9, v: 300 }, candle(10, 100)];
  assert.deepEqual(indicators.cmf(bars, 2), [null, -.25, -.375]);
  near(indicators.cmf(Array.from({ length: 20 }, () => candle(10.1))).at(-1), 0);
  assert.equal(indicators.cmf(Array.from({ length: 20 }, () => candle(10, 0))).at(-1), null);
  for (const calculation of [indicators.mfi, indicators.cmf]) {
    const damaged = calculation([...flows, candle(10, null), ...flows], 2);
    assert.deepEqual(damaged.slice(4, 6), [null, null]);
    assert.throws(() => calculation(flows, 0), /周期/);
  }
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
    const prefix = indicators.calculate(history.slice(0, 65), settings, { period: 'day' }), full = indicators.calculate(history, settings, { period: 'day' });
    assert.equal(full.overlays.filter(line => line.key.startsWith('gmmaShort')).length, 6);
    assert.equal(full.overlays.filter(line => line.key.startsWith('gmmaLong')).length, 6);
    full.overlays.forEach((line, i) => assert.deepEqual(line.values.slice(0, 65), prefix.overlays[i].values));
    full.sub.lines.forEach((line, i) => assert.deepEqual(line.values.slice(0, 65), prefix.sub.lines[i].values));
    full.sub.histograms.forEach((series, i) => assert.deepEqual(series.values.slice(0, 65), prefix.sub.histograms[i].values));
    if (full.sub.dailyHistogram) assert.deepEqual(full.sub.dailyHistogram.values.slice(0, 65), prefix.sub.dailyHistogram.values);
    if (full.sub.histogram) assert.deepEqual(full.sub.histogram.slice(0, 65), prefix.sub.histogram);
    assert.deepEqual(full.sub.states.slice(0, 65), prefix.sub.states);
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
test('previous high, low and open colors use their own daily baselines for every candle without substituting missing data', () => {
  const bars = ['10:00', '10:30'].map(time => ({ date: '2026-01-05', time, h: 15, l: 8, previousClose: 10,
    previousLow: 9, previousHigh: 13, previousOpen: 11 }));
  bars.push({ date: '2026-01-06', time: '10:00', previousClose: 12, previousLow: null, previousHigh: null, previousOpen: null });
  for (const [mode, price, label] of [['previousLow', 9, '昨日最低'], ['previousHigh', 13, '昨日最高'], ['previousOpen', 11, '昨日开盘']]) {
    const refs = indicators.colorReferences(bars, mode);
    assert.deepEqual(refs.map(ref => ref.value), [price, price, null]);
    assert.equal(refs[0].label, label);
    assert.equal(refs[0].kind, mode);
    assert.equal(indicators.normalizeSettings({ ...indicators.defaults(), colorMode: mode }).colorMode, mode);
  }
});

test('first-candle references and daily completeness respect the selected minute period', () => {
  const bars = [{ date: '2026-01-05', time: '09:45', h: 12, l: 8, c: 10, v: 100, previousClose: 9 },
    { date: '2026-01-05', time: '10:00', h: 13, l: 9, c: 11, v: 100, previousClose: 9 },
    { date: '2026-01-06', time: '10:00', h: 16, l: 12, c: 14, v: 100, previousClose: 10 }];
  assert.deepEqual(indicators.colorReferences(bars, 'firstHigh', '09:45').map(ref => ref.value), [9, 12, null]);
  const times = ['11:30', '15:00'];
  const records = Array.from({ length: 6 }, (_, i) => times.map(time => ({ date: `2026-01-${10 + i}`, time,
    h: 10 + i, l: 8, c: 9, v: 100 + i }))).flat();
  assert.deepEqual(indicators.dailyRecords(records, undefined, times).get('2026-01-15').high, [5]);
  assert.equal(indicators.dailyRecords(records.slice(0, -1), undefined, times).size, 0);
});

test('ATR seeds a long-period chart with the close preceding the first period', () => {
  const bars = Array.from({ length: 14 }, () => ({ h: 14, l: 8, c: 12, previousClose: 11, previousPeriodClose: 20 }));
  assert.equal(indicators.atr(bars)[13], (12 + 13 * 6) / 14);
});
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
  assert.throws(() => indicators.normalizeSettings({ ...legacy, records: { ...settings, periods: [15] } }), /日背景/);
  assert.throws(() => indicators.normalizeSettings({ ...legacy, records: { ...settings, types: ['invented'] } }), /日背景/);
  assert.throws(() => indicators.normalizeSettings({ ...legacy, records: { ...settings, enabled: 'true' } }), /日背景/);
});

test('3 day records require three complete prior days and strict price or volume breakthroughs', () => {
  const settings = { enabled: true, periods: [3], types: Object.keys(indicators.recordTypes) };
  const history = [recordDay(0), recordDay(1), recordDay(2)].flat();
  const date = recordDay(3)[0].date;
  const highVolume = [...history, ...recordDay(3, 11, 7, 101)];
  assert.deepEqual(indicators.dailyRecords(highVolume, settings).get(date), { high: [3], low: [3], volumeLow: [], volumeHigh: [3] });
  assert.deepEqual(indicators.dailyRecords([...history, ...recordDay(3, 11, 7, 99)], settings).get(date), { high: [3], low: [3], volumeLow: [3], volumeHigh: [] });
  assert.equal(indicators.dailyRecords([...history, ...recordDay(3)], settings).size, 0);
  assert.equal(indicators.dailyRecords(highVolume.slice(8), settings).size, 0);
  assert.equal(indicators.dailyRecords(highVolume.filter((_, i) => i !== 8), settings).size, 0);
  assert.equal(indicators.dailyRecords(highVolume.slice(0, -1), settings).size, 0);
});

test('10 and 30 day backgrounds respect full lookbacks, missing days and ordered color depth', () => {
  const settings = { enabled: true, periods: [30, 10, 10], types: Object.keys(indicators.recordTypes) };
  const normalized = indicators.normalizeSettings({ ...indicators.defaults(), records: settings }).records;
  assert.deepEqual(normalized.periods, [10, 30]);
  const history = Array.from({ length: 40 }, (_, i) => recordDay(i, 102 + i, 100 - i, 1000 - i)).flat();
  const signals = indicators.dailyRecords(history, normalized);
  assert.equal(signals.has(recordDay(9)[0].date), false);
  assert.deepEqual(signals.get(recordDay(10)[0].date), { high: [10], low: [10], volumeLow: [10], volumeHigh: [] });
  assert.deepEqual(signals.get(recordDay(29)[0].date).high, [10]);
  assert.deepEqual(signals.get(recordDay(30)[0].date), { high: [10, 30], low: [10, 30], volumeLow: [10, 30], volumeHigh: [] });
  const incomplete = history.filter((bar, i) => i !== 5 * 8);
  const damaged = indicators.dailyRecords(incomplete, normalized);
  assert.equal(damaged.has(recordDay(15)[0].date), false);
  assert.deepEqual(damaged.get(recordDay(16)[0].date).high, [10]);
  assert.deepEqual(damaged.get(recordDay(35)[0].date).high, [10]);
  assert.deepEqual(damaged.get(recordDay(36)[0].date).high, [10, 30]);
  assert.equal(indicators.dailyRecords(history.slice(0, -1), normalized).has(history.at(-1).date), false);
  assert.deepEqual(Object.keys(indicators.recordOpacities).map(Number), [3, 5, 10, 20, 30, 60, 120, 240]);
  const opacities = Object.values(indicators.recordOpacities);
  assert.ok(opacities.every((opacity, i) => opacity > 0 && opacity < 1 && (!i || opacity > opacities[i - 1])));
});

test('120 and 240 day records require complete prior history without shortening their lookbacks', () => {
  const settings = { enabled: true, periods: [240, 120, 240], types: ['high', 'low', 'volumeHigh'] };
  const normalized = indicators.normalizeSettings({ ...indicators.defaults(), records: settings }).records;
  assert.deepEqual(normalized.periods, [120, 240]);
  const history = Array.from({ length: 242 }, (_, i) => recordDay(i, 502 + i, 500 - i, 1000 + i)).flat();
  const values = indicators.dailyRecords(history, normalized);
  assert.equal(values.has(recordDay(119)[0].date), false);
  assert.deepEqual(values.get(recordDay(120)[0].date), { high: [120], low: [120], volumeHigh: [120] });
  assert.deepEqual(values.get(recordDay(239)[0].date).high, [120]);
  assert.deepEqual(values.get(recordDay(240)[0].date), { high: [120, 240], low: [120, 240], volumeHigh: [120, 240] });
  const damaged = indicators.dailyRecords(history.filter((_, i) => i !== 10 * 8), normalized);
  assert.equal(damaged.has(recordDay(130)[0].date), false);
  assert.deepEqual(damaged.get(recordDay(131)[0].date).high, [120]);
  assert.deepEqual(damaged.get(recordDay(241)[0].date).high, [120]);
  assert.throws(() => indicators.normalizeSettings({ ...indicators.defaults(), records: { ...settings, periods: [250] } }), /日背景/);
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

const priceBar = (i, h, l) => ({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), time: '15:00', h, l, c: (h + l) / 2, v: 100 });
test('price records report an exact non-preset length with independent high and low ranges and strict ties', () => {
  const bars = [priceBar(0, 100, 0), ...Array.from({ length: 37 }, (_, i) => priceBar(i + 1, 50 + i / 10, 10 - i / 10)), priceBar(38, 99, 1)];
  const settings = { ...indicators.defaults().records, priceRanges: { high: { min: 3, max: 240 }, low: { min: 5, max: 20 } } };
  const records = indicators.priceRecords(bars, settings, ['15:00']);
  assert.deepEqual(records.at(-1), { high: 37, low: 20, limited: { high: false, low: false } });
  assert.equal(indicators.priceRecords([...bars, priceBar(39, 99, 1)], settings, ['15:00']).at(-1).high, null);
  assert.equal(indicators.priceRecords([...bars, priceBar(39, 99, 1)], settings, ['15:00']).at(-1).low, null);
  settings.priceRanges.high.min = 38;
  assert.equal(indicators.priceRecords(bars, settings, ['15:00']).at(-1).high, null);
  assert.equal(indicators.recordOpacity(37), .14 + (.18 - .14) * 7 / 30);
  assert.equal(indicators.recordOpacity(1), .02);
  assert.equal(indicators.recordOpacity(240), .30);
});

test('price records enforce lower bounds, cap at 240, explain limited history and remain causal', () => {
  const bars = Array.from({ length: 260 }, (_, i) => priceBar(i, 1000 + i, 500 - i));
  const records = indicators.priceRecords(bars, undefined, ['15:00']);
  assert.equal(records[2].high, null);
  assert.deepEqual(records[3], { high: 3, low: 3, limited: { high: true, low: true } });
  assert.equal(records[239].high, 239);
  assert.equal(records[239].limited.high, true);
  assert.deepEqual(records[240], { high: 240, low: 240, limited: { high: false, low: false } });
  assert.deepEqual(records.at(-1), records[240]);
  assert.deepEqual(indicators.priceRecords(bars.slice(0, 40), undefined, ['15:00']), records.slice(0, 40));
});

test('price records restart after invalid data and minute gaps without skipping damaged observations', () => {
  const bars = Array.from({ length: 9 }, (_, i) => priceBar(i, 100 + i, 90 - i));
  bars[4].v = -1;
  const records = indicators.priceRecords(bars, undefined, ['15:00']);
  assert.equal(records[3].high, 3);
  assert.equal(records[4].high, null);
  assert.equal(records[7].high, null);
  assert.equal(records[8].high, 3);
  const minutes = daySlots.map((time, i) => ({ ...priceBar(0, 100 + i, 90 - i), time }));
  const missing = indicators.priceRecords(minutes.filter((_, i) => i !== 3));
  assert.equal(missing[3].high, null);
  assert.equal(missing[5].high, null);
  assert.equal(missing[6].high, 3);
  minutes[3] = { ...minutes[2] };
  assert.equal(indicators.priceRecords(minutes)[3].high, null, 'a duplicate timestamp cannot extend a record');
  const duplicates = Array.from({ length: 5 }, (_, i) => priceBar(i, 100 + i, 90 - i));
  duplicates[3].date = duplicates[2].date;
  assert.equal(indicators.priceRecords(duplicates, undefined, ['15:00'])[3].high, null);
});

test('daily, weekly and monthly calculation returns price records without minute-slot configuration', () => {
  const bars = Array.from({ length: 10 }, (_, i) => priceBar(i, 100 + i, 90 - i));
  for (const period of ['day', 'week', 'month']) {
    const calculated = indicators.calculate(bars, indicators.defaults(), { period });
    assert.equal(calculated.priceRecords.at(-1).high, 9);
    assert.equal(calculated.priceRecords.at(-1).low, 9);
    assert.equal(calculated.records.has(bars.at(-1).date), false, 'flat volume must not acquire a price signal');
  }
});

test('record range normalization migrates old settings, preserves disabled backgrounds and rejects malformed ranges', () => {
  const defaults = indicators.defaults(), legacy = { enabled: true, periods: [5, 20], types: ['high', 'volumeLow'] };
  assert.deepEqual(indicators.normalizeSettings({ ...defaults, records: legacy }).records.priceRanges, defaults.records.priceRanges);
  assert.equal(indicators.normalizeSettings({ ...defaults, records: { ...legacy, periods: [] } }).records.enabled, false);
  assert.equal(indicators.normalizeSettings({ ...defaults, records: { ...defaults.records, periods: [] } }).records.enabled, true);
  for (const range of [{ min: 0, max: 240 }, { min: 3, max: 241 }, { min: 4, max: 3 }, { min: 3.5, max: 20 }, { min: NaN, max: 20 }]) {
    assert.throws(() => indicators.normalizeSettings({ ...defaults, records: { ...defaults.records, priceRanges: { high: range, low: { min: 3, max: 240 } } } }), /新高、新低范围/);
  }
  const one = indicators.normalizeSettings({ ...defaults, records: { ...defaults.records, priceRanges: { high: { min: 1, max: 1 }, low: { min: 240, max: 240 } } } });
  assert.equal(one.records.priceRanges.high.max, 1);
});

test('industry vertical lines occupy half the main panel while index lines span the full plot', () => {
  const industry = indicators.referenceEventShape('line', { x: 10, top: 24, bottom: 850, panelBottom: 668, color: '#23dc87', sourceType: 'industry' });
  const index = indicators.referenceEventShape('line', { x: 20, top: 24, bottom: 850, panelBottom: 668, color: '#ff4d4f', sourceType: 'index' });
  assert.equal(industry.attrs.y1, 24);
  assert.equal(industry.attrs.y2, 346);
  assert.equal(industry.attrs['stroke-dasharray'], 'none');
  assert.equal(index.attrs.y1, 24);
  assert.equal(index.attrs.y2, 850);
  assert.equal(index.attrs['stroke-dasharray'], '6,4');
  const triangle = indicators.referenceEventShape('triangle', { x: 10, y: 31, top: 24, bottom: 850, panelBottom: 668, color: '#23dc87', up: true, sourceType: 'industry' });
  assert.equal(triangle.tag, 'path');
  assert.equal(triangle.attrs.fill, '#23dc87');
});
