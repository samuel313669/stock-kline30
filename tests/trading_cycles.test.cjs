const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../frontend/trading-engine.js');

function fixture() {
  const baseBars = [100, 102, 104, 103, 101, 105, 106].map((c, i) => ({ date: `2026-01-${String(5 + i).padStart(2, '0')}`, time: '15:00', o: c - .5, h: c + 1, l: c - 1, c, v: 100 }));
  const ranges = [[0, 0, 1], [1, 2, 3], [3, 4, 5], [5, 6, null]];
  const bars = ranges.map(([start, end, confirmation]) => {
    const rows = baseBars.slice(start, end + 1);
    const at = index => baseBars[index].date + ' 15:00';
    return { ...rows.at(-1), o: rows[0].o, h: Math.max(...rows.map(row => row.h)), l: Math.min(...rows.map(row => row.l)), v: rows.length * 100,
      cycle: { start: at(start), end: at(end), confirmedAt: confirmation === null ? null : at(confirmation), forming: confirmation === null, sourceCount: rows.length } };
  });
  const strategy = engine.template();
  strategy.entry = { mode: 'all', conditions: [{ left: 'price:c', operator: 'gte', right: { value: 104 } }] };
  strategy.exit = { mode: 'all', conditions: [] };
  strategy.risk.stopLoss = null; strategy.risk.takeProfit = null; strategy.risk.maxBars = null;
  return { bars, baseBars, cycleContext: { basePeriod: 'day', basis: 'close', reference: '000001' }, period: 'cycle', strategy };
}

test('a segment signal waits for the opposite base close and fills at the following base open', () => {
  const input = fixture(), result = engine.runBacktest(input);
  assert.equal(result.baseSignals[0].index, 3);
  assert.equal(result.baseSignals[0].date, '2026-01-08');
  assert.equal(result.baseTrades[0].buyIndex, 4);
  assert.equal(result.trades[0].buyDate, '2026-01-09');
  assert.equal(result.trades[0].buyPrice, input.baseBars[4].o * (1 + input.strategy.costs.slippage / 100));
  assert.equal(result.signals[0].index, 2);
  assert.equal(result.signals[0].evaluatedCycleIndex, 1);
  assert.equal(result.trades[0].buyTime, '09:30');
  assert.equal(result.baseCurve.length, input.baseBars.length);
  assert.equal(result.curve.length, input.bars.length);
});

test('forming segment highs and closes never generate signals', () => {
  const input = fixture();
  input.strategy.entry.conditions[0].right.value = 105;
  const result = engine.runBacktest(input);
  assert.equal(result.signals.length, 0);
  assert.equal(result.trades.length, 0);
});

test('multi-day first segments include every loaded base bar in default and partial-date backtests', () => {
  const input = fixture(), rows = input.baseBars.slice(0, 3);
  input.bars.splice(0, 2, { ...rows.at(-1), o: rows[0].o, h: Math.max(...rows.map(row => row.h)), l: Math.min(...rows.map(row => row.l)), v: 300,
    cycle: { start: rows[0].date + ' 15:00', end: rows.at(-1).date + ' 15:00', confirmedAt: input.baseBars[3].date + ' 15:00', sourceCount: 3 } });
  const result = engine.runBacktest(input);
  assert.equal(result.start, '2026-01-05');
  assert.equal(result.baseCurve.length, 7);
  assert.equal(result.baseCurve[0].date, '2026-01-05');
  assert.equal(result.baseCurve[0].benchmark, input.strategy.capital / (rows[0].o * (1 + input.strategy.costs.slippage / 100) * (1 + input.strategy.costs.fee / 100)) * rows[0].c);
  const partial = engine.runBacktest({ ...input, start: '2026-01-05', end: '2026-01-06' });
  assert.equal(partial.baseCurve.length, 2);
  assert.equal(partial.signals.length, 0);
});

test('risk exits and costs use base bars inside a long segment', () => {
  const input = fixture();
  input.strategy.risk.maxBars = 1;
  const result = engine.runBacktest(input);
  assert.equal(result.baseSignals[1].index, 4);
  assert.equal(result.baseTrades[0].sellIndex, 5);
  assert.equal(result.trades[0].sellDate, '2026-01-10');
  assert.equal(result.trades[0].holdBars, 2);
  assert.match(result.trades[0].reason, /持有到期/);
});

test('invalid or retroactive confirmations are rejected', () => {
  const input = fixture();
  input.bars[1].cycle.confirmedAt = input.bars[1].cycle.end;
  assert.throws(() => engine.runBacktest(input), /确认时间/);
});

test('ending a backtest at the confirmation keeps a pending order and never fills retroactively', () => {
  const input = fixture();
  input.end = '2026-01-08';
  const result = engine.runBacktest(input);
  assert.equal(result.trades.length, 0);
  assert.equal(result.summary.pendingSignals, 1);
  assert.equal(result.baseSignals[0].executionIndex, null);
});


test('weekly base fills retain the actual next-week opening date rather than its ending date', () => {
  const input = fixture(), dates = ['2026-01-09','2026-01-16','2026-01-23','2026-01-30','2026-02-06','2026-02-13','2026-02-20'];
  const starts = ['2026-01-05','2026-01-12','2026-01-19','2026-01-26','2026-02-02','2026-02-09','2026-02-16'];
  input.baseBars.forEach((bar, i) => { bar.date = dates[i]; bar.startDate = starts[i]; });
  [[0,0,1],[1,2,3],[3,4,5],[5,6,null]].forEach(([start,end,confirm],i) => {
    input.bars[i].date = dates[end];
    input.bars[i].cycle = { start: dates[start] + ' 15:00', end: dates[end] + ' 15:00', confirmedAt: confirm === null ? null : dates[confirm] + ' 15:00', forming: confirm === null };
  });
  input.cycleContext.basePeriod = 'week';
  const result = engine.runBacktest(input);
  assert.equal(result.signals[0].date, '2026-01-30');
  assert.equal(result.trades[0].buyDate, '2026-02-02');
  assert.equal(result.trades[0].buyBarAt, '2026-02-06 15:00');
  assert.equal(result.trades[0].buyTime, '09:30');
});

test('cycle window statistics inspect the base equity path and actual closing trades within a segment', () => {
  const input = fixture(); input.strategy.risk.maxBars = 1;
  const result = engine.runBacktest(input), range = { start: input.bars[3].cycle.end, end: input.bars[3].cycle.end, firstIndex: 3, lastIndex: 3 };
  assert.equal(engine.windowTradeCount(result, range), 1);
  assert.equal(engine.windowPerformance(result, range).count, 2);
  assert.equal(engine.windowBenchmark(result, input.bars, range).costBasis, input.baseBars[5].o * (1 + input.strategy.costs.slippage / 100) * (1 + input.strategy.costs.fee / 100));
});

test('an early last weekly observation confirms on Friday and cannot signal in a Wednesday cutoff', () => {
  const input = fixture(), dates = ['2026-01-09','2026-01-16','2026-01-23','2026-01-26','2026-02-06','2026-02-13','2026-02-20'];
  const starts = ['2026-01-05','2026-01-12','2026-01-19','2026-01-26','2026-02-02','2026-02-09','2026-02-16'];
  const confirmations = ['2026-01-16','2026-01-30','2026-02-13',null];
  input.baseBars.forEach((bar, i) => { bar.date = dates[i]; bar.startDate = starts[i]; });
  [[0,0,1],[1,2,3],[3,4,5],[5,6,null]].forEach(([start,end,index],i) => {
    input.bars[i].date = dates[end];
    input.bars[i].cycle = { start: dates[start] + ' 15:00', end: dates[end] + ' 15:00', confirmationIndex: index,
      confirmedAt: index === null ? null : confirmations[i] + ' 15:00', forming: index === null };
  });
  input.cycleContext.basePeriod = 'week';
  input.end = '2026-01-28';
  const before = engine.runBacktest(input);
  assert.equal(before.signals.length, 0);
  assert.equal(before.trades.length, 0);
  input.end = '2026-01-30';
  const confirmed = engine.runBacktest(input);
  assert.equal(confirmed.baseSignals[0].date, '2026-01-30');
  assert.equal(confirmed.summary.pendingSignals, 1);
  assert.equal(confirmed.trades.length, 0);
  delete input.end;
  const complete = engine.runBacktest(input);
  assert.equal(complete.signals[0].date, '2026-01-30');
  assert.equal(complete.trades[0].buyDate, '2026-02-02');
  assert.equal(complete.signals[0].executionAt, '2026-02-02 09:30');
  const latest = structuredClone(input);
  latest.baseBars = latest.baseBars.slice(0, 4);
  latest.bars = latest.bars.slice(0, 3);
  latest.bars[2] = { ...latest.baseBars[3], cycle: { start: dates[3] + ' 15:00', end: dates[3] + ' 15:00', confirmedAt: null, forming: true } };
  const pending = engine.runBacktest(latest);
  assert.equal(pending.end, '2026-01-30', 'a confirmed period close remains available after an early final observation');
  assert.equal(pending.summary.pendingSignals, 1);
  assert.equal(pending.trades.length, 0);
  input.bars[1].cycle.confirmationIndex = 2;
  assert.throws(() => engine.runBacktest(input), /确认时间/);
});

test('a monthly reversal observed early cannot confirm before the month closes', () => {
  const input = fixture(), dates = ['2025-10-31','2025-11-28','2025-12-31','2026-01-19','2026-02-27','2026-03-31','2026-04-30'];
  const starts = ['2025-10-01','2025-11-03','2025-12-01','2026-01-05','2026-02-02','2026-03-02','2026-04-01'];
  const confirmations = ['2025-11-28','2026-01-30','2026-03-31',null];
  input.baseBars.forEach((bar, i) => { bar.date = dates[i]; bar.startDate = starts[i]; });
  [[0,0,1],[1,2,3],[3,4,5],[5,6,null]].forEach(([start,end,index],i) => {
    input.bars[i].date = dates[end];
    input.bars[i].cycle = { start: dates[start] + ' 15:00', end: dates[end] + ' 15:00', confirmationIndex: index,
      confirmedAt: index === null ? null : confirmations[i] + ' 15:00', forming: index === null };
  });
  input.cycleContext.basePeriod = 'month'; input.end = '2026-01-23';
  assert.equal(engine.runBacktest(input).signals.length, 0);
  delete input.end;
  const result = engine.runBacktest(input);
  assert.equal(result.signals[0].date, '2026-01-30');
  assert.equal(result.trades[0].buyDate, '2026-02-02');
});
