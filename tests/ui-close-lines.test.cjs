const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, stocks, dates, savedPreferences } = require('./ui-fixture.cjs');
const saved = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
const rendered = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
function fixture(req) {
  if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return;
  const prices = [100, 110, 100, 120];
  return jsonResponse({ ...stocks[0], meta: { period: 'day' }, bars: prices.map((c, i) => [dates[i], '15:00', c, c + 1, c - 1, c, 100]),
    previousCloses: Object.fromEntries(prices.map((c, i) => [dates[i], { date: dates[Math.max(0, i - 1)], close: i ? prices[i - 1] : 100 }])) });
}
test('close lines use existing axis, merge at the same price, independently toggle and survive refresh/log scale', async t => {
  const ui = setup(t, fixture, null, saved); await waitFor(() => ui.$('[data-close-line="window"]'));
  const ticks = () => [...ui.window.document.querySelectorAll('[data-price-axis-tick]')].map(node => node.dataset.priceAxisTick);
  const before = ticks(), requests = ui.requests.length;
  ui.$('.stock-view').focusBar(1); await rendered(ui);
  assert.equal(ui.window.document.querySelectorAll('[data-close-line]').length, 2);
  assert.equal(ui.$('[data-close-line="cursor"]').dataset.closePrice, '110');
  assert.deepEqual(ticks(), before);
  ui.$('.stock-view').focusBar(3); await rendered(ui);
  assert.equal(ui.window.document.querySelectorAll('[data-close-line]').length, 1);
  assert.match(ui.$('[data-close-label="merged"]').textContent, /光标.*末根.*120/);
  ui.$('[data-close-toggle="windowCloseLine"]').click(); await rendered(ui);
  assert.ok(ui.$('[data-close-line="cursor"]')); assert.equal(ui.$('[data-close-line="merged"]'), null);
  ui.$('[data-close-toggle="cursorCloseLine"]').click(); await rendered(ui); assert.equal(ui.$('[data-close-line]'), null);
  ui.$('[data-close-toggle="windowCloseLine"]').click(); await rendered(ui);
  const scale = ui.$('[data-price-scale]'); scale.value = 'log'; scale.dispatchEvent(new ui.window.Event('change', { bubbles: true })); await rendered(ui);
  assert.ok(ui.$('[data-close-line="window"]')); assert.equal(ui.$('[data-close-lines]').getAttribute('pointer-events'), 'none');
  assert.equal(ui.requests.length, requests);
  const restored = setup(t, fixture, null, savedPreferences(ui)); await waitFor(() => restored.$('[data-close-line="window"]'));
  assert.equal(restored.$('[data-close-toggle="cursorCloseLine"]').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('anomaly highlight ignores value filters and background toggle; comparison and two rankings persist per pane', async t => {
  const ui = setup(t, fixture, null, saved); await waitFor(() => ui.$('[data-close-line]'));
  ui.$('[data-chart-sub="changeAmplitude"]').click(); await waitFor(() => ui.$('[data-amplitude-anomaly]'));
  const anomalous = () => [...ui.window.document.querySelectorAll('[data-amplitude-anomaly]')].map(node => node.dataset.amplitudeAnomaly);
  const before = anomalous();
  const threshold = ui.$('[data-change-amplitude-threshold="change"]'); threshold.value = '99'; threshold.dispatchEvent(new ui.window.Event('input', { bubbles: true })); await rendered(ui);
  assert.deepEqual(anomalous(), before);
  ui.$('[data-chart-backgrounds]').click(); await rendered(ui); assert.deepEqual(anomalous(), before);
  const compare = ui.$('[data-amplitude-compare="change"]'); compare.value = 'lt'; compare.dispatchEvent(new ui.window.Event('change', { bubbles: true })); await rendered(ui);
  ui.$('[data-amplitude-ranking="change"] [data-rank-field="enabled"]').click(); await rendered(ui);
  const group = ui.$('[data-amplitude-ranking="change"] [data-rank-field="group"]'); group.value = 'combined'; group.dispatchEvent(new ui.window.Event('change', { bubbles: true })); await rendered(ui);
  ui.$('[data-amplitude-ranking="amplitude"] [data-rank-field="enabled"]').click(); await rendered(ui);
  ui.$('[data-amplitude-highlight]').click(); await rendered(ui); assert.equal(ui.$('[data-amplitude-anomaly]'), null);
  const restored = setup(t, fixture, null, savedPreferences(ui)); await waitFor(() => restored.$('[data-sub-indicator="changeAmplitude"]'));
  assert.equal(restored.$('[data-amplitude-compare="change"]').value, 'lt');
  assert.equal(restored.$('[data-amplitude-ranking="change"] [data-rank-field="group"]').value, 'combined');
  assert.equal(restored.$('[data-amplitude-ranking="amplitude"] [data-rank-field="enabled"]').checked, true);
  assert.equal(restored.$('[data-amplitude-highlight]').checked, false);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});
