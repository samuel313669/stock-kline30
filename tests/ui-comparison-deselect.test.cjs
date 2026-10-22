const test = require('node:test');
const assert = require('node:assert/strict');
const { fs, path, JSDOM, project, setup, waitFor, allTimeframesFixture, comparisonRecentResult, jsonResponse, dates, year, savedPreferences } = require('./ui-fixture.cjs');
const { baselineResult } = require('./baseline-stats-fixture.cjs');

function canvas(window) {
  window.HTMLCanvasElement.prototype.getContext = () => Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
}
function curves(body) {
  const baselineAt = body.baselineAt || body.timeline[0], origin = Math.max(0, body.timeline.indexOf(baselineAt));
  return { baselineAt, series: body.codes.map(key => ({ key,
    segments: [body.timeline.map((_, i) => [i, i - origin])], count: body.timeline.length, missing: 0,
    lastAt: body.timeline.at(-1), lastPct: body.timeline.length - 1 - origin, meta: {} })), issues: [] };
}
function fixture(req) {
  if (req.route === '/api/stock-comparison/query') return jsonResponse(curves(req.body));
  return allTimeframesFixture(req);
}
async function open(ui) {
  canvas(ui.window);
  await waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false');
  if (ui.window.document.body.dataset.workspaceView !== 'comparison') ui.$('[data-view="comparison"]').click();
  await waitFor(() => ui.$('#stock-comparison').dataset.drawn === '2');
}

test('cancel selection clears the current stock, returns statistics to summary and persists until another stock is selected', async t => {
  const ui = setup(t, fixture, null, { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, period: 'day', view: 'chart', adjustment: 'none' }) });
  await open(ui);
  const { $, window } = ui, root = $('#stock-comparison');
  const date = $('[data-comparison-baseline-date]'); date.value = dates[2]; date.dispatchEvent(new window.Event('change'));
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('[data-comparison-name]').textContent === '股票乙' && $('[data-comparison-price]').textContent !== '—'
    && $('#chart-information .baseline-stats-target')?.textContent.includes('股票乙'));
  const baseline = root.dataset.baseline, overview = () => ui.requests.filter(req => req.route === '/api/stock-comparison/query' && req.body.maxPoints === 800).length;
  const count = overview(), clear = $('.comparison-heading .stock-name [data-comparison-clear-selection]');
  assert.ok(clear);
  assert.equal(clear.textContent, '× 取消选中');
  assert.equal(clear.disabled, false); clear.click();
  assert.equal(clear.disabled, true);
  assert.ok(Array.from(root.querySelectorAll('[data-comparison-clear-selection]')).every(button => button.disabled));
  assert.equal($('[data-comparison-name]').textContent, '股票对比');
  assert.equal($('[data-comparison-code]').textContent, '');
  assert.equal($('[data-comparison-price]').textContent, '—');
  assert.equal($('[data-comparison-baseline-span]').hidden, true);
  assert.equal($('[data-comparison-info-ohlc]').textContent, '—');
  assert.match($('#chart-information .baseline-stats-target').textContent, /列表汇总/);
  assert.equal(root.querySelector('.comparison-selected'), null);
  assert.equal(root.querySelector('[data-comparison-key][aria-pressed="true"]'), null);
  assert.equal($('.stock-nav[aria-current="true"]'), null);
  assert.equal(root.dataset.baseline, baseline); assert.equal(overview(), count);
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1')).comparisonSelectionCleared === true);
  const prefs = savedPreferences(ui);
  assert.equal(JSON.parse(prefs['kline30.page-preferences.v1']).comparisonStock, null);
  $('[data-view="chart"]').click(); $('[data-view="comparison"]').click();
  await waitFor(() => root.dataset.drawn === '2' && root.getAttribute('aria-busy') === 'false');
  assert.equal(clear.disabled, true); assert.equal($('[data-comparison-name]').textContent, '股票对比');
  const restored = setup(t, fixture, null, prefs); await open(restored);
  assert.equal(restored.$('[data-comparison-clear-selection]').disabled, true);
  assert.equal(restored.$('[data-comparison-name]').textContent, '股票对比');
  assert.equal(restored.$('.stock-nav[aria-current="true"]'), null);
  $('.scheme-name').value = '未选中对象'; $('.scheme-save').click();
  await waitFor(() => $('.scheme-list option[value]'));
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0].settings.comparisonSelectionCleared, true);
  $('.stock-nav[data-key="000001"]').click();
  await waitFor(() => !clear.disabled);
  $('.scheme-restore').click();
  await waitFor(() => clear.disabled && $('[data-comparison-name]').textContent === '股票对比'
    && JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1')).comparisonSelectionCleared === true);
  $('.stock-nav[data-key="000001"]').click();
  await waitFor(() => $('[data-comparison-name]').textContent === '股票甲' && !clear.disabled);
  assert.equal(root.querySelector('[data-comparison-key="000001"]').getAttribute('aria-pressed'), 'true');
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1')).comparisonSelectionCleared === false);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('header and fullscreen cancel buttons stay synchronized and both cancel the selected object', async t => {
  const ui = isolated(t, options => curves(options.body)); ui.module.activate(true);
  await waitFor(() => ui.root.dataset.drawn === '2');
  const header = ui.root.querySelector('.comparison-heading [data-comparison-clear-selection]');
  const panel = ui.root.querySelector('.comparison-panel');
  const toolbar = panel.querySelector('[data-comparison-clear-selection]');
  assert.equal(header.disabled, false); assert.equal(toolbar.disabled, false);
  header.click();
  assert.equal(ui.module.getHighlighted(), null);
  assert.equal(header.disabled, true); assert.equal(toolbar.disabled, true);
  ui.module.highlight('index-sh-000001');
  assert.equal(header.disabled, false); assert.equal(toolbar.disabled, false);
  Object.defineProperty(ui.window.document, 'fullscreenElement', { configurable: true, value: panel });
  ui.window.document.dispatchEvent(new ui.window.Event('fullscreenchange'));
  toolbar.click();
  assert.equal(ui.module.getHighlighted(), null);
  assert.equal(header.disabled, true); assert.equal(toolbar.disabled, true);
  assert.equal(ui.root.querySelector('[data-comparison-baseline-span]').hidden, true);
});

function isolated(t, respond) {
  const { window } = new JSDOM('<main></main><aside></aside>', { runScripts: 'outside-only', pretendToBeVisual: true, url: 'http://localhost/' });
  canvas(window); window.ResizeObserver = class { observe() {} disconnect() {} };
  window.Element.prototype.getBoundingClientRect = () => ({ width: 1100, height: 420, left: 0, top: 0 });
  for (const file of ['comparison-baseline-stats.js', 'comparison-stats.js', 'stock-comparison.js']) window.eval(fs.readFileSync(path.join(project, file), 'utf8'));
  const stocks = [{ key: '000001', name: '股票甲', code: '000001.SZ' }, { key: 'index-sh-000001', name: '上证指数', code: '000001.SH' }];
  const context = { stockKey: '000001', stockName: '股票甲', period: 'day', adjust: 'none', timeline: dates.slice(0, 3).map(date => date + ' 15:00') };
  const root = window.document.querySelector('main'), information = window.document.querySelector('aside');
  const pending = [], reads = [], highlights = [];
  const module = window.createStockComparison({ root, informationRoot: information, initialKey: '000001', initialBaselineDate: dates[1],
    initialComparisonStats: { ...window.ComparisonStats.defaults(), enabled: false },
    getContext: () => context, getScope: () => ({ stocks, label: '混合列表' }), onHighlight: key => highlights.push(key),
    request: async (route, options) => {
      if (route.endsWith('/baseline-stats')) return baselineResult(options.body);
      if (route.endsWith('/recent')) return comparisonRecentResult(options.body);
      if (respond) return respond(options, pending);
      if (options.body.maxPoints === 0) return new Promise(resolve => pending.push({ options, resolve }));
      return curves(options.body);
    }, getStockInformation: (key, captured, options) => new Promise(resolve => reads.push({ key, captured, options, resolve })) });
  t.after(() => { module.dispose(); window.close(); });
  return { window, module, root, context, information, pending, reads, highlights };
}

test('cancel selection aborts exact-price and information requests and ignores replies after selecting the same stock again', async t => {
  const ui = isolated(t); ui.module.activate(true);
  await waitFor(() => ui.pending.length === 1 && ui.reads.length === 1);
  ui.root.querySelector('[data-comparison-clear-selection]').click();
  assert.equal(ui.module.getHighlighted(), null); assert.equal(ui.module.isSelectionCleared(), true);
  assert.equal(ui.pending[0].options.signal.aborted, true);
  assert.equal(ui.reads[0].options.signal.aborted, true);
  assert.equal(ui.information.querySelector('[data-comparison-info-ohlc]').textContent, '—');
  ui.module.highlight('000001');
  await waitFor(() => ui.pending.length === 2 && ui.reads.length === 2);
  const data = price => ({ key: '000001', meta: { period: 'day' }, bars: ui.context.timeline.map(at => ({ date: at.slice(0, 10), time: at.slice(11), o: price, h: price, l: price, c: price, v: 1 })) });
  ui.pending[1].resolve(curves(ui.pending[1].options.body)); ui.reads[1].resolve(data(22));
  await waitFor(() => ui.root.querySelector('[data-comparison-price]').textContent === '22.00');
  ui.pending[0].resolve(curves(ui.pending[0].options.body)); ui.reads[0].resolve(data(99));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.root.querySelector('[data-comparison-price]').textContent, '22.00');
  assert.equal(ui.module.getHighlighted(), '000001');
  ui.module.highlight('index-sh-000001');
  assert.equal(ui.root.querySelector('[data-comparison-clear-selection]').disabled, false);
  ui.root.querySelector('[data-comparison-clear-selection]').click();
  assert.equal(ui.module.getHighlighted(), null);
  assert.match(ui.information.querySelector('.baseline-stats-target').textContent, /列表汇总/);
});

test('cancel selection during progressive loading keeps the overview and survives context changes and refresh', async t => {
  const ui = isolated(t, (options, pending) => options.body.maxPoints === 0 ? curves(options.body)
    : new Promise(resolve => pending.push({ options, resolve })));
  ui.module.activate(true);
  await waitFor(() => ui.pending.length === 1);
  ui.root.querySelector('[data-comparison-clear-selection]').click();
  assert.equal(ui.pending[0].options.signal.aborted, false);
  ui.pending[0].resolve(curves(ui.pending[0].options.body));
  await waitFor(() => ui.root.dataset.drawn === '2');
  assert.equal(ui.module.getHighlighted(), null);
  ui.context.timeline = [...ui.context.timeline, dates[3] + ' 15:00']; ui.module.contextChanged();
  await waitFor(() => ui.pending.length === 2);
  ui.pending[1].resolve(curves(ui.pending[1].options.body));
  await waitFor(() => ui.root.dataset.drawn === '2' && ui.root.getAttribute('aria-busy') === 'false');
  assert.equal(ui.module.getHighlighted(), null);
  const refresh = ui.module.refresh(); await waitFor(() => ui.pending.length === 3);
  ui.pending[2].resolve(curves(ui.pending[2].options.body)); await refresh;
  assert.equal(ui.module.getHighlighted(), null);
  assert.equal(ui.root.querySelector('[data-comparison-clear-selection]').disabled, true);
  assert.equal(ui.reads.length, 1);
  assert.equal(ui.highlights.at(-1), null);
});
