const test = require('node:test');
const assert = require('node:assert/strict');
const { baselineResult } = require('./baseline-stats-fixture.cjs');
const { fs, path, JSDOM, project, setup, waitFor, allTimeframesFixture, comparisonRecentResult, jsonResponse, dates, stocks, savedPreferences, referenceFixture, year } = require('./ui-fixture.cjs');

function canvasStub(window) {
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  window.HTMLCanvasElement.prototype.getContext = () => drawing;
}

function comparisonResult(body, failKey = null) {
  const anchor = body.baselineAt || body.timeline[0];
  const anchorIndex = body.timeline.indexOf(anchor);
  const origin = anchorIndex < 0 ? 0 : anchorIndex;
  return { baselineAt: anchor, series: body.codes.filter(key => key !== failKey).map((key, stockIndex) => {
    const values = body.timeline.map((_, i) => i === anchorIndex ? 0 : (i - origin + stockIndex) / 10);
    return { key, segments: [body.timeline.map((_, i) => [i, values[i]])], count: body.timeline.length, missing: 0,
      lastAt: body.timeline.at(-1), lastPct: values.at(-1), sampled: false, meta: {} };
  }), issues: body.codes.filter(key => key === failKey).map(key => ({ key, reason: '缺少统一起点收盘行情。' })) };
}

function comparisonFixture(req) {
  return req.route === '/api/stock-comparison/query' ? jsonResponse(comparisonResult(req.body)) : allTimeframesFixture(req);
}

test('comparison click loads a reference chart when none is open and starts the comparison', async t => {
  const ui = setup(t, comparisonFixture, null, { 'kline30.favorites.v1': '["000002","000001"]' }), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="quotes"]').click();
  await waitFor(() => window.document.body.dataset.workspaceView === 'quotes');
  $('.stock-view').remove();
  assert.equal($('.stock-view'), null);
  const before = ui.requests.length;
  $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.processed === '2' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal(window.document.body.dataset.workspaceView, 'comparison');
  assert.ok($('.stock-view'));
  assert.ok(ui.requests.slice(before).some(req => req.route === '/api/stock-comparison/query' && req.body.codes.length === 2 && req.body.timeline.length >= 1));
  assert.deepEqual(ui.errors, []);
});

test('comparison paints a responsive time axis with ordered intermediate dates', async t => {
  const ui = setup(t, comparisonFixture), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  const axis = $('[data-comparison-time-axis]'), ticks = [...axis.querySelectorAll('[data-comparison-time-tick]')];
  assert.equal(axis.hidden, false);
  assert.ok(ticks.length >= 3 && ticks.length <= 7);
  assert.equal(ticks[0].dataset.at.slice(0, 10), dates[0]);
  assert.equal(ticks.at(-1).dataset.at.slice(0, 10), dates.at(-1));
  assert.ok(ticks.some(tick => !tick.dataset.at.startsWith(dates[0]) && !tick.dataset.at.startsWith(dates.at(-1))));
  const lefts = ticks.map(tick => Number.parseFloat(tick.style.left));
  assert.deepEqual(lefts, [...lefts].sort((a, b) => a - b));
  assert.equal(new Set(lefts).size, lefts.length);
  assert.match(ticks[0].textContent, /01-05|2026-01-05/);
  assert.match(ticks.at(-1).textContent, /01-14|2026-01-14/);
  assert.equal(ticks[0].className.includes('is-first'), true);
  assert.equal(ticks.at(-1).className.includes('is-last'), true);
  const summary = $('[data-comparison-time-axis-summary]'), summaryTicks = [...summary.querySelectorAll('[data-comparison-time-axis-summary-tick]')];
  assert.equal(summary.hidden, false);
  assert.equal(summaryTicks.length, ticks.length);
  assert.deepEqual(summaryTicks.map(tick => tick.textContent), ticks.map(tick => tick.textContent));
  assert.match(summary.querySelector('.comparison-time-axis-summary-label').textContent, /^时间轴/);
});

test('switching comparison to an empty favorite group clears every data layer without new jobs', async t => {
  const ui = setup(t, comparisonFixture, null, { 'kline30.favorites.v1': '["000002","000001"]' }), { $, window } = ui;
  canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click(); await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  $('[data-navigation-tab="favorites"]').click();
  await waitFor(() => window.document.querySelectorAll('.stock-nav').length === 2);
  const before = ui.requests.length, group = $('#favorite-group');
  group.value = '8'; group.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('#stock-comparison').dataset.empty === 'true' && $('#stock-comparison').dataset.drawn === '0');
  await waitFor(() => $('[data-cstats-empty]').hidden === false && $('[data-comparison-time-axis]').hidden === true);
  assert.match($('[data-comparison-status]').textContent, /当前列表为空/);
  assert.equal($('[data-comparison-time-axis-summary]').hidden, true);
  assert.equal($('.comparison-markers').children.length, 0);
  assert.equal(window.document.querySelectorAll('[data-comparison-rows] tr[data-comparison-row]').length, 0);
  assert.match($('[data-cstats-empty]').textContent, /当前列表为空/);
  assert.equal($('[data-cstats-reading]').hidden, true);
  assert.equal($('[data-cstats-table]').children.length, 0);
  assert.equal(ui.requests.slice(before).some(req => req.route === '/api/stock-comparison/query'), false);
  assert.equal(ui.requests.slice(before).some(req => req.route === '/api/indicator-stats/jobs'), false);
  assert.deepEqual(ui.errors, []);
});

test('saved manual comparison additions cannot keep data visible in an empty list', async t => {
  const preferences = { version: 1, year: 2026, stock: '000001', adjustment: 'qfq', period: '30', view: 'comparison',
    comparisonStock: '000001', comparisonAddedStocks: ['000001', '000002'],
    filters: { category: 'favorites', otherCategory: 'all', market: 'all', listSearch: '', listPage: 0,
      groupSearch: '', favoriteGroup: 8, groups: {} } };
  const ui = setup(t, comparisonFixture, null, { 'kline30.favorites.v1': '["000002","000001"]',
    'kline30.page-preferences.v1': JSON.stringify(preferences) }), { $, window } = ui;
  canvasStub(window);
  await waitFor(() => $('#stock-comparison').dataset.empty === 'true' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal(window.document.querySelectorAll('.stock-nav').length, 0);
  assert.equal($('#stock-comparison').dataset.drawn, '0');
  assert.equal($('#stock-comparison').dataset.participating, '0');
  assert.match($('#comparison-added-count').textContent, /手动加入 0 项/);
  assert.equal($('[data-cstats-empty]').hidden, false);
  assert.equal($('[data-cstats-table]').children.length, 0);
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1') || '{}').comparisonAddedStocks?.length === 0);
  const saved = JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1'));
  assert.deepEqual(saved.comparisonAddedStocks, []);
  assert.deepEqual(ui.errors, []);
});

test('comparison preserves its anchor while highlighting and opens the selected stock in analysis', async t => {
  const ui = setup(t, comparisonFixture), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  const anchor = $('.stock-view'), start = anchor.dataset.windowStart, end = anchor.dataset.windowEnd;
  $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.participating === '2');
  assert.equal($('#app').hidden, true); assert.equal($('#stock-comparison').hidden, false);
  const overview = ui.requests.find(req => req.route === '/api/stock-comparison/query' && req.body.maxPoints === 800);
  assert.deepEqual(overview.body.codes, stocks.map(stock => stock.key));
  assert.equal(overview.body.timeline[0].slice(0, 10), start);
  assert.equal(overview.body.timeline.at(-1).slice(0, 10), end);
  assert.equal($('#fallback-period-label').hidden, false);
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('[data-comparison-highlight]').textContent.includes('股票乙') && $('[data-comparison-highlight]').textContent.includes('完整曲线'));
  assert.equal($('[data-view="comparison"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('.stock-view'), anchor); assert.equal($('.stock-nav[data-key="000002"]').getAttribute('aria-current'), 'true');
  const preferences = JSON.parse(savedPreferences(ui)['kline30.page-preferences.v1']);
  assert.equal(preferences.view, 'comparison'); assert.equal(preferences.comparisonStock, '000002'); assert.equal(preferences.stock, '000001');
  $('[data-comparison-adjust]').click();
  await waitFor(() => $('.stock-view').stockData.key === '000002' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal($('#app').hidden, false);
  assert.equal($('.stock-nav[data-key="000002"]').getAttribute('aria-current'), 'true');
  assert.equal(JSON.parse(savedPreferences(ui)['kline30.page-preferences.v1']).stock, '000002');
  assert.deepEqual(ui.errors, []);
});

test('comparison respects visible slots and remains active while switching every supported period', async t => {
  const ui = setup(t, comparisonFixture), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('.slot-toggle').click();
  $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.processed === '2');
  assert.ok(ui.requests.find(req => req.route === '/api/stock-comparison/query').body.timeline.every(point => !point.endsWith('10:00')));
  for (const period of ['5', '15', '60', '120', 'day', 'week', 'month']) {
    $('#fallback-chart-period').value = period;
    $('#fallback-chart-period').dispatchEvent(new window.Event('change'));
    await waitFor(() => ui.requests.some(req => req.route === '/api/stock-comparison/query' && req.body.period === period && req.body.maxPoints === 800)
      && $('#stock-comparison').getAttribute('aria-busy') === 'false');
    assert.equal($('[data-view="comparison"]').getAttribute('aria-pressed'), 'true');
    assert.equal($('#app').hidden, true);
  }
  $('[data-comparison-refresh]').click();
  await waitFor(() => ui.requests.some(req => req.route === '/api/stock-comparison/query' && req.body.refresh));
  assert.deepEqual(ui.errors, []);
});

test('navigation filtering cancels comparison requests and stale results cannot replace the new scope', async t => {
  const held = [];
  const ui = setup(t, req => req.route === '/api/stock-comparison/query'
    ? new Promise(resolve => held.push({ req, resolve })) : allTimeframesFixture(req));
  const { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('.favorite-toggle[data-favorite-key="000002"]').click();
  $('[data-view="comparison"]').click(); await waitFor(() => held.length === 1);
  $('[data-category="favorites"]').click();
  assert.equal(held[0].req.signal.aborted, true);
  await waitFor(() => held.length === 2);
  assert.deepEqual(held[1].req.body.codes, ['000002']);
  held[1].resolve(jsonResponse(comparisonResult(held[1].req.body)));
  await waitFor(() => $('#stock-comparison').dataset.processed === '1');
  held[0].resolve(jsonResponse(comparisonResult(held[0].req.body)));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal($('#stock-comparison').dataset.participating, '1');
  assert.equal($('[data-comparison-rows]').children.length, 1);
  $('[data-view="chart"]').click();
  await waitFor(() => $('.stock-view').stockData.key === '000002' && $('#app').getAttribute('aria-busy') === 'false');
  for (const pending of held) if (pending.req.body.maxPoints === 0) assert.equal(pending.req.signal.aborted, true);
  assert.deepEqual(ui.errors, []);
});

test('comparison restores its view and highlighter independently from the original single stock', async t => {
  const first = setup(t, comparisonFixture); canvasStub(first.window);
  await waitFor(() => first.$('.chart-svg') && first.$('#app').getAttribute('aria-busy') === 'false');
  first.$('[data-view="comparison"]').click();
  await waitFor(() => first.$('#stock-comparison').dataset.processed === '2');
  first.$('.stock-nav[data-key="000002"]').click();
  const second = setup(t, comparisonFixture, null, savedPreferences(first)); canvasStub(second.window);
  await waitFor(() => second.$('#stock-comparison').dataset.processed === '2');
  assert.equal(second.$('#stock-comparison').hidden, false);
  assert.equal(second.$('.stock-nav[data-key="000002"]').getAttribute('aria-current'), 'true');
  assert.equal(second.$('.stock-view').stockData.key, '000001');
});

test('failed anchor-period loads resume comparison with the retained period and window', async t => {
  const ui = setup(t, req => /^\/api\/stocks\/\d{6}$/.test(req.route) && new URL(req.url, 'http://localhost').searchParams.get('period') === '15'
    ? new Response(JSON.stringify({ error: '参考行情暂不可用' }), { status: 500 }) : comparisonFixture(req));
  const { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.processed === '2');
  $('#fallback-chart-period').value = '15'; $('#fallback-chart-period').dispatchEvent(new window.Event('change'));
  await waitFor(() => $('.stock-load-toast').dataset.state === 'error' && $('#stock-comparison').getAttribute('aria-busy') === 'false');
  assert.equal($('#fallback-chart-period').value, '30');
  assert.match($('[data-comparison-range]').textContent, /30分钟/);
  assert.equal(ui.requests.some(req => req.route === '/api/stock-comparison/query' && req.body.period === '15'), false);
  assert.equal($('#stock-comparison').hidden, false); assert.deepEqual(ui.errors, []);
});

test('a window with every slot hidden does not request comparison or invent a base', async t => {
  const ui = setup(t, comparisonFixture), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('.hide-all').click(); $('[data-view="comparison"]').click();
  assert.match($('[data-comparison-status]').textContent, /没有可见的已收盘K线/);
  assert.equal(ui.requests.some(req => req.route === '/api/stock-comparison/query'), false);
});

function isolated(t, count, intercept, options = {}) {
  const dom = new JSDOM('<section id="comparison"></section>', { runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close()); const { window } = dom; canvasStub(window);
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.Element.prototype.getBoundingClientRect = () => ({ width: 1100, height: 420, left: 0, top: 0 });
  window.eval(fs.readFileSync(path.join(project, 'comparison-baseline-stats.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(project, 'stock-comparison.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(project, 'comparison-stats.js'), 'utf8'));
  let rows = Array.from({ length: count }, (_, i) => ({ key: String(i).padStart(6, '0'), code: String(i).padStart(6, '0') + '.SH', name: '股票' + i }));
  const root = window.document.getElementById('comparison'), requests = [];
  const sortRoot = options.enableSort ? window.document.body.appendChild(window.document.createElement('aside')) : undefined;
  if (sortRoot) sortRoot.innerHTML = '<button data-sort-mode="recent">最近 X 日</button>';
  const context = { stockKey: rows[0]?.key, stockName: '参考股票', period: 'day', periodLabel: '日线', adjust: 'none', timeline: dates.slice(0, 3).map(date => date + ' 15:00') };
  const informationRoot = options.informationRoot === true ? window.document.body.appendChild(window.document.createElement('aside')) : options.informationRoot;
  const module = window.createStockComparison({ root, sortRoot, initialKey: rows[0]?.key, getContext: () => context,
    initialComparisonStats: { ...window.ComparisonStats.defaults(), enabled: false },
    getScope: () => ({ stocks: rows, label: '测试列表' }), onAdjustWindow: () => {}, request: async (route, options) => {
      if (route === '/api/stock-comparison/recent' && !options.body.days) throw new Error('recent request has no days');
      if (route === '/api/stock-comparison/recent' && !sortRoot) return comparisonRecentResult(options.body);
      requests.push(options); return intercept ? intercept(options) : comparisonResult(options.body);
    }, ...options, informationRoot });
  t.after(() => module.dispose());
  return { window, root, sortRoot, informationRoot, module, requests, setScope: value => { rows = value; }, context };
}

test('comparison loading shows batch progress and clears after completion or an empty scope', async t => {
  const held = [];
  const ui = isolated(t, 9, options => options.body.maxPoints === 800
    ? new Promise(resolve => held.push({ resolve, body: options.body })) : comparisonResult(options.body));
  const indicator = ui.root.querySelector('.comparison-plot .comparison-loading'), progress = indicator.querySelector('progress');
  ui.module.activate(true); assert.equal(indicator.hidden, false);
  assert.equal(progress.max, 9); assert.equal(progress.value, 0); assert.match(indicator.textContent, /正在载入对比数据/);
  assert.equal(held.length, 2);
  held[0].resolve(comparisonResult(held[0].body)); await waitFor(() => progress.value === 8);
  assert.equal(indicator.hidden, false); assert.match(indicator.textContent, /已处理 8 \/ 9 项/);
  held[1].resolve(comparisonResult(held[1].body)); await waitFor(() => ui.root.getAttribute('aria-busy') === 'false');
  assert.equal(indicator.hidden, true); assert.equal(ui.root.classList.contains('is-loading'), false);
  ui.setScope([]); ui.module.contextChanged();
  await waitFor(() => ui.root.dataset.processed === '0' && ui.root.dataset.drawn === '0'
    && ui.root.getAttribute('aria-busy') === 'false');
  assert.equal(indicator.hidden, true);
  assert.equal(progress.hasAttribute('value'), false);
});

test('comparison loading clears on reference errors, failed refreshes, filtering cancellation and view exit', async t => {
  let rejectRefresh = true;
  const ui = isolated(t, 1, null, { onRefreshReference: async () => { if (rejectRefresh) throw new Error('测试行情失败'); return false; } });
  const indicator = ui.root.querySelector('.comparison-plot .comparison-loading');
  ui.module.activate(true); await waitFor(() => ui.root.getAttribute('aria-busy') === 'false');
  ui.module.waitForContext(); assert.equal(indicator.hidden, false); assert.match(indicator.textContent, /正在更新参考行情/);
  await ui.module.refresh(); assert.equal(indicator.hidden, true); assert.match(ui.root.querySelector('[data-comparison-status]').textContent, /测试行情失败/);
  rejectRefresh = false; ui.module.waitForContext(); await ui.module.refresh();
  assert.equal(indicator.hidden, true); assert.equal(ui.root.getAttribute('aria-busy'), 'false');
  ui.module.setFiltering(true); assert.equal(indicator.hidden, false); assert.match(indicator.textContent, /正在筛选对比对象/);
  ui.module.activate(false); assert.equal(indicator.hidden, true); assert.equal(ui.root.getAttribute('aria-busy'), 'false');
});

function pointer(window, canvas, type, x, y = 100, id = 1) {
  const event = new window.MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true });
  Object.defineProperty(event, 'pointerId', { value: id });
  canvas.dispatchEvent(event); return event;
}

test('cycle information cache separates reference, base, basis and source signature even with the same timeline', async t => {
  const reads = [];
  const ui = isolated(t, 1, null, { informationRoot: true, getStockInformation: async (key, captured) => {
    reads.push(structuredClone(captured.cycleContext));
    const price = 20 + reads.length * 100;
    return { key, meta: { period: 'cycle' }, cycleContext: captured.cycleContext,
      bars: captured.timeline.map(at => ({ date: at.slice(0, 10), time: at.slice(11), o: price, h: price + 1, l: price - 1, c: price, v: 100 })) };
  } });
  ui.context.period = 'cycle';
  const original = { reference: '000000', basePeriod: '30', basis: 'close', adjust: 'none', signature: 'original' };
  ui.context.cycleContext = original;
  ui.module.activate(true);
  const ohlc = () => ui.informationRoot.querySelector('[data-comparison-info-ohlc]').textContent;
  await waitFor(() => ohlc().endsWith('120.00'));
  for (const change of [{ basis: 'low' }, { basePeriod: 'week' }, { reference: '000001' }, { signature: 'new-source' }]) {
    const expected = 20 + (reads.length + 1) * 100;
    ui.context.cycleContext = { ...ui.context.cycleContext, ...change }; ui.module.contextChanged();
    await waitFor(() => ohlc().endsWith(expected.toFixed(2)));
  }
  assert.equal(reads.length, 5);
  ui.context.cycleContext = original; ui.module.contextChanged();
  await waitFor(() => ohlc().endsWith('120.00'));
  assert.equal(reads.length, 5, 'a matching full context still reuses its cached information');
});

test('sampled cycle cursor snapshots carry the canonical context and restore exact rankings', async t => {
  const ui = isolated(t, 2, options => {
    const result = comparisonResult(options.body);
    if (options.body.maxPoints === 800) result.series.forEach(row => { row.sampled = true; });
    return result;
  });
  ui.context.period = 'cycle';
  ui.context.cycleContext = { reference: '000000', basePeriod: '30', basis: 'low', signature: 'canonical' };
  ui.module.activate(true); await waitFor(() => ui.root.dataset.drawn === '2');
  const canvas = ui.root.querySelector('.comparison-focus');
  canvas.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  canvas.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await waitFor(() => ui.requests.some(req => req.body.maxPoints === 8));
  const snapshot = ui.requests.find(req => req.body.maxPoints === 8);
  assert.deepEqual(snapshot.body.cycleContext, ui.context.cycleContext);
  assert.deepEqual([...snapshot.body.timeline], ui.context.timeline.slice(0, 2));
  await waitFor(() => ui.module.getRanking('000000').value === .1);
});

function zoomFixture(t) {
  const days = Array.from({ length: 100 }, (_, i) => new Date(Date.UTC(Number(year), 0, 1 + i)).toISOString().slice(0, 10));
  let range = { startIndex: 20, count: 40, total: 100 }, ui;
  const changes = [];
  ui = isolated(t, 1, null, { getChartWindow: () => range, onChartWindowChange: (start, count) => {
    changes.push([start, count]); range = { ...range, startIndex: start, count };
    ui.context.timeline = days.slice(start, start + count).map(date => date + ' 15:00');
  } });
  ui.context.timeline = days.slice(20, 60).map(date => date + ' 15:00');
  return { ...ui, changes, getRange: () => range };
}

function wheel(ui, deltaY, options = {}) {
  const event = new ui.window.WheelEvent('wheel', { deltaY, clientX: 66 + 1018 * .25, clientY: 150,
    ctrlKey: true, bubbles: true, cancelable: true, ...options });
  ui.root.querySelector('.comparison-focus').dispatchEvent(event); return event;
}

function touches(ui, type, points) {
  const event = new ui.window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'touches', { value: points.map(([clientX, clientY = 150], identifier) => ({ identifier, clientX, clientY })) });
  ui.root.querySelector('.comparison-focus').dispatchEvent(event); return event;
}

test('wheel bursts zoom around the pointed date, preview markers and commit one updated baseline', async t => {
  const ui = zoomFixture(t); ui.module.activate(true); await waitFor(() => ui.root.dataset.drawn === '1');
  const before = ui.requests.length, canvas = ui.root.querySelector('.comparison-focus');
  for (let i = 0; i < 3; i++) assert.equal(wheel(ui, -60).defaultPrevented, true);
  await waitFor(() => ui.root.querySelector('[data-comparison-cursor]').textContent.includes('缩放预览'));
  assert.equal(ui.requests.length, before); assert.deepEqual(ui.changes, []);
  assert.equal(canvas.classList.contains('zooming'), true);
  await waitFor(() => ui.changes.length === 1);
  const range = ui.getRange();
  assert.ok(range.count < 40 && range.count > 1);
  assert.ok(Math.abs(range.startIndex + range.count * .25 - 30) <= 1);
  assert.equal(canvas.classList.contains('zooming'), false);
  await waitFor(() => ui.root.dataset.drawn === '1' && ui.requests.length > before);
  assert.equal(ui.requests.filter(req => req.body.maxPoints === 800).length, 2);
  assert.match(ui.root.querySelector('[data-comparison-baseline]').textContent, new RegExp(ui.context.timeline[0]));
  assert.match(ui.root.querySelector('[data-comparison-window]').textContent, new RegExp(range.count + ' / 100天'));
});

test('wheel zoom handles tiny deltas, line and page units, bounds, and allows scrolling outside the plot', async t => {
  const ui = zoomFixture(t); ui.module.activate(true); await waitFor(() => ui.root.dataset.drawn === '1');
  for (const deltaMode of [0, 1, 2]) assert.equal(wheel(ui, -120, { ctrlKey: false, deltaMode }).defaultPrevented, false);
  assert.equal(ui.root.querySelector('.comparison-focus').classList.contains('zooming'), false);
  assert.equal(ui.root.querySelector('.comparison-base').style.visibility, '');
  assert.deepEqual(ui.changes, []);
  assert.equal(ui.getRange().count, 40);
  assert.equal(wheel(ui, -60, { clientX: 10 }).defaultPrevented, false);
  assert.equal(wheel(ui, -60, { shiftKey: true }).defaultPrevented, false);
  assert.equal(wheel(ui, 0, { deltaX: 60 }).defaultPrevented, false);
  for (let i = 0; i < 120; i++) wheel(ui, -1);
  await waitFor(() => ui.changes.length === 1);
  assert.ok(ui.getRange().count < 40);
  await waitFor(() => ui.root.dataset.drawn === '1');
  wheel(ui, 8, { deltaMode: 1 });
  await waitFor(() => ui.changes.length === 2);
  assert.ok(ui.getRange().count > ui.changes[0][1]);
  await waitFor(() => ui.root.dataset.drawn === '1');
  for (let i = 0; i < 12; i++) wheel(ui, 1, { deltaMode: 2 });
  await waitFor(() => ui.getRange().count === 100);
  assert.equal(ui.getRange().startIndex, 0);
  await waitFor(() => ui.root.dataset.drawn === '1');
  for (let i = 0; i < 20; i++) wheel(ui, -1000);
  await waitFor(() => ui.getRange().count === 1);
  assert.ok(ui.getRange().startIndex >= 0 && ui.getRange().startIndex < 100);
});

test('wheel previews cannot commit after switching scope or leaving the comparison view', async t => {
  const ui = zoomFixture(t); ui.module.activate(true); await waitFor(() => ui.root.dataset.drawn === '1');
  wheel(ui, -160);
  ui.setScope([{ key: '000001', name: '新范围', code: '000001.SZ' }]); ui.module.scopeChanged();
  await new Promise(resolve => setTimeout(resolve, 230));
  assert.deepEqual(ui.changes, []);
  await waitFor(() => ui.root.dataset.drawn === '1');
  wheel(ui, -160); ui.module.activate(false);
  await new Promise(resolve => setTimeout(resolve, 230));
  assert.deepEqual(ui.changes, []);
  assert.equal(ui.root.querySelector('.comparison-focus').classList.contains('zooming'), false);
  assert.equal(ui.root.querySelector('.comparison-base').style.visibility, '');
});

test('shift wheel pans observed dates in one burst without changing zoom or issuing intermediate requests', async t => {
  const ui = zoomFixture(t); ui.module.activate(true); await waitFor(() => ui.root.dataset.drawn === '1');
  const before = ui.requests.length;
  for (let i = 0; i < 3; i++) assert.equal(wheel(ui, 40, { shiftKey: true, ctrlKey: false }).defaultPrevented, true);
  await waitFor(() => ui.root.querySelector('[data-comparison-cursor]').textContent.includes('横移预览'));
  assert.deepEqual(ui.changes, []); assert.equal(ui.requests.length, before);
  await waitFor(() => ui.changes.length === 1);
  assert.deepEqual(ui.changes[0], [23, 40]);
  await waitFor(() => ui.root.dataset.drawn === '1' && ui.requests.length > before);
  assert.equal(ui.requests.filter(req => req.body.maxPoints === 800).length, 2);
  wheel(ui, 0, { deltaX: -120, shiftKey: true, ctrlKey: false }); await waitFor(() => ui.changes.length === 2);
  assert.deepEqual(ui.changes[1], [20, 40]);
});

test('shift wheel accumulates small deltas, supports line and page units and clamps both history boundaries', async t => {
  const ui = zoomFixture(t); ui.module.activate(true); await waitFor(() => ui.root.dataset.drawn === '1');
  for (const options of [{ altKey: true }, { metaKey: true }, { ctrlKey: true }, { clientX: 10 }])
    assert.equal(wheel(ui, 40, { shiftKey: true, ctrlKey: false, ...options }).defaultPrevented, false);
  for (let i = 0; i < 80; i++) wheel(ui, 1, { shiftKey: true, ctrlKey: false });
  await waitFor(() => ui.changes.length === 1); assert.deepEqual(ui.changes[0], [22, 40]);
  await waitFor(() => ui.root.dataset.drawn === '1');
  wheel(ui, -5, { shiftKey: true, ctrlKey: false, deltaMode: 1 });
  await waitFor(() => ui.changes.length === 2); assert.deepEqual(ui.changes[1], [20, 40]);
  await waitFor(() => ui.root.dataset.drawn === '1');
  wheel(ui, -1, { shiftKey: true, ctrlKey: false, deltaMode: 2 });
  await waitFor(() => ui.getRange().startIndex === 0); assert.equal(ui.getRange().count, 40);
  await waitFor(() => ui.root.dataset.drawn === '1');
  wheel(ui, 10000, { shiftKey: true, ctrlKey: false });
  await waitFor(() => ui.getRange().startIndex === 60); assert.equal(ui.getRange().count, 40);
});

test('pending shift wheel cannot pan after changing scope or leaving the comparison', async t => {
  const ui = zoomFixture(t); ui.module.activate(true); await waitFor(() => ui.root.dataset.drawn === '1');
  wheel(ui, 120, { shiftKey: true, ctrlKey: false });
  ui.setScope([{ key: '000001', name: '新范围', code: '000001.SZ' }]); ui.module.scopeChanged();
  await new Promise(resolve => setTimeout(resolve, 230)); assert.deepEqual(ui.changes, []);
  await waitFor(() => ui.root.dataset.drawn === '1');
  wheel(ui, 120, { shiftKey: true, ctrlKey: false }); ui.module.activate(false);
  await new Promise(resolve => setTimeout(resolve, 230)); assert.deepEqual(ui.changes, []);
});

test('pinch zoom previews around the finger midpoint and commits once on release', async t => {
  const ui = zoomFixture(t); ui.module.activate(true); await waitFor(() => ui.root.dataset.drawn === '1');
  const before = ui.requests.length, canvas = ui.root.querySelector('.comparison-focus');
  pointer(ui.window, canvas, 'pointerdown', 400);
  assert.equal(touches(ui, 'touchstart', [[400], [600]]).defaultPrevented, true);
  touches(ui, 'touchmove', [[350], [650]]);
  touches(ui, 'touchmove', [[300], [700]]);
  await waitFor(() => ui.root.querySelector('[data-comparison-cursor]').textContent.includes('缩放预览'));
  assert.equal(ui.requests.length, before); assert.deepEqual(ui.changes, []);
  touches(ui, 'touchend', [[300]]);
  assert.equal(ui.changes.length, 1); assert.equal(ui.getRange().count, 20);
  const anchor = (500 - 66) / 1018;
  assert.ok(Math.abs(ui.getRange().startIndex + anchor * 20 - (20 + anchor * 40)) <= 1);
  pointer(ui.window, canvas, 'pointermove', 650);
  pointer(ui.window, canvas, 'pointerup', 650);
  assert.equal(ui.changes.length, 1);
  touches(ui, 'touchend', []);
  await waitFor(() => ui.root.dataset.drawn === '1');
  touches(ui, 'touchstart', [[300], [700]]);
  touches(ui, 'touchmove', [[400], [600]]);
  touches(ui, 'touchend', []);
  assert.equal(ui.getRange().count, 40); assert.equal(ui.changes.length, 2);
});

test('cancelled pinch and single-finger scrolling keep the shared window unchanged', async t => {
  const ui = zoomFixture(t); ui.module.activate(true); await waitFor(() => ui.root.dataset.drawn === '1');
  assert.equal(touches(ui, 'touchstart', [[300]]).defaultPrevented, false);
  assert.equal(touches(ui, 'touchmove', [[300, 80]]).defaultPrevented, false);
  touches(ui, 'touchend', []);
  touches(ui, 'touchstart', [[300], [500]]);
  touches(ui, 'touchmove', [[200], [600]]);
  touches(ui, 'touchcancel', []);
  assert.deepEqual(ui.changes, []);
  assert.equal(ui.root.querySelector('.comparison-focus').classList.contains('zooming'), false);
  touches(ui, 'touchstart', [[300], [500]]);
  touches(ui, 'touchmove', [[200], [600]]);
  ui.module.activate(false); touches(ui, 'touchend', []);
  assert.deepEqual(ui.changes, []);
});

test('reset button and plus/minus keys zoom the actual source window', async t => {
  const ui = zoomFixture(t); ui.module.activate(true); await waitFor(() => ui.root.dataset.drawn === '1');
  const canvas = ui.root.querySelector('.comparison-focus');
  canvas.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: '+', bubbles: true }));
  assert.ok(ui.getRange().count < 40);
  await waitFor(() => ui.root.dataset.drawn === '1' && ui.root.getAttribute('aria-busy') === 'false');
  canvas.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: '-', bubbles: true }));
  assert.ok(ui.getRange().count > ui.changes[0][1]);
  await waitFor(() => ui.root.dataset.drawn === '1' && ui.root.getAttribute('aria-busy') === 'false');
  ui.root.querySelector('[data-comparison-reset]').click();
  assert.deepEqual(ui.changes.at(-1), [0, 100]);
  await waitFor(() => ui.root.dataset.drawn === '1' && ui.root.getAttribute('aria-busy') === 'false');
  assert.equal(ui.root.querySelector('[data-comparison-reset]').disabled, true);
  ui.root.querySelector('[data-comparison-zoom="in"]').click();
  await waitFor(() => ui.root.dataset.drawn === '1' && ui.root.getAttribute('aria-busy') === 'false');
  ui.root.querySelector('[data-comparison-reset]').click();
  assert.deepEqual(ui.changes.at(-1), [0, 100]);
});

test('dragging previews without requests, commits one bounded shared window, and suppresses curve clicks', async t => {
  let range = { startIndex: 5, count: 3, total: 10 }, ui;
  const changes = [], highlights = [];
  ui = isolated(t, 1, null, { getChartWindow: () => range, onHighlight: key => highlights.push(key), onChartWindowChange: (start, count) => {
    changes.push([start, count]); range = { ...range, startIndex: start, count };
    ui.context.timeline = dates.slice(start, start + count).map(date => date + ' 15:00');
  } });
  ui.module.activate(true); await waitFor(() => ui.root.dataset.drawn === '1');
  const canvas = ui.root.querySelector('.comparison-focus'), before = ui.requests.length;
  pointer(ui.window, canvas, 'pointerdown', 300);
  pointer(ui.window, canvas, 'pointermove', 640);
  await waitFor(() => ui.root.querySelector('[data-comparison-cursor]').textContent.includes('松开'));
  assert.equal(changes.length, 0); assert.equal(ui.requests.length, before);
  assert.equal(canvas.classList.contains('dragging'), true);
  pointer(ui.window, canvas, 'pointerup', 640);
  const highlightCount = highlights.length;
  canvas.dispatchEvent(new ui.window.MouseEvent('click', { clientX: 200, clientY: 216 }));
  assert.equal(highlights.length, highlightCount);
  assert.deepEqual(changes, [[4, 3]]); assert.equal(canvas.classList.contains('dragging'), false);
  assert.equal(ui.root.querySelector('.comparison-base').style.visibility, '');
  await waitFor(() => ui.requests.some(req => req.body.timeline[0] === dates[4] + ' 15:00'));
  await waitFor(() => ui.root.dataset.drawn === '1');
  assert.equal(ui.requests.filter(req => req.body.maxPoints === 800).length, 2);
  assert.equal(ui.module.getHighlighted(), '000000');
  pointer(ui.window, canvas, 'pointerdown', 300);
  pointer(ui.window, canvas, 'pointermove', 10000);
  pointer(ui.window, canvas, 'pointerup', 10000);
  assert.deepEqual(changes.at(-1), [0, 3]);
  await waitFor(() => ui.root.dataset.drawn === '1');
  pointer(ui.window, canvas, 'pointerdown', 300);
  pointer(ui.window, canvas, 'pointermove', -10000);
  pointer(ui.window, canvas, 'pointerup', -10000);
  assert.deepEqual(changes.at(-1), [7, 3]);
});

test('cancelled gestures and vertical touch movement preserve the range and release preview state', async t => {
  const changes = [], ui = isolated(t, 1, null, { getChartWindow: () => ({ startIndex: 3, count: 3, total: 10 }),
    onChartWindowChange: (...args) => changes.push(args) });
  ui.module.activate(true); await waitFor(() => ui.root.dataset.drawn === '1');
  const canvas = ui.root.querySelector('.comparison-focus'), before = ui.requests.length;
  pointer(ui.window, canvas, 'pointerdown', 300);
  const vertical = pointer(ui.window, canvas, 'pointermove', 302, 150);
  assert.equal(vertical.defaultPrevented, false);
  pointer(ui.window, canvas, 'pointerup', 302, 150);
  pointer(ui.window, canvas, 'pointerdown', 300);
  pointer(ui.window, canvas, 'pointermove', 650);
  pointer(ui.window, canvas, 'pointercancel', 650);
  assert.deepEqual(changes, []); assert.equal(ui.requests.length, before);
  assert.equal(canvas.classList.contains('dragging'), false);
  assert.equal(ui.root.querySelector('.comparison-base').style.visibility, '');
  pointer(ui.window, canvas, 'pointerdown', 300);
  pointer(ui.window, canvas, 'pointermove', 650);
  ui.module.activate(false);
  assert.deepEqual(changes, []); assert.equal(canvas.classList.contains('dragging'), false);
});

test('comparison panning and zoom controls update the retained main chart, reference range and common base', async t => {
  const ui = setup(t, req => referenceFixture(req) || comparisonFixture(req)), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.stock-view').getDateWindow().count === 5 && $('.stock-view').dataset.windowStart === dates[5]);
  const anchor = $('.stock-view'); $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  const canvas = $('.comparison-focus');
  pointer(window, canvas, 'pointerdown', 300); pointer(window, canvas, 'pointermove', 540); pointer(window, canvas, 'pointerup', 540);
  await waitFor(() => $('.stock-view').dataset.windowStart === dates[4] && $('[data-comparison-baseline]').textContent.includes(dates[4]));
  assert.equal($('.stock-view'), anchor); assert.equal($('#stock-comparison').hidden, false);
  await waitFor(() => ui.requests.some(req => req.route === '/api/board-indices/markers' && req.body.start === dates[4]));
  $('[data-comparison-latest]').click();
  await waitFor(() => $('[data-comparison-baseline]').textContent.includes(dates[5]));
  $('[data-comparison-zoom="in"]').click();
  await waitFor(() => $('.stock-view').getDateWindow().count === 3 && $('[data-comparison-baseline]').textContent.includes(dates[7]));
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true, bubbles: true }));
  await waitFor(() => $('.stock-view').dataset.windowStart === dates[6] && $('[data-comparison-baseline]').textContent.includes(dates[6]));
  assert.equal($('.stock-view').getDateWindow().count, 3); assert.deepEqual(ui.errors, []);
});

test('reference markers retain independent styles and show cursor details without refetching comparison', async t => {
  const ui = setup(t, req => referenceFixture(req) || comparisonFixture(req), { enabled: true, threshold: 5,
    boardIds: ['sz:399006', 'sh:881001'] }), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('.marker-status').textContent.includes('个触发日'));
  $('[data-view="comparison"]').click();
  await waitFor(() => $('.comparison-markers [data-comparison-marker-kind="index"]'));
  assert.ok($('.comparison-markers [data-comparison-marker-kind="industry"]'));
  const root = $('.comparison-markers [data-reference-root-board="sz:399006"]');
  assert.equal(root.textContent, '创');
  assert.equal(root.getAttribute('fill'), $('.comparison-markers [data-comparison-marker-kind="index"]').getAttribute('stroke'));
  const industryRoot = $('.comparison-markers [data-reference-root-type="industry"]');
  assert.equal(industryRoot.textContent, '行');
  assert.equal(industryRoot.getAttribute('fill'), $('.comparison-markers [data-comparison-marker-kind="industry"]').getAttribute('stroke'));
  assert.equal(Number(industryRoot.getAttribute('y')), Number(root.getAttribute('y')) - 14);
  assert.equal($('#tool-tab-references').hidden, false);
  assert.equal($('#tool-tab-backgrounds').hidden, true);
  assert.equal($('#tool-tab-colors').hidden, true);
  assert.equal($('#tool-tab-sub-indicators').hidden, true);
  $('[data-comparison-markers]').click();
  assert.equal($('#chart-reference-markers').hidden, false); assert.equal($('#tool-tab-information').disabled, false);
  const requests = () => ui.requests.filter(req => req.route === '/api/stock-comparison/query').length;
  await waitFor(() => $('[data-comparison-highlight]').textContent.includes('完整曲线'));
  const before = requests(), style = $('.reference-marker-style[data-marker-kind="industry"]');
  style.value = 'arrow'; style.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.comparison-markers [data-comparison-marker-kind="industry"]').dataset.eventStyle === 'arrow');
  assert.equal($('.comparison-markers [data-reference-root-type="industry"]'), null);
  assert.equal($('.comparison-markers [data-comparison-marker-kind="index"]').dataset.eventStyle, 'line');
  assert.equal(requests(), before);
  const index = 2 * 8, canvas = $('.comparison-focus');
  pointer(window, canvas, 'pointermove', 66 + (1200 - 82) * index / 79);
  await waitFor(() => $('[data-comparison-marker-reading]').textContent.includes('创业板指'));
  assert.match($('[data-comparison-marker-reading]').textContent, /指数标记/);
  $('.marker-enabled').click();
  await waitFor(() => !$('.comparison-markers [data-comparison-marker-kind]'));
  assert.equal($('.comparison-markers [data-reference-root-board]'), null);
  assert.equal(requests(), before); assert.deepEqual(ui.errors, []);
});

test('comparison roots identify a named index selected from overlapping markets', async t => {
  const ui = setup(t, req => {
    if (req.route === '/api/board-indices/markers') return jsonResponse({ markers: [{ date: dates[2], sources: [
      { boardId: 'sh:000300', name: '沪深300', change: 8, amplitude: 12, reasons: ['up'] },
      { boardId: 'sz:399006', name: '创业板指', change: -6, amplitude: 15, reasons: ['down'] }
    ] }], boards: [], issues: [] });
    return referenceFixture(req) || comparisonFixture(req);
  }, { enabled: true, threshold: 5, boardIds: ['sh:000300', 'sz:399006'] });
  const { $, window } = ui; canvasStub(window);
  await waitFor(() => $('[data-reference-root-date]'));
  $('[data-view="comparison"]').click();
  await waitFor(() => $('.comparison-markers [data-reference-root-board]'));
  const root = $('.comparison-markers [data-reference-root-board]');
  assert.equal(root.textContent, '沪深300');
  assert.equal(root.dataset.referenceRootBoard, 'sh:000300');
  assert.equal(root.getAttribute('fill'), $('.comparison-markers [data-comparison-marker-kind="index"]').getAttribute('stroke'));
  assert.deepEqual(ui.errors, []);
});

test('weekly and monthly comparison markers aggregate trigger days into the visible candle', async t => {
  const ui = setup(t, req => {
    if (req.route === '/api/stocks/000001') {
      const period = new URL(req.url, 'http://localhost').searchParams.get('period');
      if (['week', 'month'].includes(period)) return jsonResponse({ ...stocks[0], bars: [[dates.at(-1), '15:00', 10, 11, 9, 10.5, 100]],
        periodStarts: { [dates.at(-1)]: dates[0] }, meta: { period } });
    }
    return referenceFixture(req) || comparisonFixture(req);
  }, { enabled: true, threshold: 5, boardIds: ['sz:399006', 'sh:881001'] });
  canvasStub(ui.window); await waitFor(() => ui.$('.chart-svg'));
  ui.$('[data-view="comparison"]').click();
  for (const period of ['week', 'month']) {
    ui.$('#fallback-chart-period').value = period; ui.$('#fallback-chart-period').dispatchEvent(new ui.window.Event('change'));
    await waitFor(() => ui.$('[data-comparison-range]').textContent.includes(period === 'week' ? '周线' : '月线')
      && ui.$('.comparison-markers [data-comparison-marker-kind="industry"]'));
    assert.equal(ui.$('.comparison-markers [data-comparison-marker-kind="index"]').dataset.comparisonMarkerAt, dates.at(-1));
    assert.match(ui.$('.comparison-markers [data-comparison-marker-kind="index"] title').textContent, /创业板指（01-07）/);
  }
  assert.deepEqual(ui.errors, []);
});

test('statistics markers respect groups, missing samples and per-category styles in comparison', async t => {
  const storage = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day', adjustment: 'none', view: 'comparison' }),
    'kline30.chart-statistics-markers.v1': JSON.stringify({ enabled: true, scope: 'list', lookback: 20, metric: 'sma' }) };
  const ui = setup(t, req => {
    if (req.route === '/api/indicator-stats/jobs') return jsonResponse({ id: 'comparison-stats', version: 'comparison-stats', status: 'complete', total: 2, processed: 2 });
    if (req.route === '/api/indicator-stats/query') return jsonResponse({ coverage: { total: 2 }, series: ['record:20', 'sma'].flatMap(id =>
      dates.map((date, index) => ({ id, at: date + ' 15:00', eligible: index ? 2 : 0, scopeTotal: 2,
        counts: { high: 2, low: 1, bull: 0, bear: 1 }, denominators: { high: index ? 2 : 0, low: index ? 2 : 0, bull: index ? 2 : 0, bear: index ? 2 : 0 } }))), dailyBreadth: [] });
    return referenceFixture(req) || comparisonFixture(req);
  }, null, storage), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.comparison-markers [data-comparison-marker-kind="statisticsRecords"]'));
  assert.equal($('.comparison-markers [data-comparison-marker-at="' + dates[0] + ' 15:00"]'), null);
  assert.ok($('.comparison-markers [data-comparison-marker-kind="statisticsBreadth"]'));
  await waitFor(() => $('[data-comparison-highlight]').textContent.includes('完整曲线'));
  const before = ui.requests.filter(req => req.route === '/api/stock-comparison/query').length;
  const group = $('[data-stat-marker-group="breadth"]'); group.checked = false; group.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => !$('.comparison-markers [data-comparison-marker-kind="statisticsBreadth"]'));
  const style = $('[data-stat-marker-style="records"]'); style.value = 'diamond'; style.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.comparison-markers [data-comparison-marker-kind="statisticsRecords"]').dataset.eventStyle === 'diamond');
  assert.equal(ui.requests.filter(req => req.route === '/api/stock-comparison/query').length, before);
  assert.deepEqual(ui.errors, []);
});

test('all 5577 stocks are processed in bounded batches and DOM pages, yielding to user input', async t => {
  const ui = isolated(t, 5577); let responsiveAt = null;
  setTimeout(() => { responsiveAt = Number(ui.root.dataset.processed); }, 20);
  ui.module.activate(true);
  const deadline = Date.now() + 20000;
  while (ui.root.getAttribute('aria-busy') !== 'false' || ui.root.dataset.processed !== '5577') {
    assert.ok(Date.now() < deadline, 'all stocks did not finish');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(ui.root.dataset.participating, '5577');
  assert.ok(ui.requests.every(req => req.body.codes.length <= 8));
  assert.equal(new Set(ui.requests.filter(req => req.body.maxPoints === 800).flatMap(req => req.body.codes)).size, 5577);
  assert.equal(ui.requests.filter(req => req.body.maxPoints === 0).length, 1);
  assert.equal(ui.root.querySelector('[data-comparison-rows]').children.length, 60);
  assert.ok(responsiveAt !== null && responsiveAt < 5577);
  await waitFor(() => ui.root.dataset.drawn === '5577', 'not every stock was drawn');
  const before = ui.requests.length;
  ui.root.querySelector('[data-comparison-next]').click();
  ui.module.scopeChanged();
  assert.equal(ui.requests.length, before);
});

test('partial failures stay in coverage details and empty scopes do not request all stocks', async t => {
  const ui = isolated(t, 2, options => comparisonResult(options.body, '000001'));
  ui.module.activate(true);
  await waitFor(() => ui.root.dataset.excluded === '1' && ui.root.getAttribute('aria-busy') === 'false');
  assert.equal(ui.root.dataset.participating, '1');
  assert.match(ui.root.querySelector('[data-comparison-rows]').textContent, /缺少统一起点/);
  const before = ui.requests.length;
  ui.setScope([]); ui.module.scopeChanged();
  await waitFor(() => ui.root.dataset.processed === '0' && ui.root.getAttribute('aria-busy') === 'false');
  assert.equal(ui.requests.length, before); assert.match(ui.root.querySelector('[data-comparison-status]').textContent, /当前列表为空/);
});

test('highlight selection made during scope debounce survives loading the new list', async t => {
  const ui = isolated(t, 1); ui.module.activate(true);
  await waitFor(() => ui.root.dataset.processed === '1');
  ui.setScope([{ key: '000001', name: '新列表股票', code: '000001.SZ' }]);
  ui.module.scopeChanged(); ui.module.highlight('000001');
  await waitFor(() => ui.root.querySelector('[data-comparison-highlight]').textContent.includes('新列表股票'));
  assert.equal(ui.module.getHighlighted(), '000001');
  await waitFor(() => ui.root.querySelector('[data-comparison-highlight]').textContent.includes('完整曲线'));
});

test('keyboard cursor reports missing data without carrying forward or interpolating', async t => {
  const ui = isolated(t, 1, options => ({ series: [{ key: options.body.codes[0], segments: [[[0, 0]], [[2, 12]]],
    count: 2, missing: 1, lastAt: options.body.timeline[2], lastPct: 12, meta: {} }], issues: [] }));
  ui.module.activate(true);
  await waitFor(() => ui.root.querySelector('[data-comparison-highlight]').textContent.includes('完整曲线'));
  await new Promise(resolve => setTimeout(resolve, 300));
  const canvas = ui.root.querySelector('.comparison-focus');
  canvas.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await waitFor(() => ui.root.querySelector('[data-comparison-cursor]').textContent.includes('该时点无行情'));
  canvas.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  await waitFor(() => ui.root.querySelector('[data-comparison-cursor]').textContent.includes('+12.00%'));
});

test('clicking between sampled points selects the stroke but displays the complete-data quote', async t => {
  const ui = isolated(t, 2, options => ({ series: options.body.codes.map(key => ({ key,
    segments: [key === '000001' ? options.body.maxPoints === 0 ? [[0, 0], [1, 8], [2, 12]] : [[0, 0], [2, 12]] : [[0, 0], [1, 0], [2, 0]]],
    count: 3, missing: 0, lastAt: options.body.timeline[2], lastPct: key === '000001' ? 12 : 0, meta: {} })), issues: [] }));
  ui.module.activate(true);
  await waitFor(() => ui.root.dataset.drawn === '2');
  ui.root.querySelector('.comparison-focus').dispatchEvent(new ui.window.MouseEvent('click', { clientX: 575, clientY: 200, bubbles: true }));
  assert.equal(ui.module.getHighlighted(), '000001');
  await waitFor(() => ui.root.querySelector('[data-comparison-cursor]').textContent.includes('+8.00%'));
  assert.equal(ui.root.querySelector('[data-comparison-cursor]').textContent.includes('+6.00%'), false);
});

test('comparison period buttons match the chart and keep the list, highlighter and failed-period restoration', async t => {
  let fail = false;
  const ui = setup(t, req => fail && req.route === '/api/stocks/000001' && new URL(req.url, 'http://localhost').searchParams.get('period') === '15'
    ? new Response(JSON.stringify({ error: '周期行情不可用' }), { status: 500 }) : comparisonFixture(req)), { $, window } = ui;
  canvasStub(window); await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click(); await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  $('.stock-nav[data-key="000002"]').click();
  assert.equal($('[data-comparison-period="30"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('[data-comparison-periods]').children.length, 8);
  for (const period of ['5', '30', '60', '120', 'day', 'week', 'month']) {
    $('[data-comparison-period="' + period + '"]').click();
    await waitFor(() => $('#stock-comparison').getAttribute('aria-busy') === 'false' && $('#fallback-chart-period').value === period
      && $('[data-comparison-period="' + period + '"]').getAttribute('aria-pressed') === 'true');
    assert.equal($('.stock-view').stockData.key, '000001');
    assert.equal($('.stock-nav[data-key="000002"]').getAttribute('aria-current'), 'true');
    assert.equal($('#stock-comparison').hidden, false);
  }
  $('[data-comparison-period="30"]').click();
  await waitFor(() => $('#fallback-chart-period').value === '30' && $('#stock-comparison').getAttribute('aria-busy') === 'false');
  const presets = [...$('[data-comparison-presets]').children].map(button => [Number(button.dataset.comparisonDays), button.textContent, button.title]);
  assert.deepEqual(presets, [...window.document.querySelectorAll('.stock-view .range-preset')].map(button => [Number(button.dataset.days), button.textContent, button.title]));
  fail = true; $('[data-comparison-period="15"]').click();
  await waitFor(() => $('.stock-load-toast').dataset.state === 'error' && $('#stock-comparison').getAttribute('aria-busy') === 'false');
  assert.equal($('[data-comparison-period="30"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('#fallback-chart-period').value, '30');
  fail = false; $('[data-comparison-period="15"]').click();
  await waitFor(() => $('#fallback-chart-period').value === '15' && $('#stock-comparison').getAttribute('aria-busy') === 'false');
  assert.deepEqual(ui.errors, []);
});

test('range presets, navigation and date slider share the chart window and do not refetch anchor prices', async t => {
  const ui = setup(t, comparisonFixture), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  const anchor = $('.stock-view'), reads = () => ui.requests.filter(req => req.route === '/api/stocks/000001').length, before = reads();
  $('[data-view="comparison"]').click(); await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  $('[data-comparison-days="5"]').click();
  await waitFor(() => $('[data-comparison-baseline]').textContent.includes(dates[5]) && $('#stock-comparison').dataset.drawn === '2');
  assert.equal($('[data-comparison-days="5"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('[data-comparison-slider]').max, '5');
  $('[data-comparison-earliest]').click();
  await waitFor(() => $('[data-comparison-baseline]').textContent.includes(dates[0]) && $('#stock-comparison').dataset.drawn === '2');
  assert.equal($('[data-comparison-earliest]').disabled, true);
  $('[data-comparison-forward]').click();
  await waitFor(() => $('[data-comparison-baseline]').textContent.includes(dates[5]) && $('#stock-comparison').dataset.drawn === '2');
  assert.equal($('[data-comparison-forward]').disabled, true);
  $('[data-comparison-slider]').value = '3'; $('[data-comparison-slider]').dispatchEvent(new window.Event('input'));
  await waitFor(() => $('[data-comparison-baseline]').textContent.includes(dates[3]) && $('#stock-comparison').dataset.drawn === '2');
  assert.match($('[data-comparison-dates]').textContent, new RegExp(dates[3] + ' — ' + dates[7]));
  $('[data-comparison-zoom="in"]').click();
  await waitFor(() => $('.stock-view').getDateWindow().count === 3 && $('#stock-comparison').getAttribute('aria-busy') === 'false');
  assert.equal($('[data-comparison-slider]').max, '7');
  assert.equal($('[data-comparison-days="5"]').getAttribute('aria-pressed'), 'false');
  assert.equal(reads(), before);
  $('[data-view="chart"]').click();
  assert.equal($('.stock-view'), anchor); assert.equal($('.date-slider').value, $('[data-comparison-slider]').value);
  assert.equal($('#chart-information .comparison-information'), null); assert.deepEqual(ui.errors, []);
});

test('comparison summary timeline drags and keyboard-pans the shared date window', async t => {
  const ui = setup(t, comparisonFixture), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click(); await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  $('[data-comparison-days="5"]').click(); await waitFor(() => $('[data-comparison-baseline]').textContent.includes(dates[5]));
  $('[data-comparison-earliest]').click(); await waitFor(() => $('[data-comparison-baseline]').textContent.includes(dates[0]));
  const track = $('[data-comparison-time-axis-summary-track]');
  track.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 31, right: 500, bottom: 31 });
  assert.equal(track.getAttribute('aria-disabled'), 'false');
  assert.equal(track.getAttribute('aria-valuenow'), '0');
  pointer(window, track, 'pointerdown', 250, 12);
  pointer(window, track, 'pointermove', 150, 12);
  assert.match($('[data-comparison-time-axis-drag]').textContent, /后移 1 个时点/);
  pointer(window, track, 'pointerup', 150, 12);
  await waitFor(() => $('[data-comparison-baseline]').textContent.includes(dates[1]) && $('#stock-comparison').dataset.drawn === '2');
  assert.equal($('[data-comparison-slider]').value, '1');
  assert.match($('[data-comparison-dates]').textContent, new RegExp(dates[1] + ' — ' + dates[5]));
  track.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  await waitFor(() => $('[data-comparison-baseline]').textContent.includes(dates[2]) && $('#stock-comparison').dataset.drawn === '2');
  assert.match($('[data-comparison-time-axis-drag]').textContent, /拖动平移/);
  assert.equal(window.document.activeElement, track);
  assert.deepEqual(ui.errors, []);
});

test('comparison extended history presets preserve requested size, clamp data and use week/month units', async t => {
  const histories = {
    day: Array.from({ length: 1000 }, (_, i) => new Date(Date.UTC(Number(year), 0, 14 - 999 + i)).toISOString().slice(0, 10)),
    week: Array.from({ length: 10 }, (_, i) => new Date(Date.UTC(Number(year), 0, 9 - (9 - i) * 7)).toISOString().slice(0, 10)),
    month: Array.from({ length: 10 }, (_, i) => new Date(Date.UTC(Number(year), i - 9, 0)).toISOString().slice(0, 10))
  };
  const ui = setup(t, req => {
    if (req.route === '/api/stocks/000001') {
      const period = new URL(req.url, 'http://localhost').searchParams.get('period');
      if (histories[period]) return jsonResponse({ ...stocks[0], bars: histories[period].map(date => [date, '15:00', 10, 11, 9, 10.5, 100]),
        meta: { period, historyDays: 3840 } });
    }
    return comparisonFixture(req);
  }, null, { 'kline30.chart-indicators.v3': JSON.stringify({ ...require('../frontend/chart-indicators.js').defaults(),
    records: { ...require('../frontend/chart-indicators.js').defaults().records, enabled: false } }) });
  canvasStub(ui.window); const $ = ui.$;
  await waitFor(() => $('.chart-svg')); $('[data-view="comparison"]').click();
  for (const [period, unit] of [['day', '天'], ['week', '周'], ['month', '月']]) {
    $('[data-comparison-period="' + period + '"]').click();
    await waitFor(() => $('#stock-comparison').getAttribute('aria-busy') === 'false' && $('#fallback-chart-period').value === period);
    const count = period === 'day' ? 960 : 5, total = histories[period].length;
    $('[data-comparison-days="' + count + '"]').click();
    await waitFor(() => $('.stock-view').getDateWindow().count === count && $('#stock-comparison').dataset.drawn === '2');
    assert.match($('[data-comparison-window]').textContent, new RegExp(count + ' / ' + total + unit));
    $('[data-comparison-days="3840"]').click();
    await waitFor(() => $('.stock-view').getDateWindow().count === total && $('#stock-comparison').dataset.drawn === '2');
    assert.match($('[data-comparison-days="3840"]').title, new RegExp('本地仅有' + total));
    assert.ok($('.stock-view').getDateWindow().start < year + '-01-01');
    assert.equal(JSON.parse(savedPreferences(ui)['kline30.page-preferences.v1']).windows[period], 3840);
  }
  assert.deepEqual(ui.errors, []);
});

function selectedStockFixture(req) {
  if (req.route === '/api/stocks/000002') {
    const period = new URL(req.url, 'http://localhost').searchParams.get('period');
    const slots = ['day', 'week', 'month'].includes(period) ? ['15:00'] : ['10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00'];
    return jsonResponse({ ...stocks[1], bars: dates.flatMap(date => slots.map(time => [date, time, 21, 23, 20, 22, 2100, 12345])), meta: { period } });
  }
  return comparisonFixture(req);
}

for (const target of ['chart', 'trading']) {
  test(`leaving comparison for ${target} loads the selected stock before using its chart or backtest`, async t => {
    let hold = false;
    const held = [], workers = [], ui = setup(t, req => {
      if (hold && req.route === '/api/stocks/000002') return new Promise(resolve => held.push({ req, resolve }));
      return selectedStockFixture(req);
    }), { $, window } = ui; canvasStub(window);
    window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
    await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
    $('[data-view="comparison"]').click(); await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
    $('[data-comparison-period="day"]').click();
    await waitFor(() => $('#fallback-chart-period').value === 'day' && $('#stock-comparison').getAttribute('aria-busy') === 'false');
    $('[data-comparison-days="5"]').click();
    await waitFor(() => $('.stock-view').getDateWindow().count === 5 && $('#stock-comparison').getAttribute('aria-busy') === 'false');
    $(target === 'chart' ? '[data-comparison-legend] [data-comparison-key="000002"]' : '[data-comparison-rows] [data-comparison-key="000002"]').click();
    await waitFor(() => $('[data-comparison-price]').textContent === '22.00');
    assert.equal($('.stock-view').stockData.key, '000001');
    hold = true; $('[data-view="' + target + '"]').click(); await waitFor(() => held.length === 1);
    assert.equal($('#app').getAttribute('aria-busy'), 'true'); assert.equal($('.stock-view').stockData.key, '000001');
    assert.equal(workers.length, 0); assert.equal($('.trading-run').disabled, true);
    assert.equal(held[0].req.signal.aborted, false);
    held[0].resolve(selectedStockFixture(held[0].req));
    await waitFor(() => $('.stock-view').stockData.key === '000002' && $('#app').getAttribute('aria-busy') === 'false');
    assert.equal($('[data-view="' + target + '"]').getAttribute('aria-pressed'), 'true');
    assert.equal($('.stock-name h2').textContent, '股票乙');
    assert.equal($('.stock-nav[data-key="000002"]').getAttribute('aria-current'), 'true');
    assert.equal($('.stock-view').getDateWindow().count, 5);
    assert.equal(new URL(held[0].req.url, 'http://localhost').searchParams.get('period'), 'day');
    assert.equal(new URL(held[0].req.url, 'http://localhost').searchParams.get('adjust'), 'qfq');
    const saved = JSON.parse(savedPreferences(ui)['kline30.page-preferences.v1']);
    assert.equal(saved.stock, '000002'); assert.equal(saved.view, target);
    if (target === 'trading') {
      await waitFor(() => workers[0]?.data);
      assert.equal(workers[0].data.mode, 'batch'); assert.equal(workers[0].data.input.bars[0].c, 22);
      assert.ok(ui.requests.some(req => req.route === '/api/stocks/000002/strategy-context'));
      assert.equal(ui.requests.some(req => req.route === '/api/stocks/000001/strategy-context'), false);
    }
    assert.deepEqual(ui.errors, []);
  });
}

test('failed selected-stock loading preserves the original chart with an explicit error when leaving comparison', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000002'
    ? new Response(JSON.stringify({ error: '所选股票行情不可用' }), { status: 500 }) : comparisonFixture(req)), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click(); await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  $('.stock-nav[data-key="000002"]').click(); $('[data-view="chart"]').click();
  await waitFor(() => $('.stock-load-toast').dataset.state === 'error' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal($('.stock-view').stockData.key, '000001');
  assert.match($('.stock-load-toast').textContent, /股票乙加载失败.*所选股票行情不可用.*已保留股票甲/);
  assert.equal($('[data-view="chart"]').getAttribute('aria-pressed'), 'true'); assert.deepEqual(ui.errors, []);
});

test('late anchor-period data cannot replace the selected stock after leaving comparison during loading', async t => {
  let pending, release;
  const ui = setup(t, req => {
    if (req.route === '/api/stocks/000001' && new URL(req.url, 'http://localhost').searchParams.get('period') === '5') {
      pending = req; return new Promise(resolve => { release = resolve; });
    }
    return selectedStockFixture(req);
  }), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click(); await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  $('[data-comparison-period="5"]').click(); await waitFor(() => pending);
  $('.stock-nav[data-key="000002"]').click(); $('[data-view="chart"]').click();
  await waitFor(() => $('.stock-view').stockData.key === '000002' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal(pending.signal.aborted, true); assert.equal($('#fallback-chart-period').value, '5');
  release(selectedStockFixture(pending)); await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal($('.stock-view').stockData.key, '000002'); assert.match(window.document.title, /股票乙/);
  assert.equal($('.stock-nav[data-key="000002"]').getAttribute('aria-current'), 'true'); assert.deepEqual(ui.errors, []);
});

test('return sort switches window and recent metrics across the full list without changing stock or chart requests', async t => {
  const ui = setup(t, comparisonFixture), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click();
  const keys = () => [...window.document.querySelectorAll('.stock-nav')].map(node => node.dataset.key);
  await waitFor(() => $('#stock-comparison').dataset.drawn === '2' && keys()[0] === '000002');
  $('.stock-nav[data-key="000002"]').click();
  const before = ui.requests.filter(req => req.route === '/api/stock-comparison/query').length;
  $('[data-sort-order="asc"]').click(); assert.deepEqual(keys(), ['000001', '000002']);
  $('[data-sort-mode="recent"]').click(); assert.deepEqual(keys(), ['000002', '000001']);
  $('[data-sort-order="desc"]').click(); assert.deepEqual(keys(), ['000001', '000002']);
  assert.match($('.stock-nav[data-key="000002"] .nav-change').textContent, /-3.00%/);
  assert.equal($('.stock-nav[data-key="000002"] .nav-change').title, '');
  assert.equal($('[data-sort-column="recent20"]').getAttribute('aria-sort'), 'descending');
  assert.equal($('.stock-nav[data-key="000002"]').getAttribute('aria-current'), 'true');
  assert.equal($('.stock-view').stockData.key, '000001');
  assert.equal(ui.requests.filter(req => req.route === '/api/stock-comparison/query').length, before);
  $('[data-comparison-sort-column="recent20"]').click(); assert.deepEqual(keys(), ['000002', '000001']);
  assert.deepEqual(ui.errors, []);
});

test('recent X days are customizable and follow the window end while period-only changes reuse returns', async t => {
  const ui = setup(t, comparisonFixture), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg')); $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  $('#comparison-sort-days').value = '5'; $('#comparison-sort-days').dispatchEvent(new window.Event('change'));
  await waitFor(() => ui.requests.some(req => req.route === '/api/stock-comparison/recent' && req.body.days === 5)
    && $('.stock-nav[data-key="000001"] .nav-change').textContent === '+5.00%');
  const reads = () => ui.requests.filter(req => req.route === '/api/stock-comparison/recent').length, before = reads();
  $('[data-comparison-days="5"]').click(); await waitFor(() => $('.stock-view').getDateWindow().count === 5 && $('#stock-comparison').getAttribute('aria-busy') === 'false');
  $('[data-comparison-earliest]').click(); await waitFor(() => $('.stock-view').getDateWindow().startIndex === 0 && $('#stock-comparison').getAttribute('aria-busy') === 'false');
  await waitFor(() => reads() > before);
  assert.equal(ui.requests.filter(req => req.route === '/api/stock-comparison/recent').at(-1).body.endDate, $('.stock-view').getDateWindow().end);
  const afterWindow = reads();
  $('[data-comparison-period="day"]').click(); await waitFor(() => $('#fallback-chart-period').value === 'day' && $('#stock-comparison').getAttribute('aria-busy') === 'false');
  assert.equal(reads(), afterWindow);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.stock-comparison-sort.v1')), { mode: 'recent', order: 'desc', days: 5 });
  $('#comparison-sort-days').value = '0'; $('#comparison-sort-days').dispatchEvent(new window.Event('change'));
  assert.ok($('#comparison-sort-days').validationMessage); assert.equal(reads(), afterWindow);
  assert.deepEqual(ui.errors, []);
});

test('late recent return requests cannot replace new X days and missing endpoint returns sort last in both directions', async t => {
  const held = [];
  const ui = setup(t, req => {
    if (req.route === '/api/stock-comparison/recent') return new Promise(resolve => held.push({ req, resolve }));
    if (req.route === '/api/stock-comparison/query') {
      const data = comparisonResult(req.body), curve = data.series.find(row => row.key === '000002');
      if (curve) { curve.segments[0].pop(); curve.count--; curve.missing = 1; curve.lastAt = req.body.timeline.at(-2); curve.lastPct = curve.segments[0].at(-1)[1]; }
      return jsonResponse(data);
    }
    return allTimeframesFixture(req);
  }), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg')); $('[data-view="comparison"]').click(); await waitFor(() => held.length === 1 && $('#stock-comparison').dataset.drawn === '2');
  assert.equal($('.stock-nav[data-key="000002"] .nav-change').textContent, '—');
  $('[data-sort-order="asc"]').click(); assert.equal($('.stock-nav').dataset.key, '000001');
  $('#comparison-sort-days').value = '5'; $('#comparison-sort-days').dispatchEvent(new window.Event('change'));
  await waitFor(() => held.length === 2); assert.equal(held[0].req.signal.aborted, true);
  const result = (days, value) => { const data = comparisonRecentResult({ days, adjust: 'qfq', codes: ['000001', '000002'], includeRanges: true, includeFuture: true });
    data.rows[0].returnPct = value; data.rows[1].returnPct = null; data.rows[1].reason = '缺少末点行情'; return data; };
  held[1].resolve(jsonResponse(result(5, -9))); await waitFor(() => $('.stock-nav[data-key="000001"] .nav-change').textContent === '-9.00%');
  assert.equal($('.stock-nav').dataset.key, '000001');
  $('[data-sort-order="desc"]').click(); assert.equal($('.stock-nav').dataset.key, '000001');
  held[0].resolve(jsonResponse(result(20, 99))); await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal($('.stock-nav[data-key="000001"] .nav-change').textContent, '-9.00%');
  $('[data-view="chart"]').click(); assert.equal($('#comparison-sort').hidden, true); assert.match($('.list-caption').textContent, /年内涨跌/);
  assert.deepEqual(ui.errors, []);
});

test('window ranking includes stocks beyond the displayed page without changing the selected stock', async t => {
  const ui = isolated(t, 80, options => ({ series: options.body.codes.map(key => ({ key,
    segments: [[[0, 0], [1, Number(key)], [2, Number(key)]]], count: 3, missing: 0, lastAt: options.body.timeline[2], lastPct: Number(key), meta: {} })), issues: [] }));
  ui.module.activate(true); await waitFor(() => ui.root.dataset.drawn === '80');
  assert.equal(ui.root.querySelector('[data-comparison-rows] [data-comparison-key]').dataset.comparisonKey, '000079');
  assert.equal(ui.root.querySelector('[data-comparison-page]').textContent, '1 / 2 · 80只');
  ui.root.querySelector('[data-comparison-next]').click();
  assert.equal(ui.root.querySelector('[data-comparison-rows] [data-comparison-key]').dataset.comparisonKey, '000019');
  assert.equal(ui.module.getHighlighted(), '000000');
  assert.equal(new Set(ui.requests.filter(req => req.body.maxPoints === 800).flatMap(req => req.body.codes)).size, 80);
});

test('recent sorting rejects batches with changed common dates instead of mixing their returns', async t => {
  let reads = 0;
  const ui = isolated(t, 16, options => {
    if (!options.body.days) return comparisonResult(options.body);
    const data = comparisonRecentResult({ ...options.body, endDate: dates[++reads === 1 ? 2 : 3] });
    data.rows.forEach(row => { row.returnPct = reads * 10; }); return data;
  }, { enableSort: true, getChartWindow: () => ({ stockKey: '000000', end: dates[4] }), getControls: () => ({ adjust: 'none' }) });
  ui.module.activate(true); ui.sortRoot.querySelector('button').click();
  await waitFor(() => reads === 2 && ui.module.getRanking('000008').reason.includes('日期范围已变化'));
  assert.equal(ui.module.getRanking('000000').value, 10);
  assert.equal(ui.module.getRanking('000008').value, null);
  assert.match(ui.module.getRanking('000008').reason, /请刷新排序/);
  assert.equal(ui.module.sortStocks([{ key: '000008' }, { key: '000000' }])[0].key, '000000');
});

test('comparison header and chart information follow selected stock prices across period switches', async t => {
  const ui = setup(t, selectedStockFixture), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  const anchor = $('.stock-view'); $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => ui.requests.some(req => req.route === '/api/stocks/000002'));
  $('[data-comparison-information]').click();
  await waitFor(() => $('[data-comparison-info-ohlc]').textContent === '21.00 / 23.00 / 20.00 / 22.00');
  assert.match($('[data-comparison-info-title]').textContent, /股票乙 000002.SZ/);
  assert.equal($('[data-comparison-info-volume]').textContent, '2,100');
  assert.equal($('[data-comparison-info-amount]').textContent, '12,345');
  assert.equal($('[data-comparison-info-change]').textContent, '+4.76%');
  assert.equal($('[data-comparison-name]').textContent, '股票乙');
  assert.equal($('[data-comparison-price]').textContent, '22.00');
  assert.equal($('.view-switch').parentElement.id, 'workbench-navigation');
  assert.equal($('#chart-information').hidden, false); assert.equal($('#tool-tab-information').disabled, false);
  assert.equal($('.stock-view'), anchor); assert.equal($('.stock-view').stockData.key, '000001');
  $('[data-comparison-period="day"]').click();
  await waitFor(() => $('[data-comparison-info-period]').textContent === '日线' && $('[data-comparison-info-ohlc]').textContent.includes('22.00')
    && $('#stock-comparison').getAttribute('aria-busy') === 'false');
  assert.match($('[data-comparison-info-title]').textContent, /股票乙/);
  assert.ok(ui.requests.some(req => req.route === '/api/stocks/000002' && new URL(req.url, 'http://localhost').searchParams.get('period') === 'day'));
  assert.equal($('.stock-view').stockData.key, '000001');
  $('[data-view="chart"]').click();
  await waitFor(() => $('.stock-view').stockData.key === '000002' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal($('#chart-information .comparison-information'), null);
  assert.match($('#chart-information h3').textContent, /股票乙/);
  assert.deepEqual(ui.errors, []);
});

test('selected information ignores late stock requests and never substitutes the anchor on failures', async t => {
  let pending, release, fail = false;
  const ui = setup(t, req => {
    if (req.route === '/api/stocks/000002') {
      if (fail) return new Response(JSON.stringify({ error: '所选股票复权因子缺失' }), { status: 500 });
      pending = req; return new Promise(resolve => { release = resolve; });
    }
    return comparisonFixture(req);
  }), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg')); $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  $('.stock-nav[data-key="000002"]').click(); $('[data-comparison-information]').click();
  await waitFor(() => pending);
  $('.stock-nav[data-key="000001"]').click();
  await waitFor(() => $('[data-comparison-info-title]').textContent.includes('股票甲') && !$('[data-comparison-info-ohlc]').textContent.includes('加载'));
  assert.equal(pending.signal.aborted, true);
  release(selectedStockFixture(pending));
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.match($('[data-comparison-info-title]').textContent, /股票甲/);
  assert.equal($('[data-comparison-info-ohlc]').textContent.includes('22.00'), false);
  fail = true; $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('[data-comparison-info-status]').textContent.includes('所选股票复权因子缺失'));
  assert.match($('[data-comparison-info-title]').textContent, /股票乙/);
  assert.equal($('[data-comparison-info-ohlc]').textContent, '—');
  assert.equal($('#stock-comparison').hidden, false); assert.deepEqual(ui.errors, []);
});

test('pinned comparison information reports missing bars and restores the latest reading on Escape', async t => {
  const ui = setup(t, req => {
    if (req.route === '/api/stocks/000002') return selectedStockFixture(req).json().then(data => jsonResponse({ ...data,
      bars: data.bars.filter(bar => bar[0] + ' ' + bar[1] !== dates[0] + ' 10:30').map(bar => bar[0] === dates[0] ? bar.slice(0, 7) : bar) }));
    if (req.route === '/api/stock-comparison/query') {
      const data = comparisonResult(req.body), row = data.series.find(row => row.key === '000002');
      if (row) { row.segments = [[[0, 0]], row.segments[0].slice(2)]; row.count--; row.missing = 1; }
      return jsonResponse(data);
    }
    return comparisonFixture(req);
  }), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg')); $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  $('.stock-nav[data-key="000002"]').click(); $('[data-comparison-information]').click();
  await waitFor(() => $('[data-comparison-info-ohlc]').textContent.includes('22.00') && $('[data-comparison-highlight]').textContent.includes('完整曲线'));
  const canvas = $('.comparison-focus');
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await waitFor(() => $('[data-comparison-info-value]').textContent === '该时点无行情');
  assert.equal($('[data-comparison-info-ohlc]').textContent, '该时点无行情');
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  await waitFor(() => $('[data-comparison-info-value]').textContent === '0.00%');
  assert.equal($('[data-comparison-info-amount]').textContent, '成交额缺失');
  assert.match($('[data-comparison-info-at]').textContent, /已固定/);
  pointer(window, canvas, 'pointerleave', 500);
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal($('[data-comparison-info-value]').textContent, '0.00%');
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await waitFor(() => !$('[data-comparison-info-at]').textContent.includes('已固定'));
  assert.match($('[data-comparison-info-at]').textContent, new RegExp(dates.at(-1)));
  assert.deepEqual(ui.errors, []);
});

test('comparison refresh button, header refresh and R reload the reference before requesting the new timeline', async t => {
  let additions = 0, held;
  const ui = setup(t, req => {
    if (req.route === '/api/stock-comparison/query') return jsonResponse(comparisonResult(req.body));
    const response = allTimeframesFixture(req);
    if (!response) return;
    const result = response.json().then(data => jsonResponse({ ...data, bars: [...data.bars,
      ...Array.from({ length: additions }, (_, i) => [`${year}-01-${15 + i}`, '15:00', 20, 23, 19, 22, 100, 1000])] }));
    if (req.route === '/api/stocks/000001' && new URL(req.url, 'http://localhost').searchParams.get('refresh') === '1') {
      return new Promise(resolve => { held = { req, resolve: () => resolve(result) }; });
    }
    return result;
  }, null), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('[data-comparison-name]').textContent === '股票乙' && $('[data-comparison-price]').textContent !== '—');
  const triggers = [() => $('[data-comparison-refresh]').click(), () => $('#refresh-stock').click(),
    () => $('.comparison-focus').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'r', altKey: true, bubbles: true }))];
  for (const trigger of triggers) {
    const previous = $('.stock-view'), before = ui.requests.length;
    additions++; held = null; trigger();
    await waitFor(() => held);
    assert.equal($('#app').getAttribute('aria-busy'), 'true');
    assert.equal(ui.requests.slice(before).some(req => req.route === '/api/stock-comparison/query' && req.body.refresh), false);
    held.resolve();
    const at = `${year}-01-${14 + additions} 15:00`;
    await waitFor(() => ui.requests.slice(before).some(req => req.route === '/api/stock-comparison/query' && req.body.refresh && req.body.maxPoints === 800 && req.body.timeline.at(-1) === at)
      && $('#stock-comparison').getAttribute('aria-busy') === 'false' && $('[data-comparison-info-at]').textContent === at);
    assert.notEqual($('.stock-view'), previous);
    assert.equal($('.stock-view').stockData.key, '000001');
    assert.equal($('.stock-view').stockData.bars.at(-1).date, at.slice(0, 10));
    assert.equal($('[data-comparison-name]').textContent, '股票乙');
    assert.equal($('#stock-comparison').hidden, false);
    assert.equal($('#app').hidden, true);
    assert.equal(ui.requests.slice(before).filter(req => req.route === '/api/stock-comparison/query' && req.body.refresh && req.body.maxPoints === 800).length, 1);
  }
  assert.deepEqual(ui.errors, []);
});

test('comparison refresh recovers an initially empty reference after local bars become available', async t => {
  let available = false;
  const ui = setup(t, req => {
    if (req.route === '/api/stock-comparison/query') return jsonResponse(comparisonResult(req.body));
    const response = allTimeframesFixture(req);
    if (req.route !== '/api/stocks/000001') return response;
    return response.json().then(data => jsonResponse({ ...data, bars: available ? data.bars : [] }));
  }, null), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.stock-view') && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal($('.stock-view').stockData.bars.length, 0);
  $('[data-view="comparison"]').click();
  assert.match($('[data-comparison-status]').textContent, /没有可见的已收盘K线/);
  available = true; $('[data-comparison-refresh]').click();
  await waitFor(() => $('#stock-comparison').dataset.drawn === '2' && $('#app').getAttribute('aria-busy') === 'false');
  assert.ok($('.stock-view').stockData.bars.length);
  assert.ok(ui.requests.some(req => req.route === '/api/stocks/000001' && new URL(req.url, 'http://localhost').searchParams.get('refresh') === '1'));
  assert.ok(ui.requests.some(req => req.route === '/api/stock-comparison/query' && req.body.refresh && req.body.timeline.length));
  assert.deepEqual(ui.errors, []);
});

test('comparison refresh ignores superseded reference reloads and stops when the view is deactivated', async t => {
  const held = [];
  const ui = isolated(t, 2, null, { onRefreshReference: () => new Promise(resolve => held.push(resolve)) });
  ui.module.activate(true);
  await waitFor(() => ui.root.dataset.processed === '2');
  const before = ui.requests.length;
  const older = ui.module.refresh(), newer = ui.module.refresh();
  ui.context.timeline = dates.slice(0, 4).map(date => date + ' 15:00');
  held[1](true); await newer;
  held[0](true); await older;
  assert.equal(ui.requests.slice(before).filter(req => req.body.refresh && req.body.maxPoints === 800).length, 1);
  assert.equal(ui.requests.slice(before).find(req => req.body.refresh).body.timeline.length, 4);
  const pausedBefore = ui.requests.length, paused = ui.module.refresh();
  ui.module.activate(false); held[2](true); await paused;
  assert.equal(ui.requests.length, pausedBefore);
});

for (const period of ['week', 'month']) test(`${period} comparison information aggregates daily bars at shared endpoints and rebuilds cached snapshots when the window changes`, async t => {
  const days = period === 'week' ? ['2026-01-05', '2026-01-08', '2026-01-09', '2026-01-12', '2026-01-15', '2026-01-16']
    : ['2026-01-02', '2026-01-29', '2026-01-30', '2026-02-02', '2026-02-26', '2026-02-27'];
  const prices = [[10, 14, 9, 12, 100, 1000], [12, 16, 11, 15, 200, 2000], [15, 90, 1, 80, 900, 9000],
    [20, 24, 18, 22, 300, 3000], [22, 28, 20, 25, 400, 4000], [25, 200, 1, 100, 1000, 10000]];
  const dailyBars = days.map((date, i) => ({ date, time: '15:00', o: prices[i][0], h: prices[i][1], l: prices[i][2], c: prices[i][3], v: prices[i][4], amount: prices[i][5] }));
  const data = { key: '000000', meta: { period }, dailyBars, bars: [
    { date: days[2], time: '15:00', o: 10, h: 90, l: 1, c: 80, v: 1200, amount: 12000 },
    { date: days[5], time: '15:00', o: 20, h: 200, l: 1, c: 100, v: 1700, amount: 17000 }] };
  const original = structuredClone(data);
  let reads = 0;
  const ui = isolated(t, 1, null, { informationRoot: true, getStockInformation: async () => { reads++; return data; } });
  ui.context.period = period; ui.context.timeline = [days[1], days[4]].map(date => date + ' 15:00');
  ui.module.activate(true);
  const info = key => ui.informationRoot.querySelector(`[data-comparison-info-${key}]`).textContent;
  await waitFor(() => info('ohlc') === '20.00 / 28.00 / 18.00 / 25.00' && ui.root.dataset.processed === '1');
  assert.equal(info('volume'), '700'); assert.equal(info('amount'), '7,000');
  assert.equal(ui.root.querySelector('[data-comparison-price]').textContent, '100.00');
  const canvas = ui.root.querySelector('.comparison-focus');
  canvas.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  await waitFor(() => info('at').includes(days[1]));
  assert.equal(info('ohlc'), '10.00 / 16.00 / 9.00 / 15.00');
  assert.equal(info('volume'), '300'); assert.equal(info('amount'), '3,000'); assert.equal(info('change'), '+50.00%');
  assert.deepEqual(data, original, 'snapshot aggregation must not change cached source candles');
  ui.context.timeline = [days[2], days[4]].map(date => date + ' 15:00'); ui.module.contextChanged();
  await waitFor(() => ui.root.getAttribute('aria-busy') === 'false' && info('at').includes(days[4]));
  canvas.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  await waitFor(() => info('at').includes(days[2]));
  assert.equal(info('ohlc'), '10.00 / 90.00 / 1.00 / 80.00');
  assert.equal(info('volume'), '1,200'); assert.equal(info('amount'), '12,000');
  assert.equal(reads, 1, 'the full daily source can be cached while endpoint snapshots are rebuilt');
});

test('period information keeps genuinely missing reference dates and incomplete amounts unknown', async t => {
  const dailyBars = [
    { date: '2026-01-05', time: '15:00', o: 10, h: 14, l: 9, c: 12, v: 100, amount: null },
    { date: '2026-01-08', time: '15:00', o: 12, h: 16, l: 11, c: 15, v: 200, amount: 2000 },
    { date: '2026-01-12', time: '15:00', o: 20, h: 24, l: 18, c: 22, v: 300, amount: 3000 },
    { date: '2026-01-16', time: '15:00', o: 25, h: 200, l: 1, c: 100, v: 1000, amount: 10000 }];
  const ui = isolated(t, 1, options => {
    const result = comparisonResult(options.body);
    Object.assign(result.series[0], { segments: [[[0, 0]]], count: 1, missing: 1, lastAt: options.body.timeline[0], lastPct: 0 });
    return result;
  }, { informationRoot: true, getStockInformation: async () => ({ key: '000000', meta: { period: 'week' }, dailyBars, bars: [dailyBars[1], dailyBars[3]] }) });
  ui.context.period = 'week'; ui.context.timeline = ['2026-01-08 15:00', '2026-01-15 15:00']; ui.module.activate(true);
  const info = key => ui.informationRoot.querySelector(`[data-comparison-info-${key}]`).textContent;
  await waitFor(() => info('ohlc') === '10.00 / 16.00 / 9.00 / 15.00' && ui.root.dataset.processed === '1');
  assert.equal(info('amount'), '成交额缺失');
  ui.root.querySelector('.comparison-focus').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  await waitFor(() => info('at').includes('2026-01-15'));
  for (const field of ['ohlc', 'change', 'volume', 'amount']) assert.equal(info(field), '该时点无行情');
});

test('fixed baseline date rebases inside or outside the window and does not fall back when unresolved', async t => {
  const days = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09'];
  const full = days.flatMap(day => [day + ' 10:00', day + ' 15:00']);
  let range = { startIndex: 0, count: 2, total: days.length };
  const ui = isolated(t, 1, options => comparisonResult(options.body), {
    initialBaselineDate: '2026-01-08', getChartWindow: () => range,
    onChartWindowChange: start => { range = { ...range, startIndex: start }; ui.context.timeline = full.filter(at => days.slice(start, start + range.count).includes(at.slice(0, 10))); }
  });
  ui.context.period = 'day'; ui.context.dates = days; ui.context.fullTimeline = days.map(day => day + ' 15:00');
  ui.context.timeline = days.slice(0, 2).map(day => day + ' 15:00');
  ui.module.activate(true);
  await waitFor(() => ui.root.dataset.drawn === '1');
  assert.equal(ui.requests.at(-1).body.baselineAt, '2026-01-08 15:00');
  assert.equal(ui.root.querySelector('[data-comparison-baseline-line]'), null);
  assert.match(ui.root.querySelector('[data-comparison-baseline]').textContent, /当前窗口外/);
  ui.root.querySelector('[data-comparison-baseline-locate]').click();
  await waitFor(() => ui.requests.at(-1).body.timeline.includes('2026-01-08 15:00') && ui.root.dataset.drawn === '1');
  assert.equal(ui.requests.at(-1).body.baselineAt, '2026-01-08 15:00');
  const line = ui.root.querySelector('[data-comparison-baseline-line]');
  assert.equal(line.dataset.baselineAt, '2026-01-08 15:00');
  assert.equal(line.getAttribute('stroke-dasharray'), null);
  const anchorIndex = ui.context.timeline.indexOf('2026-01-08 15:00');
  const start = (0 - anchorIndex) / 10, end = (ui.context.timeline.length - 1 - anchorIndex) / 10;
  assert.ok(Math.abs(ui.module.getRanking('000000').value - ((end / 100 + 1) / (start / 100 + 1) - 1) * 100) < 1e-9);
  assert.notEqual(ui.module.getRanking('000000').value, end);
  ui.context.period = '30'; ui.context.fullTimeline = full; ui.context.timeline = full.slice(0, 4); ui.module.contextChanged();
  await waitFor(() => ui.requests.at(-1).body.baselineAt === '2026-01-08 15:00' && ui.requests.at(-1).body.period === '30');
  ui.context.period = 'week'; ui.context.periodStarts = { '2026-01-09': '2026-01-05' };
  ui.context.fullTimeline = ['2026-01-09 15:00']; ui.context.timeline = ['2026-01-09 15:00']; ui.module.contextChanged();
  await waitFor(() => ui.requests.at(-1).body.baselineAt === '2026-01-09 15:00');
  const before = ui.requests.length;
  ui.root.querySelector('[data-comparison-baseline-date]').value = '2020-01-02';
  ui.root.querySelector('[data-comparison-baseline-date]').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await waitFor(() => ui.root.querySelector('[data-comparison-baseline]').textContent.includes('未按窗口起点代替'));
  assert.equal(ui.requests.length, before);
  assert.equal(ui.root.dataset.baseline, '');
  ui.root.querySelector('[data-comparison-baseline-clear]').click();
  await waitFor(() => ui.root.dataset.drawn === '1' && !Object.hasOwn(ui.requests.at(-1).body, 'baselineAt'));
});

test('dragging the zero-axis line chooses that candle date and keeps a solid line', async t => {
  const days = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09'];
  const ui = isolated(t, 1, options => comparisonResult(options.body), { initialBaselineDate: '2026-01-08' });
  ui.context.period = 'day'; ui.context.dates = days; ui.context.fullTimeline = days.map(day => day + ' 15:00');
  ui.context.timeline = days.map(day => day + ' 15:00');
  ui.module.activate(true);
  await waitFor(() => ui.root.querySelector('[data-comparison-baseline-line]')?.dataset.baselineAt === '2026-01-08 15:00');
  const line = ui.root.querySelector('[data-comparison-baseline-line]');
  const originX = Number(line.getAttribute('x1')), canvas = ui.root.querySelector('.comparison-focus');
  const targetX = originX > 550 ? 90 : 1000;
  pointer(ui.window, canvas, 'pointerdown', originX, 80);
  pointer(ui.window, canvas, 'pointermove', targetX, 80);
  pointer(ui.window, canvas, 'pointerup', targetX, 80);
  await waitFor(() => ui.root.querySelector('[data-comparison-baseline-date]').value !== '2026-01-08');
  const chosen = ui.root.querySelector('[data-comparison-baseline-date]').value;
  assert.ok(days.includes(chosen));
  await waitFor(() => ui.root.querySelector('[data-comparison-baseline-line]')?.dataset.baselineAt === chosen + ' 15:00');
  assert.equal(ui.root.querySelector('[data-comparison-baseline-line]').getAttribute('stroke-dasharray'), null);
});

test('selected stock uses the shared interval API for all thirteen zero-axis positions', async t => {
  const ui = isolated(t, 1, options => options.body.timeline ? comparisonResult(options.body) : baselineResult(options.body), {
    initialBaselineDate: dates[1], informationRoot: true
  });
  ui.module.activate(true);
  const span = ui.root.querySelector('[data-comparison-baseline-span]');
  await waitFor(() => span.querySelector('[data-baseline-offset="0"]')?.textContent.includes('0.00%'));
  assert.equal(span.hidden, false);
  assert.match(span.textContent, /股票0/);
  assert.match(span.textContent, new RegExp('0轴前后区间涨跌幅 · 实际统计日期 ' + dates[1]));
  assert.equal(span.querySelectorAll('[data-baseline-offset]').length, 13);
  assert.equal(span.querySelector('[data-baseline-offset="-20"]').textContent, '前20日 +20.00%');
  assert.equal(span.querySelector('[data-baseline-offset="20"]').textContent, '后20日 +25.00%');
  await waitFor(() => span.getAttribute('aria-busy') === 'false');
  assert.equal(span.querySelector('[data-baseline-offset="-30"]').textContent, '前30日 +20.00%');
  assert.equal(span.querySelector('[data-baseline-offset="40"]').textContent, '后40日 +25.00%');
  assert.match(span.querySelector('[data-baseline-offset="-20"]').title, /→.*区间收益 \+20.00%/);
  ui.root.querySelector('[data-comparison-baseline-clear]').click();
  await waitFor(() => span.hidden);
});

test('chosen zero-axis date is restored from preferences and research schemes', async t => {
  const ui = setup(t, comparisonFixture), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.participating === '2');
  $('[data-comparison-period="day"]').click();
  await waitFor(() => ui.requests.some(req => req.route === '/api/stock-comparison/query' && req.body.period === 'day' && req.body.maxPoints === 800)
    && $('#stock-comparison').getAttribute('aria-busy') === 'false');
  const timeline = ui.requests.filter(req => req.route === '/api/stock-comparison/query' && req.body.period === 'day' && req.body.maxPoints === 800).at(-1).body.timeline;
  const date = timeline[Math.floor((timeline.length - 1) / 2)].slice(0, 10);
  const input = $('[data-comparison-baseline-date]');
  input.value = date; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => ui.requests.some(req => req.body.baselineAt === date + ' 15:00') && $('[data-comparison-baseline-line]')?.dataset.baselineAt === date + ' 15:00');
  assert.equal($('[data-comparison-baseline-line]').getAttribute('stroke-dasharray'), null);
  $('[data-view="chart"]').click();
  await waitFor(() => $('[data-comparison-baseline]')?.dataset.comparisonBaseline.startsWith(date));
  assert.equal($('[data-comparison-baseline]').getAttribute('stroke-dasharray'), null);
  assert.equal($('[data-comparison-baseline]').getAttribute('y1'), '24');
  assert.equal(Number($('[data-comparison-baseline]').getAttribute('y2')), 24 + Number($('.chart-svg').dataset.priceHeight));
  const span = $('[data-chart-baseline-span]');
  assert.equal(span.hidden, false);
  assert.match(span.textContent, /股票甲/);
  await waitFor(() => span.querySelector('[data-baseline-offset="0"]')?.textContent.includes('0.00%'));
  $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').getAttribute('aria-busy') === 'false' && $('[data-comparison-baseline-date]').value === date);
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1')).comparisonBaselineDate === date);
  const restored = setup(t, comparisonFixture, null, savedPreferences(ui)); canvasStub(restored.window);
  await waitFor(() => restored.$('[data-comparison-baseline-date]').value === date && restored.$('#stock-comparison').dataset.baseline === date + ' 15:00');
  restored.$('.scheme-name').value = '固定0轴'; restored.$('.scheme-save').click();
  await waitFor(() => restored.$('.scheme-list option[value]'));
  assert.equal(JSON.parse(restored.window.localStorage.getItem('kline30.research-schemes.v1'))[0].settings.comparisonBaselineDate, date);
  restored.$('[data-comparison-baseline-clear]').click();
  await waitFor(() => restored.$('#stock-comparison').dataset.baseline === '' && restored.$('#stock-comparison').getAttribute('aria-busy') === 'false');
  restored.$('.scheme-restore').click();
  await waitFor(() => restored.$('.scheme-status').textContent.includes('已恢复') && restored.$('[data-comparison-baseline-date]').value === date
    && restored.$('#stock-comparison').dataset.baseline === date + ' 15:00');
  assert.deepEqual(restored.errors, []);
});
