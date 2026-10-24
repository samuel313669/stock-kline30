const { dates, stocks, jsonResponse } = require('./ui-fixture.cjs');

function fixture(req) {
  if (req.route !== '/api/stocks/000001') return;
  const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30', n = Number(period);
  const slots = n ? [570, 780].flatMap(start => Array.from({ length: 120 / n }, (_, i) => start + (i + 1) * n))
    .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
  const bars = dates.flatMap((date, d) => slots.map((time, j) => {
    const i = d * slots.length + j;
    const row = i % 6 === 2 ? [114, 116, 100, 115, 300] : i % 6 === 4 ? [194, 196, 180, 195, 300] : [150, 200, 100, 150, 100];
    return [date, time, ...row, row[4] * 100];
  }));
  const cycles = period === 'cycle' ? Object.fromEntries(bars.map((b, i) => [b[0] + ' ' + b[1], {
    start: b[0] + ' ' + b[1], end: b[0] + ' ' + b[1], labelStart: b[0] + ' ' + b[1], sourceCount: 1,
    observedCount: 1, missingCount: 0, direction: i ? i % 2 ? -1 : 1 : null, forming: i === bars.length - 1
  }])) : undefined;
  return jsonResponse({ ...stocks[0], bars, meta: { period, ...(cycles ? { basePeriod: 'day' } : {}) },
    ...(cycles ? { baseBars: bars, cycles, cycleContext: { reference: '000001', basePeriod: 'day', basis: 'close', adjust: 'none', signature: 'volume-pattern' } } : {}) });
}
module.exports = fixture;
