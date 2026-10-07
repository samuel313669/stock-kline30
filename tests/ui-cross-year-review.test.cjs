const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, stocks, year } = require('./ui-fixture.cjs');
const previousYear = String(Number(year) - 1);
const historicalDays = [`${previousYear}-01-08`, `${previousYear}-01-09`];
const currentDays = [`${year}-01-08`, `${year}-01-09`];
function fixture(req) {
  const query = new URL(req.url, 'http://localhost').searchParams;
  if (req.route === '/api/stocks/000001/daily-returns') {
    const days = query.get('allHistory') === '1' ? [...historicalDays, ...currentDays] : currentDays;
    return jsonResponse({ key: stocks[0].key, rows: days.map(date => ({ date, baselineDate: date.slice(0, 4) + '-01-07',
      returnPct: 1, returnRatio: ['1', '1'] })), meta: { source: '固定测试日线', adjustment: '不复权' } });
  }
  if (req.route === '/api/stocks/000001') {
    const period = query.get('period'), days = ['day', 'week', 'month'].includes(period) ? [...historicalDays, ...currentDays] : currentDays;
    return jsonResponse({ ...stocks[0], bars: days.map(date => [date, '15:00', 10, 11, 9, 10.5, 100]),
      dailyBars: days.map(date => [date, '15:00', 10, 11, 9, 10.5, 100]), meta: { period } });
  }
}
const preferences = period => ({ 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: stocks[0].key, period, adjustment: 'none', view: 'chart' }) });

test('weekly and monthly daily-return requests explicitly include historical data', async t => {
  for (const period of ['week', 'month']) {
    const ui = setup(t, fixture, null, preferences(period));
    await waitFor(() => ui.$('.stock-view') && ui.requests.some(req => req.route.endsWith('/daily-returns')));
    const query = new URL(ui.requests.find(req => req.route.endsWith('/daily-returns')).url, 'http://localhost').searchParams;
    assert.equal(query.get('allHistory'), '1', period);
    assert.equal(query.has('historyDays'), false, 'long history cannot be truncated to the day-chart limit');
    assert.deepEqual(ui.errors, []);
  }
});

test('historical daily-return windows and interval comparisons retain valid samples and historical labels', async t => {
  const ui = setup(t, fixture, null, preferences('week'));
  await waitFor(() => ui.$('.stock-view'));
  const root = ui.window.document.createElement('section'); ui.window.document.body.appendChild(root);
  const panel = ui.window.createDailyReturns({ root, request: async url => (await ui.window.fetch(url)).json(),
    key: stocks[0].key, year, adjustment: 'none', allHistory: true, esc: text => text });
  t.after(() => panel.dispose());
  panel.setWindow(historicalDays);
  panel.setSegments([
    { id: 'old', start: historicalDays[0], end: historicalDays[1], dates: historicalDays, triggerDate: historicalDays[1] },
    { id: 'new', start: currentDays[0], end: currentDays[1], dates: currentDays, triggerDate: currentDays[1] }
  ]);
  await waitFor(() => root.querySelector('[data-comparison-metric="count"]'));
  assert.match(root.querySelector('.daily-metrics').textContent, /有效天数2/);
  assert.deepEqual([...root.querySelectorAll('[data-comparison-metric="count"] td')].slice(0, 2).map(node => node.textContent), ['2', '2']);
  assert.match(root.querySelector('.daily-comparison-note').textContent, /全部已载入日期/);
  assert.doesNotMatch(root.querySelector('.daily-comparison-note').textContent, /按全年/);
  assert.deepEqual(ui.errors, []);
});

for (const period of ['day', 'week', 'month']) {
  test(`${period} schemes restore valid previous-year anchors and still reject invalid dates`, async t => {
    const ui = setup(t, fixture, null, preferences(period)), { $, window } = ui;
    await waitFor(() => $('.stock-view') && $('#app').getAttribute('aria-busy') === 'false');
    $('.scheme-name').value = '跨年方案'; $('.scheme-save').click();
    await waitFor(() => $('.scheme-status').textContent.includes('已保存'));
    const record = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
    record.settings.chart.anchorStart = `${previousYear}-01-09`;
    window.localStorage.setItem('kline30.research-schemes.v1', JSON.stringify([record]));
    const reopened = setup(t, fixture, null, {
      ...preferences(period), 'kline30.research-schemes.v1': JSON.stringify([record])
    });
    await waitFor(() => reopened.$('.stock-view'));
    const list = reopened.$('.scheme-list'); list.value = record.id;
    list.dispatchEvent(new reopened.window.Event('change', { bubbles: true }));
    reopened.$('.scheme-restore').click();
    await waitFor(() => reopened.$('.scheme-status').textContent.includes('方案已恢复'));
    assert.equal(reopened.$('.chart-period-button[aria-pressed="true"]').dataset.period, period);
    for (const anchorStart of [`${previousYear}-02-30`, `${Number(year) + 1}-01-09`]) {
      record.settings.chart.anchorStart = anchorStart;
      const invalid = setup(t, fixture, null, { ...preferences(period), 'kline30.research-schemes.v1': JSON.stringify([record]) });
      await waitFor(() => invalid.$('.stock-view'));
      const selected = invalid.$('.scheme-list'); selected.value = record.id;
      selected.dispatchEvent(new invalid.window.Event('change', { bubbles: true }));
      invalid.$('.scheme-restore').click();
      await waitFor(() => invalid.$('.scheme-status').textContent.includes('方案图表设置无效'));
      assert.deepEqual(invalid.errors, []);
    }
    assert.deepEqual([...ui.errors, ...reopened.errors], []);
  });
}

test('minute schemes continue rejecting previous-year anchors', async t => {
  const ui = setup(t, fixture, null, preferences('30')), { $, window } = ui;
  await waitFor(() => $('.stock-view'));
  $('.scheme-name').value = '分钟方案'; $('.scheme-save').click();
  const record = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  record.settings.chart.anchorStart = historicalDays[1];
  const restored = setup(t, fixture, null, { ...preferences('30'), 'kline30.research-schemes.v1': JSON.stringify([record]) });
  await waitFor(() => restored.$('.stock-view'));
  const list = restored.$('.scheme-list'); list.value = record.id;
  list.dispatchEvent(new restored.window.Event('change', { bubbles: true }));
  restored.$('.scheme-restore').click();
  await waitFor(() => restored.$('.scheme-status').textContent.includes('方案图表设置无效'));
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});
