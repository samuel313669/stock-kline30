const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../frontend/trading-engine.js');

const curve = [
  ['2026-01-05', '10:00'], ['2026-01-05', '10:30'], ['2026-01-05', '11:00'],
  ['2026-01-05', '11:30'], ['2026-01-06', '10:00'], ['2026-01-06', '10:30']
].map(([date, time], index) => ({ date, time, index }));
const closed = (buyIndex, sellIndex) => ({ status: 'closed', buyIndex, sellIndex,
  buyDate: curve[buyIndex].date, buyTime: curve[buyIndex].time,
  sellDate: curve[sellIndex].date, sellTime: curve[sellIndex].time });
const result = { curve, trades: [closed(0, 1), closed(1, 3), closed(2, 5),
  { status: 'open', buyIndex: 2, buyDate: curve[2].date, sellIndex: null }] };

test('window trade counts include actual sells at both boundaries and entries before the window', () => {
  const snapshot = JSON.stringify(result);
  assert.equal(engine.windowTradeCount(result, { start: '2026-01-05', end: '2026-01-05', firstIndex: 2, lastIndex: 3 }), 1);
  assert.equal(engine.windowTradeCount(result, { start: '2026-01-05', end: '2026-01-05', firstIndex: 1, lastIndex: 3 }), 2);
  assert.equal(engine.windowTradeCount(result, { start: '2026-01-06', end: '2026-01-06' }), 1);
  assert.equal(engine.windowTradeCount(result), 3);
  assert.equal(JSON.stringify(result), snapshot);
});

test('window trade counts distinguish valid zero samples from no replay intersection or missing records', () => {
  assert.equal(engine.windowTradeCount(result, { start: '2026-01-05', end: '2026-01-05', firstIndex: 2, lastIndex: 2 }), 0);
  assert.equal(engine.windowTradeCount({ curve, trades: [] }), 0);
  assert.equal(engine.windowTradeCount(result, { start: '2026-01-07', end: '2026-01-08' }), null);
  assert.equal(engine.windowTradeCount({ curve }), null);
  assert.equal(engine.windowTradeCount({ curve: [], trades: [] }), null);
  assert.equal(engine.windowTradeCount(null), null);
});

test('partial windows use actual candles and missing sell candles or mismatched timestamps are not fabricated', () => {
  assert.equal(engine.windowTradeCount(result, { start: '2025-12-01', end: '2026-01-05', lastIndex: 1 }), 1);
  assert.equal(engine.windowTradeCount({ ...result, curve: curve.filter(point => point.index !== 3) },
    { start: '2026-01-05', end: '2026-01-05', firstIndex: 2, lastIndex: 3 }), 0);
  const mismatched = { curve, trades: [{ ...closed(0, 1), sellTime: '11:30' }, { ...closed(1, 3), sellDate: '2026-01-06' }] };
  assert.equal(engine.windowTradeCount(mismatched), 0);
});
