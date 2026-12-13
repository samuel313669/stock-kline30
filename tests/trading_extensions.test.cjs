const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../frontend/trading-engine.js');
const indicators = require('../frontend/chart-indicators.js');
const parameters = require('../frontend/indicator-parameters.js');
const { referenceDataFor } = require('./trading-fixture.cjs');
const barsFor = prices => prices.map((c, i) => ({ date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), time: '15:00', o: c, h: c + .5, l: c - .5, c, v: 100 }));
const signalIndices = result => result.signals.map(row => [row.type, row.index, row.executionIndex]);

test('Supertrend initializes after Wilder ATR warmup and recursively flips without first-bar trades', () => {
  const bars = barsFor([10, 10, 12, 14, 10, 8, 12, 15]);
  const values = indicators.supertrend(bars, 2, 1);
  assert.deepEqual(values.direction, [null, -1, 1, 1, -1, -1, 1, 1]);
  assert.equal(values.line[2], 10.25); assert.equal(values.line[3], 11.875);
  const strategy = engine.template('supertrend'); strategy.parameters.dailyParameters.supertrend = { period: 2, multiplier: 1 };
  assert.deepEqual(signalIndices(engine.runBacktest({ bars, strategy })), [['buy', 2, 3], ['sell', 4, 5], ['buy', 6, 7]]);
  const prefix = indicators.supertrend(bars.slice(0, 5), 2, 1);
  bars[7].c = bars[7].h = 99;
  assert.deepEqual(indicators.supertrend(bars, 2, 1).line.slice(0, 5), prefix.line);
});

test('Chandelier includes the current rolling high, retains its intrinsic exit without optional stops and reverses normally', () => {
  const bars = barsFor([10, 10, 10, 12, 14, 10, 9]), strategy = engine.template('chandelierBreak');
  strategy.parameters.dailyParameters.ma.periods = [2];
  strategy.parameters.dailyParameters.chandelier = { period: 3, atrPeriod: 2, multiplier: 1 };
  strategy.risk.takeProfit = 90;
  const result = engine.runBacktest({ bars, strategy }), without = engine.runBacktest({ bars, strategy: engine.withoutExitControls(strategy) });
  assert.equal(result.series['chandelier:line'][2], 9.5);
  assert.deepEqual(signalIndices(result), [['buy', 3, 4], ['sell', 5, 6]]);
  assert.deepEqual(signalIndices(without), signalIndices(result)); assert.equal(result.trades[0].reason, '卖出条件');
  assert.deepEqual(engine.reverseStrategy(strategy).entry, strategy.exit);
});

test('volume pullback arms on prior shrinking volume only, expires and invalidates below the long MA', () => {
  const bars = barsFor([10, 11, 12, 13, 12.5, 14, 15]), strategy = engine.template('volumePullback');
  strategy.parameters.dailyParameters.ma.periods = [2, 4];
  strategy.parameters.dailyParameters.pullback = { window: 2, volumePeriod: 2, near: 10, shrink: .7, expand: 1.5 };
  bars[4].v = 50; bars[5].v = 200;
  const result = engine.runBacktest({ bars, strategy });
  assert.equal(result.series['pullback:entry'][4], 0); assert.equal(result.series['pullback:entry'][5], 1);
  assert.equal(result.trades[0].buyIndex, 6);
  const old = engine.runBacktest({ bars: bars.slice(0, 5), strategy });
  assert.deepEqual(result.curve.slice(0, 5), old.curve);
  const invalid = barsFor([10, 11, 12, 13, 12.5, 9, 14, 15]); invalid[4].v = 50; invalid[6].v = 200;
  assert.equal(engine.runBacktest({ bars: invalid, strategy }).series['pullback:entry'][6], 0);
  const expired = barsFor([10, 11, 12, 13, 12.5, 12.5, 12.5, 14, 15]); expired[4].v = 50; expired[7].v = 200;
  assert.equal(engine.runBacktest({ bars: expired, strategy }).series['pullback:entry'][7], 0);
});

test('Bollinger squeeze requires prior minimum history and later volume-confirmed breakout', () => {
  const bars = barsFor([10, 11, 9, 11, 10, 10, 10, 10, 10, 10, 10, 10, 15, 16]), strategy = engine.template('squeezeBreak');
  strategy.parameters.dailyParameters.boll.period = 6;
  strategy.parameters.dailyParameters.squeeze = { lookback: 3, window: 2, tolerance: 1.2, volumePeriod: 2, expand: 1.2 };
  bars[12].v = 200;
  const result = engine.runBacktest({ bars, strategy });
  assert.equal(result.series['squeeze:entry'][12], 1); assert.equal(result.trades[0].buyIndex, 13);
  bars[12].v = 100;
  assert.equal(engine.runBacktest({ bars, strategy }).series['squeeze:entry'][12], 0);
});

test('new reversion and momentum rules trigger at their crossings and expose all parameter dependencies', () => {
  const bias = engine.template('biasReversion'); bias.parameters.dailyParameters.bias.periods = [1, 2, 3];
  const bars = barsFor([10, 10, 7, 8, 10]);
  assert.equal(engine.runBacktest({ bars, strategy: bias }).signals[0].index, 3);
  const groups = kind => [...new Set(engine.catalog(engine.template(kind)).filter(row => engine.usedKeys(engine.template(kind)).includes(row.key)).map(row => row.group).filter(Boolean))];
  assert.deepEqual(groups('volumePullback').sort(), ['ma', 'pullback']);
  assert.deepEqual(groups('squeezeBreak').sort(), ['boll', 'squeeze']);
  const rebound = engine.template('rsiBollReversion'); assert.equal(rebound.exit.mode, 'any');
  const momentum = engine.template('rangeMomentum'); assert.equal(momentum.entry.conditions.length, 3); assert.equal(momentum.exit.mode, 'any');
});

test('trend pullback, RSI plus BOLL and multi-period momentum execute their confirmed rebound signals', () => {
  const trend = engine.template('trendPullback'); trend.parameters.dailyParameters.ma.periods = [2, 4];
  assert.deepEqual(signalIndices(engine.runBacktest({ bars: barsFor([10, 11, 12, 13, 12.5, 14, 15]), strategy: trend })), [['buy', 5, 6]]);
  const rebound = engine.template('rsiBollReversion'); rebound.parameters.dailyParameters.boll.period = 6; rebound.parameters.dailyParameters.rsi.periods = [2];
  assert.deepEqual(signalIndices(engine.runBacktest({ bars: barsFor([10, 10, 10, 10, 10, 10, 7, 7.2, 7.5, 8, 9, 9.2]), strategy: rebound })), [['buy', 7, 8], ['sell', 10, 11]]);
  const prices = [...Array.from({ length: 40 }, (_, i) => 10 + i * .1), 13.4, 14, 14.1, 12, 12.1];
  assert.deepEqual(signalIndices(engine.runBacktest({ bars: barsFor(prices), strategy: engine.template('rangeMomentum') })), [['buy', 41, 42], ['sell', 43, 44]]);
});

test('decimal fields survive migration, stay unscaled and are individually tuned with two decimals', () => {
  const settings = indicators.defaults();
  delete settings.dailyParameters.supertrend;
  const restored = indicators.normalizeSettings(settings);
  assert.equal(restored.dailyParameters.supertrend.multiplier, 3);
  for (const period of ['5', '30', 'day', 'week', 'month']) {
    const p = parameters.resolveParameters(restored, period);
    assert.equal(p.supertrend.multiplier, 3); assert.equal(p.pullback.shrink, .7);
  }
  const rows = engine.searchCandidates(engine.template('supertrend')).filter(row => row.source === '当前策略');
  assert.ok(rows.some(row => row.strategy.parameters.dailyParameters.supertrend.multiplier === 2.25));
  assert.ok(rows.some(row => row.strategy.parameters.dailyParameters.supertrend.multiplier === 3.75));
  assert.ok(rows.filter(row => row.variant.startsWith('周期×')).every(row => row.strategy.parameters.dailyParameters.supertrend.multiplier === 3));
  assert.throws(() => parameters.normalizeGroup('pullback', { ...restored.dailyParameters.pullback, shrink: 1 }, 250), /缩量/);
});

test('reference parameter conversion and tuning use the reference frame rather than the main minute frame', () => {
  const strategy = engine.template('timeframeResonance');
  assert.deepEqual(engine.resolveStrategyParameters(strategy.parameters, 'day').frameTrend, { fast: 4, slow: 12 });
  assert.deepEqual(engine.resolveStrategyParameters(strategy.parameters, 'week').frameTrend, { fast: 1, slow: 3 });
  strategy.parameters.periodOverrides.week = { frameTrend: { fast: 3, slow: 9 } };
  const rows = engine.searchCandidates(strategy, [], { depth: 'tune' }, 'day').filter(row => row.source === '当前策略');
  assert.ok(rows.some(row => row.strategy.parameters.periodOverrides.week.frameTrend.fast === 2));
  assert.ok(rows.every(row => row.strategy.parameters.dailyParameters.frameTrend.fast === 20));
  assert.equal(engine.resolveStrategyParameters(engine.template('indexResonance').parameters, '5').indexTrend.fast, 20);
});

test('minute references use only completed daily candles and do not carry a missing reference day', () => {
  const daily = barsFor([10, 11, 12, 13]), bars = [
    { ...daily[1], time: '10:00' }, { ...daily[1], time: '15:00' },
    { ...daily[2], time: '10:00' }, { ...daily[2], time: '15:00' }
  ];
  const strategy = engine.template('indexResonance'); strategy.parameters.dailyParameters.indexTrend = { fast: 1, slow: 2 };
  const data = referenceDataFor(daily), result = engine.runBacktest({ bars, strategy, period: '30', referenceData: data });
  assert.deepEqual(result.series['market:fast'], [10, 11, 11, 12]);
  data.references.market.bars = daily.filter(row => row.date !== daily[1].date);
  const missing = engine.runBacktest({ bars, strategy, period: '30', referenceData: data });
  assert.deepEqual(missing.series['market:fast'], [10, null, null, 12]);
});

test('weekly and monthly reference bars are unavailable until the next calendar period', () => {
  const daily = barsFor(Array.from({ length: 75 }, (_, i) => 10 + i));
  const strategy = engine.template('timeframeResonance'); strategy.parameters.periodOverrides.week = { frameTrend: { fast: 1, slow: 2 } };
  const result = engine.runBacktest({ bars: daily, strategy, referenceData: referenceDataFor(daily) });
  // Jan 4 is Sunday; the Jan 1–4 reference week first becomes usable on Jan 5.
  assert.equal(result.series['higher:fast'][3], null); assert.equal(result.series['higher:fast'][4], 13);
  const friday = daily[8].date; assert.equal(result.series['higher:fast'][8], 13);
  const changed = structuredClone(daily); changed[9].c = changed[9].h = 999;
  const replay = engine.runBacktest({ bars: daily, strategy, referenceData: referenceDataFor(changed) });
  assert.equal(replay.series['higher:fast'][8], result.series['higher:fast'][8], friday);
  strategy.parameters.periodOverrides.month = { frameTrend: { fast: 1, slow: 2 } };
  const monthly = engine.runBacktest({ bars: daily, strategy, period: 'week', referenceData: referenceDataFor(daily) });
  assert.equal(monthly.series['higher:fast'][30], null); assert.equal(monthly.series['higher:fast'][31], 40);
});

test('reference failures skip only dependent templates, never fabricate zero-profit runs and preserve nullable baseline', () => {
  const bars = barsFor(Array.from({ length: 90 }, (_, i) => 10 + Math.sin(i / 3))), strategy = engine.template('indexResonance');
  const result = engine.runBatch({ bars, strategy, includeReverse: true });
  assert.equal(result.skipped.length, 3); assert.equal(result.baseline, null); assert.equal(result.tested, (Object.keys(engine.templateNames).length - 2) * 2);
  assert.ok(!result.rows.some(row => engine.referenceRequirements(row.strategy).length));
  assert.throws(() => engine.runBacktest({ bars, strategy }), /大盘/);
  assert.throws(() => engine.runSearch({ bars, strategy }), /先选择可运行/);
  const data = referenceDataFor(bars); data.references.industry = { bars: [], error: '行业未下载' };
  const partial = engine.runBatch({ bars, strategy: engine.template(), referenceData: data });
  assert.equal(partial.skipped.length, 1); assert.equal(partial.rows.length, Object.keys(engine.templateNames).length);
  const month = engine.runBatch({ bars, strategy: engine.template(), period: 'month', referenceData: referenceDataFor(bars) });
  assert.equal(month.skipped.length, 1); assert.match(month.skipped[0].reason, /月线/);
});

test('future reference prices cannot alter historical signals or training rank and worker-ready result snapshots', () => {
  const bars = barsFor(Array.from({ length: 120 }, (_, i) => 20 + Math.sin(i / 5) * 3)), data = referenceDataFor(bars), strategy = engine.template('indexResonance');
  strategy.parameters.dailyParameters.indexTrend = { fast: 2, slow: 5 }; strategy.parameters.dailyParameters.ma.periods = [2, 5];
  const input = { bars, strategy, referenceData: data, options: { depth: 'quick', riskMode: 'current', minimumTrades: 1 } };
  const result = engine.runBacktest(input), search = engine.runSearch(input);
  const changed = structuredClone(data);
  for (const row of changed.references.industry.bars.slice(90)) { row.c = row.h = 200; }
  const replay = engine.runBacktest({ ...input, referenceData: changed }), searched = engine.runSearch({ ...input, referenceData: changed });
  assert.deepEqual(replay.curve.slice(0, 90), result.curve.slice(0, 90));
  const scores = value => [...value.rows, ...value.rejected].map(row => [row.id, row.score, row.train]);
  assert.deepEqual(scores(searched), scores(search));
  assert.equal(result.referenceMeta.sources.market.name, '深证成指');
  assert.deepEqual(result.effectiveParameters.indexTrend, { fast: 2, slow: 5 });
});
