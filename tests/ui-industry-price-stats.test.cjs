const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, dates, jsonResponse, allTimeframesFixture, savedPreferences, tradingStorage } = require('./ui-fixture.cjs');
const { data, fixture } = require('./list-price-stats-fixture.cjs');

const groups = { industry: [
  { id: 'industry:X12', name: '行业大类', section: '行业大类', codes: ['000001', '000002'] },
  { id: 'industry:X123456', name: '细分甲', section: '细分行业', codes: ['000001'] },
  { id: 'industry:X1234', name: '行业甲', section: '行业', codes: ['000003', '000001', '000003'] },
  { id: 'industry:Y1234', name: '行业乙', section: '行业', codes: ['000002', '000004', '000005'] }
], concept: [], board: [], style: [] };
function storage({ alias = false, list = false, windows, trading = false } = {}) {
  let settings = indicators.defaults();
  settings.subPanes.forEach(pane => { pane.visible = false; });
  settings = indicators.updateSubPane(settings, 3, { visible: true, subIndicator: 'industryPriceChange',
    ...(windows ? { listPriceStats: { ...indicators.listPriceStatsDefaults(), windows } } : {}) });
  if (alias) settings = indicators.updateSubPane(settings, 9, { visible: true, subIndicator: 'industryPriceChange' });
  if (list) settings = indicators.updateSubPane(settings, 4, { visible: true, subIndicator: 'listChange' });
  return { ...(trading ? tradingStorage() : {}), 'kline30.chart-indicators.v3': JSON.stringify(settings),
    ...(!trading ? { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) } : {}) };
}
function intercept(classifications = groups) {
  const price = fixture();
  return req => req.route === '/api/groups' ? jsonResponse({ groups: classifications, meta: {} }) : price(req);
}
const jobs = ui => ui.requests.filter(req => req.route.endsWith('/jobs') && req.body.consumer === 'list-breadth');
const detail = ui => ui.$('[data-tooltip-sub-pane="3"]')?.textContent || '';
const saved = ui => JSON.parse(ui.window.localStorage.getItem('kline30.chart-indicators.v3'));
const bars = ui => [...ui.window.document.querySelectorAll('.chart-svg [data-sub-pane="3"] [data-list-breadth-index]')];
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(() => ui.window.requestAnimationFrame(resolve)));
function change(ui, selector, value, type = 'change') {
  const input = ui.$(selector); input.value = value; input.dispatchEvent(new ui.window.Event(type, { bubbles: true })); return input;
}
function press(ui, key, options = {}) {
  ui.window.document.activeElement.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
}
function deferred() {
  let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve };
}

test('industry price panes load classification, share aliases and use grouped window colors with full member coverage', async t => {
  const pending = deferred(), price = fixture();
  const ui = setup(t, req => req.route === '/api/groups' ? pending.promise : price(req), null, storage({ alias: true }));
  await waitFor(() => detail(ui).includes('加载中'));
  assert.equal(jobs(ui).length, 0);
  pending.resolve(jsonResponse({ groups, meta: {} }));
  await waitFor(() => bars(ui).length);
  assert.equal(jobs(ui).length, 1);
  assert.deepEqual(jobs(ui)[0].body.codes, ['000001', '000003']);
  assert.equal(jobs(ui)[0].body.kind, 'change');
  assert.deepEqual(jobs(ui)[0].body.windows, [1, 3, 6, 10, 20]);
  assert.equal(jobs(ui)[0].body.threshold, 0);
  assert.match(detail(ui), /行业甲.*当前成员 2只.*包含当前股票.*历史使用当前成员/s);
  assert.match(detail(ui), /近20交易日.*历史不足.*有效 0 \/ 2只.*缺失 2只/s);
  assert.match(detail(ui), /平盘.*分母包含未达标股票/s);
  const last = bars(ui).filter(bar => bar.dataset.listBreadthIndex === '9');
  for (const [i, color] of ['#f5f5f5', '#ffd000', '#da48d6'].entries()) {
    const up = last.find(bar => bar.dataset.listBreadthDirection === 'up' + i);
    const down = last.find(bar => bar.dataset.listBreadthDirection === 'down' + i);
    assert.equal(up.getAttribute('fill'), color); assert.equal(down.getAttribute('fill'), color);
    assert.equal(up.getAttribute('x'), down.getAttribute('x'));
    assert.ok(Number(up.getAttribute('y')) < Number(down.getAttribute('y')));
    const legend = ui.$(`[data-sub-pane="3"] [data-sub-legend-series="up${i}"]`);
    assert.equal(legend.style.color, ui.$(`[data-sub-pane="3"] [data-sub-header-reading="down${i}"]`).style.color);
    assert.equal(legend.style.color, ui.$(`[data-sub-pane="3"] [data-sub-reading="down${i}"]`).style.color);
  }
  assert.equal(ui.$('[data-industry-bar-index]'), null, 'legacy threshold renderer is excluded');
  assert.doesNotMatch(detail(ui), /累计阈值|零振幅/);
  ui.$('.stock-view [data-toggle-sub-pane="9"]').click(); await frame(ui);
  assert.equal(jobs(ui).length, 1);
  assert.equal(ui.requests.some(req => req.route.endsWith('/cancel')), false);
  ui.$('.stock-view').syncListBreadth(true);
  await waitFor(() => jobs(ui).length === 2 && bars(ui).length);
  assert.equal(jobs(ui).at(-1).body.refresh, true);
  assert.deepEqual(ui.errors, []);
});

test('list search, favorite groups and market filters change list tasks without changing the current industry members', async t => {
  const preferences = { ...storage({ list: true }), 'kline30.favorite-groups.v2': JSON.stringify({ version: 2, active: 0, initialized: true,
    groups: Array.from({ length: 9 }, (_, i) => ({ name: '组' + (i + 1), codes: i === 0 ? ['000001'] : [] })) }) };
  const ui = setup(t, intercept(), null, preferences);
  await waitFor(() => bars(ui).length && jobs(ui).length === 2);
  change(ui, '#stock-search', '股票甲', 'input');
  await waitFor(() => jobs(ui).some(req => req.body.codes.length === 1));
  change(ui, '#stock-search', '', 'input');
  ui.$('[data-category="favorites"]').click(); await frame(ui);
  ui.$('[data-market="sh"]').click(); await frame(ui);
  assert.equal(ui.$('.stock-view').stockData.key, '000001');
  assert.equal(jobs(ui).filter(req => req.body.codes.includes('000003')).length, 1);
  assert.match(detail(ui), /行业甲.*当前成员 2只/s);
  assert.deepEqual(ui.errors, []);
});

test('cross-industry switches clear results immediately and ignore late queries, including cached view restoration', async t => {
  const old = deferred(), next = deferred(), tasks = new Map();
  const ui = setup(t, req => {
    if (req.route === '/api/groups') return jsonResponse({ groups, meta: {} });
    if (req.route.endsWith('/jobs') && req.body.consumer === 'list-breadth') {
      const id = 'switch-' + tasks.size; tasks.set(id, req.body); return jsonResponse({ id, version: id, status: 'complete' });
    }
    if (req.route.endsWith('/query') && req.body.consumer === 'list-breadth') return tasks.size === 1 ? old.promise : tasks.size === 2 ? next.promise : jsonResponse(data(tasks.get(req.body.version), req.body.version));
    return allTimeframesFixture(req);
  }, null, storage());
  await waitFor(() => ui.requests.some(req => req.body.version === 'switch-0'));
  ui.$('.stock-nav[data-key="000002"]').click();
  await waitFor(() => jobs(ui).length === 2);
  assert.equal(bars(ui).length, 0); assert.doesNotMatch(detail(ui), /行业甲/);
  assert.deepEqual(jobs(ui).at(-1).body.codes, ['000002', '000004', '000005']);
  next.resolve(jsonResponse(data(tasks.get('switch-1'), 'switch-1')));
  await waitFor(() => bars(ui).length && detail(ui).includes('行业乙'));
  old.resolve(jsonResponse(data(tasks.get('switch-0'), 'switch-0'))); await frame(ui);
  assert.match(detail(ui), /行业乙.*当前成员 3只/s); assert.doesNotMatch(detail(ui), /行业甲/);
  ui.$('.stock-nav[data-key="000001"]').click();
  await waitFor(() => bars(ui).length && detail(ui).includes('行业甲'));
  assert.deepEqual(jobs(ui).at(-1).body.codes, ['000001', '000003']);
  assert.deepEqual(ui.errors, []);
});

test('classification refresh clears old industry data during loading and failure, then updates membership', async t => {
  let response = null; const price = fixture();
  const ui = setup(t, req => req.route === '/api/groups' ? response || jsonResponse({ groups, meta: {} }) : price(req), null, storage());
  await waitFor(() => bars(ui).length);
  const pending = deferred(); response = pending.promise;
  ui.$('#reload-groups').click();
  await waitFor(() => detail(ui).includes('加载中'));
  assert.equal(bars(ui).length, 0);
  pending.resolve(new Response(JSON.stringify({ error: '分类失败' }), { status: 422 }));
  await waitFor(() => detail(ui).includes('读取失败'));
  assert.equal(bars(ui).length, 0); assert.equal(jobs(ui).length, 1);
  response = jsonResponse({ groups: { ...groups, industry: [{ ...groups.industry[2], name: '刷新行业', codes: ['000001', '000002'] }] }, meta: {} });
  ui.$('#reload-groups').click();
  await waitFor(() => bars(ui).length && detail(ui).includes('刷新行业'));
  assert.deepEqual(jobs(ui).at(-1).body.codes, ['000001', '000002']);
  assert.doesNotMatch(detail(ui), /行业甲/); assert.deepEqual(ui.errors, []);
});

test('industry drafts, eight sorted windows, fixed baseline and schemes stay independent across panes and restore', async t => {
  const ui = setup(t, intercept(), null, storage({ alias: true, list: true }));
  await waitFor(() => bars(ui).length);
  change(ui, '.active-sub-pane', '3'); ui.$('.chart-scroll').focus(); press(ui, 's', { altKey: true });
  assert.equal(ui.window.document.activeElement, ui.$('.list-price-mode'));
  assert.equal(ui.$('[data-list-breadth-refresh]').textContent, '刷新行业统计');
  const before = saved(ui);
  change(ui, '.list-price-threshold', '4', 'input').focus(); press(ui, 'Escape');
  assert.deepEqual(saved(ui), before);
  change(ui, '.active-sub-pane', '4'); assert.equal(ui.$('.list-price-threshold').value, '0');
  change(ui, '.active-sub-pane', '9'); assert.equal(ui.$('.list-price-threshold').value, '0');
  change(ui, '.active-sub-pane', '3'); assert.equal(ui.$('.list-price-threshold').value, '4');
  for (const n of [8, 2, 3840]) { change(ui, '.list-price-custom', String(n), 'input'); ui.$('[data-list-price-add]').click(); }
  change(ui, '.list-price-custom', '25', 'input'); ui.$('[data-list-price-add]').click();
  assert.match(ui.$('.list-price-status').textContent, /最多/);
  ui.$('.list-price-threshold').focus(); press(ui, 'Enter');
  await waitFor(() => jobs(ui).some(req => req.body.threshold === 4 && req.body.windows.length === 8));
  assert.deepEqual(saved(ui).subPanes[2].listPriceStats.windows, [1, 2, 3, 6, 8, 10, 20, 3840]);
  assert.deepEqual(saved(ui).subPanes[8], before.subPanes[8]); assert.deepEqual(saved(ui).subPanes[3], before.subPanes[3]);
  change(ui, '.list-price-mode', 'fixed'); ui.$('[data-list-price-apply]').click();
  await waitFor(() => detail(ui).includes('包含未来基准/区间'));
  assert.equal(saved(ui).subPanes[2].listBaselineDate, dates[0]);
  assert.ok(bars(ui).every(bar => bar.getAttribute('fill') === '#f5f5f5'));
  ui.$('.scheme-name').value = '行业多窗口'; ui.$('.scheme-save').click();
  ui.$('[data-sub-mode="industryAmplitude"]').click();
  ui.$('.scheme-restore').click();
  await waitFor(() => saved(ui).subPanes[2].subIndicator === 'industryPriceChange' && bars(ui).length);
  const restored = setup(t, intercept(), null, savedPreferences(ui));
  await waitFor(() => bars(restored).length);
  assert.equal(saved(restored).version, 4);
  assert.equal(saved(restored).subPanes[2].listPriceStats.changeThreshold, 4);
  assert.equal(saved(restored).subPanes[2].listBaselineDate, dates[0]);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('unclassified, warning and index states do not submit industry price tasks; trading view supports the indicator', async t => {
  for (const warning of [false, true]) {
    const ui = setup(t, req => req.route === '/api/groups' ? jsonResponse({ groups: warning ? groups : { ...groups, industry: [] }, meta: { warnings: warning ? { industry: ['文件损坏'] } : {} } }) : allTimeframesFixture(req), null, storage());
    await waitFor(() => detail(ui).includes(warning ? '读取失败' : '未分类'));
    assert.equal(jobs(ui).length, 0); assert.deepEqual(ui.errors, []);
  }
  const preferences = storage();
  preferences['kline30.page-preferences.v1'] = JSON.stringify({ version: 1, stock: 'index-sh-000001', category: 'marketIndices', period: 'day', adjustment: 'none' });
  const indexFixture = intercept();
  const indexed = setup(t, req => {
    if (req.route.startsWith('/api/board-indices/index-')) return jsonResponse({ key: 'index-sh-000001', name: '上证指数', code: '000001.SH', bars: dates.map(date => [date, '15:00', 100, 101, 99, 100, 1000]), meta: { period: 'day', adjustmentKey: 'none' }, rows: [] });
    return indexFixture(req);
  }, null, preferences);
  await waitFor(() => detail(indexed).includes('当前对象为指数'));
  assert.equal(jobs(indexed).length, 0); assert.deepEqual(indexed.errors, []);
  const trading = setup(t, intercept(), null, storage({ trading: true }));
  await waitFor(() => bars(trading).length);
  assert.match(detail(trading), /行业甲/); assert.deepEqual(trading.errors, []);
});
