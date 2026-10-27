const test = require('node:test');
const assert = require('node:assert/strict');
const { fs, path, JSDOM, project, waitFor, setup, allTimeframesFixture, jsonResponse, savedPreferences } = require('./ui-fixture.cjs');

function stubCanvas(window) {
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  window.HTMLCanvasElement.prototype.getContext = () => drawing;
}

function result(body, sampled = false, value = i => 10 + i) {
  const rolling = body.curveMode === 'rolling';
  const anchor = body.baselineAt || body.timeline[0];
  const anchorIndex = body.timeline.indexOf(anchor);
  return { baselineAt: rolling ? null : anchor, curveMode: body.curveMode || 'cumulative', lookback: body.lookback || 20,
    issues: [], series: body.codes.map(key => {
      const points = body.timeline.map((at, i) => [i, rolling ? value(i, at, key) : i - Math.max(0, anchorIndex)]);
      return { key, segments: [sampled && body.maxPoints === 800 ? [points[0], points.at(-1)] : points],
        count: points.length, missing: 0, lastAt: body.timeline.at(-1), lastPct: points.at(-1)[1], sampled: sampled && body.maxPoints === 800, meta: {} };
    }) };
}

function moduleSetup(t, options = {}) {
  const dom = new JSDOM('<main id="comparison"></main><aside><button data-sort-mode="window"></button></aside><div id="information"></div>', { url: 'http://localhost', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.Element.prototype.getBoundingClientRect = () => ({ width: 1000, height: 440, left: 0, top: 0, right: 1000, bottom: 440 });
  stubCanvas(window);
  for (const file of ['comparison-baseline-stats.js', 'comparison-stats.js', 'stock-comparison.js']) window.eval(fs.readFileSync(path.join(project, file), 'utf8'));
  const all = Array.from({ length: 70 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10) + ' 15:00');
  const context = { stockKey: '000001', stockName: '参考', period: 'day', periodLabel: '日线', adjust: 'none', timeline: all.slice(25, 55), fullTimeline: all, calculationTimeline: all };
  const stocks = [{ key: '000001', code: '000001.SZ', name: '股票甲' }, { key: '000002', code: '000002.SZ', name: '股票乙' }];
  const root = window.document.querySelector('main'), requests = [], changes = [];
  const module = window.createStockComparison({ root, initialSelectionCleared: true,
    informationRoot: window.document.querySelector('#information'),
    initialComparisonStats: { ...window.ComparisonStats.defaults(), enabled: false },
    getContext: () => context, getScope: () => ({ stocks, label: '测试' }),
    getControls: () => ({ period: context.period }), sortRoot: window.document.querySelector('aside'),
    onComparisonCurveChange: value => changes.push(value),
    request: async (route, { body, signal }) => {
      requests.push({ route, body, signal });
      if (route !== '/api/stock-comparison/query') throw new Error('该测试不读取其他统计');
      return options.hold?.(body, signal) || result(body, options.sampled);
    } });
  t.after(() => { module.dispose(); window.close(); });
  const $ = query => root.querySelector(query);
  const click = selector => $(selector).click();
  const finish = async () => waitFor(() => root.dataset.processed === '2' && root.getAttribute('aria-busy') === 'false');
  return { module, window, root, context, all, requests, changes, $, click, finish };
}

test('rolling controls validate drafts, apply on Enter, share N across periods, and expose applied units', async t => {
  const ui = moduleSetup(t), { module, root, $, click, window, requests, context } = ui;
  module.activate(true); await ui.finish();
  assert.deepEqual(JSON.parse(JSON.stringify(module.getComparisonCurve())), { mode: 'cumulative', lookback: 20 });
  click('[data-comparison-curve-mode="rolling"]'); await ui.finish();
  assert.match($('[data-comparison-curve-context]').textContent, /20根日K线/);
  const before = requests.length, input = $('[data-comparison-lookback-input]');
  for (const bad of ['0', '3841', '2.5', '-1', '', 'abc']) {
    input.value = bad; click('[data-comparison-lookback-apply]');
    assert.equal(module.getComparisonCurve().lookback, 20);
    assert.equal(input.value, bad);
    assert.match($('[data-comparison-lookback-error]').textContent, /1—3840.*仍为20/);
  }
  assert.equal(requests.length, before);
  input.value = '1'; input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await ui.finish();
  assert.equal(root.dataset.lookback, '1');
  context.period = 'week'; module.contextChanged(); await ui.finish();
  await waitFor(() => requests.at(-1).body.period === 'week');
  assert.match($('[data-comparison-lookback-unit]').textContent, /周K线/);
  assert.equal(requests.at(-1).body.lookback, 1);
  click('[data-comparison-lookback="60"]'); await ui.finish();
  assert.equal(module.getComparisonCurve().lookback, 60);
  click('[data-comparison-curve-mode="cumulative"]'); await ui.finish();
  assert.equal(module.getComparisonCurve().lookback, 60);
  assert.ok(ui.changes.some(value => value.mode === 'rolling' && value.lookback === 1));
  module.setComparisonCurve(); await ui.finish();
  assert.deepEqual(JSON.parse(JSON.stringify(module.getComparisonCurve())), { mode: 'cumulative', lookback: 20 });
});

test('rolling overview, exact highlight and cursor snapshots send unfiltered history and use point values for every readout', async t => {
  const ui = moduleSetup(t, { sampled: true }), { module, $, root, context, all, requests, window } = ui;
  module.activate(true); await ui.finish();
  module.setComparisonCurve({ mode: 'rolling', lookback: 20 }); await ui.finish();
  const overview = requests.find(req => req.body.curveMode === 'rolling');
  assert.deepEqual(Array.from(overview.body.calculationTimeline), all.slice(5, 55));
  assert.equal(overview.body.baselineAt, undefined);
  assert.equal(module.getRanking('000001').value, 39);
  assert.match($('[data-comparison-legend]').textContent, /\+39.00%/);
  module.highlight('000001');
  await waitFor(() => $('[data-comparison-highlight]').textContent.includes('完整曲线'));
  assert.equal($('[data-comparison-return]').textContent, '+39.00%');
  assert.match($('[data-comparison-sort-column="window"]').textContent, /20根日K线涨跌幅/);
  const canvas = $('.comparison-focus');
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  for (let i = 0; i < 9; i++) canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await waitFor(() => requests.some(req => req.body.curveMode === 'rolling' && req.body.maxPoints === 8));
  await waitFor(() => module.getRanking('000001').value === 19);
  await waitFor(() => $('[data-comparison-return]').textContent === '+19.00%');
  assert.equal($('[data-comparison-return]').textContent, '+19.00%');
  await waitFor(() => $('[data-comparison-legend]').textContent.includes('+19.00%'));
  assert.match($('[data-comparison-legend]').textContent, /\+19.00%/);
  assert.match($('[data-comparison-cursor]').textContent, /\+19.00%/);
  const detail = requests.findLast(req => req.body.maxPoints === 8);
  assert.deepEqual(Array.from(detail.body.calculationTimeline), all.slice(5, 35));
  assert.equal(detail.body.lookback, 20);
  // Hiding reference points must retain their slots in the calculation sequence.
  context.timeline = all.slice(25, 55).filter((_, i) => i % 2 === 0);
  module.contextChanged(); await waitFor(() => requests.at(-1).body.timeline.length === 15); await ui.finish();
  assert.ok(requests.at(-1).body.calculationTimeline.includes(all[26]));
  assert.equal(root.dataset.curveMode, 'rolling');
});

test('unresolved fixed dates do not stop rolling curves or create a draggable vertical zero axis', async t => {
  const ui = moduleSetup(t), { module, $, root } = ui;
  module.setBaselineDate('2000-01-01');
  module.setComparisonCurve({ mode: 'rolling', lookback: 1 }); module.activate(true); await ui.finish();
  assert.equal(root.dataset.participating, '2');
  assert.match($('[data-comparison-baseline]').textContent, /仅供区间统计和配色.*不影响相对曲线/);
  assert.equal($('[data-comparison-baseline-line]'), null);
  module.setComparisonCurve({ mode: 'cumulative', lookback: 1 });
  await waitFor(() => $('[data-comparison-status]').textContent.includes('不在当前已加载行情内'));
});

test('rapid mode and span changes abort requests and ignore late rolling results', async t => {
  const held = [];
  const ui = moduleSetup(t, { hold: (body, signal) => body.curveMode === 'rolling' && new Promise(resolve => held.push({ body, signal, resolve })) });
  ui.module.activate(true); await ui.finish();
  ui.module.setComparisonCurve({ mode: 'rolling', lookback: 5 });
  ui.module.setComparisonCurve({ mode: 'rolling', lookback: 10 });
  assert.equal(held.length, 2); assert.equal(held[0].signal.aborted, true);
  held[1].resolve(result(held[1].body, false, () => 22)); await ui.finish();
  held[0].resolve(result(held[0].body, false, () => 99));
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(ui.module.getRanking('000001').value, 22);
  assert.equal(ui.root.dataset.lookback, '10');
  ui.module.setComparisonCurve({ mode: 'cumulative', lookback: 10 }); await ui.finish();
  assert.equal(ui.root.dataset.curveMode, 'cumulative');
});

test('page preferences and research schemes restore rolling mode and N, and old schemes restore defaults', async t => {
  const fixture = req => req.route === '/api/stock-comparison/query' ? jsonResponse(result(req.body)) : allTimeframesFixture(req);
  const ui = setup(t, fixture), { $, window } = ui; stubCanvas(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.participating === '2');
  $('[data-comparison-curve-mode="rolling"]').click();
  $('[data-comparison-lookback="10"]').click();
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1')).comparisonCurve?.lookback === 10);
  const restored = setup(t, fixture, null, savedPreferences(ui)); stubCanvas(restored.window);
  await waitFor(() => restored.$('#stock-comparison').dataset.curveMode === 'rolling' && restored.$('#stock-comparison').dataset.participating === '2');
  assert.equal(restored.$('#stock-comparison').dataset.lookback, '10');
  restored.$('.scheme-name').value = '相对上涨'; restored.$('.scheme-save').click();
  await waitFor(() => restored.$('.scheme-list option[value]'));
  const scheme = JSON.parse(restored.window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  assert.deepEqual(scheme.settings.comparisonCurve, { mode: 'rolling', lookback: 10 });
  restored.$('[data-comparison-curve-mode="cumulative"]').click();
  restored.$('.scheme-restore').click();
  await waitFor(() => restored.$('.scheme-status').textContent.includes('已恢复') && restored.$('#stock-comparison').dataset.curveMode === 'rolling');
  assert.equal(restored.$('#stock-comparison').dataset.lookback, '10');
  assert.deepEqual(restored.errors, []); assert.deepEqual(ui.errors, []);
  const legacyStorage = savedPreferences(restored);
  const legacySchemes = JSON.parse(legacyStorage['kline30.research-schemes.v1']);
  delete legacySchemes[0].settings.comparisonCurve;
  legacyStorage['kline30.research-schemes.v1'] = JSON.stringify(legacySchemes);
  const legacy = setup(t, fixture, null, legacyStorage); stubCanvas(legacy.window);
  await waitFor(() => legacy.$('#stock-comparison').dataset.curveMode === 'rolling' && legacy.$('.scheme-list option[value]'));
  legacy.$('.scheme-list').value = legacySchemes[0].id;
  legacy.$('.scheme-list').dispatchEvent(new legacy.window.Event('change', { bubbles: true }));
  legacy.$('.scheme-restore').click();
  await waitFor(() => legacy.$('.scheme-status').textContent.includes('已恢复') && legacy.$('#stock-comparison').dataset.curveMode === 'cumulative');
  assert.equal(legacy.$('#stock-comparison').dataset.lookback, '20');
  assert.deepEqual(legacy.errors, []);
});
