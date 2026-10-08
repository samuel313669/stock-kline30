const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, stocks, year, referenceFixture, indicators, dates } = require('./ui-fixture.cjs');

const settings = { enabled: true, threshold: 5, boardIds: ['sh:000001', 'sh:881001'] };
const storage = { 'kline30.chart-indicators.v3': JSON.stringify({ ...indicators.defaults(), records: { ...indicators.defaults().records, enabled: false } }) };
const markerRequests = ui => ui.requests.filter(req => req.route === '/api/board-indices/markers');

test('index and industry calculations follow cross-year presets, panning and visible window dates', async t => {
  const days = Array.from({ length: 1000 }, (_, i) => new Date(Date.UTC(Number(year), 0, 14 - 999 + i)).toISOString().slice(0, 10));
  const events = [days[300], days[700], days[999]].map(date => ({ date, sources: [
    { boardId: 'sh:000001', name: '上证指数', change: 6, reasons: ['up'] },
    { boardId: 'sh:881001', name: '煤炭', change: 8, reasons: ['up'] }
  ] }));
  const ui = setup(t, req => {
    if (req.route === '/api/stocks/000001' && new URL(req.url, 'http://localhost').searchParams.get('period') === 'day') {
      return jsonResponse({ ...stocks[0], bars: days.map(date => [date, '15:00', 10, 11, 9, 10.5, 100]), meta: { period: 'day', historyDays: 3840 } });
    }
    if (req.route === '/api/board-indices/markers') return jsonResponse({ start: req.body.start, end: req.body.end,
      markers: events.filter(event => event.date >= req.body.start && event.date <= req.body.end), boards: [], issues: [] });
    return referenceFixture(req);
  }, settings, storage);
  const { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  $('.chart-period-button[data-period="day"]').click();
  const settled = async (start, end, count) => {
    await waitFor(() => markerRequests(ui).at(-1)?.body.start === start && markerRequests(ui).at(-1)?.body.end === end
      && $('.marker-status').textContent.includes(`共 ${count} 个触发日`));
    assert.equal($('.stock-view').dataset.windowStart, start);
    assert.equal($('.stock-view').dataset.windowEnd, end);
    assert.match($('.marker-status').textContent, new RegExp(`${start} — ${end}`));
    assert.deepEqual(markerRequests(ui).at(-1).body.boardIds, settings.boardIds);
  };
  await settled(days[520], days[999], 2);
  $('.range-preset[data-days="960"]').click();
  await settled(days[40], days[999], 3);
  $('.range-preset[data-days="1920"]').click();
  await settled(days[0], days[999], 3);
  const count = markerRequests(ui).length;
  $('.range-preset[data-days="3840"]').click();
  $('.hide-all').click();
  await waitFor(() => $('.chart-svg [data-bar-index]').getAttribute('display') === 'none');
  assert.equal(markerRequests(ui).length, count);
  $('.show-all').click();
  $('.range-preset[data-days="480"]').click();
  await settled(days[520], days[999], 2);
  $('.first-window').click();
  await settled(days[0], days[479], 1);
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 2);
  assert.equal($('[data-reference-marker-type="index"][data-reference-marker-date]').dataset.referenceMarkerDate, days[300]);
  assert.equal($('[data-reference-marker-type="industry"][data-reference-marker-date]').dataset.referenceMarkerDate, days[300]);
  assert.deepEqual(ui.errors, []);
});

test('weekly and monthly marker ranges start on the first trading day of the visible period', async t => {
  const ui = setup(t, req => {
    if (req.route === '/api/stocks/000001') {
      const period = new URL(req.url, 'http://localhost').searchParams.get('period');
      if (['week', 'month'].includes(period)) {
        const end = dates.at(-1), start = period === 'week' ? dates[7] : dates[0];
        return jsonResponse({ ...stocks[0], bars: [[end, '15:00', 10, 11, 9, 10.5, 100]], periodStarts: { [end]: start }, meta: { period } });
      }
    }
    return referenceFixture(req);
  }, settings);
  await waitFor(() => ui.$('.chart-svg'));
  for (const [period, start] of [['week', dates[7]], ['month', dates[0]]]) {
    ui.$(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => ui.$('.chart-period-button[aria-pressed="true"]').dataset.period === period
      && markerRequests(ui).at(-1)?.body.start === start && markerRequests(ui).at(-1)?.body.end === dates.at(-1)
      && ui.$('.marker-status').textContent.includes('个触发日'));
    assert.equal(ui.$('.stock-view').dataset.windowStart, start);
    assert.match(ui.$('.marker-status').textContent, new RegExp(`${start} — ${dates.at(-1)}`));
  }
  assert.deepEqual(ui.errors, []);
});

test('changing date windows aborts earlier marker requests and ignores late results', async t => {
  let oldRequest, resolveOld;
  const ui = setup(t, req => {
    if (req.route === '/api/board-indices/markers' && !oldRequest) {
      oldRequest = req;
      return new Promise(resolve => { resolveOld = resolve; });
    }
    return referenceFixture(req);
  });
  const { $, window } = ui;
  await waitFor(() => oldRequest && $('.chart-svg'));
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => markerRequests(ui).at(-1)?.body.start === dates.at(-1) && $('.marker-status').textContent.includes('共 0 个触发日'));
  assert.equal(oldRequest.signal.aborted, true);
  resolveOld(jsonResponse({ markers: [{ date: dates[2], sources: [{ boardId: 'sz:399006', name: '创业板指', change: 6 }] }], boards: [], issues: [] }));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(window.document.querySelectorAll('[data-reference-marker-date]').length, 0);
  assert.match($('.marker-status').textContent, new RegExp(`${dates.at(-1)} — ${dates.at(-1)} · 共 0`));
  assert.deepEqual(ui.errors, []);
});
