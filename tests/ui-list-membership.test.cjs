const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, stocks, jsonResponse, allTimeframesFixture, savedPreferences } = require('./ui-fixture.cjs');

const catalog = [...stocks, { key: '600000', code: '600000.SH', exchange: 'sh', name: '浦发银行', searchKeys: ['pfyh'] }];
const groups = { industry: [
  { id: 'industry:a', name: '分类甲', section: '行业', codes: ['000001'] },
  { id: 'industry:b', name: '分类乙', section: '行业', codes: ['000002'] }
], concept: [], board: [], style: [] };
function fixture(req) {
  if (req.route === '/api/stocks') return jsonResponse({ stocks: catalog, meta: {} });
  if (req.route === '/api/groups') return jsonResponse({ groups, watchlist: [], meta: {} });
  if (/^\/api\/stocks\/\d{6}$/.test(req.route)) return allTimeframesFixture({ ...req, route: '/api/stocks/000001' }).json()
    .then(data => jsonResponse({ ...data, ...catalog.find(stock => stock.key === req.route.split('/')[3]) }));
  return allTimeframesFixture(req);
}
const ready = ui => waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false' && !ui.$('#stock-group').disabled);
function create(t, storage) {
  const ui = setup(t, fixture, null, storage);
  ui.window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => {} });
  return ui;
}
function change(ui, selector, value, event = 'change') {
  ui.$(selector).value = value; ui.$(selector).dispatchEvent(new ui.window.Event(event, { bubbles: true }));
}
function press(ui, options = {}, target = ui.$('.chart-scroll')) {
  const event = new ui.window.KeyboardEvent('keydown', { key: 'Insert', bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event); return event.defaultPrevented;
}
const membership = ui => ui.$('.stock-view [data-list-membership]').textContent;
const keys = ui => [...ui.window.document.querySelectorAll('.stock-nav')].map(node => node.dataset.key);
const group = (ui, id) => { ui.$('[data-category="industry"]').click(); change(ui, '#stock-group', 'industry:' + id); };

test('title follows the original list and Insert adds only to that list, persists and can be cleared', async t => {
  const ui = create(t); await ready(ui); group(ui, 'b');
  assert.equal(membership(ui), '不在当前列表');
  change(ui, '#stock-search', 'gpj', 'input'); assert.deepEqual(keys(ui), []);
  assert.equal(membership(ui), '不在当前列表');
  change(ui, '#stock-search', '', 'input'); assert.equal(press(ui), true);
  assert.deepEqual(keys(ui), ['000002', '000001']); assert.equal(membership(ui), '在当前列表');
  assert.equal(ui.$('#stock-group').value, 'industry:b');
  const reads = ui.requests.length; press(ui); press(ui, { repeat: true });
  assert.deepEqual(keys(ui), ['000002', '000001']); assert.equal(ui.requests.length, reads);
  group(ui, 'a'); assert.deepEqual(keys(ui), ['000001']);
  group(ui, 'b'); assert.deepEqual(keys(ui), ['000002', '000001']);
  const restored = create(t, savedPreferences(ui)); await ready(restored);
  assert.deepEqual(keys(restored), ['000002', '000001']); assert.equal(membership(restored), '在当前列表');
  restored.$('#clear-list-additions').click(); assert.deepEqual(keys(restored), ['000002']);
  assert.equal(membership(restored), '不在当前列表');
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('Insert adds to the active favorite group once and respects editors, modifiers, help and disabled shortcuts', async t => {
  const ui = create(t); await ready(ui); ui.$('[data-category="favorites"]').click(); change(ui, '#favorite-group', '8');
  for (const target of [ui.$('#stock-search'), ui.$('#group-search'), ui.$('#favorite-group')]) assert.equal(press(ui, {}, target), false);
  for (const options of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { isComposing: true }]) assert.equal(press(ui, options), false);
  ui.$('#shortcuts-enabled').checked = false; assert.equal(press(ui), false); ui.$('#shortcuts-enabled').checked = true;
  ui.$('#show-shortcuts').click(); assert.equal(press(ui), false); ui.$('#close-shortcuts').click();
  assert.deepEqual(keys(ui), []); assert.equal(press(ui), true); press(ui);
  const saved = JSON.parse(ui.window.localStorage.getItem('kline30.favorite-groups.v2'));
  assert.deepEqual(saved.groups[8].codes, ['000001']); assert.deepEqual(saved.groups[0].codes, []);
  assert.equal(membership(ui), '在当前列表'); assert.equal(ui.$('#clear-list-additions').hidden, true);
  change(ui, '#favorite-group', '0'); assert.equal(membership(ui), '不在当前列表');
  change(ui, '#favorite-group', '8'); ui.$('#favorite-current').click(); assert.equal(membership(ui), '不在当前列表');
  assert.deepEqual(ui.errors, []);
});

test('comparison Insert uses the highlighted stock while the chart anchor and market list remain independent', async t => {
  const ui = create(t); await ready(ui); group(ui, 'a');
  ui.$('[data-view="comparison"]').click();
  ui.$('#toggle-global-search').click(); change(ui, '#global-stock-search-input', 'pfyh', 'input'); ui.$('.global-stock-result[data-key="600000"]').click();
  await waitFor(() => ui.$('[data-comparison-name]').textContent === '浦发银行');
  assert.equal(ui.$('#stock-comparison [data-list-membership]').textContent, '不在当前列表');
  const anchor = ui.$('.stock-view'); assert.equal(press(ui, {}, ui.$('.comparison-focus')), true);
  assert.equal(ui.$('#stock-comparison [data-list-membership]').textContent, '在当前列表');
  assert.equal(ui.$('.stock-view'), anchor); assert.equal(anchor.stockData.key, '000001');
  change(ui, '#stock-search', '', 'input'); assert.ok(keys(ui).includes('600000'));
  ui.$('[data-market="sz"]').click(); assert.equal(ui.$('#stock-comparison [data-list-membership]').textContent, '不在当前列表');
  ui.$('[data-market="all"]').click(); assert.equal(ui.$('#stock-comparison [data-list-membership]').textContent, '在当前列表');
  assert.deepEqual(ui.errors, []);
});
