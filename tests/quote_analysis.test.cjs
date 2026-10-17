const test = require('node:test');
const assert = require('node:assert/strict');
const analysis = require('../quote-analysis-core.js');
const core = require('../indicator-stats-core.js');
const chart = require('../chart-indicators.js');

const bars = Array.from({ length: 400 }, (_, i) => ({ date: new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10), time: '15:00',
  o: 20 + i / 20, h: 22 + i / 20, l: 18 + i / 20, c: 20 + i / 20 + Math.sin(i / 7), v: 1000 + i * 5, amount: 20000 + i * 100,
  previousClose: i ? 20 + (i - 1) / 20 + Math.sin((i - 1) / 7) : null }));

test('every registered state and numeric field agrees with the shared chart engine', () => {
  const parameters = { ...chart.defaults(), priceSources: { default: 'open', overrides: {} } };
  const catalog = analysis.catalog(parameters), ids = catalog.metrics.map(m => m.id);
  const result = analysis.calculate({ bars, parameters, metricIds: ids });
  const expected = core.calculate({ bars, parameters, period: 'day', lookbacks: core.lookbackChoices });
  for (const metric of catalog.metrics) {
    const row = result.indicators[metric.id];
    assert.deepEqual(Object.keys(row.values).sort(), metric.valueFields.slice().sort(), metric.id);
    if (metric.stateApplicable) {
      for (const [name, value] of Object.entries(expected.values[metric.id])) assert.equal(row.values[name], value, metric.id + name);
      const code = expected.states[metric.id].at(-1);
      assert.equal(row.state, code & core.bits.bull ? 'bull' : code & core.bits.bear ? 'bear' : code & core.bits.neutral ? 'neutral' : null, metric.id);
    } else { assert.equal(row.state, null); assert.equal(row.days, null); }
    const kind = metric.id.split(':')[0];
    if (chart.subNames[kind]) {
      const sub = chart.calculateSub(bars, { ...parameters, subIndicator: kind }, { period: 'day' });
      for (const line of sub.lines) assert.equal(row.values[line.label], line.values.at(-1), metric.id + line.label);
    }
  }
});

test('daily pane overrides control catalog, values and direction without minute conversion', () => {
  const parameters = { ...chart.defaults(), quoteParameters: { macd: { dailyParameters: { ...chart.defaults().dailyParameters,
    macd: { fast: 2, slow: 5, signal: 3 } }, periodOverrides: { '30': { macd: { fast: 3, slow: 6, signal: 2 } } } } } };
  const result = analysis.calculate({ bars, parameters });
  const expected = chart.macd(bars.map(b => b.c), 2, 5, 3);
  assert.equal(result.indicators.macd.values.DIF, expected.dif.at(-1));
  assert.match(analysis.catalog(parameters).metrics.find(m => m.id === 'macd').name, /2\/5\/3/);
});

test('neutral is a separate state segment, gaps reset runs and target absence yields no stale state', () => {
  const flat = bars.map(b => ({ ...b, o: 10, h: 11, l: 9, c: 10 }));
  let result = analysis.calculate({ bars: flat });
  assert.equal(result.indicators.macd.state, 'neutral');
  assert.ok(result.indicators.macd.days > 300);
  result = analysis.calculate({ bars: [...flat, { ...flat.at(-1), c: null, h: null, l: null }] });
  assert.equal(result.indicators.macd.state, null);
  assert.equal(result.streak, null);
  assert.equal(result.windows[3], null);
});

test('independent absolute comparisons, max/min rankings, ties, zero and raw values', () => {
  for (const op of ['gt', 'ge', 'lt', 'le']) assert.equal(chart.passesAbsolute(-5, 5, op), ['ge', 'le'].includes(op));
  assert.equal(chart.amplitudeAnomaly(5, 5 - 1e-12), false);
  assert.equal(chart.amplitudeAnomaly(-5, 4), true);
  const raw = [0, 2, -2, 8, -9, null], amplitude = [1, 3, 3, 6, 8, 9];
  const sub = { rawValues: { change: raw, amplitude }, histogram: raw.slice(), lines: [{ values: amplitude.slice() }] };
  const ranking = { change: { enabled: true, percent: 30, rank: 'min', group: 'combined' }, amplitude: { enabled: true, percent: 20, rank: 'max' } };
  const result = chart.filterChangeAmplitudeTop(sub, { mode: 'off', percent: 10 }, [0, 1, 2, 3, 4], ranking);
  assert.deepEqual(result.histogram, [0, 2, -2, null, null, null]);
  assert.deepEqual(result.lines[0].values, [null, null, null, null, 8, null]);
  assert.deepEqual(sub.rawValues.change, raw);
  const separate = chart.filterChangeAmplitudeTop(sub, { mode: 'off', percent: 10 }, [0, 1, 2, 3, 4], { ...ranking,
    change: { ...ranking.change, percent: 50, rank: 'max', group: 'separate' } });
  assert.deepEqual(separate.histogram, [null, null, null, 8, -9, null]);
});

test('a missing intraday high leaves close-based return and direction available with an amplitude reason', () => {
  const data = bars.slice(0, 40).map(b => ({ ...b }));
  data.at(-1).h = null;
  const result = analysis.calculate({ bars: data, metricIds: ['macd', 'volume'] });
  assert.ok(Number.isFinite(result.windows[3].changePct));
  assert.equal(result.windows[3].amplitude, null);
  assert.match(result.missing['window:3:amplitude'], /高低价/);
  assert.ok(Number.isFinite(result.indicators.volume.values['成交量']));
  assert.equal(result.indicators.volume.state, null);
});
