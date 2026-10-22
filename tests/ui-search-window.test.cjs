const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, savedPreferences, jsonResponse, stocks } = require('./ui-fixture.cjs');

const storageKey = 'kline30.search-window.v1';
const ready = ui => waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false');
const saved = ui => JSON.parse(ui.window.localStorage.getItem(storageKey));
const point = ui => ({ x: parseFloat(ui.$('#stock-navigation').style.left), y: parseFloat(ui.$('#stock-navigation').style.top) });
function change(ui, selector, value) {
  const node = ui.$(selector); node.value = value; node.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
}
function create(t, storage = {}, intercept) {
  const ui = setup(t, req => intercept?.(req) ?? allTimeframesFixture(req), null, storage);
  ui.$('#stock-navigation').getBoundingClientRect = () => ({ left: 12, top: 12, width: 400, height: 680, right: 412, bottom: 692 });
  ui.window.dispatchEvent(new ui.window.Event('resize'));
  return ui;
}
function pointer(ui, target, type, x, y, extra = {}) {
  const event = new ui.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 });
  Object.defineProperties(event, { pointerId: { value: extra.id ?? 1 }, isPrimary: { value: extra.primary ?? true } });
  target.dispatchEvent(event);
  return event;
}
function drag(ui, x, y) {
  pointer(ui, ui.$('.stock-window-heading'), 'pointerdown', 30, 30);
  pointer(ui, ui.window, 'pointermove', 30 + x, 30 + y);
  pointer(ui, ui.window, 'pointerup', 30 + x, 30 + y);
}

test('fixed and floating modes, position presets and custom drags persist independently of search and sidebar visibility', async t => {
  const ui = create(t); await ready(ui);
  assert.equal(ui.$('#stock-navigation').dataset.windowMode, 'fixed');
  assert.equal(ui.$('#stock-window-position-label').hidden, true);
  change(ui, '#stock-window-mode', 'floating');
  assert.equal(ui.$('#stock-navigation').classList.contains('stock-window-floating'), true);
  assert.deepEqual(point(ui), { x: 12, y: 12 });
  change(ui, '#stock-window-position', 'right'); assert.deepEqual(point(ui), { x: 1028, y: 12 });
  change(ui, '#stock-window-position', 'center'); assert.deepEqual(point(ui), { x: 520, y: 44 });
  change(ui, '#stock-window-position', 'left');
  ui.$('#stock-search').value = 'gp'; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input'));
  ui.$('#stock-search').focus(); drag(ui, 180, 100);
  assert.deepEqual(point(ui), { x: 192, y: 76 }); assert.equal(saved(ui).anchor, 'custom');
  assert.equal(ui.window.document.activeElement, ui.$('#stock-search')); assert.equal(ui.$('#stock-search').value, 'gp');
  ui.$('[data-close-sidebar="left"]').click(); ui.$('#toggle-left-sidebar').click();
  assert.deepEqual(point(ui), { x: 192, y: 76 });
  const restored = create(t, savedPreferences(ui)); await ready(restored);
  assert.deepEqual(point(restored), { x: 192, y: 76 });
  change(restored, '#stock-window-mode', 'fixed');
  assert.equal(restored.$('#stock-navigation').style.left, ''); assert.equal(restored.$('#stock-navigation').style.top, '');
  change(restored, '#stock-window-mode', 'floating'); assert.deepEqual(point(restored), { x: 192, y: 76 });
  restored.$('#stock-window-reset').click(); assert.deepEqual(point(restored), { x: 12, y: 12 });
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('locking prevents pointer and keyboard movement and restores the locked custom position on refresh', async t => {
  const ui = create(t); await ready(ui);
  change(ui, '#stock-window-mode', 'floating'); drag(ui, 100, 80);
  ui.$('#stock-window-lock').click(); const initial = point(ui);
  drag(ui, 200, 200); assert.deepEqual(point(ui), initial);
  assert.equal(ui.$('#stock-window-drag').disabled, true); assert.equal(saved(ui).locked, true);
  const restored = create(t, savedPreferences(ui)); await ready(restored);
  assert.equal(restored.$('#stock-window-lock').getAttribute('aria-pressed'), 'true'); assert.deepEqual(point(restored), initial);
  restored.$('#stock-window-lock').click(); drag(restored, 40, 30);
  assert.deepEqual(point(restored), { x: initial.x + 40, y: 76 });
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('drags clamp to the viewport, resizing keeps the window reachable and mobile retains modal close behavior', async t => {
  const ui = create(t); await ready(ui);
  change(ui, '#stock-window-mode', 'floating'); drag(ui, 10000, 10000);
  assert.deepEqual(point(ui), { x: 1028, y: 76 });
  ui.window.innerWidth = 390; ui.window.innerHeight = 600; ui.window.dispatchEvent(new ui.window.Event('resize'));
  assert.deepEqual(point(ui), { x: 12, y: 12 });
  ui.$('#toggle-left-sidebar').click();
  assert.equal(ui.$('#stock-navigation').getAttribute('aria-modal'), 'true');
  assert.equal(ui.$('.workspace-content').inert, true); assert.equal(ui.$('#sidebar-backdrop').hidden, false);
  ui.$('#sidebar-backdrop').click(); assert.equal(ui.$('#stock-navigation').hidden, true);
  ui.window.innerWidth = 1440; ui.window.innerHeight = 768; ui.window.dispatchEvent(new ui.window.Event('resize'));
  assert.deepEqual(point(ui), { x: 1028, y: 76 });
  drag(ui, -10000, -10000); assert.deepEqual(point(ui), { x: 12, y: 12 });
  assert.deepEqual(ui.errors, []);
});

test('cancelled drags restore the original position and pointer identity, controls and fixed mode cannot accidentally move it', async t => {
  const ui = create(t); await ready(ui);
  drag(ui, 100, 100); assert.equal(ui.$('#stock-navigation').style.left, '');
  change(ui, '#stock-window-mode', 'floating');
  pointer(ui, ui.$('.stock-window-heading'), 'pointerdown', 30, 30);
  pointer(ui, ui.window, 'pointermove', 200, 100, { id: 2 }); assert.deepEqual(point(ui), { x: 12, y: 12 });
  pointer(ui, ui.window, 'pointermove', 200, 100); assert.deepEqual(point(ui), { x: 182, y: 76 });
  pointer(ui, ui.window, 'pointercancel', 200, 100); assert.deepEqual(point(ui), { x: 12, y: 12 });
  assert.equal(saved(ui).anchor, 'left');
  pointer(ui, ui.$('.stock-window-heading'), 'pointerdown', 30, 30);
  pointer(ui, ui.window, 'pointermove', 200, 100);
  ui.$('#stock-search').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.deepEqual(point(ui), { x: 12, y: 12 }); assert.equal(ui.$('#stock-navigation').hidden, false);
  pointer(ui, ui.$('[data-close-sidebar="left"]'), 'pointerdown', 30, 30);
  pointer(ui, ui.window, 'pointermove', 200, 100); pointer(ui, ui.window, 'pointerup', 200, 100);
  assert.deepEqual(point(ui), { x: 12, y: 12 });
  pointer(ui, ui.$('.stock-window-heading'), 'pointerdown', 30, 30);
  pointer(ui, ui.window, 'pointermove', 200, 100);
  change(ui, '#stock-window-mode', 'fixed');
  assert.equal(ui.$('#stock-navigation').dataset.windowMode, 'fixed');
  change(ui, '#stock-window-mode', 'floating'); assert.deepEqual(point(ui), { x: 12, y: 12 });
  pointer(ui, ui.$('.stock-window-heading'), 'pointerdown', 30, 30);
  pointer(ui, ui.window, 'pointermove', 200, 100); ui.window.dispatchEvent(new ui.window.Event('blur'));
  assert.deepEqual(point(ui), { x: 12, y: 12 }); assert.deepEqual(ui.errors, []);
});

test('keyboard movement stays inside the viewport and storage failure or corrupt saved positions do not break navigation', async t => {
  const ui = create(t, { [storageKey]: JSON.stringify({ version: 1, mode: 'floating', anchor: 'custom', locked: false, point: { x: -10, y: 'bad' } }) });
  await ready(ui); assert.equal(ui.$('#stock-window-mode').value, 'fixed');
  Object.defineProperty(ui.window.Storage.prototype, 'setItem', { configurable: true, value() { throw new Error('storage unavailable'); } });
  change(ui, '#stock-window-mode', 'floating');
  const press = (key, options = {}) => ui.$('#stock-window-drag').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  press('ArrowRight'); press('ArrowDown', { shiftKey: true }); assert.deepEqual(point(ui), { x: 22, y: 62 });
  press('ArrowRight', { ctrlKey: true }); assert.deepEqual(point(ui), { x: 22, y: 62 });
  press('Home'); assert.deepEqual(point(ui), { x: 12, y: 12 });
  drag(ui, 40, 30); assert.deepEqual(point(ui), { x: 52, y: 42 });
  assert.deepEqual(ui.errors, []);
});

const floatingStorage = { [storageKey]: JSON.stringify({ version: 1, mode: 'floating', anchor: 'left', locked: false, point: null }) };
const escape = (ui, target) => target.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));

test('mode changes move the same settings and filters, preserve listeners and restore focus without fetching data', async t => {
  const ui = create(t); await ready(ui);
  const selectors = ['#stock-window-mode', '#stock-window-position', '#stock-window-lock', '#stock-search', '#stock-group', '#favorite-group', '#stock-other-tab', '#comparison-sort'];
  const nodes = selectors.map(selector => ui.$(selector)), requests = ui.requests.length;
  ui.$('#stock-window-mode').focus(); change(ui, '#stock-window-mode', 'floating');
  assert.equal(ui.window.document.activeElement, ui.$('#stock-window-more'));
  assert.equal(ui.$('.stock-window-settings').parentElement, ui.$('#stock-window-menu'));
  assert.equal(ui.$('#stock-window-lock').parentElement, ui.$('.stock-window-actions'));
  assert.equal(ui.$('#stock-other-panel').parentElement, ui.$('.stock-window-filters'));
  assert.equal(ui.$('#stock-window-menu').hidden, true);
  ui.$('#stock-window-more').click(); ui.$('#stock-window-mode').focus();
  change(ui, '#stock-window-mode', 'fixed');
  assert.equal(ui.window.document.activeElement, nodes[0]);
  assert.equal(ui.$('.stock-window-settings').parentElement, ui.$('#stock-window-settings-home'));
  assert.equal(ui.$('#stock-window-lock').parentElement, ui.$('.stock-window-settings'));
  assert.equal(ui.$('#stock-other-panel').parentElement, ui.$('#stock-navigation'));
  assert.equal(ui.$('#stock-window-more').hidden, true);
  change(ui, '#stock-window-mode', 'floating');
  selectors.forEach((selector, i) => {
    assert.equal(ui.$(selector), nodes[i]);
    assert.equal(ui.window.document.querySelectorAll(selector).length, 1);
  });
  ui.$('#stock-window-lock').click(); assert.equal(saved(ui).locked, true);
  assert.equal(ui.requests.length, requests); assert.deepEqual(ui.errors, []);
});

test('settings toggle, outside pointer and Escape restore focus; another Escape collapses the window', async t => {
  const ui = create(t, floatingStorage); await ready(ui);
  const more = ui.$('#stock-window-more'), menu = ui.$('#stock-window-menu');
  assert.equal(menu.hidden, true); assert.equal(more.getAttribute('aria-expanded'), 'false');
  more.click(); assert.equal(menu.hidden, false); assert.equal(more.getAttribute('aria-expanded'), 'true');
  more.click(); assert.equal(menu.hidden, true);
  more.click(); pointer(ui, ui.$('#stock-window-mode'), 'pointerdown', 30, 30); assert.equal(menu.hidden, false);
  pointer(ui, ui.$('#stock-search'), 'pointerdown', 30, 30); assert.equal(menu.hidden, true);
  ui.$('#stock-search').value = '股票'; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input'));
  more.click(); ui.$('#stock-window-position').focus();
  escape(ui, ui.$('#stock-window-position'));
  assert.equal(menu.hidden, true); assert.equal(ui.$('#stock-navigation').hidden, false);
  assert.equal(ui.window.document.activeElement, more); assert.equal(ui.$('#stock-search').value, '股票');
  escape(ui, more); assert.equal(ui.$('#stock-navigation').hidden, true);
  assert.equal(ui.window.document.activeElement, ui.$('#toggle-left-sidebar'));
  ui.$('#toggle-left-sidebar').click(); assert.equal(menu.hidden, true);
  ui.window.innerWidth = 390; ui.window.dispatchEvent(new ui.window.Event('resize'));
  ui.$('#toggle-left-sidebar').click(); more.click(); ui.$('#stock-window-mode').focus();
  escape(ui, ui.$('#stock-window-mode'));
  assert.equal(ui.$('#stock-navigation').hidden, false); assert.equal(ui.$('#sidebar-backdrop').hidden, false);
  assert.equal(ui.window.document.activeElement, more);
  escape(ui, more); assert.equal(ui.$('#stock-navigation').hidden, true); assert.equal(ui.$('#sidebar-backdrop').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('header SVG controls and settings never initiate a drag', async t => {
  const ui = create(t, floatingStorage); await ready(ui);
  for (const selector of ['#stock-window-more svg path', '#stock-window-lock svg rect', '[data-close-sidebar="left"] svg path', '#stock-window-mode', '#stock-window-position', '#stock-window-reset']) {
    pointer(ui, ui.$(selector), 'pointerdown', 30, 30);
    pointer(ui, ui.window, 'pointermove', 200, 200); pointer(ui, ui.window, 'pointerup', 200, 200);
    assert.equal(ui.$('#stock-navigation').classList.contains('stock-window-dragging'), false, selector);
    assert.deepEqual(point(ui), { x: 12, y: 12 }, selector);
  }
  ui.$('#stock-window-more').click();
  drag(ui, 100, 30); assert.deepEqual(point(ui), { x: 112, y: 42 }); assert.equal(ui.$('#stock-window-menu').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('old 360px-window settings clamp to the new size on 390px and 320px screens and retain their saved origin', async t => {
  const state = { version: 1, mode: 'floating', anchor: 'custom', locked: true, point: { x: 1068, y: 256 } };
  const ui = create(t, { [storageKey]: JSON.stringify(state) }); await ready(ui);
  assert.deepEqual(point(ui), { x: 1028, y: 76 });
  assert.deepEqual(saved(ui), state);
  for (const width of [390, 320]) {
    ui.window.innerWidth = width; ui.window.innerHeight = 568; ui.window.dispatchEvent(new ui.window.Event('resize'));
    assert.deepEqual(point(ui), { x: 12, y: 12 }); assert.equal(ui.$('#stock-window-lock').getAttribute('aria-pressed'), 'true');
  }
  ui.window.innerWidth = 1440; ui.window.innerHeight = 768; ui.window.dispatchEvent(new ui.window.Event('resize'));
  assert.deepEqual(point(ui), { x: 1028, y: 76 }); assert.deepEqual(saved(ui), state);
  assert.deepEqual(ui.errors, []);
});

test('floating price and return columns keep quote, missing-value and original index semantics', async t => {
  const ui = create(t, { ...floatingStorage, 'kline30.favorites.v1': JSON.stringify(stocks.map(stock => stock.key)) }, req => {
    if (req.route === '/api/board-indices') return jsonResponse({ indices: [
      { id: 'sh:000001', code: '000001.SH', name: '上证指数', exchange: 'sh', category: '主要指数' },
      { id: 'index-industry-equal-X1', name: '行业 · 等权', category: '行业', synthetic: true,
        calculationMethod: 'equal', industryLevel: '行业', memberTotal: 3, code: null, exchange: null }
    ], meta: {} });
    if (req.route === '/api/quotes/query') return jsonResponse({ rows: req.body.codes.map(({ key }) => ({ key,
      latest: key === '000001' ? 21.5 : null, changePct: key === '000001' ? -1.2 : null,
      missing: key === '000001' ? {} : { latest: '缺少报价行情', changePct: '缺少前收盘' } })) });
  });
  await ready(ui);
  assert.equal(ui.$('#stock-window-price-caption').textContent, '最新收盘');
  assert.equal(ui.$('.list-caption > span:last-child').textContent, '年内涨跌');
  assert.equal(ui.$('.stock-nav[data-key="000002"] .nav-price').textContent, '点击加载');
  ui.$('[data-view="quotes"]').click();
  await waitFor(() => ui.$('#stock-quotes').getAttribute('aria-busy') === 'false');
  assert.equal(ui.$('#stock-window-price-caption').textContent, '最新报价');
  assert.equal(ui.$('.list-caption > span:last-child').textContent, '报价涨跌');
  assert.equal(ui.$('.stock-nav[data-key="000001"] .nav-price').textContent, '21.50');
  assert.equal(ui.$('.stock-nav[data-key="000001"] .nav-change').textContent, '-1.20%');
  assert.equal(ui.$('.stock-nav[data-key="000001"] .nav-change').classList.contains('down'), true);
  assert.equal(ui.$('.stock-nav[data-key="000002"] .nav-price').textContent, '—');
  assert.equal(ui.$('.stock-nav[data-key="000002"] .nav-price').title, '缺少报价行情');
  assert.equal(ui.$('.stock-nav[data-key="000002"] .nav-change').title, '缺少前收盘');
  ui.$('[data-view="chart"]').click(); ui.$('[data-category="marketIndices"]').click();
  await waitFor(() => ui.$('.market-index-row'));
  assert.equal(ui.$('#stock-window-price-caption').textContent, '最新点位');
  assert.equal(ui.$('.list-caption > span:last-child').textContent, '年内涨跌');
  ui.$('[data-category="industryIndices"]').click(); change(ui, '#industry-index-type', 'equal');
  assert.equal(ui.$('#stock-window-price-caption').textContent, '最新点位');
  assert.equal(ui.$('.list-caption > span:last-child').textContent, '基期累计');
  assert.match(ui.$('.industry-index-row .nav-code').textContent, /行业 · 3只/);
  assert.deepEqual(ui.errors, []);
});

test('floating comparison return header follows the existing ranking metric', async t => {
  const ui = create(t, floatingStorage, req => req.route === '/api/stock-comparison/query' ? jsonResponse({
    series: req.body.codes.map(key => ({ key, segments: [req.body.timeline.map((_, i) => [i, i])], count: req.body.timeline.length,
      missing: 0, lastAt: req.body.timeline.at(-1), lastPct: req.body.timeline.length - 1, meta: {} })), issues: []
  }) : undefined);
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  ui.window.HTMLCanvasElement.prototype.getContext = () => drawing;
  await ready(ui); ui.$('[data-view="comparison"]').click();
  await waitFor(() => ui.$('#stock-comparison').dataset.participating === '2');
  assert.match(ui.$('.list-caption > span:last-child').textContent, /窗口涨幅/);
  assert.match(ui.$('.stock-nav .nav-change').textContent, /%/);
  ui.$('[data-sort-range="recent3"]').click();
  await waitFor(() => /最近3日/.test(ui.$('.list-caption > span:last-child').textContent));
  ui.$('[data-sort-order="asc"]').click();
  assert.match(ui.$('.list-caption > span:last-child').textContent, /最近3日 ↑/);
  ui.$('[data-view="chart"]').click();
  assert.equal(ui.$('.list-caption > span:last-child').textContent, '年内涨跌');
  assert.deepEqual(ui.errors, []);
});

test('floating filters, favorite groups and keyboard stock confirmation preserve list search', async t => {
  const ui = create(t, floatingStorage, req => req.route === '/api/groups' ? jsonResponse({ groups: {
    industry: [{ id: 'industry:one', name: '测试行业', codes: ['000002'] }], concept: [], board: [], style: []
  }, watchlist: [], meta: {} }) : undefined);
  await ready(ui); await waitFor(() => !ui.$('#reload-groups').disabled);
  ui.$('[data-category="industry"]').click(); change(ui, '#stock-group', 'industry:one');
  assert.equal(ui.$('.stock-nav').dataset.key, '000002');
  ui.$('[data-favorite-key="000002"]').click(); ui.$('#stock-favorites-tab').click();
  assert.equal(ui.$('.stock-nav').dataset.key, '000002');
  change(ui, '#favorite-group', '1'); assert.equal(ui.$('.stock-nav'), null);
  change(ui, '#favorite-group', '0'); assert.equal(ui.$('.stock-nav').dataset.key, '000002');
  const search = ui.$('#stock-search'); search.value = 'gp'; search.dispatchEvent(new ui.window.Event('input')); search.focus();
  await waitFor(() => ui.window.document.querySelectorAll('.stock-nav').length === 1);
  search.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
  await waitFor(() => ui.$('.stock-nav[data-key="000002"]').getAttribute('aria-current') === 'true' && ui.$('#app').getAttribute('aria-busy') === 'false');
  assert.equal(search.value, 'gp'); assert.equal(ui.window.document.activeElement, search); assert.equal(ui.$('#stock-navigation').hidden, false);
  search.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(search.value, 'gp'); assert.equal(ui.$('#stock-navigation').hidden, true);
  ui.$('#toggle-left-sidebar').click();
  assert.equal(ui.$('#stock-favorites-tab').getAttribute('aria-selected'), 'true');
  assert.equal(ui.$('.stock-nav').dataset.key, '000002'); assert.equal(ui.$('#nav-page').textContent, '1 / 1');
  assert.deepEqual(ui.errors, []);
});


test('global and list windows have independent positions, locks, stacking and Escape menus', async t => {
  const ui = create(t); await ready(ui);
  ui.$('#global-stock-search').getBoundingClientRect = () => ({ width: 400, height: 680 });
  change(ui, '#stock-window-mode', 'floating'); drag(ui, 60, 20); ui.$('#stock-window-lock').click();
  const listPoint = point(ui), listState = saved(ui);
  ui.$('#toggle-global-search').click(); const global = ui.$('#global-stock-search');
  assert.equal(global.style.left, '520px'); assert.equal(global.style.top, '44px');
  change(ui, '#global-search-window-position', 'right'); ui.$('#global-search-window-lock').click();
  assert.equal(global.style.left, '1028px'); assert.deepEqual(point(ui), listPoint); assert.deepEqual(saved(ui), listState);
  const own = JSON.parse(ui.window.localStorage.getItem('kline30.global-search-window.v1'));
  assert.equal(own.locked, true); assert.equal(own.anchor, 'right');
  pointer(ui, ui.$('#stock-navigation'), 'pointerdown', 20, 20);
  assert.ok(Number(ui.$('#stock-navigation').style.zIndex) > Number(global.style.zIndex));
  pointer(ui, global, 'pointerdown', 20, 20);
  assert.ok(Number(global.style.zIndex) > Number(ui.$('#stock-navigation').style.zIndex));
  ui.$('#global-search-window-more').click(); ui.$('#global-search-window-position').focus();
  ui.$('#global-search-window-position').dispatchEvent(new ui.window.KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
  assert.equal(ui.window.document.activeElement, ui.$('#global-search-window-position'));
  escape(ui, ui.$('#global-search-window-position'));
  assert.equal(global.hidden, false); assert.equal(ui.$('#global-search-window-menu').hidden, true);
  assert.equal(ui.window.document.activeElement, ui.$('#global-search-window-more'));
  escape(ui, ui.$('#global-search-window-more')); assert.equal(global.hidden, true);
  assert.equal(ui.$('#stock-navigation').hidden, false); assert.deepEqual(saved(ui), listState);
  const restored = create(t, savedPreferences(ui)); await ready(restored);
  assert.equal(restored.$('#global-stock-search').hidden, true); restored.$('#global-stock-search').getBoundingClientRect = () => ({ width: 400, height: 680 });
  restored.$('#toggle-global-search').click();
  assert.equal(restored.$('#global-stock-search').style.left, '1028px'); assert.equal(restored.$('#global-search-window-lock').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(point(restored), listPoint);
  for (const width of [390, 320]) {
    restored.window.innerWidth = width; restored.window.innerHeight = 568; restored.window.dispatchEvent(new restored.window.Event('resize'));
    assert.equal(restored.$('#global-stock-search').style.left, '12px'); assert.equal(restored.$('#global-stock-search').style.top, '12px');
  }
  const ids = [...ui.window.document.querySelectorAll('[id]')].map(node => node.id);
  assert.equal(ids.length, new Set(ids).size); assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});
