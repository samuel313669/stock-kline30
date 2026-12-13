const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const engine = require('../frontend/trading-engine.js');
const indicators = require('../frontend/chart-indicators.js');
const parameters = require('../frontend/indicator-parameters.js');
const condition = (left, operator, right) => ({ left, operator, right: typeof right === 'string' ? { series: right } : { value: right } });
const barsFor = prices => prices.map((value, i) => {
  const [o, c] = Array.isArray(value) ? value : [value, value];
  return { i, date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), time: '15:00', o, h: Math.max(o, c) + .5, l: Math.min(o, c) - .5, c, v: 100 + i, previousClose: i ? (Array.isArray(prices[i - 1]) ? prices[i - 1][1] : prices[i - 1]) : 10 };
});
const simple = () => ({ ...engine.template(), position: 100, costs: { fee: 0, slippage: 0 }, entry: { mode: 'all', conditions: [condition('price:c', 'gt', 10)] }, exit: { mode: 'all', conditions: [condition('price:c', 'lt', 10)] } });
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

test('reverse strategy swaps complete condition groups without altering parameters, costs, risk or the source', () => {
  const strategy = simple(); strategy.entry.mode = 'any'; strategy.entry.conditions.push(condition('price:o', 'crossUp', 'sma:0'));
  strategy.exit.mode = 'all'; strategy.risk.takeProfit = 15; strategy.risk.takeEvents.types = ['volumeHigh'];
  strategy.parameters.periodOverrides['week'] = { ma: { periods: [2, 6] } };
  const snapshot = JSON.stringify(strategy), normalized = engine.normalizeStrategy(strategy), reverse = engine.reverseStrategy(strategy);
  assert.deepEqual(reverse.entry, normalized.exit); assert.deepEqual(reverse.exit, normalized.entry);
  for (const key of ['name', 'parameters', 'capital', 'position', 'costs', 'risk']) assert.deepEqual(reverse[key], normalized[key]);
  assert.deepEqual(engine.reverseStrategy(reverse), normalized); assert.equal(JSON.stringify(strategy), snapshot);
  reverse.entry.conditions[0].right.value = 5; reverse.risk.takeEvents.types.push('volumeBear');
  assert.equal(JSON.stringify(strategy), snapshot);
});

test('reverse signals are resimulated at next opens with the same costs rather than relabeling existing fills', () => {
  const strategy = simple(); strategy.capital = 1000; strategy.position = 50; strategy.costs = { fee: 1, slippage: 2 };
  const bars = barsFor([11, 12, 8, 9, 13, 14]), original = engine.runBacktest({ bars, strategy });
  const reverse = engine.runBacktest({ bars, strategy: engine.reverseStrategy(strategy) }), trade = reverse.trades[0];
  assert.equal(original.trades[0].buyIndex, 1); assert.equal(original.trades[0].sellIndex, 3);
  assert.equal(trade.buyIndex, 3); assert.equal(trade.sellIndex, 5); assert.equal(reverse.signals[0].index, 2);
  close(trade.buyPrice, 9 * 1.02); close(trade.sellPrice, 14 * .98);
  const proceeds = 500 / (9 * 1.02 * 1.01) * 14 * .98 * .99;
  close(trade.netProfit, proceeds - 500); close(reverse.summary.equity, 500 + proceeds);
  assert.equal(reverse.summary.closedTrades, 1); assert.equal(reverse.summary.winRate, 100);
  const prefix = engine.runBacktest({ bars: bars.slice(0, 4), strategy: engine.reverseStrategy(strategy) });
  assert.deepEqual(reverse.curve.slice(0, 4), prefix.curve);
});

test('reverse strategy rejects missing exit rules even when stop controls can close an original position', () => {
  const strategy = simple(); strategy.exit.conditions = []; strategy.risk.stopLoss = 5;
  const snapshot = JSON.stringify(strategy);
  assert.throws(() => engine.reverseStrategy(strategy), /没有卖出条件.*反向测试/);
  assert.equal(JSON.stringify(strategy), snapshot);
});

test('signals use current closes, execute at next opens and account for fractional position, fees and slippage', () => {
  const strategy = simple(); strategy.capital = 1000; strategy.position = 50; strategy.costs = { fee: 1, slippage: 2 };
  const bars = barsFor([[10, 11], [12, 13], [14, 9], [8, 8]]), saved = JSON.stringify({ bars, strategy });
  const result = engine.runBacktest({ bars, strategy }), trade = result.trades[0];
  assert.equal(trade.buyIndex, 1); assert.equal(trade.sellIndex, 3);
  close(trade.buyPrice, 12.24); close(trade.units, 500 / (12.24 * 1.01));
  const proceeds = 500 / (12.24 * 1.01) * 7.84 * .99;
  close(trade.netProfit, proceeds - 500); close(result.summary.equity, 500 + proceeds);
  close(result.curve[0].equity, 1000); close(result.curve[1].equity, 500 + trade.units * 13);
  assert.equal(result.summary.closedTrades, 1); assert.equal(result.summary.winRate, 0);
  assert.equal(JSON.stringify({ bars, strategy }), saved);
});

test('last signals stay pending and open positions mark to market without a forced sale or winning trade', () => {
  let result = engine.runBacktest({ bars: barsFor([9, 11]), strategy: simple() });
  assert.equal(result.trades.length, 0); assert.equal(result.signals[0].status, 'pending');
  assert.equal(result.summary.totalReturn, 0); assert.equal(result.summary.pendingSignals, 1);
  result = engine.runBacktest({ bars: barsFor([11, 12, 15]), strategy: simple() });
  assert.equal(result.trades[0].status, 'open'); assert.equal(result.trades[0].sellIndex, null);
  assert.equal(result.summary.closedTrades, 0); assert.equal(result.summary.winRate, null);
  close(result.summary.equity, 125000); close(result.summary.floatingProfit, 25000);
});

test('sell wins simultaneous conditions; risk exits use closes and record all triggering reasons', () => {
  const strategy = simple(); strategy.entry.conditions = [condition('price:c', 'gt', 0)]; strategy.exit.conditions = [condition('price:c', 'gt', 0)];
  assert.equal(engine.runBacktest({ bars: barsFor([11, 12, 13]), strategy }).trades.length, 0);
  strategy.exit.conditions = [condition('price:c', 'lt', 10)]; strategy.risk = { stopLoss: 5, takeProfit: null, maxBars: 1 };
  const result = engine.runBacktest({ bars: barsFor([11, [10, 9], 8]), strategy });
  assert.equal(result.trades[0].sellIndex, 2);
  assert.equal(result.trades[0].reason, '卖出条件、止损、持有到期');
  assert.equal(result.trades[0].holdBars, 2);
  strategy.exit.conditions = []; strategy.risk = { stopLoss: null, takeProfit: 10, maxBars: null };
  const gain = engine.runBacktest({ bars: barsFor([11, [10, 12], 15]), strategy });
  assert.equal(gain.trades[0].reason, '止盈'); assert.equal(gain.trades[0].sellPrice, 15);
});

test('wick-only moves do not trigger close-based stops and repeated buy conditions never pyramid', () => {
  const strategy = simple(); strategy.exit.conditions = []; strategy.risk.stopLoss = 10;
  const bars = barsFor([11, 12, 12, 13]); bars[2].l = 1;
  const result = engine.runBacktest({ bars, strategy });
  assert.equal(result.trades.length, 1); assert.equal(result.signals.length, 1); assert.equal(result.trades[0].status, 'open');
});

test('appending and changing future bars cannot change previous curves or signal locations', () => {
  const bars = barsFor(Array.from({ length: 140 }, (_, i) => 15 + Math.sin(i / 6) * 3));
  const strategy = engine.template(); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  const prefix = engine.runBacktest({ bars: bars.slice(0, 90), strategy });
  const full = engine.runBacktest({ bars, strategy });
  assert.deepEqual(full.curve.slice(0, 90), prefix.curve);
  const locations = result => result.signals.filter(row => row.index < 90).map(({ index, type, reasons }) => ({ index, type, reasons }));
  assert.deepEqual(locations(full), locations(prefix));
  bars[100] = { ...bars[100], o: 100, c: 200, h: 300, l: 50 };
  assert.deepEqual(engine.runBacktest({ bars, strategy }).curve.slice(0, 90), prefix.curve);
});

test('range history warms indicators but no signal is queued before the selected start', () => {
  const bars = barsFor([9, 9, 9, 11, 12, 13]);
  const strategy = simple(); strategy.parameters.dailyParameters.ma.periods = [3]; strategy.entry.conditions = [condition('price:c', 'gt', 'sma:0')];
  const result = engine.runBacktest({ bars, strategy, start: bars[4].date, end: bars[5].date });
  assert.equal(result.curve.length, 2); assert.equal(result.signals[0].index, 4); assert.equal(result.trades[0].buyIndex, 5);
  assert.equal(result.summary.unavailable, 0);
  const missing = engine.runBacktest({ bars: bars.slice(0, 2), strategy });
  assert.equal(missing.trades.length, 0); assert.equal(missing.summary.unavailable, 2);
});

test('crossings require finite adjacent values and use equality on the previous side', () => {
  const bars = barsFor([10, 10, 11]), side = { mode: 'all', conditions: [condition('price:c', 'crossUp', 10)] };
  const series = { 'price:c': [9, 10, 11] };
  assert.equal(engine.evaluate(side, series, bars, 2, 'day').value, true);
  series['price:c'][1] = null;
  assert.equal(engine.evaluate(side, series, bars, 2, 'day').ready, false);
  const minutes = [{ ...bars[0], time: '10:00' }, { ...bars[0], time: '11:00' }];
  assert.equal(engine.evaluate(side, { 'price:c': [10, 11] }, minutes, 1, '30').value, false);
  minutes[1].time = '10:30';
  assert.equal(engine.evaluate(side, { 'price:c': [10, 11] }, minutes, 1, '30').value, true);
});

test('all and any conditions handle missing warmup without silently treating it as zero', () => {
  const bars = barsFor([11]), conditions = [condition('price:c', 'gt', 10), condition('rsi:0', 'gt', 0)], series = { 'price:c': [11], 'rsi:0': [null] };
  assert.deepEqual(engine.evaluate({ mode: 'all', conditions }, series, bars, 0, 'day'), { ready: false, value: false });
  assert.deepEqual(engine.evaluate({ mode: 'any', conditions }, series, bars, 0, 'day'), { ready: true, value: true });
  assert.equal(engine.evaluate({ mode: 'all', conditions: [] }, series, bars, 0, 'day').value, false);
});

test('all offered numerical operands reuse chart formulas and daily-baseline period overrides', () => {
  const strategy = engine.template(), bars = barsFor(Array.from({ length: 180 }, (_, i) => 20 + Math.sin(i / 7) * 3));
  for (const period of ['day', 'week', 'month', '30']) {
    const choices = engine.catalog(strategy, period).filter(row => !['market', 'industry', 'higher'].includes(row.kind));
    for (let i = 0; i < choices.length; i += 8) {
      const next = { ...strategy, entry: { mode: 'any', conditions: choices.slice(i, i + 8).map(row => condition(row.key, 'gt', 0)) }, exit: { mode: 'all', conditions: [] } };
      const series = engine.collectSeries(bars, next, period);
      for (const values of Object.values(series)) { assert.equal(values.length, bars.length); assert.ok(values.every(value => value === null || Number.isFinite(value))); }
    }
  }
  strategy.parameters.periodOverrides = { '30': { ma: { periods: [2, 5] } } };
  const series = engine.collectSeries(bars, strategy, '30');
  assert.deepEqual(series['sma:0'], indicators.sma(bars.map(bar => bar.c), 2));
  assert.deepEqual(series['sma:1'], indicators.sma(bars.map(bar => bar.c), 5));
  assert.equal(parameters.resolveParameters(strategy.parameters, 'day').ma.periods[0], 20);
  const breakout = engine.template('breakout'), channel = engine.collectSeries(bars, breakout, 'day');
  assert.deepEqual(channel['highest:1'], indicators.donchian(bars, 20).upper);
  assert.deepEqual(channel['lowest:0'], indicators.donchian(bars, 10).lower);
});

test('invalid configurations, missing operand references, price order and dates fail explicitly', () => {
  const strategy = simple(), bars = barsFor([11, 12]);
  assert.throws(() => engine.normalizeStrategy({ ...strategy, position: 101 }), /仓位/);
  assert.throws(() => engine.normalizeStrategy({ ...strategy, entry: { mode: 'all', conditions: [] } }), /买入/);
  assert.throws(() => engine.runBacktest({ bars, strategy, start: '2026-02-30' }), /日期/);
  assert.throws(() => engine.runBacktest({ bars: [...bars].reverse(), strategy }), /顺序/);
  const invalid = { ...strategy, entry: { mode: 'all', conditions: [condition('chipCost:future', 'gt', 0)] } };
  assert.throws(() => engine.runBacktest({ bars, strategy: invalid }), /不存在/);
  strategy.parameters.dailyParameters.ma.periods = [3]; strategy.entry.conditions = [condition('sma:1', 'gt', 0)];
  assert.throws(() => engine.runBacktest({ bars, strategy }), /不存在/);
});

test('maximum drawdown includes fees and earlier peaks instead of measuring only the final loss', () => {
  const strategy = simple(); strategy.exit.conditions = [];
  const result = engine.runBacktest({ bars: barsFor([11, 10, 20, 10, 15]), strategy });
  close(result.summary.maxDrawdown, 50); close(result.summary.totalReturn, 50);
});

test('worker imports shared browser-safe formulas and returns exactly the synchronous engine result', () => {
  const messages = [], context = vm.createContext({ postMessage: message => messages.push(message) });
  context.self = context;
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'frontend', file), 'utf8'), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../frontend/trading-worker.js'), 'utf8'), context);
  const input = { bars: barsFor([11, 12, 9, 8, 11]), strategy: simple() };
  context.onmessage({ data: { id: 7, input } });
  assert.equal(messages.at(-1).id, 7);
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1).result)), engine.runBacktest(input));
  context.onmessage({ data: { id: 8, input: { ...input, bars: [] } } });
  assert.match(messages.at(-1).error, /没有可回测行情/);
});

test('all categorized templates have valid operands and default ten percent positions across chart periods', () => {
  assert.equal(Object.values(engine.templateGroups).flat().length, Object.keys(engine.templateNames).length);
  assert.deepEqual(Object.values(engine.templateGroups).flat().sort(), Object.keys(engine.templateNames).sort());
  const bars = barsFor(Array.from({ length: 240 }, (_, i) => 20 + Math.sin(i / 7) * 3));
  for (const key of Object.keys(engine.templateNames)) {
    const strategy = engine.template(key);
    assert.equal(strategy.position, 10); assert.ok(engine.templateDescriptions[key]);
    for (const period of ['day', 'week', '30']) {
      const result = engine.runBacktest({ bars, strategy, period, referenceData: require('./trading-fixture.cjs').referenceDataFor(bars) });
      assert.ok(Number.isFinite(result.summary.equity), key + period);
      assert.ok(result.signals.every(row => row.executionIndex === null || row.executionIndex > row.index));
    }
  }
});

test('volume events use prior complete windows, exact ratio boundaries, strict extremes and candle direction', () => {
  const bars = barsFor([[10, 10], [10, 10], [12, 11], [10, 11], [10, 10], [11, 10]]);
  [100, 100, 200, 300, 50, 25].forEach((v, i) => bars[i].v = v);
  const risk = { ...engine.volumeDefaults(), volumePeriod: 2, volumeRecordPeriod: 2, volumeMultiplier: 2, shrinkMultiplier: .5 };
  const states = engine.volumeStates(bars, risk, 'day');
  assert.deepEqual(states[1].events, []);
  assert.equal(states[2].average, 100); assert.equal(states[2].ratio, 2);
  assert.deepEqual(states[2].events, ['volumeBear', 'volumeHigh']);
  assert.deepEqual(states[3].events, ['volumeBull', 'volumeHigh']);
  assert.deepEqual(states[4].events, ['volumeLow']);
  assert.ok(states[5].events.includes('shrinkBear'));
  bars[4].v = 300;
  assert.deepEqual(engine.volumeStates(bars, risk, 'day').slice(0, 4), states.slice(0, 4));
  assert.ok(!engine.volumeStates(bars, risk, 'day')[4].events.includes('volumeHigh'));
  const zero = barsFor([[10, 10], [10, 10], [10, 11]]); zero.forEach(row => row.v = 0); zero[2].v = 100;
  assert.equal(engine.volumeStates(zero, risk, 'day')[2].ratio, null);
  assert.ok(!engine.volumeStates(zero, risk, 'day')[2].events.includes('volumeBull'));
  assert.equal(engine.volumeStates(bars, risk, '30')[0].meanPeriod, 16);
});

test('volume profit and loss exits can trigger independently of percentages and execute only at the next open', () => {
  const strategy = simple(); strategy.entry.conditions = [condition('price:c', 'gt', 0)]; strategy.exit.conditions = [];
  Object.assign(strategy.risk, { volumePeriod: 2, volumeRecordPeriod: 2, takeEvents: { mode: 'any', types: ['volumeBear', 'volumeHigh'] }, stopEvents: { mode: 'any', types: ['volumeBull'] } });
  const bars = barsFor([10, [10, 12], [14, 13], 15]); [100, 100, 300, 100].forEach((v, i) => bars[i].v = v);
  let result = engine.runBacktest({ bars, strategy });
  assert.equal(result.trades[0].sellIndex, 3); assert.match(result.trades[0].reason, /量价止盈.*放量阴线.*天量/);
  const loss = barsFor([10, [12, 11], [9, 10], 8]); [100, 100, 300, 100].forEach((v, i) => loss[i].v = v);
  result = engine.runBacktest({ bars: loss, strategy });
  assert.match(result.trades[0].reason, /量价止损.*放量阳线/);
  strategy.risk.takeEvents.mode = 'all'; strategy.risk.takeEvents.types = ['volumeBear', 'volumeLow'];
  assert.equal(engine.runBacktest({ bars, strategy }).trades[0].status, 'open');
  strategy.risk.takeProfit = 1; strategy.risk.eventRelation = 'any';
  assert.match(engine.runBacktest({ bars, strategy }).trades[0].reason, /止盈/);
  strategy.risk.takeProfit = null; strategy.risk.eventRelation = 'all';
  assert.throws(() => engine.normalizeStrategy(strategy), /共同触发/);
});

test('legacy risk settings migrate without changing saved position or activating volume exits', () => {
  const strategy = simple(); strategy.risk = { stopLoss: 5, takeProfit: 20, maxBars: 10 }; strategy.position = 100;
  const saved = engine.normalizeStrategy(strategy);
  assert.equal(saved.position, 100); assert.equal(saved.risk.stopLoss, 5);
  assert.equal(saved.risk.volumePeriod, 20); assert.equal(saved.risk.volumeRecordPeriod, 60);
  assert.deepEqual(saved.risk.takeEvents.types, []); assert.deepEqual(saved.risk.stopEvents.types, []);
  assert.throws(() => engine.normalizeStrategy({ ...saved, risk: { ...saved.risk, volumeMultiplier: 1 } }), /放量倍数/);
  assert.throws(() => engine.normalizeStrategy({ ...saved, risk: { ...saved.risk, volumePeriod: null } }), /均量基准/);
});
