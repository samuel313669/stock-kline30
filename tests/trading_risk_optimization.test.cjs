const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const engine = require('../frontend/trading-engine.js');
const { referenceDataFor } = require('./trading-fixture.cjs');
const clone = value => JSON.parse(JSON.stringify(value));
const bars = Array.from({ length: 160 }, (_, i) => {
  const o = 20 + 4 * Math.sin(i / 6) + i / 50, c = 20 + 4 * Math.sin((i + .7) / 6) + i / 50;
  return { date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), time: '15:00', o, c, h: Math.max(o, c) + .2, l: Math.min(o, c) - .2, v: 1000 + (i % 13) * 300 };
});
const ranges = { stopLossRange: { min: 2, max: 6, step: 2 }, takeProfitRange: { min: 3, max: 9, step: 3 } };
function input(strategy = engine.template('ma'), riskOptimization = ranges, market = bars) {
  return { strategy, bars: market, referenceData: referenceDataFor(market), period: 'day', riskOptimization };
}
function enumerated(settings) {
  return engine.riskGrid({ ...settings.riskOptimization, riskMode: 'range' }).map(values => {
    const strategy = engine.normalizeStrategy(settings.strategy, settings.riskOptimization); Object.assign(strategy.risk, values);
    if (values.stopLoss === null) strategy.risk.stopEvents.types = [];
    if (values.takeProfit === null) strategy.risk.takeEvents.types = [];
    return engine.runBacktest({ ...settings, strategy, riskOptimization: undefined });
  }).sort((a, b) => b.summary.totalReturn - a.summary.totalReturn || a.summary.maxDrawdown - b.summary.maxDrawdown
    || (a.strategy.risk.stopLoss ?? Infinity) - (b.strategy.risk.stopLoss ?? Infinity)
    || (a.strategy.risk.takeProfit ?? Infinity) - (b.strategy.risk.takeProfit ?? Infinity));
}

test('full-range risk optimum and its complete replay equal independently enumerated results', () => {
  const strategy = engine.template('ma'); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  strategy.position = 70; strategy.costs = { fee: .2, slippage: .15 }; strategy.risk.maxBars = 11;
  strategy.risk.takeEvents.types = ['volumeHigh']; strategy.risk.stopEvents.types = ['volumeBear'];
  const settings = { ...input(strategy), start: bars[12].date, end: bars[145].date }, snapshot = JSON.stringify(settings);
  const result = engine.runBacktest(settings), winner = enumerated(settings)[0], metadata = result.riskOptimization;
  const replay = clone(result); delete replay.riskOptimization;
  assert.deepEqual(replay, winner);
  assert.deepEqual(metadata.baselineResult, engine.runBacktest({ ...settings, strategy: engine.withoutExitControls(strategy), riskOptimization: undefined }));
  assert.equal(metadata.tested, 9); assert.equal(metadata.objective, 'return'); assert.equal(metadata.scope, 'full');
  assert.equal(metadata.baselineResult.strategy.risk.maxBars, 11);
  assert.deepEqual(metadata.baselineResult.strategy.risk.takeEvents.types, []);
  assert.equal(JSON.stringify(settings), snapshot); assert.doesNotThrow(() => JSON.stringify(result));
});

test('defaults, exact ties, zero fills and unrelated search filters do not exclude a graph result', () => {
  const strategy = engine.template(); strategy.entry.conditions = [{ left: 'price:c', operator: 'lt', right: { value: 0 } }];
  const result = engine.runBacktest(input(strategy, { riskMode: 'current', objective: 'drawdown', minimumTrades: 1000, maximumDrawdown: .001 }));
  assert.equal(result.riskOptimization.tested, 25); assert.equal(result.summary.closedTrades, 0);
  assert.equal(result.strategy.risk.stopLoss, 2); assert.equal(result.strategy.risk.takeProfit, 5);
  assert.deepEqual(result.riskOptimization.baselineResult.trades, []);
  assert.deepEqual(result.riskOptimization.baselineResult.signals, []);
});

test('the enabled optimum remains visible even when all exit combinations underperform no exits', () => {
  const strategy = engine.template(); strategy.entry.conditions = [{ left: 'price:c', operator: 'gt', right: { value: 0 } }]; strategy.exit.conditions = [];
  strategy.position = 100;
  const rising = bars.slice(0, 40).map((bar, i) => ({ ...bar, o: 20 + i, c: 20.8 + i, l: 19.8 + i, h: 21 + i }));
  const result = engine.runBacktest(input(strategy, { stopLossRange: { enabled: false }, takeProfitRange: { min: 1, max: 2, step: 1 } }, rising));
  assert.ok(result.summary.totalReturn < result.riskOptimization.baselineResult.summary.totalReturn);
  assert.ok(result.strategy.risk.takeProfit > 0); assert.equal(result.riskEffect.enabled, true);
  assert.equal(result.riskEffect.before.totalReturn, result.riskOptimization.baselineResult.summary.totalReturn);
});

test('range thresholds replace unused fixed thresholds while disabled sides remove volume exits', () => {
  const strategy = engine.template('ma'); strategy.risk.eventRelation = 'all'; strategy.risk.stopEvents.types = ['volumeBear']; strategy.risk.takeEvents.types = ['volumeHigh'];
  strategy.risk.stopLoss = -1; strategy.risk.takeProfit = null;
  assert.throws(() => engine.runBacktest({ ...input(strategy), riskOptimization: undefined }), /止损/);
  const settings = input(strategy, { stopLossRange: { enabled: false }, takeProfitRange: { min: 3, max: 6, step: 3 } });
  const result = engine.runBacktest(settings);
  assert.equal(result.strategy.risk.stopLoss, null); assert.deepEqual(result.strategy.risk.stopEvents.types, []);
  assert.deepEqual(result.strategy.risk.takeEvents.types, ['volumeHigh']); assert.equal(result.strategy.risk.eventRelation, 'all');
  assert.deepEqual(result.summary, enumerated(settings)[0].summary);
});

test('stall round and holding state remain independent across candidates, controls, directions and batch', () => {
  const strategy = engine.template('extremaStall'); strategy.parameters.dailyParameters.stall = { lookback: 12, sellWait: 3, buyWait: 2, minDrop: 10, minRebound: 2 };
  strategy.risk.maxBars = 9;
  const settings = input(strategy), batch = engine.runBatch({ ...settings, includeReverse: true, objective: 'drawdown' });
  const current = batch.rows.filter(row => row.source === '当前策略'); assert.equal(current.length, 2);
  for (const row of current) {
    const fixed = row.direction === 'reverse' ? engine.reverseStrategy(strategy) : strategy;
    fixed.name = row.strategy.name;
    const direct = engine.runBacktest(input(fixed));
    assert.deepEqual(row.result, direct); assert.deepEqual(row.strategy, direct.strategy);
    assert.deepEqual(direct.summary, enumerated(input(fixed))[0].summary);
    assert.deepEqual(direct.riskOptimization.baselineResult.summary, engine.runBacktest({ ...input(engine.withoutExitControls(fixed)), riskOptimization: undefined }).summary);
  }
});

test('intraday period conversion and missing bars retain replay, benchmark and window consistency', () => {
  const intraday = bars.slice(0, 35).flatMap((bar, i) => (i % 4 ? ['10:00', '10:30', '11:00'] : ['10:00', '11:00']).map(time => ({ ...bar, time })));
  const strategy = engine.template('extremaStall'); strategy.parameters.dailyParameters.stall.lookback = 5; strategy.parameters.dailyParameters.stall.buyWait = 1;
  const settings = { ...input(strategy, ranges, intraday), period: '30', start: intraday[12].date, end: intraday.at(-1).date };
  const result = engine.runBacktest(settings); assert.deepEqual(result.summary, enumerated(settings)[0].summary);
  const window = { start: intraday[30].date, end: intraday[70].date };
  assert.equal(engine.windowBenchmark(result, intraday, window).returnPct, engine.windowBenchmark(result.riskOptimization.baselineResult, intraday, window).returnPct);
  assert.ok(engine.windowPerformance(result, window)); assert.ok(engine.windowPerformance(result.riskOptimization.baselineResult, window));
});

test('worker optimization sends progress and returns both full results identical to synchronous engine', () => {
  const messages = [], context = vm.createContext({ postMessage: value => messages.push(value) }); context.self = context;
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'frontend', file), 'utf8'), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../frontend/trading-worker.js'), 'utf8'), context);
  const settings = input(); context.onmessage({ data: { id: 23, input: settings } });
  assert.ok(messages.some(row => row.progress?.riskTotal === 9));
  assert.deepEqual(clone(messages.at(-1).result), engine.runBacktest(settings));
});

test('invalid ranges reject before running and the ordinary engine API keeps fixed exit controls', () => {
  const strategy = engine.template(); strategy.risk.stopLoss = 7; strategy.risk.takeProfit = 15;
  const fixed = engine.runBacktest({ ...input(strategy), riskOptimization: undefined });
  assert.equal(fixed.strategy.risk.stopLoss, 7); assert.equal(fixed.strategy.risk.takeProfit, 15); assert.equal(fixed.riskOptimization, undefined);
  for (const options of [{ stopLossRange: { step: 0 } }, { stopLossRange: { min: 8, max: 2 } }, { stopLossRange: { enabled: false }, takeProfitRange: { enabled: false } }, { stopLossRange: { min: 1, max: 99, step: .01 } }])
    assert.throws(() => engine.runBacktest(input(strategy, options)), /范围|400|至少启用/);
});
