const prices = [10, 9, 7, 9, 11, 10, 9, 5, 10, 12, 10, 11, 15, 10, 10, 9, 10, 8, 12, 10, 9, 14, 6, 10];
const date = i => new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10);
function stockData(period = '30', adjust = 'none', key = '000001') {
  const n = Number(period), times = n ? [570, 780].flatMap(start => Array.from({ length: 120 / n }, (_, i) => start + (i + 1) * n))
    .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
  const count = Math.max(40, times.length * 3), factor = adjust === 'qfq' ? 2 : 1;
  const bars = Array.from({ length: count }, (_, i) => {
    const c = prices[i % prices.length], o = c + (i % 3 - 1) * .2;
    return [date(n ? Math.floor(i / times.length) : i), times[i % times.length], o * factor,
      (Math.max(o, c) + 1) * factor, (Math.min(o, c) - 1) * factor, c * factor, 100 + i, (100 + i) * c];
  });
  const cycles = period === 'cycle' ? Object.fromEntries(bars.map((b, i) => [b[0] + ' ' + b[1], {
    start: b[0] + ' ' + b[1], end: b[0] + ' ' + b[1], labelStart: b[0] + ' ' + b[1], sourceCount: 1,
    observedCount: 1, missingCount: 0, direction: i ? i % 2 ? 1 : -1 : null, forming: i === bars.length - 1
  }])) : null;
  return { key, code: key + '.SZ', name: key === '000001' ? '价位测试甲' : '价位测试乙', exchange: 'sz', bars,
    calendar: Array.from({ length: count }, (_, i) => date(i)), meta: { period, adjustmentKey: adjust, ...(cycles ? { basePeriod: 'day' } : {}) },
    ...(cycles ? { baseBars: bars, cycles, cycleContext: { reference: key, basePeriod: 'day', basis: 'close', adjust, signature: 'price-level-colors' } } : {}) };
}
function fixture(req) {
  if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return;
  const query = new URL(req.url, 'http://localhost').searchParams;
  return new Response(JSON.stringify(stockData(query.get('period') || '30', query.get('adjust') || 'none', req.route.split('/').at(-1))),
    { headers: { 'Content-Type': 'application/json' } });
}
module.exports = { fixture, stockData };
