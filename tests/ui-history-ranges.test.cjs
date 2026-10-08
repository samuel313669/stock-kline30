const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, stocks, year, savedPreferences, indicators } = require('./ui-fixture.cjs');

test('extended day presets retain cross-year history, persist 1920 and reset to 480 without extra stock requests', async t => {
  const days = Array.from({ length: 3840 }, (_, i) => new Date(Date.UTC(Number(year), 0, 14 - i)).toISOString().slice(0, 10)).reverse();
  const fixture = req => {
    if (req.route !== '/api/stocks/000001') return;
    const query = new URL(req.url, 'http://localhost').searchParams;
    if (query.get('period') !== 'day') return;
    assert.equal(query.get('historyDays'), '3840');
    return jsonResponse({ ...stocks[0], bars: days.map((date, i) => [date, '15:00', 10, 11, 9, 10.5, 100, 1000 + i]), meta: { period: 'day', historyDays: 3840 } });
  };
  const storage = { 'kline30.chart-indicators.v3': JSON.stringify({ ...indicators.defaults(), records: { ...indicators.defaults().records, enabled: false } }) };
  const ui = setup(t, fixture, null, storage), { $ } = ui;
  await waitFor(() => $('.chart-svg'));
  for (const size of [960, 1920, 3840]) assert.ok($(`.range-preset[data-days="${size}"]`));
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => $('.zoom-size')?.textContent === '480 / 3840 天');
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  for (const size of [960, 1920, 3840]) {
    $(`.range-preset[data-days="${size}"]`).click();
    await waitFor(() => $('.zoom-size').textContent === `${size} / 3840 天`);
    assert.equal($('.chart-svg').querySelectorAll('[data-bar-index]').length, size);
  }
  $('.range-preset[data-days="1920"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1920 / 3840 天');
  const saved = savedPreferences(ui);
  assert.equal(JSON.parse(saved['kline30.page-preferences.v1']).windows.day, 1920);
  $('.reset-zoom').click();
  await waitFor(() => $('.zoom-size').textContent === '480 / 3840 天');
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  const restored = setup(t, fixture, null, saved);
  await waitFor(() => restored.$('.zoom-size')?.textContent === '1920 / 3840 天');
  assert.deepEqual(ui.errors, []);
  assert.deepEqual(restored.errors, []);
});

test('weekly and monthly charts retain historical years, default to 480 periods and clamp insufficient data', async t => {
  const fixture = req => {
    if (req.route !== '/api/stocks/000001') return;
    const period = new URL(req.url, 'http://localhost').searchParams.get('period');
    if (!['week', 'month'].includes(period)) return;
    const days = Array.from({ length: 600 }, (_, i) => {
      const date = period === 'month' ? new Date(Date.UTC(Number(year), -599 + i, 1)) : new Date(Date.UTC(Number(year), 0, 14 - 7 * (599 - i)));
      return date.toISOString().slice(0, 10);
    });
    return jsonResponse({ ...stocks[0], bars: days.map(date => [date, '15:00', 10, 11, 9, 10.5, 100, 1000]), meta: { period } });
  };
  const ui = setup(t, fixture, null), { $ } = ui;
  await waitFor(() => $('.chart-svg'));
  for (const [period, unit] of [['week', '周'], ['month', '月']]) {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('.zoom-size')?.textContent === `480 / 600 ${unit}`);
    assert.equal($('.chart-svg').querySelectorAll('[data-bar-index]').length, 480);
    $('.range-preset[data-days="3840"]').click();
    await waitFor(() => $('.zoom-size').textContent === `600 / 600 ${unit}`);
    assert.match($('.range-preset[data-days="3840"]').title, /本地仅有600/);
    assert.equal($('.chart-svg').querySelectorAll('[data-bar-index]').length, 600);
    $('.reset-zoom').click();
    await waitFor(() => $('.zoom-size').textContent === `480 / 600 ${unit}`);
  }
  assert.deepEqual(ui.errors, []);
});

test('weekly and monthly windows preserve earlier-year positions after reload', async t => {
  const fixture = req => {
    if (req.route !== '/api/stocks/000001') return;
    const period = new URL(req.url, 'http://localhost').searchParams.get('period');
    if (!['week', 'month'].includes(period)) return;
    const days = Array.from({ length: 6 }, (_, i) => new Date(Date.UTC(Number(year) - 1, period === 'month' ? i : 0, period === 'month' ? 28 : 7 + i * 7)).toISOString().slice(0, 10));
    return jsonResponse({ ...stocks[0], bars: days.map(date => [date, '15:00', 10, 11, 9, 10.5, 100, 1000]), meta: { period } });
  };
  for (const period of ['week', 'month']) {
    const ui = setup(t, fixture, null, { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: stocks[0].key, period, adjustment: 'none' }) });
    await waitFor(() => ui.$('.zoom-size')?.textContent.startsWith('6 / 6'));
    ui.$('.range-preset[data-days="1"]').click();
    await waitFor(() => ui.$('.zoom-size').textContent.startsWith('1 / 6'));
    ui.$('.first-window').click();
    await waitFor(() => ui.$('.date-slider').value === '0');
    const start = ui.$('.stock-view').dataset.windowStart;
    assert.ok(start.startsWith(String(Number(year) - 1)));
    const restored = setup(t, fixture, null, savedPreferences(ui));
    await waitFor(() => restored.$('.zoom-size')?.textContent.startsWith('1 / 6'));
    assert.equal(restored.$('.stock-view').dataset.windowStart, start);
    assert.deepEqual(ui.errors, []);
    assert.deepEqual(restored.errors, []);
  }
});
