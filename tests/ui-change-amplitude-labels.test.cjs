const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, indicators, year } = require('./ui-fixture.cjs');

function fixture(req) {
  const response = allTimeframesFixture(req);
  if (!response) return;
  return response.json().then(data => {
    const prices = [[100, 120, 100, 110], [100, 110, 88, 90], [100, 100, 100, 100],
      [100, 100.2, 99.8, 100.1], [100, 125, 100, 120]];
    data.bars = data.bars.map((row, i) => [row[0], row[1], ...prices[i % prices.length], 100]);
    data.previousCloses = Object.fromEntries(data.bars.map(row => [row[0], { date: row[0], close: 100 }]));
    data.periodStarts = Object.fromEntries(data.bars.map(row => [row[0], row[0]]));
    return new Response(JSON.stringify(data));
  });
}
function storage(duplicate = false) {
  let settings = indicators.activateSubPane(indicators.defaults(), 2);
  if (duplicate) settings = indicators.updateSubPane(settings, 4, { subIndicator: 'changeAmplitude' });
  settings.subPanes.forEach((pane, i) => { pane.visible = i === 1 || duplicate && i === 3; });
  settings.records.enabled = false;
  return { 'kline30.chart-indicators.v3': JSON.stringify(settings),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', adjustment: 'none', period: 'day' }) };
}
const ready = ui => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false';
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const pane = (ui, number = 2) => ui.$(`.chart-svg > g[data-sub-pane="${number}"]`);
const groups = (ui, number = 2) => [...pane(ui, number).querySelectorAll('[data-sub-column-index]')];
const pair = (ui, index, number = 2) => pane(ui, number).querySelector(`[data-sub-column-index="${index}"]`);
const visible = group => group?.getAttribute('display') === 'inline';
const input = async (ui, selector, value, type = 'input') => {
  ui.$(selector).value = String(value);
  ui.$(selector).dispatchEvent(new ui.window.Event(type, { bubbles: true }));
  await frame(ui);
};
const resize = (ui, width) => {
  ui.window.Element.prototype.getBoundingClientRect = () => ({ width, height: 440, left: 0, top: 0, right: width, bottom: 440 });
};

test('column labels put raw amplitude above signed change inside retained up and down bars, independently of amplitude filtering', async t => {
  const ui = setup(t, fixture, null, storage());
  await waitFor(() => ready(ui));
  const reads = ui.requests.length, main = ui.$('[data-candle-body-index="0"]').outerHTML;
  assert.equal(pair(ui, 2), null, 'zero lines have no column labels');
  assert.equal(visible(pair(ui, 3)), false, 'short bars hide the entire pair');
  for (const [index, amplitude, change] of [[0, '20.00', '10.00'], [1, '22.00', '-10.00']]) {
    const group = pair(ui, index), bar = pane(ui).querySelector(`[data-sub-histogram-index="${index}"]`);
    assert.ok(visible(group));
    assert.equal(group.querySelector('[data-sub-column-label="amplitude"]').textContent, amplitude);
    assert.equal(group.querySelector('[data-sub-column-label="change"]').textContent, change);
    const labels = [...group.querySelectorAll('text')], top = Number(bar.getAttribute('y'));
    assert.ok(Number(labels[0].getAttribute('y')) < Number(labels[1].getAttribute('y')));
    for (const label of labels) {
      assert.match(label.textContent, /^-?\d+\.\d{2}$/);
      assert.equal(Number(label.getAttribute('x')), Number(bar.getAttribute('x')) + Number(bar.getAttribute('width')) / 2);
      assert.ok(Number(label.getAttribute('y')) > top);
      assert.ok(Number(label.getAttribute('y')) < top + Number(bar.getAttribute('height')));
    }
    assert.equal(group.parentNode.getAttribute('pointer-events'), 'none');
  }
  await input(ui, '[data-change-amplitude-threshold="amplitude"]', 100);
  assert.equal(pane(ui).querySelector('[data-sub-amplitude-index="0"]'), null);
  assert.equal(pair(ui, 0).querySelector('[data-sub-column-label="amplitude"]').textContent, '20.00');
  assert.ok(visible(pair(ui, 0)));
  await input(ui, '[data-change-amplitude-threshold="change"]', 11);
  assert.equal(pair(ui, 0), null);
  assert.equal(pair(ui, 1), null);
  ui.$('[data-bar-index="0"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  assert.match(ui.$('[data-tooltip-sub-pane="2"]').textContent, /涨跌幅.*10\.00%（已过滤）.*振幅.*20\.00%（已过滤）/s);
  assert.equal(ui.$('[data-candle-body-index="0"]').outerHTML, main);
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(ui.errors, []);
});

test('label pairs hide when either text exceeds column width, recover on zoom and follow Top and pane visibility without stale nodes', async t => {
  const ui = setup(t, fixture, null, storage(true));
  await waitFor(() => ready(ui));
  const reads = ui.requests.length;
  assert.ok(groups(ui, 2).length && groups(ui, 4).length);
  resize(ui, 280);
  ui.$('.stock-view').setDateWindow(0, 5); await frame(ui);
  ui.$('.stock-view').setDateWindow(0, 10); await frame(ui);
  assert.ok(groups(ui).every(group => !visible(group)));
  ui.$('.stock-view').setDateWindow(0, 1); await frame(ui);
  assert.ok(visible(pair(ui, 0)));
  resize(ui, 1200);
  ui.$('.stock-view').setDateWindow(0, 10); await frame(ui);
  await input(ui, '.change-amplitude-top-mode', 'down', 'change');
  assert.ok(groups(ui).every(group => Number(group.querySelector('[data-sub-column-label="change"]').textContent) < 0));
  assert.ok(pair(ui, 0, 4), 'duplicate pane keeps its own Top configuration');
  assert.ok(pane(ui).querySelector('[data-sub-signal-band="prior-five"]'));
  assert.ok(pane(ui).querySelector('[data-sub-signal-band="gap"]'));
  await input(ui, '.change-amplitude-top-mode', 'off', 'change');
  assert.ok(pair(ui, 0));
  assert.equal(pane(ui).querySelector('[data-sub-signal-band]'), null);
  ui.$('.stock-view [data-toggle-sub-pane="2"]').click(); await frame(ui);
  assert.equal(pane(ui), null);
  assert.ok(groups(ui, 4).length);
  ui.$('.stock-view [data-toggle-sub-pane="2"]').click(); await frame(ui);
  assert.ok(groups(ui).length);
  ui.$('[data-chart-sub="macd"]').click(); await frame(ui);
  assert.equal(pane(ui).querySelector('[data-sub-column-label]'), null);
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(ui.errors, []);
});

test('labels track observed-period raw calculations, missing amplitude, selected slots, Shift panning and Ctrl zoom', async t => {
  const ui = setup(t, fixture, null, storage());
  await waitFor(() => ready(ui));
  const calculate = ui.window.KlineIndicators.calculateSub;
  ui.window.KlineIndicators.calculateSub = (...args) => {
    const sub = calculate(...args);
    if (sub.id === 'changeAmplitude') sub.rawValues.amplitude[0] = null;
    return sub;
  };
  await input(ui, '[data-change-amplitude-threshold="change"]', 1);
  assert.equal(pair(ui, 0).querySelector('[data-sub-column-label="amplitude"]').textContent, '—');
  ui.window.KlineIndicators.calculateSub = calculate;
  for (const period of ['week', 'month', '30']) {
    ui.$(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => ready(ui) && ui.$('.chart-period-button[aria-pressed="true"]').dataset.period === period);
    ui.$('.stock-view').setDateWindow(0, 1); await frame(ui);
    assert.ok(pair(ui, 0));
    assert.equal(pair(ui, 0).querySelector('[data-sub-column-label="amplitude"]').textContent, '20.00');
    assert.equal(pair(ui, 0).querySelector('[data-sub-column-label="change"]').textContent, '10.00');
  }
  const reads = ui.requests.length;
  ui.$('.slot-toggle').click(); await frame(ui);
  assert.equal(pair(ui, 0), null);
  const count = ui.$('.stock-view').getDateWindow().count;
  ui.$('.chart-scroll').dispatchEvent(new ui.window.WheelEvent('wheel', { deltaY: 40, shiftKey: true, bubbles: true, cancelable: true }));
  await frame(ui);
  assert.equal(ui.$('.stock-view').getDateWindow().count, count);
  assert.ok(groups(ui).every(group => Number(group.dataset.subColumnIndex) >= 8));
  ui.$('.chart-scroll').dispatchEvent(new ui.window.WheelEvent('wheel', { deltaY: 60, ctrlKey: true, clientX: 600, bubbles: true, cancelable: true }));
  await frame(ui);
  assert.ok(ui.$('.stock-view').getDateWindow().count > count);
  assert.ok(groups(ui).every(group => group.querySelectorAll('[data-sub-column-label]').length === 2));
  assert.equal(ui.requests.length, reads);
  assert.doesNotMatch(ui.$('.chart-svg').innerHTML, /NaN|Infinity/);
  assert.deepEqual(ui.errors, []);
});
