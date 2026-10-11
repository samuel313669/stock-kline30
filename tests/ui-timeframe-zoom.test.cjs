const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, stocks, year, savedPreferences, indicators } = require('./ui-fixture.cjs');

function zoomFixture(req) {
  if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return;
  const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
  const count = ({ day: 90, week: 30, month: 5 })[period] || 45;
  const slots = ['day', 'week', 'month'].includes(period) ? ['15:00'] : [570, 780].flatMap(start =>
    Array.from({ length: 120 / Number(period) }, (_, i) => {
      const end = start + (i + 1) * Number(period);
      return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
    }));
  const dates = Array.from({ length: count }, (_, i) => new Date(Date.UTC(Number(year), 0, 1 + i)).toISOString().slice(0, 10));
  return jsonResponse({ ...stocks.find(stock => stock.key === req.route.split('/')[3]), meta: { period },
    bars: dates.flatMap(date => slots.map(time => [date, time, 10, 11, 9, 10.5, 100])) });
}

const ready = (ui, period) => ui.$('#app').getAttribute('aria-busy') === 'false'
  && ui.$('.chart-period-button[aria-pressed="true"]')?.dataset.period === period;
const storage = { 'kline30.chart-indicators.v3': JSON.stringify({ ...indicators.defaults(),
  records: { ...indicators.defaults().records, enabled: false } }) };

test('chart wheel zoom requires Ctrl, resets partial gestures and preserves horizontal panning', async t => {
  const ui = setup(t, zoomFixture, null, storage), { $, window } = ui;
  await waitFor(() => ready(ui, '30'));
  $('.stock-view').setDateWindow(10, 20);
  await waitFor(() => $('.zoom-size').textContent === '20 / 45 天' && $('.date-slider').value === '10');
  const plot = $('.chart-scroll');
  Object.defineProperty(plot, 'clientWidth', { value: 1200 });
  const wheel = (deltaY, options = {}) => {
    const event = new window.WheelEvent('wheel', { deltaY, clientX: 60 + 1122 * .25, bubbles: true, cancelable: true, ...options });
    plot.dispatchEvent(event); return event;
  };
  for (const deltaMode of [0, 1, 2]) assert.equal(wheel(-120, { deltaMode }).defaultPrevented, false);
  assert.equal(wheel(-120, { metaKey: true }).defaultPrevented, false);
  assert.equal($('.zoom-size').textContent, '20 / 45 天');
  assert.equal($('.date-slider').value, '10');
  assert.equal(wheel(-30, { ctrlKey: true }).defaultPrevented, true);
  assert.equal(wheel(-120).defaultPrevented, false);
  assert.equal(wheel(-30, { ctrlKey: true }).defaultPrevented, true);
  await new Promise(resolve => window.requestAnimationFrame(resolve));
  assert.equal($('.zoom-size').textContent, '20 / 45 天');
  wheel(-30, { ctrlKey: true });
  await waitFor(() => $('.zoom-size').textContent === '16 / 45 天');
  assert.equal($('.date-slider').value, '11');
  wheel(60, { ctrlKey: true });
  await waitFor(() => $('.zoom-size').textContent === '20 / 45 天' && $('.date-slider').value === '10');
  assert.equal(wheel(120, { shiftKey: true }).defaultPrevented, true);
  await waitFor(() => $('.date-slider').value === '13');
  assert.equal(wheel(-120, { shiftKey: true }).defaultPrevented, true);
  await waitFor(() => $('.date-slider').value === '10');
  assert.equal(wheel(0, { deltaX: 120 }).defaultPrevented, true);
  await waitFor(() => $('.date-slider').value === '12');
  assert.equal(wheel(0, { deltaX: -120 }).defaultPrevented, true);
  await waitFor(() => $('.date-slider').value === '10');
  assert.equal($('.zoom-size').textContent, '20 / 45 天');
  assert.deepEqual(ui.errors, []);
});

test('timeframe switches retain candle density through rounding, short history, cached charts and reload', async t => {
  const ui = setup(t, zoomFixture, null, storage), { $, window } = ui;
  await waitFor(() => ready(ui, '30'));
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.zoom-size').textContent === '5 / 45 天');
  const width = $('[data-candle-body-index]').getAttribute('width');
  for (const [period, size, bars] of [['day', '40 / 90 天', 40], ['week', '30 / 30 周', 30], ['month', '5 / 5 月', 5],
    ['day', '40 / 90 天', 40], ['15', '3 / 45 天', 48], ['30', '5 / 45 天', 40], ['5', '1 / 45 天', 48],
    ['60', '10 / 45 天', 40], ['120', '20 / 45 天', 40], ['30', '5 / 45 天', 40]]) {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => ready(ui, period) && $('.zoom-size').textContent === size);
    assert.equal(window.document.querySelectorAll('[data-bar-index]').length, bars, period);
    if (bars === 40) assert.equal($('[data-candle-body-index]').getAttribute('width'), width, period);
    if (period === '15') {
      $('.stock-view').setDateWindow(0, 3);
      await waitFor(() => $('.date-slider').value === '0');
    }
  }
  const saved = savedPreferences(ui);
  assert.equal(JSON.parse(saved['kline30.page-preferences.v1']).windowBars, 40);
  const restored = setup(t, zoomFixture, null, saved);
  await waitFor(() => ready(restored, '30') && restored.$('.zoom-size').textContent === '5 / 45 天');
  restored.$('.chart-period-button[data-period="15"]').click();
  await waitFor(() => ready(restored, '15') && restored.$('.zoom-size').textContent === '3 / 45 天');
  const roundedReload = setup(t, zoomFixture, null, savedPreferences(restored));
  await waitFor(() => ready(roundedReload, '15'));
  roundedReload.$('.chart-period-button[data-period="day"]').click();
  await waitFor(() => ready(roundedReload, 'day') && roundedReload.$('.zoom-size').textContent === '40 / 90 天');
  restored.$('.scheme-name').value = '保留原始缩放根数'; restored.$('.scheme-save').click();
  restored.$('.range-preset[data-days="1"]').click();
  await waitFor(() => restored.$('.zoom-size').textContent === '1 / 45 天');
  restored.$('.scheme-restore').click();
  await waitFor(() => ready(restored, '15') && restored.$('.zoom-size').textContent === '3 / 45 天');
  restored.$('.chart-period-button[data-period="day"]').click();
  await waitFor(() => ready(restored, 'day') && restored.$('.zoom-size').textContent === '40 / 90 天');
  assert.deepEqual([...ui.errors, ...restored.errors, ...roundedReload.errors], []);
});

test('keyboard and fallback switches keep zoom and a failed period restores the displayed window before retry', async t => {
  let failMonth = true;
  const ui = setup(t, req => {
    if (req.route === '/api/stocks/000001' && new URL(req.url, 'http://localhost').searchParams.get('period') === 'month' && failMonth)
      return new Response(JSON.stringify({ error: '月线读取失败' }), { status: 422, headers: { 'Content-Type': 'application/json' } });
    return zoomFixture(req);
  }, null, storage), { $, window } = ui;
  await waitFor(() => ready(ui, '30'));
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.zoom-size').textContent === '5 / 45 天');
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: '2', bubbles: true, cancelable: true }));
  await waitFor(() => ready(ui, '15') && $('.zoom-size').textContent === '3 / 45 天');
  const fallback = $('#fallback-chart-period');
  fallback.value = 'month'; fallback.dispatchEvent(new window.Event('change'));
  await waitFor(() => ready(ui, '15') && $('.stock-load-toast').dataset.state === 'error');
  assert.match($('.stock-load-toast').textContent, /月线读取失败/);
  assert.equal($('.zoom-size').textContent, '3 / 45 天');
  failMonth = false;
  $('.retry-stock').click();
  await waitFor(() => ready(ui, 'month') && $('.zoom-size').textContent === '5 / 5 月');
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: '6', bubbles: true, cancelable: true }));
  await waitFor(() => ready(ui, 'day') && $('.zoom-size').textContent === '40 / 90 天');
  $('.range-preset[data-days="20"]').click();
  await waitFor(() => $('.zoom-size').textContent === '20 / 90 天');
  $('.chart-period-button[data-period="30"]').click();
  await waitFor(() => ready(ui, '30') && $('.zoom-size').textContent === '3 / 45 天');
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => ready(ui, 'day') && $('.zoom-size').textContent === '20 / 90 天');
  assert.deepEqual(ui.errors, []);
});
