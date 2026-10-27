const test = require('node:test');
const assert = require('node:assert/strict');
const {
  fs, path, JSDOM, indicators, indicatorParameters,
  currentBarDefaults, allTimeframesFixture, project, times, year,
  dates, stocks, summary, coverage, overallSummary,
  dailySummary, indices, waitFor, setup, markerBoards,
  jsonResponse, tradingEngine, tradingFixture, tradingStorage, rangeReturnFixture,
  chipResponse, markerPayload, referenceFixture, setMarkerThresholds, savedPreferences
} = require('./ui-fixture.cjs');

test('strategy reference preparation can be cancelled and late replies never create workers or replace the chart', async t => {
  const pending = [], workers = [], ui = setup(t, req => /\/strategy-context$/.test(req.route) ? new Promise(resolve => pending.push({ req, resolve })) : tradingFixture(req), undefined, tradingStorage()), { $, window } = ui;
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.terminated = true; } };
  await waitFor(() => !$('.trading-all').disabled);
  const name = $('.stock-name h2').textContent;
  $('.trading-all').click(); await waitFor(() => pending.length === 1);
  assert.match($('.trading-status').textContent, /准备参考行情/); assert.equal($('.trading-cancel').hidden, false);
  $('.trading-cancel').click(); assert.equal(pending[0].req.signal.aborted, true);
  pending[0].resolve(jsonResponse({ version: 1 }));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(workers.length, 0); assert.equal($('.stock-name h2').textContent, name); assert.match($('.trading-status').textContent, /已取消/);
  $('.trading-all').click(); await waitFor(() => pending.length === 2);
  const query = new URL(pending[1].req.url, window.location.href).searchParams, bars = Array.from({ length: 120 }, (_, i) => [new Date(Date.UTC(Number(year), 0, 5 + i)).toISOString().slice(0, 10), '15:00', 20, 21, 19, 20, 1000]);
  pending[1].resolve(jsonResponse({ ...require('./trading-fixture.cjs').referenceDataFor(bars), key: '000001', period: query.get('period'), adjustment: query.get('adjust'), anchorDate: query.get('anchorDate') }));
  await waitFor(() => workers[0]?.data);
  assert.equal(workers[0].data.mode, 'batch'); assert.equal(ui.requests.filter(req => /\/strategy-context$/.test(req.route)).length, 2);
  assert.deepEqual(ui.errors, []);
});

test('reference frame edits are atomic, preserve unrelated overrides and persist alongside daily main parameters', async t => {
  const strategy = tradingEngine.template('timeframeResonance'); strategy.parameters.periodOverrides.month = { ma: { periods: [2, 6] } };
  const ui = setup(t, tradingFixture, undefined, tradingStorage(strategy)), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  const field = (group, key) => $(`#trading-settings [data-parameter-group="${group}"][data-parameter-field="${key}"]`);
  assert.equal(field('frameTrend', 'fast').value, '4'); assert.equal(field('frameTrend', 'slow').value, '12');
  assert.match($('#trading-settings [data-parameter-section="frameTrend"] .parameter-source').textContent, /参考周线/);
  field('ma', 'periods').value = '3,8'; field('frameTrend', 'fast').value = '3'; field('frameTrend', 'slow').value = '9';
  $('#trading-settings .indicator-apply').click();
  const saved = JSON.parse(window.localStorage.getItem('kline30.trading-system.v1'));
  assert.deepEqual(saved.draft.parameters.dailyParameters.ma.periods, [3, 8]);
  assert.deepEqual(saved.draft.parameters.periodOverrides.week.frameTrend, { fast: 3, slow: 9 });
  assert.deepEqual(saved.draft.parameters.periodOverrides.month.ma.periods, [2, 6]);
  $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  $('.trading-viewed-parameters').click(); assert.match($('.trading-review-snapshot').textContent, /周线参数.*3.*9/);
  assert.match($('.trading-review-snapshot').textContent, /参考行情.*测试股票/);
  const restored = setup(t, tradingFixture, undefined, { ...tradingStorage(strategy), 'kline30.trading-system.v1': JSON.stringify(saved) });
  await waitFor(() => !restored.$('.trading-run').disabled);
  assert.equal(restored.$('#trading-settings [data-parameter-group="frameTrend"][data-parameter-field="fast"]').value, '3');
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('a missing industry skips dependent batch entries and renders the unavailable starting strategy without hiding other results', async t => {
  const ui = setup(t, req => {
    if (!/\/strategy-context$/.test(req.route)) return tradingFixture(req);
    const query = new URL(req.url, 'http://localhost').searchParams, bars = dates.map(date => [date, '15:00', 20, 21, 19, 20, 1000]), data = require('./trading-fixture.cjs').referenceDataFor(bars);
    data.references.industry = { bars: [], error: '行业日线未下载' };
    return jsonResponse({ ...data, key: '000001', period: query.get('period'), adjustment: query.get('adjust'), anchorDate: query.get('anchorDate') });
  }, undefined, tradingStorage(tradingEngine.template('indexResonance'))), { $, window } = ui;
  await waitFor(() => !$('.trading-all').disabled);
  $('.trading-all').click(); await waitFor(() => $('.trading-status').textContent.startsWith('批量回测完成'));
  assert.match($('.trading-reference-skipped').textContent, /行业日线未下载/);
  assert.match($('.trading-search-data').textContent, /起始策略.*未运行/);
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, (Object.keys(tradingEngine.templateNames).length - 1) * 2);
  assert.deepEqual(ui.errors, []);
});

test('decimal strategy parameters keep their value in minute-frame overrides after refresh', async t => {
  const storage = tradingStorage(tradingEngine.template('supertrend')), prefs = JSON.parse(storage['kline30.page-preferences.v1']);
  prefs.period = '30'; storage['kline30.page-preferences.v1'] = JSON.stringify(prefs);
  const ui = setup(t, tradingFixture, undefined, storage), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  const multiplier = $('#trading-settings [data-parameter-group="supertrend"][data-parameter-field="multiplier"]');
  assert.equal(multiplier.value, '3'); assert.equal(multiplier.step, '0.01'); multiplier.value = '2.25';
  $('#trading-settings .indicator-apply').click();
  const saved = window.localStorage.getItem('kline30.trading-system.v1');
  assert.equal(JSON.parse(saved).draft.parameters.periodOverrides['30'].supertrend.multiplier, 2.25);
  assert.equal(JSON.parse(saved).draft.parameters.dailyParameters.supertrend.multiplier, 3);
  const restored = setup(t, tradingFixture, undefined, { ...storage, 'kline30.trading-system.v1': saved });
  await waitFor(() => !restored.$('.trading-run').disabled);
  assert.equal(restored.$('#trading-settings [data-parameter-group="supertrend"][data-parameter-field="multiplier"]').value, '2.25');
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('entering trading runs all strategies immediately, includes saved strategies and does not duplicate an active batch', async t => {
  const storage = tradingStorage(), page = JSON.parse(storage['kline30.page-preferences.v1']), saved = JSON.parse(storage['kline30.trading-system.v1']);
  page.view = 'chart'; saved.records = [{ id: 'saved-ema', strategy: tradingEngine.template('ema') }];
  storage['kline30.page-preferences.v1'] = JSON.stringify(page); storage['kline30.trading-system.v1'] = JSON.stringify(saved);
  const workers = [], scrolled = [], ui = setup(t, tradingFixture, undefined, storage), { $, window } = ui;
  window.HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this); };
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.terminated = true; } };
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-svg'));
  const priceReads = ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
  scrolled.length = 0;
  assert.equal(workers.length, 0);
  $('[data-view="trading"]').click();
  await waitFor(() => workers.length === 1);
  assert.equal(workers.length, 1); assert.equal(workers[0].data.mode, 'batch');
  assert.equal(workers[0].data.input.includeReverse, true);
  assert.equal(workers[0].data.input.saved.length, 1); assert.match($('.trading-status').textContent, /正在运行所有策略/);
  $('[data-view="trading"]').click(); assert.equal(workers.length, 1);
  const batch = tradingEngine.runBatch(workers[0].data.input);
  assert.equal(batch.tested, (Object.keys(tradingEngine.templateNames).length + 2) * 2); assert.equal(batch.rows.filter(row => row.direction === 'reverse').length, Object.keys(tradingEngine.templateNames).length + 2);
  workers[0].onmessage({ data: { id: workers[0].data.id, optimization: batch } });
  await waitFor(() => $('.trading-status').textContent.startsWith('批量回测完成'));
  assert.equal($('#trading-system').hidden, false); assert.equal($('.trading-comparison').hidden, false);
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, batch.tested);
  assert.match($('.trading-comparison-note').textContent, /股票甲/);
  assert.deepEqual(scrolled, []);
  $('[data-view="chart"]').click(); $('[data-view="trading"]').click();
  assert.equal(workers.length, 2); assert.equal(workers[1].data.mode, 'batch');
  assert.equal(ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length, priceReads);
  $('.trading-cancel').click(); assert.deepEqual(ui.errors, []);
});

test('entering trading during loading waits for the latest stock before running all strategies', async t => {
  const loads = [], workers = [], storage = tradingStorage(), prefs = JSON.parse(storage['kline30.page-preferences.v1']);
  prefs.view = 'chart'; storage['kline30.page-preferences.v1'] = JSON.stringify(prefs);
  const ui = setup(t, req => /^\/api\/stocks\/\d{6}$/.test(req.route) ? new Promise(resolve => loads.push({ req, resolve })) : tradingFixture(req), undefined, storage), { $, window } = ui;
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => loads.length === 1);
  $('[data-view="trading"]').click(); $('[data-view="trading"]').click();
  assert.equal(workers.length, 0); assert.match($('.trading-status').textContent, /行情载入后自动运行所有策略/);
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => loads.length === 2);
  loads[0].resolve(tradingFixture(loads[0].req));
  await new Promise(resolve => setTimeout(resolve, 20)); assert.equal(workers.length, 0);
  loads[1].resolve(tradingFixture(loads[1].req)); await waitFor(() => workers.length === 1);
  assert.equal(workers[0].data.mode, 'batch'); assert.equal($('.stock-name h2').textContent, '股票乙');
  assert.equal(workers[0].data.input.includeReverse, true);
  workers[0].onmessage({ data: { id: workers[0].data.id, optimization: tradingEngine.runBatch(workers[0].data.input) } });
  assert.match($('.trading-comparison-note').textContent, /股票乙/); assert.deepEqual(ui.errors, []);
});

test('leaving trading cancels a queued batch and reentering after quotes arrive starts it', async t => {
  let load;
  const workers = [], storage = tradingStorage(), prefs = JSON.parse(storage['kline30.page-preferences.v1']);
  prefs.view = 'chart'; storage['kline30.page-preferences.v1'] = JSON.stringify(prefs);
  const ui = setup(t, req => /^\/api\/stocks\/\d{6}$/.test(req.route) ? new Promise(resolve => { load = { req, resolve }; }) : tradingFixture(req), undefined, storage), { $, window } = ui;
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => load); $('[data-view="trading"]').click(); $('[data-view="chart"]').click();
  load.resolve(tradingFixture(load.req)); await waitFor(() => $('#app').getAttribute('aria-busy') === 'false');
  assert.equal(workers.length, 0); assert.equal(window.document.body.dataset.workspaceView, 'chart');
  $('[data-view="trading"]').click(); await waitFor(() => workers.length === 1); assert.equal(workers.length, 1); assert.equal(workers[0].data.mode, 'batch');
  $('.trading-cancel').click(); assert.deepEqual(ui.errors, []);
});

test('failed quotes clear a queued entry batch without running the retained stock automatically', async t => {
  let load;
  const workers = [], storage = tradingStorage(), prefs = JSON.parse(storage['kline30.page-preferences.v1']);
  prefs.view = 'chart'; storage['kline30.page-preferences.v1'] = JSON.stringify(prefs);
  const ui = setup(t, req => req.route === '/api/stocks/000002' ? new Promise(resolve => { load = { req, resolve }; }) : tradingFixture(req), undefined, storage), { $, window } = ui;
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-svg'));
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => load); $('[data-view="trading"]').click();
  load.resolve(new Response(JSON.stringify({ error: '测试行情读取失败' }), { status: 500, headers: { 'Content-Type': 'application/json' } }));
  await waitFor(() => $('.stock-load-toast').dataset.state === 'error' && !$('.trading-run').disabled);
  assert.equal(workers.length, 0); assert.equal($('.stock-name h2').textContent, '股票甲');
  $('[data-view="trading"]').click(); await waitFor(() => workers.length === 1); assert.equal(workers.length, 1); assert.equal(workers[0].data.mode, 'batch');
  $('.trading-cancel').click(); assert.deepEqual(ui.errors, []);
});

test('contextual settings and chart-local indicator controls preserve combinations, values and keyboard access', async t => {
  const ui = setup(t, tradingFixture, undefined, { ...tradingStorage(), 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none', view: 'chart' }) }), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-svg'));
  const requests = ui.requests.length;
  $('[data-chart-overlay="sma"]').click(); $('[data-chart-overlay="regression"]').click();
  await waitFor(() => window.document.querySelectorAll('[data-main-indicator]').length >= 5);
  assert.equal($('.main-indicator-select').value, 'custom');
  $('[data-chart-overlay="sma"]').click();
  await waitFor(() => window.document.querySelectorAll('[data-main-indicator]').length === 2);
  assert.equal($('.main-indicator-select').value, 'regression');
  $('[data-chart-sub="rsi"]').click(); await waitFor(() => $('.sub-legend-title').textContent.includes('RSI'));
  assert.equal($('.sub-indicator-select').value, 'rsi');
  assert.equal($('.chart-sub-select'), null);
  $('[data-chart-sub="mfi"]').click();
  await waitFor(() => $('.sub-legend-title').textContent.includes('MFI'));
  assert.equal($('.sub-indicator-select').value, 'mfi');
  assert.equal(window.document.querySelectorAll('[data-chart-sub]').length, Object.keys(indicators.subNames).length);
  assert.equal(window.document.querySelectorAll('[data-chart-overlay]').length, Object.keys(indicators.overlayNames).length + 1);
  assert.equal(window.document.querySelectorAll('.main-indicator-button').length, Object.keys(indicators.overlayNames).length + 1);
  assert.equal(window.document.querySelectorAll('.sub-indicator-button').length, Object.keys(indicators.subNames).length);
  $('[data-chart-overlay="hma"]').click();
  await waitFor(() => $('[data-main-indicator="hma5"]'));
  assert.ok($('[data-main-indicator="regression"]'));
  $('[data-chart-overlay="none"]').click();
  await waitFor(() => !window.document.querySelectorAll('[data-main-indicator]').length);
  assert.equal($('[data-chart-overlay="none"]').getAttribute('aria-pressed'), 'true');
  $('[data-chart-sub="rsi"]').focus();
  $('[data-chart-sub="rsi"]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, $('[data-chart-sub="rangeReturn"]'));
  window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'p', altKey: true, bubbles: true, cancelable: true }));
  assert.equal($('.analysis-section').open, true);
  assert.equal($('.analysis-tab[aria-selected="true"]').dataset.analysis, 'gaps');
  $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 't', altKey: true, bubbles: true, cancelable: true }));
  assert.equal($('.slot-filter').open, true);
  $('.candle-color-select').value = 'previousLow'; $('.candle-color-select').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('[data-color-mode="previousLow"]').getAttribute('aria-pressed'), 'true');
  const settings = window.localStorage.getItem('kline30.chart-indicators.v3');
  $('[data-tool-tab="references"]').click(); assert.equal($('#primary-tools').hidden, true); assert.equal($('#chart-reference-markers').hidden, false);
  $('[data-tool-tab="references"]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, $('[data-tool-tab="subIndicators"]'));
  assert.equal($('#sub-indicator-tools').hidden, false);
  assert.equal($('#primary-tools').hidden, true);
  $('[data-tool-tab="subIndicators"]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, $('[data-tool-tab="colors"]'));
  assert.equal($('#candle-color-tools').hidden, false);
  assert.equal($('#primary-tools').hidden, true);
  $('[data-tool-tab="colors"]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, $('[data-tool-tab="backgrounds"]'));
  assert.equal($('#chart-background-tools').hidden, false);
  assert.equal($('#candle-color-tools').hidden, true);
  $('[data-tool-tab="backgrounds"]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, $('[data-tool-tab="primary"]')); assert.equal($('#primary-tools').hidden, false);
  assert.equal($('#chart-reference-markers').hidden, true);
  $('[data-tool-tab="primary"]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, $('[data-tool-tab="information"]'));
  assert.equal($('#chart-information').hidden, false);
  assert.equal($('#primary-tools').hidden, true);
  $('[data-tool-tab="information"]').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, $('[data-tool-tab="primary"]'));
  assert.equal($('#chart-information').hidden, true);
  $('[data-view="statistics"]').click(); assert.equal($('[data-tool-tab="references"]').hidden, true);
  assert.equal($('[data-tool-tab="backgrounds"]').hidden, true);
  assert.equal($('[data-tool-tab="colors"]').hidden, true);
  assert.equal($('[data-tool-tab="subIndicators"]').hidden, true);
  assert.equal($('[data-tool-tab="information"]').hidden, true);
  assert.equal($('.tool-tabs').hidden, true);
  $('[data-view="chart"]').click(); assert.equal($('[data-tool-tab="references"]').hidden, false);
  assert.equal($('[data-tool-tab="backgrounds"]').hidden, false);
  assert.equal($('[data-tool-tab="colors"]').hidden, false);
  assert.equal($('[data-tool-tab="subIndicators"]').hidden, false);
  assert.equal($('.tool-tabs').hidden, false);
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), settings);
  assert.equal($('.view-switch').closest('header').className, 'stock-heading');
  assert.equal($('#refresh-stock').closest('header').className, 'stock-heading');
  const utilities = $('.header-utility-menu');
  for (const width of [768, 390, 768]) {
    window.innerWidth = width; window.dispatchEvent(new window.Event('resize'));
    assert.equal(utilities.open, width > 760);
  }
  assert.equal(ui.requests.filter(row => /^\/api\/stocks\/\d{6}$/.test(row.route)).length, 1);
  assert.ok(ui.requests.length >= requests); assert.deepEqual(ui.errors, []);
});

test('trading chart expansion retains the shared window and immutable comparison and restores after refresh', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-run').disabled);
  assert.equal($('.slot-filter').open, false);
  $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 't', altKey: true, bubbles: true, cancelable: true }));
  assert.equal($('.slot-filter').open, true);
  $('.trading-run').click(); const worker = workers[0], result = tradingEngine.runBacktest(worker.data.input), snapshot = JSON.stringify(result);
  worker.onmessage({ data: { id: worker.data.id, result } }); $('.trading-add-comparison').click();
  await waitFor(() => window.document.querySelectorAll('[data-trading-fill]').length === result.trades.reduce((count, trade) => count + (trade.status === 'closed' ? 2 : 1), 0));
  const before = $('.stock-view').getDateWindow(), path = $('[data-comparison-curve]').getAttribute('d'), fills = window.document.querySelectorAll('[data-trading-fill]').length;
  const compactHeight = Number($('.chart-svg').getAttribute('viewBox').split(' ')[3]);
  $('.trading-chart-expand').click();
  await waitFor(() => Number($('.chart-svg').getAttribute('viewBox').split(' ')[3]) > compactHeight);
  assert.equal($('.trading-chart-expand').getAttribute('aria-expanded'), 'true');
  assert.deepEqual($('.stock-view').getDateWindow(), before);
  assert.equal($('[data-comparison-curve]').getAttribute('d'), path); assert.equal(window.document.querySelectorAll('[data-trading-fill]').length, fills);
  assert.equal(workers.length, 1); assert.equal(JSON.stringify(result), snapshot);
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1')).tradingChartExpanded === true);
  const saved = window.localStorage.getItem('kline30.page-preferences.v1');
  const restored = setup(t, tradingFixture, undefined, { ...tradingStorage(), 'kline30.page-preferences.v1': saved });
  await waitFor(() => !restored.$('.trading-run').disabled);
  assert.equal(restored.$('.trading-chart-expand').getAttribute('aria-expanded'), 'true');
  assert.ok(Number(restored.$('.chart-svg').getAttribute('viewBox').split(' ')[3]) > compactHeight);
  assert.deepEqual(ui.errors, []);
});

test('loading failures keep header actions reachable when both sidebars were hidden and cached stock recovery reuses them', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000002' ? new Response(JSON.stringify({ error: '测试读取失败' }), { status: 500, headers: { 'Content-Type': 'application/json' } }) : tradingFixture(req), undefined,
    { ...tradingStorage(), 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none', view: 'chart' }) }), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const views = $('.view-switch'), refresh = $('#refresh-stock');
  $('#toggle-left-sidebar').click(); $('#toggle-right-sidebar').click();
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => $('.retry-stock'));
  assert.equal($('#layout-controls-home').hidden, true); assert.equal(views.closest('header').className, 'stock-heading');
  assert.equal($('.stock-name h2').textContent, '股票甲'); assert.match($('.stock-load-toast').textContent, /股票乙加载失败.*已保留股票甲/s);
  assert.equal($('#refresh-stock'), refresh); assert.equal($('.layout-controls').closest('header').className, 'stock-heading');
  $('#toggle-left-sidebar').click(); assert.equal($('#stock-navigation').hidden, false);
  $('.stock-nav[data-key="000001"]').click(); await waitFor(() => $('.chart-svg'));
  assert.equal($('.view-switch'), views); assert.equal($('#refresh-stock'), refresh);
  assert.equal(views.closest('header').className, 'stock-heading'); assert.equal(window.document.querySelectorAll('#refresh-stock').length, 1);
  assert.equal($('#layout-controls-home').hidden, true); assert.deepEqual(ui.errors, []);
});

test('stock loading floats over the unchanged chart and completed strategy until the latest stock arrives', async t => {
  let load;
  const ui = setup(t, req => req.route === '/api/stocks/000002' ? new Promise(resolve => { load = { req, resolve }; }) : tradingFixture(req), undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  const view = $('.stock-view'), candle = $('[data-candle-body-index]'), strategy = $('.trading-chart-strategy').textContent, trades = $('.trading-trades').textContent;
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => load);
  assert.equal($('.stock-view'), view); assert.equal($('[data-candle-body-index]'), candle);
  assert.equal($('.trading-chart-strategy').textContent, strategy); assert.equal($('.trading-trades').textContent, trades);
  assert.equal($('.stock-load-toast').hidden, true);
  await waitFor(() => !$('.stock-load-toast').hidden);
  assert.equal($('.stock-load-toast').hidden, false); assert.match($('.stock-load-toast').textContent, /正在加载股票乙.*仍显示股票甲/s);
  assert.equal($('#app').getAttribute('aria-busy'), 'true'); assert.equal($('.trading-run').disabled, true); assert.equal($('.chart-panel').inert, true);
  $('.trading-template').value = 'ema'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.match($('.trading-status').textContent, /行情载入后自动回测/);
  load.resolve(tradingFixture(load.req));
  await waitFor(() => $('.stock-name h2').textContent === '股票乙' && $('.trading-status').textContent.startsWith('批量回测完成'));
  assert.notEqual($('.stock-view'), view); assert.equal($('.stock-load-toast').hidden, true); assert.equal($('.chart-panel').inert, undefined);
  assert.match($('.trading-comparison-note').textContent, /股票乙/); assert.ok(window.document.querySelectorAll('.trading-chart-strategy').length >= 24);
  assert.equal($('.trading-name').value, 'EMA趋势');
  assert.deepEqual(ui.errors, []);
});

test('stock switches automatically run all strategies after loading and stale batches cannot replace the latest comparison', async t => {
  let load;
  const workers = [], ui = setup(t, req => req.route === '/api/stocks/000002' ? new Promise(resolve => { load = { req, resolve }; }) : tradingFixture(req), undefined, tradingStorage()), { $, window } = ui;
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.terminated = true; } };
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-run').click(); const old = workers[0], view = $('.stock-view');
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => load);
  assert.equal(old.terminated, true); assert.equal($('.stock-view'), view); assert.equal(workers.length, 1);
  load.resolve(tradingFixture(load.req)); await waitFor(() => workers.length === 2);
  assert.equal(workers[1].data.mode, 'batch'); assert.equal($('.trading-run').disabled, true);
  assert.equal(workers[1].data.input.includeReverse, true);
  $('.stock-nav[data-key="000001"]').click(); await waitFor(() => workers.length === 3);
  assert.equal(workers[1].terminated, true); assert.equal(workers[2].data.mode, 'batch');
  assert.equal(workers[2].data.input.includeReverse, true);
  workers[1].onmessage({ data: { id: workers[1].data.id, optimization: tradingEngine.runBatch(workers[1].data.input) } });
  assert.equal($('.trading-comparison').hidden, true);
  workers[2].onmessage({ data: { id: workers[2].data.id, optimization: tradingEngine.runBatch(workers[2].data.input) } });
  assert.match($('.trading-status').textContent, /批量回测完成/); assert.match($('.trading-comparison-note').textContent, /股票甲/);
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, (Object.keys(tradingEngine.templateNames).length + 1) * 2);
  assert.equal($('.stock-load-toast').hidden, true); assert.deepEqual(ui.errors, []);
});

test('failed refresh retains a usable view and retry requests fresh data while stale stock replies leave it unchanged', async t => {
  const loads = [];
  let delay = false;
  const ui = setup(t, req => /^\/api\/stocks\/\d{6}$/.test(req.route) && delay ? new Promise(resolve => loads.push({ req, resolve })) : tradingFixture(req), undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  const view = $('.stock-view'); delay = true;
  $('#refresh-stock').click(); await waitFor(() => loads.length === 1);
  loads[0].resolve(new Response(JSON.stringify({ error: '刷新测试失败' }), { status: 500 }));
  await waitFor(() => $('.stock-load-toast').dataset.state === 'error');
  assert.equal($('.stock-view'), view); assert.equal($('.chart-panel').inert, false); assert.equal($('.trading-run').disabled, false);
  $('.stock-load-toast .retry-stock').click(); await waitFor(() => loads.length === 2);
  assert.match(loads[1].req.url, /refresh=1/);
  loads[1].resolve(tradingFixture(loads[1].req));
  await waitFor(() => !$('.trading-run').disabled);
  assert.notEqual($('.stock-view'), view);
  const refreshed = $('.stock-view'); $('.stock-nav[data-key="000002"]').click(); await waitFor(() => loads.length === 3);
  $('.stock-nav[data-key="000001"]').click(); await waitFor(() => $('#app').getAttribute('aria-busy') === 'false');
  assert.equal(loads[2].req.signal.aborted, true); assert.equal($('.stock-view'), refreshed);
  loads[2].resolve(tradingFixture(loads[2].req)); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal($('.stock-view'), refreshed); assert.equal($('.stock-load-toast').hidden, true); assert.equal($('.chart-panel').inert, false);
  assert.deepEqual(ui.errors, []);
});

test('trading view reuses the chart, runs full history and links immutable results to marks and trade cursor', async t => {
  const strategy = tradingEngine.template(); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  const ui = setup(t, tradingFixture, undefined, tradingStorage(strategy)), { $, window } = ui;
  await waitFor(() => $('.chart-svg') && !$('.trading-run').disabled);
  assert.equal(window.document.body.dataset.workspaceView, 'trading'); assert.equal($('#app').hidden, false);
  assert.equal($('#chart-indicators').hidden, true); assert.equal($('#trading-settings').hidden, false);
  const priceRequests = () => ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length, reads = priceRequests();
  $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  await waitFor(() => $('[data-trading-fill]'));
  const data = JSON.parse(window.localStorage.getItem('kline30.trading-system.v1'));
  assert.deepEqual(data.draft.parameters.dailyParameters.ma.periods, [3, 8]);
  assert.equal(priceRequests(), reads); assert.match($('.trading-result-note').textContent, /股票甲.*日线/);
  const marks = window.document.querySelectorAll('[data-trading-fill]').length;
  $('.range-preset[data-days="20"]').click(); await waitFor(() => $('.zoom-size').textContent === '20 / 120 天');
  assert.ok(window.document.querySelectorAll('[data-trading-fill]').length < marks);
  const button = $('.trading-trades button'), index = button.dataset.tradingIndex;
  button.click(); await waitFor(() => $('.sub-indicator-legend').dataset.readingIndex === index);
  assert.equal($('.tooltip').dataset.pinned, 'true'); assert.match($('.tooltip').textContent, /买入成交/);
  $('.trading-export').click(); assert.match(ui.downloads.at(-1), /^kline30-trading-000001-/);
  $('[data-view="chart"]').click(); assert.equal($('#trading-system').hidden, true);
  await waitFor(() => !$('[data-trading-fill]'));
  $('[data-view="trading"]').click(); await waitFor(() => $('.trading-status').textContent.startsWith('批量回测完成') && $('[data-trading-fill]'));
  assert.deepEqual(ui.errors, []);
});

test('chart strategy selection reviews cached fills and net returns without changing the editor, window or snapshots', async t => {
  const strategy = tradingEngine.template(); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  const ui = setup(t, tradingFixture, undefined, tradingStorage(strategy)), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.stopped = true; } };
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-run').click(); const first = tradingEngine.runBacktest(workers[0].data.input), original = JSON.stringify(first);
  workers[0].onmessage({ data: { id: workers[0].data.id, result: first } });
  await waitFor(() => $('[data-trading-return]'));
  const firstId = $('.trading-chart-strategy[aria-selected="true"]').dataset.reviewSelect;
  $('.trading-template').value = 'rsi'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true }));
  const second = tradingEngine.runBacktest(workers[1].data.input); workers[1].onmessage({ data: { id: workers[1].data.id, result: second } });
  assert.equal(window.document.querySelectorAll('.trading-chart-strategy-card').length, 2);
  assert.equal(window.document.querySelectorAll('.trading-chart-strategy').length, 4);
  $('.trading-name').value = '保留我的草稿'; $('.trading-name').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.range-preset[data-days="20"]').click(); await waitFor(() => $('.zoom-size').textContent === '20 / 120 天');
  const before = $('.stock-view').getDateWindow(), draft = window.localStorage.getItem('kline30.trading-system.v1'), reads = ui.requests.length;
  $(`[data-review-select="${firstId}"]`).click();
  assert.equal($('.trading-name').value, '保留我的草稿'); assert.equal(window.localStorage.getItem('kline30.trading-system.v1'), draft);
  assert.deepEqual($('.stock-view').getDateWindow(), before); assert.equal(ui.requests.length, reads); assert.equal(workers.length, 2);
  assert.match($('.trading-viewed-name').textContent, /均线交叉/);
  $('.range-preset[data-days="120"]').click(); await waitFor(() => $('.zoom-size').textContent === '120 / 120 天' && $('[data-trading-return]'));
  const closed = first.trades.find(row => row.status === 'closed'), marker = $(`[data-trading-return="${closed.id}"]`);
  assert.ok(marker.textContent.includes(closed.returnPct.toFixed(2)));
  marker.querySelector('text').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal($('.tooltip').dataset.pinned, 'true'); assert.match($('.tooltip').textContent, /本笔净收益.*净盈亏/);
  assert.equal($('.chart-date-cursor').dataset.cursorDate, closed.sellDate);
  await waitFor(() => $('[data-trading-connector]'));
  $('[data-trading-display="points"]').click(); await waitFor(() => !$('[data-trading-marker]'));
  assert.ok($('[data-trading-return]')); assert.equal($('[data-trading-fill]'), null);
  $('[data-trading-display="returns"]').click(); await waitFor(() => !$('[data-trading-return]'));
  $('[data-trading-display="points"]').click(); await waitFor(() => $('[data-trading-marker]'));
  assert.equal($('[data-trading-return]'), null);
  $('.trading-viewed-parameters').click(); assert.equal($('.trading-review-snapshot').closest('dialog').open, true);
  assert.match($('.trading-review-snapshot').textContent, /均线交叉.*买入条件/); assert.equal($('.trading-name').value, '保留我的草稿');
  $('.trading-review-snapshot').closest('dialog').querySelector('[data-review-close]').click();
  const focused = $('.trading-chart-strategy'); focused.focus();
  focused.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, window.document.querySelectorAll('.trading-chart-strategy')[1]);
  assert.equal($('.chart-date-cursor').dataset.cursorDate, closed.sellDate);
  assert.equal(JSON.stringify(first), original); assert.deepEqual(ui.errors, []);
  const restored = setup(t, tradingFixture, undefined, { ...tradingStorage(strategy), 'kline30.trading-chart.v1': window.localStorage.getItem('kline30.trading-chart.v1') });
  await waitFor(() => !restored.$('.trading-run').disabled);
  assert.equal(restored.$('[data-trading-display="returns"]').getAttribute('aria-pressed'), 'false');
  assert.equal(restored.$('[data-trading-display="points"]').getAttribute('aria-pressed'), 'true');
});

test('chart review keeps parameter versions, cancels superseded runs and clears stock and timeframe results', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.stopped = true; } };
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-run').click(); const a = tradingEngine.runBacktest(workers[0].data.input);
  workers[0].onmessage({ data: { id: workers[0].data.id, result: a } });
  $('.trading-position').value = '20'; $('.trading-position').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.trading-run').click(); const b = tradingEngine.runBacktest(workers[1].data.input);
  workers[1].onmessage({ data: { id: workers[1].data.id, result: b } });
  assert.equal(window.document.querySelectorAll('.trading-chart-strategy-card').length, 2);
  assert.match($('.trading-chart-strategy-card h4').textContent, /版本1/);
  assert.match(window.document.querySelectorAll('.trading-chart-strategy-card h4')[1].textContent, /版本2/);
  $('.trading-run').click(); const pending = workers[2];
  $('.trading-chart-strategy').click(); assert.equal(pending.stopped, true);
  pending.onmessage({ data: { id: pending.data.id, result: b } });
  assert.match($('.trading-viewed-name').textContent, /版本1/); assert.equal($('.trading-position').value, '20');
  $('.trading-chart-all').click(); assert.equal($('.trading-review-search').closest('dialog').open, true);
  $('.trading-review-search').value = 'MACD'; $('.trading-review-search').dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(window.document.querySelectorAll('[data-review-run]').length, 1);
  $('[data-review-run]').click(); assert.equal($('.trading-review-search').closest('dialog').open, false);
  assert.equal(workers.length, 4); assert.equal($('.trading-name').value, 'MACD交叉');
  workers[3].onmessage({ data: { id: workers[3].data.id, result: tradingEngine.runBacktest(workers[3].data.input) } });
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => $('.stock-view')?.stockData?.key === '000002');
  assert.equal(window.document.querySelectorAll('.trading-chart-strategy').length, 0); assert.equal($('[data-trading-marker]'), null);
  const stockBatch = workers.at(-1); assert.equal(stockBatch.data.mode, 'batch');
  stockBatch.onmessage({ data: { id: stockBatch.data.id, optimization: tradingEngine.runBatch(stockBatch.data.input) } });
  await waitFor(() => !$('.trading-run').disabled);
  assert.ok(window.document.querySelectorAll('.trading-chart-strategy').length >= 24);
  $('.chart-period-button[data-period="week"]').click(); await waitFor(() => $('.chart-period-button[data-period="week"]')?.getAttribute('aria-pressed') === 'true' && !$('.trading-run').disabled);
  assert.equal(window.document.querySelectorAll('.trading-chart-review').length, 1); assert.equal(window.document.querySelectorAll('.trading-chart-strategy').length, 0);
  assert.deepEqual(ui.errors, []);
});

test('batch results are all available above Kline and open holdings never show sell profits', async t => {
  const strategy = tradingEngine.template(); strategy.entry.conditions = [{ left: 'price:c', operator: 'gt', right: { value: 0 } }]; strategy.exit.conditions = [];
  const storage = tradingStorage(strategy), saved = JSON.parse(storage['kline30.trading-system.v1']);
  saved.records = Array.from({ length: 30 }, (_, i) => ({ id: 'saved-' + i, strategy: { ...structuredClone(strategy), name: '保存策略' + i, position: i + 1 } }));
  storage['kline30.trading-system.v1'] = JSON.stringify(saved);
  const ui = setup(t, tradingFixture, undefined, storage), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-run').click(); await waitFor(() => $('[data-trading-marker="buy"]'));
  $('.trading-chart-strategy[data-risk-variant="without"]').click();
  await waitFor(() => !$('[data-trading-marker="sell"]') && !$('[data-trading-return]'));
  assert.equal($('[data-trading-marker="sell"]'), null); assert.equal($('[data-trading-return]'), null);
  $('[data-trading-marker="buy"] text').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.tooltip').textContent, /持仓中.*持仓浮动收益/);
  $('.trading-all').click(); await waitFor(() => $('.trading-status').textContent.startsWith('批量回测完成'), 'batch results did not finish');
  const count = window.document.querySelectorAll('.trading-chart-strategy-card').length;
  assert.ok(count > 25); assert.equal(count, window.document.querySelectorAll('[data-comparison-toggle]').length);
  $('.trading-chart-all').click(); assert.equal(window.document.querySelectorAll('.trading-review-list [data-review-select]').length, count);
  $('.trading-review-search').value = '保存策略29'; $('.trading-review-search').dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(window.document.querySelectorAll('.trading-review-list [data-review-select]').length, 1);
  $('.trading-review-list [data-review-select]').click(); assert.equal($('.trading-name').value, strategy.name);
  assert.match($('.trading-viewed-name').textContent, /保存策略29/); assert.deepEqual(ui.errors, []);
});

test('trading rules, independent parameters and named strategies persist without modifying chart settings', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  const before = window.localStorage.getItem('kline30.chart-indicators.v3');
  $('.trading-template').value = 'rsi'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('#trading-settings .trading-name').value = '反转研究'; $('.trading-name').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('#trading-settings [data-side="entry"] .trading-add-condition').click();
  const added = $('#trading-settings [data-side="entry"] [data-condition="1"] .trading-rule-value');
  added.value = '18'; added.dispatchEvent(new window.Event('input', { bubbles: true }));
  $('#trading-settings .trading-parameters').open = true;
  const field = $('#trading-settings [data-parameter-group="rsi"]'); field.value = '7,14'; field.dispatchEvent(new window.Event('input', { bubbles: true }));
  $('#trading-settings .indicator-apply').click();
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), before);
  $('.trading-save').click();
  const saved = JSON.parse(window.localStorage.getItem('kline30.trading-system.v1'));
  assert.deepEqual(saved.draft.parameters.dailyParameters.rsi.periods, [7, 14]); assert.equal(saved.records.length, 1);
  assert.equal(saved.records[0].strategy.entry.conditions.length, 2);
  const reloaded = setup(t, tradingFixture, undefined, tradingStorage(saved.draft));
  await waitFor(() => !reloaded.$('.trading-run').disabled);
  assert.equal(reloaded.$('.trading-name').value, '反转研究'); assert.equal(reloaded.$('#trading-settings [data-parameter-group="rsi"]').value, '7,14');
  $('.trading-copy').click(); assert.equal(JSON.parse(window.localStorage.getItem('kline30.trading-system.v1')).records.length, 2);
  $('.trading-delete').click(); assert.equal(JSON.parse(window.localStorage.getItem('kline30.trading-system.v1')).records.length, 1);
  assert.equal($('.trading-name').value, '反转研究'); assert.deepEqual(ui.errors, []);
});

test('trading keyboard works by default, preserves editing and IME, and keeps view during stock and period changes', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-name').focus();
  window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, isComposing: true, bubbles: true, cancelable: true }));
  assert.doesNotMatch($('.trading-status').textContent, /正在/);
  window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
  await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  $('.trading-name').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, $('.trading-name'));
  $('.trading-name').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  assert.equal($('.tooltip').dataset.pinned, 'true');
  $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, cancelable: true }));
  await waitFor(() => $('.stock-name')?.textContent.includes('股票乙') && $('.trading-status').textContent.startsWith('批量回测完成') && !$('.trading-run').disabled);
  assert.equal(window.document.body.dataset.workspaceView, 'trading'); assert.equal($('.trading-result-data').hidden, false);
  assert.match($('.trading-comparison-note').textContent, /股票乙/);
  assert.ok(window.document.querySelectorAll('.trading-chart-strategy').length >= 24);
  $('.chart-period-button[data-period="30"]').click(); await waitFor(() => $('.trading-coverage').textContent.startsWith('30分钟'));
  assert.equal(window.document.body.dataset.workspaceView, 'trading');
  assert.deepEqual(ui.errors, []);
});

test('old worker completions cannot publish after cancelling, editing, or changing stocks', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(value) { this.input = value; } terminate() { this.terminated = true; } };
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-run').click(); const old = workers[0]; assert.equal($('.trading-cancel').hidden, false);
  $('.trading-cancel').click(); assert.equal(old.terminated, true);
  old.onmessage({ data: { id: old.input.id, result: tradingEngine.runBacktest(old.input.input) } });
  assert.equal($('.trading-result-data').hidden, true);
  $('.trading-run').click(); const editing = workers[1];
  $('.trading-position').value = '50'; $('.trading-position').dispatchEvent(new window.Event('input', { bubbles: true }));
  editing.onmessage({ data: { id: editing.input.id, result: tradingEngine.runBacktest(editing.input.input) } });
  assert.equal($('.trading-result-data').hidden, true);
  $('.trading-run').click(); const switching = workers[2];
  $('#stock-list [data-key="000002"]').click(); await waitFor(() => $('.stock-name')?.textContent.includes('股票乙'));
  switching.onmessage({ data: { id: switching.input.id, result: tradingEngine.runBacktest(switching.input.input) } });
  assert.equal($('.trading-result-data').hidden, true); assert.equal(window.document.body.dataset.workspaceView, 'trading');
  assert.deepEqual(ui.errors, []);
});

test('trading scheme restore keeps old schemes compatible and invalid dates or conditions show useful errors', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  $('.scheme-name').value = '交易方案'; $('.scheme-save').click();
  const records = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'));
  assert.equal(records[0].settings.view, 'trading'); assert.equal(records[0].settings.trading.version, 1);
  $('.trading-template').value = 'macd'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.scheme-restore').click(); await waitFor(() => $('.scheme-status').textContent.startsWith('方案已恢复'));
  assert.equal($('.trading-name').value, '均线交叉'); assert.equal(window.document.body.dataset.workspaceView, 'trading');
  $('.trading-start').value = '2000-01-01'; $('.trading-start').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.includes('日期须在'));
  $('.trading-full-range').click();
  $('#trading-settings [data-side="entry"] .trading-remove-condition').click();
  $('.trading-run').click(); assert.match($('.trading-status').textContent, /买入至少1条/);
  assert.deepEqual(ui.errors, []);
});

test('strategy choices immediately run, default to ten percent, and save configurable volume profit and loss exits', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  assert.equal($('.trading-position').value, '10');
  assert.equal(window.document.querySelectorAll('.trading-template optgroup').length, 7);
  assert.equal(window.document.querySelectorAll('.trading-template option').length, Object.keys(tradingEngine.templateNames).length + 1);
  $('.trading-template').value = 'ema'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('.trading-run').disabled, true);
  await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  assert.match($('.trading-result-note').textContent, /EMA趋势/);
  $('.trading-volume-exits').open = true;
  $('#trading-settings .trading-risk-event[data-risk-side="takeEvents"][value="volumeBear"]').click();
  $('#trading-settings .trading-risk-event[data-risk-side="takeEvents"][value="volumeHigh"]').click();
  $('#trading-settings .trading-risk-event[data-risk-side="stopEvents"][value="volumeBull"]').click();
  $('.trading-volumePeriod').value = '5'; $('.trading-volumePeriod').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.trading-volumeRecordPeriod').value = '10'; $('.trading-volumeRecordPeriod').dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.match($('.trading-volume-note').textContent, /此前5根均量.*此前10根/);
  $('.trading-save').click();
  const saved = JSON.parse(window.localStorage.getItem('kline30.trading-system.v1'));
  assert.deepEqual(saved.draft.risk.takeEvents.types, ['volumeBear', 'volumeHigh']);
  assert.deepEqual(saved.draft.risk.stopEvents.types, ['volumeBull']); assert.equal(saved.draft.risk.eventRelation, 'any');
  $('.trading-template').value = 'mfi'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  $('.trading-saved').value = saved.selectedId; $('.trading-saved').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('.trading-run').disabled, true);
  await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  assert.match($('.trading-result-note').textContent, /EMA趋势/);
  assert.equal($('.trading-volumePeriod').value, '5'); assert.equal($('.trading-volumeRecordPeriod').value, '10');
  assert.equal($('#trading-settings .trading-risk-event[data-risk-side="takeEvents"][value="volumeBear"]').checked, true);
  assert.equal(window.document.activeElement?.closest('#trading-settings') !== null, false);
  assert.deepEqual(ui.errors, []);
});

test('rapid automatic strategy choices cancel old workers and publish only the most recent selected strategy', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.terminated = true; } };
  await waitFor(() => !$('.trading-run').disabled);
  for (const key of ['ema', 'dmi', 'obv']) { $('.trading-template').value = key; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true })); }
  assert.equal(workers.length, 3); assert.ok(workers[0].terminated && workers[1].terminated);
  workers[0].onmessage({ data: { id: workers[0].data.id, result: tradingEngine.runBacktest(workers[0].data.input) } });
  assert.equal($('.trading-result-data').hidden, true);
  workers[2].onmessage({ data: { id: workers[2].data.id, result: tradingEngine.runBacktest(workers[2].data.input) } });
  assert.match($('.trading-result-note').textContent, /OBV量价确认/);
  workers[1].onmessage({ data: { id: workers[1].data.id, result: tradingEngine.runBacktest(workers[1].data.input) } });
  assert.match($('.trading-result-note').textContent, /OBV量价确认/);
  assert.deepEqual(ui.errors, []);
});

test('strategy selection waits for the latest stock load and starts only the last choice', async t => {
  const loads = [], workers = [];
  const ui = setup(t, request => {
    if (/^\/api\/stocks\/\d{6}$/.test(request.route)) return new Promise(resolve => loads.push({ request, resolve }));
  }, undefined, tradingStorage()), { $, window } = ui;
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => loads.length === 1);
  for (const key of ['ema', 'obv']) { $('.trading-template').value = key; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true })); }
  assert.equal(workers.length, 0); assert.match($('.trading-status').textContent, /行情载入后自动回测/);
  $('#stock-list [data-key="000002"]').click();
  await waitFor(() => loads.length === 2);
  loads[1].resolve(tradingFixture(loads[1].request));
  await waitFor(() => workers.length === 1);
  assert.equal(workers[0].data.input.strategy.name, 'OBV量价确认');
  loads[0].resolve(tradingFixture(loads[0].request));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(workers.length, 1);
  workers[0].onmessage({ data: { id: workers[0].data.id, result: tradingEngine.runBacktest(workers[0].data.input) } });
  assert.match($('.trading-result-note').textContent, /股票乙.*OBV量价确认/);
  assert.deepEqual(ui.errors, []);
});

test('editing a selected strategy during loading cancels its automatic run', async t => {
  let load;
  const workers = [], ui = setup(t, request => {
    if (/^\/api\/stocks\/\d{6}$/.test(request.route)) return new Promise(resolve => { load = { request, resolve }; });
  }, undefined, tradingStorage()), { $, window } = ui;
  window.Worker = class { constructor() { workers.push(this); } postMessage() {} terminate() {} };
  await waitFor(() => load);
  $('.trading-template').value = 'ema'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.trading-position').value = '7'; $('.trading-position').dispatchEvent(new window.Event('input', { bubbles: true }));
  load.resolve(tradingFixture(load.request));
  await waitFor(() => !$('.trading-run').disabled);
  assert.equal(workers.length, 0); assert.equal($('.trading-position').value, '7');
  assert.match($('.trading-status').textContent, /点击运行回测/);
  assert.deepEqual(ui.errors, []);
});

test('strategy search shows separate training and validation, applies a candidate immediately and retains independent search preferences', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-search').disabled);
  assert.equal($('.trading-search-objective').value, 'balanced'); assert.equal($('.trading-search-minimum').value, '3');
  assert.match($('.trading-search-depth').selectedOptions[0].textContent, /均衡搜索/);
  $('.trading-search-minimum').value = '1'; $('.trading-search-minimum').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.trading-position').value = '15'; $('.trading-position').dispatchEvent(new window.Event('input', { bubbles: true }));
  const prices = ui.requests.filter(row => /^\/api\/stocks\/\d{6}$/.test(row.route)).length;
  const chartBefore = window.localStorage.getItem('kline30.chart-indicators.v3');
  $('.trading-search').click(); assert.equal($('.trading-run').disabled, true);
  await waitFor(() => $('.trading-status').textContent.startsWith('搜索完成'));
  assert.equal($('.trading-search-results').hidden, false); assert.match($('.trading-search-note').textContent, /训练.*验证/);
  assert.ok(Number($('.trading-search-note').textContent.match(/比较(\d+)组/)[1]) > 75);
  assert.match($('.trading-search-data').textContent, /验证不参与筛选或排名/);
  assert.ok(window.document.querySelectorAll('.trading-ranking tbody tr').length > 0);
  const name = $('.trading-ranking tbody strong').textContent.replace(/^\d+\. /, '');
  $('[data-trading-candidate]').click();
  await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  assert.equal($('.trading-name').value, name); assert.equal($('.trading-position').value, '15');
  assert.ok($('.trading-result-note').textContent.includes(name)); assert.ok($('.trading-ranking'));
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), chartBefore);
  assert.equal(ui.requests.filter(row => /^\/api\/stocks\/\d{6}$/.test(row.route)).length, prices);
  $('.trading-search-minimum').value = '2'; $('.trading-search-minimum').dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal($('.trading-ranking'), null); assert.match($('.trading-search-note').textContent, /重新寻找/);
  const stored = JSON.parse(window.localStorage.getItem('kline30.trading-system.v1'));
  assert.equal(stored.search.minimumTrades, 2);
  const reload = setup(t, tradingFixture, undefined, { ...tradingStorage(), 'kline30.trading-system.v1': JSON.stringify(stored) });
  await waitFor(() => !reload.$('.trading-search').disabled);
  assert.equal(reload.$('.trading-search-minimum').value, '2'); assert.equal(reload.$('.trading-position').value, '15');
  assert.deepEqual(ui.errors, []); assert.deepEqual(reload.errors, []);
});

test('search workers cancel on settings or stock changes and late rankings cannot overwrite the latest context', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.terminated = true; } };
  await waitFor(() => !$('.trading-search').disabled);
  $('.trading-search').click(); await waitFor(() => workers[0]?.data); const first = workers[0]; assert.equal(first.data.mode, 'search');
  $('.trading-cancel').click(); assert.ok(first.terminated); assert.match($('.trading-status').textContent, /搜索已取消/);
  first.onmessage({ data: { id: first.data.id, optimization: tradingEngine.runSearch(first.data.input) } });
  assert.equal($('.trading-search-results').hidden, true);
  $('.trading-search').click(); await waitFor(() => workers[1]?.data); const second = workers[1];
  $('.trading-search-objective').value = 'return'; $('.trading-search-objective').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.ok(second.terminated);
  $('.trading-search').click(); await waitFor(() => workers[2]?.data); const third = workers[2];
  $('#stock-list [data-key="000002"]').click(); await waitFor(() => $('.stock-name')?.textContent.includes('股票乙'));
  assert.ok(third.terminated);
  third.onmessage({ data: { id: third.data.id, optimization: tradingEngine.runSearch(third.data.input) } });
  assert.equal($('.trading-search-results').hidden, true); assert.equal($('.trading-result-data').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('search reports invalid filters and empty rankings without silently applying a strategy', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-search').disabled);
  $('.trading-search-minimum').value = '0'; $('.trading-search-minimum').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.trading-search').click(); assert.match($('.trading-status').textContent, /最少平仓/);
  $('.trading-search-minimum').value = '1000'; $('.trading-search-minimum').dispatchEvent(new window.Event('input', { bubbles: true }));
  const before = $('.trading-name').value;
  $('.trading-search').click(); await waitFor(() => $('.trading-status').textContent.startsWith('搜索完成'));
  assert.match($('.trading-search-empty').textContent, /没有满足/);
  assert.equal($('[data-trading-candidate]'), null); assert.equal($('.trading-name').value, before);
  assert.equal($('.trading-result-data').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('rejected search parameters expand on demand, filter and paginate every failure and apply the exact selected rules', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-search').disabled);
  for (const [selector, value] of [['.trading-search-minimum', '1000'], ['.trading-search-drawdown', '.001']]) {
    $(selector).value = value; $(selector).dispatchEvent(new window.Event('input', { bubbles: true }));
  }
  const before = $('.trading-name').value;
  $('.trading-search').click(); await waitFor(() => workers[0]?.data); const worker = workers[0], optimization = tradingEngine.runSearch(worker.data.input);
  worker.onmessage({ data: { id: worker.data.id, optimization } });
  assert.equal($('.trading-name').value, before); assert.equal($('.trading-result-data').hidden, true);
  assert.equal($('.trading-rejected-table'), null);
  const rejected = $('.trading-search-rejected'); rejected.open = true; rejected.dispatchEvent(new window.Event('toggle'));
  assert.match(rejected.querySelector('summary').textContent, new RegExp(optimization.tested + '组'));
  assert.equal(window.document.querySelectorAll('.trading-rejected-table > tbody > tr').length, 25);
  assert.match($('.trading-rejection-reason').textContent, /低于1000次/);
  const filtered = optimization.rejected.filter(row => row.rejectionReasons.includes('drawdown'));
  $('.trading-rejection-filter').value = 'drawdown'; $('.trading-rejection-filter').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.match($('.trading-rejected-controls').textContent, new RegExp('共' + filtered.length + '组'));
  assert.ok(Array.from(window.document.querySelectorAll('.trading-rejection-reason')).every(node => /超过0\.00%/.test(node.textContent)));
  $('.trading-rejection-filter').value = 'all'; $('.trading-rejection-filter').dispatchEvent(new window.Event('change', { bubbles: true }));
  const first = $('.trading-rejected-table [data-trading-candidate]').dataset.tradingCandidate;
  $('[data-trading-rejected-page="1"]').click();
  assert.notEqual($('.trading-rejected-table [data-trading-candidate]').dataset.tradingCandidate, first);
  const selected = optimization.rejected.find(row => row.id === $('.trading-rejected-table [data-trading-candidate]').dataset.tradingCandidate);
  const params = $('.trading-rejected-table .trading-candidate-parameters'); params.open = true;
  assert.match(params.textContent, /日线基准.*当前周期/s); assert.match(params.textContent, /买入条件.*卖出条件/s);
  assert.match(params.textContent, /均量.*天量地量/s);
  $('.trading-rejected-table [data-trading-candidate]').click();
  assert.equal(workers[1].data.mode, 'backtest');
  assert.deepEqual(JSON.parse(JSON.stringify(workers[1].data.input.strategy)), selected.strategy);
  const result = tradingEngine.runBacktest(workers[1].data.input);
  workers[1].onmessage({ data: { id: workers[1].data.id, result } });
  assert.match($('.trading-status').textContent, /回测完成/);
  assert.equal($('.trading-name').value, selected.name); assert.ok($('.trading-rejected-table'));
  assert.deepEqual(ui.errors, []);
});

test('stop and profit effects display independent search segments, exact full-range changes and a usable settings shortcut', async t => {
  const strategy = tradingEngine.template('ma'); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  strategy.risk.stopLoss = 3; strategy.risk.takeProfit = 5;
  const ui = setup(t, tradingFixture, undefined, tradingStorage(strategy)), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-search').disabled);
  $('.trading-search-minimum').value = '1'; $('.trading-search-minimum').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.trading-search').click(); await waitFor(() => workers[0]?.data); const worker = workers[0], optimization = tradingEngine.runSearch(worker.data.input);
  worker.onmessage({ data: { id: worker.data.id, optimization } });
  const row = optimization.rows[0], tableRow = $('.trading-ranking > tbody > tr'), effect = tableRow.querySelector('.trading-risk-effects');
  assert.equal(effect.open, false); effect.open = true;
  assert.equal(effect.querySelectorAll('.trading-risk-effect-table').length, 2);
  assert.match(effect.textContent, /训练段.*验证段（独立空仓起算）/s);
  assert.match(effect.textContent, /保留原卖出条件与最长持有/);
  assert.ok(effect.textContent.includes(row.riskEffect.train.change.totalReturn.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })));
  const rejected = $('.trading-search-rejected'); rejected.open = true; rejected.dispatchEvent(new window.Event('toggle'));
  $('.trading-rejection-filter').value = 'ranking'; $('.trading-rejection-filter').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.ok(Array.from(window.document.querySelectorAll('.trading-rejection-reason')).every(node => /训练排名.*未进入前20/.test(node.textContent)));
  tableRow.querySelector('[data-trading-candidate]').click();
  const result = tradingEngine.runBacktest(workers[1].data.input); workers[1].onmessage({ data: { id: workers[1].data.id, result } });
  const full = $('.trading-result-data > .trading-risk-effects');
  const chartRisk = $('.trading-chart-risk'), signed = (value, unit) => (value > 0 ? '+' : '') + value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + unit;
  assert.equal(chartRisk.querySelector('[data-chart-risk="before"] strong').textContent, signed(result.riskEffect.before.totalReturn, '%'));
  assert.equal(chartRisk.querySelector('[data-chart-risk="after"] strong').textContent, signed(result.summary.totalReturn, '%'));
  assert.equal(chartRisk.querySelector('[data-chart-risk="change"] strong').textContent, signed(result.riskEffect.change.totalReturn, '百分点'));
  for (const [key, label] of [['takeProfit', '止盈'], ['stopLoss', '止损']]) {
    const trades = result.trades.filter(trade => trade.status === 'closed' && trade.reason.includes(label));
    assert.equal(chartRisk.querySelector(`[data-chart-risk-exit="${key}"] strong`).textContent, signed(trades.reduce((sum, trade) => sum + trade.netProfit, 0), '元'));
  }
  assert.equal(full.open, true); assert.equal(full.querySelectorAll('.trading-risk-effect-table').length, 1);
  assert.match(full.textContent, /完整回测区间.*已成交触发/s);
  assert.equal(full.querySelectorAll('tbody > tr').length, 5);
  assert.equal(window.document.querySelectorAll('.trading-trades > tbody > tr').length, Math.min(25, result.trades.length));
  assert.ok(full.textContent.includes(result.riskEffect.change.maxDrawdown.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })));
  $('#toggle-right-sidebar').click(); assert.equal($('#chart-tools').hidden, true);
  chartRisk.querySelector('[data-chart-edit-risk]').click();
  assert.equal($('#chart-tools').hidden, false); assert.equal($('.trading-search-settings').open, true);
  assert.equal(window.document.activeElement, $('.trading-search-stopLoss-min'));
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  full.querySelector('[data-trading-edit-risk]').click();
  assert.equal($('#chart-tools').getAttribute('aria-modal'), 'true'); assert.equal(window.document.activeElement, $('.trading-search-stopLoss-min'));
  $('.trading-export').click(); assert.ok(ui.downloads.at(-1).startsWith('kline30-trading-'));
  assert.deepEqual(ui.errors, []);
});

test('range search defaults compare both exit groups, retain range preferences and apply the exact selected optimum', async t => {
  const strategy = tradingEngine.template('ma'); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  const storage = tradingStorage(strategy), saved = JSON.parse(storage['kline30.trading-system.v1']); delete saved.search;
  storage['kline30.trading-system.v1'] = JSON.stringify(saved);
  const ui = setup(t, tradingFixture, undefined, storage), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-search').disabled);
  assert.equal($('.trading-search-risk-mode').value, 'range'); assert.match($('.trading-search-risk-preview').textContent, /止盈止损25组/);
  for (const [selector, value] of [['.trading-search-minimum', '1'], ['.trading-search-stopLoss-max', '4'], ['.trading-search-takeProfit-max', '10']]) {
    $(selector).value = value; $(selector).dispatchEvent(new window.Event('input', { bubbles: true }));
  }
  assert.match($('.trading-search-risk-preview').textContent, /止盈止损4组/);
  const stored = window.localStorage.getItem('kline30.trading-system.v1'), reload = setup(t, tradingFixture, undefined, { ...storage, 'kline30.trading-system.v1': stored });
  await waitFor(() => !reload.$('.trading-search').disabled);
  assert.equal(reload.$('.trading-search-stopLoss-max').value, '4'); assert.equal(reload.$('.trading-search-takeProfit-max').value, '10');
  $('.trading-search').click(); await waitFor(() => workers[0]?.data); const worker = workers[0], optimization = tradingEngine.runSearch(worker.data.input);
  assert.equal(worker.data.input.options.riskMode, 'range'); assert.equal(optimization.riskCombinations, 4);
  worker.onmessage({ data: { id: worker.data.id, optimization } });
  assert.equal(window.document.querySelectorAll('.trading-search-best').length, 2);
  const best = optimization.rows.find(row => row.id === optimization.groups.find(group => group.key === 'range').bestId);
  assert.ok($('.trading-search-best[data-risk-group="range"]').textContent.includes(best.riskSummary));
  $('[data-trading-search-group="without"]').click();
  assert.equal($('[data-trading-search-group="without"]').getAttribute('aria-pressed'), 'true');
  assert.ok(Array.from(window.document.querySelectorAll('.trading-ranking [data-trading-candidate]')).every(node => optimization.rows.find(row => row.id === node.dataset.tradingCandidate).riskGroup === 'without'));
  $('.trading-ranking [data-trading-compare]').click(); const selected = $('.trading-ranking [data-trading-compare]').dataset.tradingCompare;
  $('[data-trading-search-group="range"]').click();
  assert.ok(Array.from(window.document.querySelectorAll('.trading-ranking [data-trading-candidate]')).every(node => optimization.rows.find(row => row.id === node.dataset.tradingCandidate).riskGroup === 'range'));
  $('.trading-ranking [data-trading-compare]').click(); assert.equal($('.trading-selected-count').textContent, '已选2项');
  $('[data-trading-search-group="without"]').click(); assert.equal($(`[data-trading-compare="${selected}"]`).checked, true);
  $('[data-trading-search-group="range"]').click();
  const rejected = $('.trading-search-rejected'); rejected.open = true; rejected.dispatchEvent(new window.Event('toggle'));
  assert.ok(Array.from(window.document.querySelectorAll('.trading-rejected-table [data-trading-candidate]')).every(node => optimization.rejected.find(row => row.id === node.dataset.tradingCandidate).riskGroup === 'range'));
  $('.trading-search-best[data-risk-group="range"] [data-trading-candidate]').click();
  assert.deepEqual(JSON.parse(JSON.stringify(workers[1].data.input.strategy)), best.strategy);
  const result = tradingEngine.runBacktest(workers[1].data.input); workers[1].onmessage({ data: { id: workers[1].data.id, result } });
  assert.equal($('.trading-stopLoss').value, String(best.strategy.risk.stopLoss)); assert.equal($('.trading-takeProfit').value, String(best.strategy.risk.takeProfit));
  assert.equal($('.trading-search-stopLoss-max').value, '4'); assert.ok($('.trading-result-data > .trading-risk-effects').open);
  assert.deepEqual(ui.errors, []); assert.deepEqual(reload.errors, []);
});

test('range changes cancel stale searches, report invalid steps and do not modify batch exit controls', async t => {
  const strategy = tradingEngine.template('ma'); strategy.risk.stopLoss = 7; strategy.risk.takeProfit = 15;
  const storage = tradingStorage(strategy), saved = JSON.parse(storage['kline30.trading-system.v1']); saved.search.riskMode = 'range';
  storage['kline30.trading-system.v1'] = JSON.stringify(saved);
  const ui = setup(t, tradingFixture, undefined, storage), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.terminated = true; } };
  await waitFor(() => !$('.trading-search').disabled);
  $('.trading-search').click(); await waitFor(() => workers[0]?.data); const worker = workers[0];
  $('.trading-search-stopLoss-step').value = '3'; $('.trading-search-stopLoss-step').dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(worker.terminated, true);
  worker.onmessage({ data: { id: worker.data.id, optimization: tradingEngine.runSearch(worker.data.input) } });
  assert.equal($('.trading-search-best'), null);
  $('.trading-search-stopLoss-step').value = '0'; $('.trading-search-stopLoss-step').dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.match($('.trading-search-risk-preview').textContent, /止损范围/);
  $('.trading-search').click(); assert.equal(workers.length, 1); assert.match($('.trading-status').textContent, /止损范围/);
  $('.trading-search-stopLoss-step').value = '2'; $('.trading-search-stopLoss-step').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.trading-search-stopLoss-enabled').click(); assert.equal($('.trading-search-stopLoss-min').disabled, true);
  $('.trading-search-risk-mode').value = 'current'; $('.trading-search-risk-mode').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('.trading-search-risk-ranges').hidden, false);
  assert.match($('.trading-search-risk-preview').textContent, /图上策略.*止盈止损5组/);
  $('.trading-all').click(); await waitFor(() => workers[1]?.data); assert.equal(workers[1].data.mode, 'batch');
  assert.equal(workers[1].data.input.strategy.risk.stopLoss, 7); assert.equal(workers[1].data.input.strategy.risk.takeProfit, 15);
  assert.deepEqual(ui.errors, []);
});

test('one action runs all strategies over the full range, includes zero-trade rows and paginates saved strategies', async t => {
  const storage = tradingStorage(), saved = JSON.parse(storage['kline30.trading-system.v1']);
  saved.search = { ...tradingEngine.searchDefaults(), minimumTrades: 1000, maximumDrawdown: .001 };
  saved.records = Array.from({ length: 6 }, (_, i) => {
    const strategy = tradingEngine.template('ma'); strategy.name = '保存均线' + i; strategy.parameters.dailyParameters.ma.periods = [3 + i, 8 + i];
    return { id: 'saved-' + i, strategy };
  });
  storage['kline30.trading-system.v1'] = JSON.stringify(saved);
  const ui = setup(t, tradingFixture, undefined, storage), { $, window } = ui;
  await waitFor(() => !$('.trading-all').disabled);
  $('.trading-all').click(); assert.equal($('.trading-search').disabled, true);
  await waitFor(() => $('.trading-status').textContent.startsWith('批量回测完成'));
  assert.equal($('.trading-comparison').hidden, false);
  const total = (Object.keys(tradingEngine.templateNames).length + 7) * 2;
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, total);
  assert.equal($('.trading-selected-count').textContent, `已选${total}项`);
  assert.ok($('.trading-status').textContent.includes(`共${total}组策略（含原向及反向）`)); assert.equal($('.trading-search-title').textContent, '策略正反向测试');
  assert.match($('.trading-search-data').textContent, /零成交策略也显示/);
  assert.equal(window.document.querySelectorAll('.trading-ranking > tbody > tr').length, 24);
  assert.equal(window.document.querySelectorAll('.trading-ranking > thead th').length, 6);
  $('[data-trading-ranking-page="1"]').click();
  assert.equal(window.document.querySelectorAll('.trading-ranking > tbody > tr').length, 24);
  assert.match($('.trading-ranking tbody strong').textContent, /^25\./);
  $('[data-trading-ranking-page="1"]').click();
  assert.equal(window.document.querySelectorAll('.trading-ranking > tbody > tr').length, 24);
  assert.match($('.trading-ranking tbody strong').textContent, /^49\./);
  $('[data-trading-ranking-page="1"]').click();
  assert.equal(window.document.querySelectorAll('.trading-ranking > tbody > tr').length, total - 72);
  assert.match($('.trading-ranking tbody strong').textContent, /^73\./);
  $('[data-trading-candidate]').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  assert.equal($('.trading-position').value, '10'); assert.equal($('.trading-search-minimum').value, '1000');
  assert.ok($('.trading-ranking')); assert.deepEqual(ui.errors, []);
});

test('backtest snapshots accumulate for comparison with stable colors, hidden curves, exports and instant trade details', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  $('.trading-add-comparison').click(); assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 1);
  $('.trading-add-comparison').click(); assert.match($('.trading-status').textContent, /已在对比中/);
  $('.trading-template').value = 'macd'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  $('.trading-add-comparison').click();
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 2);
  assert.equal(window.document.querySelectorAll('.trading-comparison-table tbody tr').length, 2);
  assert.ok($('[data-comparison-benchmark-curve]'));
  $('[data-comparison-benchmark-toggle]').click(); assert.equal($('[data-comparison-benchmark-curve]'), null);
  $('[data-comparison-benchmark-toggle]').click(); assert.ok($('[data-comparison-benchmark-curve]'));
  const secondPath = window.document.querySelectorAll('[data-comparison-curve]')[1], secondColor = secondPath.getAttribute('stroke');
  $('.trading-comparison-toggle').click(); assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 1);
  assert.equal($('.trading-comparison-toggle').getAttribute('aria-pressed'), 'false');
  $('.trading-comparison-toggle').click(); assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 2);
  $('.trading-comparison-export').click(); assert.ok(ui.downloads.at(-1).startsWith('kline30-comparison-000001-'));
  const calls = ui.requests.length;
  $('[data-comparison-view]').click(); assert.match($('.trading-result-note').textContent, /均线交叉/);
  assert.equal($('.trading-name').value, 'MACD交叉'); assert.equal(ui.requests.length, calls);
  $('[data-comparison-remove]').click(); assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 1);
  assert.equal($('[data-comparison-curve]').getAttribute('stroke'), secondColor);
  $('.trading-start').value = dates[0]; $('.trading-start').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('.trading-comparison').hidden, true); assert.equal($('.trading-add-comparison').disabled, true);
  assert.deepEqual(ui.errors, []);
});

test('batch comparison selections survive pagination and select all strategies without limiting curves or mutating the editor', async t => {
  const storage = tradingStorage(), saved = JSON.parse(storage['kline30.trading-system.v1']);
  saved.records = Array.from({ length: 3 }, (_, i) => ({ id: 'saved-' + i, strategy: { ...tradingEngine.template('ma'), name: '保存策略' + i } }));
  storage['kline30.trading-system.v1'] = JSON.stringify(saved);
  const ui = setup(t, tradingFixture, undefined, storage), { $, window } = ui;
  await waitFor(() => !$('.trading-all').disabled);
  $('.trading-all').click(); await waitFor(() => $('.trading-status').textContent.startsWith('批量回测完成'));
  $('.trading-unselect').click();
  const first = $('[data-trading-compare]'); first.click(); assert.equal($('.trading-compare-selected').disabled, true);
  $('[data-trading-ranking-page="1"]').click(); $('[data-trading-compare]').click();
  assert.match($('.trading-selected-count').textContent, /已选2/); assert.equal($('.trading-compare-selected').disabled, false);
  $('[data-trading-ranking-page="-1"]').click(); assert.equal($('[data-trading-compare]').checked, true);
  const editorBefore = $('.trading-name').value, requests = ui.requests.length;
  $('.trading-compare-selected').click(); await waitFor(() => $('.trading-status').textContent.startsWith('对比完成'));
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 2);
  assert.equal($('.trading-name').value, editorBefore); assert.equal(ui.requests.length, requests);
  $('.trading-unselect').click();
  for (const input of [...window.document.querySelectorAll('[data-trading-compare]')].slice(0, 7)) input.click();
  assert.equal(window.document.querySelectorAll('[data-trading-compare]:checked').length, 7);
  assert.equal($('.trading-selected-count').textContent, '已选7项');
  const total = (Object.keys(tradingEngine.templateNames).length + 4) * 2;
  $('.trading-select-all').click(); assert.equal($('.trading-selected-count').textContent, `已选${total}项`);
  $('[data-trading-ranking-page="1"]').click();
  assert.equal(window.document.querySelectorAll('[data-trading-compare]:checked').length, 24);
  $('[data-trading-ranking-page="1"]').click();
  assert.equal(window.document.querySelectorAll('[data-trading-compare]:checked').length, 24);
  $('.trading-compare-selected').click(); await waitFor(() => $('.trading-status').textContent.startsWith('对比完成'));
  const paths = [...window.document.querySelectorAll('[data-comparison-curve]')], colors = paths.map(path => path.getAttribute('stroke'));
  assert.equal(paths.length, total); assert.equal(window.document.querySelectorAll('.trading-comparison-table tbody tr').length, total);
  assert.equal(new Set(colors).size, total); assert.ok(colors.every(color => color && color !== 'undefined'));
  assert.equal($('.trading-name').value, editorBefore); assert.equal(ui.requests.length, requests);
  $('.trading-unselect').click(); assert.equal($('.trading-selected-count').textContent, '已选0项');
  assert.equal(window.document.querySelectorAll('[data-trading-compare]:checked').length, 0);
  $('.trading-select-leading').click(); assert.match($('.trading-selected-count').textContent, /已选3/);
  $('.trading-comparison-clear').click(); assert.equal($('.trading-comparison').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('comparison buy and sell points follow actual fills and partial-range curve positions, toggle independently and persist', async t => {
  const strategy = tradingEngine.template(); strategy.name = '成交对照<研究>';
  strategy.entry = { mode: 'all', conditions: [{ left: 'price:c', operator: 'gt', right: { value: 0 } }] };
  strategy.exit = { mode: 'all', conditions: [{ left: 'price:c', operator: 'gt', right: { value: 1000 } }] };
  strategy.risk.maxBars = 1;
  const ui = setup(t, tradingFixture, undefined, tradingStorage(strategy)), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-start').value = new Date(Date.UTC(Number(year), 0, 15)).toISOString().slice(0, 10);
  $('.trading-start').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.trading-run').click(); const worker = workers[0], replay = tradingEngine.runBacktest(worker.data.input);
  worker.onmessage({ data: { id: worker.data.id, result: replay } }); $('.trading-add-comparison').click();
  const pointCount = side => window.document.querySelectorAll(`[data-comparison-point="${side}"]`).length;
  assert.equal(pointCount('buy'), replay.trades.length);
  assert.equal(pointCount('sell'), replay.trades.filter(row => row.status === 'closed').length);
  assert.ok(replay.trades.some(row => row.status === 'open')); assert.ok(replay.signals.some(row => row.status === 'pending'));
  const path = $('[data-comparison-curve]'), vertices = path.getAttribute('d').match(/L[^L]+/g).map(value => value.slice(1).split(',').map(Number));
  for (const point of window.document.querySelectorAll('[data-comparison-point]')) {
    const side = point.dataset.comparisonPoint, trade = replay.trades.find(row => String(row.id) === point.dataset.comparisonTrade);
    const index = Number(point.dataset.comparisonIndex), offset = replay.curve.findIndex(row => row.index === index);
    assert.equal(index, trade[side + 'Index']); assert.notEqual(index, trade[side + 'SignalIndex']);
    assert.ok(Math.abs(Number(point.getAttribute('x')) - vertices[offset][0]) < .01);
    assert.ok(Math.abs(Number(point.getAttribute('y')) - vertices[offset][1]) < .01);
    assert.equal(point.firstChild.textContent, side === 'buy' ? 'B' : 'S');
    assert.equal(point.getAttribute('fill'), path.getAttribute('stroke'));
    assert.ok(point.querySelector('title').textContent.includes(trade[side + 'Date']));
    assert.match(point.querySelector('title').textContent, /成交对照<研究>.*成交价/);
  }
  const originalPath = path.getAttribute('d'), expectedSells = pointCount('sell'), calls = ui.requests.length;
  $('[data-comparison-points="buy"]').click(); assert.equal(pointCount('buy'), 0); assert.equal(pointCount('sell'), expectedSells);
  assert.equal($('[data-comparison-points="buy"]').getAttribute('aria-pressed'), 'false');
  assert.equal($('[data-comparison-curve]').getAttribute('d'), originalPath);
  $('[data-comparison-points="sell"]').click(); assert.equal(pointCount('sell'), 0);
  assert.equal(workers.length, 1); assert.equal(ui.requests.length, calls);
  const saved = JSON.parse(window.localStorage.getItem('kline30.trading-system.v1'));
  assert.deepEqual(saved.comparisonPoints, { buy: false, sell: false });
  $('[data-comparison-points="buy"]').click(); $('[data-comparison-points="sell"]').click();
  $('.trading-comparison-toggle').click(); assert.equal(pointCount('buy') + pointCount('sell'), 0);
  $('.trading-comparison-toggle').click(); assert.equal(pointCount('buy'), replay.trades.length);
  $('[data-comparison-points="buy"]').click(); $('[data-comparison-points="sell"]').click();
  const restored = setup(t, tradingFixture, undefined, { ...tradingStorage(strategy), 'kline30.trading-system.v1': window.localStorage.getItem('kline30.trading-system.v1') });
  await waitFor(() => !restored.$('.trading-run').disabled);
  restored.$('.trading-run').click(); await waitFor(() => restored.$('.trading-status').textContent.startsWith('回测完成'));
  restored.$('.trading-add-comparison').click();
  assert.equal(restored.$('[data-comparison-points="buy"]').getAttribute('aria-pressed'), 'false');
  assert.equal(restored.$('[data-comparison-points="sell"]').getAttribute('aria-pressed'), 'false');
  assert.equal(restored.window.document.querySelectorAll('[data-comparison-point]').length, 0);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('direction testing compares swapped strategies, keeps the draft and position, and cancels late worker results', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [], scrolled = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.terminated = true; } };
  window.HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this); };
  await waitFor(() => !$('.trading-direction').disabled);
  const name = $('.trading-name').value, draft = tradingEngine.normalizeStrategy(JSON.parse(window.localStorage.getItem('kline30.trading-system.v1')).draft);
  const viewport = $('.stock-view').getDateWindow(), reads = ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
  scrolled.length = 0; $('.trading-direction').click(); await waitFor(() => workers[0]?.data);
  assert.equal(workers[0].data.mode, 'batch'); assert.equal(workers[0].data.input.includeReverse, true);
  for (const key of ['run', 'all', 'search', 'direction']) assert.equal($('.trading-' + key).disabled, true);
  assert.match($('.trading-status').textContent, /正在进行正反向测试/);
  const batch = tradingEngine.runBatch(workers[0].data.input);
  workers[0].onmessage({ data: { id: workers[0].data.id, optimization: batch } });
  assert.equal(batch.tested, (Object.keys(tradingEngine.templateNames).length + 1) * 2); assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, (Object.keys(tradingEngine.templateNames).length + 1) * 2);
  assert.match($('.trading-status').textContent, /正反向测试完成/); assert.equal($('.trading-search-title').textContent, '策略正反向测试');
  assert.deepEqual(scrolled, []); assert.deepEqual($('.stock-view').getDateWindow(), viewport);
  assert.equal($('.trading-name').value, name);
  assert.deepEqual(tradingEngine.normalizeStrategy(JSON.parse(window.localStorage.getItem('kline30.trading-system.v1')).draft), draft);
  const reverse = batch.rows.find(row => row.direction === 'reverse' && row.result.summary.closedTrades > 0);
  const button = [...window.document.querySelectorAll('.trading-chart-strategy-card')].find(node => node.querySelector('h4').textContent === reverse.name)?.querySelector('[data-risk-variant="optimized"]');
  assert.ok(button); button.click(); await waitFor(() => $('[data-trading-fill]'));
  assert.match($('.trading-result-note').textContent, /反向/); assert.equal($('.trading-name').value, name);
  $('.trading-viewed-parameters').click();
  assert.match($('.trading-review-snapshot').textContent, /反向/); assert.match($('.trading-review-snapshot').textContent, /买入条件.*卖出条件/);
  $('.trading-review-dialog[open] [data-review-close]').click();
  $('.trading-direction').click(); const stale = workers[1];
  $('.trading-position').value = '7'; $('.trading-position').dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(stale.terminated, true); assert.equal($('.trading-comparison').hidden, false);
  stale.onmessage({ data: { id: stale.data.id, optimization: { ...batch, rows: batch.rows.slice(0, 1), tested: 1 } } });
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, (Object.keys(tradingEngine.templateNames).length + 1) * 2); assert.equal($('.trading-position').value, '7');
  assert.equal(ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length, reads); assert.deepEqual(ui.errors, []);
});

test('running all strategies includes reverse testing and retains original strategies with no sell rules', async t => {
  const strategy = tradingEngine.template(); strategy.exit.conditions = [];
  const ui = setup(t, tradingFixture, undefined, tradingStorage(strategy)), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-all').disabled); $('.trading-all').click(); await waitFor(() => workers[0]?.data);
  assert.equal(workers[0].data.input.includeReverse, true);
  const batch = tradingEngine.runBatch(workers[0].data.input);
  workers[0].onmessage({ data: { id: workers[0].data.id, optimization: batch } });
  assert.equal(batch.tested, Object.keys(tradingEngine.templateNames).length * 2 + 1); assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, Object.keys(tradingEngine.templateNames).length * 2 + 1);
  assert.match($('.trading-status').textContent, /1组没有卖出条件.*原向结果仍保留/);
  assert.match($('.trading-direction-skipped').textContent, /无法反向的策略 · 1组.*均线交叉.*没有卖出条件/s);
  assert.equal(batch.rows.some(row => row.id === batch.directionSkipped[0].id && row.direction === 'original'), true);
  const byId = new Map(batch.rows.map(row => [row.id, row]));
  do {
    const shown = [...window.document.querySelectorAll('[data-trading-compare]')].map(input => byId.get(input.dataset.tradingCompare));
    for (const [i, row] of shown.entries()) {
      if (row.direction === 'reverse') assert.equal(shown[i - 1]?.pairId, row.pairId);
      else if (byId.has(row.id + '-reverse')) assert.equal(shown[i + 1]?.pairId, row.pairId);
    }
    const next = $('[data-trading-ranking-page="1"]');
    if (!next || next.disabled) break;
    next.click();
  } while (true);
  assert.deepEqual(ui.errors, []);
});

test('batch run updates comparisons without scrolling and explicit comparison reuses and reveals completed results', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [], scrolled = [];
  window.HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this); };
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-all').disabled);
  const name = $('.trading-name').value, requests = ui.requests.length;
  $('.trading-run').click(); const single = workers[0];
  single.onmessage({ data: { id: single.data.id, result: tradingEngine.runBacktest(single.data.input) } });
  const selected = $('.trading-chart-strategy[aria-selected="true"]').dataset.reviewSelect;
  scrolled.length = 0;
  $('.trading-all').click(); await waitFor(() => workers[1]?.data); const worker = workers[1], batch = tradingEngine.runBatch(worker.data.input);
  assert.equal(worker.data.input.includeReverse, true); assert.equal(batch.rows.filter(row => row.direction === 'reverse').length, Object.keys(tradingEngine.templateNames).length + 1);
  worker.onmessage({ data: { id: worker.data.id, optimization: batch } });
  assert.equal($('.trading-comparison').hidden, false);
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, batch.rows.length);
  assert.equal($('.trading-selected-count').textContent, `已选${batch.rows.length}项`);
  assert.deepEqual([...window.document.querySelectorAll('[data-comparison-toggle]')].map(button => button.dataset.comparisonToggle), batch.rows.map(row => row.id));
  const names = [...window.document.querySelectorAll('.trading-chart-strategy-card h4')].map(span => span.textContent.replace(/ · 版本\d+$/, ''));
  for (const [i, label] of names.entries()) if (label.endsWith(' · 反向')) assert.equal(names[i - 1], label.slice(0, -5));
  assert.equal($('.trading-chart-strategy[aria-selected="true"]').dataset.reviewSelect, selected);
  do {
    const ids = [...window.document.querySelectorAll('[data-trading-compare]')].map(input => input.dataset.tradingCompare);
    for (let i = 0; i < ids.length; i += 2) assert.equal(ids[i + 1], ids[i] + '-reverse');
    const next = $('[data-trading-ranking-page="1"]');
    if (!next || next.disabled) break;
    next.click();
  } while (true);
  assert.deepEqual(scrolled, []);
  assert.match($('.trading-status').textContent, /已显示全部对比结果/);
  $('.trading-select-leading').click(); $('.trading-compare-selected').click();
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 3);
  assert.equal(workers.length, 2); assert.equal(ui.requests.length, requests + 1); assert.equal($('.trading-name').value, name);
  assert.equal(ui.requests.filter(req => /\/strategy-context$/.test(req.route)).length, 1);
  assert.equal(scrolled.at(-1), $('.trading-comparison'));
  assert.deepEqual(ui.errors, []);
});

test('comparison zoom, wheel anchoring, drag, keyboard panning and reset preserve backtests and align visible trades', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-all').disabled);
  $('.trading-all').click(); await waitFor(() => workers[0]?.data); const worker = workers[0], batch = tradingEngine.runBatch(worker.data.input), snapshot = JSON.stringify(batch);
  worker.onmessage({ data: { id: worker.data.id, optimization: batch } });
  const svg = $('.trading-comparison-curve'), fullPath = $('[data-comparison-curve]').getAttribute('d'), requests = ui.requests.length;
  const count = () => ($('[data-comparison-curve]').getAttribute('d').match(/L/g) || []).length;
  assert.equal(count(), 120); assert.equal($('[data-comparison-reset]').disabled, true);
  $('[data-comparison-zoom="in"]').click(); assert.equal(count(), 80); assert.match($('.trading-comparison-window').textContent, /80 \/ 120根/);
  svg.dispatchEvent(new window.MouseEvent('pointermove', { clientX: 900, clientY: 100, bubbles: true }));
  const dateBefore = $('.trading-comparison-reading').textContent;
  for (const deltaMode of [0, 1, 2]) {
    const scroll = new window.WheelEvent('wheel', { deltaY: -160, deltaMode, clientX: 900, clientY: 100, bubbles: true, cancelable: true });
    svg.dispatchEvent(scroll); assert.equal(scroll.defaultPrevented, false);
  }
  assert.equal(count(), 80); assert.equal($('.trading-comparison-reading').textContent, dateBefore);
  const wheel = new window.WheelEvent('wheel', { ctrlKey: true, deltaY: -160, clientX: 900, clientY: 100, bubbles: true, cancelable: true });
  svg.dispatchEvent(wheel); assert.equal(wheel.defaultPrevented, true);
  await waitFor(() => count() < 80);
  assert.equal($('.trading-comparison-reading').textContent, dateBefore);
  const countBeforeDrag = count(), windowBeforeDrag = $('.trading-comparison-window').textContent;
  const pointer = (type, x) => { const event = new window.MouseEvent(type, { clientX: x, clientY: 100, button: 0, bubbles: true, cancelable: true }); Object.defineProperty(event, 'pointerId', { value: 7 }); svg.dispatchEvent(event); };
  pointer('pointerdown', 600); pointer('pointermove', 860);
  await waitFor(() => $('.trading-comparison-window').textContent !== windowBeforeDrag);
  assert.equal(count(), countBeforeDrag); assert.equal(svg.classList.contains('dragging'), true);
  pointer('pointerup', 860); assert.equal(svg.classList.contains('dragging'), false);
  svg.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
  const visible = batch.rows[0].result.curve.slice(-count());
  for (const point of window.document.querySelectorAll('[data-comparison-point]')) {
    const row = batch.rows.find(row => row.id === point.dataset.comparisonStrategy), index = Number(point.dataset.comparisonIndex);
    const offset = visible.findIndex(bar => bar.index === index); assert.ok(offset >= 0);
    const vertex = window.document.querySelector(`[data-comparison-curve="${row.id}"]`).getAttribute('d').match(/L[^L]+/g)[offset].slice(1).split(',').map(Number);
    assert.ok(Math.abs(Number(point.getAttribute('x')) - vertex[0]) < .01);
    assert.ok(Math.abs(Number(point.getAttribute('y')) - vertex[1]) < .01);
  }
  svg.dispatchEvent(new window.MouseEvent('pointermove', { clientX: 1000, clientY: 100, bubbles: true }));
  assert.equal($('.trading-comparison-cursor').getAttribute('visibility'), 'visible');
  svg.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })); assert.equal(count(), 120);
  assert.equal($('[data-comparison-curve]').getAttribute('d'), fullPath);
  assert.equal(JSON.stringify(batch), snapshot); assert.equal(workers.length, 1); assert.equal(ui.requests.length, requests);
  assert.deepEqual(ui.errors, []);
});

test('comparison index lines reuse main-chart colors and thresholds and update or hide without changing strategy curves', async t => {
  const markerSettings = { enabled: true, automaticSources: false, boardIds: ['sh:000001', 'sz:399006', 'sh:000680', 'sh:881001', 'sh:000300'], thresholds: {
    up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: true, value: 5 }
  } };
  const ui = setup(t, req => {
    if (req.route === '/api/board-indices/markers') {
      const payload = markerPayload(req.body);
      payload.markers.push({ date: dates[4], sources: [
        { boardId: 'sh:000300', name: '沪深300', change: 8, amplitude: 12, reasons: ['up'] },
        { boardId: 'sz:399006', name: '创业板指', change: -6, amplitude: 15, reasons: ['down'] }
      ] });
      return jsonResponse(payload);
    }
    return tradingFixture(req) || referenceFixture(req);
  }, markerSettings, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-all').disabled && $('.marker-status').textContent.includes('触发日'));
  $('[data-tool-tab="references"]').click();
  assert.equal($('#chart-reference-markers').hidden, false);
  $('.range-preset[data-days="120"]').click();
  $('.trading-all').click(); await waitFor(() => $('.trading-status').textContent.startsWith('批量回测完成'));
  const lines = () => [...window.document.querySelectorAll('[data-comparison-reference-date]')];
  assert.ok(lines().length >= 3);
  assert.equal($('.trading-comparison-curve [data-reference-root-board="sh:000300"]').textContent, '沪深300');
  for (const line of lines()) {
    const main = $(`#app [data-reference-marker-date="${line.dataset.comparisonReferenceDate}"][data-reference-marker-type="${line.dataset.comparisonReferenceType}"]`); assert.ok(main);
    assert.equal(line.querySelector('line').getAttribute('stroke'), main.getAttribute('stroke'));
    assert.equal(line.querySelector('title').textContent, main.querySelector('title').textContent);
    const root = line.querySelector('[data-reference-root-board]');
    assert.ok(root);
    assert.equal(root.textContent, $(`#app [data-reference-root-date="${line.dataset.comparisonReferenceDate}"][data-reference-root-type="${line.dataset.comparisonReferenceType}"]`).textContent);
    assert.equal(root.getAttribute('fill'), main.getAttribute('stroke'));
  }
  const expected = lines().length, path = $('[data-comparison-curve]').getAttribute('d'), calls = ui.requests.length;
  $('[data-comparison-references]').click(); assert.equal(lines().length, 0);
  assert.equal(window.document.querySelectorAll('#app [data-reference-marker-date]').length, expected);
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.trading-system.v1')).comparisonReferences, false);
  $('[data-comparison-references]').click(); assert.equal(lines().length, expected); assert.equal(ui.requests.length, calls);
  $('[data-chart-references]').click();
  await waitFor(() => lines().length === 1 && window.document.querySelectorAll('#app [data-reference-marker-date]').length === 1);
  assert.equal(lines()[0].dataset.comparisonReferenceDate, dates[7]); assert.match(lines()[0].querySelector('title').textContent, /煤炭/);
  $('[data-chart-references="industries"]').click();
  await waitFor(() => lines().length === 0 && window.document.querySelectorAll('#app [data-reference-marker-date]').length === 0);
  assert.equal($('.marker-enabled').checked, false);
  assert.equal($('[data-comparison-curve]').getAttribute('d'), path);
  $('[data-chart-references]').click(); $('[data-chart-references="industries"]').click(); await waitFor(() => lines().length === expected);
  $('.marker-enabled').checked = false; $('.marker-enabled').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(lines().length, 0); assert.equal($('[data-comparison-curve]').getAttribute('d'), path);
  assert.equal($('[data-chart-references]').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(ui.errors, []);
});

test('comparison industry marks scale daily returns logarithmically and share edge positions with the main chart', async t => {
  const changes = [5, -5, 15, 0], markerDates = [dates[2], dates[5], dates[6], dates[7]];
  const markerSettings = { enabled: true, sourceMode: 'manual', boardIds: ['sh:881001'], thresholds: {
    up: { enabled: true, value: 3 }, down: { enabled: true, value: 3 }, amplitude: { enabled: true, value: 5 }
  } };
  const fixture = req => req.route === '/api/board-indices/markers' ? jsonResponse({ markers: changes.map((change, i) => ({ date: markerDates[i], sources: [
    { boardId: 'sh:881001', name: '煤炭', change, amplitude: 20, reasons: i === 0 || i === 3 ? ['amplitude'] : [change > 0 ? 'up' : 'down'] }
  ] })), boards: [], issues: [] }) : tradingFixture(req) || referenceFixture(req);
  const ui = setup(t, fixture, markerSettings, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-all').disabled && $('.marker-status').textContent.includes('触发日'));
  $('.range-preset[data-days="120"]').click();
  $('.trading-all').click(); await waitFor(() => $('.trading-status').textContent.startsWith('批量回测完成'));
  const groups = () => [...window.document.querySelectorAll('[data-comparison-reference-date]')];
  assert.equal(groups().length, 3);
  const verify = () => {
    const bottom = Number($('.trading-comparison-curve').getAttribute('viewBox').split(' ')[3]) - 32, top = 12;
    for (const group of groups()) {
      const change = changes[markerDates.indexOf(group.dataset.comparisonReferenceDate)], height = (bottom - top) * .5 * Math.log1p(Math.min(Math.abs(change), 10)) / Math.log1p(10);
      const node = group.querySelector('[data-event-style]'), main = $(`#app [data-reference-marker-date="${group.dataset.comparisonReferenceDate}"]`);
      assert.ok(Math.abs(Number(node.getAttribute('y1')) - (change > 0 ? bottom - height : top)) < 1e-8);
      assert.ok(Math.abs(Number(node.getAttribute('y2')) - (change > 0 ? bottom : top + height)) < 1e-8);
      assert.equal(node.getAttribute('stroke'), main.getAttribute('stroke'));
      assert.equal(group.querySelector('title').textContent, main.querySelector('title').textContent);
    }
  };
  verify();
  assert.equal($(`#app [data-reference-marker-date="${dates[7]}"]`), null);
  const curve = $('[data-comparison-curve]').getAttribute('d'), calls = ui.requests.length;
  $('[data-tool-tab="references"]').click();
  $('.marker-style').value = 'triangle'; $('.marker-style').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => groups()[0]?.querySelector('[data-event-style]')?.tagName.toLowerCase() === 'path');
  assert.equal(groups().length, 4);
  const bottom = Number($('.trading-comparison-curve').getAttribute('viewBox').split(' ')[3]) - 32;
  const width = Number($('.trading-comparison-curve').getAttribute('viewBox').split(' ')[2]);
  const count = Number($('.trading-comparison-window').textContent.match(/当前视窗 (\d+)/)[1]);
  const radius = Math.min(5, (width - 12 - 66) / count * .4);
  const tipY = group => Number(group.querySelector('path').getAttribute('d').match(/^M[^,]+,([^L]+)/)[1]);
  assert.ok(Math.abs(tipY(groups()[0]) - (bottom - 7 - radius)) < 1e-8);
  assert.ok(Math.abs(tipY(groups()[1]) - (12 + 7 + radius)) < 1e-8);
  $('.marker-style').value = 'line'; $('.marker-style').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => groups().length === 3 && groups()[0].querySelector('[data-event-style]')?.tagName.toLowerCase() === 'line');
  verify();
  assert.equal($('[data-comparison-curve]').getAttribute('d'), curve);
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  $('[data-comparison-references]').click(); $('[data-comparison-references]').click();
  await waitFor(() => $('.trading-comparison-curve').getAttribute('viewBox').endsWith('420')); verify();
  assert.equal(ui.requests.length, calls); assert.deepEqual(ui.errors, []);
});

test('weekly and monthly comparison lines aggregate daily index events into the same observed periods as the main chart', async t => {
  for (const period of ['week', 'month']) {
    const storage = tradingStorage(), prefs = JSON.parse(storage['kline30.page-preferences.v1']); prefs.period = period;
    storage['kline30.page-preferences.v1'] = JSON.stringify(prefs);
    const markerSettings = { enabled: true, automaticSources: false, boardIds: ['sh:000001', 'sz:399006', 'sh:000680'], thresholds: {
      up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: true, value: 5 }
    } };
    const ends = period === 'week' ? ['01-09', '01-16', '01-23'] : ['01-30'];
    const starts = period === 'week' ? ['01-05', '01-12', '01-19'] : ['01-05'];
    const ui = setup(t, req => {
      if (/^\/api\/stocks\/\d{6}$/.test(req.route)) return jsonResponse({ ...stocks.find(stock => stock.key === req.route.split('/')[3]),
        bars: ends.map((end, i) => [`${year}-${end}`, '15:00', 20 + i, 22 + i, 19 + i, 21 + i, 1000]),
        periodStarts: Object.fromEntries(ends.map((end, i) => [`${year}-${end}`, `${year}-${starts[i]}`])), meta: { period } });
      return referenceFixture(req);
    }, markerSettings, storage);
    await waitFor(() => !ui.$('.trading-all').disabled && ui.$('.marker-status').textContent.includes('触发日'));
    ui.$('.trading-all').click(); await waitFor(() => ui.$('.trading-status').textContent.startsWith('批量回测完成'));
    const lines = [...ui.window.document.querySelectorAll('[data-comparison-reference-date]')];
    assert.equal(lines.length, 1);
    for (const line of lines) {
      const main = ui.$(`#app [data-reference-marker-date="${line.dataset.comparisonReferenceDate}"]`); assert.ok(main);
      assert.equal(line.querySelector('line').getAttribute('stroke'), main.getAttribute('stroke'));
      assert.equal(line.querySelector('title').textContent, main.querySelector('title').textContent);
      assert.match(line.querySelector('title').textContent, /（01-0[67]）/);
    }
    assert.deepEqual(ui.errors, []);
  }
});

test('cycle strategy comparisons retain full marker timestamps and begin at the first segment start', async t => {
  const storage = tradingStorage(), prefs = JSON.parse(storage['kline30.page-preferences.v1']);
  Object.assign(prefs, { period: 'day', cycleEnabled: true, cycleBasis: 'body' });
  storage['kline30.page-preferences.v1'] = JSON.stringify(prefs);
  const markerSettings = { enabled: true, automaticSources: false, boardIds: ['sh:000001', 'sz:399006', 'sh:000680'], thresholds: {
    up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: true, value: 5 } } };
  const ui = setup(t, req => {
    if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return referenceFixture(req);
    const baseBars = [100,102,104,103,101,105,106].map((c,i)=>[dates[i],'15:00',c+(i===3||i===4?.5:-.5),c+1,c-1,c,100]);
    const cycles = {}, at = index => dates[index]+' 15:00';
    const bars = [[0,2,3],[3,4,5],[5,6,null]].map(([start,end,confirmation],i)=>{
      const rows=baseBars.slice(start,end+1);
      cycles[at(end)]={start:at(start),labelStart:at(start),end:at(end),sourceCount:rows.length,observedCount:rows.length,missingCount:0,
        direction:i===1?-1:1,confirmedAt:confirmation===null?null:at(confirmation),forming:confirmation===null};
      return [dates[end],'15:00',rows[0][2],Math.max(...rows.map(row=>row[3])),Math.min(...rows.map(row=>row[4])),rows.at(-1)[5],rows.length*100];
    });
    return jsonResponse({...stocks.find(row=>row.key===req.route.split('/').at(-1)),bars,baseBars,cycles,
      cycleContext:{reference:'000001',basePeriod:'day',basis:'body',adjust:'none',signature:'multi-day-first'},meta:{period:'cycle',basePeriod:'day'}});
  }, markerSettings, storage);
  await waitFor(()=>!ui.$('.trading-all').disabled && ui.$('.marker-status').textContent.includes('触发日'));
  assert.equal(ui.$('.trading-start').value,dates[0]);assert.equal(ui.$('.trading-start').min,dates[0]);
  ui.$('.trading-all').click();await waitFor(()=>ui.$('.trading-status').textContent.startsWith('批量回测完成'));
  const lines=[...ui.window.document.querySelectorAll('[data-comparison-reference-date]')];
  assert.ok(lines.length>0);
  assert.ok(lines.some(line=>line.dataset.comparisonReferenceDate===dates[2]+' 15:00'));
  for(const line of lines){
    const main=ui.$(`#app [data-reference-marker-date="${line.dataset.comparisonReferenceDate}"]`);
    assert.ok(main);assert.equal(line.querySelector('title').textContent,main.querySelector('title').textContent);
  }
  assert.deepEqual(ui.errors,[]);
});

test('comparison and Kline date windows synchronize both ways, retain the viewport across batch choices and persist', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-all').disabled);
  $('.range-preset[data-days="20"]').click();
  await waitFor(() => $('.stock-view').getDateWindow().count === 20);
  $('.trading-all').click(); await waitFor(() => workers[0]?.data); const worker = workers[0], batch = tradingEngine.runBatch(worker.data.input), snapshot = JSON.stringify(batch);
  worker.onmessage({ data: { id: worker.data.id, optimization: batch } });
  const synchronized = () => $('.stock-view').dataset.windowStart === $('.stock-view').getDateWindow().labelStart && $('.stock-view').dataset.windowEnd === $('.stock-view').getDateWindow().end
    && $('.stock-view').dataset.windowStart === $('.trading-comparison-curve').dataset.windowStart && $('.stock-view').dataset.windowEnd === $('.trading-comparison-curve').dataset.windowEnd;
  await waitFor(synchronized); assert.equal(($('[data-comparison-curve]').getAttribute('d').match(/L/g) || []).length, 20);
  $('.first-window').click(); await waitFor(synchronized);
  assert.equal($('.stock-view').getDateWindow().startIndex, 0);
  const slider = $('.date-slider'); slider.value = 17; slider.dispatchEvent(new window.Event('input', { bubbles: true }));
  await waitFor(synchronized); assert.equal($('.stock-view').getDateWindow().startIndex, 17);
  $('[data-comparison-zoom="in"]').click(); await waitFor(synchronized);
  assert.equal($('.stock-view').getDateWindow().count, 13);
  $('.trading-comparison-curve').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  await waitFor(synchronized); assert.equal($('.stock-view').getDateWindow().startIndex, 107);
  const datesBefore = $('.trading-comparison-window').textContent;
  $('.trading-select-leading').click(); $('.trading-compare-selected').click();
  assert.equal($('.trading-comparison-window').textContent, datesBefore);
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1')).windows.day === 13);
  const preferences = window.localStorage.getItem('kline30.page-preferences.v1');
  const restored = setup(t, tradingFixture, undefined, { ...tradingStorage(), 'kline30.page-preferences.v1': preferences });
  await waitFor(() => !restored.$('.trading-all').disabled);
  assert.equal(restored.$('.stock-view').getDateWindow().count, 13);
  assert.equal(restored.$('.stock-view').getDateWindow().end, $('.stock-view').getDateWindow().end);
  assert.equal(JSON.stringify(batch), snapshot); assert.equal(workers.length, 1); assert.deepEqual(ui.errors, []);
});

test('intraday comparison uses complete observed date groups without adding missing days or bars', async t => {
  const storage = tradingStorage(), prefs = JSON.parse(storage['kline30.page-preferences.v1']); prefs.period = '30'; prefs.windows = { '30': 5 };
  storage['kline30.page-preferences.v1'] = JSON.stringify(prefs);
  const rows = dates.flatMap((date, day) => day === 2 ? [] : times.flatMap((time, slot) => day === 5 && slot === 3 ? [] : [[date, time, 20, 21, 19, 20.5, 1000]]));
  const ui = setup(t, req => /^\/api\/stocks\/\d{6}$/.test(req.route) ? jsonResponse({ ...stocks[0], bars: rows, meta: { period: '30' } }) : undefined, undefined, storage), { $, window } = ui;
  await waitFor(() => !$('.trading-all').disabled);
  $('.trading-all').click(); await waitFor(() => $('.trading-status').textContent.startsWith('批量回测完成'));
  const count = () => ($('[data-comparison-curve]').getAttribute('d').match(/L/g) || []).length;
  assert.equal(count(), 39); assert.match($('.trading-comparison-window').textContent, /39 \/ 71根/);
  $('.first-window').click(); await waitFor(() => $('.trading-comparison-curve').dataset.windowStart === dates[0]);
  assert.equal(count(), 39); assert.equal($('.trading-comparison-curve').dataset.windowEnd, dates[5]);
  $('[data-comparison-zoom="in"]').click();
  await waitFor(() => $('.stock-view').dataset.windowStart === $('.trading-comparison-curve').dataset.windowStart);
  assert.equal($('.stock-view').getDateWindow().count, 3);
  const visible = rows.filter(row => row[0] >= $('.stock-view').getDateWindow().start && row[0] <= $('.stock-view').getDateWindow().end);
  assert.equal(count(), visible.length);
  $('.trading-comparison-curve').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  await waitFor(() => $('.stock-view').dataset.windowStart === dates[0]);
  assert.equal(count(), 24); assert.equal($('.trading-comparison-curve').dataset.windowEnd, dates[3]);
  assert.deepEqual(ui.errors, []);
});

test('a Kline window outside the backtest shows an honest empty view and partial overlap keeps fills on the actual dates', async t => {
  const strategy = tradingEngine.template(); strategy.entry = { mode: 'all', conditions: [{ left: 'price:c', operator: 'gt', right: { value: 0 } }] };
  strategy.risk.maxBars = 1;
  const storage = tradingStorage(strategy), prefs = JSON.parse(storage['kline30.page-preferences.v1']); prefs.windows = { day: 20 };
  storage['kline30.page-preferences.v1'] = JSON.stringify(prefs);
  const ui = setup(t, tradingFixture, undefined, storage), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-end').value = `${year}-01-14`; $('.trading-end').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.trading-run').click(); const worker = workers[0], replay = tradingEngine.runBacktest(worker.data.input), snapshot = JSON.stringify(replay);
  worker.onmessage({ data: { id: worker.data.id, result: replay } }); $('.trading-add-comparison').click();
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 0);
  assert.match($('.trading-comparison-curve').textContent, /当前K线窗口不在回测区间内/);
  assert.equal($('[data-comparison-value]').textContent, '—');
  const calls = ui.requests.length;
  $('.first-window').click(); await waitFor(() => $('[data-comparison-curve]'));
  assert.equal(($('[data-comparison-curve]').getAttribute('d').match(/L/g) || []).length, 10);
  for (const point of window.document.querySelectorAll('[data-comparison-point]')) {
    const index = Number(point.dataset.comparisonIndex);
    assert.ok(Math.abs(Number(point.getAttribute('x')) - (66 + (index + 1) / 20 * (1200 - 78))) < .01);
  }
  $('.trading-comparison-curve').dispatchEvent(new window.MouseEvent('pointermove', { clientX: 1200, bubbles: true }));
  assert.match($('.trading-comparison-reading').textContent, /不在回测区间内/); assert.equal($('[data-comparison-value]').textContent, '—');
  $('.trading-comparison-curve').dispatchEvent(new window.MouseEvent('pointermove', { clientX: 290, bubbles: true }));
  assert.doesNotMatch($('.trading-comparison-reading').textContent, /不在回测区间内/); assert.notEqual($('[data-comparison-value]').textContent, '—');
  assert.equal(workers.length, 1); assert.equal(ui.requests.length, calls); assert.equal(JSON.stringify(replay), snapshot); assert.deepEqual(ui.errors, []);
});

test('individual backtests can accumulate more than six snapshots and retain all curves and colors after removal and addition', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  for (let i = 0; i < 9; i++) {
    $('.trading-name').value = '仓位研究' + i;
    $('.trading-position').value = String(10 + i * 5);
    $('.trading-position').dispatchEvent(new window.Event('input', { bubbles: true }));
    $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
    $('.trading-add-comparison').click();
    assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, i + 1);
  }
  assert.equal($('.trading-status').textContent, '已加入对比：9个策略。');
  const paths = [...window.document.querySelectorAll('[data-comparison-curve]')];
  const colors = new Map(paths.map(path => [path.dataset.comparisonCurve, path.getAttribute('stroke')]));
  assert.equal(new Set(colors.values()).size, 9);
  assert.ok([...colors.values()].every(color => color && color !== 'undefined'));
  $('[data-comparison-remove]').click();
  $('.trading-name').value = '追加仓位研究'; $('.trading-position').value = '60';
  $('.trading-position').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  $('.trading-add-comparison').click();
  const remaining = [...window.document.querySelectorAll('[data-comparison-curve]')];
  assert.equal(remaining.length, 9); assert.equal(new Set(remaining.map(path => path.getAttribute('stroke'))).size, 9);
  for (const path of remaining.slice(0, -1)) assert.equal(path.getAttribute('stroke'), colors.get(path.dataset.comparisonCurve));
  assert.equal(window.document.querySelectorAll('.trading-comparison-table tbody tr').length, 9);
  $('.trading-comparison-export').click(); assert.ok(ui.downloads.at(-1).startsWith('kline30-comparison-000001-'));
  assert.deepEqual(ui.errors, []);
});

test('pending comparison cancels when its selection or stock changes and late results cannot repopulate the comparison', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.terminated = true; } };
  await waitFor(() => !$('.trading-all').disabled);
  $('.trading-search-minimum').value = '1'; $('.trading-search-depth').value = 'quick';
  $('.trading-search').click(); await waitFor(() => workers[0]?.data); const search = workers[0];
  search.onmessage({ data: { id: search.data.id, optimization: tradingEngine.runSearch(search.data.input) } });
  $('.trading-select-leading').click(); $('.trading-compare-selected').click(); const old = workers[1];
  assert.equal(old.data.mode, 'compare');
  $('[data-trading-compare]:checked').click(); assert.ok(old.terminated);
  old.onmessage({ data: { id: old.data.id, comparison: tradingEngine.runComparison(old.data.input) } });
  assert.equal($('.trading-comparison').hidden, true);
  $('.trading-compare-selected').click(); const pending = workers[2];
  $('#stock-list [data-key="000002"]').click(); await waitFor(() => $('.stock-name')?.textContent.includes('股票乙'));
  assert.ok(pending.terminated);
  pending.onmessage({ data: { id: pending.data.id, comparison: tradingEngine.runComparison(pending.data.input) } });
  assert.equal($('.trading-comparison').hidden, true); assert.deepEqual(ui.errors, []);
});
