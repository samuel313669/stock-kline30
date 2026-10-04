const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const engine = require('../trading-engine.js');
const parameters = require('../indicator-parameters.js');
const bars = Array.from({ length: 180 }, (_, i) => {
  const c = 20 + Math.sin(i / 4) * 3 + i * .01, o = i ? 20 + Math.sin((i - 1) / 4) * 3 + (i - 1) * .01 : 20;
  return { date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), time: '15:00', o, h: Math.max(o, c) + .5, l: Math.min(o, c) - .5, c, v: 1000 + i * 10 };
});
const input = (options = {}) => ({ bars, strategy: engine.template('macd'), period: 'day', options: { depth: 'quick', minimumTrades: 1, ...options } });

test('search compares templates and saved rules with common capital, position, costs and risk without mutating preferences', () => {
  const base = engine.template('macd'), saved = engine.template('ema');
  base.capital = 150000; base.position = 17; base.costs.fee = .1; base.risk.stopLoss = 5;
  saved.position = 100; saved.parameters.dailyParameters.ma.periods = [3, 8];
  const original = JSON.stringify({ base, saved });
  const quick = engine.searchCandidates(base, [saved], { depth: 'quick' });
  const tuned = engine.searchCandidates(base, [saved], { depth: 'tune' });
  assert.ok(quick.length >= 24); assert.ok(tuned.length > quick.length);
  assert.equal(quick[0].source, '当前策略');
  assert.ok(quick.some(row => row.source === '已保存'));
  for (const row of tuned) {
    assert.equal(row.strategy.capital, 150000); assert.equal(row.strategy.position, 17);
    assert.deepEqual(row.strategy.costs, base.costs); assert.equal(row.strategy.risk.stopLoss, 5);
    assert.ok(engine.usedKeys(row.strategy).every(key => engine.catalog(row.strategy).some(output => output.key === key)));
  }
  assert.equal(JSON.stringify({ base, saved }), original);
  const weekly = engine.searchCandidates(base, [], { depth: 'tune' }, 'week');
  assert.ok(weekly.length <= 75);
});

test('current-period overrides are tuned independently and invalid merged periods cannot change operand identities', () => {
  const strategy = engine.template('ma');
  strategy.parameters.periodOverrides['30'] = { ma: { periods: [24, 64] } };
  const candidates = engine.searchCandidates(strategy, [], { depth: 'tune' }, '30');
  assert.deepEqual(candidates[1].strategy.parameters.periodOverrides['30'].ma.periods, [18, 48]);
  assert.deepEqual(candidates[1].strategy.parameters.dailyParameters.ma.periods, [20, 60]);
  assert.deepEqual(parameters.resolveParameters(candidates[1].strategy.parameters, '30').ma.periods, [18, 48]);
  const tiny = engine.template('tripleMa'); tiny.parameters.dailyParameters.ma.periods = [1, 2, 3];
  const rows = engine.searchCandidates(tiny, [], { depth: 'tune' });
  assert.ok(!rows.some(row => row.source === '当前策略' && row.variant === '周期×0.75'));
});

test('ranking uses only training summaries, returns separate validation and replays the exact selected-range baseline', () => {
  const settings = input(), snapshot = JSON.stringify(settings), result = engine.runSearch(settings);
  assert.equal(JSON.stringify(settings), snapshot); assert.equal(result.training.bars, 126); assert.equal(result.validation.bars, 54);
  assert.equal(result.training.end, bars[125].date); assert.equal(result.validation.start, bars[126].date);
  assert.ok(result.eligible > 0); assert.ok(result.rows.length <= 20);
  for (const [i, row] of result.rows.entries()) {
    assert.ok(row.train.closedTrades >= 1);
    assert.equal(row.score, row.train.totalReturn - row.train.maxDrawdown);
    if (i) assert.ok(result.rows[i - 1].score >= row.score);
    const training = engine.runBacktest({ ...settings, bars: bars.slice(0, 126), strategy: row.strategy, start: result.training.start, end: result.training.end });
    const validation = engine.runBacktest({ ...settings, strategy: row.strategy, start: result.validation.start, end: result.validation.end });
    assert.deepEqual(row.train, training.summary); assert.deepEqual(row.validation, validation.summary);
    assert.ok(validation.trades.every(trade => trade.buyIndex >= 126));
  }
});

test('changing held-out prices cannot change training scores, eligibility or strategy ordering', () => {
  const before = engine.runSearch(input());
  const changed = bars.map((bar, i) => i < 126 ? bar : { ...bar, o: bar.o * 2, h: bar.h * 2, l: bar.l * 2, c: bar.c * 2, v: bar.v * 3 });
  const after = engine.runSearch({ ...input(), bars: changed });
  assert.deepEqual(after.rows.map(row => [row.id, row.score, row.train]), before.rows.map(row => [row.id, row.score, row.train]));
  assert.equal(after.eligible, before.eligible); assert.deepEqual(after.excluded, before.excluded);
  assert.notDeepEqual(after.baseline.validation, before.baseline.validation);
});

test('sorting objectives and filters exclude unqualified strategies without changing the minimum trade rule', () => {
  for (const objective of ['return', 'drawdown']) {
    const result = engine.runSearch(input({ objective, maximumDrawdown: 10 }));
    for (const row of result.rows) {
      assert.ok(row.train.maxDrawdown <= 10); assert.ok(row.train.closedTrades >= 1);
      assert.equal(row.score, objective === 'return' ? row.train.totalReturn : -row.train.maxDrawdown);
    }
    assert.ok(result.rows.every((row, i) => !i || result.rows[i - 1].score >= row.score));
  }
  const empty = engine.runSearch(input({ minimumTrades: 1000 }));
  assert.equal(empty.rows.length, 0); assert.equal(empty.eligible, 0); assert.equal(empty.excluded.trades, empty.tested);
  assert.ok(empty.baseline.validation);
  assert.throws(() => engine.normalizeSearch({ minimumTrades: 0 }), /最少平仓/);
  assert.throws(() => engine.normalizeSearch({ validationPercent: 0 }), /验证行情/);
  assert.throws(() => engine.normalizeSearch({ maximumDrawdown: 0 }), /回撤上限/);
  assert.throws(() => engine.runSearch({ ...input(), bars: bars.slice(0, 9) }), /至少需要10/);
  assert.throws(() => engine.runSearch({ ...input(), start: '2026-02-30' }), /日期/);
  assert.throws(() => engine.runSearch({ ...input(), bars: [...bars].reverse() }), /顺序/);
});

test('intraday training and validation split between observed dates and retain only the requested range', () => {
  const intraday = bars.slice(0, 25).flatMap(bar => ['10:00', '10:30'].map(time => ({ ...bar, time })));
  const result = engine.runSearch({ ...input(), bars: intraday, period: '30', start: bars[5].date, end: bars[24].date });
  assert.equal(result.training.start, bars[5].date); assert.equal(result.training.end, bars[18].date);
  assert.equal(result.validation.start, bars[19].date); assert.equal(result.validation.end, bars[24].date);
  assert.equal(result.training.bars, 28); assert.equal(result.validation.bars, 12);
});

test('worker search reports progress and returns the same ranking as the shared synchronous engine', () => {
  const messages = [], context = vm.createContext({ postMessage: message => messages.push(message) });
  context.self = context;
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../trading-worker.js'), 'utf8'), context);
  context.onmessage({ data: { id: 12, mode: 'search', input: input() } });
  assert.equal(messages.at(-1).id, 12); assert.ok(messages.some(row => row.progress?.stage === '训练'));
  assert.ok(messages.some(row => row.progress?.stage === '验证'));
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1).optimization)), engine.runSearch(input()));
});

test('batch execution evaluates every original strategy over the full selected range and never hides idle strategies', () => {
  const settings = input({ minimumTrades: 1000, maximumDrawdown: .001 }), result = engine.runBatch(settings);
  assert.equal(result.kind, 'batch'); assert.equal(result.tested, 25); assert.equal(result.rows.length, 25);
  assert.equal(result.rows.filter(row => row.source === '模板').length, 24);
  assert.equal(new Set(result.rows.map(row => row.name)).size, 24);
  for (const row of result.rows) {
    const replay = engine.runBacktest({ ...settings, strategy: row.strategy });
    assert.deepEqual(row.full, replay.summary);
    assert.deepEqual(row.result, replay);
    assert.equal(row.result.curve.length, replay.curve.length);
    assert.equal(row.score, row.full.totalReturn - row.full.maxDrawdown);
  }
  const noMovement = bars.map(bar => ({ ...bar, o: 20, h: 20, l: 20, c: 20, v: 1000 }));
  const flat = engine.runBatch({ ...settings, bars: noMovement });
  assert.equal(flat.rows.length, 25); assert.ok(flat.rows.some(row => row.full.closedTrades === 0 && row.full.winRate === null));
  const messages = [], context = vm.createContext({ postMessage: message => messages.push(message) }); context.self = context;
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../trading-worker.js'), 'utf8'), context);
  context.onmessage({ data: { id: 14, mode: 'batch', input: settings } });
  assert.ok(messages.some(row => row.progress?.stage === '批量回测'));
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1).optimization)), result);
});
