const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, jsonResponse, stocks } = require('./ui-fixture.cjs');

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
  // Browsers implicitly leave fullscreen when its element is removed from the document.
  new window.MutationObserver(() => {
    if (current && !current.isConnected) { current = null; document.dispatchEvent(new window.Event('fullscreenchange')); }
  }).observe(document.body, { childList: true, subtree: true });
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
  const card = ui.$('.stock-view'), panel = ui.$('.chart-panel'), root = ui.$('#chart-fullscreen-root'), before = card.getDateWindow(), requests = ui.requests.length;
  doubleClick(ui, ui.$('[data-candle-body-index]'));
  await waitFor(() => ui.window.document.fullscreenElement === root && ui.$('.chart-fullscreen').textContent === '退出全屏');
  assert.equal(ui.$('#top-candle-metrics').parentElement, ui.$('.chart-fullscreen-toolbar'));
  ui.$('[data-bar-index="0"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  assert.equal(ui.$('[data-top-candle-at]').textContent, ui.$('.candle-metrics').dataset.candleAt);
  assert.ok(ui.window.document.title.includes(ui.$('.candle-metrics').dataset.candleAt));
  assert.equal(ui.$('.chart-information-content').parentElement, panel);
  assert.ok(panel.querySelector('.sub-chart-toolbar'));
  assert.deepEqual(card.getDateWindow(), before);
  doubleClick(ui, ui.$('.chart-svg'));
  await waitFor(() => !ui.window.document.fullscreenElement && ui.$('.chart-fullscreen').textContent === '全屏');
  assert.equal(ui.$('#top-candle-metrics').parentElement, ui.$('#workbench-header'));
  assert.equal(ui.$('.chart-information-content').parentElement, ui.$('#chart-information'));
  assert.deepEqual(card.getDateWindow(), before);
  assert.equal(ui.requests.length, requests);
  assert.equal(api.entered, 1); assert.equal(api.exited, 1);
  ui.$('.chart-fullscreen').click(); await waitFor(() => ui.window.document.fullscreenElement === root);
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
  await waitFor(() => ui.window.document.fullscreenElement === ui.$('#chart-fullscreen-root'));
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

const press = (ui, key, target = ui.$('.chart-scroll'), options = {}) => target.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
async function enter(ui) {
  ui.$('.chart-fullscreen').click();
  await waitFor(() => ui.window.document.fullscreenElement === ui.$('#chart-fullscreen-root'));
}
async function selected(ui, key) {
  await waitFor(() => ui.$('.stock-view')?.stockData.key === key && ui.$('#app').getAttribute('aria-busy') === 'false');
}
function assertFullscreen(ui, api) {
  const root = ui.$('#chart-fullscreen-root');
  assert.equal(ui.window.document.fullscreenElement, root);
  assert.equal(root.contains(ui.$('.stock-load-toast')), true);
  assert.equal(ui.$('.chart-fullscreen-toolbar').hidden, false);
  assert.equal(ui.$('.chart-information-content').parentElement, ui.$('.chart-panel'));
  assert.equal(api.entered, 1); assert.equal(api.exited, 0);
  assert.deepEqual(ui.errors, []);
}

test('chart and trading stock navigation reuse one fullscreen root for network and cached switches', async t => {
  for (const view of ['chart', 'trading']) {
    const ui = setup(t, allTimeframesFixture, null), api = fullscreen(ui);
    await chartReady(ui);
    ui.$(`[data-view="${view}"]`).click();
    const root = ui.$('#chart-fullscreen-root'), first = ui.$('.stock-view');
    await enter(ui);
    press(ui, 'PageDown'); await selected(ui, '000002');
    assert.equal(ui.window.document.activeElement, ui.$('.chart-scroll'));
    assertFullscreen(ui, api); assert.equal(ui.$('#chart-fullscreen-root'), root);
    assert.match(ui.$('[data-fullscreen-stock]').textContent, /股票乙.*000002/);
    const priceReads = () => ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
    const reads = priceReads();
    ui.$('[data-fullscreen-previous]').click(); await selected(ui, '000001');
    assert.equal(ui.$('.stock-view'), first); assertFullscreen(ui, api);
    ui.$('[data-fullscreen-next]').click(); await selected(ui, '000002');
    assert.equal(priceReads(), reads); assertFullscreen(ui, api);
    assert.equal(ui.window.document.body.dataset.workspaceView, view);
  }
});

test('rapid fullscreen selections abort earlier requests and ignore their late completions', async t => {
  const pending = [];
  const ui = setup(t, req => req.route === '/api/stocks/000002' ? new Promise(resolve => pending.push({ req, resolve })) : allTimeframesFixture(req), null), api = fullscreen(ui);
  await chartReady(ui); await enter(ui);
  const first = ui.$('.stock-view');
  press(ui, 'PageDown'); await waitFor(() => pending.length === 1);
  await waitFor(() => !ui.$('.stock-load-toast').hidden);
  assert.equal(ui.$('.stock-view'), first); assert.match(ui.$('[data-fullscreen-stock]').textContent, /股票甲/);
  press(ui, 'PageUp'); await selected(ui, '000001');
  assert.equal(pending[0].req.signal.aborted, true);
  assert.equal(ui.$('.chart-panel').inert, false);
  press(ui, 'PageDown'); await waitFor(() => pending.length === 2);
  pending[1].resolve(allTimeframesFixture(pending[1].req)); await selected(ui, '000002');
  pending[0].resolve(allTimeframesFixture(pending[0].req));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(ui.$('.stock-view').stockData.key, '000002'); assertFullscreen(ui, api);
});

test('fullscreen load errors preserve the stock and information, and retry switches without fullscreen calls', async t => {
  let fail = true;
  const ui = setup(t, req => req.route === '/api/stocks/000002' && fail ? new Response(JSON.stringify({ error: '行情读取失败' }), { status: 500 }) : allTimeframesFixture(req), null), api = fullscreen(ui);
  await chartReady(ui); await enter(ui);
  const first = ui.$('.stock-view'), information = ui.$('.chart-information-content');
  ui.$('[data-fullscreen-next]').click(); await waitFor(() => ui.$('.retry-stock') && ui.$('#app').getAttribute('aria-busy') === 'false');
  assert.equal(ui.$('.stock-view'), first); assert.equal(ui.$('.chart-information-content'), information);
  assert.match(ui.$('[data-fullscreen-stock]').textContent, /股票甲/); assertFullscreen(ui, api);
  fail = false; ui.$('.retry-stock').click(); await selected(ui, '000002'); assertFullscreen(ui, api);
});

test('exiting fullscreen during a load restores navigation and late success does not reenter', async t => {
  let pending;
  const ui = setup(t, req => req.route === '/api/stocks/000002' ? new Promise(resolve => { pending = { req, resolve }; }) : allTimeframesFixture(req), null), api = fullscreen(ui);
  await chartReady(ui);
  const home = ui.$('#stock-navigation').parentElement;
  await enter(ui); press(ui, 'PageDown'); await waitFor(() => pending);
  ui.$('[data-fullscreen-exit]').click(); await waitFor(() => !ui.window.document.fullscreenElement);
  assert.equal(ui.$('#stock-navigation').parentElement, home);
  pending.resolve(allTimeframesFixture(pending.req)); await selected(ui, '000002');
  assert.equal(ui.window.document.fullscreenElement, null);
  assert.equal(ui.$('.chart-information-content').parentElement, ui.$('#chart-information'));
  assert.equal(ui.$('.chart-fullscreen-toolbar').hidden, true);
  assert.equal(api.entered, 1); assert.equal(api.exited, 1); assert.deepEqual(ui.errors, []);
});

test('fullscreen empty prices retain navigation, information and an exit, and cached prices can be restored', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000002' ? jsonResponse({ ...stocks[1], bars: [], meta: { period: '30' } }) : allTimeframesFixture(req), null), api = fullscreen(ui);
  await chartReady(ui); await enter(ui);
  ui.$('[data-fullscreen-next]').click(); await selected(ui, '000002');
  assert.match(ui.$('.state-panel').textContent, /暂无/); assertFullscreen(ui, api);
  ui.$('[data-fullscreen-previous]').click(); await selected(ui, '000001'); assertFullscreen(ui, api);
});

test('temporary fullscreen stock windows preserve fixed or floating preferences, support list and IME search, and restore focus', async t => {
  for (const mode of ['fixed', 'floating']) {
    const storageKey = 'kline30.search-window.v1', settings = JSON.stringify({ version: 1, mode, anchor: 'custom', locked: false, point: { x: 50, y: 40 } });
    const ui = setup(t, allTimeframesFixture, null, { [storageKey]: settings }), api = fullscreen(ui);
    await chartReady(ui);
    const navigation = ui.$('#stock-navigation'), home = navigation.parentElement, hidden = navigation.hidden, button = ui.$('.chart-fullscreen');
    button.focus(); await enter(ui);
    ui.$('[data-fullscreen-select]').click();
    assert.equal(navigation.parentElement, ui.$('#chart-fullscreen-root')); assert.equal(navigation.hidden, false);
    assert.equal(navigation.dataset.windowMode, 'floating'); assert.equal(ui.window.document.activeElement, ui.$('#stock-search'));
    ui.$('#stock-window-lock').click();
    assert.equal(ui.window.localStorage.getItem(storageKey), settings);
    press(ui, 'ArrowDown', ui.$('#stock-search')); await selected(ui, '000002');
    assert.equal(ui.window.document.activeElement, ui.$('#stock-search')); assert.equal(navigation.hidden, false);
    press(ui, 'Enter', ui.$('#stock-search')); assert.equal(navigation.hidden, true);
    assertFullscreen(ui, api);
    press(ui, 'Process', ui.$('.chart-scroll'), { code: 'KeyG', isComposing: true, keyCode: 229 });
    const input = ui.$('#global-stock-search-input'), searchRoot = ui.$('#global-stock-search');
    assert.equal(searchRoot.parentElement, ui.$('#chart-fullscreen-root')); assert.equal(ui.window.document.activeElement, input);
    input.dispatchEvent(new ui.window.CompositionEvent('compositionstart', { bubbles: true }));
    input.value = '股票甲'; input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
    press(ui, 'Enter', input, { isComposing: true, keyCode: 229 }); assert.equal(searchRoot.hidden, false);
    input.dispatchEvent(new ui.window.CompositionEvent('compositionend', { bubbles: true }));
    press(ui, 'Enter', input); await selected(ui, '000001'); assertFullscreen(ui, api);
    await ui.window.document.exitFullscreen();
    assert.equal(navigation.parentElement, home); assert.equal(navigation.hidden, hidden);
    assert.equal(navigation.dataset.windowMode, mode); assert.equal(ui.$('#stock-window-lock').getAttribute('aria-pressed'), 'false');
    assert.equal(ui.window.localStorage.getItem(storageKey), settings);
    assert.equal(ui.window.document.activeElement, button);
  }
});

test('first-load retry keeps the root and switching workspaces exits fullscreen once', async t => {
  let fail = true;
  const ui = setup(t, req => req.route === '/api/stocks/000001' && fail ? new Response(JSON.stringify({ error: '首次读取失败' }), { status: 500 }) : allTimeframesFixture(req), null), api = fullscreen(ui);
  const root = ui.$('#chart-fullscreen-root');
  await waitFor(() => ui.$('.retry-stock'));
  assert.equal(root.contains(ui.$('#app')), true);
  fail = false; ui.$('.retry-stock').click(); await chartReady(ui);
  assert.equal(ui.$('#chart-fullscreen-root'), root); await enter(ui);
  ui.$('[data-view="statistics"]').click();
  await waitFor(() => ui.window.document.body.dataset.workspaceView === 'statistics');
  assert.equal(ui.window.document.fullscreenElement, null); assert.equal(api.entered, 1); assert.equal(api.exited, 1);
  assert.deepEqual(ui.errors, []);
});

test('desktop and narrow fullscreen list shortcuts and row confirmation keep the same root and restore hidden navigation', async t => {
  for (const width of [1440, 390, 320]) {
    const ui = setup(t, allTimeframesFixture, null), api = fullscreen(ui);
    await chartReady(ui);
    ui.window.innerWidth = width; ui.window.dispatchEvent(new ui.window.Event('resize'));
    if (!ui.$('#stock-navigation').hidden) ui.$('#toggle-left-sidebar').click();
    const root = ui.$('#chart-fullscreen-root'), home = ui.$('#stock-navigation').parentElement;
    await enter(ui);
    press(ui, '/');
    assert.equal(ui.$('#stock-navigation').parentElement, root); assert.equal(ui.$('#stock-navigation').hidden, false);
    assert.equal(ui.window.document.activeElement, ui.$('#stock-search'));
    ui.$('.stock-nav[data-key="000002"]').click(); await selected(ui, '000002');
    assert.equal(ui.$('#stock-navigation').hidden, true); assertFullscreen(ui, api);
    ui.$('[data-fullscreen-select]').click();
    press(ui, 'Escape', ui.$('[data-close-sidebar="left"]'));
    assert.equal(ui.$('#stock-navigation').hidden, true); assert.equal(ui.window.document.activeElement, ui.$('.chart-scroll'));
    await ui.window.document.exitFullscreen();
    assert.equal(ui.$('#stock-navigation').parentElement, home); assert.equal(ui.$('#stock-navigation').hidden, true);
    assert.equal(ui.$('.workspace-content').inert, false);
    assert.equal(ui.window.document.activeElement, ui.$('.chart-scroll')); assert.deepEqual(ui.errors, []);
  }
});
