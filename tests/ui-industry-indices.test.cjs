const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, allTimeframesFixture, dates, year } = require('./ui-fixture.cjs');
const boards = [
  { id: 'sh:881001', name: '煤炭', code: '881001.SH', exchange: 'sh', category: '行业', searchKeys: ['meitan', 'mt'], hasDailyData: true, hasMinuteData: false },
  { id: 'sh:880301', name: '煤炭（旧版）', code: '880301.SH', exchange: 'sh', category: '行业（旧版）', searchKeys: ['meitan', 'mt'], hasDailyData: false },
  { id: 'sh:000001', name: '上证指数', code: '000001.SH', exchange: 'sh', category: '主要指数' },
  { id: 'sh:880501', name: '概念甲', code: '880501.SH', exchange: 'sh', category: '概念' }
];
function fixture(req) {
  if (req.route === '/api/board-indices') return jsonResponse({ indices: boards, meta: {} });
  if (req.route.startsWith('/api/industry-indices/')) {
    const key = req.route.split('/')[3], period = new URL(req.url, 'http://localhost').searchParams.get('period') || 'day';
    const board = boards.find(row => 'index-' + row.id.replace(':', '-') === key);
    const meta = { period, adjustmentKey: 'none', instrumentType: 'industry-index', volumeUnit: '原始量', adjustment: '指数点位（不复权）' };
    if (req.route.endsWith('/daily-returns')) return jsonResponse({ key, rows: dates.map(date => ({ date, returnPct: 1 })), meta });
    return jsonResponse({ ...board, key, bars: key.endsWith('880301') ? [] : dates.map((date, i) => [date, '15:00', 100 + i, 102 + i, 99 + i, 101 + i, 1000]), meta });
  }
  return allTimeframesFixture(req);
}
const ready = ui => ui.$('.stock-view') && ui.$('#app').getAttribute('aria-busy') === 'false';
const change = (ui, selector, value) => { ui.$(selector).value = value; ui.$(selector).dispatchEvent(new ui.window.Event('change', { bubbles: true })); };
async function openList(ui) {
  await waitFor(() => ready(ui));
  ui.$('[data-category="industryIndices"]').click();
  await waitFor(() => ui.$('.stock-nav[data-key="index-sh-881001"]'));
}

test('industry list includes only industry sources, searches pinyin, opens unadjusted charts and restores stock adjustment', async t => {
  const ui = setup(t, fixture, null);
  await openList(ui);
  assert.equal(ui.window.document.querySelectorAll('.industry-index-row').length, 2);
  assert.equal(ui.$('.industry-index-row .favorite-toggle'), null);
  assert.equal(ui.$('#stock-count').textContent, '2');
  assert.equal(ui.$('.nav-heading h2').textContent, '股票列表');
  assert.equal(ui.$('#market-counts').textContent, '沪 2 · 深 0 · 北 0');
  ui.$('#stock-search').value = '881001'; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input'));
  await waitFor(() => ui.window.document.querySelectorAll('.stock-nav').length === 1);
  ui.$('#stock-search').value = 'mt'; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input'));
  await waitFor(() => ui.window.document.querySelectorAll('.stock-nav').length === 2);
  ui.$('.stock-nav[data-key="index-sh-881001"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === 'index-sh-881001');
  assert.equal(ui.$('.stock-view').stockData.meta.period, 'day');
  assert.equal(ui.$('#adjustment').value, 'none'); assert.equal(ui.$('#adjustment').disabled, true);
  assert.equal(ui.$('[data-stock-industry]').textContent, '行业指数：煤炭');
  assert.ok(ui.requests.some(req => req.route === '/api/industry-indices/index-sh-881001/daily-returns'));
  assert.ok(ui.requests.filter(req => req.route.startsWith('/api/industry-indices/')).every(req => new URL(req.url, 'http://localhost').searchParams.get('adjust') === 'none'));
  change(ui, '#fallback-chart-period', 'week');
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.meta.period === 'week');
  ui.$('#stock-search').value = ''; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input'));
  ui.$('[data-category="all"]').click(); ui.$('.stock-nav[data-key="000002"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === '000002');
  assert.equal(ui.$('#adjustment').value, 'qfq'); assert.equal(ui.$('#adjustment').disabled, false);
  assert.equal(ui.$('.nav-heading h2').textContent, '股票列表');
  assert.equal(ui.$('#market-counts').textContent, '沪 0 · 深 2 · 北 0');
  assert.deepEqual(ui.errors, []);
});

test('index selection restores from preferences and research schemes without entering stock scopes', async t => {
  const saved = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: 'index-sh-881001', adjustment: 'hfq', period: 'day', filters: { category: 'industryIndices', market: 'all' } }) };
  const ui = setup(t, fixture, null, saved);
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === 'index-sh-881001');
  ui.$('.scheme-name').value = '行业指数研究'; ui.$('.scheme-save').click();
  await waitFor(() => ui.$('.scheme-list').value);
  ui.$('[data-category="all"]').click(); ui.$('.stock-nav[data-key="000002"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === '000002');
  assert.equal(ui.$('#adjustment').value, 'hfq');
  ui.$('.scheme-restore').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === 'index-sh-881001');
  assert.equal(ui.$('[data-category="industryIndices"]').getAttribute('aria-pressed'), 'true');
  assert.ok(ui.requests.filter(req => Array.isArray(req.body.codes)).every(req => req.body.codes.every(key => /^\d{6}$/.test(key))));
  assert.deepEqual(ui.errors, []);
});

test('missing index prices are explicit and stale index responses cannot overwrite a stock selection', async t => {
  let resolveOld;
  const old = new Promise(resolve => { resolveOld = resolve; });
  const ui = setup(t, req => req.route === '/api/industry-indices/index-sh-881001' ? old : fixture(req), null);
  await openList(ui);
  ui.$('.stock-nav[data-key="index-sh-880301"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === 'index-sh-880301');
  assert.match(ui.$('.stock-view').textContent, /暂无日线/);
  ui.$('.stock-nav[data-key="index-sh-881001"]').click();
  await waitFor(() => ui.requests.some(req => req.route === '/api/industry-indices/index-sh-881001'));
  ui.$('[data-category="all"]').click(); ui.$('.stock-nav[data-key="000002"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === '000002');
  resolveOld(fixture({ route: '/api/industry-indices/index-sh-881001', url: '/api/industry-indices/index-sh-881001?period=day' }));
  await new Promise(resolve => ui.window.requestAnimationFrame(resolve));
  assert.equal(ui.$('.stock-view').stockData.key, '000002');
  assert.deepEqual(ui.errors, []);
});

test('industry catalogue failure can be retried without blocking stock navigation', async t => {
  let fail = true;
  const ui = setup(t, req => req.route === '/api/board-indices' && fail
    ? new Response(JSON.stringify({ error: '目录缺失' }), { status: 422 }) : fixture(req), null);
  await waitFor(() => ready(ui));
  ui.$('[data-category="industryIndices"]').click();
  await waitFor(() => ui.$('#industry-index-status').textContent.includes('读取失败'));
  fail = false;
  ui.$('#reload-industry-indices').click();
  await waitFor(() => ui.$('.stock-nav[data-key="index-sh-881001"]'));
  ui.$('[data-category="all"]').click();
  assert.ok(ui.$('.stock-nav[data-key="000001"]'));
  assert.deepEqual(ui.errors, []);
});
