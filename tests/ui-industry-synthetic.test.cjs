const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, allTimeframesFixture, comparisonRecentResult, dates, year } = require('./ui-fixture.cjs');
const original = { id: 'sh:881001', name: '原始行业', code: '881001.SH', exchange: 'sh', category: '行业' };
const synthetic = Array.from({ length: 65 }, (_, i) => ['equal', 'median'].map(method => ({
  id: `index-industry-${method}-X${1000 + i}`, name: `行业${i} · ${method === 'equal' ? '等权' : '中位数'}`,
  industryId: `industry:X${1000 + i}`, category: '行业', synthetic: true, calculationMethod: method,
  industryLevel: i % 2 ? '行业' : '行业大类', memberTotal: 3, code: null, exchange: null, searchKeys: [`hangye${i}`]
}))).flat();
function fixture(req) {
  const query = new URL(req.url, 'http://localhost').searchParams;
  if (req.route === '/api/board-indices') return jsonResponse({ indices: [original, ...synthetic], meta: {
    industryBaselineDate: dates[0], industryCalendar: dates, industryCalendarSource: '上证指数'
  } });
  if (req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'industry-index') return jsonResponse({
    id: 'synth-' + req.body.baselineDate, status: 'complete', processed: 3, total: 3, phase: '行业指数计算完成'
  });
  if (req.route === '/api/stock-comparison/query') return jsonResponse({ baselineAt: req.body.timeline[0], period: req.body.period,
    series: req.body.codes.map(key => ({ key, segments: [req.body.timeline.map((_, index) => [index, index])],
      count: req.body.timeline.length, missing: 0, sampled: false, lastAt: req.body.timeline.at(-1), lastPct: req.body.timeline.length - 1 })), issues: [], processed: req.body.codes.length });
  if (req.route === '/api/stock-comparison/recent') return jsonResponse(comparisonRecentResult(req.body));
  if (req.route.startsWith('/api/board-indices/index-industry-')) {
    const board = synthetic.find(row => row.id === req.route.split('/')[3]);
    const baselineDate = query.get('baselineDate');
    const period = query.get('period') || 'day';
    const rows = dates.filter(date => date >= baselineDate);
    const meta = { synthetic: true, period, industryLevel: board.industryLevel, memberTotal: 3, baselineDate,
      calculationMethod: board.calculationMethod, adjustmentKey: 'none', instrumentType: 'industry-index',
      volumeUnit: '股', notice: '成分股归一化价格合成K线；有效样本变化可能影响指数点位。' };
    if (req.route.endsWith('/daily-returns')) return jsonResponse({ key: board.id, name: board.name, code: null,
      rows: rows.map(date => ({ date, returnPct: 1 })), meta });
    const bars = rows.map((date, i) => [date, '15:00', 1000 + i * 10, 1020 + i * 10, 980 + i * 10, 1000 + i * 10, 1000, 2000]);
    return jsonResponse({ ...board, key: board.id, bars, meta, coverage: rows.map(date => ({ date, eligible: 2, missing: 1, total: 3,
      issues: [{ key: '000003', name: '成员丙', reason: '缺少复权因子' }] })) });
  }
  return allTimeframesFixture(req);
}
const ready = ui => ui.$('.stock-view') && ui.$('#app').getAttribute('aria-busy') === 'false';
const change = (ui, selector, value) => { ui.$(selector).value = value; ui.$(selector).dispatchEvent(new ui.window.Event('change', { bubbles: true })); };
async function open(ui) {
  await waitFor(() => ready(ui));
  ui.$('[data-category="industryIndices"]').click();
  await waitFor(() => ui.$('.stock-nav[data-key="index-sh-881001"]'));
  change(ui, '#industry-index-type', 'equal');
  await waitFor(() => ui.$('.stock-nav[data-key="index-industry-equal-X1000"]'));
}

test('synthetic lists search/page across markets, retain the applied date and open coverage with minutes disabled', async t => {
  const ui = setup(t, fixture, null);
  await open(ui);
  assert.equal(ui.$('#stock-count').textContent, '65');
  assert.equal(ui.$('#nav-page').textContent, '1 / 2');
  assert.equal(ui.$('.market-tabs').hidden, true);
  ui.$('#nav-next').click(); assert.equal(ui.$('#nav-page').textContent, '2 / 2');
  ui.$('#stock-search').value = 'hangye64'; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input'));
  assert.equal(ui.window.document.querySelectorAll('.stock-nav').length, 1, 'list search retains the selected equal-weight method');
  ui.$('.stock-nav[data-key="index-industry-equal-X1064"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === 'index-industry-equal-X1064');
  assert.equal(ui.$('[data-period="30"]').disabled, true);
  assert.equal(ui.$('#fallback-chart-period option[value="30"]').disabled, true);
  assert.match(ui.$('.industry-index-coverage').textContent, /2 \/ 1/);
  assert.match(ui.$('.industry-index-coverage').textContent, /缺少复权因子/);
  ui.$('#industry-baseline-date').value = `${year}-01-04`; ui.$('#apply-industry-baseline').click();
  assert.match(ui.$('#industry-baseline-status').textContent, /已应用日期保持不变/);
  assert.equal(ui.$('.stock-view').stockData.meta.baselineDate, dates[0]);
  ui.$('#industry-baseline-date').value = dates[2]; ui.$('#apply-industry-baseline').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.meta.baselineDate === dates[2]);
  ui.$('.range-preset').click();
  assert.equal(ui.$('#industry-baseline-date').value, dates[2]);
  change(ui, '#industry-index-type', 'median');
  ui.$('#stock-search').value = ''; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input'));
  ui.$('.stock-nav[data-key="index-industry-median-X1000"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === 'index-industry-median-X1000');
  assert.equal(ui.$('.stock-view').stockData.meta.baselineDate, dates[2]);
  change(ui, '#industry-index-type', 'original');
  assert.equal(ui.$('.market-tabs').hidden, false);
  assert.deepEqual(ui.errors, []);
});

test('synthetic selection, list type, market preference and applied date restore in preferences and schemes', async t => {
  const saved = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: 'index-industry-equal-X1000',
    period: 'day', adjustment: 'qfq', industryIndex: { type: 'equal', baselineDate: dates[1] },
    filters: { category: 'industryIndices', market: 'bj' } }) };
  const ui = setup(t, fixture, null, saved);
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === 'index-industry-equal-X1000');
  assert.equal(ui.$('#industry-index-type').value, 'equal');
  assert.equal(ui.$('#industry-baseline-date').value, dates[1]);
  assert.equal(ui.$('#stock-count').textContent, '65');
  ui.$('.scheme-name').value = '固定行业基期'; ui.$('.scheme-save').click();
  await waitFor(() => ui.$('.scheme-list').value);
  change(ui, '#industry-index-type', 'original');
  assert.equal(ui.$('[data-market="bj"]').getAttribute('aria-pressed'), 'true');
  ui.$('#industry-baseline-date').value = dates[3]; ui.$('#apply-industry-baseline').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.meta.baselineDate === dates[3]);
  ui.$('.scheme-restore').click();
  await waitFor(() => ready(ui) && ui.$('#industry-index-type').value === 'equal' && ui.$('.stock-view').stockData.meta.baselineDate === dates[1]);
  const prefs = JSON.parse(ui.window.localStorage.getItem('kline30.page-preferences.v1'));
  assert.equal(prefs.industryIndex.baselineDate, dates[1]);
  assert.deepEqual(ui.errors, []);
});

test('a late synthetic response for an old baseline cannot replace the applied baseline', async t => {
  let resolveOld;
  const pending = new Promise(resolve => { resolveOld = resolve; });
  const ui = setup(t, req => req.route === '/api/board-indices/index-industry-equal-X1000' && new URL(req.url, 'http://localhost').searchParams.get('baselineDate') === dates[0] ? pending : fixture(req), null);
  await open(ui);
  ui.$('.stock-nav[data-key="index-industry-equal-X1000"]').click();
  await waitFor(() => ui.requests.some(req => req.route === '/api/board-indices/index-industry-equal-X1000'));
  ui.$('#industry-baseline-date').value = dates[2]; ui.$('#apply-industry-baseline').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.meta.baselineDate === dates[2]);
  resolveOld(fixture({ route: '/api/board-indices/index-industry-equal-X1000', url: '/api/board-indices/index-industry-equal-X1000?period=day&baselineDate=' + dates[0] }));
  await new Promise(resolve => ui.window.requestAnimationFrame(resolve));
  assert.equal(ui.$('.stock-view').stockData.meta.baselineDate, dates[2]);
  assert.deepEqual(ui.errors, []);
});

test('mixed comparison prepares both industry methods together, ranks, and reloads after baseline changes', async t => {
  const ui = setup(t, fixture, null, { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001',
    period: 'day', adjustment: 'none', comparisonAddedStocks: ['index-industry-equal-X1000', 'index-industry-median-X1000'],
    industryIndex: { type: 'original', baselineDate: dates[0] }, filters: { category: 'all', market: 'all' } }) });
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  ui.window.HTMLCanvasElement.prototype.getContext = () => drawing;
  await waitFor(() => ready(ui));
  ui.$('[data-view="comparison"]').click();
  await waitFor(() => ui.$('#stock-comparison').dataset.processed === '4' && ui.$('#stock-comparison').getAttribute('aria-busy') === 'false');
  assert.ok(ui.requests.some(req => req.body.consumer === 'industry-index' && req.body.industryIds.length === 1));
  assert.ok(ui.requests.some(req => req.route === '/api/stock-comparison/query' && req.body.baselineDate === dates[0]));
  assert.equal(ui.$('[data-comparison-period="30"]').disabled, true);
  ui.$('[data-added-key="index-industry-median-X1000"]')?.click();
  const added = ui.window.document.querySelectorAll('#comparison-added-list button');
  for (const button of added) if (button.textContent.includes('中位数')) { button.click(); break; }
  ui.$('[data-category="industryIndices"]').click();
  change(ui, '#industry-index-type', 'equal');
  ui.$('#industry-baseline-date').value = dates[2]; ui.$('#apply-industry-baseline').click();
  await waitFor(() => ui.requests.some(req => req.route === '/api/stock-comparison/query' && req.body.baselineDate === dates[2]));
  assert.deepEqual(ui.errors, []);
});


test('global catalog search defers the default synthetic baseline until explicit confirmation', async t => {
  const ui = setup(t, fixture, null); await waitFor(() => ready(ui));
  ui.$('#stock-search').value = 'gpj'; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input'));
  ui.$('#toggle-global-search').click();
  const input = ui.$('#global-stock-search-input'); input.value = 'hangye0'; input.dispatchEvent(new ui.window.Event('input'));
  await waitFor(() => ui.$('.global-stock-result[data-key="index-industry-equal-X1000"]'));
  assert.equal(ui.$('#industry-baseline-date').value, '');
  assert.equal(ui.requests.filter(req => req.route.startsWith('/api/board-indices/index-industry-')).length, 0);
  ui.$('.global-stock-result[data-key="index-industry-equal-X1000"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === 'index-industry-equal-X1000');
  assert.equal(ui.$('.stock-view').stockData.meta.baselineDate, dates[0]);
  assert.equal(ui.$('#industry-baseline-date').value, dates[0]); assert.equal(ui.$('#stock-search').value, 'gpj');
  assert.equal(ui.$('#global-stock-search').hidden, true); assert.deepEqual(ui.errors, []);
});


test('mobile global comparison confirmation keeps the original sidebar when a synthetic result switches to daily bars', async t => {
  const ui = setup(t, fixture, null);
  ui.window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => {} });
  await waitFor(() => ready(ui)); ui.$('[data-view="comparison"]').click();
  await waitFor(() => ui.$('#stock-comparison').getAttribute('aria-busy') === 'false');
  ui.window.innerWidth = 390; ui.window.dispatchEvent(new ui.window.Event('resize'));
  ui.$('#toggle-left-sidebar').click(); ui.$('#stock-search').focus();
  ui.$('#stock-search').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  ui.$('#toggle-left-sidebar').click();
  ui.$('#toggle-global-search').click();
  const input = ui.$('#global-stock-search-input'); input.value = 'hangye0'; input.dispatchEvent(new ui.window.Event('input'));
  await waitFor(() => ui.$('.global-stock-result[data-key="index-industry-equal-X1000"]'));
  ui.$('.global-stock-result[data-key="index-industry-equal-X1000"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.meta.period === 'day');
  assert.equal(ui.$('#stock-navigation').hidden, false); assert.equal(ui.$('#global-stock-search').hidden, true);
  assert.equal(ui.window.document.body.dataset.workspaceView, 'comparison'); assert.deepEqual(ui.errors, []);
});
