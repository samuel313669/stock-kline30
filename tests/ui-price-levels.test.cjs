const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, stocks, savedPreferences, indicators, allTimeframesFixture } = require('./ui-fixture.cjs');
const saved = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
const rendered = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const date = i => new Date(Date.UTC(Number(new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric' }).format(new Date())), 0, 1 + i)).toISOString().slice(0, 10);
const prices = [10, 9, 7, 9, 11, 10, 9, 10, 13, 11, 10, 11, 12, 11, 10];
function fixture({ count = 140, merged = false, nearby = false } = {}) {
  return req => {
    if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return;
    const query = new URL(req.url, 'http://localhost').searchParams;
    if (query.get('period') !== 'day') return allTimeframesFixture(req);
    const factor = query.get('adjust') === 'qfq' ? 2 : 1;
    return jsonResponse({ ...stocks.find(stock => stock.key === req.route.split('/').at(-1)), meta: { period: 'day' },
      bars: Array.from({ length: count }, (_, i) => {
        const c = merged || nearby ? 12 : prices[i % prices.length];
        const low = merged ? i === 60 ? 5 : 10 : nearby ? i === 120 ? 1 : i === 130 ? 10 : 11 : c - 1;
        const high = merged ? i === 80 ? 20 : 15 : nearby ? i === 120 ? 100 : i === 135 ? 14 : 13 : c + 1;
        return [date(i), '15:00', c * factor, high * factor, low * factor, c * factor, 100];
      }) });
  };
}
async function ready(ui) {
  await waitFor(() => ui.$('[data-price-levels-toggle]')?.hasAttribute('aria-pressed') && ui.$('#app').getAttribute('aria-busy') === 'false');
}
function key(ui, value) {
  ui.$('.chart-scroll').focus();
  ui.$('.chart-scroll').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
}
function draft(ui, name, value) {
  const input = ui.$(`[data-price-level-param="${name}"]`);
  input.value = value; input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
}
async function apply(ui) { ui.$('.price-level-settings button[type="submit"]').click(); await rendered(ui); }
const readings = ui => Object.fromEntries([...ui.window.document.querySelectorAll('[data-price-level-reading]')].map(node => [node.dataset.priceLevelReading, node.querySelector('b').textContent]));
const storedLevels = ui => JSON.parse(ui.window.localStorage.getItem('kline30.chart-indicators.v3')).priceLevels;

test('default price levels follow hover, pinning, keyboard, clearing and panning, sharing the existing axes and close lines', async t => {
  const ui = setup(t, fixture(), null, saved); await ready(ui);
  const { $ } = ui, view = $('.stock-view'), requests = ui.requests.length;
  const ticks = () => [...ui.window.document.querySelectorAll('[data-price-axis-tick]')].map(node => node.dataset.priceAxisTick);
  const before = ticks();
  assert.equal($('[data-price-levels]').getAttribute('pointer-events'), 'none');
  assert.equal($('.price-level-information').dataset.priceLevelIndex, '139');
  assert.ok($('[data-price-level-line]')); assert.ok($('[data-close-line="window"]'));
  const hit = $('[data-bar-index="125"]');
  hit.dispatchEvent(new ui.window.MouseEvent('mousemove', { bubbles: true }));
  assert.equal($('.price-level-information').dataset.priceLevelIndex, '125');
  $('.chart-svg').dispatchEvent(new ui.window.MouseEvent('mouseleave', { bubbles: false }));
  assert.equal($('.price-level-information').dataset.priceLevelIndex, '139');
  view.focusBar(126); await rendered(ui);
  assert.equal($('.price-level-information').dataset.priceLevelIndex, '126');
  hit.dispatchEvent(new ui.window.MouseEvent('mousemove', { bubbles: true }));
  assert.equal($('.price-level-information').dataset.priceLevelIndex, '126');
  key(ui, 'ArrowRight'); await rendered(ui);
  assert.equal($('.price-level-information').dataset.priceLevelIndex, '127');
  assert.deepEqual(ticks(), before);
  key(ui, 'Escape'); await rendered(ui);
  assert.equal($('.price-level-information').dataset.priceLevelIndex, '139');
  view.setDateWindow(100, 20); await rendered(ui);
  assert.equal($('.price-level-information').dataset.priceLevelIndex, '119');
  view.setDateWindow(0, 7); await rendered(ui);
  assert.equal($('[data-price-level-line]'), null);
  assert.match($('.price-level-information').textContent, /历史不足120根/);
  assert.deepEqual(Object.values(readings(ui)), ['—', '—', '—', '—']);
  assert.equal(ui.requests.length, requests);
  assert.deepEqual(ui.errors, []);
});

test('same prices merge names, visibility is independent, parameters require Apply and invalid drafts retain valid settings', async t => {
  const ui = setup(t, fixture({ merged: true }), null, saved); await ready(ui);
  const { $ } = ui, requests = ui.requests.length;
  assert.equal(ui.window.document.querySelectorAll('[data-price-level-line]').length, 2);
  assert.match($('[data-price-level-label="support bottom"]').textContent, /支撑位.*抄底位.*5\.00/);
  assert.match($('[data-price-level-label="resistance top"]').textContent, /阻力位.*逃顶位.*20\.00/);
  $('[data-price-level-visible="support"]').click(); await rendered(ui);
  assert.ok($('[data-price-level-line="bottom"]')); assert.equal($('[data-price-level-line="support bottom"]'), null);
  assert.equal(storedLevels(ui).visible.support, false);
  for (const kind of ['resistance', 'bottom', 'top']) {
    const toggle = $(`[data-price-level-visible="${kind}"]`);
    toggle.click(); await rendered(ui);
    assert.equal([...ui.window.document.querySelectorAll('[data-price-level-line]')].some(node => node.dataset.priceLevelLine.split(' ').includes(kind)), false);
    toggle.click(); await rendered(ui);
    assert.ok([...ui.window.document.querySelectorAll('[data-price-level-line]')].some(node => node.dataset.priceLevelLine.split(' ').includes(kind)));
  }
  draft(ui, 'lookback', '7'); draft(ui, 'confirmation', '4');
  const previous = readings(ui);
  await rendered(ui); assert.deepEqual(readings(ui), previous);
  await apply(ui);
  assert.match($('.price-level-status').textContent, /至少.*保留上一组有效设置/);
  assert.equal(storedLevels(ui).lookback, 120);
  assert.deepEqual(readings(ui), previous);
  draft(ui, 'lookback', '30'); draft(ui, 'confirmation', '3'); await apply(ui);
  assert.equal(storedLevels(ui).lookback, 30);
  assert.match($('[data-price-level-as-of]').textContent, /回看30根/);
  $('[data-price-levels-toggle]').click(); await rendered(ui);
  assert.equal($('[data-price-level-line]'), null); assert.equal($('.price-level-information').hidden, true);
  assert.equal($('[data-price-level-enabled]').checked, false);
  $('[data-price-level-enabled]').click(); await rendered(ui);
  assert.ok($('[data-price-level-line]'));
  assert.equal(ui.requests.length, requests);
  assert.deepEqual(ui.errors, []);
});

test('offscreen levels retain readings without widening axes, labels separate and log/fullscreen preserve geometry', async t => {
  const ui = setup(t, fixture({ nearby: true }), null, saved);
  let full = null;
  Object.defineProperty(ui.window.document, 'fullscreenElement', { configurable: true, get: () => full });
  ui.window.HTMLElement.prototype.requestFullscreen = async function () { full = this; ui.window.document.dispatchEvent(new ui.window.Event('fullscreenchange')); };
  ui.window.document.exitFullscreen = async () => { full = null; ui.window.document.dispatchEvent(new ui.window.Event('fullscreenchange')); };
  await ready(ui);
  const { $ } = ui, view = $('.stock-view');
  const ys = [...ui.window.document.querySelectorAll('[data-price-level-label]')].map(node => Number(node.getAttribute('y'))).sort((a, b) => a - b);
  assert.equal(ys.length, 4);
  assert.ok(ys.slice(1).every((value, i) => value - ys[i] >= 15));
  assert.equal($('[data-sub-pane] [data-price-level-line]'), null);
  view.setDateWindow(139, 1); await rendered(ui);
  assert.equal($('[data-price-level-line]'), null);
  assert.equal($('[data-price-level-reading="top"] b').textContent, '100.00');
  assert.match($('[data-price-level-reading="top"]').textContent, /超出可见价格范围/);
  assert.ok([...ui.window.document.querySelectorAll('[data-price-axis-tick]')].every(node => Number(node.dataset.priceAxisTick) < 20));
  const scale = $('[data-price-scale]'); scale.value = 'log'; scale.dispatchEvent(new ui.window.Event('change', { bubbles: true })); await rendered(ui);
  assert.match($('[data-price-level-reading="top"]').textContent, /超出可见价格范围/);
  view.setDateWindow(0, 140); await rendered(ui);
  assert.equal(ui.window.document.querySelectorAll('[data-price-level-line]').length, 4);
  const line = $('[data-price-level-line="top"]'), c = $('[data-candle-body-index="120"]');
  assert.ok(Number(line.getAttribute('y1')) < Number(c.getAttribute('y')));
  $('.chart-fullscreen').click(); await rendered(ui);
  assert.equal(full, $('#chart-fullscreen-root'));
  assert.ok(full.querySelector('[data-price-level-line]'));
  assert.equal($('.price-level-information').closest('.chart-panel'), $('.chart-panel'));
  assert.equal(full.contains($('.price-level-information')), true);
  await ui.window.document.exitFullscreen(); await rendered(ui);
  assert.deepEqual(ui.errors, []);
});

test('refresh and research schemes restore levels; period, adjustment and view changes use the current series', async t => {
  const ui = setup(t, fixture(), null, saved); await ready(ui);
  const { $ } = ui;
  draft(ui, 'lookback', '30'); draft(ui, 'confirmation', '2'); await apply(ui);
  $('[data-price-level-visible="top"]').click(); await rendered(ui);
  $('.scheme-name').value = '价位线'; $('.scheme-save').click();
  const scheme = JSON.parse(ui.window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  assert.equal(scheme.settings.chart.indicators.priceLevels.lookback, 30);
  const reopened = setup(t, fixture(), null, savedPreferences(ui)); await ready(reopened);
  assert.equal(reopened.$('[data-price-level-param="lookback"]').value, '30');
  assert.equal(reopened.$('[data-price-level-visible="top"]').checked, false);
  $('[data-price-levels-toggle]').click(); await rendered(ui);
  $('.scheme-restore').click(); await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复')); await rendered(ui);
  assert.equal($('[data-price-levels-toggle]').getAttribute('aria-pressed'), 'true');
  assert.equal($('[data-price-level-param="confirmation"]').value, '2');
  const previous = Number($('[data-price-level-reading="bottom"] b').textContent);
  $('#adjustment').value = 'qfq'; $('#adjustment').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await waitFor(() => Number($('[data-price-level-reading="bottom"] b')?.textContent) === previous * 2);
  $('.chart-period-button[data-period="30"]').click();
  await waitFor(() => $('.stock-view').stockData.meta.period === '30' && $('#app').getAttribute('aria-busy') === 'false');
  await rendered(ui);
  const stock = $('.stock-view').stockData;
  const calculate = indicators.createPriceLevelCalculator(stock.bars, { times: ['10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00'], period: '30' });
  const expected = calculate(stock.bars.length - 1, storedLevels(ui));
  assert.equal($('[data-price-level-reading="bottom"] b').textContent, expected.values.bottom.toFixed(2));
  const slots = [...ui.window.document.querySelectorAll('.slot-panel .slot-toggle')];
  assert.equal(slots.length, 8);
  slots[0].click(); await rendered(ui);
  assert.equal($('[data-price-level-reading="bottom"] b').textContent, expected.values.bottom.toFixed(2));
  slots.at(-1).click(); await rendered(ui);
  const lastVisible = stock.bars.findLast(bar => !['10:00', '15:00'].includes(bar.time));
  assert.equal($('.price-level-information').dataset.priceLevelIndex, String(lastVisible.i));
  const atLastVisible = calculate(lastVisible.i, storedLevels(ui));
  assert.deepEqual(readings(ui), Object.fromEntries(Object.entries(atLastVisible.values).map(([key, value]) => [key, value === null ? '—' : value.toFixed(2)])));
  $('.hide-all').click(); await rendered(ui);
  assert.equal($('[data-price-level-line]'), null);
  assert.match($('.price-level-information').textContent, /无可见K线/);
  $('.show-all').click(); await rendered(ui);
  $('[data-view="trading"]').click(); await rendered(ui);
  assert.equal($('[data-price-levels-toggle]').hidden, true); assert.equal($('[data-price-level-line]'), null);
  $('[data-view="chart"]').click(); await rendered(ui);
  assert.equal($('[data-price-levels-toggle]').hidden, false); assert.ok($('[data-price-level-line]'));
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
});

test('disabled levels survive refresh and a legacy scheme restores all default price level settings', async t => {
  const ui = setup(t, fixture({ merged: true }), null, saved); await ready(ui);
  ui.$('.scheme-name').value = '旧方案'; ui.$('.scheme-save').click();
  const scheme = JSON.parse(ui.window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  delete scheme.settings.chart.indicators.priceLevels;
  draft(ui, 'lookback', '30'); await apply(ui);
  ui.$('[data-price-levels-toggle]').click(); await rendered(ui);
  const storage = { ...savedPreferences(ui), 'kline30.research-schemes.v1': JSON.stringify([scheme]) };
  const reopened = setup(t, fixture({ merged: true }), null, storage); await ready(reopened);
  assert.equal(reopened.$('[data-price-levels-toggle]').getAttribute('aria-pressed'), 'false');
  assert.equal(reopened.$('[data-price-level-line]'), null);
  reopened.$('.scheme-list').value = scheme.id;
  reopened.$('.scheme-list').dispatchEvent(new reopened.window.Event('change', { bubbles: true }));
  reopened.$('.scheme-restore').click();
  await waitFor(() => reopened.$('.scheme-status').textContent.includes('方案已恢复')); await rendered(reopened);
  assert.deepEqual(storedLevels(reopened), indicators.priceLevelDefaults());
  assert.equal(reopened.$('[data-price-level-param="lookback"]').value, '120');
  assert.ok(reopened.$('[data-price-level-line]'));
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
});
