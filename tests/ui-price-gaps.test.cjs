const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, year, stocks, jsonResponse, allTimeframesFixture, savedPreferences } = require('./ui-fixture.cjs');
const storageKey = 'kline30.chart-indicators.v3';
const rows = Array.from({ length: 64 }, (_, i) => {
  const date = new Date(Date.UTC(Number(year), 0, 5 + i)).toISOString().slice(0, 10);
  const close = i < 32 ? 10 + i : 60 - (i - 32) * 1.2;
  return [date, '15:00', close - .05, close + .1, close - .1, close, 1000];
});
function fixture(req) {
  const stock = stocks.find(stock => req.route === '/api/stocks/' + stock.key);
  if (!stock || new URL(req.url, 'http://localhost').searchParams.get('period') !== 'day') return allTimeframesFixture(req);
  return jsonResponse({ ...stock, meta: { period: 'day' }, bars: rows });
}
function storage() {
  return { [storageKey]: JSON.stringify(indicators.defaults()),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
}
async function ready(ui) {
  await waitFor(() => ui.$('[data-gap-band]') && ui.$('#app').getAttribute('aria-busy') === 'false');
}
const count = ui => ui.window.document.querySelectorAll('.gap-rows tr').length;
async function setLimit(ui, limit, sidebar = false) {
  const select = ui.$(sidebar ? '#chart-setting-panels .chart-gap-limit' : '.stock-view .chart-gap-limit');
  select.value = String(limit); select.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await waitFor(() => ui.$('.gap-heading').textContent === (limit ? '最近' + limit + '个' : '全部') + '价格缺口');
}
function assertGapVisibility(ui, visible) {
  assert.equal(ui.$('[data-gap-layer]').getAttribute('display'), visible ? 'inline' : 'none');
  assert.equal(ui.$('[data-gap-layer]').getAttribute('aria-hidden'), String(!visible));
  assert.equal(ui.$('[data-chart-gaps]').getAttribute('aria-pressed'), String(visible));
  assert.equal(ui.$('.chart-gap-enabled').checked, visible);
  assert.equal(ui.$('.gap-up-dot').parentElement.hidden, !visible);
  assert.equal(ui.$('.gap-down-dot').parentElement.hidden, !visible);
}

test('gap visibility is independent from backgrounds and preserves calculations, selection and chart nodes', async t => {
  const ui = setup(t, fixture, null, storage()), { $, window } = ui;
  await ready(ui);
  $('.gap-rows button').click();
  await waitFor(() => !$('.gap-location').hidden);
  const candle = $('[data-candle-body-index]'), candleHTML = candle.outerHTML;
  const gap = $('[data-gap-band]'), gapHTML = gap.outerHTML;
  const table = $('.gap-rows').innerHTML, location = $('.gap-location').textContent;
  const state = JSON.stringify($('.stock-view').captureState()), requests = ui.requests.length;
  const calculations = { main: 0, sub: 0 };
  for (const [name, key] of [['calculateMain', 'main'], ['calculateSub', 'sub']]) {
    const original = window.KlineIndicators[name];
    window.KlineIndicators[name] = (...args) => { calculations[key]++; return original(...args); };
  }
  $('[data-chart-backgrounds]').click();
  await waitFor(() => $('[data-background-layer="records"]').getAttribute('display') === 'none');
  assertGapVisibility(ui, true);
  $('[data-chart-gaps]').click();
  await waitFor(() => $('[data-gap-layer]').getAttribute('display') === 'none');
  assertGapVisibility(ui, false);
  $('[data-chart-backgrounds]').click();
  await waitFor(() => $('[data-background-layer="records"]').getAttribute('display') === 'inline');
  assertGapVisibility(ui, false);
  $('.chart-gap-enabled').checked = true;
  $('.chart-gap-enabled').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('[data-gap-layer]').getAttribute('display') === 'inline');
  assertGapVisibility(ui, true);
  assert.equal($('[data-candle-body-index]'), candle); assert.equal(candle.outerHTML, candleHTML);
  assert.equal($('[data-gap-band]'), gap); assert.equal(gap.outerHTML, gapHTML);
  assert.equal($('.gap-rows').innerHTML, table); assert.equal($('.gap-location').textContent, location);
  assert.equal(JSON.stringify($('.stock-view').captureState()), state);
  assert.deepEqual(calculations, { main: 0, sub: 0 }); assert.equal(ui.requests.length, requests);
  assert.deepEqual(ui.errors, []);
});

test('gap limits refresh the same window immediately, synchronize chart and table and retain only available selections', async t => {
  const ui = setup(t, fixture, null, storage()), { $, window } = ui;
  await ready(ui);
  assert.equal(count(ui), 20); assert.equal($('.gap-count').textContent, '20 / 63');
  const requests = ui.requests.length;
  const calculations = { main: 0, sub: 0 };
  for (const [name, key] of [['calculateMain', 'main'], ['calculateSub', 'sub']]) {
    const original = window.KlineIndicators[name];
    window.KlineIndicators[name] = (...args) => { calculations[key]++; return original(...args); };
  }
  for (const [limit, sidebar] of [[5, false], [10, true], [50, false], [0, true], [20, false]]) {
    await setLimit(ui, limit, sidebar);
    const expected = limit || 63;
    assert.equal(count(ui), expected);
    assert.equal(window.document.querySelectorAll('[data-gap-band]').length, expected);
    assert.equal(window.document.querySelectorAll('[data-gap-label]').length, expected);
    assert.equal($('.gap-count').textContent, expected + ' / 63');
    assert.equal($('.stock-view .chart-gap-limit').value, String(limit));
    assert.equal($('#chart-setting-panels .chart-gap-limit').value, String(limit));
    assert.deepEqual([...window.document.querySelectorAll('.gap-rows tr')].map(row => Number(row.dataset.gapIndex)),
      Array.from({ length: expected }, (_, i) => 63 - i));
  }
  $('.gap-rows button').click(); await waitFor(() => !$('.gap-location').hidden);
  const selected = $('.gap-location').textContent;
  await setLimit(ui, 50); assert.equal($('.gap-location').textContent, selected);
  $('.gap-rows tr:last-child button').click();
  await waitFor(() => $('.gap-location').textContent.includes('缺口 50'));
  await setLimit(ui, 5); assert.equal($('.gap-location').hidden, true);
  assert.equal(ui.requests.length, requests);
  assert.deepEqual(calculations, { main: 0, sub: 0 });
  assert.deepEqual(ui.errors, []);
});

test('all gaps respect the selected window and fill cutoff, including empty windows', async t => {
  const ui = setup(t, fixture, null, storage()), { $ } = ui;
  await ready(ui); await setLimit(ui, 0);
  assert.equal($('.gap-rows tr[data-gap-index="31"]').dataset.gapStatus, 'filled');
  $('.stock-view').setDateWindow(0, 32);
  await waitFor(() => $('.gap-count').textContent === '31 / 31');
  assert.equal($('.gap-rows tr[data-gap-index="31"]').dataset.gapStatus, 'open');
  assert.ok([...ui.window.document.querySelectorAll('.gap-rows tr')].every(row => Number(row.dataset.gapIndex) <= 31));
  assert.match($('.gap-as-of').textContent, new RegExp(rows[31][0]));
  $('.stock-view').setDateWindow(0, 1);
  await waitFor(() => $('.gap-count').textContent === '0 / 0');
  assert.equal($('.gap-empty').hidden, false); assert.equal($('.gap-table-wrap').hidden, true);
  assert.equal(ui.window.document.querySelectorAll('[data-gap-band]').length, 0);
  assert.deepEqual(ui.errors, []);
});

test('gap settings persist through browser preferences, research schemes, periods and reset', async t => {
  const ui = setup(t, fixture, null, storage()), { $, window } = ui;
  await ready(ui); await setLimit(ui, 50, true);
  $('[data-chart-gaps]').click(); await waitFor(() => $('[data-gap-layer]').getAttribute('display') === 'none');
  $('.scheme-name').value = '缺口关闭50个'; $('.scheme-save').click();
  const scheme = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  assert.equal(scheme.settings.chart.indicators.showGaps, false); assert.equal(scheme.settings.chart.indicators.gapLimit, 50);
  const restored = setup(t, fixture, null, savedPreferences(ui));
  await ready(restored); assertGapVisibility(restored, false); assert.equal(count(restored), 50);
  $('.chart-period-button[data-period="30"]').click();
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.stock-view').stockData.meta.period === '30');
  assertGapVisibility(ui, false); assert.equal($('.stock-view .chart-gap-limit').value, '50');
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.stock-view').stockData.meta.period === 'day');
  assertGapVisibility(ui, false); assert.equal(count(ui), 50);
  $('.indicator-reset').click(); await waitFor(() => count(ui) === 20);
  assertGapVisibility(ui, true);
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && count(ui) === 50);
  assertGapVisibility(ui, false);
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});
