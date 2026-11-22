const { jsonResponse, stocks, dates } = require('./ui-fixture.cjs');

module.exports = function fixture(req) {
  if (req.route !== '/api/stocks/000001') return;
  const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
  const n = Number(period), slots = n ? [570, 780].flatMap(start => Array.from({ length: 120 / n }, (_, i) => start + (i + 1) * n))
    .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
  const candles = [[110, 115, 95, 100], [99, 116, 94, 111], [112, 117, 93, 98]];
  const bars = dates.flatMap((date, day) => slots.map((time, j) => {
    const i = day * slots.length + j;
    return [date, time, ...(candles[i] || [103, 106, 100, i % 3 === 0 ? 103 : i % 2 ? 104 : 102]), 1000, 10000];
  }));
  const cycles = period === 'cycle' ? Object.fromEntries(bars.map(b => [b[0] + ' ' + b[1], {
    start: b[0] + ' ' + b[1], end: b[0] + ' ' + b[1], sourceCount: 1, observedCount: 1, missingCount: 0
  }])) : undefined;
  return jsonResponse({ ...stocks[0], bars, calendar: dates,
    previousCloses: Object.fromEntries(dates.map(date => [date, { close: 100, date: '2026-01-01' }])),
    meta: { period, ...(period === 'cycle' ? { basePeriod: 'day' } : {}) },
    ...(cycles ? { baseBars: bars, cycles, cycleContext: { reference: '000001', basePeriod: 'day', basis: 'close', adjust: 'none', signature: 'candle-patterns' } } : {}) });
};
