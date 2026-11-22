const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, jsonResponse, stocks, savedPreferences } = require('./ui-fixture.cjs');

const key = 'kline30.favorite-groups.v2';
const ready = ui => waitFor(() => ui.$('.stock-view') && ui.$('#app').getAttribute('aria-busy') === 'false');
const codes = ui => [...ui.window.document.querySelectorAll('.stock-nav')].map(button => button.dataset.key);
function change(ui, selector, value) {
  const input = ui.$(selector); input.value = String(value); input.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
}
function fill(ui, text) { ui.$('[data-favorite-batch-input]').value = text; }
function choose(ui, value) { change(ui, '#favorite-group', value); }
async function open(ui) {
  ui.$('#manage-favorites').click();
  await waitFor(() => !ui.$('[data-favorite-index-refresh]').disabled);
}

test('legacy favorites migrate to group one and group nine is independent, persistent and used by stars', async t => {
  const ui = setup(t, allTimeframesFixture, null, { 'kline30.favorites.v1': '["000002","000001"]' });
  const { $ } = ui; await ready(ui);
  assert.equal($('#favorite-group').options.length, 9);
  $('[data-category="favorites"]').click();
  assert.deepEqual(codes(ui), ['000002', '000001']);
  choose(ui, 8);
  assert.deepEqual(codes(ui), []);
  $('#toggle-global-search').click();
  $('#global-stock-search-input').value = '股票甲'; $('#global-stock-search-input').dispatchEvent(new ui.window.Event('input'));
  $('#global-stock-results [data-favorite-key="000001"]').click();
  $('#global-search-close').click();
  assert.deepEqual(codes(ui), ['000001']);
  assert.match($('#favorite-current').textContent, /自选9/);
  const saved = JSON.parse(ui.window.localStorage.getItem(key));
  assert.deepEqual(saved.groups[0].codes, ['000002', '000001']);
  assert.deepEqual(saved.groups[8].codes, ['000001']);
  const restored = setup(t, allTimeframesFixture, null, savedPreferences(ui)); await ready(restored);
  assert.equal(restored.$('#favorite-group').value, '8');
  assert.deepEqual(codes(restored), ['000001']);
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('an empty favorite group clears the chart and switching back reloads the first list stock', async t => {
  const ui = setup(t, allTimeframesFixture, null, { 'kline30.favorites.v1': '["000002","000001"]' });
  const { $, window } = ui; await ready(ui);
  $('[data-navigation-tab="favorites"]').click();
  choose(ui, 8);
  await waitFor(() => !$('.stock-view') && $('.empty-list-panel'));
  assert.match($('.empty-list-panel').textContent, /当前列表为空/);
  assert.equal($('.chart-svg'), null);
  assert.equal(window.document.querySelectorAll('.stock-nav').length, 0);
  choose(ui, 0);
  await waitFor(() => $('.stock-view') && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal($('.stock-view').stockData.key, '000002');
  assert.equal($('.stock-nav[data-key="000002"]').getAttribute('aria-current'), 'true');
  assert.deepEqual(ui.errors, []);
});

test('bulk names and codes preview without changes, deduplicate on add, and report unresolved entries without requests', async t => {
  const ui = setup(t, allTimeframesFixture, null), { $, window } = ui; await ready(ui);
  choose(ui, 8); await open(ui);
  const before = ui.requests.filter(req => /^\/api\/stocks(?:\/\d{6})?$/.test(req.route)).length;
  fill(ui, '000001.SZ，股票甲\n000002.SZ 股票乙\n999999 未知名称');
  $('[data-favorite-batch-preview]').click();
  assert.match($('[data-favorite-batch-result]').textContent, /可新增2只.*输入重复2项.*未匹配2项/);
  assert.deepEqual(JSON.parse(window.localStorage.getItem(key)).groups[8].codes, []);
  $('[data-favorite-batch-add]').click();
  assert.deepEqual(JSON.parse(window.localStorage.getItem(key)).groups[8].codes, ['000001', '000002']);
  assert.match($('[data-favorite-member-count]').textContent, /2只/);
  $('[data-favorite-batch-add]').click();
  assert.match($('[data-favorite-batch-result]').textContent, /新增0只.*组内已有2只/);
  assert.equal(ui.requests.filter(req => /^\/api\/stocks(?:\/\d{6})?$/.test(req.route)).length, before);
  assert.deepEqual(ui.errors, []);
});

test('manager renames, selects filtered members, copies and moves them, clears and undoes without changing other groups', async t => {
  const ui = setup(t, allTimeframesFixture, null), { $, window } = ui; await ready(ui);
  choose(ui, 8); await open(ui);
  $('[data-favorite-group-name]').value = '重点观察'; $('[data-favorite-rename]').click();
  assert.match($('#favorite-group').selectedOptions[0].textContent, /重点观察/);
  fill(ui, '000001.SZ 000002'); $('[data-favorite-batch-add]').click();
  $('[data-favorite-member-search]').value = '股票甲'; $('[data-favorite-member-search]').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('[data-favorite-select-all]').click(); change(ui, '[data-favorite-target]', 1); $('[data-favorite-copy]').click();
  let saved = JSON.parse(window.localStorage.getItem(key));
  assert.deepEqual(saved.groups[8].codes, ['000001', '000002']);
  assert.deepEqual(saved.groups[1].codes, ['000001']);
  $('[data-favorite-member-search]').value = ''; $('[data-favorite-member-search]').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('[data-favorite-select-all]').click(); $('[data-favorite-move]').click();
  saved = JSON.parse(window.localStorage.getItem(key));
  assert.deepEqual(saved.groups[8].codes, []);
  assert.deepEqual(saved.groups[1].codes, ['000001', '000002']);
  $('[data-favorite-undo]').click();
  saved = JSON.parse(window.localStorage.getItem(key));
  assert.deepEqual(saved.groups[8].codes, ['000001', '000002']);
  assert.deepEqual(saved.groups[1].codes, ['000001']);
  $('[data-favorite-clear]').click();
  assert.equal(window.document.querySelectorAll('[data-favorite-member]').length, 0);
  $('[data-favorite-undo]').click();
  assert.equal(window.document.querySelectorAll('[data-favorite-member]').length, 2);
  change(ui, '[data-favorite-manager-group]', 1);
  assert.equal($('#favorite-group').value, '1');
  assert.match($('#favorite-current').textContent, /自选2/);
  assert.deepEqual(ui.errors, []);
});

test('late group discovery imports only group one and respects explicit saved empty groups', async t => {
  let release;
  const ui = setup(t, req => req.route === '/api/groups' ? new Promise(resolve => { release = resolve; }) : allTimeframesFixture(req), null);
  await ready(ui); choose(ui, 8); await open(ui);
  fill(ui, '股票乙'); ui.$('[data-favorite-batch-add]').click();
  release(jsonResponse({ groups: { industry: [], concept: [], board: [], style: [] }, watchlist: ['000001'], meta: {} }));
  await waitFor(() => !ui.$('#import-watchlist').disabled);
  let saved = JSON.parse(ui.window.localStorage.getItem(key));
  assert.deepEqual(saved.groups[0].codes, ['000001']);
  assert.deepEqual(saved.groups[8].codes, ['000002']);
  assert.equal(ui.$('#favorite-group').value, '8');
  ui.$('[data-favorite-close]').click(); choose(ui, 0); ui.$('#manage-favorites').click();
  ui.$('[data-favorite-clear]').click();
  const restored = setup(t, req => req.route === '/api/groups'
    ? jsonResponse({ groups: { industry: [], concept: [], board: [], style: [] }, watchlist: ['000001'], meta: {} }) : allTimeframesFixture(req), null, savedPreferences(ui));
  await ready(restored); await waitFor(() => !restored.$('#import-watchlist').disabled);
  saved = JSON.parse(restored.window.localStorage.getItem(key));
  assert.deepEqual(saved.groups[0].codes, []);
  assert.deepEqual(saved.groups[8].codes, ['000002']);
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('research schemes restore the selected group while using its current membership', async t => {
  const ui = setup(t, allTimeframesFixture, null), { $, window } = ui; await ready(ui);
  choose(ui, 8); await open(ui); fill(ui, '股票甲'); $('[data-favorite-batch-add]').click(); $('[data-favorite-close]').click();
  $('[data-category="favorites"]').click(); $('.scheme-name').value = '第九组研究'; $('.scheme-save').click();
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0].settings.filters.favoriteGroup, 8);
  $('#manage-favorites').click(); fill(ui, '股票乙'); $('[data-favorite-batch-add]').click(); $('[data-favorite-close]').click();
  choose(ui, 0); assert.deepEqual(codes(ui), []);
  $('.scheme-restore').click(); await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复'));
  assert.equal($('#favorite-group').value, '8');
  assert.deepEqual(codes(ui), ['000001', '000002']);
  assert.deepEqual(ui.errors, []);
});

test('comparison and current-list statistics follow the selected favorite group and labels', async t => {
  const fixture = req => req.route === '/api/stock-comparison/query'
    ? jsonResponse({ series: req.body.codes.map(key => ({ key, segments: [req.body.timeline.map((_, i) => [i, i])], count: req.body.timeline.length, missing: 0, lastAt: req.body.timeline.at(-1), lastPct: 1, sampled: false, meta: {} })), issues: [] })
    : allTimeframesFixture(req);
  const ui = setup(t, fixture, null), { $, window } = ui; await ready(ui);
  window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => {} });
  await open(ui); fill(ui, '股票甲'); $('[data-favorite-batch-add]').click();
  change(ui, '[data-favorite-manager-group]', 8); fill(ui, '股票乙'); $('[data-favorite-batch-add]').click(); $('[data-favorite-close]').click();
  $('[data-category="favorites"]').click(); $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.drawn === '1' && $('[data-comparison-status]').textContent.includes('自选9'));
  let queries = ui.requests.filter(req => req.route === '/api/stock-comparison/query');
  assert.deepEqual(queries[0].body.codes, ['000002']);
  choose(ui, 0);
  await waitFor(() => ui.requests.filter(req => req.route === '/api/stock-comparison/query').at(-1)?.body.codes[0] === '000001');
  queries = ui.requests.filter(req => req.route === '/api/stock-comparison/query');
  assert.deepEqual(queries.at(-1).body.codes, ['000001']);
  $('[data-view="statistics"]').click(); change(ui, '#stats-scope', 'list');
  await waitFor(() => ui.requests.some(req => req.route === '/api/market-stats/query' && req.body.codes?.[0] === '000001'));
  assert.deepEqual(ui.requests.filter(req => req.route === '/api/market-stats/query').at(-1).body.codes, ['000001']);
  assert.match($('#stats-scope-note').textContent, /自选1/);
  choose(ui, 8);
  await waitFor(() => ui.requests.filter(req => req.route === '/api/market-stats/query').at(-1)?.body.codes?.[0] === '000002');
  assert.match($('#stats-scope-note').textContent, /自选9/);
  assert.deepEqual(ui.errors, []);
});

test('ambiguous names stay unresolved and user text is rendered safely in batch results', async t => {
  const duplicate = { ...stocks[1], name: stocks[0].name };
  const ui = setup(t, req => req.route === '/api/stocks' ? jsonResponse({ stocks: [stocks[0], duplicate], meta: {} }) : allTimeframesFixture(req), null);
  await ready(ui); await open(ui);
  fill(ui, '股票甲,<img src=x onerror=alert(1)>,000001.SZ'); ui.$('[data-favorite-batch-add]').click();
  const result = ui.$('[data-favorite-batch-result]');
  assert.match(result.textContent, /名称对应多个对象/);
  assert.equal(result.querySelector('img'), null);
  assert.deepEqual(JSON.parse(ui.window.localStorage.getItem(key)).groups[0].codes, ['000001']);
  assert.deepEqual(ui.errors, []);
});
