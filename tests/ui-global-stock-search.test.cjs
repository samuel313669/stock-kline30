const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, stocks, dates, year, jsonResponse, allTimeframesFixture, savedPreferences } = require('./ui-fixture.cjs');

const catalog = [...stocks,
  { key: '600000', code: '600000.SH', name: '浦发银行', exchange: 'sh', searchKeys: ['pufayinhang', 'pfyh'] },
  { key: '430001', code: '430001.BJ', name: '北方科技', exchange: 'bj', searchKeys: ['beifangkeji', 'bfkj'] }
];
const categories = { groups: Object.fromEntries(['industry', 'concept', 'board', 'style'].map(kind => [kind, [
  { id: kind + ':a', name: '分类甲', codes: ['000001'], searchKeys: ['flj'] },
  { id: kind + ':b', name: '分类乙', codes: ['000002'], searchKeys: ['fly'] }
]])), watchlist: [], meta: {} };

function comparisonResult(body, failKey) {
  return { series: body.codes.filter(key => key !== failKey).map(key => ({ key,
    segments: [body.timeline.map((_, i) => [i, i / 10])], count: body.timeline.length,
    missing: 0, lastAt: body.timeline.at(-1), lastPct: (body.timeline.length - 1) / 10, sampled: false, meta: {} })),
    issues: body.codes.filter(key => key === failKey).map(key => ({ key, reason: '缺少复权因子。' })) };
}

function fixture(req) {
  if (req.route === '/api/stocks') return jsonResponse({ stocks: catalog, meta: {} });
  if (req.route === '/api/groups') return jsonResponse(categories);
  if (req.route === '/api/stock-comparison/query') return jsonResponse(comparisonResult(req.body));
  if (/^\/api\/stocks\/\d{6}$/.test(req.route)) {
    const stock = catalog.find(stock => stock.key === req.route.split('/')[3]);
    return allTimeframesFixture({ ...req, route: '/api/stocks/000001' }).json().then(data => jsonResponse({ ...data, ...stock }));
  }
}

function createUi(t, intercept, savedStorage = {}) {
  const ui = setup(t, req => intercept?.(req) || fixture(req), null, savedStorage);
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  ui.window.HTMLCanvasElement.prototype.getContext = () => drawing;
  return ui;
}

async function ready(ui) {
  await waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false' && !ui.$('#stock-group').disabled);
}

function search(ui, query) {
  if (ui.$('#global-stock-search').hidden) ui.$('#toggle-global-search').click();
  ui.$('#global-stock-search-input').value = query;
  ui.$('#global-stock-search-input').dispatchEvent(new ui.window.Event('input', { bubbles: true }));
}

function setGroup(ui, kind = 'industry', group = 'a') {
  ui.$(`[data-category="${kind}"]`).click();
  ui.$('#stock-group').value = kind + ':' + group;
  ui.$('#stock-group').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
}

async function compare(ui, count) {
  ui.$('[data-view="comparison"]').click();
  await comparisonReady(ui, count);
}

async function comparisonReady(ui, count) {
  await waitFor(() => ui.$('#stock-comparison').dataset.processed === String(count)
    && ui.$('#stock-comparison').getAttribute('aria-busy') === 'false');
}

const visibleKeys = ui => [...ui.window.document.querySelectorAll('.stock-nav')].map(button => button.dataset.key);
const storedSettings = ui => JSON.parse(savedPreferences(ui)['kline30.page-preferences.v1']);


const resultKeys = ui => [...ui.window.document.querySelectorAll('.global-stock-result')].map(node => node.dataset.key);
const press = (ui, key, options = {}, target = ui.$('#global-stock-search-input')) => {
  const event = new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event); return event.defaultPrevented;
};
const fillList = (ui, value) => { ui.$('#stock-search').value = value; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input', { bubbles: true })); };

test('list search stays within categories, groups, markets and favorites; global search finds outside instruments', async t => {
  const ui = createUi(t); await ready(ui);
  for (const kind of ['industry', 'concept', 'board', 'style']) {
    setGroup(ui, kind); ui.$('[data-market="sz"]').click();
    fillList(ui, 'pfyh'); assert.deepEqual(visibleKeys(ui), []);
    search(ui, 'ＰＦＹＨ'); assert.deepEqual(resultKeys(ui), ['600000']);
    assert.equal(ui.$('#stock-search').value, 'pfyh');
    assert.equal(ui.$('#stock-group').value, kind + ':a');
    fillList(ui, 'gpj'); assert.deepEqual(visibleKeys(ui), ['000001']);
    ui.$('[data-market="bj"]').click(); assert.deepEqual(visibleKeys(ui), []);
    press(ui, 'Escape'); assert.equal(ui.$('#stock-search').value, 'gpj');
    fillList(ui, ''); ui.$('[data-market="sz"]').click(); assert.deepEqual(visibleKeys(ui), ['000001']);
  }
  ui.$('[data-category="favorites"]').click(); fillList(ui, 'gp'); assert.deepEqual(visibleKeys(ui), []);
  search(ui, 'bfkj'); assert.deepEqual(resultKeys(ui), ['430001']);
  assert.equal(storedSettings(ui).filters.listSearch, 'gp'); assert.equal(storedSettings(ui).filters.search, undefined);
  assert.deepEqual(ui.errors, []);
});

test('global arrows only highlight; Enter and click confirm, preserving list query, filters and focus', async t => {
  const ui = createUi(t); await ready(ui); setGroup(ui); fillList(ui, 'gpj');
  const anchor = ui.$('.stock-view'), origin = ui.$('#stock-search'); origin.focus();
  search(ui, 'gp'); const reads = ui.requests.length;
  press(ui, 'ArrowDown'); assert.equal(ui.$('.global-stock-result[aria-selected="true"]').dataset.key, '000002');
  assert.equal(ui.$('.stock-view'), anchor); assert.equal(ui.requests.length, reads);
  press(ui, 'Escape'); assert.equal(ui.window.document.activeElement, origin);
  search(ui, 'no-match'); press(ui, 'Enter'); assert.equal(ui.$('#global-stock-search').hidden, false);
  assert.equal(ui.$('#global-stock-search-input').value, 'no-match');
  search(ui, 'pfyh'); press(ui, 'Enter');
  await waitFor(() => ui.$('.stock-view').stockData.key === '600000' && ui.$('#app').getAttribute('aria-busy') === 'false');
  assert.equal(ui.$('#global-stock-search').hidden, true); assert.equal(ui.$('#global-stock-search-input').value, '');
  assert.equal(ui.$('#stock-search').value, 'gpj'); assert.deepEqual(visibleKeys(ui), ['000001']);
  assert.equal(ui.$('#stock-group').value, 'industry:a');
  assert.equal(ui.$('[data-list-membership]').textContent, '不在当前列表');
  assert.equal(ui.window.document.activeElement, ui.$('.chart-scroll'));
  search(ui, 'bfkj'); ui.$('.global-stock-result').click();
  await waitFor(() => ui.$('.stock-view').stockData.key === '430001');
  assert.deepEqual(visibleKeys(ui), ['000001']); assert.deepEqual(ui.errors, []);
});

test('global pages and confirmation retain the independent list page and saved list state', async t => {
  const many = Array.from({ length: 125 }, (_, i) => ({ ...stocks[0], key: String(i + 1).padStart(6, '0'), code: String(i + 1).padStart(6, '0') + '.SZ', name: '导航股票' + i }));
  const ui = createUi(t, req => {
    if (req.route === '/api/stocks') return jsonResponse({ stocks: many, meta: {} });
    if (/^\/api\/stocks\/\d{6}$/.test(req.route)) return jsonResponse({ ...many.find(stock => stock.key === req.route.split('/')[3]), bars: [], meta: {} });
  });
  await waitFor(() => ui.$('.stock-view') && ui.$('#app').getAttribute('aria-busy') === 'false');
  fillList(ui, '导航'); ui.$('#nav-next').click();
  assert.equal(ui.$('#nav-page').textContent, '2 / 3');
  const list = visibleKeys(ui); search(ui, '导航'); const reads = ui.requests.length;
  for (let i = 0; i < 60; i++) press(ui, 'ArrowDown');
  assert.equal(ui.$('#global-search-page').textContent, '2 / 3'); assert.equal(ui.$('.global-stock-result[aria-selected="true"]').dataset.key, '000061');
  ui.$('#global-search-next').click(); assert.equal(ui.$('#global-search-page').textContent, '3 / 3');
  assert.equal(ui.requests.length, reads); assert.deepEqual(visibleKeys(ui), list);
  search(ui, '000125'); press(ui, 'Enter'); await waitFor(() => ui.$('.stock-view').stockData.key === '000125');
  assert.equal(ui.$('#nav-page').textContent, '2 / 3'); assert.equal(ui.$('#stock-search').value, '导航');
  const restored = createUi(t, req => {
    if (req.route === '/api/stocks') return jsonResponse({ stocks: many, meta: {} });
    if (/^\/api\/stocks\/\d{6}$/.test(req.route)) return jsonResponse({ ...many.find(stock => stock.key === req.route.split('/')[3]), bars: [], meta: {} });
  }, savedPreferences(ui));
  await waitFor(() => restored.$('.stock-view') && restored.$('#app').getAttribute('aria-busy') === 'false');
  assert.equal(restored.$('#stock-search').value, '导航'); assert.equal(restored.$('#nav-page').textContent, '2 / 3');
  assert.equal(restored.$('#global-stock-search').hidden, true); assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('global typing and navigation leave comparison curves, requests and scope unchanged until confirmation', async t => {
  const ui = createUi(t); await ready(ui); setGroup(ui); await compare(ui, 1);
  const anchor = ui.$('.stock-view'); search(ui, 'gp'); const reads = ui.requests.length;
  press(ui, 'ArrowDown'); search(ui, 'bfkj'); press(ui, 'ArrowDown');
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(ui.requests.length, reads); assert.equal(ui.$('.stock-view'), anchor);
  assert.equal(ui.$('#stock-comparison').dataset.participating, '1'); assert.deepEqual(storedSettings(ui).comparisonAddedStocks, []);
  press(ui, 'Enter'); await comparisonReady(ui, 2);
  assert.match(ui.$('[data-comparison-highlight]').textContent, /北方科技/);
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['430001']); assert.equal(ui.$('.stock-view'), anchor);
  search(ui, '430001'); press(ui, 'Enter'); await comparisonReady(ui, 2);
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['430001']); assert.deepEqual(ui.errors, []);
});

test('list query only filters comparison navigation, while global empty query shows a prompt and no results', async t => {
  const ui = createUi(t); await ready(ui); await compare(ui, 4);
  const reads = ui.requests.length;
  fillList(ui, 'gpj'); assert.deepEqual(visibleKeys(ui), ['000001']);
  fillList(ui, 'no-match'); assert.deepEqual(visibleKeys(ui), []);
  search(ui, ''); assert.deepEqual(resultKeys(ui), []); assert.match(ui.$('#global-stock-status').textContent, /输入名称/);
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(ui.requests.length, reads); assert.equal(ui.$('#stock-comparison').dataset.participating, '4');
  assert.deepEqual(ui.errors, []);
});

test('favorites are shared, sorted first in global results and synchronized without confirming', async t => {
  const ui = createUi(t); await ready(ui); search(ui, 'gp');
  ui.$('#global-stock-results [data-favorite-key="000002"]').click();
  assert.deepEqual(resultKeys(ui), ['000002', '000001']);
  assert.equal(ui.$('#stock-list [data-favorite-key="000002"]').getAttribute('aria-pressed'), 'true');
  ui.$('#stock-list [data-favorite-key="000001"]').click(); assert.deepEqual(resultKeys(ui), ['000001', '000002']);
  ui.$('#stock-favorites-tab').click(); assert.deepEqual(visibleKeys(ui), ['000002', '000001']);
  assert.equal(ui.$('.stock-view').stockData.key, '000001'); assert.deepEqual(ui.errors, []);
});

test('statistics and trading confirmations use their existing view paths without changing the list query', async t => {
  const ui = createUi(t); await ready(ui); fillList(ui, 'gpj');
  for (const [view, query, expectedView, key] of [['statistics', 'pfyh', 'chart', '600000'], ['trading', 'bfkj', 'trading', '430001']]) {
    ui.$(`[data-view="${view}"]`).click(); search(ui, query); const anchor = ui.$('.stock-view');
    press(ui, 'ArrowDown'); assert.equal(ui.$('.stock-view'), anchor);
    press(ui, 'Enter'); await waitFor(() => ui.$('.stock-view').stockData.key === key && ui.$('#app').getAttribute('aria-busy') === 'false');
    assert.equal(ui.window.document.body.dataset.workspaceView, expectedView); assert.equal(ui.$('#stock-search').value, 'gpj');
  }
  assert.deepEqual(ui.errors, []);
});

test('small screens restore either sidebar after closing global search and desktop keeps both windows interactive', async t => {
  const ui = createUi(t); await ready(ui);
  search(ui, 'gp'); assert.equal(ui.$('#stock-navigation').hidden, false);
  press(ui, 'Escape');
  ui.window.innerWidth = 390; ui.window.dispatchEvent(new ui.window.Event('resize'));
  for (const side of ['left', 'right']) {
    ui.$('#toggle-' + side + '-sidebar').click();
    search(ui, 'pfyh'); assert.equal(ui.$('#stock-navigation').hidden, true); assert.equal(ui.$('#chart-tools').hidden, true);
    assert.equal(ui.$('#global-stock-search').getAttribute('aria-modal'), 'true');
    press(ui, 'Escape');
    assert.equal(ui.$(side === 'left' ? '#stock-navigation' : '#chart-tools').hidden, false);
    ui.$('#sidebar-backdrop').click();
  }
  search(ui, 'gp'); ui.$('#sidebar-backdrop').click();
  assert.equal(ui.$('#stock-navigation').hidden, true); assert.equal(ui.$('.workspace-content').inert, false);
  assert.deepEqual(ui.errors, []);
});

test('old global preferences and research schemes ignore filters.search, new schemes restore listSearch and additions', async t => {
  const storage = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', filters: { category: 'industry', market: 'sz', groups: { industry: 'industry:a' }, search: 'pfyh' } }) };
  const ui = createUi(t, null, storage); await ready(ui);
  assert.equal(ui.$('#stock-search').value, ''); assert.deepEqual(visibleKeys(ui), ['000001']);
  await compare(ui, 1); search(ui, '600000'); press(ui, 'Enter'); await comparisonReady(ui, 2);
  fillList(ui, 'gpj'); ui.$('.scheme-name').value = '名单及对比'; ui.$('.scheme-save').click();
  const records = JSON.parse(ui.window.localStorage.getItem('kline30.research-schemes.v1'));
  assert.equal(records[0].settings.filters.listSearch, 'gpj');
  ui.$('#comparison-added-clear').click(); fillList(ui, 'no-match'); ui.$('.scheme-restore').click();
  await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复')); await comparisonReady(ui, 2);
  assert.equal(ui.$('#stock-search').value, 'gpj'); assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']);
  records[0].settings.filters.search = 'pfyh'; delete records[0].settings.filters.listSearch;
  const legacy = createUi(t, null, { ...savedPreferences(ui), 'kline30.research-schemes.v1': JSON.stringify(records) });
  await ready(legacy); legacy.$('.scheme-list').value = records[0].id; legacy.$('.scheme-list').dispatchEvent(new legacy.window.Event('change')); legacy.$('.scheme-restore').click();
  await waitFor(() => legacy.$('.scheme-status').textContent.includes('方案已恢复'));
  assert.equal(legacy.$('#stock-search').value, ''); assert.equal(legacy.$('#stock-group').value, 'industry:a');
  assert.deepEqual(ui.errors, []); assert.deepEqual(legacy.errors, []);
});


test('a late chart confirmation cannot replace a newer confirmed stock or alter list query', async t => {
  let pending;
  const ui = createUi(t, req => req.route === '/api/stocks/600000' ? new Promise(resolve => { pending = { req, resolve }; }) : undefined);
  await ready(ui); fillList(ui, 'gpj'); search(ui, 'pfyh'); press(ui, 'Enter'); await waitFor(() => pending);
  search(ui, 'bfkj'); press(ui, 'Enter');
  await waitFor(() => ui.$('.stock-view').stockData.key === '430001' && ui.$('#app').getAttribute('aria-busy') === 'false');
  assert.equal(pending.req.signal.aborted, true); pending.resolve(await fixture(pending.req));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(ui.$('.stock-view').stockData.key, '430001'); assert.equal(ui.$('#stock-search').value, 'gpj');
  assert.equal(ui.$('#global-stock-search').hidden, true); assert.deepEqual(ui.errors, []);
});

test('added stocks can be removed individually or cleared and remain across filter changes', async t => {
  const ui = createUi(t, null, { 'kline30.favorites.v1': '["000001"]' });
  await ready(ui); setGroup(ui); await compare(ui, 1);
  async function add(key) {
    search(ui, key); ui.$(`.global-stock-result[data-key="${key}"]`).click(); await comparisonReady(ui, 2); ui.$('#global-search-close').click();
  }
  await add('600000'); ui.$('[data-comparison-remove-key="600000"]').click(); await comparisonReady(ui, 1);
  assert.equal(ui.$('#comparison-added').hidden, true); assert.deepEqual(storedSettings(ui).comparisonAddedStocks, []);
  await add('430001'); ui.$('#comparison-added-clear').click(); await comparisonReady(ui, 1);
  await add('600000'); ui.$('[data-category="industry"]').click();
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']);
  setGroup(ui, 'industry', 'b'); await comparisonReady(ui, 2); assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']);
  ui.$('[data-market="sz"]').click(); await comparisonReady(ui, 2);
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']);
  ui.$('[data-category="favorites"]').click(); await comparisonReady(ui, 2);
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']);
  search(ui, '430001'); ui.$('.global-stock-result[data-key="430001"]').click(); await comparisonReady(ui, 3);
  ui.$('#clear-list-filters').click(); await comparisonReady(ui, 4);
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000', '430001']); assert.deepEqual(ui.errors, []);
});

test('refresh restores added stocks and selection, ignores obsolete keys and deduplicates additions', async t => {
  const storage = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', view: 'comparison',
    comparisonStock: '600000', comparisonAddedStocks: ['600000', '600000', '999999', 'bad', 430001],
    filters: { category: 'industry', market: 'sz', groups: { industry: 'industry:a' }, search: 'pfyh' } }) };
  const ui = createUi(t, null, storage); await ready(ui); await comparisonReady(ui, 2);
  assert.match(ui.$('[data-comparison-highlight]').textContent, /浦发银行/);
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']);
  const second = createUi(t, null, savedPreferences(ui)); await ready(second); await comparisonReady(second, 2);
  assert.deepEqual(visibleKeys(second), ['000001']); assert.equal(second.$('#comparison-added-count').textContent, '手动加入 1 项');
  assert.deepEqual(second.errors, []); assert.deepEqual(ui.errors, []);
});

test('changing filters keeps additions and updates the scope label without refetching the same curves', async t => {
  const ui = createUi(t); await ready(ui); setGroup(ui);
  search(ui, '000001'); ui.$('#global-stock-results .favorite-toggle[data-favorite-key="000001"]').click();
  search(ui, '600000'); ui.$('#global-stock-results .favorite-toggle[data-favorite-key="600000"]').click();
  ui.$('#global-search-close').click(); await compare(ui, 1);
  search(ui, '600000'); ui.$('.global-stock-result[data-key="600000"]').click(); await comparisonReady(ui, 2);
  await waitFor(() => ui.$('[data-comparison-highlight]').textContent.includes('完整曲线'));
  assert.match(ui.$('[data-comparison-status]').textContent, /额外加入 1 只/);
  const reads = () => ui.requests.filter(req => req.route === '/api/stock-comparison/query').length;
  const before = reads(); ui.$('[data-category="favorites"]').click();
  assert.match(ui.$('[data-comparison-status]').textContent, /^自选/);
  assert.doesNotMatch(ui.$('[data-comparison-status]').textContent, /额外加入/);
  assert.equal(ui.$('#comparison-added').hidden, false);
  await new Promise(resolve => setTimeout(resolve, 400)); assert.equal(reads(), before);
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']); assert.deepEqual(ui.errors, []);
});

test('current-list statistics use the actual comparison union and global query changes do not refetch it', async t => {
  const storage = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', view: 'chart', period: 'day', adjustment: 'none' }),
    'kline30.chart-statistics-markers.v1': JSON.stringify({ enabled: true, scope: 'list', lookback: 20, metric: 'sma' }) };
  const ui = createUi(t, null, storage); await ready(ui); setGroup(ui); await compare(ui, 1);
  search(ui, '600000'); ui.$('.global-stock-result[data-key="600000"]').click(); await comparisonReady(ui, 2);
  await waitFor(() => ui.requests.some(req => req.route === '/api/indicator-stats/jobs' && req.body.codes?.length === 2 && req.body.codes.includes('600000')));
  assert.equal(ui.$('[data-stat-marker-trigger-scope]').textContent, '当前列表标记触发条件');
  const reads = () => ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').length;
  const before = reads(); search(ui, 'bfkj'); ui.$('#global-search-close').click();
  await new Promise(resolve => setTimeout(resolve, 400)); assert.equal(reads(), before);
  assert.deepEqual(ui.errors, []);
});

test('an added stock with missing factors remains selected and reports its own exclusion', async t => {
  const ui = createUi(t, req => req.route === '/api/stock-comparison/query' ? jsonResponse(comparisonResult(req.body, '600000')) : undefined);
  await ready(ui); setGroup(ui); await compare(ui, 1);
  search(ui, '600000'); ui.$('.global-stock-result[data-key="600000"]').click(); await comparisonReady(ui, 2);
  assert.equal(ui.$('#stock-comparison').dataset.participating, '1'); assert.equal(ui.$('#stock-comparison').dataset.excluded, '1');
  assert.match(ui.$('[data-comparison-rows]').textContent, /浦发银行.*缺少复权因子/s);
  assert.match(ui.$('[data-comparison-highlight]').textContent, /浦发银行/);
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']); assert.deepEqual(ui.errors, []);
});


test('reading the global catalog does not apply a synthetic baseline or reload stock-only comparison curves', async t => {
  const ui = createUi(t, req => req.route === '/api/board-indices' ? jsonResponse({ indices: [], meta: {
    industryBaselineDate: dates[0], industryCalendar: dates, industryCalendarSource: '测试日历'
  } }) : undefined);
  await ready(ui); await compare(ui, 4);
  const before = ui.requests.filter(req => req.route.startsWith('/api/stock-comparison/')).length;
  const anchor = ui.$('.stock-view'); search(ui, 'gp');
  await waitFor(() => !ui.$('#global-stock-status').textContent.includes('正在补充'));
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(storedSettings(ui).industryIndex.baselineDate, '');
  assert.equal(ui.requests.filter(req => req.route.startsWith('/api/stock-comparison/')).length, before);
  assert.equal(ui.$('.stock-view'), anchor); assert.equal(ui.$('#stock-comparison').dataset.participating, '4');
  assert.deepEqual(ui.errors, []);
});
