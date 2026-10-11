const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, tradingFixture, tradingStorage, tradingEngine, savedPreferences, year } = require('./ui-fixture.cjs');

function storageFor(view = 'trading') {
  const strategy = tradingEngine.template('ma'); strategy.parameters.dailyParameters.ma.periods = [3, 8]; strategy.name = '刷新前草稿';
  const storage = tradingStorage(strategy), prefs = JSON.parse(storage['kline30.page-preferences.v1']);
  prefs.view = view; prefs.windows = { day: 20 }; prefs.windowBars = 20;
  storage['kline30.page-preferences.v1'] = JSON.stringify(prefs);
  const saved = JSON.parse(storage['kline30.trading-system.v1']);
  const named = tradingEngine.template('ema'); named.name = '已保存EMA';
  saved.records = [{ id: 'saved-ema', strategy: named }];
  saved.ranges = { '000001:none:day': { start: `${year}-02-01`, end: `${year}-04-01` } };
  saved.search.stopLossRange = { enabled: true, min: 2, max: 2, step: 2 };
  saved.search.takeProfitRange = { enabled: true, min: 5, max: 5, step: 5 };
  storage['kline30.trading-system.v1'] = JSON.stringify(saved);
  return storage;
}

function startup(t, intercept = tradingFixture, storage = storageFor()) {
  const ui = setup(t, intercept, undefined, storage, { initialStrategyRun: true }), workers = [];
  ui.window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.stopped = true; } };
  return { ...ui, workers };
}

test('restored trading pages automatically run every strategy once after quotes arrive and repeat on reload', async t => {
  let load;
  const ui = startup(t, req => /^\/api\/stocks\/\d{6}$/.test(req.route) ? new Promise(resolve => { load = { req, resolve }; }) : tradingFixture(req)), { $, window, workers } = ui;
  await waitFor(() => load);
  assert.equal(workers.length, 0); assert.equal($('.trading-all').disabled, true);
  assert.match($('.trading-status').textContent, /载入后自动运行所有策略/);
  load.resolve(tradingFixture(load.req)); await waitFor(() => workers[0]?.data);
  const input = workers[0].data.input;
  assert.equal(workers.length, 1); assert.equal(workers[0].data.mode, 'batch'); assert.equal(input.includeReverse, true);
  assert.equal(input.saved.length, 1); assert.equal(input.strategy.name, '刷新前草稿');
  assert.equal(input.start, `${year}-02-01`); assert.equal(input.end, `${year}-04-01`);
  assert.equal(input.riskOptimization.stopLossRange.min, 2); assert.equal(input.riskOptimization.takeProfitRange.min, 5);
  const viewport = $('.stock-view').getDateWindow(), result = tradingEngine.runBatch(input);
  assert.equal(result.tested, (Object.keys(tradingEngine.templateNames).length + 2) * 2);
  workers[0].onmessage({ data: { id: workers[0].data.id, optimization: result } });
  await waitFor(() => $('.trading-status').textContent.startsWith('批量回测完成'));
  assert.equal(window.document.querySelectorAll('.trading-chart-strategy-card').length, result.tested);
  assert.equal(window.document.querySelectorAll('[data-comparison-toggle]').length, result.tested);
  assert.deepEqual($('.stock-view').getDateWindow(), viewport); assert.equal($('.trading-name').value, '刷新前草稿');
  assert.equal(workers.length, 1); assert.equal(ui.requests.filter(req => /\/strategy-context$/.test(req.route)).length, 1);
  window.dispatchEvent(new window.Event('pagehide'));
  const reloaded = startup(t, tradingFixture, savedPreferences(ui));
  await waitFor(() => reloaded.workers[0]?.data);
  assert.equal(reloaded.workers.length, 1); assert.equal(reloaded.workers[0].data.mode, 'batch');
  assert.equal(reloaded.workers[0].data.input.start, input.start); assert.equal(reloaded.workers[0].data.input.strategy.name, input.strategy.name);
  assert.deepEqual(JSON.parse(JSON.stringify(reloaded.$('.stock-view').getDateWindow())), JSON.parse(JSON.stringify(viewport)));
  assert.deepEqual(ui.errors, []); assert.deepEqual(reloaded.errors, []);
});

test('startup batch waits for the latest selected stock and ignores stale initial quotes', async t => {
  const loads = [], ui = startup(t, req => /^\/api\/stocks\/\d{6}$/.test(req.route) ? new Promise(resolve => loads.push({ req, resolve })) : tradingFixture(req)), { $, workers } = ui;
  await waitFor(() => loads.length === 1);
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => loads.length === 2);
  assert.equal(loads[0].req.signal.aborted, true);
  loads[0].resolve(tradingFixture(loads[0].req));
  await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(workers.length, 0);
  loads[1].resolve(tradingFixture(loads[1].req)); await waitFor(() => workers[0]?.data);
  assert.equal(workers.length, 1); assert.equal(workers[0].data.mode, 'batch'); assert.equal($('.stock-name h2').textContent, '股票乙');
  assert.equal(ui.requests.filter(req => /\/strategy-context$/.test(req.route)).length, 1);
  assert.deepEqual(ui.errors, []);
});

test('leaving trading during startup cancels the queued automatic batch', async t => {
  let load;
  const ui = startup(t, req => /^\/api\/stocks\/\d{6}$/.test(req.route) ? new Promise(resolve => { load = { req, resolve }; }) : tradingFixture(req)), { $, window, workers } = ui;
  await waitFor(() => load); $('[data-view="chart"]').click();
  load.resolve(tradingFixture(load.req)); await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal(workers.length, 0); assert.equal(window.document.body.dataset.workspaceView, 'chart');
  $('[data-view="trading"]').click(); await waitFor(() => workers[0]?.data);
  assert.equal(workers.length, 1); assert.equal(workers[0].data.mode, 'batch'); assert.deepEqual(ui.errors, []);
});

test('startup quote failures show retry without launching any strategy worker', async t => {
  const ui = startup(t, req => /^\/api\/stocks\/\d{6}$/.test(req.route)
    ? new Response(JSON.stringify({ error: '测试行情读取失败' }), { status: 500, headers: { 'Content-Type': 'application/json' } }) : tradingFixture(req));
  await waitFor(() => ui.$('.retry-stock') && ui.$('#app').getAttribute('aria-busy') === 'false');
  assert.equal(ui.workers.length, 0); assert.match(ui.$('#app').textContent, /测试行情读取失败/);
  assert.equal(ui.requests.filter(req => /\/strategy-context$/.test(req.route)).length, 0); assert.deepEqual(ui.errors, []);
});

test('restoring chart view waits for entry into trading to run strategies', async t => {
  const ui = startup(t, tradingFixture, storageFor('chart')), { $, workers } = ui;
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal(workers.length, 0);
  $('[data-view="trading"]').click(); await waitFor(() => workers[0]?.data);
  assert.equal(workers.length, 1); assert.equal(workers[0].data.mode, 'batch'); assert.deepEqual(ui.errors, []);
});
