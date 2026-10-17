const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, jsonResponse, savedPreferences } = require('./ui-fixture.cjs');

const ready = ui => waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false' && !ui.$('#import-watchlist').disabled);
const codes = ui => [...ui.window.document.querySelectorAll('.stock-nav')].map(button => button.dataset.key);
const fixture = req => req.route === '/api/groups' ? jsonResponse({ groups: {
  industry: [{ id: 'industry:one', name: '测试行业', codes: ['000002'] }], concept: [], board: [], style: []
}, watchlist: [], meta: {} }) : allTimeframesFixture(req);
const storage = { 'kline30.favorites.v1': '["000001"]' };

test('two navigation tabs separate controls and restore the other category and group while sharing search and market filters', async t => {
  const ui = setup(t, fixture, null, storage), { $, window } = ui; await ready(ui);
  assert.equal(window.document.querySelectorAll('.stock-navigation-tabs [role="tab"]').length, 2);
  assert.equal($('#stock-other-tab').getAttribute('aria-selected'), 'true');
  assert.equal($('#stock-favorites-panel').hidden, true);
  assert.equal($('#stock-other-panel').hidden, false);
  const quotes = () => ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
  const before = quotes();
  $('[data-category="industry"]').click();
  $('#stock-group').value = 'industry:one'; $('#stock-group').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('#group-search').value = '测试'; $('#group-search').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('[data-market="sz"]').click();
  assert.deepEqual(codes(ui), ['000002']);
  $('#stock-favorites-tab').click();
  assert.equal($('#stock-favorites-tab').getAttribute('aria-selected'), 'true');
  assert.equal($('#stock-favorites-panel').hidden, false);
  assert.equal($('#stock-other-panel').hidden, true);
  assert.equal($('#group-panel').parentElement, $('#stock-favorites-panel'));
  assert.deepEqual(codes(ui), ['000001']);
  assert.equal($('#favorite-group').options.length, 9);
  $('#stock-other-tab').click();
  assert.equal($('[data-category="industry"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('#stock-group').value, 'industry:one');
  assert.equal($('#group-search').value, '测试');
  assert.equal($('[data-market="sz"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('#group-panel').parentElement, $('#stock-other-panel'));
  assert.deepEqual(codes(ui), ['000002']);
  $('#stock-search').value = '股票甲'; $('#stock-search').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('#stock-favorites-tab').click(); $('#stock-other-tab').click();
  assert.equal($('#stock-search').value, '股票甲');
  assert.deepEqual(codes(ui), ['000001']);
  assert.equal(quotes(), before);
  assert.deepEqual(ui.errors, []);
});

test('tab keyboard navigation changes the list and keeps focus; reload and schemes preserve the remembered category', async t => {
  const ui = setup(t, fixture, null, storage), { $, window } = ui; await ready(ui);
  $('[data-category="industry"]').click();
  $('#stock-group').value = 'industry:one'; $('#stock-group').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('#stock-other-tab').focus();
  $('#stock-other-tab').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, $('#stock-favorites-tab'));
  assert.equal($('#stock-favorites-tab').tabIndex, 0);
  assert.equal($('#stock-other-tab').tabIndex, -1);
  assert.deepEqual(codes(ui), ['000001']);
  const restored = setup(t, fixture, null, savedPreferences(ui)); await ready(restored);
  assert.equal(restored.$('#stock-favorites-tab').getAttribute('aria-selected'), 'true');
  restored.$('#stock-other-tab').click();
  assert.equal(restored.$('[data-category="industry"]').getAttribute('aria-pressed'), 'true');
  assert.equal(restored.$('#stock-group').value, 'industry:one');
  $('.scheme-name').value = '两个导航页签'; $('.scheme-save').click();
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0].settings.filters.otherCategory, 'industry');
  $('#stock-favorites-tab').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, $('#stock-other-tab'));
  assert.deepEqual(codes(ui), ['000002']);
  $('[data-category="all"]').click();
  $('.scheme-restore').click(); await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复'));
  assert.equal($('#stock-favorites-tab').getAttribute('aria-selected'), 'true');
  $('#stock-other-tab').click();
  assert.equal($('[data-category="industry"]').getAttribute('aria-pressed'), 'true');
  $('#clear-list-filters').click();
  assert.equal($('#stock-other-tab').getAttribute('aria-selected'), 'true');
  assert.equal($('[data-category="all"]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(codes(ui), ['000001', '000002']);
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});
