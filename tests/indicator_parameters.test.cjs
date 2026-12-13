const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('../frontend/indicator-parameters.js');
const indicators = require('../frontend/chart-indicators.js');
const near = (a, b, tolerance = 1e-8) => assert.ok(Math.abs(a - b) < tolerance, `${a} != ${b}`);

test('range returns migrate old settings, scale daily windows and preserve isolated overrides', () => {
  const old = indicators.defaults();
  delete old.dailyParameters.rangeReturn;
  let settings = { ...indicators.normalizeSettings(old), subIndicator: 'rangeReturn' };
  assert.deepEqual(settings.dailyParameters.rangeReturn.periods, [5, 9, 20, 30]);
  const bars = Array.from({ length: 1500 }, (_, i) => ({ c: 10 + i, h: 10 + i, l: 10 + i, v: 100 }));
  const expected = { '5': [240, 432, 960, 1440], '15': [80, 144, 320, 480], '30': [40, 72, 160, 240], '60': [20, 36, 80, 120],
    '120': [10, 18, 40, 60], day: [5, 9, 20, 30], week: [1, 2, 4, 6], month: [1, 2] };
  for (const [period, periods] of Object.entries(expected)) {
    const data = indicators.calculate(bars, settings, { period });
    assert.deepEqual(data.sub.histograms.map(series => series.period), periods);
    for (const series of data.sub.histograms) near(series.values[1499], (bars[1499].c / bars[1499 - series.period].c - 1) * 100);
  }
  settings = p.applyParameters(settings, '30', { rangeReturn: { periods: [3, 6, 12, 24] } });
  const roundTrip = indicators.normalizeSettings(JSON.parse(JSON.stringify(settings)));
  assert.deepEqual(indicators.calculate(bars, roundTrip).sub.histograms.map(series => series.period), [3, 6, 12, 24]);
  assert.deepEqual(p.resolveParameters(roundTrip, 'day').rangeReturn.periods, [5, 9, 20, 30]);
  assert.deepEqual(p.resolveParameters(roundTrip, '60').rangeReturn.periods, [20, 36, 80, 120]);
  assert.throws(() => p.applyParameters(settings, 'day', { rangeReturn: { periods: [5, 20] } }), /4组/);
});

test('three-window saved return settings retain custom values and gain a converted 30-day window', () => {
  const old = indicators.defaults();
  old.dailyParameters.rangeReturn.periods = [3, 9, 20];
  old.periodOverrides = { '30': { rangeReturn: { periods: [2, 6, 12] } }, week: { rangeReturn: { periods: [1, 2, 4] } } };
  const settings = indicators.normalizeSettings(old);
  assert.deepEqual(settings.dailyParameters.rangeReturn.periods, [3, 9, 20, 30]);
  assert.deepEqual(settings.periodOverrides['30'].rangeReturn.periods, [2, 6, 12, 240]);
  assert.deepEqual(settings.periodOverrides.week.rangeReturn.periods, [1, 2, 4, 6]);
  assert.deepEqual(old.dailyParameters.rangeReturn.periods, [3, 9, 20]);
  assert.deepEqual(indicators.normalizeSettings(settings), settings);
});

test('indicator periods follow daily trading duration except explicit current-bar channels', () => {
  const settings = indicators.defaults();
  const expectedMA20 = { '5': 960, '15': 320, '30': 160, '60': 80, '120': 40, day: 20, week: 4, month: 1, cycle: 20 };
  for (const [period, ratio] of Object.entries(p.ratios)) {
    const resolved = p.resolveParameters(settings, period);
    assert.equal(resolved.ma.periods[2], expectedMA20[period]);
    for (const [group, definition] of Object.entries(p.definitions)) {
      for (const [key, info] of Object.entries(definition.fields)) {
        const convert = n => info.type === 'number' || definition.barPeriods ? n : Math.max(info.minimum, Math.round(n * ratio));
        const base = settings.dailyParameters[group][key];
        assert.deepEqual(resolved[group][key], Array.isArray(base) ? base.map(convert) : convert(base));
      }
    }
  }
  assert.deepEqual(p.resolveParameters(settings, '30').macd, { fast: 96, slow: 208, signal: 72 });
  assert.deepEqual(p.resolveParameters(settings, 'week').ma.periods, [1, 2, 4, 12]);
  assert.equal(p.resolveParameters(settings, 'month').regression.period, 2);
  settings.dailyParameters.macd = { fast: 1, slow: 2, signal: 1 };
  assert.deepEqual(p.resolveParameters(settings, 'month').macd, { fast: 1, slow: 2, signal: 1 });
  settings.dailyParameters.macd = { fast: 245, slow: 246, signal: 9 };
  assert.deepEqual(p.resolveParameters(settings, 'week').macd, { fast: 49, slow: 50, signal: 2 });
});

test('overrides are isolated and applying a daily baseline atomically clears every timeframe and group', () => {
  let settings = indicators.defaults();
  settings = p.applyParameters(settings, '30', { ma: { periods: [3, 8] }, rsi: { periods: [7] } });
  settings = p.applyParameters(settings, '60', { macd: { fast: 5, slow: 20, signal: 7 } });
  assert.deepEqual(p.resolveParameters(settings, '30').ma.periods, [3, 8]);
  assert.deepEqual(p.resolveParameters(settings, '60').ma.periods, [20, 40, 80, 240]);
  assert.deepEqual(settings.dailyParameters.ma.periods, [5, 10, 20, 60]);
  const snapshot = JSON.stringify(settings);
  assert.throws(() => p.applyParameters(settings, 'day', { ma: { periods: [10] }, macd: { fast: 20, slow: 10, signal: 9 } }), /慢周期/);
  assert.equal(JSON.stringify(settings), snapshot);
  const reset = p.clearOverrides(settings, '30');
  assert.equal(reset.periodOverrides['30'], undefined);
  assert.equal(reset.periodOverrides['60'].macd.fast, 5);
  const roundTrip = indicators.normalizeSettings(JSON.parse(snapshot));
  assert.deepEqual(roundTrip.periodOverrides, settings.periodOverrides);
  settings = p.applyParameters(settings, 'day', { ma: { periods: [10, 20] } });
  assert.deepEqual(settings.periodOverrides, {});
  assert.deepEqual(p.resolveParameters(settings, '5').ma.periods, [480, 960]);
  assert.deepEqual(p.resolveParameters(settings, '30').rsi.periods, [48, 96, 192]);
});

test('legacy parameters migrate to daily values and only versioned valid overrides are accepted', () => {
  const legacy = { overlays: ['sma', 'regression', 'vwma'], periods: [20, 5, 5], regressionPeriod: 30,
    vwmaPeriods: [15, 5], subIndicator: 'macd', colorMode: 'previousLow' };
  const migrated = indicators.normalizeSettings(legacy);
  assert.equal(migrated.version, 4);
  assert.deepEqual(migrated.dailyParameters.ma.periods, [5, 20]);
  assert.deepEqual(migrated.dailyParameters.regression, { period: 30, period2: 60 });
  assert.deepEqual(migrated.dailyParameters.vwma.periods, [5, 15]);
  assert.deepEqual(migrated.dailyParameters.macd, { fast: 12, slow: 26, signal: 9 });
  assert.deepEqual(migrated.periodOverrides, {});
  assert.deepEqual(p.resolveParameters(migrated, '30').ma.periods, [40, 160]);
  for (const periods of [[], [0], [251], [2.5], ['20'], Array(9).fill(1)]) {
    assert.throws(() => indicators.normalizeSettings({ ...legacy, periods }), /周期/);
  }
  for (const period of ['10', 'day']) assert.throws(() => p.normalizeOverrides({ [period]: { rsi: { periods: [10] } } }), /周期/);
  assert.throws(() => p.applyParameters(migrated, '5', { rsi: { periods: [12001] } }), /12000/);
  assert.throws(() => p.normalizeOverrides({ '30': { invented: { period: 1 } } }), /无效/);
  const longest = p.applyParameters(migrated, 'day', { ma: { periods: [250] } });
  assert.deepEqual(p.resolveParameters(longest, '5').ma.periods, [12000]);
  assert.deepEqual(indicators.normalizeSettings(p.applyParameters(longest, '5', { ma: { periods: [12000] } })).periodOverrides['5'].ma.periods, [12000]);
});

test('monthly duplicate lines merge while BBI retains four term weights', () => {
  const settings = { ...indicators.defaults(), overlays: ['sma', 'gmma', 'regression', 'vwma', 'bbi'], subIndicator: 'bias' };
  const bars = [10, 20, 30, 40].map(c => ({ c, h: c, l: c, v: 1 }));
  const data = indicators.calculate(bars, settings, { period: 'month' });
  assert.deepEqual(data.parameters.bbi.periods, [1, 1, 1, 1]);
  assert.equal(data.overlays.filter(line => line.key.startsWith('sma')).length, 2);
  assert.equal(data.overlays.filter(line => line.key.startsWith('gmmaShort')).length, 1);
  assert.equal(data.overlays.filter(line => line.key.startsWith('regression')).length, 2); // 2 and 3
  assert.equal(data.sub.lines.length, 1);
  const custom = p.applyParameters(settings, 'month', { bbi: { periods: [1, 1, 1, 2] }, regression: { period: 2, period2: 2 } });
  const calculated = indicators.calculate(bars, custom, { period: 'month' });
  near(calculated.overlays.find(line => line.key === 'bbi').values[1], (20 * 3 + 15) / 4);
  assert.equal(calculated.overlays.filter(line => line.key.startsWith('regression')).length, 1);
});

test('all overlay and sub calculations use effective parameters without changing thresholds or date semantics', () => {
  const bars = Array.from({ length: 300 }, (_, i) => ({ c: 20 + Math.sin(i / 3), h: 22 + Math.sin(i / 3), l: 18 + Math.sin(i / 3), v: 100 + i }));
  const settings = { ...indicators.defaults(), overlays: Object.keys(indicators.overlayNames) };
  const customGroups = Object.fromEntries(Object.entries(p.defaults()).map(([group, fields]) => [group,
    Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, p.definitions[group].fields[key].type === 'number' ? value : Array.isArray(value) ? value.map(() => 3) : key === 'slow' ? 4 : 3]))]));
  customGroups.stall.lookback = 5;
  const custom = p.applyParameters(settings, '30', customGroups);
  const checks = { rsi: indicators.rsi(bars.map(b => b.c), 3), cci: indicators.cci(bars, 3), wr: indicators.williams(bars, 3),
    atr: indicators.atr(bars, 3), mfi: indicators.mfi(bars, 3), cmf: indicators.cmf(bars, 3),
    roc: indicators.roc(bars.map(b => b.c), 3), mtm: indicators.mtm(bars.map(b => b.c), 3), psy: indicators.psy(bars.map(b => b.c), 3) };
  for (const kind of Object.keys(indicators.subNames)) {
    const config = { ...custom, subIndicator: kind };
    const prefix = indicators.calculate(bars.slice(0, 250), config), full = indicators.calculate(bars, config);
    for (const line of full.overlays) assert.deepEqual(line.values.slice(0, 250), prefix.overlays.find(other => other.key === line.key).values);
    for (const line of full.sub.lines) assert.deepEqual(line.values.slice(0, 250), prefix.sub.lines.find(other => other.key === line.key).values);
    if (checks[kind]) assert.deepEqual(full.sub.lines[0].values, checks[kind]);
    if (kind === 'macd') assert.deepEqual(full.sub.histogram, indicators.macd(bars.map(b => b.c), 3, 4, 3).histogram);
    if (kind === 'kdj') assert.deepEqual(full.sub.lines[0].values, indicators.kdj(bars, 3, 3, 3).k);
    if (kind === 'dmi') assert.deepEqual(full.sub.lines[0].values, indicators.dmi(bars, 3).pdi);
    if (kind === 'trix') assert.deepEqual(full.sub.lines[0].values, indicators.trix(bars.map(b => b.c), 3, 3).trix);
  }
  assert.deepEqual(indicators.calculate(bars, { ...custom, subIndicator: 'rsi' }).sub.references, [30, 50, 70]);
});

test('long rolling windows stay stable, causal and restart fully after missing data', () => {
  const values = Array.from({ length: 1700 }, (_, i) => 10.1 + i * .01 + Math.sin(i / 8));
  for (const period of [1, 3, 257, 960, 12000]) {
    const average = indicators.sma(values, period), weighted = indicators.wma(values, period), bands = indicators.boll(values, period);
    for (const i of [period - 1, period, period * 2 - 1, 1699].filter(i => i >= 0 && i < values.length && i >= period - 1)) {
      const window = values.slice(i - period + 1, i + 1), mean = window.reduce((a, b) => a + b) / period;
      near(average[i], mean); near(weighted[i], window.reduce((a, b, j) => a + b * (j + 1), 0) / (period * (period + 1) / 2));
      near(bands.upper[i], mean + 2 * Math.sqrt(window.reduce((a, b) => a + (b - mean) ** 2, 0) / period));
      if (period > 1) {
        const center = (period - 1) / 2, slope = window.reduce((a, b, j) => a + (j - center) * (b - mean), 0) / (period * (period ** 2 - 1) / 12);
        near(indicators.regression(values, period)[i], mean + slope * center);
      }
    }
    if (period > values.length) assert.ok(average.every(value => value === null));
  }
  const flat = Array(12010).fill(10.1);
  for (const calculate of [indicators.sma, indicators.wma, indicators.regression]) assert.equal(calculate(flat, 12000).at(-1), 10.1);
  assert.equal(indicators.boll(flat, 12000).upper.at(-1), 10.1);
  const broken = [...values.slice(0, 1000), null, ...values];
  for (const calculate of [indicators.sma, indicators.wma, indicators.regression]) {
    assert.ok(calculate(broken, 960).slice(1000, 1960).every(value => value === null));
    assert.deepEqual(calculate(values.slice(0, 1400), 960), calculate(values, 960).slice(0, 1400));
  }
});

test('v3 preserves every legacy oscillator period, isolated override and input snapshot', () => {
  const old = { ...indicators.defaults(), version: 2, subIndicator: 'rsi' };
  old.dailyParameters.rsi = { period: 7 }; old.dailyParameters.wr = { period: 19 };
  delete old.dailyParameters.volume; delete old.dailyParameters.obv;
  old.periodOverrides = { '30': { rsi: { period: 23 }, wr: { period: 41 } }, week: { rsi: { period: 9 } } };
  delete old.subDisplay;
  const snapshot = JSON.stringify(old), migrated = indicators.normalizeSettings(old);
  assert.equal(migrated.version, 4);
  assert.deepEqual(migrated.dailyParameters.rsi, { periods: [7] });
  assert.deepEqual(migrated.dailyParameters.wr, { periods: [19] });
  assert.deepEqual(migrated.periodOverrides['30'], { rsi: { periods: [23] }, wr: { periods: [41] } });
  assert.deepEqual(migrated.periodOverrides.week.rsi, { periods: [9] });
  assert.deepEqual(migrated.subDisplay, { references: true, states: true });
  assert.equal(JSON.stringify(old), snapshot);
  assert.deepEqual(indicators.normalizeSettings(migrated), migrated);
  const implicit = indicators.normalizeSettings({ ...old, dailyParameters: {} });
  assert.deepEqual(implicit.dailyParameters.rsi.periods, [14]); assert.deepEqual(implicit.dailyParameters.wr.periods, [14]);
  const bars = Array.from({ length: 80 }, (_, i) => ({ c: 10 + Math.sin(i), h: 12, l: 8, v: 100 }));
  assert.deepEqual(indicators.calculate(bars, migrated).sub.lines[0].values, indicators.rsi(bars.map(b => b.c), 23));
  assert.throws(() => indicators.normalizeSettings({ ...old, dailyParameters: null }), /无效/);
  assert.throws(() => indicators.normalizeSettings({ ...old, periodOverrides: { '30': null } }), /无效/);
});

test('new volume and multi-oscillator groups scale, merge repeated converted lines and validate without changing thresholds', () => {
  const settings = indicators.defaults(), bars = Array.from({ length: 1600 }, (_, i) => ({ c: 100 + i, h: 101 + i, l: 99 + i, v: 10 + i }));
  for (const [period, ratio] of Object.entries(p.ratios)) {
    for (const kind of ['volume', 'rsi', 'wr']) {
      const data = indicators.calculate(bars, { ...settings, subIndicator: kind }, { period });
      const periods = [...new Set(settings.dailyParameters[kind].periods.map(n => Math.max(1, Math.round(n * ratio))))];
      assert.equal(data.sub.lines.length, periods.length);
      if (kind === 'volume') periods.forEach((n, i) => near(data.sub.lines[i].values.at(-1), 1609 - (n - 1) / 2));
      else if (kind === 'rsi') assert.ok(data.sub.lines.every(line => line.values.at(-1) === 100));
    }
  }
  for (const kind of ['rsi', 'wr', 'volume']) {
    for (const periods of [[], [0], [1.5], [1, 2, 3, 4, 5]]) assert.throws(() => p.applyParameters(settings, 'day', { [kind]: { periods } }), /周期/);
  }
  assert.throws(() => indicators.normalizeSettings({ ...settings, subDisplay: { references: 'true', states: true } }), /副图/);
});
