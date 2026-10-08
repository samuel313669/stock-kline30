const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, savedPreferences } = require('./ui-fixture.cjs');

test('all four background ranges accept 2400 and persist in preferences and schemes while reset keeps 480', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const input = (type, bound) => $(`.record-range[data-record-range-type="${type}"][data-record-range-bound="${bound}"]`);
  const change = (node, value) => { node.value = value; node.dispatchEvent(new window.Event('change', { bubbles: true })); };
  const settings = () => JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  for (const type of ['high', 'low', 'volumeHigh', 'volumeLow']) {
    assert.equal(input(type, 'max').max, '2400');
    assert.equal(input(type, 'min').max, '2400');
    assert.equal(input(type, 'max').value, '480');
    change(input(type, 'max'), '2400');
    change(input(type, 'min'), '481');
    const range = settings().records[type.startsWith('volume') ? 'volumeRanges' : 'priceRanges'][type];
    assert.deepEqual(range, { min: 481, max: 2400 });
  }
  const saved = savedPreferences(ui);
  change(input('high', 'max'), '2401');
  assert.match($('.record-range-status').textContent, /1—2400/);
  assert.equal(settings().records.priceRanges.high.max, 2400);
  change(input('high', 'max'), '2400');
  $('.scheme-name').value = '2400周期背景';
  $('.scheme-save').click();
  $('.indicator-reset').click();
  for (const type of ['high', 'low', 'volumeHigh', 'volumeLow']) assert.equal(input(type, 'max').value, '480');
  $('.scheme-restore').click();
  await waitFor(() => input('high', 'max').value === '2400');
  const restored = setup(t, undefined, undefined, saved);
  await waitFor(() => restored.$('.chart-svg'));
  for (const type of ['high', 'low', 'volumeHigh', 'volumeLow']) {
    assert.equal(restored.$(`.record-range[data-record-range-type="${type}"][data-record-range-bound="max"]`).value, '2400');
  }
  assert.deepEqual(ui.errors, []);
  assert.deepEqual(restored.errors, []);
});
