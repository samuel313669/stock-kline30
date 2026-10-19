const horizons = [5, 10, 15, 20];
const fields = ['startClose', 'endClose', 'returnPct', 'segmentReturnPct', 'high', 'low', 'amplitude', 'volume', 'amount'];
const shift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);

function baselineResult(body) {
  const requested = body.days ? [body.days] : horizons;
  return { anchorDate: body.anchorDate, requestedAnchorDate: body.anchorDate, adjust: body.adjust, calendar: '共同测试日历',
    ranges: Object.fromEntries(requested.map(days => [days, {
      before: { days, start: shift(body.anchorDate, -days), end: body.anchorDate },
      after: { days, start: body.anchorDate, end: shift(body.anchorDate, days) }
    }])), segmentRanges: Object.fromEntries(requested.map(days => [days, {
      before: { days: 5, start: shift(body.anchorDate, -days), end: shift(body.anchorDate, -days + 5) },
      after: { days: 5, start: shift(body.anchorDate, days - 5), end: shift(body.anchorDate, days) }
    }])), rows: body.codes.map(key => ({ key, meta: {}, windows: Object.fromEntries(requested.map(days => [days,
      Object.fromEntries(['before', 'after'].map(side => [side, {
        startClose: side === 'before' ? 10 : 12, endClose: side === 'before' ? 12 : 15,
        returnPct: side === 'before' ? 20 : 25, segmentReturnPct: days,
        high: 16, low: 9, amplitude: 70, volume: days * 100, amount: days * 1000,
        expectedDays: days, observedDays: days, reasons: Object.fromEntries(fields.map(field => [field, '']))
      }]))])) })) };
}
module.exports = { baselineResult, horizons, fields, shift };
