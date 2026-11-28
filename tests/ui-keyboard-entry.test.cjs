const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, jsonResponse, markerBoards } = require('./ui-fixture.cjs');

const fixture = req => req.route === '/api/board-indices' ? jsonResponse({ indices: markerBoards, meta: {} }) : allTimeframesFixture(req);
const ready = ui => waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false');
function press(ui, key, options = {}, target = ui.window.document.activeElement) {
  const event = new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event); return event.defaultPrevented;
}
function input(ui, value, selector = '#function-command-input') {
  const node = ui.$(selector); node.value = value; node.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
}
function enter(ui, options = {}) {
  press(ui, 'Enter', options);
  if (!options.repeat) ui.window.document.dispatchEvent(new ui.window.KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
}
function open(ui, options = {}) {
  (ui.$('.chart-scroll') || ui.$('#stock-other-tab') || ui.window.document.body).focus(); press(ui, '.', options);
  assert.equal(ui.$('#function-commands').open, true);
}
const settings = ui => JSON.parse(ui.window.localStorage.getItem('kline30.chart-indicators.v3'));

test('letters open global stock search in every view, retaining the first character and native subsequent digits', async t => {
  const ui = setup(t, fixture, null); await ready(ui);
  for (const view of ['chart', 'comparison', 'trading', 'statistics']) {
    ui.$(`[data-view="${view}"]`).click();
    ui.window.document.body.focus();
    const before = ui.window.localStorage.getItem('kline30.chart-indicators.v3');
    const target = ui.$(`[data-view="${view}"]`); target.focus();
    assert.equal(press(ui, 'M', { shiftKey: true }), true);
    assert.equal(ui.window.document.activeElement, ui.$('#global-stock-search-input'));
    assert.equal(ui.$('#global-stock-search-input').value, 'M');
    assert.equal(ui.$('#global-stock-search').hidden, false);
    // jsdom does not insert native keystrokes; confirm that the app leaves them alone.
    assert.equal(press(ui, 'a'), false); input(ui, 'Ma1', '#global-stock-search-input');
    assert.equal(press(ui, '2'), false); input(ui, 'Ma12', '#global-stock-search-input');
    assert.equal(ui.$('#global-stock-search-input').value, 'Ma12');
    assert.equal(ui.window.localStorage.getItem('kline30.chart-indicators.v3'), before);
    assert.equal(press(ui, 'Escape'), true); assert.equal(ui.$('#global-stock-search-input').value, '');
  }
  assert.deepEqual(ui.errors, []);
});

test('native IME receives Process without a synthetic letter, and editors, dialogs and disabled keys have priority', async t => {
  const ui = setup(t, fixture, null); await ready(ui);
  const before = ui.window.localStorage.getItem('kline30.chart-indicators.v3');
  ui.$('.chart-scroll').focus();
  assert.equal(press(ui, 'Process', { code: 'KeyM', keyCode: 229, isComposing: true }), false);
  assert.equal(ui.window.document.activeElement, ui.$('#global-stock-search-input'));
  assert.equal(ui.$('#global-stock-search-input').value, '');
  ui.$('#global-stock-search-input').dispatchEvent(new ui.window.CompositionEvent('compositionstart', { bubbles: true }));
  input(ui, '股票', '#global-stock-search-input');
  ui.$('#global-stock-search-input').dispatchEvent(new ui.window.CompositionEvent('compositionend', { data: '股票', bubbles: true }));
  assert.equal(ui.$('#global-stock-search-input').value, '股票');
  assert.equal(ui.window.localStorage.getItem('kline30.chart-indicators.v3'), before);
  ui.$('.chart-scroll').focus();
  assert.equal(press(ui, 'Process', { keyCode: 229 }), false);
  assert.equal(ui.window.document.activeElement, ui.$('#global-stock-search-input'));
  assert.equal(ui.$('#global-stock-search-input').value, '');
  const rich = ui.window.document.createElement('div'); rich.setAttribute('contenteditable', 'true'); ui.window.document.body.append(rich);
  for (const target of [ui.$('#global-stock-search-input'), ui.$('#favorite-group'), rich]) {
    for (const key of ['m', '.']) assert.equal(press(ui, key, {}, target), false);
  }
  ui.$('#show-shortcuts').click();
  for (const key of ['m', '.']) assert.equal(press(ui, key, {}, ui.$('#close-shortcuts')), false);
  ui.$('#close-shortcuts').click(); ui.$('#shortcuts-enabled').checked = false;
  for (const key of ['m', '.']) assert.equal(press(ui, key, {}, ui.$('.chart-scroll')), false);
  assert.equal(ui.$('#function-commands').open, false);
  assert.deepEqual(ui.errors, []);
});

test('Alt mappings preserve contextual actions and reverse cycles while ordinary digits retain periods', async t => {
  const ui = setup(t, fixture, null); await ready(ui);
  const alt = (key, options = {}) => press(ui, key, { altKey: true, ...options }, ui.$('.chart-scroll'));
  alt('q'); assert.equal(ui.$('#stock-navigation').hidden, true); alt('q');
  alt('o'); assert.equal(ui.$('#chart-tools').hidden, true); alt('o');
  alt('m'); assert.equal(ui.$('.main-indicator-select').value, 'sma');
  alt('M', { shiftKey: true }); assert.equal(ui.$('.main-indicator-select').value, 'none');
  alt('n'); assert.equal(ui.$('.sub-indicator-select').value, 'amount');
  alt('N', { shiftKey: true }); assert.equal(ui.$('.sub-indicator-select').value, 'volume');
  alt('u'); assert.equal(ui.$('.sub-indicator-select').value, 'rangeReturn');
  alt('U', { shiftKey: true }); assert.equal(ui.$('.sub-indicator-select').value, 'volume');
  const color = settings(ui).colorMode; alt('c'); assert.notEqual(settings(ui).colorMode, color);
  alt('C', { shiftKey: true }); assert.equal(settings(ui).colorMode, color);
  alt('b'); assert.equal(ui.$('.record-enabled').checked, false); alt('b');
  alt('w'); assert.equal(ui.$('#favorite-current').getAttribute('aria-pressed'), 'true');
  alt('w'); assert.equal(ui.$('#favorite-current').getAttribute('aria-pressed'), 'false');
  alt('h'); await waitFor(() => !ui.$('.slot-toggle[aria-pressed="true"]')); alt('a');
  await waitFor(() => ui.$('.slot-toggle[aria-pressed="true"]'));
  alt('t'); assert.equal(ui.$('.slot-filter').open, true);
  alt('p'); assert.equal(ui.$('.analysis-tab[aria-selected="true"]').dataset.analysis, 'gaps');
  alt('P', { shiftKey: true }); assert.equal(ui.$('.analysis-tab[aria-selected="true"]').dataset.analysis, 'daily');
  ui.$('.main-indicator-button[data-main-mode="sma"]').click(); alt('i');
  assert.equal(ui.window.document.activeElement, ui.$('.indicator-periods')); press(ui, 'Escape');
  for (const key of ['d', 'e', 'f']) assert.equal(alt(key), false);
  assert.equal(press(ui, '2', {}, ui.$('.chart-scroll')), true);
  await waitFor(() => ui.$('#app').getAttribute('aria-busy') === 'false' && ui.$('.chart-period-button[aria-pressed="true"]').dataset.period === '15');
  ui.$('[data-view="statistics"]').click();
  assert.equal(press(ui, 'b', { altKey: true }, ui.$('[data-view="statistics"]')), true);
  assert.equal(ui.window.document.activeElement, ui.$('#compare-b-start'));
  assert.equal(ui.$('.record-enabled').checked, true);
  assert.deepEqual(ui.errors, []);
});

test('statistics Alt actions keep range editing, swapping, comparison, refresh and segment generation contextual', async t => {
  const ui = setup(t, fixture, null); await ready(ui);
  ui.$('[data-view="statistics"]').click();
  await waitFor(() => !ui.$('#stats-results').hidden && !ui.$('#compare-run').disabled);
  const alt = key => press(ui, key, { altKey: true }, ui.$('[data-view="statistics"]'));
  alt('a'); assert.equal(ui.window.document.activeElement, ui.$('#compare-a-start')); press(ui, 'Escape');
  alt('b'); assert.equal(ui.window.document.activeElement, ui.$('#compare-b-start')); press(ui, 'Escape');
  const a = ui.$('#compare-a-start').value, b = ui.$('#compare-b-start').value;
  alt('x'); assert.equal(ui.$('#compare-a-start').value, b); assert.equal(ui.$('#compare-b-start').value, a);
  const comparisons = () => ui.requests.filter(req => req.route === '/api/market-stats/compare').length;
  const previous = comparisons(); alt('c'); await waitFor(() => comparisons() === previous + 1 && !ui.$('#compare-run').disabled);
  const builds = () => ui.requests.filter(req => req.route === '/api/market-stats/jobs').length;
  const previousBuilds = builds(); alt('r'); await waitFor(() => builds() === previousBuilds + 1 && !ui.$('#compare-run').disabled);
  ui.$('#stats-segment-mode').checked = true;
  ui.$('#stats-segment-mode').dispatchEvent(new ui.window.Event('change'));
  let generations = 0; ui.$('#stats-generate').addEventListener('click', () => generations++);
  alt('y'); assert.equal(generations, 1); assert.match(ui.$('#stats-segment-status').textContent, /参考指数/);
  assert.equal(press(ui, 'g', {}, ui.$('[data-view="statistics"]')), true);
  assert.equal(ui.$('#global-stock-search-input').value, 'g'); assert.equal(generations, 1);
  ui.$('[data-statistics-tab="indicators"]').click();
  for (const key of ['a', 'b', 'c', 'x', 'y']) assert.equal(alt(key), false);
  assert.deepEqual(ui.errors, []);
});

test('point commands filter without executing, preserve invalid input and filters, cancel and restore focus', async t => {
  const ui = setup(t, fixture, null); await ready(ui);
  input(ui, '股票', '#stock-search'); ui.$('[data-market="sz"]').click();
  const before = ui.$('.stock-view'), category = ui.$('[data-category][aria-pressed="true"]').dataset.category;
  open(ui, { code: 'NumpadDecimal' });
  assert.equal(ui.window.document.querySelectorAll('[data-function-command]').length, 9);
  enter(ui); assert.equal(ui.$('#function-commands').open, true);
  input(ui, '12'); enter(ui);
  assert.equal(ui.$('#function-command-input').value, '12'); assert.match(ui.$('#function-command-status').textContent, /编号/);
  input(ui, '2'); assert.equal(ui.$('#stock-comparison').hidden, true);
  assert.equal(ui.window.document.querySelectorAll('[data-function-command]').length, 1);
  press(ui, 'Escape');
  assert.equal(ui.window.document.activeElement, ui.$('.chart-scroll'));
  assert.equal(ui.$('#stock-search').value, '股票'); assert.equal(ui.$('[data-category][aria-pressed="true"]').dataset.category, category);
  assert.equal(ui.$('[data-market="sz"]').getAttribute('aria-pressed'), 'true'); assert.equal(ui.$('.stock-view'), before);
  const oldControl = ui.window.document.createElement('button'); ui.window.document.body.append(oldControl); oldControl.focus();
  press(ui, '.'); oldControl.remove(); press(ui, 'Escape');
  assert.equal(ui.window.document.activeElement, ui.$('.chart-scroll'));
  assert.deepEqual(ui.errors, []);
});

test('all nine commands reuse view buttons and statistics tabs, or open lists preserving stock, view and market', async t => {
  const ui = setup(t, fixture, null); await ready(ui);
  for (const [number, view, tab] of [['2', 'comparison'], ['3', 'trading'], ['4', 'statistics', 'slots'], ['5', 'statistics', 'indicators'], ['1', 'chart']]) {
    let clicks = 0;
    const button = ui.$(tab ? `[data-statistics-tab="${tab}"]` : `[data-view="${view}"]`);
    button.addEventListener('click', () => clicks++, { once: true });
    open(ui); input(ui, number); enter(ui);
    await waitFor(() => !ui.$('#function-commands').open);
    assert.equal(clicks, 1); assert.equal(ui.$(`[data-view="${view}"]`).getAttribute('aria-pressed'), 'true');
    if (tab) assert.equal(ui.$(`[data-statistics-tab="${tab}"]`).getAttribute('aria-selected'), 'true');
    await ready(ui);
  }
  ui.$('#favorite-group').value = '3'; ui.$('#favorite-group').dispatchEvent(new ui.window.Event('change'));
  ui.$('[data-market="sz"]').click(); ui.$('[data-view="statistics"]').click();
  ui.$('#industry-index-type').value = 'median'; ui.$('#industry-index-type').dispatchEvent(new ui.window.Event('change'));
  const stock = ui.$('.stock-view').stockData.key;
  for (const [number, category] of [['6', 'favorites'], ['7', 'marketIndices'], ['8', 'industryIndices'], ['9', 'conceptIndices']]) {
    input(ui, 'unused', '#stock-search'); open(ui); input(ui, number); enter(ui);
    await waitFor(() => !ui.$('#function-commands').open);
    assert.equal(ui.$('[data-category][aria-pressed="true"]').dataset.category, category);
    assert.equal(ui.$('#stock-search').value, ''); assert.equal(ui.$('#stock-navigation').hidden, false);
    assert.equal(ui.$('#favorite-group').value, '3'); assert.equal(ui.$('.stock-view').stockData.key, stock);
    assert.equal(ui.$('#industry-index-type').value, 'median');
    assert.equal(ui.$('[data-view="statistics"]').getAttribute('aria-pressed'), 'true');
    assert.equal(ui.$('[data-market="sz"]').getAttribute('aria-pressed'), 'true');
  }
  assert.deepEqual(ui.errors, []);
});

test('arrows and clicks execute commands, loading guards refresh, and repeated Enter never executes twice', async t => {
  const ui = setup(t, fixture, null); await ready(ui);
  open(ui); press(ui, 'ArrowUp');
  assert.equal(ui.$('#function-command-9').getAttribute('aria-selected'), 'true');
  press(ui, 'ArrowDown'); assert.equal(ui.$('#function-command-1').getAttribute('aria-selected'), 'true');
  let clicks = 0; ui.$('[data-view="chart"]').addEventListener('click', () => clicks++);
  press(ui, 'Enter'); await waitFor(() => !ui.$('#function-commands').open);
  assert.equal(clicks, 1); assert.equal(press(ui, 'Enter', { repeat: true }), true); assert.equal(clicks, 1);
  ui.window.document.dispatchEvent(new ui.window.KeyboardEvent('keyup', { key: 'Enter' }));
  ui.$('#app').setAttribute('aria-busy', 'true'); open(ui); input(ui, '7');
  assert.equal(ui.$('#function-command-7').getAttribute('aria-disabled'), 'true');
  enter(ui); assert.equal(ui.$('#function-commands').open, true); assert.match(ui.$('#function-command-status').textContent, /载入中/);
  ui.$('#app').setAttribute('aria-busy', 'false'); await waitFor(() => ui.$('#function-command-7').getAttribute('aria-disabled') === 'false');
  ui.$('#function-command-7').click(); await waitFor(() => !ui.$('#function-commands').open);
  assert.equal(ui.$('[data-category="marketIndices"]').getAttribute('aria-pressed'), 'true');
  open(ui); ui.$('#close-function-commands').focus(); press(ui, 'Enter');
  assert.equal(ui.$('#function-commands').open, false);
  assert.equal(press(ui, 'Enter', { repeat: true }), true);
  ui.window.document.dispatchEvent(new ui.window.KeyboardEvent('keyup', { key: 'Enter' }));
  assert.deepEqual(ui.errors, []);
});

test('fullscreen keeps the global window and native IME inside the fullscreen container, while commands still exit once', async t => {
  const ui = setup(t, fixture, null); await ready(ui);
  const document = ui.window.document; let current = ui.$('#chart-fullscreen-root'), finishExit, exits = 0;
  Object.defineProperty(document, 'fullscreenElement', { get: () => current });
  document.exitFullscreen = () => { exits++; return new Promise(resolve => { finishExit = () => {
    current = null; document.dispatchEvent(new ui.window.Event('fullscreenchange')); resolve();
  }; }); };
  document.dispatchEvent(new ui.window.Event('fullscreenchange'));
  const global = ui.$('#global-stock-search'), query = ui.$('#global-stock-search-input');
  ui.$('.chart-scroll').focus(); press(ui, 'g');
  assert.equal(document.activeElement, query); assert.equal(global.parentElement, current); assert.equal(exits, 0);
  input(ui, 'gp12', '#global-stock-search-input');
  query.dispatchEvent(new ui.window.CompositionEvent('compositionstart', { bubbles: true }));
  current = null; document.dispatchEvent(new ui.window.Event('fullscreenchange'));
  assert.equal(global.parentElement, ui.$('#chart-fullscreen-root'));
  input(ui, '股票', '#global-stock-search-input');
  query.dispatchEvent(new ui.window.CompositionEvent('compositionend', { bubbles: true }));
  assert.equal(global.parentElement, document.body); assert.equal(query.value, '股票'); assert.equal(document.activeElement, query);
  press(ui, 'Escape'); assert.equal(global.hidden, true); assert.equal(query.value, '');
  current = ui.$('#chart-fullscreen-root'); document.dispatchEvent(new ui.window.Event('fullscreenchange')); open(ui); input(ui, '7');
  assert.equal(ui.$('#function-commands').parentElement, current);
  press(ui, 'Enter'); press(ui, 'Enter', { repeat: true });
  assert.equal(exits, 1); finishExit(); await waitFor(() => !ui.$('#function-commands').open);
  assert.equal(ui.$('[data-category="marketIndices"]').getAttribute('aria-pressed'), 'true');
  document.dispatchEvent(new ui.window.KeyboardEvent('keyup', { key: 'Enter' }));
  current = ui.$('#chart-fullscreen-root'); document.dispatchEvent(new ui.window.Event('fullscreenchange')); open(ui); input(ui, '9'); press(ui, 'Enter');
  assert.equal(exits, 2); press(ui, 'Escape'); open(ui); finishExit(); await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(ui.$('#function-commands').open, true);
  assert.equal(ui.$('[data-category="marketIndices"]').getAttribute('aria-pressed'), 'true');
  press(ui, 'Escape'); assert.deepEqual(ui.errors, []);
});


test('slash switches from keyboard wizard controls to list search and remains native inside either query', async t => {
  const ui = setup(t, fixture, null); await ready(ui);
  input(ui, '股票', '#stock-search');
  ui.$('.chart-scroll').focus(); press(ui, 'g');
  assert.equal(ui.$('#global-stock-search').getAttribute('aria-label'), '键盘精灵');
  assert.equal(press(ui, '/', {}, ui.$('#global-stock-search-input')), false);
  ui.$('#global-search-window-more').focus(); press(ui, 'n');
  assert.equal(ui.$('#global-stock-search-input').value, 'n');
  assert.equal(ui.window.document.activeElement, ui.$('#global-stock-search-input'));
  ui.$('#global-search-window-more').focus();
  assert.equal(press(ui, '/'), true); assert.equal(ui.$('#global-stock-search').hidden, true);
  assert.equal(ui.$('#stock-navigation').hidden, false);
  assert.equal(ui.window.document.activeElement, ui.$('#stock-search'));
  assert.equal(ui.$('#stock-search').value, '股票');
  assert.equal(press(ui, '/'), false);
  assert.deepEqual(ui.errors, []);
});

test('slash reveals mobile list search without changing its filters and letters still open the independent wizard', async t => {
  const ui = setup(t, fixture, null); await ready(ui);
  input(ui, '股票', '#stock-search');
  ui.$('[data-market="sz"]').click();
  ui.window.innerWidth = 390; ui.window.dispatchEvent(new ui.window.Event('resize'));
  ui.$('#toggle-right-sidebar').click();
  ui.$('[data-close-sidebar="right"]').focus();
  assert.equal(press(ui, '/'), true);
  assert.equal(ui.$('#stock-navigation').hidden, false); assert.equal(ui.$('#chart-tools').hidden, true);
  assert.equal(ui.$('#stock-navigation').getAttribute('aria-modal'), 'true');
  assert.equal(ui.window.document.activeElement, ui.$('#stock-search'));
  assert.equal(ui.$('#stock-search').value, '股票');
  assert.equal(ui.$('[data-market="sz"]').getAttribute('aria-pressed'), 'true');
  assert.equal(press(ui, '/', { repeat: true }, ui.$('#stock-favorites-tab')), true);
  assert.equal(ui.$('#stock-navigation').hidden, false);
  ui.$('#stock-favorites-tab').focus(); press(ui, 'M', { shiftKey: true });
  assert.equal(ui.$('#global-stock-search').hidden, false); assert.equal(ui.$('#global-stock-search-input').value, 'M');
  assert.equal(ui.$('#stock-navigation').hidden, true);
  press(ui, 'Escape');
  assert.equal(ui.$('#stock-navigation').hidden, false); assert.equal(ui.$('#stock-search').value, '股票');
  assert.deepEqual(ui.errors, []);
});

test('slash exits other fullscreen panels once before opening list search and a rejected exit leaves focus unchanged', async t => {
  const ui = setup(t, fixture, null); await ready(ui);
  const document = ui.window.document; let current = ui.$('.comparison-panel'), finish, exits = 0;
  Object.defineProperty(document, 'fullscreenElement', { get: () => current });
  document.exitFullscreen = () => { exits++; return new Promise(resolve => { finish = () => {
    current = null; document.dispatchEvent(new ui.window.Event('fullscreenchange')); resolve();
  }; }); };
  ui.$('#toggle-left-sidebar').click(); // The button also waits for a fullscreen exit.
  finish(); await new Promise(resolve => setTimeout(resolve, 0)); exits = 0;
  current = ui.$('.comparison-panel'); ui.$('.chart-scroll').focus();
  assert.equal(press(ui, '/'), true); press(ui, '/', { repeat: true });
  assert.equal(exits, 1); assert.equal(ui.$('#stock-navigation').hidden, true);
  finish(); await waitFor(() => document.activeElement === ui.$('#stock-search'));
  assert.equal(ui.$('#stock-navigation').hidden, false); assert.equal(ui.$('#global-stock-search').hidden, true);
  current = ui.$('.comparison-panel'); ui.$('.chart-scroll').focus();
  document.exitFullscreen = () => Promise.reject(new Error('fullscreen denied'));
  press(ui, '/'); await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(document.activeElement, ui.$('.chart-scroll'));
  assert.deepEqual(ui.errors, []);
});
