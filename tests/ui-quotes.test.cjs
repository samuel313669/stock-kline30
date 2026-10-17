const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, savedPreferences, stocks } = require('./ui-fixture.cjs');

const ready = ui => waitFor(() => ui.$('.stock-view') && ui.$('#app').getAttribute('aria-busy') === 'false');
const settled = ui => waitFor(() => !ui.$('#stock-quotes').hidden && ui.$('#stock-quotes').getAttribute('aria-busy') === 'false');
const key = (ui, key, options = {}, target = ui.window.document.body) => target.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
const fill = (ui, value) => { ui.$('#stock-search').value = value; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input', { bubbles: true })); };
const change = (ui, selector, value) => { const node = ui.$(selector); node.value = String(value); node.dispatchEvent(new ui.window.Event('change', { bubbles: true })); };
const rows = ui => [...ui.window.document.querySelectorAll('[data-quote-key]')].map(row => row.dataset.quoteKey);
const quoteRequests = ui => ui.requests.filter(req => req.route === '/api/quotes/query');
const fullRequests = ui => ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route));
const favorites = { 'kline30.favorites.v1': '["000002","000001"]' };
function response(codes) {
  return jsonResponse({ rows: codes.map(({ key }) => ({ key, latest: key === '000001' ? 20 : 10, changePct: 2, change: 1, previousClose: 19,
    open: 19, high: 21, low: 18, volume: 123456, amount: 2345678, asOf: '2026-10-16T15:00:00+08:00', source: 'daily', missing: {} })) });
}
const intercept = req => req.route === '/api/quotes/query' ? response(req.body.codes) : undefined;

test('F6 enters all current favorites, repeated F6 only focuses, selection avoids K lines and Esc restores filters', async t => {
  const ui = setup(t, intercept, null, favorites); await ready(ui);
  ui.$('[data-market="sh"]').click(); fill(ui, '股票甲');
  const before = fullRequests(ui).length;
  key(ui, 'F6'); await settled(ui);
  assert.deepEqual(rows(ui), ['000002', '000001']);
  assert.equal(ui.$('#stock-search').value, '');
  assert.equal(ui.$('[data-market="all"]').getAttribute('aria-pressed'), 'true');
  const count = quoteRequests(ui).length;
  key(ui, 'F6', { repeat: true });
  assert.equal(quoteRequests(ui).length, count);
  assert.equal(ui.window.document.activeElement.className, 'quotes-scroll');
  key(ui, 'ArrowDown');
  assert.equal(ui.$('[data-quote-key="000001"]').getAttribute('aria-selected'), 'true');
  assert.equal(ui.$('.stock-nav[data-key="000001"]').getAttribute('aria-current'), 'true');
  assert.equal(ui.$('.stock-nav[data-key="000001"] .nav-price').textContent, '20.00');
  assert.match(ui.$('.list-caption').textContent, /报价涨跌/);
  assert.match(ui.window.document.title, /股票甲.*股票列表.*自选/);
  assert.equal(fullRequests(ui).length, before);
  key(ui, 'Escape');
  assert.equal(ui.window.document.body.dataset.workspaceView, 'chart');
  assert.equal(ui.$('#stock-search').value, '股票甲');
  assert.equal(ui.$('[data-market="sh"]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(ui.errors, []);
});

test('F6 respects editors, modifiers, composition, dialogs and disabled shortcuts', async t => {
  const ui = setup(t, intercept, null, favorites); await ready(ui);
  for (const options of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { isComposing: true }, { keyCode: 229 }]) key(ui, 'F6', options);
  key(ui, 'F6', {}, ui.$('#stock-search'));
  key(ui, 'F6', {}, ui.$('#favorite-group'));
  ui.$('#shortcuts-enabled').checked = false; key(ui, 'F6');
  ui.$('#shortcuts-enabled').checked = true;
  ui.$('#shortcut-help').showModal(); key(ui, 'F6'); ui.$('#shortcut-help').close();
  assert.equal(quoteRequests(ui).length, 0);
  ui.$('[data-view="quotes"]').click(); await settled(ui);
});

test('group switch, global search, Ins, Enter and double click retain the list and use quote selection', async t => {
  const ui = setup(t, intercept, null, favorites); await ready(ui);
  key(ui, 'F6'); await settled(ui);
  change(ui, '[data-quote-group]', 8); await settled(ui);
  assert.deepEqual(rows(ui), []);
  fill(ui, '股票甲'); await settled(ui);
  assert.deepEqual(rows(ui), ['000001']);
  assert.equal(ui.$('[data-quote-membership]').textContent, '不在当前列表');
  key(ui, 'Insert'); await settled(ui);
  assert.equal(ui.$('[data-quote-membership]').textContent, '在当前列表');
  assert.deepEqual(JSON.parse(ui.window.localStorage.getItem('kline30.favorite-groups.v2')).groups[8].codes, ['000001']);
  fill(ui, '股票乙'); await settled(ui);
  const count = fullRequests(ui).length;
  ui.$('[data-quote-key="000002"]').click();
  assert.equal(fullRequests(ui).length, count);
  key(ui, 'Enter'); await waitFor(() => ui.$('.stock-view')?.stockData.key === '000002' && ui.$('#app').getAttribute('aria-busy') === 'false');
  assert.equal(ui.window.document.body.dataset.workspaceView, 'chart');
  assert.equal(ui.$('#stock-search').value, '');
  assert.equal(ui.$('#favorite-group').value, '8');
  assert.deepEqual([...ui.window.document.querySelectorAll('.stock-nav')].map(n => n.dataset.key), ['000001']);
  key(ui, 'F6'); await settled(ui);
  ui.$('[data-quote-key="000001"]').dispatchEvent(new ui.window.MouseEvent('dblclick', { bubbles: true }));
  await waitFor(() => ui.$('.stock-view')?.stockData.key === '000001' && ui.window.document.body.dataset.workspaceView === 'chart');
  assert.deepEqual(ui.errors, []);
});

test('refresh restores quote view, sorting and independent selection without a full stock request', async t => {
  const ui = setup(t, intercept, null, favorites); await ready(ui);
  key(ui, 'F6'); await settled(ui);
  ui.$('[data-quote-sort="latest"]').click(); ui.$('[data-quote-sort="latest"]').click();
  ui.$('[data-quote-key="000001"]').click();
  const restored = setup(t, intercept, null, savedPreferences(ui)); await settled(restored);
  assert.equal(fullRequests(restored).length, 0);
  assert.deepEqual(rows(restored), ['000001', '000002']);
  assert.equal(restored.$('[data-quote-key="000001"]').getAttribute('aria-selected'), 'true');
  restored.$('[data-quote-refresh]').click(); await settled(restored);
  assert.equal(quoteRequests(restored).at(-1).body.refresh, true);
  key(restored, 'Escape'); await ready(restored);
  assert.equal(restored.window.document.body.dataset.workspaceView, 'chart');
  assert.deepEqual(restored.errors, []);
});

test('quote restore suspends saved chart statistics and Enter loads only the chosen stock', async t => {
  const ui = setup(t, intercept, null, { ...favorites,
    'kline30.chart-statistics-markers.v1': JSON.stringify({ enabled: true, scope: 'list', lookback: 3, metric: 'record:3' }),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, view: 'quotes', stock: '000002', quotes: { selectedKey: '000001' }, filters: { category: 'favorites' } })
  });
  await settled(ui);
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').length, 0);
  assert.equal(fullRequests(ui).length, 0);
  key(ui, 'Enter'); await ready(ui);
  assert.deepEqual(fullRequests(ui).map(req => req.route), ['/api/stocks/000001']);
});

test('cancelled search and leave abort old requests, and delayed replies cannot replace a new list', async t => {
  let release;
  const ui = setup(t, req => {
    if (req.route !== '/api/quotes/query') return;
    if (req.body.codes.length === 1 && req.body.codes[0].key === '000001') return new Promise(resolve => { release = () => resolve(response(req.body.codes)); });
    return response(req.body.codes);
  }, null, favorites); await ready(ui);
  key(ui, 'F6'); await settled(ui);
  fill(ui, '股票甲'); await waitFor(() => release);
  const old = quoteRequests(ui).at(-1);
  fill(ui, '股票乙'); await settled(ui);
  assert.equal(old.signal.aborted, true);
  release(); await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(rows(ui), ['000002']);
  fill(ui, '股票甲'); await waitFor(() => !quoteRequests(ui).at(-1).signal.aborted);
  const leaving = quoteRequests(ui).at(-1);
  ui.$('[data-view="statistics"]').click();
  assert.equal(leaving.signal.aborted, true);
  release();
});

test('batches are 300, concurrency is two, and complete-list sorting is stable with nulls last', async t => {
  const universe = Array.from({ length: 605 }, (_, i) => ({ key: String(i + 1).padStart(6, '0'), code: String(i + 1).padStart(6, '0') + '.SZ', name: '股票' + i, exchange: 'sz' }));
  const releases = [];
  const ui = setup(t, req => {
    if (req.route === '/api/stocks') return jsonResponse({ stocks: universe, meta: {} });
    if (req.route === '/api/quotes/query') return new Promise(resolve => releases.push(() => resolve(jsonResponse({ rows: req.body.codes.map(({ key }) => ({ key, latest: Number(key) > 603 ? null : Math.floor(Number(key) / 2), missing: { latest: '缺少行情' } })) }))));
    if (/^\/api\/stocks\/\d{6}$/.test(req.route)) return jsonResponse({ ...universe[0], bars: [], meta: {} });
  }, null, { 'kline30.favorites.v1': JSON.stringify(universe.map(s => s.key)) }); await ready(ui);
  key(ui, 'F6'); await waitFor(() => releases.length === 2);
  assert.deepEqual(quoteRequests(ui).map(req => req.body.codes.length), [300, 300]);
  assert.equal(ui.$('[data-quote-sort="latest"]').disabled, true);
  releases[1](); await waitFor(() => releases.length === 3);
  releases[0](); releases[2](); await settled(ui);
  assert.deepEqual(quoteRequests(ui).map(req => req.body.codes.length), [300, 300, 5]);
  assert.equal(rows(ui).length, 100);
  ui.$('[data-quote-sort="latest"]').click(); ui.$('[data-quote-sort="latest"]').click();
  assert.deepEqual(rows(ui).slice(0, 3), ['000602', '000603', '000600']);
  for (let i = 0; i < 6; i++) ui.$('[data-quote-next]').click();
  assert.deepEqual(rows(ui).slice(-2), ['000604', '000605']);
  ui.$('[data-quote-order]').click();
  assert.equal(rows(ui)[0], '000001');
  assert.deepEqual(ui.errors, []);
});

test('mixed index favorites retain synthetic rows with reasons and never start synthesis on quote restore', async t => {
  const synthetic = 'index-industry-equal-X1';
  const ui = setup(t, req => {
    if (req.route === '/api/board-indices') return jsonResponse({ indices: [
      { id: 'sh:000001', code: '000001.SH', name: '上证指数', exchange: 'sh', category: '主要指数' },
      { id: synthetic, name: '行业等权', synthetic: true, calculationMethod: 'equal', category: '行业', industryLevel: '大类', memberTotal: 2 }
    ], meta: { industryBaselineDate: '2026-01-05', industryCalendar: ['2026-01-05', '2026-01-06'] } });
    if (req.route === '/api/quotes/query') return jsonResponse({ rows: req.body.codes.map(({ key }) => key === synthetic
      ? { key, latest: null, missing: { latest: '合成指数需在K线视图计算' } } : { key, latest: 20, missing: {} }) });
  }, null, {
    'kline30.favorite-groups.v2': JSON.stringify({ version: 2, active: 0, initialized: true,
      groups: Array.from({ length: 9 }, (_, i) => ({ name: '自选' + (i + 1), codes: i ? [] : [synthetic, 'index-sh-000001', '000001'] })) }),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, view: 'quotes', stock: '000001', filters: { category: 'favorites' } })
  });
  await settled(ui);
  assert.deepEqual(rows(ui), [synthetic, 'index-sh-000001', '000001']);
  assert.equal(ui.$(`[data-quote-key="${synthetic}"] [data-field="latest"]`).textContent, '—');
  assert.match(ui.$(`[data-quote-key="${synthetic}"] [data-field="latest"]`).title, /合成指数/);
  ui.$(`[data-quote-key="${synthetic}"]`).click();
  assert.match(ui.window.document.title, /行业等权.*股票列表/);
  ui.$('[data-category="industryIndices"]').click();
  change(ui, '#industry-index-type', 'equal'); await settled(ui);
  ui.$('#industry-baseline-date').value = '2026-01-06';
  ui.$('#apply-industry-baseline').click();
  ui.$('#reload-industry-indices').click();
  await waitFor(() => !ui.$('#reload-industry-indices').disabled);
  await settled(ui);
  assert.equal(fullRequests(ui).length, 0);
  assert.equal(ui.requests.filter(req => req.route.includes('/jobs') && !req.route.startsWith('/api/quotes/analysis/')).length, 0);
  assert.deepEqual(ui.errors, []);
});

test('F6 exits fullscreen once and Escape returns to the statistics source; native button Enter remains native', async t => {
  const ui = setup(t, intercept, null, favorites); await ready(ui);
  ui.$('[data-view="statistics"]').click();
  let exits = 0;
  Object.defineProperty(ui.window.document, 'fullscreenElement', { configurable: true, get: () => exits ? null : ui.$('#app') });
  ui.window.document.exitFullscreen = async () => { exits++; };
  key(ui, 'F6'); key(ui, 'F6', { repeat: true }); await settled(ui);
  assert.equal(exits, 1);
  const before = fullRequests(ui).length;
  key(ui, 'Enter', {}, ui.$('[data-quote-refresh]'));
  assert.equal(ui.window.document.body.dataset.workspaceView, 'quotes');
  assert.equal(fullRequests(ui).length, before);
  key(ui, 'Escape');
  assert.equal(ui.window.document.body.dataset.workspaceView, 'statistics');
  assert.deepEqual(ui.errors, []);
});
