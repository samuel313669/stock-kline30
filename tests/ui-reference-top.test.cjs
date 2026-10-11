const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, referenceFixture, savedPreferences } = require('./ui-fixture.cjs');

test('reference Top uses zero candidates, reuses them when X changes, rejects invalid X and restores saved thresholds', async t => {
  const ui = setup(t, referenceFixture), { $, window } = ui;
  await waitFor(() => $('[data-reference-marker-date]'));
  const original = JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  $('.marker-top-enabled').click();
  await waitFor(() => ui.requests.some(req => req.route.endsWith('/markers') && req.body.thresholds?.up === 0));
  await waitFor(() => $('.marker-status').textContent.includes('Top 10%'));
  const candidates = ui.requests.filter(req => req.route.endsWith('/markers')).length;
  assert.equal($('.marker-threshold-up').disabled, true);
  const input = $('.marker-top-percent');
  input.value = '100'; input.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.match($('.marker-status').textContent, /Top 100%/);
  assert.equal(ui.requests.filter(req => req.route.endsWith('/markers')).length, candidates);
  for (const value of ['0', '101', '']) {
    input.value = value; input.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.match($('.marker-status').textContent, /大于0且不超过100/);
    await waitFor(() => $('[data-reference-marker-date]') === null);
  }
  input.value = '20'; input.dispatchEvent(new window.Event('input', { bubbles: true }));
  await waitFor(() => $('[data-reference-marker-date]'));
  const stored = savedPreferences(ui);
  const restored = setup(t, referenceFixture, null, stored);
  await waitFor(() => restored.$('.marker-status').textContent.includes('Top 20%'));
  assert.equal(restored.$('.marker-top-enabled').checked, true);
  $('.marker-top-enabled').click();
  await waitFor(() => $('.marker-threshold-up').disabled === false && !$('.marker-status').textContent.includes('Top'));
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).thresholds, original.thresholds);
  $('.marker-top-enabled').click();
  await waitFor(() => $('.marker-status').textContent.includes('Top 20%'));
  $('.scheme-name').value = '参考Top'; $('.scheme-save').click();
  $('.marker-top-enabled').click();
  await waitFor(() => !$('.marker-status').textContent.includes('Top'));
  $('.scheme-restore').click();
  await waitFor(() => $('.marker-top-enabled').checked && $('.marker-status').textContent.includes('Top 20%'));
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});
