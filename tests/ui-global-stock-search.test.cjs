const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, stocks, year, jsonResponse, allTimeframesFixture, savedPreferences } = require('./ui-fixture.cjs');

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
  ui.$('#stock-search').value = query;
  ui.$('#stock-search').dispatchEvent(new ui.window.Event('input', { bubbles: true }));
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

test('global stock search ignores every category, group and market without changing saved filters', async t => {
  const ui = createUi(t); await ready(ui);
  for (const kind of ['industry', 'concept', 'board', 'style']) {
    setGroup(ui, kind); ui.$('[data-market="sz"]').click();
    for (const query of ['浦发', '600000', 'pufayinhang', 'ＰＦＹＨ']) {
      search(ui, query); assert.deepEqual(visibleKeys(ui), ['600000']);
      assert.equal(ui.$('#stock-search-status').hidden, false);
      assert.equal(ui.$(`[data-category="${kind}"]`).getAttribute('aria-pressed'), 'true');
      assert.equal(ui.$('[data-market="sz"]').getAttribute('aria-pressed'), 'true');
      assert.equal(ui.$('#stock-group').value, kind + ':a');
    }
    search(ui, 'bfkj'); assert.deepEqual(visibleKeys(ui), ['430001']);
    search(ui, ''); assert.deepEqual(visibleKeys(ui), ['000001']);
  }
  ui.$('[data-category="favorites"]').click();
  assert.deepEqual(visibleKeys(ui), []);
  search(ui, 'pfyh'); assert.deepEqual(visibleKeys(ui), ['600000']);
  search(ui, '没有这只股票'); await waitFor(() => ui.$('#search-empty').textContent === '全局没有匹配的股票或指数');
  search(ui, ''); assert.match(ui.$('#search-empty').textContent, /暂无自选/);
  ui.$('[data-market="bj"]').click(); search(ui, 'gpj'); assert.deepEqual(visibleKeys(ui), ['000001']);
  const settings = storedSettings(ui);
  assert.equal(settings.filters.category, 'favorites'); assert.equal(settings.filters.market, 'bj');
  assert.deepEqual(ui.errors, []);
});

test('Enter restores category, group and market filters while retaining the confirmed outside stock', async t => {
  for (const width of [1440, 390]) {
    const ui = createUi(t); await ready(ui); setGroup(ui); ui.$('[data-market="sz"]').click();
    if (width !== ui.window.innerWidth) {
      ui.window.innerWidth = width; ui.window.dispatchEvent(new ui.window.Event('resize'));
      ui.$('#toggle-left-sidebar').click();
    }
    search(ui, 'pfyh'); ui.$('#stock-search').focus();
    ui.$('#stock-search').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert.equal(ui.$('#stock-search').value, '');
    assert.equal(ui.$('#stock-search-status').hidden, true);
    assert.equal(ui.$('#stock-navigation').hidden, true);
    assert.equal(ui.$('#nav-page').textContent, '1 / 1');
    assert.deepEqual(visibleKeys(ui), ['000001']);
    await waitFor(() => ui.$('.stock-view')?.stockData.key === '600000' && ui.$('#app').getAttribute('aria-busy') === 'false');
    const chart = ui.$('.stock-view');
    const reads = () => ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
    const before = reads();
    ui.$('#toggle-left-sidebar').click(); search(ui, 'pfyh'); ui.$('#stock-search').focus();
    ui.$('#stock-search').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert.equal(ui.$('#stock-search').value, '');
    assert.equal(ui.$('#stock-navigation').hidden, true);
    assert.deepEqual(visibleKeys(ui), ['000001']);
    assert.equal(ui.$('.stock-view'), chart); assert.equal(reads(), before);
    assert.equal(ui.window.document.activeElement, ui.$('.chart-scroll'));
    assert.equal(ui.$('[data-category="industry"]').getAttribute('aria-pressed'), 'true');
    assert.equal(ui.$('[data-market="sz"]').getAttribute('aria-pressed'), 'true');
    assert.equal(ui.$('#stock-group').value, 'industry:a');
    const settings = storedSettings(ui);
    assert.equal(settings.stock, '600000');
    assert.equal(settings.filters.search, '');
    assert.equal(settings.filters.category, 'industry'); assert.equal(settings.filters.market, 'sz');
    assert.equal(settings.filters.groups.industry, 'industry:a'); assert.deepEqual(ui.errors, []);
  }
});

test('typing and clearing a global search keeps comparison curves, rankings, requests and selected stock', async t => {
  const ui = createUi(t); await ready(ui); setGroup(ui); await compare(ui, 1);
  await waitFor(() => ui.$('[data-comparison-highlight]').textContent.includes('完整曲线'));
  const reads = () => ui.requests.filter(req => req.route.startsWith('/api/stock-comparison/')).length;
  const before = reads(), anchor = ui.$('.stock-view'), baseline = ui.$('[data-comparison-baseline]').textContent;
  for (const query of ['pfyh', 'no-match', 'bfkj', '']) search(ui, query);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(reads(), before); assert.equal(ui.$('.stock-view'), anchor);
  assert.equal(ui.$('[data-comparison-baseline]').textContent, baseline);
  assert.equal(ui.$('#stock-comparison').dataset.participating, '1');
  assert.match(ui.$('[data-comparison-highlight]').textContent, /股票甲/);
  assert.deepEqual(visibleKeys(ui), ['000001']); assert.deepEqual(ui.errors, []);
});

test('clicking an outside result adds one curve, keeps the anchor and clearing search restores the original list', async t => {
  const ui = createUi(t); await ready(ui); setGroup(ui); await compare(ui, 1);
  const anchor = ui.$('.stock-view');
  const original = ui.requests.find(req => req.route === '/api/stock-comparison/query' && req.body.maxPoints === 800).body;
  search(ui, 'pfyh'); assert.equal(ui.$('.stock-nav .nav-change').textContent, '—');
  ui.$('.stock-nav[data-key="600000"]').click(); await comparisonReady(ui, 2);
  assert.equal(ui.$('.stock-view'), anchor);
  const added = ui.requests.filter(req => req.route === '/api/stock-comparison/query' && req.body.maxPoints === 800).at(-1).body;
  assert.deepEqual(added.codes, ['000001', '600000']);
  assert.deepEqual(added.timeline, original.timeline); assert.equal(added.period, original.period); assert.equal(added.adjust, original.adjust);
  assert.equal(ui.$('#comparison-added-count').textContent, '手动加入 1 项');
  ui.$('.stock-nav[data-key="600000"]').click(); search(ui, '');
  assert.deepEqual(visibleKeys(ui), ['000001']); assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']);
  ui.$('[data-comparison-added-key="600000"]').click();
  assert.match(ui.$('[data-comparison-highlight]').textContent, /浦发银行/);
  ui.$('[data-view="chart"]').click();
  await waitFor(() => ui.$('.stock-view')?.stockData.key === '600000' && ui.$('#app').getAttribute('aria-busy') === 'false');
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']); assert.deepEqual(ui.errors, []);
});

test('Enter clears comparison search on desktop and mobile while preserving additions and highlight', async t => {
  for (const width of [1440, 390]) {
    const ui = createUi(t); await ready(ui); setGroup(ui); await compare(ui, 1);
    if (width !== ui.window.innerWidth) {
      ui.window.innerWidth = width; ui.window.dispatchEvent(new ui.window.Event('resize'));
      ui.$('#toggle-left-sidebar').click();
    }
    search(ui, 'bfkj'); ui.$('#stock-search').focus();
    ui.$('#stock-search').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    await comparisonReady(ui, 2);
    assert.equal(ui.window.document.activeElement, ui.$('#stock-search'));
    assert.equal(ui.$('#stock-navigation').hidden, false); assert.equal(ui.$('#stock-search').value, 'bfkj');
    assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['430001']);
    ui.$('#stock-search').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert.equal(ui.$('#stock-navigation').hidden, true);
    assert.equal(ui.$('#stock-search').value, '');
    assert.equal(ui.$('#stock-search-status').hidden, true);
    assert.equal(ui.$('#nav-page').textContent, '1 / 1');
    assert.deepEqual(visibleKeys(ui), ['000001']);
    assert.match(ui.$('[data-comparison-highlight]').textContent, /北方科技/);
    assert.equal(ui.$('[data-comparison-added-key="430001"]').getAttribute('aria-current'), 'true');
    assert.equal(ui.$('#stock-comparison').dataset.participating, '2');
    assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['430001']); assert.deepEqual(ui.errors, []);
  }
});

test('Enter adds the first outside comparison result before restoring the filtered list', async t => {
  const ui = createUi(t); await ready(ui); setGroup(ui); await compare(ui, 1);
  search(ui, 'pfyh'); ui.$('#stock-search').focus();
  ui.$('#stock-search').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal(ui.$('#stock-search').value, '');
  assert.equal(ui.$('#stock-navigation').hidden, true);
  assert.deepEqual(visibleKeys(ui), ['000001']);
  await comparisonReady(ui, 2);
  assert.match(ui.$('[data-comparison-highlight]').textContent, /浦发银行/);
  assert.equal(ui.$('[data-comparison-added-key="600000"]').getAttribute('aria-current'), 'true');
  assert.equal(ui.$('.stock-view').stockData.key, '000001');
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']); assert.deepEqual(ui.errors, []);
});

test('added stocks can be removed individually or cleared and remain across filter changes', async t => {
  const ui = createUi(t); await ready(ui); setGroup(ui); await compare(ui, 1);
  async function add(key) {
    search(ui, key); ui.$(`.stock-nav[data-key="${key}"]`).click(); await comparisonReady(ui, 2); search(ui, '');
  }
  await add('600000'); ui.$('[data-comparison-remove-key="600000"]').click(); await comparisonReady(ui, 1);
  assert.equal(ui.$('#comparison-added').hidden, true); assert.deepEqual(storedSettings(ui).comparisonAddedStocks, []);
  await add('430001'); ui.$('#comparison-added-clear').click(); await comparisonReady(ui, 1);
  await add('600000'); ui.$('[data-category="industry"]').click();
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']);
  setGroup(ui, 'industry', 'b'); await comparisonReady(ui, 2); assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']);
  ui.$('[data-market="sz"]').click(); await comparisonReady(ui, 2);
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']);
  ui.$('[data-category="favorites"]').click(); await comparisonReady(ui, 1);
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']);
  search(ui, '430001'); ui.$('.stock-nav[data-key="430001"]').click(); await comparisonReady(ui, 2);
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
  assert.deepEqual(visibleKeys(second), ['600000']); assert.equal(second.$('#comparison-added-count').textContent, '手动加入 1 项');
  assert.deepEqual(second.errors, []); assert.deepEqual(ui.errors, []);
});

test('changing filters keeps additions and updates the scope label without refetching the same curves', async t => {
  const ui = createUi(t); await ready(ui); setGroup(ui);
  search(ui, '000001'); ui.$('.favorite-toggle[data-favorite-key="000001"]').click();
  search(ui, '600000'); ui.$('.favorite-toggle[data-favorite-key="600000"]').click();
  search(ui, ''); await compare(ui, 1);
  search(ui, '600000'); ui.$('.stock-nav[data-key="600000"]').click(); await comparisonReady(ui, 2);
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

test('research schemes restore additions and legacy schemes default to the original scope', async t => {
  const ui = createUi(t); await ready(ui); setGroup(ui); await compare(ui, 1);
  search(ui, '600000'); ui.$('.stock-nav[data-key="600000"]').click(); await comparisonReady(ui, 2);
  ui.$('.scheme-name').value = '全市场加入对比'; ui.$('.scheme-save').click();
  const records = JSON.parse(ui.window.localStorage.getItem('kline30.research-schemes.v1'));
  assert.deepEqual(records[0].settings.comparisonAddedStocks, ['600000']);
  ui.$('#comparison-added-clear').click(); await comparisonReady(ui, 1);
  ui.$('.scheme-restore').click();
  await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复'));
  await comparisonReady(ui, 2); assert.match(ui.$('[data-comparison-highlight]').textContent, /浦发银行/);
  delete records[0].settings.comparisonAddedStocks;
  const legacy = createUi(t, null, { ...savedPreferences(ui), 'kline30.research-schemes.v1': JSON.stringify(records) });
  await ready(legacy); await comparisonReady(legacy, 2);
  legacy.$('.scheme-list').value = records[0].id;
  legacy.$('.scheme-list').dispatchEvent(new legacy.window.Event('change'));
  legacy.$('.scheme-restore').click();
  await waitFor(() => legacy.$('.scheme-status').textContent.includes('方案已恢复'));
  await comparisonReady(legacy, 1);
  assert.equal(legacy.$('#comparison-added').hidden, true); assert.deepEqual(storedSettings(legacy).comparisonAddedStocks, []);
  assert.deepEqual(ui.errors, []); assert.deepEqual(legacy.errors, []);
});

test('current-list statistics use the actual comparison union and global query changes do not refetch it', async t => {
  const storage = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', view: 'chart', period: 'day', adjustment: 'none' }),
    'kline30.chart-statistics-markers.v1': JSON.stringify({ enabled: true, scope: 'list', lookback: 20, metric: 'sma' }) };
  const ui = createUi(t, null, storage); await ready(ui); setGroup(ui); await compare(ui, 1);
  search(ui, '600000'); ui.$('.stock-nav[data-key="600000"]').click(); await comparisonReady(ui, 2);
  await waitFor(() => ui.requests.some(req => req.route === '/api/indicator-stats/jobs' && req.body.codes?.length === 2 && req.body.codes.includes('600000')));
  assert.equal(ui.$('[data-stat-marker-trigger-scope]').textContent, '当前列表标记触发条件');
  const reads = () => ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').length;
  const before = reads(); search(ui, 'bfkj'); search(ui, '');
  await new Promise(resolve => setTimeout(resolve, 400)); assert.equal(reads(), before);
  assert.deepEqual(ui.errors, []);
});

test('an added stock with missing factors remains selected and reports its own exclusion', async t => {
  const ui = createUi(t, req => req.route === '/api/stock-comparison/query' ? jsonResponse(comparisonResult(req.body, '600000')) : undefined);
  await ready(ui); setGroup(ui); await compare(ui, 1);
  search(ui, '600000'); ui.$('.stock-nav[data-key="600000"]').click(); await comparisonReady(ui, 2);
  assert.equal(ui.$('#stock-comparison').dataset.participating, '1'); assert.equal(ui.$('#stock-comparison').dataset.excluded, '1');
  assert.match(ui.$('[data-comparison-rows]').textContent, /浦发银行.*缺少复权因子/s);
  assert.match(ui.$('[data-comparison-highlight]').textContent, /浦发银行/);
  assert.deepEqual(storedSettings(ui).comparisonAddedStocks, ['600000']); assert.deepEqual(ui.errors, []);
});
