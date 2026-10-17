const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, savedPreferences, dates, jsonResponse } = require('./ui-fixture.cjs');
const key = 'kline30.custom-time-markers.v1';
const ready = ui => ui.$('[data-bar-index]') && ui.$('#app').getAttribute('aria-busy') === 'false';
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const input = (ui, name) => ui.$('[data-custom-time-' + name + ']');
const settings = ui => JSON.parse(ui.window.localStorage.getItem(key));
const lines = ui => [...ui.window.document.querySelectorAll('[data-custom-time-marker-id]')];
async function submit(ui, { at = dates[0] + ' 10:15', label = '观察时间', scope = 'current', color = '#ab78ef' } = {}) {
  input(ui, 'at').value = at.replace(' ', 'T'); input(ui, 'label').value = label;
  input(ui, 'scope').value = scope; input(ui, 'color').value = color;
  input(ui, 'form').dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));
  await frame(ui);
}
async function period(ui, p) {
  ui.$(`.chart-period-button[data-period="${p}"]`).click();
  await waitFor(() => ready(ui) && ui.$('.chart-period-button[aria-pressed="true"]').dataset.period === p);
}

test('custom-time markers add and edit independently, show escaped notes in the candle tooltip, locate and toggle without requests', async t => {
  const ui = setup(t, allTimeframesFixture, null);
  await waitFor(() => ready(ui));
  const requests = ui.requests.length, viewport = ui.$('.stock-view').getDateWindow();
  await submit(ui, { label: '<img src=x onerror=alert(1)>观察' });
  assert.match(input(ui, 'status').textContent, /已添加/);
  assert.equal(lines(ui).length, 1);
  const marker = settings(ui).markers[0];
  assert.equal(marker.at, dates[0] + ' 10:15');
  assert.equal(marker.key, '000001');
  assert.equal(lines(ui)[0].dataset.customTimeMarkerIndex, '1');
  assert.equal(lines(ui)[0].getAttribute('stroke'), '#ab78ef');
  assert.equal(input(ui, 'list').querySelector('img'), null);
  ui.$('[data-bar-index="1"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  assert.match(ui.$('.tooltip').textContent, /自定义时间.*10:15.*观察/);
  assert.equal(ui.$('.custom-time-marker-tip img'), null);
  input(ui, 'current').click();
  assert.equal(input(ui, 'at').value, dates[0] + 'T10:30');
  ui.$(`[data-custom-time-edit="${marker.id}"]`).click();
  assert.equal(input(ui, 'save').textContent, '保存修改');
  await submit(ui, { at: dates[1] + ' 11:00', label: '修改后' });
  assert.equal(settings(ui).markers.length, 1);
  assert.equal(settings(ui).markers[0].id, marker.id);
  assert.equal(lines(ui)[0].dataset.customTimeMarkerIndex, '10');
  ui.$(`[data-custom-time-locate="${marker.id}"]`).click(); await frame(ui);
  assert.equal(ui.$('.chart-date-cursor').dataset.cursorTime, '11:00');
  ui.$(`[data-custom-time-toggle="${marker.id}"]`).click(); await frame(ui);
  assert.equal(lines(ui).length, 0); assert.equal(settings(ui).markers[0].visible, false);
  ui.$(`[data-custom-time-toggle="${marker.id}"]`).click(); await frame(ui);
  assert.equal(lines(ui).length, 1);
  input(ui, 'enabled').click(); await frame(ui);
  assert.equal(lines(ui).length, 0);
  input(ui, 'enabled').click(); await frame(ui);
  assert.equal(lines(ui).length, 1);
  ui.$(`[data-custom-time-delete="${marker.id}"]`).click(); await frame(ui);
  assert.equal(lines(ui).length, 0); assert.deepEqual(settings(ui).markers, []);
  assert.equal(ui.requests.length, requests);
  assert.deepEqual(ui.$('.stock-view').getDateWindow(), viewport);
  assert.deepEqual(ui.errors, []);
});

test('stock and global scopes survive switching, refresh and research schemes while older schemes remain valid', async t => {
  const ui = setup(t, allTimeframesFixture, null);
  await waitFor(() => ready(ui));
  await submit(ui);
  await submit(ui, { at: dates[1] + ' 11:00', label: '全部对象时间', scope: 'all' });
  assert.equal(lines(ui).length, 2);
  ui.$('.scheme-name').value = '自定义时间'; ui.$('.scheme-save').click();
  const saved = settings(ui);
  ui.$('.stock-nav[data-key="000002"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === '000002');
  assert.equal(lines(ui).length, 1);
  assert.match(lines(ui)[0].textContent, /全部对象时间/);
  const scoped = saved.markers.find(row => row.key);
  ui.$(`[data-custom-time-edit="${scoped.id}"]`).click();
  assert.equal(input(ui, 'scope').value, 'existing');
  assert.match(input(ui, 'scope').selectedOptions[0].textContent, /000001/);
  input(ui, 'cancel').click();
  const reopened = setup(t, allTimeframesFixture, null, savedPreferences(ui));
  await waitFor(() => ready(reopened));
  assert.deepEqual(settings(reopened), saved);
  assert.equal(lines(reopened).length, 1);
  ui.$(`[data-custom-time-delete="${scoped.id}"]`).click(); await frame(ui);
  ui.$('.scheme-restore').click();
  await waitFor(() => ready(ui) && ui.$('.scheme-status').textContent.includes('方案已恢复') && ui.$('.stock-view').stockData.key === '000001');
  assert.deepEqual(settings(ui), saved);
  await waitFor(() => lines(ui).length === 2);
  assert.deepEqual(ui.errors, []); assert.deepEqual(reopened.errors, []);
});

test('invalid dates retain saved markers, missing candles stay unlocated, hidden slots do not remap and periodic views retain original timestamps', async t => {
  const ui = setup(t, allTimeframesFixture, null);
  await waitFor(() => ready(ui));
  await submit(ui);
  const original = settings(ui);
  await submit(ui, { at: '' });
  assert.match(input(ui, 'status').textContent, /有效的日期和时间/);
  assert.deepEqual(settings(ui), original);
  await submit(ui, { at: dates[0] + ' 12:00', label: '午休观察' });
  assert.equal(lines(ui).length, 1);
  const missing = settings(ui).markers.at(-1);
  assert.equal(ui.$(`[data-custom-time-locate="${missing.id}"]`).disabled, true);
  assert.match(ui.$(`[data-custom-time-row="${missing.id}"]`).textContent, /非交易时段或行情未覆盖/);
  const slot = ui.window.document.querySelectorAll('.slot-toggle')[1]; slot.click(); await frame(ui);
  assert.equal(lines(ui).length, 0);
  slot.click(); await frame(ui); assert.equal(lines(ui).length, 1);
  for (const p of ['day', 'week', 'month']) {
    await period(ui, p);
    assert.ok(lines(ui).length >= 1, p);
    assert.equal(settings(ui).markers[0].at, dates[0] + ' 10:15');
    assert.doesNotMatch(ui.$('.chart-svg').innerHTML, /NaN|Infinity/);
  }
  await period(ui, '30');
  ui.$('[data-cycle-toggle]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.meta.period === 'cycle');
  assert.ok(lines(ui).length >= 1);
  assert.equal(settings(ui).markers[0].at, dates[0] + ' 10:15');
  assert.deepEqual(ui.errors, []);
});

test('custom markers share the stock-comparison timeline and respect highlighted-stock scope', async t => {
  const ui = setup(t, req => req.route === '/api/stock-comparison/query' ? jsonResponse({
    series: req.body.codes.map(key => ({ key, segments: [req.body.timeline.map((_, i) => [i, i / 10])],
      count: req.body.timeline.length, missing: 0, lastAt: req.body.timeline.at(-1), lastPct: 1, sampled: false, meta: {} })), issues: []
  }) : allTimeframesFixture(req), null);
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  ui.window.HTMLCanvasElement.prototype.getContext = () => drawing;
  await waitFor(() => ready(ui));
  await submit(ui, { label: '对比时间', scope: 'all' });
  ui.$('[data-view="comparison"]').click();
  await waitFor(() => ui.$('[data-comparison-marker-kind="customTime"]'));
  assert.match(ui.$('[data-comparison-marker-kind="customTime"]').textContent, /10:15.*对比时间/);
  assert.deepEqual(ui.errors, []);
});
