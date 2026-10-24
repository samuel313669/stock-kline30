const { dates, stocks, jsonResponse } = require('./ui-fixture.cjs');

function fixture(req) {
  if (req.route !== '/api/stocks/000001') return;
  const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30', n = Number(period);
  const slots = n ? [570, 780].flatMap(start => Array.from({ length: 120 / n }, (_, i) => start + (i + 1) * n))
    .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
  const bars = dates.flatMap((date, d) => slots.map((time, j) => {
    const i = d * slots.length + j, c = i % 6 === 2 ? 110 : i % 6 === 4 ? 190 : 150;
    return [date, time, c === 190 ? 192 : c, 200, 100, c, 100, 10000];
  }));
  const cycles = period === 'cycle' ? Object.fromEntries(bars.map((b, i) => [b[0] + ' ' + b[1], {
    start: b[0] + ' ' + b[1], end: b[0] + ' ' + b[1], labelStart: b[0] + ' ' + b[1], sourceCount: 1,
    observedCount: 1, missingCount: 0, direction: i ? i % 2 ? -1 : 1 : null, forming: i === bars.length - 1
  }])) : undefined;
  return jsonResponse({ ...stocks[0], bars, previousCloses: Object.fromEntries(dates.map(date => [date, { date: '2026-01-02', close: 150 }])),
    meta: { period, ...(cycles ? { basePeriod: 'day' } : {}) },
    ...(cycles ? { baseBars: bars, cycles, cycleContext: { reference: '000001', basePeriod: 'day', basis: 'close', adjust: 'none', signature: 'amplitude-change' } } : {}) });
}
module.exports = fixture;
