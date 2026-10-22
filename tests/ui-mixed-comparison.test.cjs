const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, allTimeframesFixture, comparisonRecentResult, savedPreferences, dates, year } = require('./ui-fixture.cjs');

const boards = [
  { id: 'sh:881001', name: '煤炭', code: '881001.SH', exchange: 'sh', category: '行业', searchKeys: ['meitan', 'mt'], hasDailyData: true, hasMinuteData: true },
  { id: 'sh:880301', name: '旧版行业', code: '880301.SH', exchange: 'sh', category: '行业（旧版）', hasDailyData: true, hasMinuteData: true },
  { id: 'sh:880501', name: '人工智能', code: '880501.SH', exchange: 'sh', category: '概念', searchKeys: ['rengongzhineng', 'rgzn'], hasDailyData: true, hasMinuteData: true },
  { id: 'sh:880502', name: '新能源', code: '880502.SH', exchange: 'sh', category: '概念', hasDailyData: true, hasMinuteData: true }
];
const boardKey = board => 'index-' + board.id.replace(':', '-');
const metric = key => key === '000001' ? 5 : key === '000002' ? -3 : key.endsWith('880501') ? -8 : key.endsWith('880502') ? 18 : 12;
function curves(body) {
  return { series: body.codes.map(key => ({ key, segments: [body.timeline.map((_, i) => [i, i === 0 ? 0 : metric(key)])],
    count: body.timeline.length, missing: 0, lastAt: body.timeline.at(-1), lastPct: body.timeline.length > 1 ? metric(key) : 0, meta: {} })), issues: [] };
}
async function indexData(req) {
  const key = req.route.split('/')[3], board = boards.find(row => boardKey(row) === key);
  if (req.route.endsWith('/daily-returns')) return jsonResponse({ key, rows: dates.map(date => ({ date, returnPct: 1 })), meta: { adjustmentKey: 'none' } });
  const data = await allTimeframesFixture({ ...req, route: '/api/stocks/000001' }).json();
  return jsonResponse({ ...data, ...board, key, bars: data.bars.map(bar => bar.map((value, i) => i >= 2 && i <= 5 ? value * 10 : value)),
    meta: { ...data.meta, instrumentType: board.category === '概念' ? 'concept-index' : 'industry-index', adjustmentKey: 'none', adjustment: '指数点位（不复权）', volumeUnit: '原始量' } });
}
function fixture(req) {
  if (req.route === '/api/board-indices') return jsonResponse({ indices: boards, meta: {} });
  if (/^\/api\/(industry-indices|board-indices)\/index-/.test(req.route)) return indexData(req);
  if (req.route === '/api/stock-comparison/query') return jsonResponse(curves(req.body));
  if (req.route === '/api/stock-comparison/recent') {
    const data = comparisonRecentResult(req.body);
    data.rows.forEach(row => { row.returnPct = metric(row.key); for (const range of Object.values(row.ranges)) range.returnPct = metric(row.key); });
    return jsonResponse(data);
  }
  return allTimeframesFixture(req);
}
function create(t, intercept, storage = {}) {
  const ui = setup(t, req => intercept?.(req) || fixture(req), null, storage);
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  ui.window.HTMLCanvasElement.prototype.getContext = () => drawing;
  return ui;
}
const ready = ui => waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false');
const processed = (ui, count) => waitFor(() => ui.$('#stock-comparison').dataset.processed === String(count) && ui.$('#stock-comparison').getAttribute('aria-busy') === 'false');
const settings = ui => JSON.parse(savedPreferences(ui)['kline30.page-preferences.v1']);
const change = (ui, selector, value) => { ui.$(selector).value = value; ui.$(selector).dispatchEvent(new ui.window.Event('change', { bubbles: true })); };

test('current-list markers use only stocks retained by the mixed index comparison and object filter', async t => {
  const storage = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day', view: 'comparison',
    comparisonAddedStocks: ['000001'], filters: { category: 'conceptIndices', market: 'all' },
    comparisonFilter: { enabled: true, start: dates[0], end: dates.at(-1), change: { enabled: true, min: -9, max: 6 },
      amplitude: { enabled: false, min: null, max: null, mode: 'amplitude' } } }) };
  const ui = create(t, req => {
    if (req.route === '/api/stock-comparison/filter-metrics') return jsonResponse({ start: req.body.start, end: req.body.end, period: req.body.period,
      adjust: req.body.adjust, calendar: '共同日历', rows: req.body.codes.map(key => ({ key, returnPct: metric(key), amplitude: null, maxAmplitude: null, avgAmplitude: null,
        reasons: { returnPct: '', amplitude: '', maxAmplitude: '', avgAmplitude: '' }, coverage: {} })) });
    if (req.route === '/api/indicator-stats/jobs') return jsonResponse({ id: 'scope-check', status: 'failed', error: '仅验证请求范围' });
  }, storage);
  await ready(ui); await processed(ui, 2);
  assert.deepEqual([...ui.window.document.querySelectorAll('[data-comparison-row]')].map(row => row.dataset.comparisonRow).sort(), ['000001','index-sh-880501']);
  change(ui, '[data-stat-marker-scope]', 'list'); ui.$('[data-chart-statistics]').click();
  await waitFor(() => ui.requests.some(req => req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'chart-markers'));
  assert.deepEqual(ui.requests.find(req => req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'chart-markers').body.codes, ['000001']);
  assert.deepEqual(ui.errors, []);
});
async function open(ui) { await ready(ui); ui.$('[data-view="comparison"]').click(); await processed(ui, 2); }
async function add(ui, type, key) {
  if (!ui.$('#comparison-add-dialog').open) ui.$('[data-comparison-add]').click();
  change(ui, '#comparison-add-type', type);
  await waitFor(() => ui.$(`[data-comparison-add-key="${key}"]`));
  ui.$(`[data-comparison-add-key="${key}"]`).click();
}

test('industry and concept lists compare all indices, sort, highlight and use point information', async t => {
  const ui = create(t); await open(ui); const anchor = ui.$('.stock-view');
  ui.$('[data-category="conceptIndices"]').click(); await processed(ui, 2);
  await waitFor(() => ui.$('[data-comparison-row="index-sh-880501"] [data-comparison-return="recent3"]')?.textContent === '-8.00%');
  ui.$('[data-comparison-sort-column="recent3"]').click();
  assert.equal(ui.$('.stock-nav').dataset.key, 'index-sh-880502');
  ui.$('[data-comparison-row="index-sh-880501"] [data-comparison-return="recent6"]').click();
  await waitFor(() => ui.$('[data-comparison-info-status]').textContent === '所选概念指数行情');
  assert.equal(ui.$('[data-comparison-price]').nextElementSibling.textContent, '点');
  assert.equal(ui.$('[data-comparison-info-ohlc]').previousElementSibling.textContent, '开高低收 / 点');
  assert.equal(ui.$('[data-comparison-info-volume]').previousElementSibling.textContent, '成交量 / 原始量');
  assert.equal(ui.$('.stock-view'), anchor); assert.equal(ui.$('#stock-comparison').getAttribute('aria-label'), '概念指数对比');
  const colors = [...ui.window.document.querySelectorAll('[data-comparison-row] .comparison-color')].map(node => node.style.background);
  assert.equal(new Set(colors).size, 2); assert.ok(colors.every(value => value && !value.includes('NaN')));
  ui.$('[data-view="chart"]').click(); await waitFor(() => ui.$('.stock-view')?.stockData.key === 'index-sh-880501');
  assert.equal(ui.$('#adjustment').disabled, true); assert.equal(ui.$('#adjustment').value, 'none');
  assert.equal(ui.$('[data-stock-industry]').textContent, '概念指数：人工智能');
  ui.$('[data-view="comparison"]').click(); await processed(ui, 2);
  assert.ok(ui.requests.some(req => req.route === '/api/stock-comparison/recent' && req.body.reference === 'index-sh-880501'));
  assert.ok(ui.requests.filter(req => req.route.startsWith('/api/board-indices/index-')).every(req => new URL(req.url, 'http://local').searchParams.get('adjust') === 'none'));
  assert.deepEqual(ui.errors, []);
});

test('mixed additions persist through categories and markets, deduplicate, remove and clear', async t => {
  const ui = create(t); await open(ui);
  await add(ui, 'industryIndices', 'index-sh-881001'); await processed(ui, 3);
  await add(ui, 'conceptIndices', 'index-sh-880501'); await processed(ui, 4);
  assert.equal(ui.$('[data-comparison-add-key="index-sh-880501"]').disabled, true);
  assert.equal(ui.$('#adjustment').disabled, false);
  assert.equal(ui.$('#stock-comparison').getAttribute('aria-label'), '混合对比');
  ui.$('#comparison-add-close').click();
  for (const category of ['industryIndices', 'conceptIndices', 'all']) {
    ui.$(`[data-category="${category}"]`).click(); await processed(ui, category === 'all' ? 4 : 3);
    assert.deepEqual(settings(ui).comparisonAddedStocks, ['index-sh-881001', 'index-sh-880501']);
  }
  ui.$('[data-market="sh"]').click(); await processed(ui, 2);
  ui.$('[data-comparison-remove-key="index-sh-881001"]').click(); await processed(ui, 1);
  ui.$('#comparison-added-clear').click(); await processed(ui, 0);
  assert.deepEqual(settings(ui).comparisonAddedStocks, []);
  assert.deepEqual(ui.errors, []);
});

test('mixed browser preferences and research schemes restore index selection and additions', async t => {
  const storage = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day', view: 'comparison',
    comparisonStock: 'index-sh-880501', comparisonAddedStocks: ['index-sh-881001', 'index-sh-880501', 'index-sh-999999'] }) };
  const ui = create(t, null, storage); await ready(ui); await processed(ui, 4);
  await waitFor(() => ui.$('.comparison-selected')?.dataset.comparisonRow === 'index-sh-880501');
  assert.deepEqual(settings(ui).comparisonAddedStocks, ['index-sh-881001', 'index-sh-880501']);
  ui.$('.scheme-name').value = '股票与指数'; ui.$('.scheme-save').click(); await waitFor(() => ui.$('.scheme-list').value);
  ui.$('#comparison-added-clear').click(); await processed(ui, 2);
  ui.$('.scheme-restore').click(); await processed(ui, 4);
  await waitFor(() => ui.$('.comparison-selected')?.dataset.comparisonRow === 'index-sh-880501');
  assert.deepEqual(settings(ui).comparisonAddedStocks, ['index-sh-881001', 'index-sh-880501']);
  assert.deepEqual(ui.errors, []);
});

test('index catalogue failure retries in the picker while stock additions remain available', async t => {
  let fail = true;
  const ui = create(t, req => req.route === '/api/board-indices' && fail ? new Response(JSON.stringify({ error: '目录不可用' }), { status: 422 }) : null);
  await open(ui); ui.$('[data-comparison-add]').click();
  await waitFor(() => ui.$('#comparison-add-status').textContent.includes('读取失败'));
  change(ui, '#comparison-add-type', 'stocks');
  assert.ok(ui.$('[data-comparison-add-key="000001"]'));
  fail = false; change(ui, '#comparison-add-type', 'conceptIndices'); ui.$('#comparison-add-refresh').click();
  await waitFor(() => ui.$('[data-comparison-add-key="index-sh-880501"]'));
  ui.$('[data-comparison-add-key="index-sh-880501"]').click(); await processed(ui, 3);
  assert.deepEqual(ui.errors, []);
});

test('late mixed scope and information results cannot replace the current index selection', async t => {
  let resolveOld;
  const held = new Promise(resolve => { resolveOld = resolve; });
  const ui = create(t, req => req.route === '/api/industry-indices/index-sh-881001' ? held : null);
  await open(ui); await add(ui, 'industryIndices', 'index-sh-881001'); await processed(ui, 3);
  await add(ui, 'conceptIndices', 'index-sh-880501'); await processed(ui, 4);
  await waitFor(() => ui.$('[data-comparison-info-title]').textContent.includes('880501'));
  resolveOld(await fixture({ route: '/api/industry-indices/index-sh-881001', url: '/api/industry-indices/index-sh-881001?period=30&adjust=none' }));
  await new Promise(resolve => ui.window.requestAnimationFrame(resolve));
  assert.ok(ui.$('[data-comparison-info-title]').textContent.includes('880501'));
  assert.deepEqual(ui.errors, []);
});

test('pure index scopes can keep a stock as manual comparison and enable only its adjustment', async t => {
  const ui = create(t); await open(ui);
  ui.$('[data-category="conceptIndices"]').click(); await processed(ui, 2);
  assert.equal(ui.$('#adjustment').disabled, true);
  await add(ui, 'stocks', '000001'); await processed(ui, 3);
  assert.equal(ui.$('#adjustment').disabled, false); assert.equal(ui.$('#adjustment').value, 'qfq');
  change(ui, '#adjustment', 'hfq'); await processed(ui, 3);
  await waitFor(() => ui.requests.some(req => req.route === '/api/stock-comparison/query' && req.body.adjust === 'hfq'));
  ui.$('[data-comparison-row="index-sh-880501"]').click();
  await waitFor(() => ui.$('[data-comparison-info-title]').textContent.includes('880501'));
  assert.ok(ui.requests.filter(req => req.route.startsWith('/api/board-indices/index-')).every(req => new URL(req.url, 'http://local').searchParams.get('adjust') === 'none'));
  assert.deepEqual(ui.errors, []);
});

test('fullscreen reuses selected index information and restores it without new data requests', async t => {
  const ui = create(t); await open(ui); await add(ui, 'conceptIndices', 'index-sh-880501'); await processed(ui, 3);
  await waitFor(() => ui.$('[data-comparison-info-status]').textContent === '所选概念指数行情');
  const panel = ui.$('.comparison-panel'), reading = ui.$('.comparison-information'), before = ui.requests.length;
  Object.defineProperty(ui.window.document, 'fullscreenElement', { configurable: true, value: panel });
  ui.window.document.dispatchEvent(new ui.window.Event('fullscreenchange'));
  assert.equal(reading.parentElement, panel);
  assert.ok(reading.querySelector('[data-comparison-info-title]').textContent.includes('880501'));
  Object.defineProperty(ui.window.document, 'fullscreenElement', { configurable: true, value: null });
  ui.window.document.dispatchEvent(new ui.window.Event('fullscreenchange'));
  assert.equal(reading.parentElement, ui.$('#chart-information'));
  assert.equal(ui.requests.length, before); assert.deepEqual(ui.errors, []);
});
