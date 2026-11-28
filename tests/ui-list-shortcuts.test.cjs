const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, jsonResponse, savedPreferences, indicators } = require('./ui-fixture.cjs');

const fixture = req => req.route === '/api/groups' ? jsonResponse({ groups: {
  industry: [{ id: 'industry:one', name: '测试行业', codes: ['000002'] }], concept: [], board: [], style: []
}, watchlist: [], meta: {} }) : allTimeframesFixture(req);
const storage = { 'kline30.favorite-groups.v2': JSON.stringify({ version: 2, active: 0, initialized: true,
  groups: Array.from({ length: 9 }, (_, i) => ({ name: '自选' + (i + 1), codes: i === 0 ? ['000001'] : i === 1 || i === 8 ? ['000002'] : [] })) }) };
const ready = ui => waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false' && !ui.$('#import-watchlist').disabled);
const codes = ui => [...ui.window.document.querySelectorAll('.stock-nav')].map(button => button.dataset.key);
const category = ui => ui.$('[data-category][aria-pressed="true"]').dataset.category;
const quotes = ui => ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
function press(ui, key, options = {}, target = ui.window.document) {
  const event = new ui.window.KeyboardEvent('keydown', { key, altKey: true, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event); return event.defaultPrevented;
}

test('Alt L cycles every list category in both directions, wraps, and preserves main stock and saved group selections', async t => {
  const ui = setup(t, fixture, null, storage), { $, window } = ui; await ready(ui);
  $('[data-category="industry"]').click();
  $('#stock-group').value = 'industry:one'; $('#stock-group').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('[data-market="sz"]').click();
  $('.range-preset[data-days="5"]').click();
  const before = quotes(ui), viewport = $('.stock-view').getDateWindow();
  assert.equal(press(ui, 'L', { shiftKey: true }), true); assert.equal(category(ui), 'all');
  assert.equal(press(ui, 'l', { shiftKey: true }), true); assert.equal(category(ui), 'resonance');
  assert.equal(press(ui, 'l', { shiftKey: true }), true); assert.equal(category(ui), 'favorites');
  assert.deepEqual(codes(ui), ['000001']);
  for (const expected of ['resonance', 'all', 'industry', 'concept', 'board', 'style', 'marketIndices', 'industryIndices', 'conceptIndices', 'customIndices', 'favorites']) {
    assert.equal(press(ui, 'l', { code: 'KeyL' }), true); assert.equal(category(ui), expected);
    if (expected === 'industry') { assert.equal($('#stock-group').value, 'industry:one'); assert.deepEqual(codes(ui), ['000002']); }
  }
  assert.equal(press(ui, 'l', { repeat: true }), true); assert.equal(category(ui), 'favorites');
  assert.equal($('.stock-view').stockData.key, '000001'); assert.equal(quotes(ui), before);
  assert.deepEqual($('.stock-view').getDateWindow(), viewport);
  assert.equal($('[data-market="sz"]').getAttribute('aria-pressed'), 'true');
  assert.match($('#shortcut-help').textContent, /循环切换列表分类/);
  assert.equal($('.stock-navigation-tabs').getAttribute('aria-keyshortcuts'), 'Alt+L Alt+Shift+L');
  await waitFor(() => !$('#reload-industry-indices').disabled);
  if (ui.requests.some(request => request.route === '/api/bank-resonance')) await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(ui.errors, []);
});

test('Alt G selects favorite groups from another category, wraps nine groups and persists selection without loading another stock', async t => {
  const ui = setup(t, fixture, null, storage), { $ } = ui; await ready(ui);
  $('[data-category="industry"]').click();
  const before = quotes(ui);
  assert.equal(press(ui, 'g'), true); assert.equal(category(ui), 'favorites');
  assert.equal($('#favorite-group').value, '1'); assert.deepEqual(codes(ui), ['000002']);
  assert.equal(press(ui, 'g', { repeat: true }), true); assert.equal($('#favorite-group').value, '1');
  assert.equal(press(ui, 'G', { shiftKey: true }), true); assert.equal($('#favorite-group').value, '0');
  assert.equal(press(ui, 'G', { shiftKey: true }), true); assert.equal($('#favorite-group').value, '8');
  assert.equal(press(ui, 'g'), true); assert.equal($('#favorite-group').value, '0');
  assert.deepEqual(codes(ui), ['000001']);
  $('#stock-other-tab').click(); assert.equal(category(ui), 'industry');
  assert.equal(press(ui, 'g'), true);
  await waitFor(() => JSON.parse(ui.window.localStorage.getItem('kline30.page-preferences.v1')).filters.favoriteGroup === 1);
  const restored = setup(t, fixture, null, savedPreferences(ui)); await ready(restored);
  assert.equal(category(restored), 'favorites'); assert.equal(restored.$('#favorite-group').value, '1');
  assert.deepEqual(codes(restored), ['000002']);
  assert.equal($('.stock-view').stockData.key, '000001'); assert.equal(quotes(ui), before);
  assert.match($('#shortcut-help').textContent, /切换下一自选组/);
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('list shortcuts pause for editors, composition, dialogs, loading and disabled shortcuts while retaining existing Alt pane bindings', async t => {
  const ui = setup(t, fixture, null, storage), { $, window } = ui; await ready(ui);
  for (const key of ['l', 'g']) {
    for (const selector of ['#stock-search', '#favorite-group', '.list-price-threshold']) assert.equal(press(ui, key, {}, $(selector)), false);
    const editable = window.document.createElement('div'); editable.setAttribute('contenteditable', 'true'); window.document.body.append(editable);
    assert.equal(press(ui, key, {}, editable), false); editable.remove();
    for (const options of [{ ctrlKey: true }, { metaKey: true }, { isComposing: true }, { keyCode: 229 }]) assert.equal(press(ui, key, options), false);
    assert.equal(press(ui, 'Process', { code: key === 'l' ? 'KeyL' : 'KeyG', keyCode: 229 }), false);
    $('#shortcuts-enabled').checked = false; assert.equal(press(ui, key), false); $('#shortcuts-enabled').checked = true;
    $('#app').setAttribute('aria-busy', 'true'); assert.equal(press(ui, key), false); $('#app').setAttribute('aria-busy', 'false');
    $('#show-shortcuts').click(); assert.equal(press(ui, key), false); $('#close-shortcuts').click();
    $('#manage-favorites').click(); assert.equal(press(ui, key), false);
    await waitFor(() => !ui.$('[data-favorite-index-refresh]').disabled);
    $('[data-favorite-close]').click();
  }
  assert.equal(category(ui), 'all'); assert.equal($('#favorite-group').value, '0');
  const before = indicators.normalizeSettings(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')));
  assert.equal(press(ui, '3'), true);
  const after = JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  assert.equal(after.subPanes[2].visible, !before.subPanes[2].visible);
  assert.equal(press(ui, 's'), true); assert.equal(category(ui), 'all');
  assert.equal(press(ui, 'g', {}, $('#shortcuts-enabled')), true); assert.equal(category(ui), 'favorites');
  assert.deepEqual(ui.errors, []);
});

test('list shortcuts work in statistics and a mobile stock drawer while preserving search and market filters', async t => {
  const ui = setup(t, fixture, null, storage), { $, window } = ui; await ready(ui);
  $('[data-market="sz"]').click();
  $('#stock-search').value = '股票'; $('#stock-search').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('[data-view="statistics"]').click();
  assert.equal(press(ui, 'g'), true); assert.equal(category(ui), 'favorites');
  assert.equal($('#stock-search').value, '股票'); assert.equal($('[data-market="sz"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('#statistics-workspace').hidden, false);
  $('[data-view="chart"]').click();
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  $('#toggle-left-sidebar').click(); $('#stock-favorites-tab').focus();
  assert.equal(press(ui, 'l', {}, window.document.activeElement), true); assert.equal(category(ui), 'resonance');
  assert.equal(press(ui, 'l', {}, window.document.activeElement), true); assert.equal(category(ui), 'all');
  $('#stock-other-tab').focus();
  assert.equal(press(ui, 'g', {}, window.document.activeElement), true); assert.equal(category(ui), 'favorites');
  assert.equal($('#stock-navigation').getAttribute('aria-modal'), 'true');
  assert.equal($('#stock-search').value, '股票');
  if (ui.requests.some(request => request.route === '/api/bank-resonance')) await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(ui.errors, []);
});
