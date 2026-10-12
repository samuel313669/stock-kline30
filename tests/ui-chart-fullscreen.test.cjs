const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, jsonResponse } = require('./ui-fixture.cjs');

function fullscreen(ui) {
  const { window } = ui, document = window.document;
  let current = null, entered = 0, exited = 0, reject = false;
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: () => current });
  window.HTMLElement.prototype.requestFullscreen = async function () {
    entered++;
    if (reject) throw new Error('Fullscreen unavailable');
    await new Promise(resolve => setTimeout(resolve, 0));
    current = this; document.dispatchEvent(new window.Event('fullscreenchange'));
  };
  document.exitFullscreen = async () => { exited++; current = null; document.dispatchEvent(new window.Event('fullscreenchange')); };
  return { get entered() { return entered; }, get exited() { return exited; }, reject(value) { reject = value; } };
}
function doubleClick(ui, node) {
  node.dispatchEvent(new ui.window.MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0 }));
}
async function chartReady(ui) {
  await waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false');
}

test('double-click enlarges and restores the whole candle chart with its subpanes and information, preserving the date window', async t => {
  const ui = setup(t, allTimeframesFixture, null), api = fullscreen(ui);
  await chartReady(ui);
  const card = ui.$('.stock-view'), panel = ui.$('.chart-panel'), before = card.getDateWindow(), requests = ui.requests.length;
  doubleClick(ui, ui.$('[data-candle-body-index]'));
  await waitFor(() => ui.window.document.fullscreenElement === panel && ui.$('.chart-fullscreen').textContent === '退出全屏');
  assert.equal(ui.$('.chart-information-content').parentElement, panel);
  assert.ok(panel.querySelector('.sub-chart-toolbar'));
  assert.deepEqual(card.getDateWindow(), before);
  doubleClick(ui, ui.$('.chart-svg'));
  await waitFor(() => !ui.window.document.fullscreenElement && ui.$('.chart-fullscreen').textContent === '全屏');
  assert.equal(ui.$('.chart-information-content').parentElement, ui.$('#chart-information'));
  assert.deepEqual(card.getDateWindow(), before);
  assert.equal(ui.requests.length, requests);
  assert.equal(api.entered, 1); assert.equal(api.exited, 1);
  ui.$('.chart-fullscreen').click(); await waitFor(() => ui.window.document.fullscreenElement === panel);
  await ui.window.document.exitFullscreen(); await waitFor(() => ui.$('.chart-fullscreen').textContent === '全屏');
  assert.deepEqual(ui.errors, []);
});

test('double-click fullscreen failures remain recoverable and loading or interactive pane labels do not trigger fullscreen', async t => {
  const ui = setup(t, allTimeframesFixture, null), api = fullscreen(ui);
  await chartReady(ui);
  ui.$('#app').setAttribute('aria-busy', 'true'); doubleClick(ui, ui.$('.chart-svg'));
  assert.equal(api.entered, 0); ui.$('#app').setAttribute('aria-busy', 'false');
  const label = ui.$('[data-edit-sub-pane]'); assert.ok(label); doubleClick(ui, label); assert.equal(api.entered, 0);
  api.reject(true); doubleClick(ui, ui.$('.chart-svg'));
  await waitFor(() => ui.$('.chart-fullscreen').title.includes('暂未允许全屏'));
  api.reject(false); doubleClick(ui, ui.$('.chart-svg'));
  await waitFor(() => ui.window.document.fullscreenElement === ui.$('.chart-panel'));
  assert.equal(api.entered, 2); assert.deepEqual(ui.errors, []);
});

test('comparison double-click toggles its whole panel and shared fullscreen button without resetting the source window or fetching prices', async t => {
  const ui = setup(t, req => req.route === '/api/stock-comparison/query' ? jsonResponse({ series: req.body.codes.map(key => ({ key,
    segments: [req.body.timeline.map((_, i) => [i, i])], count: req.body.timeline.length, missing: 0,
    lastAt: req.body.timeline.at(-1), lastPct: req.body.timeline.length - 1, meta: {} })), issues: [] }) : allTimeframesFixture(req), null);
  const api = fullscreen(ui), drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  ui.window.HTMLCanvasElement.prototype.getContext = () => drawing;
  await chartReady(ui); ui.$('.stock-view').setDateWindow(1, 5);
  ui.$('[data-view="comparison"]').click();
  await waitFor(() => ui.$('#stock-comparison').dataset.drawn === '2' && ui.$('[data-comparison-info-title]').textContent.includes('000001'));
  const panel = ui.$('.comparison-panel'), before = ui.$('.stock-view').getDateWindow(), requests = ui.requests.length;
  doubleClick(ui, ui.$('.comparison-focus'));
  await waitFor(() => ui.window.document.fullscreenElement === panel);
  assert.equal(ui.$('[data-comparison-fullscreen]').textContent, '退出全屏');
  assert.equal(ui.$('.comparison-information').parentElement, panel);
  doubleClick(ui, ui.$('.comparison-focus')); await waitFor(() => !ui.window.document.fullscreenElement);
  assert.equal(ui.$('[data-comparison-fullscreen]').textContent, '全屏');
  assert.equal(ui.$('.comparison-information').parentElement, ui.$('#chart-information'));
  assert.deepEqual(ui.$('.stock-view').getDateWindow(), before); assert.equal(ui.requests.length, requests);
  assert.equal(api.entered, 1); assert.equal(api.exited, 1); assert.deepEqual(ui.errors, []);
});
