const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, dates, jsonResponse, allTimeframesFixture, savedPreferences,
  tradingFixture, tradingStorage } = require('./ui-fixture.cjs');

function storage(alias = false) {
  let settings = indicators.defaults();
  settings.subPanes[0].visible = false;
  settings = indicators.updateSubPane(settings, 3, { subIndicator: 'listThreshold', visible: true });
  settings = indicators.updateSubPane(settings, 4, { subIndicator: 'listThreshold', visible: true, listThresholdStats: { metric: 'amplitude' } });
  if (alias) settings = indicators.updateSubPane(settings, 6, { subIndicator: 'listThreshold', visible: true });
  return { 'kline30.chart-indicators.v3': JSON.stringify(settings),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
}
function data(body, version) {
  return { consumer: 'list-breadth', version, kind: 'threshold', metric: body.metric, thresholds: body.thresholds,
    period: body.period, scopeTotal: body.codes.length, comparisonMode: body.comparisonMode, windows: body.windows || [],
    baselineDate: body.baselineDate, calendar: { source: '上证指数' }, coverage: { success: body.codes.length, issues: [] },
    series: body.timeline.map((at, index) => ({ point: at, at, windows: (body.windows || [null]).map(days => {
      const eligible = days === null || index >= days ? body.codes.length : 0;
      const values = Array.from({ length: eligible }, (_, i) => body.metric === 'change' ? i % 2 ? -10 : 10 : i % 2 ? 5 : 10);
      const counts = { greater: values.filter(n => n > body.thresholds.greater).length, less: values.filter(n => n < body.thresholds.less).length };
      return { days, baselineDate: days === null ? body.baselineDate : index >= days ? body.timeline[index - days].slice(0, 10) : null,
        total: body.codes.length, eligible, missing: body.codes.length - eligible, flat: 0, counts,
        rates: Object.fromEntries(Object.entries(counts).map(([key, n]) => [key, eligible ? n / eligible * 100 : null])) };
    }) })) };
}
function fixture(fallback = allTimeframesFixture) {
  const tasks = new Map();
  return req => {
    if (req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'list-breadth') {
      const id = 'threshold-' + tasks.size; tasks.set(id, req.body); return jsonResponse({ id, version: id, status: 'complete' });
    }
    if (req.route === '/api/indicator-stats/query' && req.body.consumer === 'list-breadth') return jsonResponse(data(tasks.get(req.body.version), req.body.version));
    if (req.route.endsWith('/cancel')) return jsonResponse({ status: 'cancelled' });
    return fallback(req);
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
function change(ui, selector, value) {
  const element = input(ui, selector, value); element.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
}
function press(ui, key, options = {}, target = ui.window.document.activeElement) {
  const event = new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }); target.dispatchEvent(event); return event.defaultPrevented;
}

test('threshold panes share jobs and show grouped red/green bars with unsigned coverage readings', async t => {
  const ui = setup(t, fixture(), null, storage(true)); await waitFor(() => ui.$('[data-list-window-index="2"]'));
  assert.equal(jobs(ui).length, 2);
  assert.deepEqual(jobs(ui)[0].body.thresholds, { greater: 5, less: -5 });
  assert.equal(jobs(ui)[1].body.metric, 'amplitude');
  assert.deepEqual(jobs(ui)[0].body.windows, [1, 3, 6, 10, 20]);
  const bars = [...ui.window.document.querySelectorAll('[data-sub-pane="3"] [data-list-breadth-index="9"]')];
  const greater = bars.filter(bar => bar.dataset.listBreadthDirection.startsWith('greater'));
  const less = bars.filter(bar => bar.dataset.listBreadthDirection.startsWith('less'));
  assert.equal(greater.length, 3); assert.equal(less.length, 3);
  assert.equal(greater[0].getAttribute('fill'), '#ff4d5e'); assert.equal(less[0].getAttribute('fill'), '#23dc87');
  assert.equal(greater[0].getAttribute('x'), less[0].getAttribute('x'));
  assert.notEqual(greater[0].getAttribute('x'), greater[1].getAttribute('x'));
  assert.ok(Number(greater[0].getAttribute('y')) < Number(less[0].getAttribute('y')));
  const detail = ui.$('[data-tooltip-sub-pane="3"]').textContent;
  for (const text of ['涨跌幅 > 5%', '涨跌幅 < -5%', '命中 1只', '有效 2 / 2只', '缺失 0只', '50.00%', '两条件独立', '历史不足']) assert.ok(detail.includes(text), text);
  const reading = ui.$('.sub-indicator-legends [data-sub-pane="3"] [data-sub-reading="less0"] b');
  assert.equal(reading.textContent, '50.00%');
  ui.$('.stock-view [data-toggle-sub-pane="6"]').click(); await frame(ui);
  assert.equal(ui.requests.some(req => req.route.endsWith('/cancel')), false);
  ui.$('[data-candle-style="hollow"]').click(); await frame(ui); assert.equal(jobs(ui).length, 2);
  assert.deepEqual(ui.errors, []);
});

test('Alt S, independent pane drafts, metric switches, Esc retention and Enter application', async t => {
  const ui = setup(t, fixture(), null, storage()); await waitFor(() => ui.$('[data-list-window-index="2"]')); edit(ui, 3);
  ui.$('.chart-scroll').focus(); assert.equal(press(ui, 's', { altKey: true }), true);
  assert.equal(ui.window.document.activeElement, ui.$('.list-threshold-metric'));
  const before = saved(ui), calls = jobs(ui).length;
  input(ui, '.list-threshold-greater', '8'); input(ui, '.list-threshold-less', '-2');
  change(ui, '.list-threshold-metric', 'amplitude');
  assert.equal(ui.$('.list-threshold-greater').value, '7'); assert.equal(ui.$('.list-threshold-less').value, '7');
  assert.equal(ui.$('.list-threshold-greater').min, '0');
  input(ui, '.list-threshold-greater', '9'); input(ui, '.list-threshold-less', '3');
  change(ui, '.list-threshold-metric', 'change');
  assert.equal(ui.$('.list-threshold-greater').value, '8'); assert.equal(ui.$('.list-threshold-less').value, '-2');
  assert.equal(ui.$('.list-threshold-less').hasAttribute('min'), false);
  ui.$('.list-threshold-less').focus(); assert.equal(press(ui, 'Escape'), true);
  assert.equal(ui.window.document.activeElement, ui.$('.chart-scroll')); assert.deepEqual(saved(ui), before); assert.equal(jobs(ui).length, calls);
  edit(ui, 4); assert.equal(ui.$('.list-threshold-greater').value, '7'); input(ui, '.list-threshold-less', '4');
  edit(ui, 3); assert.equal(ui.$('.list-threshold-greater').value, '8');
  ui.$('.list-threshold-less').focus(); assert.equal(press(ui, 'Enter'), true);
  await waitFor(() => jobs(ui).some(req => req.body.thresholds.greater === 8));
  assert.deepEqual(saved(ui).subPanes[2].listThresholdStats.change, { greater: 8, less: -2 });
  assert.deepEqual(saved(ui).subPanes[2].listThresholdStats.amplitude, { greater: 9, less: 3 });
  assert.deepEqual(saved(ui).subPanes[3], before.subPanes[3]);
  ui.window.innerWidth = 390; ui.window.dispatchEvent(new ui.window.Event('resize'));
  ui.$('.chart-scroll').focus(); press(ui, 's', { altKey: true }); press(ui, 'Escape'); assert.equal(ui.$('#chart-tools').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('invalid thresholds keep applied configuration; overlapping and unlimited thresholds apply', async t => {
  const ui = setup(t, fixture(), null, storage()); await waitFor(() => ui.$('[data-list-window-index="2"]')); edit(ui, 3);
  const before = saved(ui), calls = jobs(ui).length;
  input(ui, '.list-threshold-greater', ''); ui.$('[data-list-threshold-apply]').click();
  assert.match(ui.$('.list-threshold-status').textContent, /有限数/); assert.deepEqual(saved(ui), before); assert.equal(jobs(ui).length, calls);
  input(ui, '.list-threshold-greater', '-20'); input(ui, '.list-threshold-less', '20'); ui.$('[data-list-threshold-apply]').click();
  await waitFor(() => ui.$('[data-tooltip-sub-pane="3"]').textContent.includes('命中 2只'));
  assert.equal(ui.$('.sub-indicator-legends [data-sub-pane="3"] [data-sub-reading="greater0"] b').textContent, '100.00%');
  assert.equal(ui.$('.sub-indicator-legends [data-sub-pane="3"] [data-sub-reading="less0"] b').textContent, '100.00%');
  edit(ui, 4); input(ui, '.list-threshold-less', '-1'); const valid = saved(ui); ui.$('[data-list-threshold-apply]').click();
  assert.match(ui.$('.list-threshold-status').textContent, /非负/); assert.deepEqual(saved(ui), valid);
  input(ui, '.list-threshold-greater', '300.5'); input(ui, '.list-threshold-less', '300.5'); ui.$('[data-list-threshold-apply]').click();
  await waitFor(() => jobs(ui).some(req => req.body.thresholds.greater === 300.5));
  assert.equal(saved(ui).subPanes[3].listThresholdStats.amplitude.less, 300.5);
  assert.deepEqual(ui.errors, []);
});

test('sorted custom windows cap at eight and fixed baseline initializes once with lookback text', async t => {
  const ui = setup(t, fixture(), null, storage()); await waitFor(() => ui.$('[data-list-window-index="2"]')); edit(ui, 3);
  for (const n of [8, 2, 3840]) { input(ui, '.list-threshold-custom', String(n)); ui.$('[data-list-threshold-add]').click(); }
  input(ui, '.list-threshold-custom', '25'); ui.$('[data-list-threshold-add]').click(); assert.match(ui.$('.list-threshold-status').textContent, /最多/);
  ui.$('[data-list-threshold-apply]').click(); await waitFor(() => jobs(ui).some(req => req.body.windows?.length === 8));
  assert.deepEqual(saved(ui).subPanes[2].listThresholdStats.windows, [1, 2, 3, 6, 8, 10, 20, 3840]);
  change(ui, '.list-threshold-mode', 'fixed'); ui.$('[data-list-threshold-apply]').click();
  await waitFor(() => ui.$('[data-tooltip-sub-pane="3"]').textContent.includes('包含未来基准/区间'));
  assert.equal(saved(ui).subPanes[2].listBaselineDate, dates[0]);
  ui.$('.range-preset[data-days="1"]').click(); await frame(ui); assert.equal(saved(ui).subPanes[2].listBaselineDate, dates[0]);
  input(ui, '.list-threshold-date', '2099-01-01'); ui.$('[data-list-threshold-apply]').click();
  assert.equal(saved(ui).subPanes[2].listBaselineDate, dates[0]); assert.match(ui.$('.list-threshold-status').textContent, /已收盘/);
  input(ui, '.list-threshold-date', ''); ui.$('[data-list-threshold-apply]').click(); assert.match(ui.$('.list-threshold-status').textContent, /已收盘/);
  assert.deepEqual(ui.errors, []);
});

test('schemes and preferences restore both metrics and full-list searches/refresh follow current scope', async t => {
  const ui = setup(t, fixture(), null, storage()); await waitFor(() => ui.$('[data-list-window-index="2"]')); edit(ui, 4);
  input(ui, '.list-threshold-less', '4'); ui.$('[data-list-threshold-apply]').click();
  ui.$('.scheme-name').value = '阈值占比'; ui.$('.scheme-save').click();
  ui.$('#stock-search').value = '股票甲'; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  await waitFor(() => jobs(ui).filter(req => req.body.codes.length === 1).length === 2);
  ui.$('[data-list-breadth-refresh]').click(); await waitFor(() => jobs(ui).filter(req => req.body.refresh).length === 2);
  ui.$('.scheme-restore').click(); await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复'));
  await waitFor(() => jobs(ui).at(-1).body.codes.length === 2);
  const restored = setup(t, fixture(), null, savedPreferences(ui)); await waitFor(() => restored.$('[data-list-window-index="2"]'));
  assert.equal(saved(restored).subPanes[3].listThresholdStats.amplitude.less, 4);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('favorite groups and market filters change threshold samples while retaining the main stock', async t => {
  const preferences = { ...storage(), 'kline30.favorite-groups.v2': JSON.stringify({ version: 2, active: 0, initialized: true,
    groups: Array.from({ length: 9 }, (_, i) => ({ name: '自选' + (i + 1), codes: i === 0 ? ['000001'] : i === 1 ? ['000002'] : [] })) }) };
  const ui = setup(t, fixture(), null, preferences); await waitFor(() => ui.$('[data-list-window-index="2"]'));
  press(ui, 'l', { altKey: true, shiftKey: true }, ui.window.document);
  await waitFor(() => jobs(ui).filter(req => req.body.codes.length === 1 && req.body.codes[0] === '000001').length === 2);
  press(ui, 'g', { altKey: true }, ui.window.document);
  await waitFor(() => jobs(ui).filter(req => req.body.codes.length === 1 && req.body.codes[0] === '000002').length === 2);
  await waitFor(() => ui.$('[data-tooltip-sub-pane="3"]').textContent.includes('自选2'));
  const before = jobs(ui).length;
  ui.$('[data-market="sh"]').click(); await waitFor(() => ui.$('[data-tooltip-sub-pane="3"]').textContent.includes('当前列表无股票'));
  assert.equal(jobs(ui).length, before);
  ui.$('[data-market="all"]').click(); await waitFor(() => jobs(ui).length === before + 2);
  assert.equal(ui.$('.stock-view').stockData.key, '000001'); assert.deepEqual(ui.errors, []);
});

test('trading charts apply threshold panes without running another backtest', async t => {
  const preferences = { ...storage(), ...tradingStorage() };
  const ui = setup(t, fixture(tradingFixture), null, preferences, { initialStrategyRun: true });
  await waitFor(() => ui.$('.trading-equity path') && ui.$('[data-list-window-index="2"]'));
  const engine = ui.window.KlineTradingEngine, run = engine.runBacktest; let runs = 0;
  engine.runBacktest = (...args) => { runs++; return run(...args); };
  const equity = ui.$('.trading-equity').innerHTML; edit(ui, 3);
  ui.$('.chart-scroll').focus(); press(ui, 's', { altKey: true });
  assert.equal(ui.window.document.activeElement, ui.$('.list-threshold-metric'));
  input(ui, '.list-threshold-greater', '9'); ui.$('[data-list-threshold-apply]').click();
  await waitFor(() => jobs(ui).some(req => req.body.thresholds.greater === 9));
  assert.equal(runs, 0); assert.equal(ui.$('.trading-equity').innerHTML, equity); assert.deepEqual(ui.errors, []);
});
