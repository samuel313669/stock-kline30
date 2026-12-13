const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const engine = require('../frontend/trading-engine.js');
const bars = Array.from({ length: 120 }, (_, i) => {
  const c = 20 + Math.sin(i / 5) * 3, o = i ? 20 + Math.sin((i - 1) / 5) * 3 : 20;
  return { date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), time: '15:00', o, h: Math.max(o, c) + .2, l: Math.min(o, c) - .2, c, v: 1000 };
});
const candidates = ['macd', 'ema'].map(id => ({ id, label: engine.templateNames[id], strategy: engine.template(id) }));

test('comparison preserves each strategy and cost snapshot and produces identical full-range replay results on aligned bars', () => {
  const input = { bars, candidates: structuredClone(candidates), period: 'day', start: bars[10].date, end: bars[100].date };
  input.candidates[1].strategy.capital = 200000; input.candidates[1].strategy.position = 20; input.candidates[1].strategy.costs.fee = .1;
  const snapshot = JSON.stringify(input), result = engine.runComparison(input);
  assert.equal(JSON.stringify(input), snapshot); assert.equal(result.rows.length, 2);
  assert.equal(result.start, bars[10].date); assert.equal(result.end, bars[100].date);
  for (const row of result.rows) {
    const strategy = input.candidates.find(candidate => candidate.id === row.id).strategy;
    assert.deepEqual(row.result, engine.runBacktest({ ...input, strategy }));
  }
  assert.equal(result.rows[1].result.strategy.capital, 200000); assert.equal(result.rows[1].result.strategy.position, 20);
  assert.deepEqual(result.rows[0].result.curve.map(row => row.index), result.rows[1].result.curve.map(row => row.index));
});

test('comparison rejects too few choices, duplicate ids, invalid strategies, dates and market data', () => {
  for (const selected of [[], candidates.slice(0, 1)]) {
    assert.throws(() => engine.runComparison({ bars, candidates: selected }), /至少2/);
  }
  assert.throws(() => engine.runComparison({ bars, candidates: [candidates[0], candidates[0]] }), /编号无效/);
  assert.throws(() => engine.runComparison({ bars, candidates: [candidates[0], { ...candidates[1], strategy: null }] }), /名称/);
  assert.throws(() => engine.runComparison({ bars: [], candidates }), /没有可回测行情/);
  assert.throws(() => engine.runComparison({ bars, candidates, start: '2026-02-30' }), /日期/);
});

test('comparison accepts forty strategies and retains every full-range result without changing snapshots', () => {
  const selected = Array.from({ length: 40 }, (_, i) => {
    const strategy = engine.template('ma'); strategy.capital += i * 1000; strategy.position = 1 + i;
    return { id: 'strategy-' + i, label: '策略' + i, strategy };
  });
  const input = { bars, candidates: selected }, snapshot = JSON.stringify(input), result = engine.runComparison(input);
  assert.equal(result.rows.length, 40); assert.equal(JSON.stringify(input), snapshot);
  for (const row of result.rows) {
    const candidate = selected.find(value => value.id === row.id);
    assert.equal(row.label, candidate.label);
    assert.deepEqual(row.result, engine.runBacktest({ bars, strategy: candidate.strategy }));
    assert.equal(row.result.curve.length, bars.length);
  }
});

test('comparison Worker reports progress and returns exactly the shared engine result with both curves and trade details', () => {
  const messages = [], context = vm.createContext({ postMessage: message => messages.push(message) }); context.self = context;
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'frontend', file), 'utf8'), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../frontend/trading-worker.js'), 'utf8'), context);
  const input = { bars, referenceData: require('./trading-fixture.cjs').referenceDataFor(bars), candidates: Object.keys(engine.templateNames).map(id => ({ id, label: engine.templateNames[id], strategy: engine.template(id) })) };
  context.onmessage({ data: { id: 18, mode: 'compare', input } });
  assert.ok(messages.some(row => row.progress?.stage === '对比回测'));
  assert.equal(messages.at(-1).id, 18);
  assert.equal(messages.at(-1).comparison.rows.length, Object.keys(engine.templateNames).length);
  for (const row of messages.at(-1).comparison.rows) {
    assert.ok(Number.isFinite(row.result.summary.excessReturn));
    assert.equal(row.result.summary.excessReturn, row.result.summary.totalReturn - row.result.summary.benchmarkReturn);
  }
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1).comparison)), engine.runComparison(input));
});
