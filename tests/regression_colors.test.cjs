const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const bar = (c, i) => ({ date: '2026-01-05', time: '15:00', o: c - .2, h: c + 1, l: c - 1, c, v: 100 });
const bars = [10, 12, 11, 15, 14, 13, 16].map(bar);
const calculate = (basis = 'price', input = bars, extra = {}, period = 'day') => indicators.calculateMain(input, {
  ...indicators.defaults(), colorMode: 'regression', colorRegressionPeriod: 3, colorRegressionBasis: basis, ...extra
}, { period }).references;
const direction = reference => reference.value === null ? null : Math.sign(reference.comparisonValue - reference.value);
const near = (actual, expected) => assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-10, `${actual} != ${expected}`);

test('regression colors persist independent period and rule with compatible defaults and strict validation', () => {
  const settings = indicators.defaults();
  assert.equal(settings.colorRegressionPeriod, 20); assert.equal(settings.colorRegressionBasis, 'price');
  delete settings.colorRegressionPeriod; delete settings.colorRegressionBasis;
  const restored = indicators.normalizeSettings(settings);
  assert.equal(restored.version, 4); assert.equal(restored.colorRegressionPeriod, 20); assert.equal(restored.colorRegressionBasis, 'price');
  for (const basis of ['price', 'slope']) {
    const saved = indicators.normalizeSettings({ ...settings, colorMode: 'regression', colorRegressionPeriod: 12000, colorRegressionBasis: basis });
    assert.deepEqual(indicators.normalizeSettings(JSON.parse(JSON.stringify(saved))), saved);
  }
  for (const value of [1, 0, -1, 2.5, 12001, null, '20', Infinity, NaN]) assert.throws(() => indicators.normalizeSettings({ ...settings, colorRegressionPeriod: value }), /回归周期须为2—12000/);
  for (const value of [null, false, 'direction', '']) assert.throws(() => indicators.normalizeSettings({ ...settings, colorRegressionBasis: value }), /配色规则/);
});

test('price comparison uses each rolling endpoint; direction compares consecutive fitted values and warms up one extra bar', () => {
  const price = calculate(), slope = calculate('slope');
  assert.deepEqual(price.map(direction), [null, null, -1, 1, -1, 0, 1]);
  assert.deepEqual(slope.map(direction), [null, null, null, 1, 1, -1, 1]);
  near(price[2].regressionValue, 11.5);
  near(price[3].regressionValue, 85 / 6);
  near(slope[4].value, 85 / 6);
  near(slope[4].comparisonValue, 89 / 6);
  for (const basis of ['price', 'slope']) {
    assert.deepEqual(calculate(basis, bars.slice(0, 5)), calculate(basis).slice(0, 5), 'later bars cannot repaint earlier colors');
    assert.deepEqual(calculate(basis, bars.map(row => ({ ...row, v: 0 }))).map(direction), calculate(basis).map(direction));
  }
});

test('regression colors count current timeframe bars and remain independent of main regression parameters and backgrounds', () => {
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month', 'cycle']) {
    for (const basis of ['price', 'slope']) {
      const reference = calculate(basis, bars, {}, period);
      assert.deepEqual(reference.map(direction), calculate(basis).map(direction));
      assert.deepEqual(calculate(basis, bars, { overlays: ['regression'], showBackgroundBlocks: false, dailyParameters: {
        ...indicators.defaults().dailyParameters, regression: { period: 2, period2: 5 }
      } }, period), reference);
    }
  }
  const flat = [10, 10, 10, 10, 10].map(bar);
  assert.deepEqual(calculate('price', flat).map(direction), [null, null, 0, 0, 0]);
  assert.deepEqual(calculate('slope', flat).map(direction), [null, null, null, 0, 0]);
});

test('missing and invalid prices remain gray and require new consecutive history', () => {
  for (const c of [null, 0, NaN, Infinity]) {
    const invalid = bars.map(row => ({ ...row })); invalid[2].c = c;
    assert.deepEqual(calculate('price', invalid).map(direction).slice(0, 5), Array(5).fill(null));
    assert.equal(direction(calculate('slope', invalid)[5]), null);
    assert.ok(calculate('price', invalid)[5].value > 0);
  }
  const invalid = bars.map(row => ({ ...row })); invalid[4].h = 0;
  assert.equal(direction(calculate('price', invalid)[4]), null);
  assert.equal(direction(calculate('slope', invalid)[4]), null);
});

test('long perfectly linear histories do not produce false price directions from floating-point fit residuals', () => {
  const linear = Array.from({ length: 12005 }, (_, i) => bar(10 + i * .01, i));
  const price = calculate('price', linear, { colorRegressionPeriod: 12000 });
  assert.ok(price.slice(11999).every(reference => direction(reference) === 0));
  const slope = calculate('slope', linear, { colorRegressionPeriod: 12000 });
  assert.equal(direction(slope[11999]), null);
  assert.ok(slope.slice(12000).every(reference => direction(reference) === 1));
});
