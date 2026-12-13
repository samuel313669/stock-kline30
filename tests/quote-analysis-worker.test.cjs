const test = require('node:test');
const assert = require('node:assert/strict');
const { dailyBars, seriesBars } = require('../workers/quote-analysis-worker.cjs');

function record({ open = 1000, high = 1200, low = 900, close = 1100, volume = 100, amount = 123.456 } = {}) {
  const bytes = Buffer.alloc(32);
  [open, high, low, close].forEach((value, i) => bytes.writeUInt32LE(value, 4 + i * 4));
  bytes.writeFloatLE(amount, 20);
  bytes.writeUInt32LE(volume, 24);
  return bytes;
}

test('packed daily records preserve invalid prices, gaps, duplicates and wide volume', () => {
  const dates = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08'];
  const rows = dailyBars({ records: Buffer.concat([
    record(), record({ close: 1150, volume: 4294967295, amount: Infinity }),
    record({ high: 1 }), record(),
  ]).toString('base64'), recordDates: [dates[0], dates[0], dates[1], null], dates, adjust: 'none', scales: {} });
  assert.deepEqual(rows[0], { date: dates[0], time: '15:00', o: 10, h: 12, l: 9, c: 11.5, v: 4294967295,
    amount: null, previousClose: null, adjacent: false });
  assert.deepEqual(rows[1], { date: dates[1], time: '15:00', o: null, h: null, l: null, c: null, v: null,
    amount: null, previousClose: 11.5, adjacent: true });
  assert.deepEqual(rows[2], { date: dates[2], time: '15:00', o: null, h: null, l: null, c: null, v: null,
    amount: null, previousClose: null, adjacent: false });
});

test('scales and intraday overrides keep raw volume and missing price fields', () => {
  const dates = ['2026-01-05', '2026-01-06', '2026-01-07'];
  const input = { records: Buffer.concat([record(), record()]).toString('base64'),
    recordDates: dates.slice(0, 2), dates, adjust: 'qfq', scales: { [dates[0]]: .5, [dates[2]]: 1 },
    intraday: { date: dates[2], time: '15:00', o: 12, h: null, l: null, c: 13, v: null, amount: null } };
  const rows = dailyBars(input);
  assert.equal(rows[0].c, 5.5);
  assert.equal(rows[1].c, null);
  assert.equal(rows[1].v, 100);
  assert.equal(rows[2].c, 13);
  assert.equal(rows[2].h, null);
  assert.equal(rows[2].adjacent, false);
  assert.equal(dailyBars({ ...input, scales: { [dates[0]]: 0 } })[0].c, null);
  assert.equal(dailyBars({ ...input, scales: { [dates[0]]: 1e308 } })[0].c, null);
});

test('incomplete packed records fail explicitly', () => {
  assert.throws(() => dailyBars({ records: Buffer.alloc(31).toString('base64'), recordDates: ['2026-01-05'] }), /长度不完整/);
});

test('cached adjusted series preserve double precision, nulls and gap adjacency', () => {
  const dates = ['2026-01-05', '2026-01-06', '2026-01-07'];
  const cells = [0.1, 1.3, 0.05, 1.1, 4294967295, 123.456,
    NaN, NaN, NaN, NaN, NaN, Infinity, 2, 3, 1, 2.5, 123, 0];
  const records = Buffer.alloc(cells.length * 8);
  cells.forEach((value, index) => records.writeDoubleLE(value, index * 8));
  const bars = seriesBars({ dates, records: records.toString('base64') });
  assert.deepEqual(bars[0], { date: dates[0], time: '15:00', o: .1, h: 1.3, l: .05, c: 1.1,
    v: 4294967295, amount: 123.456, previousClose: null, adjacent: false });
  assert.equal(bars[1].previousClose, 1.1);
  assert.equal(bars[1].c, null);
  assert.equal(bars[1].amount, null);
  assert.equal(bars[2].previousClose, null);
  assert.equal(bars[2].adjacent, false);
  // 48-byte rows permit exact base64 slicing when rewinding a cached prefix.
  assert.deepEqual(seriesBars({ dates: dates.slice(0, 2), records: records.toString('base64').slice(0, 128) }), bars.slice(0, 2));
  assert.throws(() => seriesBars({ dates: dates.slice(0, 1), records: Buffer.alloc(47).toString('base64') }), /长度不完整/);
});
