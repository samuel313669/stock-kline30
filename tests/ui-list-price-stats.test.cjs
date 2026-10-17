const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, dates, jsonResponse, allTimeframesFixture, savedPreferences } = require('./ui-fixture.cjs');

function storage(alias = false) {
  let settings = indicators.defaults();
  settings = indicators.updateSubPane(settings, 3, { subIndicator: 'listChange', visible: true });
  settings = indicators.updateSubPane(settings, 4, { subIndicator: 'listAmplitude', visible: true });
  if (alias) settings = indicators.updateSubPane(settings, 6, { subIndicator: 'listChange', visible: true });
  settings.subPanes[0].visible = false;
  return { 'kline30.chart-indicators.v3': JSON.stringify(settings),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
}
function data(body, version) {
  return { consumer: 'list-breadth', version, kind: body.kind, period: body.period, scopeTotal: body.codes.length,
    comparisonMode: body.comparisonMode, windows: body.windows || [], threshold: body.threshold, baselineDate: body.baselineDate,
    calendar: { source: '上证指数', fallback: false }, coverage: { success: body.codes.length, issues: [] },
    series: body.timeline.map((at, index) => ({ point: at, at,
      windows: (body.windows || [null]).map(days => {
        const eligible = days === null || index >= days ? body.codes.length : 0;
        const up = body.kind === 'change' && eligible ? 1 : 0, down = body.kind === 'change' ? eligible - up : 0;
        const matched = body.threshold > 5 ? 0 : eligible;
        const counts = body.kind === 'change' ? { up: matched ? up : 0, down: matched ? down : 0, neutral: 0 } : { amplitude: matched };
        return { days, baselineDate: days === null ? body.baselineDate : index >= days ? body.timeline[index - days].slice(0, 10) : null,
          total: body.codes.length, eligible, missing: body.codes.length - eligible, matched, below: eligible - matched, flat: 0, counts,
          rates: Object.fromEntries(Object.entries(counts).map(([key, n]) => [key, eligible ? n / eligible * 100 : null])) };
      }) })) };
}
function fixture() {
  const tasks = new Map();
  return req => {
    if (req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'list-breadth') {
      const id = 'price-' + tasks.size; tasks.set(id, req.body); return jsonResponse({ id, version: id, status: 'complete' });
    }
    if (req.route === '/api/indicator-stats/query' && req.body.consumer === 'list-breadth') return jsonResponse(data(tasks.get(req.body.version), req.body.version));
    if (req.route.endsWith('/cancel')) return jsonResponse({ status: 'cancelled' });
    return allTimeframesFixture(req);
  };
}
const jobs = ui => ui.requests.filter(req => req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'list-breadth');
const saved = ui => JSON.parse(ui.window.localStorage.getItem('kline30.chart-indicators.v3'));
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(() => ui.window.requestAnimationFrame(resolve)));
function edit(ui, number) {
  const select = ui.$('.active-sub-pane'); select.value = String(number); select.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
}
function input(ui, selector, value) {
  const element = ui.$(selector); element.value = value; element.dispatchEvent(new ui.window.Event('input', { bubbles: true })); return element;
}
function press(ui, key, options = {}, target = ui.window.document.activeElement) {
  const event = new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }); target.dispatchEvent(event); return event.defaultPrevented;
}

test('new panes share aliases, show grouped percentage bars and detailed coverage for every window', async t => {
  const ui = setup(t, fixture(), null, storage(true));
  await waitFor(() => ui.$('[data-list-window-index="2"]'));
  assert.equal(jobs(ui).length, 2);
  assert.deepEqual(jobs(ui)[0].body.windows, [1, 3, 6, 10, 20]);
  assert.equal(jobs(ui)[0].body.reference, '000001');
  const bars = [...ui.window.document.querySelectorAll('.chart-svg [data-sub-pane="3"] [data-list-breadth-index="9"]')];
  const up = bars.filter(bar => bar.dataset.listBreadthDirection.startsWith('up'));
  const down = bars.filter(bar => bar.dataset.listBreadthDirection.startsWith('down'));
  assert.equal(up.length, 3); assert.equal(down.length, 3);
  assert.notEqual(up[0].getAttribute('x'), up[1].getAttribute('x'));
  assert.equal(up[0].getAttribute('x'), down[0].getAttribute('x'));
  assert.equal(up[0].getAttribute('fill'), '#ff4d5e'); assert.equal(down[0].getAttribute('fill'), '#23dc87');
  const detail = ui.$('[data-tooltip-sub-pane="3"]').textContent;
  for (const text of ['日历：上证指数', '近1交易日', '达标 2只', '有效 2 / 2只', '未达标 0只', '缺失 0只', '平盘 0只', '近20交易日', '历史不足']) assert.ok(detail.includes(text), text);
  ui.$('[data-candle-style="hollow"]').click(); await frame(ui);
  assert.equal(jobs(ui).length, 2, 'appearance changes retain shared list statistics tasks');
  assert.equal(ui.$('[data-tooltip-sub-pane="3"]').textContent, detail);
  ui.$('[data-chart-backgrounds]').click(); await frame(ui);
  assert.equal(jobs(ui).length, 2, 'background visibility retains existing statistics tasks');
  assert.equal(ui.$('[data-tooltip-sub-pane="3"]').textContent, detail);
  assert.equal(ui.$('.chart-svg [data-sub-pane="3"]').closest('[data-background-layer]'), null);
  ui.$('.stock-view [data-toggle-sub-pane="6"]').click(); await frame(ui);
  assert.equal(ui.requests.some(req => req.route.endsWith('/cancel')), false);
  assert.deepEqual(ui.errors, []);
});

test('Alt S edits independent drafts; Esc retains them and Enter applies only the active pane', async t => {
  const ui = setup(t, fixture(), null, storage()); await waitFor(() => ui.$('[data-list-window-index="2"]'));
  edit(ui, 3); ui.$('.chart-scroll').focus(); assert.equal(press(ui, 's', { altKey: true }), true);
  assert.equal(ui.window.document.activeElement, ui.$('.list-price-mode'));
  const before = saved(ui), calls = jobs(ui).length;
  const threshold = input(ui, '.list-price-threshold', '7'); threshold.focus();
  assert.equal(press(ui, 'Escape'), true); assert.equal(ui.window.document.activeElement, ui.$('.chart-scroll'));
  assert.deepEqual(saved(ui), before); assert.equal(jobs(ui).length, calls);
  edit(ui, 4); assert.equal(ui.$('.list-price-threshold').value, '0');
  input(ui, '.list-price-threshold', '2'); edit(ui, 3); assert.equal(ui.$('.list-price-threshold').value, '7');
  ui.$('.list-price-threshold').focus(); assert.equal(press(ui, 'Enter'), true);
  await waitFor(() => jobs(ui).some(req => req.body.kind === 'change' && req.body.threshold === 7));
  assert.equal(saved(ui).subPanes[2].listPriceStats.changeThreshold, 7);
  assert.equal(saved(ui).subPanes[2].listPriceStats.amplitudeThreshold, 0);
  assert.deepEqual(saved(ui).subPanes[3], before.subPanes[3]);
  ui.window.innerWidth = 390; ui.window.dispatchEvent(new ui.window.Event('resize'));
  ui.$('.chart-scroll').focus(); press(ui, 's', { altKey: true }); press(ui, 'Escape');
  assert.equal(ui.$('#chart-tools').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('custom windows sort, reject more than eight, and fixed baseline initializes once with an explicit lookback label', async t => {
  const ui = setup(t, fixture(), null, storage()); await waitFor(() => ui.$('[data-list-window-index="2"]')); edit(ui, 3);
  for (const n of [8, 2, 3840]) { input(ui, '.list-price-custom', String(n)); ui.$('[data-list-price-add]').click(); }
  input(ui, '.list-price-custom', '25'); ui.$('[data-list-price-add]').click();
  assert.match(ui.$('.list-price-status').textContent, /最多/);
  ui.$('[data-list-price-apply]').click();
  await waitFor(() => jobs(ui).some(req => req.body.windows?.length === 8));
  assert.deepEqual(saved(ui).subPanes[2].listPriceStats.windows, [1, 2, 3, 6, 8, 10, 20, 3840]);
  const mode = ui.$('.list-price-mode'); mode.value = 'fixed'; mode.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  ui.$('[data-list-price-apply]').click(); await waitFor(() => jobs(ui).some(req => req.body.comparisonMode === 'fixed'));
  assert.equal(saved(ui).subPanes[2].listBaselineDate, dates[0]);
  await waitFor(() => ui.$('[data-tooltip-sub-pane="3"]').textContent.includes('包含未来基准/区间'));
  ui.$('.range-preset[data-days="1"]').click(); await frame(ui);
  assert.equal(saved(ui).subPanes[2].listBaselineDate, dates[0]);
  input(ui, '.list-price-date', '2099-01-01'); ui.$('[data-list-price-apply]').click();
  assert.equal(saved(ui).subPanes[2].listBaselineDate, dates[0]); assert.match(ui.$('.list-price-status').textContent, /已收盘/);
  input(ui, '.list-price-date', ''); ui.$('[data-list-price-apply]').click();
  assert.equal(saved(ui).subPanes[2].listBaselineDate, dates[0]); assert.match(ui.$('.list-price-status').textContent, /已收盘/);
  assert.deepEqual(ui.errors, []);
});

test('schemes, restored preferences and changing full-list scope retain price pane configuration', async t => {
  const ui = setup(t, fixture(), null, storage()); await waitFor(() => ui.$('[data-list-window-index="2"]')); edit(ui, 4);
  input(ui, '.list-price-threshold', '3'); ui.$('[data-list-price-apply]').click();
  ui.$('.scheme-name').value = '价格统计'; ui.$('.scheme-save').click();
  ui.$('#stock-search').value = '股票甲'; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  await waitFor(() => jobs(ui).filter(req => req.body.codes.length === 1).length === 2);
  ui.$('.scheme-restore').click(); await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复'));
  await waitFor(() => jobs(ui).at(-1).body.codes.length === 2);
  const restored = setup(t, fixture(), null, savedPreferences(ui)); await waitFor(() => restored.$('[data-list-window-index="2"]'));
  assert.equal(saved(restored).subPanes[3].listPriceStats.amplitudeThreshold, 3);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('list category and favorite-group shortcuts update both price statistics without changing the main stock', async t => {
  const preferences = { ...storage(), 'kline30.favorite-groups.v2': JSON.stringify({ version: 2, active: 0, initialized: true,
    groups: Array.from({ length: 9 }, (_, i) => ({ name: '自选' + (i + 1), codes: i === 0 ? ['000001'] : i === 1 ? ['000002'] : [] })) }) };
  const ui = setup(t, fixture(), null, preferences); await waitFor(() => ui.$('[data-list-window-index="2"]'));
  const before = ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
  press(ui, 'l', { altKey: true, shiftKey: true }, ui.window.document);
  await waitFor(() => jobs(ui).filter(req => req.body.codes.length === 1 && req.body.codes[0] === '000001').length === 2);
  await waitFor(() => ui.$('[data-tooltip-sub-pane="3"]').textContent.includes('自选1'));
  press(ui, 'g', { altKey: true }, ui.window.document);
  await waitFor(() => jobs(ui).filter(req => req.body.codes.length === 1 && req.body.codes[0] === '000002').length === 2);
  await waitFor(() => ui.$('[data-tooltip-sub-pane="4"]').textContent.includes('自选2'));
  assert.equal(ui.$('.stock-view').stockData.key, '000001');
  assert.equal(ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length, before);
  assert.deepEqual(ui.errors, []);
});
