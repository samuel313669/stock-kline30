const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../frontend/trading-engine.js');
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
const barsFor = prices => prices.map((value, i) => {
  const [o, c] = Array.isArray(value) ? value : [value, value];
  return { date: `2026-01-${String(i + 1).padStart(2, '0')}`, time: '15:00', o, c, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, v: 1000 };
});
const strategyFor = (costs = { fee: 0, slippage: 0 }) => ({ ...engine.template(), capital: 1000, position: 10, costs,
  entry: { mode: 'all', conditions: [{ left: 'price:c', operator: 'gt', right: { value: 1000 } }] }, exit: { mode: 'all', conditions: [] } });

test('buy-and-hold and excess returns cover rising, falling, flat and single-bar ranges without strategy fills', () => {
  for (const [prices, costs] of [
    [[10, 12, 15], { fee: 0, slippage: 0 }],
    [[10, 9, 8], { fee: 0, slippage: 0 }],
    [[10, 10, 10], { fee: 0, slippage: 0 }],
    [[10, 10, 10], { fee: 1, slippage: 2 }],
    [[[10, 12]], { fee: 1, slippage: 2 }]
  ]) {
    const bars = barsFor(prices), result = engine.runBacktest({ bars, strategy: strategyFor(costs) });
    const units = 1000 / (bars[0].o * (1 + costs.slippage / 100) * (1 + costs.fee / 100));
    assert.equal(result.trades.length, 0); assert.equal(result.summary.totalReturn, 0);
    for (const [i, point] of result.curve.entries()) near(point.benchmark, units * bars[i].c);
    near(result.summary.benchmarkReturn, (units * bars.at(-1).c / 1000 - 1) * 100);
    near(result.summary.excessReturn, -result.summary.benchmarkReturn);
    assert.equal(result.version, 1);
  }
});

test('benchmark anchors use the first actual selected open and last selected close across gaps, excluding warmup and future bars', () => {
  const bars = barsFor([100, [20, 22], [25, 30], 400]);
  ['2026-01-02', '2026-01-06', '2026-01-12', '2026-01-20'].forEach((date, i) => { bars[i].date = date; });
  const strategy = strategyFor({ fee: 1, slippage: 2 }), input = { bars, strategy, start: '2026-01-04', end: '2026-01-15' };
  const result = engine.runBacktest(input), units = 1000 / (20 * 1.02 * 1.01);
  assert.deepEqual(result.curve.map(row => row.date), ['2026-01-06', '2026-01-12']);
  near(result.curve[0].benchmark, units * 22); near(result.summary.benchmarkReturn, (units * 30 / 1000 - 1) * 100);
  near(result.summary.excessReturn, -result.summary.benchmarkReturn);
  const changed = bars.map((bar, i) => i === 0 || i === 3 ? { ...bar, o: 500, c: 600, h: 601, l: 499 } : bar);
  assert.deepEqual(engine.runBacktest({ ...input, bars: changed }).summary, result.summary);
  assert.deepEqual(engine.runBacktest({ ...input, bars: bars.slice(0, 3), end: bars[2].date }).curve, result.curve);
});

test('an open strategy position and holding benchmark both mark to market without hypothetical exit costs', () => {
  const strategy = strategyFor({ fee: 1, slippage: 2 }); strategy.position = 50;
  strategy.entry.conditions[0].right.value = 0;
  const result = engine.runBacktest({ bars: barsFor([10, 12, 15]), strategy });
  const expectedReturn = ((500 + 500 / (12 * 1.02 * 1.01) * 15) / 1000 - 1) * 100;
  const expectedBenchmark = (15 / (10 * 1.02 * 1.01) - 1) * 100;
  assert.equal(result.trades[0].status, 'open'); assert.equal(result.summary.closedTrades, 0);
  near(result.summary.totalReturn, expectedReturn); near(result.summary.benchmarkReturn, expectedBenchmark);
  near(result.summary.excessReturn, expectedReturn - expectedBenchmark);
});

test('each comparison benchmark uses its own cost snapshot and full capital independent of strategy allocation', () => {
  const bars = barsFor([10, 12, 15]), candidates = [strategyFor(), strategyFor({ fee: 1, slippage: 2 })]
    .map((strategy, i) => ({ id: String(i), label: '成本' + i, strategy: { ...strategy, capital: (i + 1) * 1000, position: i ? 80 : 10 } }));
  const result = engine.runComparison({ bars, candidates });
  near(result.rows[0].result.summary.benchmarkReturn, 50);
  near(result.rows[1].result.summary.benchmarkReturn, (15 / (10 * 1.02 * 1.01) - 1) * 100);
  for (const row of result.rows) near(row.result.summary.excessReturn, -row.result.summary.benchmarkReturn);
});

test('window benchmark buys at the first window open, includes entry costs and preserves the full replay', () => {
  const bars = barsFor([100, [10, 12], 20, 15, 60]), result = engine.runBacktest({ bars, strategy: strategyFor({ fee: 1, slippage: 2 }) });
  const snapshot = JSON.stringify(result), window = { start: bars[1].date, end: bars[3].date };
  const benchmark = engine.windowBenchmark(result, bars, window);
  near(benchmark.returnPct, (15 / (10 * 1.02 * 1.01) - 1) * 100);
  assert.equal(benchmark.firstIndex, 1); assert.equal(benchmark.lastIndex, 3); assert.equal(benchmark.count, 3);
  near(engine.windowBenchmark(result, bars).returnPct, result.summary.benchmarkReturn);
  assert.notEqual(benchmark.returnPct, result.summary.benchmarkReturn);
  const moved = engine.windowBenchmark(result, bars, { start: bars[2].date, end: bars[3].date });
  near(moved.returnPct, (15 / (20 * 1.02 * 1.01) - 1) * 100);
  assert.equal(JSON.stringify(result), snapshot);
});

test('window benchmark uses only actual overlap, handles a single bar and refuses empty or stale prices', () => {
  const bars = barsFor([10, [20, 22], 30, 40, 50]), strategy = strategyFor({ fee: 1, slippage: 2 });
  const result = engine.runBacktest({ bars, strategy, start: bars[1].date, end: bars[3].date });
  const partial = engine.windowBenchmark(result, bars, { start: bars[0].date, end: bars[2].date });
  assert.equal(partial.start, bars[1].date); assert.equal(partial.end, bars[2].date); assert.equal(partial.count, 2);
  near(partial.returnPct, (30 / (20 * 1.02 * 1.01) - 1) * 100);
  const single = engine.windowBenchmark(result, bars, { start: bars[1].date, end: bars[1].date });
  near(single.returnPct, (22 / (20 * 1.02 * 1.01) - 1) * 100); assert.equal(single.count, 1);
  for (const i of [0, 4]) assert.equal(engine.windowBenchmark(result, bars, { start: bars[i].date, end: bars[i].date }), null);
  assert.equal(engine.windowBenchmark(result, []), null);
  const stale = bars.map(bar => ({ ...bar, date: '2027' + bar.date.slice(4) }));
  assert.equal(engine.windowBenchmark(result, stale), null);
});

test('minute windows respect actual indices and gaps; monthly windows and tuple inputs retain their own observed anchors', () => {
  const minutes = barsFor([[10, 11], [12, 13], [14, 15]]).map((bar, i) => ({ ...bar, date: '2026-01-05', time: ['10:00', '11:00', '14:30'][i] }));
  const result = engine.runBacktest({ bars: minutes, strategy: strategyFor(), period: '30' });
  const window = { start: '2026-01-05', end: '2026-01-05', firstIndex: 1, lastIndex: 2 };
  const benchmark = engine.windowBenchmark(result, minutes, window);
  assert.equal(benchmark.startTime, '11:00'); assert.equal(benchmark.endTime, '14:30'); assert.equal(benchmark.count, 2);
  near(benchmark.returnPct, 25);
  const monthly = barsFor([[20, 22], [24, 30]]); monthly[0].date = '2026-01-30'; monthly[1].date = '2026-03-31';
  const tuples = monthly.map(bar => [bar.date, bar.time, bar.o, bar.h, bar.l, bar.c, bar.v]);
  const replay = engine.runBacktest({ bars: monthly, strategy: strategyFor(), period: 'month' });
  const aggregate = engine.windowBenchmark(replay, tuples, { start: '2026-01-01', end: '2026-03-31' });
  near(aggregate.returnPct, 50); assert.equal(aggregate.count, 2); assert.equal(aggregate.start, monthly[0].date);
});
