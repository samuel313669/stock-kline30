const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../frontend/trading-engine.js');
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
const barsFor = prices => prices.map((value, i) => {
  const [o, c] = Array.isArray(value) ? value : [value, value];
  return { date: `2026-01-${String(i + 1).padStart(2, '0')}`, time: '15:00', o, c, h: Math.max(o, c) + 1, l: Math.min(o, c) - 1, v: 1000 };
});
const strategyFor = () => ({ ...engine.template(), capital: 1000, position: 50, costs: { fee: 1, slippage: 2 },
  entry: { mode: 'all', conditions: [{ left: 'price:c', operator: 'gt', right: { value: 10 } }] },
  exit: { mode: 'all', conditions: [{ left: 'price:c', operator: 'lt', right: { value: 10 } }] } });

test('window strategy return marks carried positions at the first open and shares the benchmark range without altering replay', () => {
  const bars = barsFor([[10, 11], [12, 13], [20, 21], [23, 24]]), result = engine.runBacktest({ bars, strategy: strategyFor() });
  const snapshot = JSON.stringify(result), range = { start: bars[2].date, end: bars[3].date };
  const performance = engine.windowPerformance(result, range), benchmark = engine.windowBenchmark(result, bars, range), units = 500 / (12 * 1.02 * 1.01);
  near(performance.startEquity, 500 + units * 20); near(performance.endEquity, 500 + units * 24);
  near(performance.returnPct, ((500 + units * 24) / (500 + units * 20) - 1) * 100);
  assert.notEqual(performance.startEquity, result.curve[1].equity);
  for (const key of ['start', 'end', 'firstIndex', 'lastIndex', 'count']) assert.equal(performance[key], benchmark[key]);
  near(engine.windowPerformance(result).returnPct, result.summary.totalReturn);
  assert.equal(JSON.stringify(result), snapshot);
});

test('first-bar entries and exits include their actual fees and slippage in window returns', () => {
  const bars = barsFor([[10, 11], 12, [12, 9], 12]), result = engine.runBacktest({ bars, strategy: strategyFor() }), units = 500 / (12 * 1.02 * 1.01);
  const entry = engine.windowPerformance(result, { start: bars[1].date, end: bars[1].date });
  near(entry.startEquity, 1000); near(entry.returnPct, ((500 + units * 12) / 1000 - 1) * 100);
  const exit = engine.windowPerformance(result, { start: bars[3].date, end: bars[3].date });
  near(exit.startEquity, 500 + units * 12); near(exit.endEquity, 500 + units * 12 * .98 * .99);
  near(exit.returnPct, ((500 + units * 12 * .98 * .99) / (500 + units * 12) - 1) * 100);
  assert.ok(entry.returnPct < 0); assert.ok(exit.returnPct < 0);
});

test('cash-only, partial and gapped minute windows use actual replay points and empty windows have no return', () => {
  const bars = barsFor([11, 12, 13, 14]), strategy = strategyFor(); strategy.entry.conditions[0].right.value = 1000;
  const result = engine.runBacktest({ bars, strategy, start: bars[1].date, end: bars[2].date });
  const partial = engine.windowPerformance(result, { start: bars[0].date, end: bars[2].date });
  assert.equal(partial.count, 2); assert.equal(partial.start, bars[1].date); near(partial.returnPct, 0);
  assert.equal(engine.windowPerformance(result, { start: bars[3].date, end: bars[3].date }), null);
  const minutes = bars.slice(0, 3).map((bar, i) => ({ ...bar, date: '2026-01-05', time: ['10:00', '11:00', '14:30'][i] }));
  const replay = engine.runBacktest({ bars: minutes, strategy, period: '30' });
  const window = engine.windowPerformance(replay, { start: '2026-01-05', end: '2026-01-05', firstIndex: 1, lastIndex: 2 });
  assert.equal(window.count, 2); assert.equal(window.startTime, '11:00'); assert.equal(window.endTime, '14:30'); near(window.returnPct, 0);
});
