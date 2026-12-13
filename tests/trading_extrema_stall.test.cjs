const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const engine = require('../frontend/trading-engine.js');
const parameters = require('../frontend/indicator-parameters.js');
const { referenceDataFor } = require('./trading-fixture.cjs');
const candle = (h, l, c) => ({ o: c, h, l, c, v: 100 });
const barsFor = (length = 28) => Array.from({ length }, (_, i) => ({
  ...candle(i < 10 ? 100 : 90, i < 10 ? 95 : 80, i < 10 ? 98 : 84),
  date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), time: '15:00'
}));
const strategyFor = (patch = {}) => {
  const strategy = engine.template('extremaStall');
  strategy.parameters.dailyParameters.stall = { lookback: 10, sellWait: 2, buyWait: 2, minDrop: 10, minRebound: 5, ...patch };
  strategy.costs = { fee: 0, slippage: 0 };
  return strategy;
};
const locations = result => result.signals.map(row => [row.type, row.index, row.executionIndex]);

test('default monthly stall parameters leave room for the earlier high, low and wait before buying', () => {
  const prices = [candle(100, 95, 98), candle(100, 95, 98), candle(100, 95, 98), candle(120, 95, 100),
    ...Array.from({ length: 5 }, () => candle(90, 80, 84))];
  const bars = prices.map((bar, i) => ({ ...bar, date: `2025-${String(i + 1).padStart(2, '0')}-28`, time: '15:00' }));
  const result = engine.runBacktest({ bars, strategy: engine.template('extremaStall'), period: 'month' });
  assert.deepEqual(result.effectiveParameters.stall, { lookback: 3, sellWait: 1, buyWait: 1, minDrop: 10, minRebound: 5 });
  assert.deepEqual(locations(result), [['buy', 5, 6], ['sell', 7, 8]]);
});

test('N=Y+2 can buy on the Y boundary while N=Y+1 is rejected for daily and override parameters', () => {
  for (const buyWait of [1, 2, 6]) {
    const lookback = buyWait + 2, strategy = strategyFor({ lookback, buyWait });
    const bars = barsFor(lookback + buyWait + 3).map((bar, i) => ({ ...bar, ...candle(i < lookback ? 100 : 90, i < lookback ? 95 : 80, i < lookback ? 98 : 84) }));
    const result = engine.runBacktest({ bars, strategy });
    assert.deepEqual(locations(result)[0], ['buy', lookback + buyWait, lookback + buyWait + 1]);
    const invalid = { ...strategy.parameters.dailyParameters.stall, lookback: buyWait + 1 };
    assert.throws(() => parameters.applyParameters(strategy.parameters, 'day', { stall: invalid }), /比较窗口/);
    assert.throws(() => parameters.applyParameters(strategy.parameters, 'month', { stall: invalid }), /比较窗口/);
    assert.throws(() => parameters.normalizeOverrides({ month: { stall: invalid } }), /比较窗口/);
  }
});

test('stall uses strict prior N extremes, exact Y and X boundaries and zero on the entry fill', () => {
  const bars = barsFor(), strategy = strategyFor(), snapshot = JSON.stringify({ bars, strategy });
  const result = engine.runBacktest({ bars, strategy });
  assert.deepEqual(locations(result), [['buy', 12, 13], ['sell', 15, 16]]);
  assert.deepEqual(result.series['stall:buy'].slice(10, 13), [0, 0, 1]);
  assert.deepEqual(result.series['stall:sell'].slice(13, 16), [0, 0, 1]);
  assert.equal(result.trades[0].holdBars, 4);
  assert.equal(result.trades[0].reason, '卖出条件');
  assert.equal(JSON.stringify({ bars, strategy }), snapshot);
  assert.equal(engine.collectSeries(bars, strategy, 'day')['stall:buy'][17], 1);
  assert.equal(result.series['stall:buy'][17], 0, 'consumed rebound cannot re-enter while empty');
});

test('a strictly lower low or higher high restarts its wait, while equal highs and lows do not', () => {
  const bars = barsFor(), strategy = strategyFor();
  Object.assign(bars[11], candle(90, 79, 84));
  assert.deepEqual(locations(engine.runBacktest({ bars, strategy })), [['buy', 13, 14], ['sell', 16, 17]]);
  Object.assign(bars[15], candle(101, 80, 90));
  Object.assign(bars[16], candle(101, 80, 90));
  assert.deepEqual(locations(engine.runBacktest({ bars, strategy })), [['buy', 13, 14], ['sell', 17, 18]]);
  Object.assign(bars[14], candle(102, 80, 90));
  assert.deepEqual(locations(engine.runBacktest({ bars, strategy })), [['buy', 13, 14], ['sell', 16, 17]]);
});

test('insufficient drop, rebound, warmup and narrow sideways markets never buy', () => {
  const bars = barsFor();
  for (const patch of [{ minDrop: 20.01 }, { minRebound: 5.01 }]) {
    assert.deepEqual(engine.runBacktest({ bars, strategy: strategyFor(patch) }).signals, []);
  }
  assert.equal(engine.runBacktest({ bars: bars.slice(0, 10), strategy: strategyFor() }).summary.unavailable, 10);
  const sideways = bars.map((bar, i) => ({ ...bar, ...candle(100, i < 10 ? 99 : 98, 99) }));
  assert.deepEqual(engine.runBacktest({ bars: sideways, strategy: strategyFor() }).signals, []);
  const equal = bars.map(bar => ({ ...bar, ...candle(100, 95, 98) }));
  assert.deepEqual(engine.runBacktest({ bars: equal, strategy: strategyFor() }).signals, []);
  assert.deepEqual(locations(engine.runBacktest({ bars, strategy: strategyFor({ minDrop: 20, minRebound: 5 }) })), [['buy', 12, 13], ['sell', 15, 16]]);
});

test('the preparation high must be earlier than the low and expires without replacement', () => {
  const bars = barsFor();
  bars.forEach((bar, i) => Object.assign(bar, i < 10 ? candle(70, 65, 67) : candle(120, 60, 63)));
  assert.deepEqual(engine.runBacktest({ bars, strategy: strategyFor({ minDrop: 30 }) }).signals, []);
  const expired = barsFor();
  expired[8].h = 120;
  assert.deepEqual(engine.runBacktest({ bars: expired, strategy: strategyFor({ buyWait: 8 }) }).signals, []);
  assert.equal(engine.collectSeries(expired, strategyFor({ buyWait: 7 }), 'day')['stall:buy'][17], 1);
  assert.equal(engine.collectSeries(expired, strategyFor({ buyWait: 7 }), 'day')['stall:buy'][18], 0);
  // The lesser high at 9 still meets the threshold at 18, but cannot replace the expired anchor.
  assert.ok((100 - 80) / 100 * 100 >= 10);
});

test('normal and risk exits consume the round and require a new low after the exit fill', () => {
  for (const control of ['normal', 'profit', 'loss', 'maxBars', 'volume']) {
    const bars = barsFor(32), strategy = strategyFor();
    if (control === 'profit') { strategy.risk.takeProfit = 1; Object.assign(bars[13], candle(90, 80, 85)); bars[13].o = 84; }
    if (control === 'loss') { strategy.risk.stopLoss = 1; Object.assign(bars[13], candle(90, 80, 82)); bars[13].o = 84; }
    if (control === 'maxBars') strategy.risk.maxBars = 1;
    if (control === 'volume') {
      strategy.risk.volumePeriod = 2; strategy.risk.takeEvents.types = ['volumeBull'];
      Object.assign(bars[13], candle(90, 80, 85)); bars[13].o = 84; bars[13].v = 300;
    }
    const first = engine.runBacktest({ bars, strategy });
    assert.equal(first.trades.length, 1, control);
    if (control !== 'normal') assert.ok(first.trades[0].sellIndex <= 15, control);
    for (let i = 20; i < bars.length; i++) Object.assign(bars[i], candle(88, 75, 79));
    const renewed = engine.runBacktest({ bars, strategy });
    assert.deepEqual(renewed.trades.map(row => row.buyIndex), [13, 23], control);
    assert.equal(renewed.signals.filter(row => row.type === 'buy').length, 2, control);
  }
});

test('a low formed during a position cannot rearm it after exit, but the exit candle can form a new low', () => {
  const bars = barsFor(), strategy = strategyFor({ sellWait: 4 });
  bars.slice(0, 10).forEach(bar => Object.assign(bar, candle(90, 85, 88)));
  Object.assign(bars[16], candle(90, 79, 84));
  assert.equal(engine.runBacktest({ bars, strategy }).trades.length, 1);
  Object.assign(bars[18], candle(90, 78, 84)); // exit fills at this open; new low forms at its close
  for (let i = 19; i < bars.length; i++) Object.assign(bars[i], candle(90, 78, 84));
  assert.deepEqual(engine.runBacktest({ bars, strategy }).trades.map(row => row.buyIndex), [13, 21]);
});

test('stall exits do not depend on drop/rebound gates and inactive exit signals cannot veto entry', () => {
  const bars = barsFor(), strategy = strategyFor({ minDrop: 99, minRebound: 100 });
  strategy.entry.conditions = [{ left: 'price:c', operator: 'lt', right: { value: 90 } }];
  const result = engine.runBacktest({ bars, strategy });
  assert.deepEqual(result.trades.slice(0, 2).map(row => [row.buyIndex, row.sellIndex]), [[11, 14], [15, 18]]);
  // The signal also works on the right-hand side of a custom comparison.
  strategy.exit.conditions = [{ left: 'price:c', operator: 'gt', right: { series: 'stall:sell' } }];
  assert.equal(engine.runBacktest({ bars, strategy }).trades[0].buyIndex, 11);
});

test('reverse swaps whole groups and resets its low wait at the entry fill', () => {
  const bars = barsFor(), forward = strategyFor({ sellWait: 1, buyWait: 3 }), reverse = engine.reverseStrategy(forward);
  assert.deepEqual(reverse.entry, forward.exit); assert.deepEqual(reverse.exit, forward.entry);
  const result = engine.runBacktest({ bars, strategy: reverse });
  assert.deepEqual(locations(result).slice(0, 2), [['buy', 11, 12], ['sell', 15, 16]]);
  assert.deepEqual(result.series['stall:buy'].slice(12, 16), [0, 0, 0, 1]);
  Object.assign(bars[14], candle(90, 79, 84));
  assert.deepEqual(locations(engine.runBacktest({ bars, strategy: reverse })).slice(0, 2), [['buy', 11, 12], ['sell', 17, 18]]);
});

test('actual candles count across gaps, end signals stay pending, and future prices cannot change history', () => {
  const bars = barsFor(), strategy = strategyFor();
  const prefix = engine.runBacktest({ bars: bars.slice(0, 13), strategy });
  assert.deepEqual(locations(prefix), [['buy', 12, null]]); assert.equal(prefix.summary.pendingSignals, 1);
  const pendingExit = engine.runBacktest({ bars: bars.slice(0, 16), strategy });
  assert.deepEqual(locations(pendingExit), [['buy', 12, 13], ['sell', 15, null]]);
  assert.equal(pendingExit.trades[0].status, 'open'); assert.equal(pendingExit.summary.closedTrades, 0);
  const full = engine.runBacktest({ bars, strategy });
  assert.deepEqual(full.curve.slice(0, 13), prefix.curve);
  const changed = structuredClone(bars);
  changed.slice(18).forEach(bar => Object.assign(bar, candle(500, 10, 450)));
  const replay = engine.runBacktest({ bars: changed, strategy });
  assert.deepEqual(replay.curve.slice(0, 18), full.curve.slice(0, 18));
  assert.deepEqual(replay.signals.filter(row => row.index < 18), full.signals.filter(row => row.index < 18));
  const sparse = bars.filter((bar, i) => ![11, 14].includes(i));
  assert.deepEqual(locations(engine.runBacktest({ bars: sparse, strategy })), [['buy', 12, 13], ['sell', 15, 16]]);
  const minute = bars.map((bar, i) => ({ ...bar, date: '2026-01-05', time: `${String(9 + Math.floor((35 + i * 5) / 60)).padStart(2, '0')}:${String((35 + i * 5) % 60).padStart(2, '0')}` })).slice(0, 16);
  minute.splice(11, 1);
  strategy.parameters.periodOverrides['5'] = { stall: { ...strategy.parameters.dailyParameters.stall } };
  assert.deepEqual(locations(engine.runBacktest({ bars: minute, strategy, period: '5' })).slice(0, 1), [['buy', 12, 13]]);
});

test('warmup history prepares lows but does not inherit fills, consumed rounds or pending signals', () => {
  const bars = barsFor(), strategy = strategyFor();
  const result = engine.runBacktest({ bars, strategy, start: bars[13].date });
  assert.deepEqual(locations(result), [['buy', 13, 14], ['sell', 16, 17]]);
  const newRange = engine.runBacktest({ bars, strategy, start: bars[17].date });
  assert.equal(newRange.trades[0].buyIndex, 18);
  assert.equal(newRange.trades[0].buySignalIndex, 17);
});

test('all timeframe conversions retain Y+2 candles, validate overrides and migrate old v1 strategies', () => {
  const strategy = engine.template('extremaStall'), defaults = strategy.parameters.dailyParameters.stall;
  assert.deepEqual(defaults, { lookback: 20, sellWait: 5, buyWait: 3, minDrop: 10, minRebound: 5 });
  for (const [period, ratio] of Object.entries(parameters.ratios)) {
    const actual = engine.resolveStrategyParameters(strategy.parameters, period).stall;
    assert.equal(actual.buyWait, Math.max(1, Math.round(3 * ratio)));
    assert.equal(actual.sellWait, Math.max(1, Math.round(5 * ratio)));
    assert.equal(actual.lookback, Math.max(3, Math.round(20 * ratio), actual.buyWait + 2));
    assert.equal(actual.minDrop, 10); assert.equal(actual.minRebound, 5);
  }
  strategy.parameters.dailyParameters.stall.lookback = 6; strategy.parameters.dailyParameters.stall.buyWait = 4;
  assert.deepEqual(engine.resolveStrategyParameters(strategy.parameters, 'week').stall, { ...defaults, lookback: 3, buyWait: 1, sellWait: 1 });
  strategy.parameters.dailyParameters.stall.lookback = 242; strategy.parameters.dailyParameters.stall.buyWait = 240;
  assert.equal(engine.resolveStrategyParameters(strategy.parameters, 'week').stall.lookback, 50);
  assert.equal(engine.resolveStrategyParameters(strategy.parameters, 'week').stall.buyWait, 48);
  for (const patch of [{ lookback: 3, buyWait: 3 }, { lookback: 4, buyWait: 3 }, { buyWait: 0 }, { minDrop: -1 }, { minRebound: Infinity }]) {
    assert.throws(() => parameters.normalizeGroup('stall', { ...defaults, ...patch }, 250));
  }
  const saved = engine.template(); delete saved.parameters.dailyParameters.stall;
  const old = JSON.stringify(saved), restored = engine.normalizeStrategy(JSON.parse(old));
  assert.deepEqual(restored.parameters.dailyParameters.stall, parameters.defaults().stall);
  assert.equal(restored.version, 1); assert.equal(JSON.stringify(saved), old);
  strategy.parameters = parameters.applyParameters(strategy.parameters, '30', { stall: { ...defaults, lookback: 50, buyWait: 7, minRebound: 3.75 } });
  assert.deepEqual(engine.normalizeStrategy(JSON.parse(JSON.stringify(strategy))).parameters.periodOverrides['30'].stall,
    { ...defaults, lookback: 50, buyWait: 7, minRebound: 3.75 });
});

test('stall tuning includes each parameter, preserves gates in whole-period variants and skips invalid N/Y', () => {
  const strategy = engine.template('extremaStall');
  const candidates = engine.searchCandidates(strategy).filter(row => row.source === '当前策略');
  for (const field of ['lookback', 'sellWait', 'buyWait', 'minDrop', 'minRebound']) {
    assert.ok(candidates.some(row => row.strategy.parameters.dailyParameters.stall[field] !== strategy.parameters.dailyParameters.stall[field]), field);
  }
  assert.ok(candidates.filter(row => row.variant.startsWith('周期×')).every(row => row.strategy.parameters.dailyParameters.stall.minDrop === 10 && row.strategy.parameters.dailyParameters.stall.minRebound === 5));
  strategy.parameters.dailyParameters.stall = { ...strategy.parameters.dailyParameters.stall, lookback: 5, buyWait: 3 };
  assert.ok(engine.searchCandidates(strategy).every(row => row.strategy.parameters.dailyParameters.stall.lookback >= row.strategy.parameters.dailyParameters.stall.buyWait + 2));
});

test('comparison, batch and risk controls each maintain independent stall state and replay exactly', () => {
  const bars = barsFor(60), strategy = strategyFor();
  for (let i = 30; i < bars.length; i++) Object.assign(bars[i], candle(80, 70, 75));
  const early = structuredClone(strategy); early.risk.maxBars = 1;
  const stop = structuredClone(strategy); stop.risk.takeProfit = .1;
  const candidates = [strategy, early, stop, engine.reverseStrategy(strategy)].map((strategy, i) => ({ id: String(i), label: String(i), strategy }));
  for (const row of engine.runComparison({ bars, candidates }).rows) {
    assert.deepEqual(row.result, engine.runBacktest({ bars, strategy: candidates[Number(row.id)].strategy }));
  }
  const batch = engine.runBatch({ bars, strategy, saved: [early], includeReverse: true, referenceData: referenceDataFor(bars) });
  for (const row of batch.rows.filter(row => row.strategy.entry.conditions[0].left.startsWith('stall:'))) {
    assert.deepEqual(row.result, engine.runBacktest({ bars, strategy: row.strategy, referenceData: referenceDataFor(bars) }));
  }
  assert.deepEqual(engine.runBacktest({ bars, strategy: stop }).riskEffect.before, engine.runBacktest({ bars, strategy }).summary);
});

test('search summaries match full train and validation replays, including risk ranges and future independence', () => {
  const bars = barsFor(60), strategy = strategyFor();
  for (let i = 30; i < bars.length; i++) Object.assign(bars[i], candle(80, 70, 75));
  const input = { bars, strategy, options: { depth: 'quick', minimumTrades: 1, riskMode: 'range',
    stopLossRange: { enabled: true, min: 2, max: 2, step: 1 }, takeProfitRange: { enabled: true, min: 5, max: 5, step: 1 } } };
  const search = engine.runSearch(input);
  for (const row of [...search.rows, ...search.rejected].filter(row => row.strategy.entry.conditions[0].left === 'stall:buy')) {
    const train = engine.runBacktest({ bars: bars.filter(bar => bar.date <= search.training.end), strategy: row.strategy, start: search.training.start });
    assert.deepEqual(row.train, train.summary); assert.deepEqual(row.riskEffect.train, train.riskEffect);
    if (row.validation) {
      const validation = engine.runBacktest({ bars, strategy: row.strategy, start: search.validation.start });
      assert.deepEqual(row.validation, validation.summary); assert.deepEqual(row.riskEffect.validation, validation.riskEffect);
    }
  }
  const changed = structuredClone(bars);
  changed.filter(bar => bar.date >= search.validation.start).forEach(bar => Object.assign(bar, candle(900, 10, 800)));
  const repeated = engine.runSearch({ ...input, bars: changed });
  const scores = result => [...result.rows, ...result.rejected].map(row => [row.id, row.score, row.train]);
  assert.deepEqual(scores(repeated), scores(search));
});

test('Worker stall backtest and search use the same shared state machine as synchronous execution', () => {
  const messages = [], context = vm.createContext({ postMessage: value => messages.push(value) }); context.self = context;
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'frontend', file), 'utf8'), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../frontend/trading-worker.js'), 'utf8'), context);
  const input = { bars: barsFor(40), strategy: strategyFor(), options: { depth: 'quick', minimumTrades: 1, riskMode: 'current' } };
  context.onmessage({ data: { id: 1, input } });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1).result)), engine.runBacktest(input));
  context.onmessage({ data: { id: 2, mode: 'search', input } });
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1).optimization)), engine.runSearch(input));
});
