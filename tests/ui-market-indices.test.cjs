const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, allTimeframesFixture, dates, year } = require('./ui-fixture.cjs');

const boards = [
  { id: 'sh:000001', name: '上证指数', code: '000001.SH', exchange: 'sh', category: '主要指数', hasDailyData: true, hasMinuteData: true },
  { id: 'sh:880008', name: '全Ａ等权', code: '880008.SH', exchange: 'sh', category: '主要指数', searchKeys: ['quanadengquan', 'qadq'], hasDailyData: true, hasMinuteData: false },
  { id: 'sh:880009', name: '全Ａ中位', code: '880009.SH', exchange: 'sh', category: '主要指数', aliases: ['全A中位数'], searchKeys: ['quanazhongweishu', 'qazws'], hasDailyData: false, hasMinuteData: false },
  { id: 'sz:399001', name: '深证成指', code: '399001.SZ', exchange: 'sz', category: '主要指数', hasDailyData: true, hasMinuteData: true },
  { id: 'bj:899050', name: '北证50', code: '899050.BJ', exchange: 'bj', category: '主要指数', hasDailyData: true, hasMinuteData: false },
  { id: 'sh:881001', name: '煤炭', code: '881001.SH', exchange: 'sh', category: '行业' },
  { id: 'sh:880501', name: '概念甲', code: '880501.SH', exchange: 'sh', category: '概念' }
];
function fixture(req) {
  if (req.route === '/api/board-indices') return jsonResponse({ indices: boards, meta: {} });
  if (req.route.startsWith('/api/board-indices/index-')) {
    const key = req.route.split('/')[3], period = new URL(req.url, 'http://localhost').searchParams.get('period') || 'day';
    const board = boards.find(row => 'index-' + row.id.replace(':', '-') === key);
    const meta = { period, adjustmentKey: 'none', instrumentType: 'market-index', volumeUnit: '原始量', adjustment: '指数点位（不复权）' };
    if (req.route.endsWith('/daily-returns')) return jsonResponse({ key, rows: dates.map(date => ({ date, returnPct: 1 })), meta });
    return jsonResponse({ ...board, key, bars: board.hasDailyData ? dates.map((date, i) => [date, '15:00', 100 + i, 102 + i, 99 + i, 101 + i, 1000]) : [], meta });
  }
  if (req.route === '/api/stock-comparison/query') return jsonResponse({ series: req.body.codes.map(key => ({ key, segments: [req.body.timeline.map((_, i) => [i, i])], count: req.body.timeline.length, missing: 0, lastPct: 9, meta: {} })), issues: [] });
  return allTimeframesFixture(req);
}
const ready = ui => ui.$('.stock-view') && ui.$('#app').getAttribute('aria-busy') === 'false';
const change = (ui, selector, value, event = 'change') => { ui.$(selector).value = value; ui.$(selector).dispatchEvent(new ui.window.Event(event, { bubbles: true })); };
async function open(ui) {
  await waitFor(() => ready(ui));
  ui.$('[data-category="marketIndices"]').click();
  await waitFor(() => ui.$('.stock-nav[data-key="index-sh-880008"]'));
}

test('market list includes equal weight and median, filters markets and opens raw point charts', async t => {
  const ui = setup(t, fixture, null);
  await open(ui);
  assert.equal(ui.window.document.querySelectorAll('.market-index-row').length, 5);
  assert.equal(ui.$('.market-index-row .favorite-toggle'), null);
  assert.equal(ui.$('.nav-heading h2').textContent, '股票列表');
  assert.equal(ui.$('#market-counts').textContent, '沪 3 · 深 1 · 北 1');
  assert.equal(ui.$('#reload-industry-indices').textContent, '刷新大盘指数');
  change(ui, '#stock-search', '中位数', 'input');
  assert.equal(ui.$('.stock-nav').dataset.key, 'index-sh-880009');
  change(ui, '#stock-search', 'qadq', 'input');
  assert.equal(ui.$('.stock-nav').dataset.key, 'index-sh-880008');
  ui.$('.stock-nav').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === 'index-sh-880008');
  assert.equal(ui.$('.stock-view').stockData.meta.period, 'day');
  assert.equal(ui.$('#adjustment').value, 'none');
  assert.equal(ui.$('#adjustment').disabled, true);
  assert.equal(ui.$('[data-stock-industry]').textContent, '大盘指数：全Ａ等权');
  assert.ok(ui.requests.some(req => req.route === '/api/board-indices/index-sh-880008/daily-returns'));
  change(ui, '#fallback-chart-period', 'week');
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.meta.period === 'week');
  change(ui, '#stock-search', '', 'input');
  ui.$('[data-market="bj"]').click();
  assert.equal(ui.$('.stock-nav').dataset.key, 'index-bj-899050');
  ui.$('[data-market="all"]').click(); ui.$('[data-category="all"]').click();
  ui.$('.stock-nav[data-key="000002"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === '000002');
  assert.equal(ui.$('#adjustment').value, 'qfq'); assert.equal(ui.$('#adjustment').disabled, false);
  assert.ok(ui.requests.filter(req => req.route.startsWith('/api/board-indices/index-')).every(req => new URL(req.url, 'http://local').searchParams.get('adjust') === 'none'));
  assert.deepEqual(ui.errors, []);
});

test('market preferences and research schemes restore and missing median prices stay empty', async t => {
  const saved = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: 'index-sh-880008', adjustment: 'hfq', period: 'day', filters: { category: 'marketIndices', market: 'all' } }) };
  const ui = setup(t, fixture, null, saved);
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === 'index-sh-880008');
  ui.$('.scheme-name').value = '大盘指数研究'; ui.$('.scheme-save').click();
  await waitFor(() => ui.$('.scheme-list').value);
  ui.$('.stock-nav[data-key="index-sh-880009"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === 'index-sh-880009');
  assert.match(ui.$('.stock-view').textContent, /暂无日线/);
  ui.$('[data-category="all"]').click(); ui.$('.stock-nav[data-key="000002"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === '000002');
  assert.equal(ui.$('#adjustment').value, 'hfq');
  ui.$('.scheme-restore').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === 'index-sh-880008');
  assert.equal(ui.$('[data-category="marketIndices"]').getAttribute('aria-pressed'), 'true');
  assert.ok(ui.requests.filter(req => Array.isArray(req.body.codes) && !req.route.includes('stock-comparison')).every(req => req.body.codes.every(key => /^\d{6}$/.test(key))));
  assert.deepEqual(ui.errors, []);
});

test('stale market chart responses cannot overwrite a later stock selection', async t => {
  let resolveOld;
  const old = new Promise(resolve => { resolveOld = resolve; });
  const ui = setup(t, req => req.route === '/api/board-indices/index-sh-880008' ? old : fixture(req), null);
  await open(ui);
  ui.$('.stock-nav[data-key="index-sh-880008"]').click();
  await waitFor(() => ui.requests.some(req => req.route === '/api/board-indices/index-sh-880008'));
  ui.$('[data-category="all"]').click(); ui.$('.stock-nav[data-key="000002"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === '000002');
  resolveOld(fixture({ route: '/api/board-indices/index-sh-880008', url: '/api/board-indices/index-sh-880008?period=day' }));
  await new Promise(resolve => ui.window.requestAnimationFrame(resolve));
  assert.equal(ui.$('.stock-view').stockData.key, '000002');
  assert.deepEqual(ui.errors, []);
});

test('market indices can be added to stock comparisons and retained across lists', async t => {
  const ui = setup(t, fixture, null);
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  ui.window.HTMLCanvasElement.prototype.getContext = () => drawing;
  await waitFor(() => ready(ui));
  ui.$('[data-view="comparison"]').click();
  await waitFor(() => ui.$('[data-comparison-add]'));
  ui.$('[data-comparison-add]').click();
  change(ui, '#comparison-add-type', 'marketIndices');
  await waitFor(() => ui.$('[data-comparison-add-key="index-sh-880008"]'));
  ui.$('[data-comparison-add-key="index-sh-880008"]').click();
  await waitFor(() => ui.$('[data-comparison-row="index-sh-880008"]'));
  assert.match(ui.$('[data-comparison-add-key="index-sh-880008"]').parentElement.textContent, /大盘指数/);
  ui.$('#comparison-add-close').click();
  ui.$('[data-market="sh"]').click();
  await waitFor(() => ui.$('#stock-comparison').dataset.processed === '1');
  assert.equal(ui.$('#stock-comparison').getAttribute('aria-label'), '大盘指数对比');
  assert.match(ui.$('[data-comparison-status]').textContent, /已处理 1 \/ 1 项/);
  ui.$('[data-comparison-row="index-sh-880008"] [data-comparison-return="recent3"]').click();
  await waitFor(() => ui.$('[data-comparison-info-status]').textContent === '所选大盘指数行情');
  assert.equal(ui.$('[data-comparison-price]').nextElementSibling.textContent, '点');
  const prefs = JSON.parse(ui.window.localStorage.getItem('kline30.page-preferences.v1'));
  assert.deepEqual(prefs.comparisonAddedStocks, ['index-sh-880008']);
  assert.deepEqual(ui.errors, []);
});
