const test = require('node:test');
const assert = require('node:assert/strict');
const chart = require('../frontend/chart-indicators.js');

const closes = [10, 12, 11, 15, 14, 13, 16];
const opens = [10, 12, 12, 13, 15, 12, 16];
const bars = closes.map((c, i) => ({ date: '2026-01-05', time: '10:00', c, o: opens[i],
  h: Math.max(c, opens[i]) + 1, l: Math.min(c, opens[i]) - 1, v: 100 }));
const settings = basis => ({ ...chart.defaults(), colorMode: 'regression', colorRegressionPeriod: 3, colorRegressionBasis: basis });
const direction = row => row.value === null || row.comparisonValue === null ? 0 : Math.sign(row.comparisonValue - row.value);

test('each price compares against the same closing-price regression with independent directions', () => {
  const expected = { price: [0, 0, -1, 1, -1, 0, 1], open: [0, 0, 1, -1, 1, -1, 1],
    high: [0, 0, 1, 1, 1, 1, 1], low: [0, 0, -1, -1, -1, -1, -1], slope: [0, 0, 0, 1, 1, -1, 1] };
  for (const [basis, directions] of Object.entries(expected)) {
    const references = chart.calculateMain(bars, settings(basis), { period: '30' }).references;
    assert.deepEqual(references.map(direction), directions, basis);
    assert.deepEqual(references.map(row => row.regressionValue), chart.regression(closes, 3));
    if (basis !== 'slope') {
      const field = { price: 'c', open: 'o', high: 'h', low: 'l' }[basis];
      references.slice(2).forEach((row, i) => assert.ok(Math.abs(row.comparisonValue - bars[i + 2][field]) < 1e-10));
    }
    for (let count = 1; count <= bars.length; count++) {
      assert.deepEqual(chart.calculateMain(bars.slice(0, count), settings(basis)).references, references.slice(0, count), 'future bars never change past colors');
    }
  }
});

test('rules keep current-bar periods and ignore ordinary coloring and indicator sources', () => {
  for (const basis of Object.keys(chart.regressionColorBasisNames)) {
    const original = chart.calculateMain(bars, settings(basis)).references;
    const config = { ...settings(basis), colorStyle: 'whole', priceSources: { default: 'low', overrides: { color: { price: 'high' } } },
      overlays: ['regression'], dailyParameters: { ...chart.defaults().dailyParameters, regression: { period: 2, period2: 4 } } };
    for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month', 'cycle']) {
      assert.deepEqual(chart.calculateMain(bars, config, { period }).references, original, `${basis}/${period}`);
    }
  }
});

test('missing prices stay neutral and closing-price gaps restart regression warm-up', () => {
  for (const [basis, field] of [['price', 'c'], ['open', 'o'], ['high', 'h'], ['low', 'l']]) {
    for (const missing of [null, undefined, NaN, Infinity, 0, -1]) {
      const rows = bars.map(row => ({ ...row })); rows[3][field] = missing;
      const result = chart.calculateMain(rows, settings(basis)).references;
      assert.equal(result[3].value, null); assert.equal(result[3].comparisonValue, null);
      if (field === 'c') {
        assert.equal(result[4].value, null); assert.equal(result[5].value, null);
        assert.ok(Number.isFinite(result[6].value));
      } else assert.ok(Number.isFinite(result[4].value));
    }
  }
  const flat = bars.map(row => ({ ...row, c: 10, o: 10, h: 10, l: 10 }));
  for (const basis of Object.keys(chart.regressionColorBasisNames)) assert.ok(chart.calculateMain(flat, settings(basis)).references.every(row => direction(row) === 0));
});

test('old rules default to close and all saved regression settings validate strictly', () => {
  const legacy = chart.defaults(); delete legacy.colorRegressionPeriod; delete legacy.colorRegressionBasis;
  const normalized = chart.normalizeSettings(legacy);
  assert.equal(normalized.colorRegressionPeriod, 20); assert.equal(normalized.colorRegressionBasis, 'price');
  for (const basis of Object.keys(chart.regressionColorBasisNames)) assert.equal(chart.normalizeSettings(settings(basis)).colorRegressionBasis, basis);
  for (const basis of [null, [], {}, 'close', 'unknown', '__proto__']) assert.throws(() => chart.normalizeSettings(settings(basis)), /回归线配色规则/);
  for (const n of [null, '', 0, 1, 3.5, 12001, '3']) assert.throws(() => chart.normalizeSettings({ ...settings('price'), colorRegressionPeriod: n }), /2—12000/);
});
