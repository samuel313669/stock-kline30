const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, year, dates, jsonResponse, allTimeframesFixture, rangeReturnFixture, markerFixture } = require('./ui-fixture.cjs');

const groups = { industry: [{ id: 'industry:X12', name: '大类', section: '行业大类', codes: ['000001', '000002'] },
  { id: 'industry:X1234', name: '标准行业', section: '行业', codes: ['000001', '000002'] },
  { id: 'industry:X123456', name: '细分', section: '细分行业', codes: ['000001'] }], concept: [], board: [], style: [] };
function storage() {
  let settings = indicators.defaults();
  settings = indicators.updateSubPane(settings, 3, { subIndicator: 'industryChange', visible: true });
  settings = indicators.updateSubPane(settings, 4, { subIndicator: 'industryAmplitude', visible: true });
  settings.subPanes[0].visible = false;
  return { 'kline30.chart-indicators.v3': JSON.stringify(settings),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day', adjustment: 'none' }) };
}
function result(name = '标准行业') {
  const group = (amplitude = false) => ({ eligible: amplitude ? 1 : 2, missing: amplitude ? 1 : 0, total: 2,
    counts: amplitude ? { amplitude: [1, 1, 1, 0, 0] } : { up: [1, 1, 0, 0, 0], down: [1, 0, 0, 0, 0] },
    rates: amplitude ? { amplitude: [100, 100, 100, 0, 0] } : { up: [50, 50, 0, 0, 0], down: [50, 0, 0, 0, 0] } });
  return { memberTotal: 2, industry: { id: 'industry:X1234', name }, series: dates.map(date => ({ point: date + ' 15:00', at: date + ' 15:00', change: group(), amplitude: group(true) })) };
}
const ready = ui => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false';
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));

test('industry classification loads asynchronously; both panes share one task and retain independent coverage on cursor moves', async t => {
  let resolveGroups, groupCalls = 0;
  const pending = new Promise(resolve => { resolveGroups = resolve; });
  const ui = setup(t, req => {
    if (req.route === '/api/groups') return ++groupCalls === 1 ? pending : jsonResponse({ groups, meta: {} });
    if (req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'industry-breadth') return jsonResponse({ id: 'industry', version: 'industry', status: 'complete' });
    if (req.route === '/api/indicator-stats/query' && req.body.consumer === 'industry-breadth') return jsonResponse(result());
    return allTimeframesFixture(req);
  }, null, storage());
  await waitFor(() => ready(ui));
  assert.match(ui.$('[data-stock-industry]').textContent, /加载中/);
  resolveGroups(jsonResponse({ groups, meta: {} }));
  await waitFor(() => ui.$('[data-industry-bar-index]'));
  assert.equal(ui.$('[data-stock-industry]').textContent, '所属行业：标准行业');
  assert.equal(ui.requests.filter(req => req.body.consumer === 'industry-breadth' && req.route.endsWith('/jobs')).length, 1);
  assert.match(ui.$('[data-tooltip-sub-pane="3"]').textContent, /覆盖 2 \/ 2只/);
  assert.match(ui.$('[data-tooltip-sub-pane="4"]').textContent, /覆盖 1 \/ 2只.*缺失 1只/s);
  assert.equal(ui.$('[data-industry-direction="down"]').getAttribute('height') > 0, true);
  const reads = ui.requests.length;
  ui.$('.chart-scroll').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await frame(ui);
  assert.equal(ui.requests.length, reads);
  ui.$('.scheme-name').value = '行业副图'; ui.$('.scheme-save').click();
  ui.$('.stock-view [data-toggle-sub-pane="3"]').click(); await frame(ui);
  ui.$('.scheme-restore').click();
  await waitFor(() => ui.$('[data-sub-indicator="industryChange"]') && ui.$('[data-industry-bar-index]'));
  assert.equal(ui.$('[data-stock-industry]').textContent, '所属行业：标准行业');
  assert.deepEqual(ui.errors, []);
});

test('failed classification, unclassified stocks and no prices have explicit industry states without starting tasks', async t => {
  for (const [name, classifications, noPrices] of [
    ['读取失败', new Response(JSON.stringify({ error: '分类失败' }), { status: 422 }), false],
    ['未分类', jsonResponse({ groups: { ...groups, industry: [] }, meta: {} }), false],
    ['标准行业', jsonResponse({ groups, meta: {} }), true]
  ]) {
    const ui = setup(t, req => {
      if (req.route === '/api/groups') return classifications;
      if (noPrices && /^\/api\/stocks\/\d{6}$/.test(req.route)) return jsonResponse({ key: '000001', code: '000001.SZ', name: '股票甲', bars: [], meta: { period: 'day' } });
      return allTimeframesFixture(req);
    }, null, storage());
    await waitFor(() => ui.$('[data-stock-industry]')?.textContent.includes(name));
    assert.equal(ui.requests.some(req => req.body.consumer === 'industry-breadth'), false);
    if (noPrices) assert.match(ui.$('.chart-information-content').textContent, /暂无日线行情/);
    assert.deepEqual(ui.errors, []);
  }
});

test('superseded task creation is cancelled and cannot replace the new stock result; cache restoration updates industry', async t => {
  let resolveOld, started = 0;
  const pending = new Promise(resolve => { resolveOld = resolve; });
  const ui = setup(t, req => {
    if (req.route === '/api/groups') return jsonResponse({ groups, meta: {} });
    if (req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'industry-breadth') {
      started++;
      return started === 1 ? pending : jsonResponse({ id: 'new', version: 'new', status: 'complete' });
    }
    if (req.route === '/api/indicator-stats/query' && req.body.consumer === 'industry-breadth') return jsonResponse(result('新行业结果'));
    if (req.route.endsWith('/cancel')) return jsonResponse({ status: 'cancelled' });
    return allTimeframesFixture(req);
  }, null, storage());
  await waitFor(() => started === 1);
  ui.$('.stock-nav[data-key="000002"]').click();
  await waitFor(() => ui.$('.stock-view').stockData.key === '000002' && ready(ui));
  assert.equal(started, 1, 'new creation waits for the superseded response and cancellation');
  resolveOld(jsonResponse({ id: 'old', status: 'running' }));
  await waitFor(() => ui.requests.some(req => req.route.endsWith('/old/cancel')));
  await waitFor(() => ui.$('[data-tooltip-sub-pane="3"]')?.textContent.includes('新行业结果'));
  assert.match(ui.$('[data-tooltip-sub-pane="3"]').textContent, /新行业结果/);
  ui.$('.stock-nav[data-key="000001"]').click();
  await waitFor(() => ui.$('.stock-view').stockData.key === '000001' && ready(ui));
  assert.equal(ui.$('[data-stock-industry]').textContent, '所属行业：标准行业');
  assert.deepEqual(ui.errors, []);
});

test('whole history summaries stay available and cached while Top, cursor, window and duplicate pane filters change', async t => {
  let settings = indicators.defaults();
  settings = indicators.updateSubPane(settings, 2, { visible: true });
  settings = indicators.updateSubPane(settings, 4, { subIndicator: 'changeAmplitude', visible: true, changeAmplitudeTop: { mode: 'up', percent: 10 } });
  const saved = storage(); saved['kline30.chart-indicators.v3'] = JSON.stringify(indicators.activateSubPane(settings, 2));
  const ui = setup(t, rangeReturnFixture, null, saved);
  await waitFor(() => ready(ui));
  const group = () => ui.$('[data-tooltip-sub-pane="2"]');
  const original = group().summarySub.overallStatistics;
  const duplicate = ui.$('[data-tooltip-sub-pane="4"]').summarySub.overallStatistics;
  assert.deepEqual(duplicate, original);
  assert.notEqual(duplicate, original, 'whole-history caches are isolated by pane number');
  assert.ok(group().querySelector('[data-change-summary="整体"]'));
  assert.ok(group().querySelector('[data-top-disabled]'));
  const mode = ui.$('.change-amplitude-top-mode'); mode.value = 'both'; mode.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await frame(ui);
  const input = ui.$('.change-amplitude-top-percent'); input.value = '20'; input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  await frame(ui);
  ui.$('.range-preset[data-days="5"]').click(); await frame(ui);
  assert.equal(group().summarySub.overallStatistics, original);
  assert.equal(ui.$('[data-tooltip-sub-pane="4"]').summarySub.overallStatistics, duplicate);
  const sub = group().summarySub;
  assert.equal(sub.topStatistics.count, sub.histogram.filter(Number.isFinite).length);
  assert.equal(sub.topStatistics.segments.up.reduce((n, row) => n + row.count, 0), sub.topStatistics.up.count);
  assert.deepEqual(ui.errors, []);
});
