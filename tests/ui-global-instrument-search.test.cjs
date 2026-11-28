const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, allTimeframesFixture, stocks, dates, year, savedPreferences, comparisonRecentResult } = require('./ui-fixture.cjs');
const board = (id, name, category, extra = {}) => ({ id: 'sh:' + id, name, category, code: id + '.SH', exchange: 'sh', ...extra });
const boards = [board('000001', '上证指数', '主要指数', { aliases: ['沪指'], searchKeys: ['shangzhengzhishu', 'szzs'] }),
  board('881001', '煤炭', '行业', { searchKeys: ['meitan', 'mt'] }), board('880301', '煤炭旧版', '行业（旧版）'),
  board('880501', '人工智能', '概念', { searchKeys: ['rengongzhineng', 'rgzn'] }),
  ...['equal', 'median'].map(method => ({ id: `index-industry-${method}-X1`, name: '煤炭 · ' + method,
    category: '行业', synthetic: true, calculationMethod: method, industryLevel: '行业', memberTotal: 2,
    code: null, exchange: null, searchKeys: ['meitan', 'mt'] }))];
const keys = ui => [...ui.window.document.querySelectorAll('.global-stock-result')].map(node => node.dataset.key);
const boardKey = row => row.synthetic ? row.id : 'index-' + row.id.replace(':', '-');
const ready = ui => waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false');
const search = (ui, value) => { if (ui.$('#global-stock-search').hidden) ui.$('#toggle-global-search').click(); ui.$('#global-stock-search-input').value = value; ui.$('#global-stock-search-input').dispatchEvent(new ui.window.Event('input')); };
const fixture = req => {
  if (req.route === '/api/board-indices') return jsonResponse({ indices: [...boards, boards[1]], meta: {} });
  if (req.route === '/api/stock-comparison/query') return jsonResponse({ series: req.body.codes.map(key => ({ key,
    segments: [req.body.timeline.map((_, i) => [i, i])], count: req.body.timeline.length, missing: 0,
    lastAt: req.body.timeline.at(-1), lastPct: req.body.timeline.length - 1, meta: {} })), issues: [] });
  if (req.route === '/api/stock-comparison/recent') return jsonResponse(comparisonRecentResult(req.body));
  return allTimeframesFixture(req);
};
const create = (t, intercept, storage = {}) => {
  const ui = setup(t, req => intercept?.(req) || fixture(req), null, storage);
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  ui.window.HTMLCanvasElement.prototype.getContext = () => drawing;
  return ui;
};

test('every category uses the same stable global universe with types, aliases, pinyin, duplicate-code instruments and synthetic methods', async t => {
  const ui = create(t); await ready(ui);
  search(ui, 'mt'); await waitFor(() => keys(ui).length === 3);
  const reads = ui.requests.length;
  for (const category of ['all', 'favorites', 'industry', 'concept', 'board', 'style', 'marketIndices', 'industryIndices', 'conceptIndices']) {
    ui.$(`[data-category="${category}"]`).click(); ui.$('[data-market="bj"]').click();
    for (const [query, expected] of [['000001', ['000001', 'index-sh-000001']], ['沪指', ['index-sh-000001']],
      ['ＳＺＺＳ', ['index-sh-000001']], ['rgzn', ['index-sh-880501']], ['mt', ['index-sh-881001', 'index-industry-equal-X1', 'index-industry-median-X1']]]) {
      search(ui, query); assert.deepEqual(keys(ui), expected, category + '/' + query);
      assert.equal(ui.$('label[for="global-stock-search-input"]').textContent, '全局搜索股票／指数');
    }
  }
  assert.match(ui.$('#global-stock-results').textContent, /行业指数 · 原始/);
  assert.match(ui.$('#global-stock-results').textContent, /合成行业指数 · 等权/);
  assert.match(ui.$('#global-stock-results').textContent, /合成行业指数 · 中位数/);
  assert.equal(ui.requests.filter(req => req.route === '/api/board-indices').length, 1);
  assert.equal(ui.requests.slice(reads).filter(req => /^\/api\/(stocks|board-indices|industry-indices)\/.+/.test(req.route)).length, 0);
  search(ui, ''); assert.equal(ui.$('#nav-page').textContent, '1 / 1');
  assert.equal(ui.$('[data-category="conceptIndices"]').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.$('[data-market="bj"]').getAttribute('aria-pressed'), 'true'); assert.deepEqual(ui.errors, []);
});

test('pending catalog keeps stocks, coalesces requests, uses the latest query and does not undo clear or filters', async t => {
  let resolveCatalog;
  const ui = create(t, req => req.route === '/api/board-indices' ? new Promise(resolve => { resolveCatalog = resolve; }) : undefined);
  await ready(ui); search(ui, 'gpj'); await waitFor(() => resolveCatalog);
  assert.deepEqual(keys(ui), ['000001']); assert.match(ui.$('#global-stock-status').textContent, /正在补充指数/);
  search(ui, 'rgzn'); search(ui, 'mt');
  assert.equal(ui.requests.filter(req => req.route === '/api/board-indices').length, 1);
  resolveCatalog(jsonResponse({ indices: boards, meta: {} })); await waitFor(() => keys(ui).length === 3);
  assert.deepEqual(keys(ui), ['index-sh-881001', 'index-industry-equal-X1', 'index-industry-median-X1']);
  assert.equal(ui.$('#global-stock-search-input').value, 'mt'); assert.deepEqual(ui.errors, []);
  let finish;
  const cleared = create(t, req => req.route === '/api/board-indices' ? new Promise(resolve => { finish = resolve; }) : undefined);
  await ready(cleared); search(cleared, 'mt'); await waitFor(() => finish);
  search(cleared, ''); cleared.$('[data-category="favorites"]').click();
  finish(jsonResponse({ indices: boards, meta: {} })); await waitFor(() => cleared.$('#industry-index-status').textContent.includes('原始点位'));
  assert.deepEqual(keys(cleared), []); assert.equal(cleared.$('#global-stock-search-input').value, '');
  assert.equal(cleared.$('[data-category="favorites"]').getAttribute('aria-pressed'), 'true'); assert.deepEqual(cleared.errors, []);
});

test('catalog failure reports incomplete results, retains stock matches and retries without false no-match', async t => {
  let fail = true;
  const ui = create(t, req => req.route === '/api/board-indices' && fail ? Promise.reject(new Error('目录故障')) : undefined);
  const catalogReads = () => ui.requests.filter(req => req.route === '/api/board-indices').length;
  await ready(ui); search(ui, 'gpj'); await waitFor(() => !ui.$('#global-search-retry').hidden);
  assert.deepEqual(keys(ui), ['000001']); assert.match(ui.$('#global-stock-status').textContent, /目录未完整.*目录故障/);
  search(ui, 'rgzn'); assert.match(ui.$('#global-stock-status').textContent, /目录未完整/);
  const before = catalogReads();
  fail = false; ui.$('#global-search-retry').click(); await waitFor(() => keys(ui).includes('index-sh-880501'));
  assert.equal(ui.$('#global-search-retry').hidden, true); assert.equal(catalogReads(), before + 1);
  search(ui, '不存在'); assert.equal(ui.$('#global-stock-status').textContent, '全局没有匹配的股票或指数'); assert.deepEqual(ui.errors, []);
});

test('global search leaves current-list statistics and comparison curves unchanged', async t => {
  const storage = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day', adjustment: 'none' }),
    'kline30.chart-statistics-markers.v1': JSON.stringify({ enabled: true, scope: 'list', lookback: 20, metric: 'sma' }) };
  const ui = create(t, req => req.route === '/api/indicator-stats/jobs' ? jsonResponse({ id: 'scope', status: 'failed', error: '仅验证范围' }) : undefined, storage);
  await ready(ui); search(ui, '000001'); await waitFor(() => keys(ui).length === 2);
  await waitFor(() => ui.requests.some(req => req.route === '/api/indicator-stats/jobs'));
  const jobs = ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').length;
  search(ui, 'rgzn'); search(ui, '');
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').length, jobs);
  search(ui, ''); ui.$('[data-category="all"]').click(); ui.$('[data-view="comparison"]').click();
  await waitFor(() => ui.$('#stock-comparison').dataset.processed === '2');
  const anchor = ui.$('.stock-view'), reads = ui.requests.filter(req => req.route.startsWith('/api/stock-comparison/')).length;
  search(ui, '000001'); search(ui, 'rgzn'); search(ui, ''); await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(ui.$('.stock-view'), anchor); assert.equal(ui.requests.filter(req => req.route.startsWith('/api/stock-comparison/')).length, reads);
  assert.deepEqual(ui.errors, []);
});

test('global results retain excluded comparison candidates and selection reports the date filter reason', async t => {
  const ui = create(t, req => req.route === '/api/stock-comparison/filter-metrics' ? jsonResponse({ start: req.body.start,
    end: req.body.end, period: req.body.period, adjust: req.body.adjust, calendar: '共同日历', rows: req.body.codes.map(key => ({ key,
      returnPct: key === '000001' ? 5 : -10, amplitude: null, maxAmplitude: null, avgAmplitude: null,
      reasons: { returnPct: '', amplitude: '', maxAmplitude: '', avgAmplitude: '' }, coverage: {} })) }) : undefined,
  { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day', adjustment: 'none', view: 'comparison',
    comparisonFilter: { enabled: true, start: dates[0], end: dates.at(-1), change: { enabled: true, min: 0, max: 10 },
      amplitude: { enabled: false, min: null, max: null, mode: 'amplitude' } } }) });
  await ready(ui); await waitFor(() => ui.$('#stock-comparison').dataset.processed === '1');
  search(ui, '000002'); assert.deepEqual(keys(ui), ['000002']);
  ui.$('.global-stock-result').click(); assert.match(ui.$('[data-comparison-filter-summary]').textContent, /未满足过滤条件|未通过|不符合/);
  assert.equal(ui.$('#stock-comparison').dataset.participating, '1'); assert.deepEqual(ui.errors, []);
});

test('mixed-result keyboard confirmation respects index adjustment and global pagination restores the original page', async t => {
  const many = Array.from({ length: 70 }, (_, i) => board(String(890000 + i), '导航对象' + i, '概念'));
  const ui = create(t, req => {
    if (req.route === '/api/board-indices') return jsonResponse({ indices: [...boards, ...many], meta: {} });
    if (req.route.startsWith('/api/board-indices/index-sh-')) return allTimeframesFixture({ ...req, route: '/api/stocks/000001' }).json().then(data => jsonResponse({
      ...data, key: 'index-sh-000001', name: boards[0].name, code: boards[0].code,
      meta: { ...data.meta, instrumentType: 'market-index', adjustmentKey: 'none', adjustment: '指数点位（不复权）' }
    }));
  }, { 'kline30.favorites.v1': '["000001"]' });
  await ready(ui); ui.$('[data-category="favorites"]').click();
  search(ui, '导航对象'); await waitFor(() => keys(ui).length === 60);
  assert.equal(ui.$('#global-search-page').textContent, '1 / 2'); ui.$('#global-search-next').click();
  assert.equal(ui.$('#global-search-page').textContent, '2 / 2'); assert.equal(keys(ui).length, 10);
  search(ui, '000001'); assert.deepEqual(keys(ui), ['000001', 'index-sh-000001']); ui.$('#global-stock-search-input').focus();
  const press = (key, options = {}) => ui.$('#global-stock-search-input').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  const reads = ui.requests.length; press('ArrowDown', { isComposing: true }); assert.equal(ui.requests.length, reads);
  press('ArrowDown'); await waitFor(() => ui.$('.stock-view')?.stockData?.key === '000001');
  press('Enter'); await waitFor(() => ui.$('.stock-view').stockData.key === 'index-sh-000001' && ui.$('#app').getAttribute('aria-busy') === 'false');
  assert.equal(ui.$('#global-stock-search-input').value, '');
  assert.equal(ui.$('#adjustment').disabled, true); assert.equal(ui.$('#adjustment').value, 'none');
  assert.equal(ui.$('#global-stock-search').hidden, true); assert.deepEqual(keys(ui), []);
  assert.equal(ui.$('#nav-page').textContent, '1 / 1'); assert.equal(ui.$('[data-category="favorites"]').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.$('.stock-view').stockData.key, 'index-sh-000001');
  search(ui, '沪指'); press('Escape'); assert.equal(ui.$('#global-stock-search').hidden, true); assert.deepEqual(keys(ui), []);
  assert.deepEqual(ui.errors, []);
});
