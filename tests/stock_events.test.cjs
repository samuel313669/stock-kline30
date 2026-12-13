const test = require('node:test');
const assert = require('node:assert/strict');
const { project, groups, validate } = require('../frontend/stock-event-markers.js');
const indicators = require('../frontend/chart-indicators.js');
const settings = { enabled: true, up: true, down: true };
const event = (publishedAt, changes = {}) => ({ id: publishedAt, key: '000001', publishedAt, direction: 'bullish', title: '签订重大合同', reason: '重大合同', precision: 'time', ...changes });
const bar = (date, time = '15:00') => ({ date, time });

test('publication projects strictly after its time across intraday, after-close, weekend and date-only notices', () => {
  const bars = [bar('2026-01-09', '10:00'), bar('2026-01-09', '10:30'), bar('2026-01-09'), bar('2026-01-12', '10:00')];
  const events = ['2026-01-09 09:00:00', '2026-01-09 10:00:00', '2026-01-09 15:00:00', '2026-01-10 12:00:00', '2026-01-09 23:59:59', '2026-01-12 18:00:00'].map(at => event(at));
  assert.deepEqual(project(events, bars).map(row => row.index), [0, 1, 3, 3, 3, null]);
});

test('weekly and monthly reference cutoffs exclude later announcements and retain original timestamps', () => {
  const events = [event('2026-01-08 14:00:00'), event('2026-01-09 10:00:00'), event('2026-01-15 18:00:00')];
  const output = project(events, [bar('2026-01-08'), null, bar('2026-01-15')], 'week');
  assert.deepEqual(output.map(row => row.index), [0, 2, null]);
  assert.equal(output[1].publishedAt, events[1].publishedAt);
  assert.equal(project([event('2026-01-30 16:00:00')], [bar('2026-01-29')], 'month')[0].index, null);
});

test('known calendars prevent old leading notices from being squeezed onto the first loaded candle', () => {
  const events = [event('2026-01-02 10:00:00', { calendarKnown: true, effectiveDate: '2026-01-02' }),
    event('2026-01-02 18:00:00', { calendarKnown: true, effectiveDate: '2026-01-05' }),
    event('2026-01-10 10:00:00', { calendarKnown: true, effectiveDate: null })];
  assert.deepEqual(project(events, [bar('2026-01-05')]).map(row => row.index), [null, 0, null]);
  assert.equal(project([event('2026-01-05 18:00:00', { calendarKnown: true, effectiveDate: null })], [bar('2026-01-06', '10:00')])[0].index, 0,
    'Observed minute bars remain usable when the local daily file has not caught up');
  assert.equal(project([event('2026-01-05 10:00:00', { calendarKnown: true, effectiveDate: '2026-01-05' })], [bar('2026-01-08')], 'week')[0].index, 0);
});

test('same-candle directions group independently, retain all details and honor visibility filters', () => {
  const events = [event('2026-01-05 09:00:00'), event('2026-01-05 09:01:00'), event('2026-01-05 09:02:00', { direction: 'bearish' }),
    event('2026-01-05 09:03:00', { hidden: true }), event('2026-01-05 09:04:00', { direction: null })];
  const bars = [bar('2026-01-05')], result = groups(events, bars, settings);
  assert.deepEqual(result.map(row => [row.direction, row.events.length]), [['bullish', 2], ['bearish', 1]]);
  assert.match(result[0].title, /09:00:00.*09:01:00/);
  assert.equal(groups(events, bars, { ...settings, up: false }).length, 1);
  assert.deepEqual(groups(events, bars, { ...settings, enabled: false }), []);
});

test('stock event preferences validate and legacy chart styles gain arrows without changing existing classes', () => {
  assert.deepEqual(validate(settings), settings);
  for (const value of [null, [], { ...settings, enabled: 1 }, { ...settings, extra: true }]) assert.throws(() => validate(value));
  const normalized = indicators.normalizeSettings({ ...indicators.defaults(), markerStyle: 'triangle' });
  assert.equal(normalized.markerStyles.stockEvent, 'arrow');
  assert.equal(normalized.markerStyles.industry, 'triangle');
  assert.equal(indicators.normalizeSettings({ ...normalized, markerStyles: { ...normalized.markerStyles, stockEvent: 'line' } }).markerStyles.stockEvent, 'line');
});
