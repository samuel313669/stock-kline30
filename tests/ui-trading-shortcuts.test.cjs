const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, tradingFixture, tradingStorage, tradingEngine } = require('./ui-fixture.cjs');

async function ready(t, second = false) {
  const strategy = tradingEngine.template('ma'); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  const ui = setup(t, tradingFixture, undefined, tradingStorage(strategy)), { $, window } = ui, workers = [], results = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.stopped = true; } };
  const complete = () => {
    const worker = workers.at(-1), result = tradingEngine.runBacktest(worker.data.input);
    results.push(result); worker.onmessage({ data: { id: worker.data.id, result } });
  };
  await waitFor(() => !$('.trading-run').disabled); $('.trading-run').click(); complete();
  if (second) {
    $('.trading-template').value = 'rsi'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true })); complete();
  }
  await waitFor(() => $('.trading-chart-strategy[aria-selected="true"]') && $('#app').getAttribute('aria-busy') === 'false');
  const selected = () => $('.trading-chart-strategy[aria-selected="true"]')?.dataset.reviewSelect;
  const press = (key, target = $('.chart-scroll'), options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key, altKey: /^[jk]$/i.test(key), code: 'Key' + key.toUpperCase(), bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  return { ...ui, workers, results, selected, press };
}

test('Alt J and Alt K switch cached chart strategies in filtered order while preserving chart window, cursor and editor', async t => {
  const ui = await ready(t, true), { $, window, workers, results, selected, press } = ui;
  const ids = [...window.document.querySelectorAll('.trading-chart-strategies [data-review-select]')].map(node => node.dataset.reviewSelect);
  assert.equal(ids.length, 4); assert.equal(selected(), ids[3]);
  assert.equal(press('j'), true); assert.equal(selected(), ids[2]);
  assert.equal(press('k'), true); assert.equal(selected(), ids[3]);
  assert.equal(press('k'), true); assert.equal(selected(), ids[0]);
  assert.equal(press('j'), true); assert.equal(selected(), ids[3]);
  $('.trading-name').value = '保留草稿'; $('.trading-name').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.range-preset[data-days="20"]').click(); await waitFor(() => $('.zoom-size').textContent === '20 / 120 天');
  press('ArrowLeft');
  await waitFor(() => $('.chart-date-cursor'));
  const viewport = $('.stock-view').getDateWindow(), cursor = $('.chart-date-cursor').dataset.cursorDate;
  const draft = window.localStorage.getItem('kline30.trading-system.v1'), snapshots = JSON.stringify(results), reads = ui.requests.length;
  $('.trading-chart-review [data-strategy-type="均线与趋势"]').click();
  $('.chart-scroll').focus();
  assert.equal(press('k'), true); assert.equal(selected(), ids[0]);
  assert.equal(press('k'), true); assert.equal(selected(), ids[1]);
  assert.match($('.trading-viewed-name').textContent, /均线交叉.*使用最优止盈止损/);
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.deepEqual($('.stock-view').getDateWindow(), viewport); assert.equal($('.chart-date-cursor').dataset.cursorDate, cursor);
  assert.equal($('.trading-name').value, '保留草稿'); assert.equal(window.localStorage.getItem('kline30.trading-system.v1'), draft);
  assert.equal(workers.length, 2); assert.equal(ui.requests.length, reads); assert.equal(JSON.stringify(results), snapshots);
  assert.match($('#shortcut-help').textContent, /Alt\+J上一项图上策略.*Alt\+K下一项/);
  assert.deepEqual(ui.errors, []);
});

test('strategy shortcuts respect typing, IME, modifiers, dialogs, loading and keyboard settings', async t => {
  const ui = await ready(t), { $, window, selected, press } = ui;
  const before = selected(), rich = window.document.createElement('div'); rich.setAttribute('contenteditable', 'true'); $('#app').append(rich);
  for (const target of [$('.trading-name'), $('.trading-template'), $('.trading-minimum-window-trades'), rich]) {
    assert.equal(press('j', target), false);
    assert.equal(press('Process', target, { code: 'KeyJ', keyCode: 229, isComposing: true }), false);
  }
  for (const modifier of ['ctrlKey', 'metaKey', 'shiftKey']) assert.equal(press('j', undefined, { [modifier]: true }), false);
  assert.equal(press('k', undefined, { repeat: true }), true);
  $('#shortcuts-enabled').checked = false; assert.equal(press('j'), false); $('#shortcuts-enabled').checked = true;
  $('#app').setAttribute('aria-busy', 'true'); assert.equal(press('j'), false); $('#app').setAttribute('aria-busy', 'false');
  $('#show-shortcuts').click(); assert.equal(press('j'), false); $('#close-shortcuts').click();
  $('.trading-chart-all').click(); await Promise.resolve();
  assert.equal(press('j'), false); $('.trading-review-dialog').close();
  $('.trading-result-parameters').click(); await Promise.resolve();
  assert.equal(press('j'), false); $('.trading-review-snapshot').closest('dialog').close();
  assert.equal(selected(), before);
  assert.equal(press('Process', undefined, { code: 'KeyJ', keyCode: 229, isComposing: true }), false);
  assert.equal(selected(), before);
  assert.equal(window.document.activeElement, $('#global-stock-search-input'));
  $('[data-view="chart"]').click();
  const inactive = selected(); assert.equal(press('k'), false); assert.equal(selected(), inactive);
  assert.deepEqual(ui.errors, []);
});
