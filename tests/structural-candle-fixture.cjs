const { jsonResponse, stocks, dates } = require('./ui-fixture.cjs');

// Independent valid price sequences, OHLC order. Bearish cases reflect the bullish ones.
const samples = {
  bullishHarami: [[120, 121, 99, 100], [102, 112, 101, 110]],
  piercingLine: [[120, 121, 99, 100], [104, 117, 103, 116]],
  morningStar: [[120, 121, 99, 100], [102, 107, 101, 106], [103, 117, 102, 116]],
  threeWhiteSoldiers: [[100, 121, 99, 120], [118, 139, 117, 138], [136, 157, 135, 156]],
  risingThreeMethods: [[100, 121, 99, 120], [116, 120, 109, 111], [110, 114, 103, 112], [109, 111, 101, 109], [110, 127, 109, 126]],
  doji: [[110, 120, 100, 110]],
  dragonflyDoji: [[118, 120, 100, 118]],
  gravestoneDoji: [[102, 120, 100, 102]]
};
const opposites = { bearishHarami: 'bullishHarami', darkCloudCover: 'piercingLine', eveningStar: 'morningStar',
  threeBlackCrows: 'threeWhiteSoldiers', fallingThreeMethods: 'risingThreeMethods' };
for (const [mode, origin] of Object.entries(opposites)) samples[mode] = samples[origin].map(([o, h, l, c]) => [240 - o, 240 - l, 240 - h, 240 - c]);
const slotsFor = period => Number(period) ? [570, 780].flatMap(start => Array.from({ length: 120 / Number(period) }, (_, i) => start + (i + 1) * Number(period)))
  .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
const barsFor = (rows, period = 'day') => {
  const slots = slotsFor(period);
  return rows.map(([o, h, l, c], i) => ({
    date: period === 'week' ? new Date(Date.UTC(2026, 0, 9 + i * 7)).toISOString().slice(0, 10)
      : period === 'month' ? new Date(Date.UTC(2026, i + 1, 0)).toISOString().slice(0, 10) : dates[Math.floor(i / slots.length)],
    time: slots[i % slots.length], o, h, l, c }));
};
function fixtureFor(mode) {
  return req => {
    if (req.route !== '/api/stocks/000001') return;
    const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
    const rows = [...samples[mode], ...Array.from({ length: 7 - samples[mode].length }, () => [108, 121, 99, 112])];
    const bars = barsFor(rows, period).map(b => [b.date, b.time, b.o, b.h, b.l, b.c, 1000, 10000]);
    const cycles = period === 'cycle' ? Object.fromEntries(bars.map(b => [b[0] + ' ' + b[1], {
      start: b[0] + ' ' + b[1], end: b[0] + ' ' + b[1], sourceCount: 1, observedCount: 1, missingCount: 0
    }])) : undefined;
    return jsonResponse({ ...stocks[0], bars, calendar: [...new Set(bars.map(b => b[0]))], previousCloses: {}, meta: { period, ...(cycles ? { basePeriod: 'day' } : {}) },
      ...(cycles ? { baseBars: bars, cycles, cycleContext: { reference: '000001', basePeriod: 'day', basis: 'close', adjust: 'none', signature: 'structure' } } : {}) });
  };
}
module.exports = { samples, slotsFor, barsFor, fixtureFor };
