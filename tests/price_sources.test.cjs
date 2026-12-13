const test = require('node:test');
const assert = require('node:assert/strict');
const p = require('../frontend/indicator-parameters.js');
const chart = require('../frontend/chart-indicators.js');
const stats = require('../frontend/indicator-stats-core.js');
const engine = require('../frontend/trading-engine.js');

const bars = Array.from({ length: 180 }, (_, i) => {
  const c = 40 + Math.sin(i / 3) * 5 + i / 10;
  return { date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), time: '15:00',
    o: c + Math.cos(i) * 3, h: c + 8 + Math.sin(i), l: c - 7, c, v: 100 + i % 7, amount: 1000 + i,
    previousClose: c - 1, previousOpen: c - 2, previousHigh: c + 4, previousLow: c - 10 };
});
const config = (source, overrides = {}) => ({ default: source, overrides });
const settings = (source = 'original', overrides = {}) => ({ ...chart.defaults(), priceSources: config(source, overrides) });
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-8, `${a} != ${b}`);

test('price roles inherit globally, preserve high/low definitions and never enter period conversion', () => {
  const s = settings('open', { ema: { price: 'original' }, kdj: { high: 'inherit' }, regression: { price2: 'low' } });
  assert.equal(p.resolvePriceSource(s, 'sma'), 'open');
  assert.equal(p.resolvePriceSource(s, 'ema'), 'close');
  assert.equal(p.resolvePriceSource(s, 'kdj', 'high'), 'open');
  assert.equal(p.resolvePriceSource(s, 'kdj', 'low'), 'low');
  assert.equal(p.resolvePriceSource(s, 'recordHigh'), 'open');
  assert.equal(p.resolvePriceSource(s, 'regression', 'price2'), 'low');
  for (const period of Object.keys(p.periodNames)) assert.deepEqual(p.resolveParameters(s, period), p.resolveParameters(chart.defaults(), period));
  assert.deepEqual(chart.normalizeSettings(s).priceSources, p.normalizePriceSources(s.priceSources));
  const old = chart.defaults(); delete old.priceSources;
  assert.deepEqual(chart.normalizeSettings(old).priceSources, p.defaultPriceSources());
  for (const value of [null, [], { default: null }, { default: 'inherit' }, { default: 'c' }, { unknown: 'close' },
    { overrides: { missing: { price: 'high' } } }, { overrides: { kdj: { highest: 'high' } } }, { overrides: { kdj: { high: null } } }, { overrides: { sma: { price: ['high'] } } }]) {
    assert.throws(() => p.normalizePriceSources(value), /价格|来源/);
  }
});

test('four distinct sources drive chart, statistics and strategies with per-kind isolation', () => {
  const original = structuredClone(bars);
  for (const source of ['high', 'low', 'open', 'close']) {
    const s = settings(source, { gmma: { price: 'low' }, ema: { price: 'original' } });
    s.overlays = ['sma', 'ema', 'gmma', 'vwma', 'bbi', 'boll', 'donchian'];
    const values = bars.map(bar => bar[p.priceFields[source]]), drawn = chart.calculate(bars, s, { period: 'day' });
    near(drawn.overlays.find(line => line.key === 'sma5').values.at(-1), values.slice(-5).reduce((a, b) => a + b) / 5);
    const strategy = engine.template('ma'); strategy.parameters = { dailyParameters: s.dailyParameters, periodOverrides: {}, priceSources: s.priceSources };
    const keys = engine.catalog(strategy).filter(row => row.kind !== 'price' && !['market', 'industry', 'higher'].includes(row.kind)).map(row => row.key);
    const series = {};
    for (let i = 0; i < keys.length; i += 8) {
      strategy.entry.conditions = keys.slice(i, i + 8).map(left => ({ left, operator: 'gt', right: { value: 0 } }));
      Object.assign(series, engine.collectSeries(bars, strategy, 'day'));
    }
    assert.deepEqual(series['sma:0'], drawn.overlays.find(line => line.key === 'sma5').values);
    assert.deepEqual(series['ema:0'], chart.ema(bars.map(bar => bar.c), 5));
    assert.deepEqual(series['gmma:short0'], chart.ema(bars.map(bar => bar.l), 3));
    for (const kind of ['macd', 'kdj', 'rsi', 'cci', 'wr', 'obv', 'atr', 'bias', 'dmi', 'roc', 'mtm', 'trix', 'mfi', 'cmf', 'psy', 'rangeReturn']) {
      const sub = chart.calculateSub(bars, { ...s, subIndicator: kind }, { period: 'day' });
      const key = { macd: 'macd:dif', kdj: 'kdj:k', rsi: 'rsi:0', wr: 'wr:0', obv: 'obv:value', bias: 'bias:0', dmi: 'dmi:pdi', rangeReturn: 'rangeReturn:0' }[kind] || kind + ':value';
      const actual = kind === 'rangeReturn' ? sub.histograms[0].values : sub.lines[0].values;
      assert.deepEqual(series[key], actual, source + ' ' + key);
      if (kind !== 'atr') {
        const id = ['rsi', 'wr', 'bias', 'rangeReturn'].includes(kind) ? kind + ':' + s.dailyParameters[kind].periods[0] : kind;
        const result = stats.calculate({ bars, parameters: s, metricIds: [id] });
        const value = result.values[id][{ macd: 'DIF', kdj: 'K', obv: 'OBV', dmi: '+DI', roc: 'ROC', mtm: 'MTM', trix: 'TRIX', psy: 'PSY' }[kind] || '指标值'];
        near(value, actual.at(-1));
      }
    }
    const { priceSources, ...legacy } = s;
    assert.deepEqual(bars, original); // No consumer mutates raw bars.
    assert.deepEqual(chart.calculate(bars, { ...legacy, priceSources: config('original') }).overlays,
      chart.calculate(bars, legacy).overlays);
  }
});

test('same-period regression lines compare distinct sources; identical effective lines merge', () => {
  const s = settings('high', { regression: { price2: 'low' } });
  s.dailyParameters.regression = { period: 3, period2: 3 }; s.overlays = ['regression'];
  const drawn = chart.calculate(bars, s, { period: 'day' });
  assert.equal(drawn.overlays.length, 2);
  const result = stats.calculate({ bars, parameters: s, metricIds: ['regression'] });
  assert.ok(result.states.regression.at(-1) & stats.bits.bull);
  const strategy = engine.template('regression'); strategy.parameters = s;
  const series = engine.collectSeries(bars, strategy, 'day');
  assert.deepEqual(series['regression:0'], drawn.overlays[0].values);
  assert.deepEqual(series['regression:1'], drawn.overlays[1].values);
  s.priceSources.overrides.regression.price2 = 'high';
  assert.equal(chart.calculate(bars, s, { period: 'day' }).overlays.length, 1);
  assert.equal(stats.calculate({ bars, parameters: s, metricIds: ['regression'] }).states.regression.at(-1), 0);
  s.dailyParameters.regression = { period: 7, period2: 3 };
  assert.deepEqual(engine.catalog(strategy).filter(row => row.kind === 'regression').map(row => row.lookback), [3, 7]);
});

test('new high/low compare strict previous same-source samples and retain literal price conditions', () => {
  const rows = [10, 11, 12, 12, 13, 9].map((o, i) => ({ ...bars[i], o, h: 100, l: 1, c: 50, v: 100 }));
  const s = settings('open'); s.records.priceRanges = { high: { min: 3, max: 20 }, low: { min: 3, max: 20 } };
  const result = stats.calculate({ bars: rows, parameters: s, lookbacks: [3], metricIds: ['record:3'] });
  assert.equal(result.states['record:3'][3] & stats.bits.high, 0);
  assert.ok(result.states['record:3'][4] & stats.bits.high);
  assert.ok(result.states['record:3'][5] & stats.bits.low);
  const records = chart.priceRecords(rows, s.records, ['15:00'], s);
  assert.equal(records[3].high, null); assert.equal(records[4].high, 4); assert.equal(records[5].low, 5);
  const strategy = engine.template('breakout'); strategy.parameters = s;
  strategy.parameters.dailyParameters.ma.periods = [3, 4];
  strategy.entry.conditions.push({ left: 'price:c', operator: 'gt', right: { value: 0 } });
  const series = engine.collectSeries(rows, strategy, 'day');
  assert.deepEqual(series['price:selected'], rows.map(row => row.o));
  assert.deepEqual(series['price:c'], rows.map(row => row.c));
  assert.equal(series['highest:1'][4], 12);
  assert.equal(series['lowest:0'][5], 12);
  const imported = engine.normalizeStrategy({ ...strategy, entry: { mode: 'all', conditions: [{ left: 'price:c', operator: 'gt', right: { value: 5 } }] } });
  assert.equal(imported.entry.conditions[0].left, 'price:c');
});

test('missing selected fields, inverted roles and insufficient history leave holes without clamping', () => {
  const rows = bars.slice(0, 12).map(row => ({ ...row })), s = settings('open', { kdj: { high: 'low', low: 'high' } });
  s.dailyParameters.kdj = { period: 2, k: 1, d: 1 };
  const sub = chart.calculateSub(rows, { ...s, subIndicator: 'kdj' }, { period: 'day' });
  assert.ok(sub.lines.every(line => line.values.every(value => value === null)));
  assert.match(sub.warnings[0], /高价输入低于低价/);
  assert.equal(stats.calculate({ bars: rows, parameters: s, metricIds: ['kdj'] }).states.kdj.at(-1), 0);
  const strategy = engine.template('kdj'); strategy.parameters = s;
  assert.ok(engine.collectSeries(rows, strategy, 'day')['kdj:k'].every(value => value === null));
  rows[7].o = null; s.priceSources = config('open'); s.dailyParameters.ma.periods = [2]; s.overlays = ['sma'];
  const average = chart.calculate(rows, s, { period: 'day' }).overlays[0].values;
  assert.equal(average[7], null); assert.equal(average[8], null); assert.ok(Number.isFinite(average[9]));
  const atr = chart.calculateSub(bars, { ...s, subIndicator: 'atr' }, { period: 'day' });
  assert.equal(atr.states.at(-1).metrics.find(row => row.key === 'atrPercent').label, 'ATR/开盘');
  s.priceSources = config('high', { kdj: { high: 'open', low: 'low' } });
  rows.forEach(row => { row.o = row.c; });
  assert.ok(chart.calculateSub(rows, { ...s, subIndicator: 'kdj' }, { period: 'day' }).lines[0].values.at(-1) > 100);
});

test('whole candle colors share selected values, preserve opening presets and require exact history', () => {
  const s = { ...settings('low'), colorStyle: 'whole' };
  const drawn = chart.calculate(bars, s, { period: 'day' });
  assert.equal(drawn.references[10].comparisonValue, bars[10].l);
  assert.equal(drawn.references[10].value, bars[10].previousClose);
  const segments = chart.calculate(bars, { ...s, colorStyle: 'segments' }, { period: 'day' });
  assert.equal(Object.hasOwn(segments.references[10], 'comparisonValue'), false);
  const opening = chart.calculate(bars, { ...s, colorMode: 'openVsPreviousOpen' }, { period: 'day' });
  assert.equal(opening.references[10].comparisonValue, bars[10].o);
  const missing = [{ ...bars[0], previousOpen: null }];
  assert.equal(chart.calculateSub(missing, { ...s, priceSources: config('open'), subIndicator: 'rangeReturn' }, { period: 'day' }).dailyHistogram.values[0], null);
  const previous = chart.calculateSub([bars[0]], { ...s, priceSources: config('open'), subIndicator: 'rangeReturn' }, { period: 'week' }).dailyHistogram.values[0];
  near(previous, (bars[0].o / bars[0].previousOpen - 1) * 100);
});

test('prepared strategy caches isolate sources, roles, periods and composite dependencies', () => {
  const strategy = engine.template('volumePullback'), prepared = { seriesCache: new Map() };
  strategy.entry.conditions.push({ left: 'gmma:short0', operator: 'gt', right: { series: 'ema:0' } });
  strategy.parameters.priceSources = config('high', { gmma: { price: 'low' }, pullback: { price: 'open' } });
  const first = engine.collectSeries(bars, strategy, 'day', prepared);
  strategy.parameters.priceSources = config('low', { gmma: { price: 'high' } });
  const second = engine.collectSeries(bars, strategy, 'day', prepared);
  assert.notDeepEqual(first['sma:0'], second['sma:0']);
  assert.deepEqual(second['gmma:short0'], chart.ema(bars.map(bar => bar.h), 3));
  assert.deepEqual(second, engine.collectSeries(bars, strategy, 'day'));
  assert.deepEqual(engine.collectSeries(bars, strategy, 'week', prepared), engine.collectSeries(bars, strategy, 'week'));
});

test('every timeframe keeps the chosen price while converting only its numerical window', () => {
  const s = settings('open'); s.overlays = ['sma']; s.dailyParameters.ma.periods = [1];
  s.periodOverrides = { '30': { ma: { periods: [3] } } };
  const strategy = engine.template('ma'); strategy.parameters = s;
  strategy.entry.conditions = [{ left: 'sma:0', operator: 'gt', right: { value: 0 } }]; strategy.exit.conditions = [];
  for (const period of Object.keys(p.periodNames)) {
    const n = p.resolveParameters(s, period).ma.periods[0], expected = bars.slice(-n).reduce((sum, bar) => sum + bar.o, 0) / n;
    const drawn = chart.calculate(bars, s, { period }).overlays[0].values;
    near(drawn.at(-1), expected);
    assert.deepEqual(engine.collectSeries(bars, strategy, period)['sma:0'], drawn);
  }
});

test('composite volatility signals use their own roles and keep invalid high windows empty', () => {
  const s = settings('open', { atr: { price: 'low' }, supertrend: { high: 'close' }, chandelier: { high: 'close' } });
  const strategy = engine.template('supertrend'); strategy.parameters = s;
  strategy.entry.conditions = ['supertrend:line', 'chandelier:line', 'atr:value'].map(left => ({ left, operator: 'gt', right: { value: 0 } }));
  const series = engine.collectSeries(bars, strategy, 'day');
  const input = bars.map(bar => ({ ...bar, h: bar.c, c: bar.o, previousClose: bar.previousOpen, previousPeriodClose: null }));
  assert.deepEqual(series['supertrend:line'], chart.supertrend(input, 10, 3).line);
  assert.deepEqual(series['chandelier:line'], chart.chandelier(input, 22, 14, 3));
  const damaged = input.map(row => ({ ...row })); damaged[30].h = damaged[30].c = null;
  const values = chart.chandelier(damaged, 22, 2, 3);
  assert.ok(values.slice(30, 52).every(value => value === null));
  assert.ok(Number.isFinite(values[52]));
});

test('search does not merge saved strategies that use different prices for the same rule', () => {
  const first = engine.template('ma'), second = structuredClone(first);
  second.name = '开盘均线'; second.parameters.priceSources = config('open');
  const candidates = engine.searchCandidates(first, [second], { depth: 'quick' });
  assert.ok(candidates.some(row => row.name === second.name && row.strategy.parameters.priceSources.default === 'open'));
});
