const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../frontend/indicator-stats-core.js');
const chart = require('../frontend/chart-indicators.js');
const parameters = require('../frontend/indicator-parameters.js');
const barsFor = values => values.map((c, i) => ({ date: `2026-01-${String(i + 1).padStart(2, '0')}`, time: '15:00', o: c, h: c + .2, l: c - .2, c, v: 100 + i }));
const small = { dailyParameters: { ...parameters.defaults(), ma: { periods: [2, 3] }, macd: { fast: 2, slow: 3, signal: 2 } }, periodOverrides: {} };
const has = (result, metric, index, state) => Boolean(result.states[metric][index] & core.bits[state]);

test('all direction groups are present and non-directional/strategy groups are excluded', () => {
  for (const period of Object.keys(parameters.periodNames)) {
    const catalog = core.catalog({}, period);
    for (const id of ['sma', 'ema', 'wma', 'hma', 'dema', 'tema', 'vwma', 'gmma', 'regression', 'bbi', 'boll', 'donchian', 'macd', 'kdj', 'dmi', 'obv', 'roc', 'mtm', 'trix', 'psy', 'cci', 'mfi', 'cmf', 'record:20']) assert.ok(catalog.metrics.some(row => row.id === id), `${period} ${id}`);
    for (const id of ['atr', 'chipCost', 'indexTrend', 'frameTrend']) assert.ok(!catalog.metrics.some(row => row.id === id));
  }
});

test('strict records exclude current bar, require N previous observations and permit simultaneous high/low', () => {
  const bars = barsFor([10, 10, 10, 10, 10, 10]);
  bars[3].h = 20; bars[3].l = 1; bars[3].v = 1000;
  bars[4].h = 20; bars[4].l = 1; bars[4].v = 1000;
  const result = core.calculate({ bars, parameters: small, lookbacks: [3], metricIds: ['record:3'] });
  assert.deepEqual([...result.states['record:3'].slice(0, 3)], [0, 0, 0]);
  for (const state of ['ready', 'high', 'low', 'volumeHigh']) assert.equal(has(result, 'record:3', 3, state), true);
  for (const state of ['high', 'low', 'volumeHigh']) assert.equal(has(result, 'record:3', 4, state), false);
  bars[1].v = NaN;
  assert.equal(core.calculate({ bars, parameters: small, lookbacks: [3], metricIds: ['record:3'] }).states['record:3'][3], 0);
});

test('MA arrangement, equality and insufficient parameter sets stay distinct', () => {
  const result = core.calculate({ bars: barsFor([10, 11, 12, 12, 12, 11, 10]), parameters: small, metricIds: ['sma'] });
  assert.equal(has(result, 'sma', 1, 'ready'), false);
  assert.equal(has(result, 'sma', 2, 'bull'), true);
  assert.equal(has(result, 'sma', 4, 'neutral'), true);
  assert.equal(has(result, 'sma', 6, 'bear'), true);
  const one = { dailyParameters: { ...parameters.defaults(), ma: { periods: [2] } }, periodOverrides: {} };
  assert.ok([...core.calculate({ bars: barsFor([10, 11, 12]), parameters: one, metricIds: ['sma'] }).states.sma].every(value => value === 0));
});

test('crossings use chart values and do not bridge known missing candles', () => {
  const bars = barsFor([10, 10, 10, 12, 5, 14]);
  const result = core.calculate({ bars, parameters: small, metricIds: ['sma', 'macd'] });
  assert.equal(has(result, 'sma', 3, 'golden'), true);
  assert.equal(has(result, 'sma', 4, 'dead'), true);
  bars[4].adjacent = false;
  const broken = core.calculate({ bars, parameters: small, metricIds: ['sma'] });
  assert.equal(has(broken, 'sma', 4, 'dead'), false);
  assert.equal(has(broken, 'sma', 4, 'crossReady'), false);
  const expected = chart.macd(bars.map(bar => bar.c), 2, 3, 2);
  for (let index = 0; index < bars.length; index++) if (Number.isFinite(expected.dea[index])) assert.equal(has(result, 'macd', index, 'bull'), expected.dif[index] > expected.dea[index]);
});

test('all line comparisons retain exact shared chart numeric values in every timeframe', () => {
  const bars = barsFor(Array.from({ length: 330 }, (_, i) => 20 + Math.sin(i / 7) + i / 100));
  for (const period of ['day', 'week', 'month', '5', '15', '30', '60', '120']) {
    const raw = { ...chart.defaults(), periodOverrides: period === 'day' ? {} : { [period]: parameters.defaults() } };
    const result = core.calculate({ bars, parameters: raw, period });
    const p = parameters.resolveParameters(raw, period), index = bars.length - 1;
    assert.equal(result.values.macd.DIF, chart.macd(bars.map(bar => bar.c), p.macd.fast, p.macd.slow, p.macd.signal).dif[index]);
    assert.equal(result.values.kdj.K, chart.kdj(bars, p.kdj.period, p.kdj.k, p.kdj.d).k[index]);
    assert.equal(result.values['rsi:6']['指标值'], chart.rsi(bars.map(bar => bar.c), 6)[index]);
    assert.equal(result.values.boll['中轨'], chart.boll(bars.map(bar => bar.c), 20).middle[index]);
    for (const metric of result.metrics) assert.equal(result.states[metric.id].length, bars.length);
  }
});

test('zones include boundaries and a flat RSI remains neutral rather than unavailable', () => {
  const result = core.calculate({ bars: barsFor(Array(30).fill(10)), metricIds: ['rsi:6', 'wr:6', 'mfi'] });
  assert.equal(result.values['rsi:6']['指标值'], 50);
  assert.equal(has(result, 'rsi:6', 29, 'neutral'), true);
  assert.equal(has(result, 'rsi:6', 29, 'oversold'), false);
  assert.throws(() => core.catalog({}, 'unknown'), /周期/);
  assert.throws(() => core.catalog({}, 'day', [4]), /窗口/);
});
