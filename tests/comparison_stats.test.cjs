const test = require('node:test');
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');
const fs = require('node:fs');
const { comparisonStatsResult } = require('./comparison-stats-fixture.cjs');

const timeline = ['2026-01-05 10:00', '2026-01-05 10:30'];
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
function setup(t, override, initial, isPriceRefreshPending) {
  const dom = new JSDOM('<button id="toggle"></button><section id="root"></section><aside id="readout"></aside>', { runScripts: 'outside-only', url: 'http://localhost' });
  t.after(() => dom.window.close());
  const { window } = dom, requests = [], jobs = new Map();
  let resized;
  window.ResizeObserver = class { constructor(callback) { resized = callback; } observe() {} disconnect() {} };
  const contexts = new WeakMap();
  window.HTMLCanvasElement.prototype.getContext = function () {
    if (!contexts.has(this)) {
      const drawing = { fills: [], strokes: [], labels: [], arcs: [], paints: [] };
      let path = [];
      Object.assign(drawing, Object.fromEntries(['setTransform', 'save', 'clip', 'restore', 'setLineDash'].map(key => [key, () => {}])), {
        clearRect() { drawing.fills = []; drawing.strokes = []; drawing.labels = []; drawing.arcs = []; drawing.paints = []; },
        beginPath() { path = []; }, rect(...args) { path.push(args); },
        moveTo(...args) { path.push(args); }, lineTo(...args) { path.push(args); },
        arc(...args) { drawing.arcs.push(args); path.push(args); },
        fill() { const paint = { color: drawing.fillStyle, path: [...path] }; drawing.fills.push(paint); drawing.paints.push({ kind: 'fill', ...paint }); },
        stroke() { const paint = { color: drawing.strokeStyle, path: [...path], dash: [...(drawing.dash || [])] }; drawing.strokes.push(paint); drawing.paints.push({ kind: 'stroke', ...paint }); },
        setLineDash(dash) { drawing.dash = dash; },
        fillText(...args) { drawing.labels.push(args); }
      });
      contexts.set(this, drawing);
    }
    return contexts.get(this);
  };
  window.eval(fs.readFileSync(require.resolve('../frontend/comparison-stats.js'), 'utf8'));
  const root = window.document.getElementById('root'), toggle = window.document.getElementById('toggle');
  const changes = [], cursors = [], pans = [], api = window.ComparisonStats;
  const request = async (path, options = {}) => {
    requests.push({ path, ...options });
    const custom = override?.(path, options); if (custom !== undefined) return custom;
    if (path.endsWith('/jobs')) { const id = 'job' + jobs.size; jobs.set(id, options.body); return { id, version: id, status: 'complete' }; }
    if (path.endsWith('/query')) return comparisonStatsResult(jobs.get(options.body.version), options.body.version);
    return { status: 'cancelled' };
  };
  const readout = window.document.getElementById('readout'), opened = [];
  const control = api.create({ root, toggle, request, initial, readoutRoot: readout, onOpenInformation: () => opened.push(window.document.activeElement),
    isPriceRefreshPending,
    onChange: value => changes.push(value), onCursor: (...args) => cursors.push(args), onPan: value => pans.push(value) });
  t.after(() => control.dispose());
  const state = { active: true, stale: false, context: { stockKey: '000001', period: '30', adjust: 'qfq', timeline }, stocks: [{ key: '000001' }, { key: '000002' }, { key: '000001' }], baselineAt: timeline[0] };
  const change = (name, value) => {
    if (name === 'view') { root.querySelector(`[data-cstats-view="${value}"]`).click(); return; }
    const el = root.querySelector(`[data-cstats-${name}]`); el.value = value; el.dispatchEvent(new window.Event('change'));
    if (name === 'mode') root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  };
  const drawing = () => contexts.get(root.querySelector('.comparison-stats-base'));
  const resize = width => { root.getBoundingClientRect = () => ({ width }); resized(); };
  return { root, toggle, control, api, requests, state, change, changes, cursors, pans, window, drawing, resize, readout, opened };
}

test('statistics loading stays visible through preparation, real progress and result retrieval', async t => {
  let params, createJob, query, poll;
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) { params = options.body; return new Promise(resolve => { createJob = resolve; }); }
    if (path.endsWith('/loading')) return polls++ === 0
      ? { id: 'loading', status: 'running', phase: '准备复权因子', processed: 1, total: 2, cached: 1 }
      : { id: 'loading', version: 'loading', status: 'complete' };
    if (path.endsWith('/query')) return new Promise(resolve => { query = resolve; });
  });
  let polls = 0;
  ui.window.setTimeout = callback => { poll = callback; return 0; };
  const indicator = ui.root.querySelector('.comparison-loading'), progress = indicator.querySelector('progress');
  assert.equal(indicator.hidden, true);
  ui.control.sync(ui.state);
  assert.equal(indicator.hidden, false); assert.equal(ui.root.getAttribute('aria-busy'), 'true');
  assert.match(indicator.textContent, /正在载入统计数据/); assert.equal(progress.hasAttribute('value'), false);
  createJob({ id: 'loading', status: 'running', phase: '准备对比行情', processed: 0, total: 2 }); await tick();
  assert.equal(progress.value, 0); assert.match(indicator.textContent, /准备对比行情.*已处理 0 \/ 2 项/);
  poll(); await tick();
  assert.equal(progress.value, 1); assert.equal(progress.max, 2); assert.match(indicator.textContent, /已处理 1 \/ 2 项/);
  assert.match(indicator.textContent, /准备复权因子/);
  poll(); await tick();
  assert.equal(indicator.hidden, false); assert.match(indicator.textContent, /正在载入统计结果/);
  assert.equal(progress.hasAttribute('value'), false);
  query(comparisonStatsResult(params, 'loading')); await tick();
  assert.equal(indicator.hidden, true); assert.equal(ui.root.getAttribute('aria-busy'), 'false');
  assert.equal(ui.root.classList.contains('is-loading'), false);
});

test('tooltip preference migrates, applies immediately without resetting drafts and opens information once per entry or restore', async t => {
  const ui = setup(t), { root, readout, control, opened, requests, window } = ui;
  assert.equal(ui.api.defaults().showTooltip, true);
  const legacy = control.capture(); delete legacy.showTooltip;
  assert.equal(ui.api.validate(legacy).showTooltip, true);
  for (const showTooltip of [null, 'false', 0]) assert.throws(() => ui.api.validate({ ...legacy, showTooltip }));
  control.sync(ui.state); await tick(); await tick();
  assert.match(readout.textContent, /最新读数/);
  control.cursor(0, true);
  assert.equal(root.querySelector('[data-cstats-tooltip]').hidden, false);
  const before = requests.length;
  root.querySelector('[data-cstats-mode]').value = 'relative';
  root.querySelector('[data-cstats-custom]').value = '31';
  root.querySelector('[data-cstats-change-bins]').value = 'invalid draft';
  const checkbox = root.querySelector('[data-cstats-show-tooltip]'); checkbox.focus(); checkbox.click();
  assert.equal(control.capture().showTooltip, false);
  assert.equal(root.querySelector('[data-cstats-tooltip]').hidden, true);
  assert.equal(root.querySelector('[data-cstats-cursor-date]').hidden, false);
  assert.equal(root.querySelector('[data-cstats-open-readout]').hidden, false);
  assert.deepEqual(opened, [checkbox]);
  assert.equal(window.document.activeElement, checkbox);
  assert.equal(root.querySelector('[data-cstats-mode]').value, 'relative');
  assert.equal(root.querySelector('[data-cstats-custom]').value, '31');
  assert.equal(root.querySelector('[data-cstats-change-bins]').value, 'invalid draft');
  control.cursor(1, false); control.cursor(null, false); control.sync(ui.state);
  assert.equal(opened.length, 1);
  root.querySelector('[data-cstats-open-readout]').click(); assert.equal(opened.length, 2);
  checkbox.click(); assert.equal(control.capture().showTooltip, true);
  control.cursor(1, false); assert.equal(root.querySelector('[data-cstats-tooltip]').hidden, false);
  assert.equal(requests.length, before);
  control.restore({ ...control.capture(), showTooltip: false }); assert.equal(opened.length, 3);
  assert.equal(requests.length, before);
  control.sync({ ...ui.state, active: false }); control.sync(ui.state); await tick(); await tick();
  assert.equal(opened.length, 4);
  control.sync({ ...ui.state, stale: true }); control.sync(ui.state);
  assert.equal(opened.length, 4);
});

test('all seven right readouts share selected windows, pin state, hidden raw counts and distribution colors', async t => {
  const ui = setup(t), { root, readout, control, requests, window } = ui;
  control.restore({ ...control.capture(), comparisonMode: 'relative', windows: [1, 3] });
  control.sync(ui.state); await tick(); await tick();
  for (const view of ['direction', 'changeThreshold', 'changeBins', 'amplitudeThreshold', 'amplitudeBins', 'records', 'transitionProbability']) {
    ui.change('view', view); await tick(); await tick();
    control.cursor(1, true);
    assert.match(readout.querySelector('[data-cstats-side-at]').textContent, /2026-01-05 10:30.*已固定/);
    const select = readout.querySelector('select'); select.focus();
    const next = select.options[1].value, before = requests.length;
    const cursorHtml = readout.querySelector('[data-cstats-side-cursor]').innerHTML;
    select.value = next; select.dispatchEvent(new window.Event('change'));
    assert.equal(window.document.activeElement, select);
    assert.equal(root.querySelector(`[data-cstats-reading-windows] [data-cstats-reading-window="${next}"]`).getAttribute('aria-pressed'), 'true');
    if (view === 'transitionProbability') {
      assert.equal(readout.querySelector('[data-cstats-side-cursor]').innerHTML, cursorHtml);
      assert.equal(readout.querySelectorAll('.comparison-stats-side-relation').length, 4);
      assert.match(readout.querySelector('[data-cstats-side-detail]').textContent, new RegExp(`后${next}日实际端点`));
    } else assert.equal(readout.querySelector('[data-cstats-side-detail]').innerHTML, root.querySelector('[data-cstats-reading-detail]').innerHTML);
    const first = select.options[0].value;
    root.querySelector(`[data-cstats-reading-windows] [data-cstats-reading-window="${first}"]`).click();
    assert.equal(select.value, first);
    for (const legend of root.querySelectorAll('[data-cstats-series], [data-cstats-window-series]')) legend.click();
    assert.match(readout.textContent, /已隐藏/);
    assert.match(readout.textContent, /100.00%|50.00%/);
    assert.match(readout.textContent, /有效 [12].*缺失 0/s);
    if (view.endsWith('Bins')) {
      const bars = [...readout.querySelectorAll('.comparison-stats-bin-track i')];
      assert.equal(bars.length, control.capture()[view.startsWith('amplitude') ? 'amplitude' : 'change'].bins.length + 1);
      assert.deepEqual(bars.map(bar => bar.style.background), [...root.querySelectorAll('[data-cstats-reading-detail] .comparison-stats-bin-track i')].map(bar => bar.style.background));
    }
    assert.equal(requests.length, before);
    control.cursor(null, false); assert.match(readout.textContent, /最新读数/);
  }
  control.cursor(0, false);
  assert.match(readout.querySelector('[data-cstats-side-cursor]').textContent, /0轴及之前/);
  assert.match(readout.querySelector('[data-cstats-side-detail]').textContent, /固定窗口读数/);
});

test('right readouts clear old values while paused, loading or failed and retain zero denominators and missing reasons', async t => {
  let held, fail = false, params;
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) {
      params = options.body;
      if (fail) return Promise.reject(new Error('测试加载失败'));
      return new Promise(resolve => { held = resolve; });
    }
    if (path.endsWith('/query')) {
      const data = comparisonStatsResult(params);
      for (const point of data.series) for (const row of point.windows) {
        row.eligible = 0; row.missing = data.scopeTotal; row.flat = 0; row.reasons = { '缺少因子': data.scopeTotal };
        row.direction = { up: 0, down: 0, flat: 0 }; row.thresholds = { greater: 0, less: 0 }; row.bins = row.bins.map(() => 0);
        row.rates = { direction: { up: null, down: null, flat: null }, thresholds: { greater: null, less: null }, bins: row.bins.map(() => null) };
      } return data;
    }
  });
  ui.control.sync(ui.state);
  const indicator = ui.root.querySelector('.comparison-loading'); assert.equal(indicator.hidden, false);
  assert.match(ui.readout.textContent, /正在准备/);
  // Hiding a tooltip during a pending creation neither cancels it nor adds another request.
  const before = ui.requests.length;
  ui.root.querySelector('[data-cstats-show-tooltip]').click();
  assert.equal(ui.requests.length, before);
  held({ id: 'zero', status: 'complete' }); await tick(); await tick();
  assert.equal(indicator.hidden, true);
  assert.match(ui.readout.textContent, /有效 0 · 缺失 2/);
  assert.match(ui.readout.textContent, /缺少因子 2项/);
  assert.ok([...ui.readout.querySelectorAll('.comparison-stats-value b')].every(value => value.textContent === '—'));
  ui.control.sync({ ...ui.state, stale: true });
  assert.equal(indicator.hidden, true);
  assert.match(ui.readout.textContent, /暂停统计/);
  assert.equal(ui.readout.querySelector('[data-cstats-side-detail]').textContent, '');
  ui.control.sync(ui.state);
  assert.match(ui.readout.textContent, /正在准备/);
  assert.equal(ui.readout.querySelector('[data-cstats-side-window]').disabled, true);
  fail = true; ui.control.sync(ui.state, true); await tick(); await tick();
  assert.equal(indicator.hidden, true); assert.equal(ui.root.getAttribute('aria-busy'), 'false');
  assert.match(ui.readout.textContent, /测试加载失败/);
  assert.equal(ui.readout.textContent.includes('缺少因子'), false);
});

test('defaults, validation, sorting and invalid values preserve applied settings', async t => {
  const ui = setup(t), { api, control, root } = ui;
  assert.equal(api.defaults().enabled, true);
  assert.equal(control.capture().view, 'direction');
  for (const extra of [{ windows: [] }, { windows: [1, 1] }, { windows: [3841] }, { windows: [1, 2, 3, 4, 5, 6, 7, 8, 9] },
    { amplitude: { thresholds: { greater: 7, less: 7 }, bins: [0, 3] } }]) {
    assert.throws(() => api.validate({ ...api.defaults(), ...extra }));
  }
  assert.deepEqual(JSON.parse(JSON.stringify(api.validate({ ...api.defaults(), windows: [20, 1] }).windows)), [1, 20]);
  root.querySelector('[data-cstats-parameters]').click();
  ui.change('view', 'changeBins');
  const before = JSON.stringify(control.capture());
  root.querySelector('[data-cstats-change-bins]').value = '5,3';
  root.querySelector('form').dispatchEvent(new ui.window.Event('submit', { cancelable: true }));
  assert.match(root.querySelector('[data-cstats-error]').textContent, /严格递增/);
  assert.equal(JSON.stringify(control.capture()), before);
});

test('all objects are deduplicated, five views reuse each metric, full timeline and multiple windows synchronize', async t => {
  const ui = setup(t), { state, control, requests, root, change } = ui;
  control.sync({ ...state, context: { ...state.context, statisticsTimeline: [...timeline, '2026-01-05 11:00'] } });
  await tick(); await tick();
  let starts = () => requests.filter(req => req.path.endsWith('/jobs'));
  assert.deepEqual(Array.from(starts()[0].body.codes), ['000001', '000002']);
  assert.equal(starts()[0].body.timeline.length, 3);
  assert.match(root.querySelector('[data-cstats-reading]').textContent, /有效 2/);
  change('view', 'changeThreshold'); change('view', 'changeBins');
  assert.equal(starts().length, 1);
  change('view', 'amplitudeThreshold'); await tick(); await tick();
  change('view', 'amplitudeBins');
  assert.equal(starts().length, 2);
  change('mode', 'relative'); await tick(); await tick();
  assert.deepEqual(Array.from(starts().at(-1).body.windows), [1, 3, 5, 10, 20]);
  assert.match(root.querySelector('[data-cstats-order]').textContent, /从左到右/);
  const saved = control.capture(); control.restore(saved); assert.equal(starts().length, 3);
});

test('filtering pauses the pane, stale creation is cancelled, and late results cannot replace a new scope', async t => {
  const held = [];
  const ui = setup(t, (path, options) => path.endsWith('/jobs') ? new Promise(resolve => held.push({ options, resolve })) : undefined);
  ui.control.sync(ui.state); assert.equal(held.length, 1);
  ui.control.sync({ ...ui.state, stale: true });
  assert.equal(ui.root.inert, true);
  held[0].resolve({ id: 'old', status: 'running' }); await tick();
  assert.ok(ui.requests.some(req => req.path.endsWith('/old/cancel')));
  ui.control.sync({ ...ui.state, stocks: [{ key: '000002' }] });
  assert.equal(held.length, 2); assert.deepEqual(Array.from(held[1].options.body.codes), ['000002']);
  ui.toggle.click(); held[1].resolve({ id: 'closed', status: 'running' }); await tick();
  assert.equal(ui.root.hidden, true);
  assert.ok(ui.requests.some(req => req.path.endsWith('/closed/cancel')));
});

test('shared cursor readings and pinned state change without starting new tasks', async t => {
  const ui = setup(t); ui.control.sync({ ...ui.state, baselineAt: timeline[1] }); await tick(); await tick();
  ui.control.cursor(0, true);
  const reading = ui.root.querySelector('[data-cstats-reading]').textContent;
  assert.match(reading, /已固定/); assert.match(reading, /固定基准回看，包含未来基准／区间/);
  assert.match(reading, /2026-01-05 10:00/); assert.match(reading, /实际基准 2026-01-05 10:30/);
  const before = ui.requests.length; ui.control.cursor(1, false); assert.equal(ui.requests.length, before);
  ui.control.sync(ui.state, true); await tick(); await tick();
  assert.equal(ui.requests.filter(req => req.path.endsWith('/jobs')).length, 2);
});

test('late query responses are discarded after switching the scope', async t => {
  const queries = [], jobs = new Map();
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) { const id = String(jobs.size); jobs.set(id, options.body); return { id, version: id, status: 'complete' }; }
    if (path.endsWith('/query')) return new Promise(resolve => queries.push({ resolve, options }));
  });
  ui.control.sync(ui.state); await tick();
  ui.control.sync({ ...ui.state, stocks: [{ key: '000002' }] }); await tick();
  assert.equal(queries[0].options.signal.aborted, true);
  queries[1].resolve(comparisonStatsResult(jobs.get('1'), '1')); await tick();
  assert.match(ui.root.querySelector('[data-cstats-reading]').textContent, /有效 1/);
  queries[0].resolve(comparisonStatsResult(jobs.get('0'), '0')); await tick();
  assert.match(ui.root.querySelector('[data-cstats-reading]').textContent, /有效 1/);
});

test('an empty comparison scope clears old readouts without creating a statistics job', async t => {
  const ui = setup(t);
  ui.control.sync({ ...ui.state, stocks: [] }); await tick(); await tick();
  assert.equal(ui.requests.length, 0);
  assert.equal(ui.root.classList.contains('is-empty'), true);
  assert.equal(ui.root.querySelector('[data-cstats-empty]').hidden, false);
  assert.equal(ui.root.querySelector('.comparison-stats-plot').hidden, true);
  assert.equal(ui.root.querySelector('[data-cstats-reading]').hidden, true);
  assert.equal(ui.root.querySelector('[data-cstats-table]').children.length, 0);
  assert.equal(ui.readout.hidden, true);
});

test('clearing a stale source blanks both canvases without throwing and can resume', async t => {
  const ui = setup(t);
  ui.control.sync(ui.state); await tick(); await tick();
  assert.ok(ui.drawing().labels.length > 0);
  assert.doesNotThrow(() => ui.control.sync({ active: true, stale: true, context: null, stocks: [] }));
  assert.equal(ui.drawing().labels.length, 0);
  assert.match(ui.root.querySelector('[data-cstats-status]').textContent, /暂停统计/);
  assert.equal(ui.requests.filter(req => req.path.endsWith('/jobs')).length, 1);
  ui.control.sync(ui.state); await tick(); await tick();
  assert.ok(ui.drawing().labels.length > 0);
  assert.equal(ui.requests.filter(req => req.path.endsWith('/jobs')).length, 2);
});

test('a dependency race retries automatically and then renders data', async t => {
  let attempts = 0, params;
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) {
      params = options.body; attempts += 1;
      return attempts === 1
        ? { id: 'race', status: 'failed', error: '复权因子或合成指数依赖在统计期间更新，请刷新重试。' }
        : { id: 'retried', status: 'complete' };
    }
    if (path.endsWith('/query')) return comparisonStatsResult(params, 'retried');
  });
  ui.control.sync(ui.state); await tick(); await tick();
  assert.equal(attempts, 1);
  assert.match(ui.root.querySelector('[data-cstats-status]').textContent, /自动重试（1\/2）/);
  await new Promise(resolve => setTimeout(resolve, 1200)); await tick(); await tick();
  assert.equal(attempts, 2);
  assert.ok(ui.drawing().labels.length > 0);
  assert.match(ui.root.querySelector('[data-cstats-status]').textContent, /2个去重对象/);
});

test('change threshold waits for pending price updates without using up retries', async t => {
  let updating = true, attempts = 0;
  const ui = setup(t, path => {
    if (path.endsWith('/jobs') && ++attempts === 1) {
      return { id: 'race', status: 'failed', error: '复权因子或合成指数依赖在统计期间更新，请刷新重试。' };
    }
  }, undefined, () => updating);
  let retry;
  ui.window.setTimeout = callback => { retry = callback; return 0; };
  ui.change('view', 'changeThreshold');
  ui.control.sync(ui.state); await tick();
  assert.match(ui.root.querySelector('[data-cstats-status]').textContent, /等待对比行情和复权因子更新/);
  for (let i = 0; i < 4; i++) {
    ui.control.sync(ui.state);
    retry(); await tick();
    assert.equal(attempts, 1);
    assert.equal(ui.root.getAttribute('aria-busy'), 'true');
  }
  updating = false;
  retry(); await tick();
  assert.equal(attempts, 2);
  assert.equal(ui.root.getAttribute('aria-busy'), 'false');
  assert.match(ui.root.querySelector('[data-cstats-status]').textContent, /完整行情计算/);
  assert.match(ui.root.querySelector('[data-cstats-table]').textContent, /50\.00%/);
  assert.ok(ui.drawing().strokes.some(stroke => stroke.path.some(rect => rect.length === 4 && rect[3] > 0)));
});

test('malformed results show a local error and zero denominators display a dash', async t => {
  const malformed = setup(t, (path, options) => path.endsWith('/query') ? { scopeTotal: 999 } : undefined);
  malformed.control.sync(malformed.state); await tick(); await tick();
  assert.match(malformed.root.querySelector('[data-cstats-status]').textContent, /不一致|无效/);
});

test('pagehide cancels work and bfcache pageshow resubscribes only an active pane', async t => {
  let count = 0;
  const ui = setup(t, path => path.endsWith('/jobs') ? { id: 'pending' + count++, status: 'running' } : undefined);
  ui.control.sync(ui.state); await tick();
  ui.window.dispatchEvent(new ui.window.Event('pagehide')); await tick();
  const cancel = ui.requests.find(req => req.path.endsWith('/pending0/cancel'));
  assert.equal(cancel.keepalive, true);
  ui.window.dispatchEvent(new ui.window.Event('pageshow')); await tick();
  assert.equal(count, 2);
  ui.control.sync({ ...ui.state, active: false });
  ui.window.dispatchEvent(new ui.window.Event('pagehide'));
  ui.window.dispatchEvent(new ui.window.Event('pageshow')); await tick();
  assert.equal(count, 2);
});

test('dragging requests a shared pan and suppresses click pinning after a drag', async t => {
  const ui = setup(t); ui.control.sync(ui.state); await tick(); await tick();
  const canvas = ui.root.querySelector('.comparison-stats-canvas');
  canvas.dispatchEvent(new ui.window.MouseEvent('pointerdown', { button: 0, clientX: 100 }));
  canvas.dispatchEvent(new ui.window.MouseEvent('pointermove', { button: 0, clientX: 240, cancelable: true }));
  canvas.dispatchEvent(new ui.window.MouseEvent('pointerup', { button: 0, clientX: 240 }));
  assert.equal(ui.pans.length, 1); assert.ok(ui.pans[0] > 0);
  canvas.click(); assert.equal(ui.cursors.length, 0);
});

test('old settings default to all visible and hidden series are validated independently for seven views', t => {
  const { api } = setup(t), old = api.defaults(); delete old.hiddenSeries;
  assert.deepEqual(JSON.parse(JSON.stringify(api.validate(old).hiddenSeries)), { direction: [], changeThreshold: [], changeBins: [], amplitudeThreshold: [], amplitudeBins: [], transitionProbability: [], records: [] });
  for (const hiddenSeries of [[], { direction: ['greater'] }, { changeBins: ['16'] }, { amplitudeThreshold: 'less' }]) {
    assert.throws(() => api.validate({ ...old, hiddenSeries }), /图例/);
  }
  const settings = { ...old, hiddenSeries: { direction: ['flat', 'flat'], changeBins: ['0'], amplitudeBins: ['5'] } };
  const saved = api.validate(settings); settings.hiddenSeries.direction.push('up');
  assert.deepEqual(Array.from(saved.hiddenSeries.direction), ['flat']);
});

test('legend buttons preserve focus, draft, cursor, original readings and bar positions across every window', async t => {
  const ui = setup(t), { root, control, window, requests } = ui;
  control.restore({ ...control.capture(), comparisonMode: 'relative' });
  control.sync(ui.state); await tick(); await tick();
  control.cursor(0, true);
  root.querySelector('[data-cstats-parameters]').click();
  root.querySelector('[data-cstats-change-bins]').value = '1,2,3';
  root.querySelector('[data-cstats-remove="20"]').click();
  const before = requests.length, original = ui.drawing().fills.filter(item => item.path[0][1] === 108);
  const up = root.querySelector('[data-cstats-series="up"]'); up.focus(); up.click();
  assert.equal(window.document.activeElement, up);
  assert.equal(up.getAttribute('aria-pressed'), 'false'); assert.match(up.textContent, /已隐藏/);
  assert.equal(root.querySelector('[data-cstats-change-bins]').value, '1,2,3');
  assert.equal(root.querySelector('[data-cstats-remove="20"]'), null);
  assert.equal(ui.drawing().fills.some(item => item.path[0][1] < 108), false);
  assert.deepEqual(ui.drawing().fills.filter(item => item.path[0][1] === 108), original);
  assert.equal(original.length, timeline.length * 5);
  assert.match(root.querySelector('[data-cstats-table]').textContent, /上涨（已隐藏）/);
  assert.equal(root.querySelector('[data-cstats-table] tbody td:nth-child(3) b').textContent, '50.00%');
  assert.match(root.querySelector('[data-cstats-reading-at]').textContent, /已固定/);
  root.querySelector('[data-cstats-series="flat"]').click();
  assert.equal(ui.drawing().strokes.some(item => item.color === '#9ca5b5'), false);
  root.querySelector('[data-cstats-series="down"]').click();
  assert.equal(ui.drawing().fills.length, 0); assert.ok(ui.drawing().strokes.length >= 5);
  assert.ok(root.querySelector('.comparison-stats-canvas').getContext('2d').strokes.length > 0);
  assert.equal(requests.length, before);
  root.querySelector('[data-cstats-show-all]').click();
  assert.equal(ui.drawing().fills.length, original.length * 2);
  assert.equal(requests.length, before);
  assert.equal(ui.cursors.length, 0);
});

test('each view remembers its hidden choices, including all hidden, without requests or cancellation on legend actions', async t => {
  const ui = setup(t); ui.control.sync(ui.state); await tick(); await tick();
  const expected = {};
  for (const view of ['direction', 'changeThreshold', 'changeBins', 'amplitudeThreshold', 'amplitudeBins', 'transitionProbability', 'records']) {
    ui.change('view', view); await tick(); await tick();
    const before = ui.requests.length, buttons = [...ui.root.querySelectorAll('[data-cstats-series]')];
    buttons.forEach(button => button.click());
    expected[view] = buttons.map(button => button.dataset.cstatsSeries);
    assert.deepEqual(Array.from(ui.control.capture().hiddenSeries[view]), expected[view]);
    assert.equal(ui.requests.length, before); assert.equal(ui.drawing().fills.length, 0);
    buttons[0].click(); buttons[0].click(); assert.equal(ui.requests.length, before);
    expected[view] = Array.from(ui.control.capture().hiddenSeries[view]);
  }
  const saved = ui.control.capture();
  for (const view of Object.keys(expected)) {
    ui.change('view', view); await tick(); await tick();
    assert.ok([...ui.root.querySelectorAll('[data-cstats-series]')].every(button => button.getAttribute('aria-pressed') === 'false'));
  }
  ui.control.restore(saved); await tick(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(ui.control.capture().hiddenSeries)), expected);
});

test('hidden bins restack from zero at their original proportions and never renormalize', async t => {
  let params;
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) { params = options.body; return { id: 'bins', version: 'bins', status: 'complete' }; }
    if (path.endsWith('/query')) {
      const data = comparisonStatsResult(params);
      data.series.forEach(point => point.windows.forEach(row => {
        row.bins = row.bins.map((_, i) => i < 2 ? 1 : 0);
        row.rates.bins = row.bins.map(n => n * 50);
      })); return data;
    }
  });
  ui.control.restore({ ...ui.control.capture(), view: 'changeBins', comparisonMode: 'relative', windows: [1, 3] });
  ui.control.sync(ui.state); await tick(); await tick();
  const before = ui.drawing().fills.filter(item => item.color === '#43a58a'), requests = ui.requests.length;
  assert.equal(before.length, timeline.length * 2);
  assert.ok(before.every(item => Math.abs(item.path[0][1] - 32) < 1e-8 && item.path[0][3] === 76));
  ui.root.querySelector('[data-cstats-series="0"]').click();
  const after = ui.drawing().fills.filter(item => item.color === '#43a58a');
  after.forEach((item, i) => {
    assert.equal(item.path[0][0], before[i].path[0][0]); assert.equal(item.path[0][2], before[i].path[0][2]);
    assert.equal(item.path[0][1], 108); assert.equal(item.path[0][3], 76);
  });
  assert.equal(ui.requests.length, requests);
  assert.ok([...ui.root.querySelectorAll('[data-cstats-table] [data-cstats-bin="1"] td b')].every(cell => cell.textContent === '50.00%'));
});

test('only applying changed bin boundaries resets their hidden view; restoring a scheme keeps its choices', async t => {
  const ui = setup(t), { control, root, window } = ui;
  const saved = control.capture(); saved.view = 'changeBins';
  saved.hiddenSeries.changeBins = ['0', '7']; saved.hiddenSeries.amplitudeBins = ['1']; saved.hiddenSeries.direction = ['flat'];
  control.restore(saved); control.sync(ui.state); await tick(); await tick();
  root.querySelector('[data-cstats-parameters]').click();
  root.querySelector('[data-cstats-change-greater]').value = '9';
  const submit = () => root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  submit(); assert.deepEqual(Array.from(control.capture().hiddenSeries.changeBins), ['0', '7']);
  root.querySelector('[data-cstats-change-bins]').value = '5,3'; submit();
  assert.deepEqual(Array.from(control.capture().hiddenSeries.changeBins), ['0', '7']);
  root.querySelector('[data-cstats-change-bins]').value = '-5,0,5'; submit();
  assert.deepEqual(Array.from(control.capture().hiddenSeries.changeBins), []);
  assert.deepEqual(Array.from(control.capture().hiddenSeries.amplitudeBins), ['1']);
  assert.deepEqual(Array.from(control.capture().hiddenSeries.direction), ['flat']);
  control.restore(saved);
  assert.deepEqual(Array.from(control.capture().hiddenSeries.changeBins), ['0', '7']);
});

test('620px pane switches to one-window reading without changing computation, draft or plot windows', async t => {
  const ui = setup(t), { control, root, requests, window } = ui;
  control.restore({ ...control.capture(), comparisonMode: 'relative' }); control.sync(ui.state); await tick(); await tick();
  ui.resize(621); assert.equal(root.classList.contains('is-narrow'), false);
  ui.resize(620); assert.equal(root.classList.contains('is-narrow'), true);
  const config = JSON.stringify(control.capture()), before = requests.length, bars = JSON.stringify(ui.drawing().fills);
  const windowButton = root.querySelector('[data-cstats-reading-window="10"]'); windowButton.focus(); windowButton.click();
  assert.equal(window.document.activeElement, windowButton); assert.equal(windowButton.getAttribute('aria-pressed'), 'true');
  assert.equal(JSON.stringify(control.capture()), config); assert.equal(requests.length, before);
  assert.equal(JSON.stringify(ui.drawing().fills), bars);
  assert.equal(root.querySelectorAll('[data-cstats-window-series]').length, 5);
  assert.equal(root.querySelectorAll('[data-cstats-table] tbody tr').length, 5);
  root.querySelector('[data-cstats-all-readings]').click();
  control.cursor(0, true); ui.resize(390);
  assert.equal(root.querySelector('[data-cstats-all-readings]').getAttribute('aria-expanded'), 'true');
  assert.equal(windowButton.getAttribute('aria-pressed'), 'true');
  control.sync({ ...ui.state, stale: true });
  const paused = JSON.stringify(control.capture()), pausedRequests = requests.length;
  root.querySelector('[data-cstats-series]').click(); root.querySelector('[data-cstats-show-all]').click();
  root.querySelector('[data-cstats-reading-window="1"]').click();
  ui.change('view', 'changeBins'); root.querySelector('form').dispatchEvent(new window.Event('submit'));
  assert.equal(JSON.stringify(control.capture()), paused); assert.equal(requests.length, pausedRequests);
  assert.equal(windowButton.getAttribute('aria-pressed'), 'true');
});

test('single-window detail and full table retain actual baselines, denominators and missing reasons', async t => {
  let params;
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) { params = options.body; return { id: 'missing', version: 'missing', status: 'complete' }; }
    if (path.endsWith('/query')) {
      const data = comparisonStatsResult(params);
      data.series.forEach(point => {
        const row = point.windows[1]; row.baselineAt = '2025-12-31 15:00'; row.eligible = 1; row.missing = 1;
        row.reasons = { '缺少基准行情': 1 }; row.direction = { up: 1, down: 0, flat: 0 }; row.thresholds = { greater: 1, less: 0 };
        row.bins = row.bins.map((_, i) => i ? 0 : 1);
        row.rates = { direction: { up: 100, down: 0, flat: 0 }, thresholds: { greater: 100, less: 0 }, bins: row.bins.map(n => n * 100) };
      });
      data.series[0].windows[1].reasons = {}; return data;
    }
  });
  ui.control.restore({ ...ui.control.capture(), comparisonMode: 'relative', windows: [1, 3] });
  ui.control.sync(ui.state); await tick(); await tick(); ui.resize(390);
  const before = ui.requests.length;
  ui.root.querySelector('[data-cstats-reading-window="3"]').click();
  const detail = ui.root.querySelector('[data-cstats-reading-detail]').textContent;
  assert.match(detail, /2025-12-31 15:00/); assert.match(ui.root.querySelector('[data-cstats-reading-summary]').textContent, /有效 1 · 缺失 1/); assert.match(detail, /缺少基准行情 1项/);
  assert.match(ui.root.querySelector('[data-cstats-table]').textContent, /有效 2 \/ 缺失 0/);
  assert.match(ui.root.querySelector('[data-cstats-reasons]').textContent, /3日 · 有效 1 · 缺失 1 · 缺少基准行情 1项/);
  ui.control.cursor(0, false);
  assert.match(ui.root.querySelectorAll('[data-cstats-reasons] p')[1].textContent, /缺失 1 · 缺失原因未返回/);
  assert.equal(ui.requests.length, before);
});

test('legend interaction leaves queued and running jobs subscribed', async t => {
  let finish;
  const ui = setup(t, path => path.endsWith('/jobs') ? new Promise(resolve => finish = resolve) : undefined);
  ui.control.sync(ui.state);
  ui.root.querySelector('[data-cstats-series="up"]').click();
  ui.root.querySelector('[data-cstats-show-tooltip]').click();
  assert.equal(ui.requests.length, 1);
  finish({ id: 'pending', status: 'running' }); await tick();
  ui.root.querySelector('[data-cstats-show-all]').click(); ui.root.querySelector('[data-cstats-series="flat"]').click();
  ui.root.querySelector('[data-cstats-show-tooltip]').click();
  assert.equal(ui.requests.length, 1);
  assert.deepEqual(Array.from(ui.control.capture().hiddenSeries.direction), ['flat']);
});

test('transition restores old defaults, validates windows and retains independent distribution settings', async t => {
  const ui = setup(t), { api, control, root, window } = ui;
  const old = api.defaults(); delete old.transition; delete old.hiddenSeries;
  assert.deepEqual(JSON.parse(JSON.stringify(api.validate(old).transition)), { beforeDays: 5, afterWindows: [1, 3, 5, 10, 20] });
  for (const transition of [{ beforeDays: 0, afterWindows: [1] }, { beforeDays: 1, afterWindows: [] },
    { beforeDays: 1.5, afterWindows: [1] }, { beforeDays: 1, afterWindows: [3841] }, { beforeDays: 1, afterWindows: Array.from({ length: 9 }, (_, i) => i + 1) }]) {
    assert.throws(() => api.validate({ ...api.defaults(), transition }), /前N日/);
  }
  assert.throws(() => api.validate({ ...api.defaults(), hiddenSeries: { transitionProbability: ['up'] } }), /图例/);
  assert.deepEqual(Array.from(api.validate({ ...api.defaults(), transition: { beforeDays: 5, afterWindows: Array(9).fill(1) } }).transition.afterWindows), [1]);
  control.restore({ ...control.capture(), comparisonMode: 'relative' });
  control.sync(ui.state); await tick(); await tick(); ui.change('view', 'transitionProbability'); await tick(); await tick();
  assert.equal(root.querySelectorAll('[data-cstats-view]').length, 7);
  assert.equal(root.querySelector('[data-cstats-mode]').disabled, true);
  assert.equal(root.querySelector('[data-cstats-mode]').value, 'fixed');
  root.querySelector('[data-cstats-parameters]').click();
  assert.ok([...root.querySelectorAll('[data-cstats-distribution]')].every(element => element.hidden));
  const submit = () => root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  const starts = () => ui.requests.filter(req => req.path.endsWith('/jobs'));
  const before = starts().length;
  root.querySelector('[data-cstats-before-days]').value = '0'; submit();
  assert.equal(starts().length, before); assert.equal(control.capture().transition.beforeDays, 5);
  root.querySelector('[data-cstats-before-days]').value = '7'; root.querySelector('[data-cstats-after-windows]').value = '20,1,5,1'; submit();
  await tick(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(control.capture().transition)), { beforeDays: 7, afterWindows: [1, 5, 20] });
  assert.deepEqual(Array.from(starts().at(-1).body.afterWindows), [1, 5, 20]);
  assert.equal(starts().at(-1).body.baselineAt, timeline[0]);
  ui.change('view', 'direction'); assert.equal(root.querySelector('[data-cstats-mode]').value, 'relative');
  assert.deepEqual(Array.from(control.capture().windows), [1, 3, 5, 10, 20]);
});

test('transition draws only after zero, positive axes, four line legends and independent fixed readings without requests', async t => {
  const ui = setup(t), { root, control } = ui;
  control.restore({ ...control.capture(), view: 'transitionProbability' }); control.sync(ui.state); await tick(); await tick(); ui.resize(390);
  assert.ok(ui.drawing().labels.some(label => label[0] === '0%'));
  assert.equal(ui.drawing().labels.filter(label => label[0] === '100%').length, 1);
  assert.equal(ui.drawing().fills.length, 0);
  const lines = ui.drawing().strokes.filter(stroke => ['#ef6573', '#39bd8b'].includes(stroke.color));
  assert.equal(lines.length, 4); assert.ok(lines.every(line => line.path.length === 1));
  assert.equal(root.querySelectorAll('[data-cstats-series] .is-dashed').length, 2);
  const fixed = root.querySelector('[data-cstats-table]').textContent, requests = ui.requests.length;
  control.cursor(0, true);
  assert.match(root.querySelector('[data-cstats-transition-cursor]').textContent, /0轴及之前不统计/);
  assert.match(root.querySelector('[data-cstats-transition-cursor]').textContent, /已固定/);
  assert.equal(root.querySelector('[data-cstats-table]').textContent, fixed);
  root.querySelector('[data-cstats-reading-window="20"]').click();
  assert.match(root.querySelector('[data-cstats-reading-detail]').textContent, /后20日实际端点/);
  root.querySelector('[data-cstats-series="downUp"]').focus(); root.querySelector('[data-cstats-series="downUp"]').click();
  assert.equal(ui.window.document.activeElement.dataset.cstatsSeries, 'downUp');
  assert.equal(ui.drawing().strokes.filter(stroke => stroke.color === '#ef6573').length, 1);
  assert.equal(root.querySelector('[data-cstats-table]').textContent, fixed);
  root.querySelector('[data-cstats-show-all]').click(); root.querySelector('[data-cstats-all-readings]').click();
  assert.equal(root.querySelector('[data-cstats-all-readings]').getAttribute('aria-expanded'), 'true');
  assert.equal(ui.requests.length, requests);
  assert.deepEqual(Array.from(control.capture().hiddenSeries.transitionProbability), []);
});

test('transition rejects inconsistent identities, groups, rates and unfinished horizons', async t => {
  const mutations = [data => data.beforeDays++, data => data.codes.reverse(), data => data.baselineAt = timeline[1],
    data => data.beforeGroups.flat++, data => data.beforeGroups.reasons = { wrong: 1 }, data => data.series[0].groups = data.series[1].groups,
    data => data.series[1].groups.up.eligible++, data => data.horizons[0].groups.up.rates.up = 60,
    data => data.horizons[0].groups.up.counts.flat = 1, data => data.horizons[0].at = null,
    data => data.afterWindows.reverse(), data => data.series.reverse(), data => data.beforeAt = data.baselineAt,
    data => data.beforeAt = null, data => data.horizons[0].at = '2026-99-99 15:00'];
  for (const mutate of mutations) {
    let params;
    const ui = setup(t, (path, options) => {
      if (path.endsWith('/jobs')) { params = options.body; return { id: 'bad', status: 'complete' }; }
      if (path.endsWith('/query')) { const data = comparisonStatsResult(params); mutate(data); return data; }
    });
    ui.control.restore({ ...ui.control.capture(), view: 'transitionProbability' }); ui.control.sync(ui.state); await tick(); await tick();
    assert.match(ui.root.querySelector('[data-cstats-status]').textContent, /不一致|无效|不能返回/, String(mutate));
    assert.equal(ui.root.querySelector('[data-cstats-reading]').hidden, true);
  }
});

test('transition shows unfinished and empty cohorts with dashes and late responses cannot replace a new baseline', async t => {
  const pending = [], jobs = new Map();
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) { const id = String(jobs.size); jobs.set(id, options.body); return { id, status: 'complete' }; }
    if (path.endsWith('/query')) return new Promise(resolve => pending.push({ resolve, body: jobs.get(options.body.version) }));
  });
  ui.control.restore({ ...ui.control.capture(), view: 'transitionProbability' }); ui.control.sync(ui.state); await tick();
  ui.control.sync({ ...ui.state, baselineAt: timeline[1], stocks: [{ key: '000001' }] }); await tick();
  const data = comparisonStatsResult(pending[1].body);
  const emptyGroup = () => ({ cohortTotal: 0, eligible: 0, missing: 0, counts: { up: 0, down: 0, flat: 0 },
    rates: { up: null, down: null, flat: null }, reasons: {} });
  Object.assign(data.beforeGroups, { up: 0, down: 0, flat: 0, missing: data.scopeTotal,
    reasons: { '缺少行情': data.scopeTotal } });
  data.series.forEach(point => { if (point.groups) point.groups = { up: emptyGroup(), down: emptyGroup() }; });
  data.horizons.forEach(row => row.at = null);
  data.horizons.forEach(row => row.groups = { up: emptyGroup(), down: emptyGroup() });
  pending[1].resolve(data); await tick();
  assert.match(ui.root.querySelector('[data-cstats-table]').textContent, /未到期/);
  assert.match(ui.root.querySelector('[data-cstats-table]').textContent, /—/);
  assert.match(ui.readout.querySelector('[data-cstats-side-detail]').textContent, /未到期.*—/s);
  pending[0].resolve(comparisonStatsResult(pending[0].body)); await tick();
  assert.match(ui.root.querySelector('[data-cstats-status]').textContent, /1个去重对象/);
  const before = ui.requests.length;
  ui.control.sync({ ...ui.state, stale: true });
  ui.root.querySelector('[data-cstats-series]').click(); ui.change('view', 'direction');
  assert.equal(ui.control.capture().view, 'transitionProbability'); assert.equal(ui.requests.length, before);
});

test('old configurations retain their windows and visibility while new records settings and colors are filled', t => {
  const { api } = setup(t), old = api.defaults();
  old.windows = [1, 3, 6, 10, 20]; old.view = 'changeBins'; old.hiddenSeries.changeBins = ['0'];
  delete old.records; delete old.windowColors; delete old.hiddenWindows;
  const migrated = api.validate(old);
  assert.deepEqual(Array.from(migrated.windows), old.windows);
  assert.equal(migrated.view, old.view); assert.deepEqual(Array.from(migrated.hiddenSeries.changeBins), ['0']);
  assert.deepEqual(Array.from(migrated.records.windows), [5, 20, 60]);
  assert.equal(new Set(Object.values(migrated.windowColors)).size, Object.keys(migrated.windowColors).length);
  for (const records of [{ windows: [] }, { windows: [0] }, { windows: [3841] }, { windows: [1.2] }, { windows: Array.from({ length: 9 }, (_, i) => i + 1) }]) {
    assert.throws(() => api.validate({ ...old, records }), /新高新低/);
  }
  assert.deepEqual(Array.from(api.validate({ ...old, records: { windows: [60, 5, 5, 20] } }).records.windows), [5, 20, 60]);
  assert.throws(() => api.validate({ ...old, hiddenWindows: { records: ['3841'] } }), /图例/);
  assert.throws(() => api.validate({ ...old, windowColors: { 5: 'red;bad' } }), /颜色/);
});

test('layout order and view-specific parameters apply only on submission and preserve results on invalid drafts', async t => {
  const ui = setup(t), { root, control, window, requests } = ui;
  control.sync(ui.state); await tick(); await tick();
  const children = [...root.children];
  const position = selector => { let element = root.querySelector(selector); while (element.parentElement !== root) element = element.parentElement; return children.indexOf(element); };
  assert.ok(position('.comparison-stats-plot') < position('.comparison-stats-legend'));
  assert.ok(position('.comparison-stats-legend') < position('.comparison-stats-tabs'));
  assert.ok(position('.comparison-stats-tabs') < position('form'));
  assert.ok(position('form') < position('[data-cstats-reading]'));
  assert.equal(root.querySelector('form').hidden, false);
  const mode = root.querySelector('[data-cstats-mode]'), before = requests.length;
  mode.value = 'relative'; mode.dispatchEvent(new window.Event('change'));
  assert.equal(control.capture().comparisonMode, 'fixed'); assert.equal(requests.length, before);
  root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true })); await tick(); await tick();
  assert.equal(control.capture().comparisonMode, 'relative');
  ui.change('view', 'records'); await tick(); await tick();
  assert.ok([...root.querySelectorAll('[data-cstats-metric]')].every(field => field.hidden));
  assert.equal(root.querySelector('[data-cstats-transition-fields]').hidden, true);
  assert.equal(root.querySelector('[data-cstats-window-fields]').hidden, false);
  assert.equal(root.querySelector('[data-cstats-custom]').getAttribute('aria-label'), '统计自定义K线根数');
  const table = root.querySelector('[data-cstats-table]').textContent, count = requests.length;
  while (root.querySelector('[data-cstats-remove]')) root.querySelector('[data-cstats-remove]').click();
  root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  assert.match(root.querySelector('[data-cstats-error]').textContent, /新高新低/);
  assert.equal(root.querySelector('[data-cstats-table]').textContent, table); assert.equal(requests.length, count);
  assert.deepEqual(Array.from(control.capture().records.windows), [5, 20, 60]);
});

test('window colors survive insertion, sorting, deletion and scheme restoration independently of records windows', async t => {
  const ui = setup(t), { control, root, window } = ui;
  control.restore({ ...control.capture(), view: 'records' }); control.sync(ui.state); await tick(); await tick();
  const colors = control.capture().windowColors;
  root.querySelector('[data-cstats-custom]').value = '7'; root.querySelector('[data-cstats-add]').click();
  root.querySelector('[data-cstats-remove="20"]').click();
  root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true })); await tick(); await tick();
  const saved = control.capture();
  assert.deepEqual(Array.from(saved.records.windows), [5, 7, 60]);
  assert.deepEqual(Array.from(saved.windows), [1, 3, 5, 10, 20]);
  for (const [n, color] of Object.entries(colors)) assert.equal(saved.windowColors[n], color);
  assert.equal(Object.values(colors).includes(saved.windowColors[7]), false);
  ui.change('view', 'direction'); control.restore(saved); await tick(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(control.capture())), JSON.parse(JSON.stringify(saved)));
  const button = root.querySelector('[data-cstats-window-series="7"]');
  assert.equal(button.style.borderColor, root.querySelector('[data-cstats-remove="7"]').style.borderColor);
});

test('two legend levels preserve focus, drafts, jobs, raw readings and record axis including all hidden', async t => {
  let params;
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) { params = options.body; return { id: 'records', status: 'complete' }; }
    if (path.endsWith('/query')) {
      const data = comparisonStatsResult(params);
      data.series.forEach(point => point.windows.forEach((row, i) => { row.counts = { high: i ? 0 : 1, low: 0 }; row.rates = { high: i ? 0 : 50, low: 0 }; }));
      return data;
    }
  });
  const { control, root, window, requests } = ui;
  control.restore({ ...control.capture(), view: 'records' }); control.sync(ui.state); await tick(); await tick();
  assert.match(root.querySelector('[data-cstats-table]').textContent, /50.00%/);
  assert.ok(ui.drawing().labels.some(label => label[0] === '50%')); assert.equal(ui.drawing().strokes.length, 9);
  root.querySelector('[data-cstats-custom]').value = 'wrong draft';
  root.querySelector('[data-cstats-remove="20"]').click();
  const before = requests.length, labels = [...ui.drawing().labels];
  const first = root.querySelector('[data-cstats-window-series="5"]'); first.focus(); first.click();
  assert.equal(window.document.activeElement, first); assert.equal(first.getAttribute('aria-pressed'), 'false');
  assert.match(first.textContent, /已隐藏/); assert.equal(ui.drawing().strokes.length, 7);
  assert.deepEqual(ui.drawing().labels, labels);
  root.querySelector('[data-cstats-series="low"]').click(); assert.equal(ui.drawing().strokes.length, 5);
  root.querySelector('[data-cstats-window-series="20"]').click(); root.querySelector('[data-cstats-window-series="60"]').click();
  assert.equal(ui.drawing().strokes.length, 3); assert.equal(requests.length, before);
  assert.equal(root.querySelector('[data-cstats-remove="20"]'), null);
  assert.match(root.querySelector('[data-cstats-table]').textContent, /50.00%/);
  const saved = control.capture(); control.restore(saved); await tick(); await tick();
  assert.equal(requests.length, before);
  root.querySelector('[data-cstats-show-all]').click(); assert.equal(ui.drawing().strokes.length, 9);
  assert.deepEqual(Array.from(control.capture().hiddenWindows.records), []); assert.deepEqual(Array.from(control.capture().hiddenSeries.records), []);
  assert.equal(requests.length, before);
});

test('records validate independent overlapping rates, identity and missing counts and break lines at zero eligible', async t => {
  const mutations = [data => data.algorithmVersion--, data => data.reference = '000002', data => data.codes.reverse(),
    data => data.windows.reverse(), data => data.series.reverse(), data => data.adjust = 'none',
    data => data.series[0].windows[0].eligible++, data => data.series[0].windows[0].missing++,
    data => data.series[0].windows[0].counts.high++, data => data.series[0].windows[0].rates.low = 50,
    data => data.series[0].windows[0].reasons = { wrong: 1 }];
  for (const mutate of mutations) {
    let params;
    const ui = setup(t, (path, options) => {
      if (path.endsWith('/jobs')) { params = options.body; return { id: 'bad', status: 'complete' }; }
      if (path.endsWith('/query')) { const data = comparisonStatsResult(params); mutate(data); return data; }
    });
    ui.control.restore({ ...ui.control.capture(), view: 'records' }); ui.control.sync(ui.state); await tick(); await tick();
    assert.match(ui.root.querySelector('[data-cstats-status]').textContent, /不一致|无效/, String(mutate));
    assert.equal(ui.root.querySelector('[data-cstats-reading]').hidden, true);
  }
  const ui = setup(t); ui.control.restore({ ...ui.control.capture(), view: 'records' }); ui.control.sync(ui.state); await tick(); await tick();
  assert.match(ui.root.querySelector('[data-cstats-table]').textContent, /100.00%/); // high and low each 100% is valid.
  let zeroParams;
  const zero = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) { zeroParams = options.body; return { id: 'zero-records', status: 'complete' }; }
    if (path.endsWith('/query')) {
      const data = comparisonStatsResult(zeroParams, 'zero-records');
      data.series.forEach(point => point.windows.forEach(row => Object.assign(row, { eligible: 0, missing: 1,
        counts: { high: 0, low: 0 }, rates: { high: null, low: null }, reasons: { '缺少行情': 1 } })));
      return data;
    }
  });
  zero.control.restore({ ...zero.control.capture(), view: 'records' });
  zero.control.sync({ ...zero.state, stocks: [{ key: '000001' }] }); await tick(); await tick();
  assert.match(zero.root.querySelector('[data-cstats-table]').textContent, /—/);
  assert.ok([...zero.readout.querySelectorAll('.comparison-stats-value b')].every(cell => cell.textContent === '—'));
  assert.equal(zero.drawing().strokes.filter(line => line.path.length).length, 3);
});

test('records reject late work after scope changes and pause during filtering without changing saved legends', async t => {
  const pending = [], jobs = new Map();
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) { const id = String(jobs.size); jobs.set(id, options.body); return { id, status: 'complete' }; }
    if (path.endsWith('/query')) return new Promise(resolve => pending.push({ resolve, body: jobs.get(options.body.version) }));
  });
  ui.control.restore({ ...ui.control.capture(), view: 'records' }); ui.control.sync(ui.state); await tick();
  ui.root.querySelector('[data-cstats-window-series="5"]').click();
  ui.control.sync({ ...ui.state, stocks: [{ key: '000002' }] }); await tick();
  pending[1].resolve(comparisonStatsResult(pending[1].body)); await tick();
  pending[0].resolve(comparisonStatsResult(pending[0].body)); await tick();
  assert.match(ui.root.querySelector('[data-cstats-status]').textContent, /1个去重对象/);
  ui.control.sync({ ...ui.state, stale: true });
  const before = ui.requests.length; ui.root.querySelector('[data-cstats-show-all]').click();
  assert.equal(ui.requests.length, before); assert.deepEqual(Array.from(ui.control.capture().hiddenWindows.records), ['5']);
});

test('record low curves are dashed and missing middle points break rather than interpolate', async t => {
  let params;
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) { params = options.body; return { id: 'gap', status: 'complete' }; }
    if (path.endsWith('/query')) {
      const data = comparisonStatsResult(params);
      data.series[1].windows.forEach(row => Object.assign(row, { eligible: 0, missing: params.codes.length,
        counts: { high: 0, low: 0 }, rates: { high: null, low: null }, reasons: { '行情缺失': params.codes.length } }));
      return data;
    }
  });
  ui.control.restore({ ...ui.control.capture(), view: 'records' });
  ui.control.sync({ ...ui.state, context: { ...ui.state.context, timeline: [...timeline, '2026-01-05 11:00'] } }); await tick(); await tick();
  const lines = ui.drawing().strokes.slice(3);
  assert.equal(lines.length, 6); assert.ok(lines.every(line => line.path.length === 2));
  assert.equal(lines.filter(line => line.dash.length).length, 3);
  for (let i = 0; i < lines.length; i += 2) assert.equal(lines[i].color, lines[i + 1].color);
  ui.control.cursor(1, true);
  assert.match(ui.root.querySelector('[data-cstats-table]').textContent, /—/);
  assert.match(ui.root.querySelector('[data-cstats-reasons]').textContent, /行情缺失/);
});

test('hover values, counts, markers and mobile selection follow the exact shared timestamp without requests', async t => {
  let params;
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) { params = options.body; return { id: 'hover', status: 'complete' }; }
    if (path.endsWith('/query')) {
      const data = comparisonStatsResult(params), rows = data.series[0].windows;
      rows[0].counts = { high: 1, low: 2 }; rows[0].rates = { high: 50, low: 100 };
      Object.assign(rows[1], { eligible: 1, missing: 1, counts: { high: 0, low: 1 }, rates: { high: 0, low: 100 }, reasons: { '历史不足': 1 } });
      Object.assign(rows[2], { eligible: 0, missing: 2, counts: { high: 0, low: 0 }, rates: { high: null, low: null }, reasons: { '历史不足': 2 } });
      return data;
    }
  });
  const { root, control } = ui;
  control.restore({ ...control.capture(), view: 'records' }); control.sync(ui.state); await tick(); await tick();
  const before = ui.requests.length, canvas = root.querySelector('.comparison-stats-canvas');
  assert.equal(root.querySelector('[data-cstats-tooltip]').hidden, true);
  control.cursor(0, false);
  assert.equal(root.querySelector('[data-cstats-tooltip]').hidden, false);
  assert.match(root.querySelector('[data-cstats-tooltip]').textContent, /2026-01-05 10:00.*光标读数/);
  assert.match(root.querySelector('[data-cstats-tooltip]').textContent, /50.00%1项.*100.00%2项/);
  assert.match(root.querySelector('[data-cstats-tooltip]').textContent, /60根有效 0 · 缺失 2.*—0项/);
  assert.equal(root.querySelector('[data-cstats-cursor-date]').textContent, timeline[0]);
  assert.match(root.querySelector('[data-cstats-reading-at]').textContent, /10:00光标读数/);
  assert.match(root.querySelector('[data-cstats-reading-detail]').textContent, /50.00%1项.*100.00%2项/);
  assert.equal(canvas.getContext('2d').arcs.length, 4);
  assert.deepEqual(canvas.getContext('2d').arcs.map(arc => arc[1]), [108, 32, 184, 32]);
  ui.resize(390); root.querySelector('[data-cstats-reading-window="20"]').click();
  assert.match(root.querySelector('[data-cstats-current]').textContent, /01-05 10:0020根.*0.00%0项.*100.00%1项/);
  assert.match(root.querySelector('[data-cstats-reading-summary]').textContent, /有效 1 · 缺失 1/);
  control.cursor(1, true);
  assert.match(root.querySelector('[data-cstats-tooltip]').textContent, /10:30.*已固定/);
  assert.equal(canvas.getContext('2d').arcs.length, 6);
  control.cursor(null, false);
  assert.equal(root.querySelector('[data-cstats-tooltip]').hidden, true);
  assert.equal(root.querySelector('[data-cstats-cursor-date]').hidden, true);
  assert.match(root.querySelector('[data-cstats-current]').textContent, /01-05 10:30/);
  assert.equal(ui.requests.length, before);
  control.sync({ ...ui.state, stale: true });
  assert.equal(root.querySelector('[data-cstats-current]').hidden, true);
  assert.equal(root.querySelector('[data-cstats-tooltip]').hidden, true);
});

test('cursor markers honor both legend levels while raw tooltip readings and draft remain intact', async t => {
  const ui = setup(t), { root, control } = ui;
  control.restore({ ...control.capture(), view: 'records' }); control.sync(ui.state); await tick(); await tick();
  control.cursor(0, true);
  const drawing = root.querySelector('.comparison-stats-canvas').getContext('2d'), before = ui.requests.length;
  assert.equal(drawing.arcs.length, 6);
  root.querySelector('[data-cstats-remove="20"]').click(); root.querySelector('[data-cstats-custom]').value = '8';
  root.querySelector('[data-cstats-parameters]').click(); root.querySelector('[data-cstats-parameters]').click();
  assert.equal(root.querySelector('[data-cstats-custom]').value, '8'); assert.equal(root.querySelector('[data-cstats-remove="20"]'), null);
  assert.equal(root.querySelector('[data-cstats-parameters]').getAttribute('aria-controls'), root.querySelector('form').id);
  root.querySelector('[data-cstats-window-series="20"]').click(); assert.equal(drawing.arcs.length, 4);
  root.querySelector('[data-cstats-series="low"]').click(); assert.equal(drawing.arcs.length, 2);
  assert.match(root.querySelector('[data-cstats-tooltip]').textContent, /20根（已隐藏）/);
  assert.match(root.querySelector('[data-cstats-tooltip]').textContent, /新低（已隐藏）100.00%2项/);
  root.querySelector('[data-cstats-show-all]').click(); assert.equal(drawing.arcs.length, 6);
  assert.equal(root.querySelector('[data-cstats-custom]').value, '8'); assert.equal(root.querySelector('[data-cstats-remove="20"]'), null);
  assert.equal(ui.requests.length, before);
});

test('transition hover keeps fixed horizons separate and bins tooltip identifies its selected window', async t => {
  const ui = setup(t), { control, root } = ui;
  control.restore({ ...control.capture(), view: 'transitionProbability' }); control.sync(ui.state); await tick(); await tick();
  const fixed = root.querySelector('[data-cstats-table]').textContent, before = ui.requests.length;
  control.cursor(0, false);
  assert.match(root.querySelector('[data-cstats-tooltip]').textContent, /0轴及之前不统计/);
  control.cursor(1, false);
  assert.match(root.querySelector('[data-cstats-tooltip]').textContent, /前涨.*后涨100.00%1项.*前跌/);
  assert.equal(root.querySelector('.comparison-stats-canvas').getContext('2d').arcs.length, 4);
  assert.equal(root.querySelector('[data-cstats-table]').textContent, fixed); assert.equal(ui.requests.length, before);
  control.restore({ ...control.capture(), view: 'changeBins', comparisonMode: 'relative', windows: [1, 3], change: { ...control.capture().change, bins: Array.from({ length: 15 }, (_, i) => i) } });
  await tick(); await tick(); control.cursor(0, false);
  root.querySelector('[data-cstats-reading-window="3"]').click();
  assert.equal(root.querySelectorAll('[data-cstats-tooltip] .comparison-stats-tooltip-row').length, 1);
  assert.match(root.querySelector('[data-cstats-tooltip]').textContent, /3日.*≥ 14%/);
  assert.equal(root.querySelectorAll('[data-cstats-tooltip] .comparison-stats-cursor-value').length, 16);
  assert.equal(root.querySelector('[data-cstats-tooltip]').classList.contains('has-many-bins'), true);
});

test('bin colors match chart, legends, tooltip and readings with semantic custom boundaries', async t => {
  let params;
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) { params = options.body; return { id: 'colors', version: 'colors', status: 'complete' }; }
    if (path.endsWith('/query')) {
      const data = comparisonStatsResult(params);
      for (const point of data.series) for (const row of point.windows) {
        row.bins = row.bins.map((_, i, bins) => Math.floor(row.eligible / bins.length) + (i < row.eligible % bins.length ? 1 : 0));
        row.rates.bins = row.bins.map(n => n / row.eligible * 100);
      }
      return data;
    }
  });
  const { root, control } = ui;
  control.restore({ ...control.capture(), view: 'changeBins', comparisonMode: 'relative', windows: [5] });
  control.sync({ ...ui.state, stocks: Array.from({ length: 8 }, (_, i) => ({ key: String(i) })) }); await tick(); await tick();
  control.cursor(0, false);
  const expected = ['#27866e', '#43a58a', '#72bea8', '#a6d7c8', '#e4b8b1', '#d8978d', '#c86f69', '#b94d57'];
  assert.deepEqual([...new Set(ui.drawing().fills.map(fill => fill.color))], expected);
  const swatchColors = selector => [...root.querySelectorAll(selector)].map(node => {
    const color = node.getAttribute('style').match(/(?:^|;)background:([^;]+)/)[1];
    return color.startsWith('#') ? 'rgb(' + [1, 3, 5].map(start => parseInt(color.slice(start, start + 2), 16)).join(', ') + ')' : color;
  });
  const legend = swatchColors('[data-cstats-series] i');
  assert.deepEqual(swatchColors('[data-cstats-table] tbody .comparison-stats-bin-swatch'), legend);
  assert.deepEqual(swatchColors('[data-cstats-tooltip] .comparison-stats-bin-swatch'), legend);
  assert.deepEqual(swatchColors('[data-cstats-reading-detail] .comparison-stats-bin-swatch'), legend);
  assert.equal(root.querySelectorAll('[data-cstats-tooltip] .comparison-stats-cursor-value').length, 8);
  assert.equal(root.querySelectorAll('[data-cstats-current] .comparison-stats-cursor-value').length, 0);
  assert.match(root.querySelector('[data-cstats-current]').textContent, /5日光标读数/);
  control.restore({ ...control.capture(), view: 'changeBins', change: { ...control.capture().change, bins: [-3, 3] } });
  assert.equal(swatchColors('[data-cstats-series] i')[1], 'rgb(157, 174, 183)'); // A bin crossing zero is neutral.
  control.restore({ ...control.capture(), view: 'amplitudeBins' }); await tick(); await tick(); control.cursor(0, false);
  assert.deepEqual([...new Set(ui.drawing().fills.map(fill => fill.color))], ['#315e73', '#427d91', '#5a9baa', '#7cb6bf', '#a2cfd3', '#c5e5e5']);
  control.restore({ ...control.capture(), amplitude: { ...control.capture().amplitude, bins: Array.from({ length: 15 }, (_, i) => i + 1) } });
  const colors = swatchColors('[data-cstats-series] i');
  assert.equal(colors.length, 16); assert.equal(new Set(colors).size, 16);
  const sums = colors.map(color => color.match(/\d+/g).reduce((sum, n) => sum + Number(n), 0));
  assert.ok(sums.every((sum, i) => !i || sum > sums[i - 1]));
});

test('bin matrix and mobile rows preserve zero eligibility, baselines, focus and raw hidden readings', async t => {
  let params;
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) { params = options.body; return { id: 'matrix', version: 'matrix', status: 'complete' }; }
    if (path.endsWith('/query')) {
      const data = comparisonStatsResult(params);
      data.series.forEach(point => {
        const row = point.windows[1]; row.eligible = 0; row.missing = data.scopeTotal; row.flat = 0;
        row.baselineAt = '2025-12-30 15:00'; row.reasons = { '缺少因子': data.scopeTotal };
        row.direction = { up: 0, down: 0, flat: 0 }; row.thresholds = { greater: 0, less: 0 }; row.bins = row.bins.map(() => 0);
        row.rates = { direction: { up: null, down: null, flat: null }, thresholds: { greater: null, less: null }, bins: row.bins.map(() => null) };
      }); return data;
    }
  });
  const { root, control, requests } = ui;
  control.restore({ ...control.capture(), view: 'changeBins', comparisonMode: 'relative', windows: [1, 3] });
  control.sync(ui.state); await tick(); await tick(); control.cursor(0, true);
  const table = root.querySelector('[data-cstats-table]');
  assert.equal(table.querySelectorAll('tbody tr').length, 8); assert.equal(table.querySelectorAll('thead th').length, 3);
  assert.equal(table.querySelectorAll('[data-cstats-bin-window="3"] b').length, 8);
  assert.ok([...table.querySelectorAll('[data-cstats-bin-window="3"] b')].every(cell => cell.textContent === '—'));
  assert.match(table.querySelector('tfoot').textContent, /2025-12-30 15:00.*有效 0 \/ 缺失 2.*缺少因子 2项/);
  const before = requests.length, bars = JSON.stringify(ui.drawing().fills);
  root.querySelector('[data-cstats-change-bins]').value = 'illegal draft';
  const button = table.querySelector('[data-cstats-reading-window="3"]'); button.focus(); button.click();
  assert.equal(ui.window.document.activeElement.dataset.cstatsReadingWindow, '3');
  assert.equal(table.querySelectorAll('tbody .is-selected').length, 8);
  assert.equal(JSON.stringify(ui.drawing().fills), bars); assert.equal(requests.length, before);
  ui.resize(390);
  assert.equal(root.querySelectorAll('[data-cstats-bin-row]').length, 8);
  assert.match(root.querySelector('[data-cstats-reading-detail]').textContent, /2025-12-30 15:00.*—0项.*缺少因子 2项/);
  assert.ok([...root.querySelectorAll('.comparison-stats-bin-track i')].every(bar => bar.style.width === '0%'));
  [...root.querySelectorAll('[data-cstats-series]')].forEach(legend => legend.click());
  assert.equal(ui.drawing().fills.length, 0);
  assert.match(root.querySelector('[data-cstats-table]').textContent, /已隐藏.*100.00%/);
  root.querySelector('[data-cstats-show-all]').click();
  assert.equal(root.querySelector('[data-cstats-change-bins]').value, 'illegal draft'); assert.equal(requests.length, before);
});

test('threshold views open inline controls, apply only valid drafts and retain editable window drafts', async t => {
  const ui = setup(t), { root, control, requests } = ui;
  control.sync(ui.state); await tick(); await tick();
  root.querySelector('[data-cstats-parameters]').click();
  ui.change('view', 'changeThreshold');
  assert.equal(root.querySelector('[data-cstats-form]').hidden, false);
  assert.equal(root.querySelector('[data-cstats-change-greater]').disabled, false);
  assert.equal(root.querySelector('[data-cstats-amplitude-greater]').disabled, true);
  let before = requests.length;
  root.querySelector('[data-cstats-change-greater]').value = '9'; root.querySelector('[data-cstats-change-less]').value = '-4';
  ui.change('view', 'changeThreshold'); // Re-selecting the view must not clear unapplied input.
  assert.equal(root.querySelector('[data-cstats-change-greater]').value, '9'); assert.equal(requests.length, before);
  const submit = () => root.querySelector('form').dispatchEvent(new ui.window.Event('submit', { cancelable: true }));
  submit(); await tick(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(control.capture().change.thresholds)), { greater: 9, less: -4 });
  root.querySelector('[data-cstats-parameters]').click(); ui.change('view', 'amplitudeThreshold'); await tick(); await tick();
  assert.equal(root.querySelector('[data-cstats-form]').hidden, false);
  assert.equal(root.querySelector('[data-cstats-algorithm]').disabled, false);
  before = requests.length;
  const saved = JSON.stringify(control.capture()), table = root.querySelector('[data-cstats-table]').textContent;
  root.querySelector('[data-cstats-amplitude-greater]').value = '-1'; submit();
  assert.match(root.querySelector('[data-cstats-error]').textContent, /非负/);
  assert.equal(JSON.stringify(control.capture()), saved); assert.equal(root.querySelector('[data-cstats-table]').textContent, table); assert.equal(requests.length, before);
  root.querySelector('[data-cstats-amplitude-greater]').value = '8'; root.querySelector('[data-cstats-amplitude-less]').value = '4';
  root.querySelector('[data-cstats-algorithm]').value = 'mean'; submit(); await tick(); await tick();
  assert.equal(control.capture().amplitudeAlgorithm, 'mean');
  assert.deepEqual(JSON.parse(JSON.stringify(control.capture().amplitude.thresholds)), { greater: 8, less: 4 });
  ui.change('mode', 'relative'); await tick(); await tick();
  root.querySelector('[data-cstats-custom-toggle]').click(); root.querySelector('[data-cstats-custom]').value = '7';
  assert.equal(root.querySelector('[data-cstats-custom-toggle]').getAttribute('aria-expanded'), 'true');
  root.querySelector('[data-cstats-series]').click();
  assert.equal(root.querySelector('[data-cstats-custom]').value, '7');
  const restore = control.capture(); control.restore(restore); await tick(); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(control.capture())), JSON.parse(JSON.stringify(restore)));
});

test('each window color applies to threshold bars, legends and readings without recalculating or losing data and cursor', async t => {
  const ui = setup(t), { root, readout, control, window, requests } = ui;
  control.restore({ ...control.capture(), view: 'changeThreshold', comparisonMode: 'relative', windows: [10, 20] });
  control.sync(ui.state); await tick(); await tick(); control.cursor(0, true);
  const before = requests.length, saved = control.capture(), paths = solidBoxes(ui).map(item => item.path);
  const table = root.querySelector('[data-cstats-table]').textContent;
  const input10 = root.querySelector('[data-cstats-window-color="10"]'), input20 = root.querySelector('[data-cstats-window-color="20"]');
  input10.focus(); input10.value = '#ffbb22'; input10.dispatchEvent(new window.Event('input', { bubbles: true }));
  input20.value = '#8899ff'; input20.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.activeElement, input10);
  root.querySelector('[data-cstats-series="greater"]').click();
  ui.change('view', 'changeThreshold');
  assert.equal(input10.value, '#ffbb22'); assert.equal(control.capture().windowColors['10'], saved.windowColors['10']);
  const submit = () => root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  root.querySelector('[data-cstats-change-greater]').value = ''; submit();
  assert.match(root.querySelector('[data-cstats-error]').textContent, /阈值/);
  assert.equal(control.capture().windowColors['10'], saved.windowColors['10']);
  assert.equal(input10.value, '#ffbb22'); assert.equal(requests.length, before);
  root.querySelector('[data-cstats-change-greater]').value = saved.change.thresholds.greater;
  root.querySelector('[data-cstats-show-all]').click(); submit();
  assert.equal(requests.length, before);
  assert.deepEqual({ ...control.capture().windowColors }, { ...saved.windowColors, 10: '#ffbb22', 20: '#8899ff' });
  assert.deepEqual(solidBoxes(ui).map(item => item.path), paths);
  assert.deepEqual(solidBoxes(ui).map(item => item.color), timeline.flatMap(() => ['#ffbb22', '#ffbb22', '#8899ff', '#8899ff']));
  assert.deepEqual(ui.drawing().fills.map(item => item.color), timeline.flatMap(() => ['#ef657326', '#39bd8b26', '#ef657326', '#39bd8b26']));
  assert.equal(root.querySelector('[data-cstats-table]').textContent, table);
  assert.match(readout.querySelector('[data-cstats-side-at]').textContent, /2026-01-05 10:00.*已固定/);
  for (const container of [root.querySelector('[data-cstats-reading-detail]'), readout.querySelector('[data-cstats-side-detail]')]) {
    assert.ok([...container.querySelectorAll('.comparison-stats-value')].every(node => node.style.color === 'rgb(255, 187, 34)'));
  }
  assert.deepEqual([...root.querySelectorAll('[data-cstats-window-series] i')].map(node => node.getAttribute('style')), ['background:#ffbb22', 'background:#8899ff']);
  assert.deepEqual([...root.querySelectorAll('[data-cstats-table] tbody tr')].map(row => [...row.querySelectorAll('.comparison-stats-value')].map(node => node.style.color)),
    [['rgb(255, 187, 34)', 'rgb(255, 187, 34)'], ['rgb(136, 153, 255)', 'rgb(136, 153, 255)']]);
  assert.deepEqual([...new Set([...root.querySelectorAll('[data-cstats-tooltip] .comparison-stats-cursor-value')].map(node => node.style.getPropertyValue('--series-color')))], ['#ffbb22', '#8899ff']);
  root.querySelector('[data-cstats-reading-window="20"]').click();
  assert.ok([...readout.querySelectorAll('[data-cstats-side-detail] .comparison-stats-value')].every(node => node.style.color === 'rgb(136, 153, 255)'));
  assert.equal(requests.length, before);
});

function thresholdSeriesUi(t, samples, initial = {}) {
  let params;
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) { params = options.body; return { id: 'threshold-series', status: 'complete' }; }
    if (path.endsWith('/query')) {
      const data = comparisonStatsResult(params);
      data.series.forEach((point, i) => point.windows.forEach((row, w) => {
        const sample = samples[i][w], eligible = sample === null ? 0 : sample.eligible ?? params.codes.length;
        const direction = { up: eligible, down: 0, flat: 0 };
        const thresholds = { greater: sample?.greater ?? 0, less: sample?.less ?? 0 };
        const bins = row.bins.map((_, index) => index ? 0 : eligible);
        const rates = counts => Object.fromEntries(Object.entries(counts).map(([key, n]) => [key, eligible ? n / eligible * 100 : null]));
        Object.assign(row, { eligible, missing: params.codes.length - eligible, flat: 0, direction, thresholds, bins,
          reasons: eligible ? {} : { '行情缺失': params.codes.length },
          rates: { direction: rates(direction), thresholds: rates(thresholds), bins: Object.values(rates(bins)) } });
      }));
      return data;
    }
  });
  ui.state.stocks = Array.from({ length: 10 }, (_, i) => ({ key: String(i + 1).padStart(6, '0') }));
  ui.state.context = { ...ui.state.context, timeline: samples.map((_, i) => new Date(Date.UTC(2026, 0, 5, 10, i)).toISOString().slice(0, 16).replace('T', ' ')) };
  ui.state.baselineAt = ui.state.context.timeline[0];
  ui.control.restore({ ...ui.control.capture(), view: 'changeThreshold', ...initial });
  return ui;
}
const dashedBoxes = ui => ui.drawing().strokes.filter(line => line.dash.length && line.path.length === 1 && line.path[0].length === 4);
const solidBoxes = ui => ui.drawing().strokes.filter(line => !line.dash.length && line.path.length === 1 && line.path[0].length === 4);
const closeTo = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

test('comparison time slots reserve both endpoints and share pointer and zoom coordinates', t => {
  const { api } = setup(t);
  for (const width of [280, 390, 800, 1440]) for (const length of [1, 2, 10, 800, 12000]) {
    const geo = api.timeGeometry(width, length);
    assert.ok(geo.x(0) > geo.left); assert.ok(geo.x(length - 1) < geo.right);
    for (const i of [0, Math.floor(length / 2), length - 1]) {
      assert.equal(geo.indexAt(geo.x(i)), i); closeTo(geo.fractionAt(geo.x(i)), (i + .5) / length);
    }
    assert.equal(geo.indexAt(geo.left), 0); assert.equal(geo.indexAt(geo.right), length - 1);
    assert.equal(geo.indexAt(geo.left - 1), null); assert.equal(geo.indexAt(geo.right + 1), null);
    assert.equal(geo.fractionAt(NaN), null);
  }
  assert.equal(api.timeGeometry(800, 0).indexAt(100), null);
});

test('statistics subchart height drags, persists, and resets without new jobs', async t => {
  const ui = setup(t), { root, control, window } = ui;
  const plot = root.querySelector('.comparison-stats-plot'), handle = root.querySelector('[data-cstats-height-resize]');
  let rectHeight = 220;
  plot.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: rectHeight, right: 800, bottom: rectHeight });
  control.sync(ui.state); await tick(); await tick();
  const before = ui.requests.length;
  const pointer = (type, y) => {
    const event = new window.MouseEvent(type, { clientY: y, button: 0, bubbles: true, cancelable: true });
    Object.defineProperty(event, 'pointerId', { value: 7 });
    return event;
  };
  handle.dispatchEvent(pointer('pointerdown', 100));
  window.dispatchEvent(pointer('pointermove', 180));
  window.dispatchEvent(pointer('pointerup', 180));
  assert.equal(plot.dataset.plotHeight, '300');
  assert.equal(handle.getAttribute('aria-valuenow'), '300');
  assert.equal(ui.drawing().fills.length > 0, true);
  assert.equal(window.localStorage.getItem('kline30.comparison-stats-height.v1'), '300');
  handle.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  assert.equal(plot.dataset.plotHeight, '320');
  handle.dispatchEvent(new window.MouseEvent('dblclick', { button: 0, bubbles: true, cancelable: true }));
  assert.equal(plot.dataset.plotHeight, 'default');
  assert.equal(window.localStorage.getItem('kline30.comparison-stats-height.v1'), null);
  assert.equal(ui.requests.length, before);
});

test('statistics cursor paints and clears a horizontal dashed crosshair at pointer height', async t => {
  const ui = setup(t), { root, control, window } = ui;
  control.sync(ui.state); await tick(); await tick();
  const canvas = root.querySelector('.comparison-stats-canvas');
  canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 220, right: 800, bottom: 220 });
  const x = ui.api.timeGeometry(800, 2).x(1);
  canvas.dispatchEvent(new window.MouseEvent('pointermove', { clientX: x, clientY: 75, bubbles: true, cancelable: true }));
  control.cursor(1, false);
  const drawing = canvas.getContext('2d');
  const horizontal = drawing.strokes.find(stroke => stroke.dash.length === 2 && stroke.path.length === 2
    && stroke.path[0][1] === stroke.path[1][1]);
  assert.ok(horizontal);
  assert.equal(horizontal.path[0][0], 66);
  assert.equal(horizontal.path[1][0], 784);
  assert.equal(horizontal.path[0][1], 75);
  assert.deepEqual(horizontal.dash, [2, 4]);
  canvas.dispatchEvent(new window.MouseEvent('pointerleave'));
  control.cursor(null, false);
  assert.equal(canvas.getContext('2d').strokes.some(stroke => stroke.dash.length === 2 && stroke.path.length === 2
    && stroke.path[0][1] === stroke.path[1][1]), false);
});

test('statistics chart backgrounds mark global highest and lowest visible columns', async t => {
  let params;
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) {
      params = options.body;
      return { id: 'extrema-background', version: 'extrema-background', status: 'complete' };
    }
    if (path.endsWith('/query')) {
      const data = comparisonStatsResult(params, options.body.version);
      const samples = [{ high: 4, low: 1 }, { high: 6, low: 3 }, { high: 3, low: 0 }];
      data.series.forEach((point, i) => point.windows.forEach(row => {
        row.eligible = 6; row.missing = 0; row.reasons = {};
        row.counts = { high: samples[i].high, low: samples[i].low };
        row.rates = { high: samples[i].high / 6 * 100, low: samples[i].low / 6 * 100 };
      }));
      return data;
    }
  });
  ui.state.stocks = Array.from({ length: 6 }, (_, i) => ({ key: String(i + 1).padStart(6, '0') }));
  ui.state.context = { ...ui.state.context, timeline: ['2026-01-05 10:00', '2026-01-05 10:30', '2026-01-05 11:00'] };
  ui.control.restore({ ...ui.control.capture(), view: 'records' });
  ui.control.sync(ui.state); await tick(); await tick(); ui.resize(800); await tick();
  const geo = ui.api.timeGeometry(800, 3);
  const high = ui.root.querySelector('[data-cstats-extrema-background="high"]');
  const low = ui.root.querySelector('[data-cstats-extrema-background="low"]');
  assert.ok(high); assert.ok(low);
  closeTo(Number(high.getAttribute('x')) + Number(high.getAttribute('width')) / 2, geo.x(1));
  closeTo(Number(low.getAttribute('x')) + Number(low.getAttribute('width')) / 2, geo.x(2));
  assert.match(ui.root.querySelector('.comparison-stats-legend-actions').textContent, /红背景＝最高.*绿背景＝最低.*金背景＝短\/长周期命中数环比反向/);
  assert.match(ui.root.querySelector('.comparison-stats-canvas').getAttribute('aria-label'), /红色背景为可见最高值.*绿色背景为可见最低值/);
});

test('opposite short and long window count changes paint background bands and explain the conflict', async t => {
  let params;
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) {
      params = options.body;
      return { id: 'count-conflict', version: 'count-conflict', status: 'complete' };
    }
    if (path.endsWith('/query')) {
      const data = comparisonStatsResult(params, options.body.version);
      const direction = (up, down) => ({ up, down, flat: 0 });
      const set = (point, window, up, down) => {
        const row = point.windows.find(item => item.window === window);
        row.eligible = 2; row.missing = 0; row.direction = direction(up, down); row.flat = 0;
        row.rates.direction = { up: up * 50, down: down * 50, flat: 0 };
      };
      set(data.series[0], 5, 1, 1); set(data.series[0], 20, 1, 1);
      set(data.series[1], 5, 2, 0); set(data.series[1], 20, 0, 2);
      return data;
    }
  });
  ui.control.restore({ ...ui.control.capture(), view: 'direction', comparisonMode: 'relative', windows: [5, 20] });
  ui.control.sync(ui.state);
  await tick(); await tick();
  ui.resize(800); await tick();
  const conflictFill = ui.drawing().fills.find(fill => fill.color === '#e6b34d24'
    && fill.path.some(path => path.length === 4 && path[1] === 22 && path[3] === 164));
  assert.ok(conflictFill, 'the conflicting time slot has a chart background band');
  const conflict = ui.root.querySelector('[data-cstats-count-conflict]');
  assert.equal(conflict.hidden, false);
  assert.match(conflict.textContent, /金色背景.*2026-01-05 10:30.*短5日与长20日.*上涨.*短\+1 \/ 长−1/);
  assert.match(ui.root.querySelector('.comparison-stats-legend-actions').textContent, /短\/长周期命中数环比反向/);
});

test('both threshold layouts paint complete first and last columns even in dense narrow charts', async t => {
  const scenarios = [{ length: 1, width: 280, windows: [1, 3, 5, 10, 20, 30, 60, 120] },
    { length: 2, width: 800, windows: [10, 20] }, { length: 10, width: 280, windows: [1, 3, 5, 10, 20, 30, 60, 120] },
    { length: 800, width: 280, windows: [1, 3, 5, 10, 20, 30, 60, 120] }, { length: 800, width: 800, windows: [10, 20] }];
  for (const changeThresholdLayout of ['grouped', 'overlay']) for (const { length, width, windows } of scenarios) {
    const samples = Array.from({ length }, () => windows.map(() => ({ greater: 3, less: 2 })));
    const ui = thresholdSeriesUi(t, samples, { comparisonMode: 'relative', windows, changeThresholdLayout });
    const canvas = ui.root.querySelector('.comparison-stats-canvas'); canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width, height: 220 });
    ui.control.sync(ui.state); await tick(); await tick(); ui.resize(width);
    const geo = ui.api.timeGeometry(width, length), outlines = solidBoxes(ui);
    assert.ok(outlines.length > 0);
    for (const box of outlines) {
      const rect = box.path[0];
      assert.ok(rect[0] - .5 >= geo.left - 1e-8, `left clipping: ${changeThresholdLayout}, ${length}, ${width}`);
      assert.ok(rect[0] + rect[2] + .5 <= geo.right + 1e-8, `right clipping: ${changeThresholdLayout}, ${length}, ${width}`);
    }
    const center = boxes => boxes.reduce((sum, box) => sum + box.path[0][0] + box.path[0][2] / 2, 0) / boxes.length;
    closeTo(center(outlines.slice(0, windows.length * 2)), geo.x(0));
    closeTo(center(outlines.slice(-windows.length * 2)), geo.x(length - 1));
    canvas.dispatchEvent(new ui.window.MouseEvent('pointermove', { clientX: geo.right - 1 }));
    assert.equal(ui.cursors.at(-1)[0], length - 1);
    canvas.dispatchEvent(new ui.window.MouseEvent('pointermove', { clientX: geo.left + 1 }));
    assert.equal(ui.cursors.at(-1)[0], 0);
  }
});

test('threshold layout migrates to grouped and validates saved overlay choices', t => {
  const { api } = setup(t), legacy = api.defaults();
  assert.equal(legacy.changeThresholdLayout, 'grouped'); delete legacy.changeThresholdLayout;
  assert.equal(api.validate(legacy).changeThresholdLayout, 'grouped');
  assert.equal(api.validate({ ...legacy, changeThresholdLayout: 'overlay' }).changeThresholdLayout, 'overlay');
  for (const changeThresholdLayout of [null, '', 'stacked', 1, false]) {
    assert.throws(() => api.validate({ ...legacy, changeThresholdLayout }), /涨跌阈值柱形模式无效/);
  }
});

test('threshold delta effects migrate to the original style and validate both choices', t => {
  const { api } = setup(t), legacy = api.defaults();
  assert.equal(legacy.changeThresholdDeltaStyle, 'gain-solid'); delete legacy.changeThresholdDeltaStyle;
  assert.equal(api.validate(legacy).changeThresholdDeltaStyle, 'gain-solid');
  assert.equal(api.validate({ ...legacy, changeThresholdDeltaStyle: 'gain-dashed' }).changeThresholdDeltaStyle, 'gain-dashed');
  for (const changeThresholdDeltaStyle of [null, '', 'off', true, 1]) {
    assert.throws(() => api.validate({ ...legacy, changeThresholdDeltaStyle }), /涨跌阈值环比效果无效/);
  }
});

test('reversed threshold effects dash only the gains and fill the losses in both layouts', async t => {
  for (const changeThresholdLayout of ['grouped', 'overlay']) {
    const ui = thresholdSeriesUi(t, [
      [{ greater: 2, less: 4 }, { greater: 4, less: 2 }], [{ greater: 4, less: 2 }, { greater: 2, less: 4 }]
    ], { comparisonMode: 'relative', windows: [10, 20], changeThresholdLayout, changeThresholdDeltaStyle: 'gain-dashed', windowColors: { 10: '#ffbb22', 20: '#8899ff' } });
    ui.control.sync(ui.state); await tick(); await tick();
    const gains = dashedBoxes(ui), losses = ui.drawing().fills.filter(fill => fill.color.length === 7);
    assert.equal(gains.length, 2); assert.equal(losses.length, 2);
    const up = gains.find(box => box.color === '#ffbb22'), down = gains.find(box => box.color === '#8899ff');
    closeTo(up.path[0][1], 77.6); closeTo(up.path[0][3], 15.2);
    closeTo(down.path[0][1], 123.2); closeTo(down.path[0][3], 15.2);
    const upLoss = losses.find(fill => fill.color === '#8899ff'), downLoss = losses.find(fill => fill.color === '#ffbb22');
    closeTo(upLoss.path[0][1], 77.6); closeTo(upLoss.path[0][3], 15.2);
    closeTo(downLoss.path[0][1], 123.2); closeTo(downLoss.path[0][3], 15.2);
    const retained = solidBoxes(ui).filter(box => box.color === up.color && box.path[0][0] === up.path[0][0] && box.path[0][1] < 108);
    assert.equal(retained.length, 1); closeTo(retained[0].path[0][1], 92.8); closeTo(retained[0].path[0][3], 15.2);
    assert.ok(solidBoxes(ui).some(box => box.color === upLoss.color && box.path[0][0] === upLoss.path[0][0] && Math.abs(box.path[0][1] - upLoss.path[0][1]) < 1e-8));
    if (changeThresholdLayout === 'overlay') {
      const paints = ui.drawing().paints.filter(paint => paint.path.length === 1 && paint.path[0].length === 4 && paint.path[0][0] === up.path[0][0]);
      const firstOutline = paints.findIndex(paint => paint.kind === 'stroke');
      assert.ok(firstOutline > 0); assert.ok(paints.slice(firstOutline).every(paint => paint.kind === 'stroke'));
    }
    assert.equal(ui.drawing().dash.length, 0);
  }
});

test('delta effect switching preserves drafts, pinned readings, window choices and statistics jobs', async t => {
  const ui = thresholdSeriesUi(t, [[{ greater: 2, less: 4 }, { greater: 4, less: 2 }], [{ greater: 4, less: 2 }, { greater: 2, less: 4 }]], {
    comparisonMode: 'relative', windows: [10, 20], changeThresholdLayout: 'overlay'
  });
  const { root, control, window } = ui;
  control.sync(ui.state); await tick(); await tick(); control.cursor(1, true);
  root.querySelector('[data-cstats-reading-window="20"]').click(); root.querySelector('[data-cstats-window-series="10"]').click();
  root.querySelector('[data-cstats-change-greater]').value = ''; root.querySelector('[data-cstats-custom]').value = '13';
  const color = root.querySelector('[data-cstats-window-color="10"]'); color.value = '#abcdef'; color.dispatchEvent(new window.Event('input', { bubbles: true }));
  const before = ui.requests.length, original = JSON.stringify(ui.drawing().paints), reading = root.querySelector('[data-cstats-reading-detail]').innerHTML;
  const select = root.querySelector('[data-cstats-delta-style]'); select.focus();
  const choose = value => { select.value = value; select.dispatchEvent(new window.Event('change', { bubbles: true })); };
  choose('gain-dashed');
  assert.equal(window.document.activeElement, select); assert.equal(control.capture().changeThresholdDeltaStyle, 'gain-dashed');
  assert.equal(control.capture().changeThresholdLayout, 'overlay'); assert.deepEqual(Array.from(control.capture().hiddenWindows.changeThreshold), ['10']);
  assert.equal(root.querySelector('[data-cstats-change-greater]').value, ''); assert.equal(root.querySelector('[data-cstats-custom]').value, '13');
  assert.equal(color.value, '#abcdef'); assert.equal(root.querySelector('[data-cstats-reading-detail]').innerHTML, reading);
  assert.match(ui.readout.textContent, /已固定/); assert.equal(ui.requests.length, before);
  choose('gain-solid'); assert.equal(JSON.stringify(ui.drawing().paints), original); assert.equal(ui.requests.length, before);
  choose('gain-dashed'); const saved = control.capture(); control.restore(saved); await tick(); await tick();
  assert.equal(select.value, 'gain-dashed'); assert.equal(ui.requests.length, before);
  control.sync({ ...ui.state, stale: true }); choose('gain-solid'); assert.equal(control.capture().changeThresholdDeltaStyle, 'gain-dashed');
  control.sync(ui.state); await tick(); await tick(); ui.change('view', 'direction');
  assert.equal(root.querySelector('[data-cstats-plot-actions]').hidden, true);
  choose('gain-solid'); assert.equal(control.capture().changeThresholdDeltaStyle, 'gain-dashed');
});

test('reversed effects handle zero, missing and equal shares without invented deltas', async t => {
  for (const changeThresholdLayout of ['grouped', 'overlay']) {
    const ui = thresholdSeriesUi(t, [[null, { greater: 2, less: 3 }], [{ greater: 0, less: 0 }, { greater: 0, less: 0 }],
      [{ greater: 2, less: 3 }, { greater: 2, less: 3 }], [{ greater: 2, less: 3 }, { greater: 2, less: 3 }]], {
      comparisonMode: 'relative', windows: [10, 20], changeThresholdLayout, changeThresholdDeltaStyle: 'gain-dashed'
    });
    ui.control.sync(ui.state); await tick(); await tick();
    const gains = dashedBoxes(ui), losses = ui.drawing().fills.filter(fill => fill.color.length === 7);
    assert.equal(gains.length, 4); assert.equal(losses.length, 2);
    assert.ok(gains.every(box => box.path[0][3] > 0)); assert.ok(losses.every(fill => fill.path[0][3] > 0));
    const before = ui.requests.length;
    for (const button of ui.root.querySelectorAll('[data-cstats-window-series]')) button.click();
    assert.equal(ui.drawing().fills.length, 0); assert.equal(dashedBoxes(ui).length, 0); assert.equal(solidBoxes(ui).length, 0);
    ui.root.querySelector('[data-cstats-show-all]').click(); assert.equal(dashedBoxes(ui).length, 4); assert.equal(ui.requests.length, before);
  }
});

test('overlay periods keep all four true endpoints in equal-width columns with one tint per side', async t => {
  const ui = thresholdSeriesUi(t, [[{ greater: 3, less: 2 }, { greater: 4, less: 1 }]], {
    comparisonMode: 'relative', windows: [10, 20], changeThresholdLayout: 'overlay', windowColors: { 10: '#ffbb22', 20: '#8899ff' }
  });
  ui.control.sync(ui.state); await tick(); await tick();
  const outlines = solidBoxes(ui), fills = ui.drawing().fills;
  assert.equal(outlines.length, 4); assert.equal(fills.length, 2);
  assert.deepEqual(outlines.map(box => box.color), ['#8899ff', '#8899ff', '#ffbb22', '#ffbb22']);
  assert.equal(new Set(outlines.map(box => box.path[0][0])).size, 1);
  assert.equal(new Set(outlines.map(box => box.path[0][2])).size, 1);
  [[77.6, 30.4], [108, 7.6], [85.2, 22.8], [108, 15.2]].forEach(([y, height], i) => {
    closeTo(outlines[i].path[0][1], y); closeTo(outlines[i].path[0][3], height);
  });
  assert.deepEqual(fills.map(fill => fill.color), ['#ef657326', '#39bd8b26']);
  closeTo(fills[0].path[0][3], 30.4); closeTo(fills[1].path[0][3], 15.2);
  assert.deepEqual([...ui.root.querySelectorAll('[data-cstats-table] .comparison-stats-value b')].map(node => node.textContent), ['30.00%', '20.00%', '40.00%', '10.00%']);
  assert.match(ui.root.querySelector('[data-cstats-order]').textContent, /同中心等宽/);
  const before = ui.requests.length;
  ui.root.querySelector('[data-cstats-window-series="20"]').click();
  assert.equal(solidBoxes(ui).length, 2); closeTo(ui.drawing().fills[0].path[0][3], 22.8);
  assert.equal(ui.requests.length, before);
});

test('overlay fills precede all period outlines while gains and losses stay independent', async t => {
  const ui = thresholdSeriesUi(t, [
    [{ greater: 1, less: 4 }, { greater: 2, less: 1 }],
    [{ greater: 4, less: 2 }, { greater: 3, less: 0 }]
  ], { comparisonMode: 'relative', windows: [10, 20], changeThresholdLayout: 'overlay', windowColors: { 10: '#ffbb22', 20: '#8899ff' } });
  ui.control.sync(ui.state); await tick(); await tick();
  const gains = ui.drawing().fills.filter(fill => fill.color.length === 7), losses = dashedBoxes(ui);
  assert.deepEqual(gains.map(fill => fill.color), ['#8899ff', '#ffbb22']);
  closeTo(gains[0].path[0][1], 85.2); closeTo(gains[0].path[0][3], 7.6);
  closeTo(gains[1].path[0][1], 77.6); closeTo(gains[1].path[0][3], 22.8);
  assert.equal(losses.length, 2);
  closeTo(losses[0].path[0][1], 108); closeTo(losses[0].path[0][3], 7.6);
  closeTo(losses[1].path[0][1], 123.2); closeTo(losses[1].path[0][3], 15.2);
  const paints = ui.drawing().paints.filter(paint => paint.path.length === 1 && paint.path[0].length === 4 && paint.path[0][0] === gains[0].path[0][0]);
  const firstOutline = paints.findIndex(paint => paint.kind === 'stroke');
  assert.ok(firstOutline > 0); assert.ok(paints.slice(firstOutline).every(paint => paint.kind === 'stroke'));
  assert.equal(ui.drawing().dash.length, 0);
});

test('threshold layout switching preserves drafts, selection, pin, focus and jobs and restores grouped geometry', async t => {
  const ui = thresholdSeriesUi(t, [[{ greater: 3, less: 2 }, { greater: 4, less: 1 }]], { comparisonMode: 'relative', windows: [10, 20] });
  const { root, control, window, requests } = ui;
  control.sync(ui.state); await tick(); await tick(); control.cursor(0, true);
  root.querySelector('[data-cstats-reading-window="20"]').click();
  root.querySelector('[data-cstats-series="less"]').click();
  root.querySelector('[data-cstats-change-greater]').value = '';
  root.querySelector('[data-cstats-custom]').value = '13';
  const color = root.querySelector('[data-cstats-window-color="10"]'); color.value = '#abcdef'; color.dispatchEvent(new window.Event('input', { bubbles: true }));
  const before = requests.length, grouped = JSON.stringify(ui.drawing().strokes), reading = ui.readout.textContent;
  const overlay = root.querySelector('[data-cstats-threshold-layout="overlay"]'); overlay.focus(); overlay.click();
  assert.equal(window.document.activeElement, overlay); assert.equal(overlay.getAttribute('aria-pressed'), 'true');
  assert.equal(control.capture().changeThresholdLayout, 'overlay');
  assert.equal(root.querySelector('[data-cstats-change-greater]').value, ''); assert.equal(root.querySelector('[data-cstats-custom]').value, '13');
  assert.equal(color.value, '#abcdef'); assert.deepEqual(Array.from(control.capture().hiddenSeries.changeThreshold), ['less']);
  assert.equal(ui.readout.textContent, reading); assert.match(ui.readout.textContent, /已固定/);
  root.querySelector('[data-cstats-threshold-layout="grouped"]').click();
  assert.equal(JSON.stringify(ui.drawing().strokes), grouped); assert.equal(requests.length, before);
  overlay.click(); const saved = control.capture(); control.restore(saved); await tick(); await tick();
  assert.equal(overlay.getAttribute('aria-pressed'), 'true'); assert.equal(requests.length, before);
  control.sync({ ...ui.state, stale: true }); root.querySelector('[data-cstats-threshold-layout="grouped"]').click();
  assert.equal(control.capture().changeThresholdLayout, 'overlay');
  control.sync(ui.state); await tick(); await tick();
  ui.change('view', 'direction'); assert.equal(root.querySelector('[data-cstats-layout-controls]').hidden, true);
  root.querySelector('[data-cstats-threshold-layout="grouped"]').click(); assert.equal(control.capture().changeThresholdLayout, 'overlay');
});

test('overlay periods retain missing gaps, zero values and independent legend visibility', async t => {
  const ui = thresholdSeriesUi(t, [
    [{ greater: 4, less: 2 }, null], [null, { greater: 0, less: 0 }], [{ greater: 1, less: 3 }, { greater: 1, less: 3 }]
  ], { comparisonMode: 'relative', windows: [10, 20], changeThresholdLayout: 'overlay' });
  ui.control.sync(ui.state); await tick(); await tick();
  assert.equal(solidBoxes(ui).length, 6); assert.equal(dashedBoxes(ui).length, 0);
  assert.equal(ui.drawing().fills.filter(fill => fill.color.length === 9).length, 4);
  assert.equal(ui.drawing().fills.filter(fill => fill.color.length === 7).length, 2);
  const before = ui.requests.length;
  for (const button of ui.root.querySelectorAll('[data-cstats-window-series]')) button.click();
  assert.equal(ui.drawing().fills.length, 0); assert.equal(solidBoxes(ui).length, 0); assert.equal(ui.drawing().strokes.length, 5);
  ui.root.querySelector('[data-cstats-show-all]').click(); assert.equal(solidBoxes(ui).length, 6); assert.equal(ui.requests.length, before);
});

test('fixed and single-period threshold charts keep their geometry when switching layout', async t => {
  for (const comparisonMode of ['fixed', 'relative']) {
    const ui = thresholdSeriesUi(t, [[{ greater: 2, less: 3 }], [{ greater: 4, less: 1 }]], { comparisonMode, windows: [10] });
    ui.control.sync(ui.state); await tick(); await tick();
    const before = ui.requests.length, fills = JSON.stringify(ui.drawing().fills), outlines = JSON.stringify(solidBoxes(ui));
    ui.root.querySelector('[data-cstats-threshold-layout="overlay"]').click();
    assert.equal(JSON.stringify(ui.drawing().fills), fills); assert.equal(JSON.stringify(solidBoxes(ui)), outlines);
    assert.equal(ui.requests.length, before);
  }
});

test('overlay dense sampling still compares each period with its preceding original point', async t => {
  const samples = Array.from({ length: 800 }, () => [{ greater: 5, less: 0 }, { greater: 2, less: 0 }]);
  [8, 6, 7, 9].forEach((greater, i) => { samples[i][0] = { greater, less: 0 }; });
  const ui = thresholdSeriesUi(t, samples, { comparisonMode: 'relative', windows: [10, 20], changeThresholdLayout: 'overlay' });
  ui.control.sync(ui.state); await tick(); await tick();
  const fills = ui.drawing().fills.filter(fill => fill.color.length === 7), losses = dashedBoxes(ui), outlines = solidBoxes(ui);
  assert.equal(outlines.length, 800); assert.equal(fills.length, 1); assert.equal(losses.length, 1);
  closeTo(fills[0].path[0][1], 54.8); closeTo(fills[0].path[0][3], 7.6);
  closeTo(losses[0].path[0][1], 39.6); closeTo(losses[0].path[0][3], 30.4);
  assert.equal(losses[0].path[0][0], outlines[4].path[0][0]); assert.equal(outlines[4].path[0][0], outlines[5].path[0][0]);
});

test('threshold bars default to hollow solid outlines, fill only gains and outline losses with dashes', async t => {
  const ui = thresholdSeriesUi(t, [
    [{ greater: 4, less: 6 }, { greater: 7, less: 1 }],
    [{ greater: 6, less: 4 }, { greater: 5, less: 3 }],
    [{ greater: 6, less: 4 }, { greater: 5, less: 3 }],
    [{ greater: 0, less: 0 }, { greater: 0, less: 0 }]
  ], { comparisonMode: 'relative', windows: [10, 20], windowColors: { 10: '#ffbb22', 20: '#8899ff' } });
  const { root, control, requests } = ui;
  control.sync(ui.state); await tick(); await tick();
  const fills = ui.drawing().fills.filter(fill => fill.color.length === 7), boxes = dashedBoxes(ui), outlines = solidBoxes(ui);
  assert.equal(outlines.length, 12); assert.equal(fills.length, 2); assert.equal(boxes.length, 6);
  assert.deepEqual(ui.drawing().fills.filter(fill => fill.color.length === 9 && fill.color !== '#e6b34d24').map(fill => fill.color),
    Array.from({ length: 6 }, () => ['#ef657326', '#39bd8b26']).flat());
  for (let i = 0; i < outlines.length; i += 2) {
    const up = outlines[i].path[0], down = outlines[i + 1].path[0];
    assert.equal(up[0], down[0]); assert.equal(up[2], down[2]);
    closeTo(up[1] + up[3], 108); assert.equal(down[1], 108);
  }
  assert.ok(outlines[0].path[0][0] + outlines[0].path[0][2] < outlines[2].path[0][0]);
  // First points and unchanged shares remain hollow; only the two increases receive a fill.
  assert.deepEqual(fills.map(fill => fill.color), ['#ffbb22', '#8899ff']);
  closeTo(fills[0].path[0][1], 62.4); closeTo(fills[0].path[0][3], 15.2);
  closeTo(fills[1].path[0][1], 115.6); closeTo(fills[1].path[0][3], 15.2);
  assert.equal(fills[0].path[0][0], outlines[4].path[0][0]);
  assert.equal(fills[1].path[0][0], outlines[7].path[0][0]);
  [[77.6, 30.4], [108, 45.6], [54.8, 53.2], [108, 7.6]].forEach(([y, height], i) => {
    closeTo(outlines[i].path[0][1], y); closeTo(outlines[i].path[0][3], height);
  });
  // Decreases extend only from the current share to the preceding share, including drops to zero.
  const expected = [
    [1, 0, '#ffbb22', 138.4, 15.2], [1, 1, '#8899ff', 54.8, 15.2],
    [3, 0, '#ffbb22', 62.4, 45.6], [3, 0, '#ffbb22', 108, 30.4],
    [3, 1, '#8899ff', 70, 38], [3, 1, '#8899ff', 108, 22.8]
  ];
  const geo = ui.api.timeGeometry(800, 4), step = (geo.right - geo.left) / 4 * .85 / 2, bw = step * .8;
  boxes.forEach((box, i) => {
    const [point, window, color, y, height] = expected[i], rect = box.path[0];
    assert.equal(box.color, color); assert.deepEqual(box.dash, [3, 3]);
    closeTo(rect[0], geo.x(point) + (window - .5) * step - bw / 2); closeTo(rect[2], bw);
    closeTo(rect[1], y); closeTo(rect[3], height);
  });
  assert.equal(ui.drawing().dash.length, 0);
  control.cursor(1, true);
  const before = requests.length;
  const currentValues = [...root.querySelectorAll('[data-cstats-reading-detail] .comparison-stats-value b')].map(node => node.textContent);
  assert.deepEqual(currentValues, ['60.00%', '40.00%']);
  assert.match(root.querySelector('[data-cstats-method-text]').textContent, /默认柱体为空心实线/);
  assert.match(root.querySelector('[data-cstats-method-text]').textContent, /空心虚线/);
  root.querySelector('[data-cstats-series="greater"]').click(); assert.equal(dashedBoxes(ui).length, 3);
  root.querySelector('[data-cstats-window-series="10"]').click(); assert.equal(dashedBoxes(ui).length, 1);
  root.querySelector('[data-cstats-series="less"]').click(); assert.equal(dashedBoxes(ui).length, 0);
  root.querySelector('[data-cstats-show-all]').click(); assert.equal(dashedBoxes(ui).length, 6);
  assert.equal(requests.length, before);
  ui.change('view', 'direction'); assert.equal(dashedBoxes(ui).length, 0);
  assert.ok(ui.drawing().strokes.slice(0, 5).every(line => line.dash.length === 0));
  ui.change('view', 'amplitudeThreshold'); await tick(); await tick();
  assert.equal(dashedBoxes(ui).length, 0);
});

test('fixed threshold bars stop comparisons at missing points and compare rates rather than counts', async t => {
  const ui = thresholdSeriesUi(t, [
    [{ greater: 4, less: 6 }], [null], [{ greater: 2, less: 3 }],
    [{ greater: 0, less: 0 }], [{ greater: 2, less: 3 }], [{ greater: 2, less: 3, eligible: 5 }]
  ]);
  ui.control.sync(ui.state); await tick(); await tick();
  const boxes = dashedBoxes(ui), fills = ui.drawing().fills.filter(fill => fill.color.length === 7);
  assert.equal(solidBoxes(ui).length, 8); assert.equal(fills.length, 4); assert.equal(boxes.length, 2);
  // No comparison to the first point across the gap; the only losses are the later drop to zero.
  closeTo(boxes[0].path[0][1], 92.8); closeTo(boxes[0].path[0][3], 15.2);
  closeTo(boxes[1].path[0][1], 108); closeTo(boxes[1].path[0][3], 22.8);
  const geo = ui.api.timeGeometry(800, 6), bw = (geo.right - geo.left) / 6 * .85 * .8;
  closeTo(boxes[0].path[0][0], geo.x(3) - bw / 2); closeTo(boxes[1].path[0][0], geo.x(3) - bw / 2);
  closeTo(fills[2].path[0][1], 77.6); closeTo(fills[2].path[0][3], 15.2);
  closeTo(fills[3].path[0][1], 130.8); closeTo(fills[3].path[0][3], 22.8);
  ui.control.cursor(1, true);
  assert.ok([...ui.root.querySelectorAll('[data-cstats-reading-detail] .comparison-stats-value b')].every(node => node.textContent === '—'));
  ui.control.cursor(5, true);
  assert.deepEqual([...ui.root.querySelectorAll('[data-cstats-reading-detail] .comparison-stats-value b')].map(node => node.textContent), ['40.00%', '60.00%']);
});

test('dense threshold charts compare with the preceding original point instead of the preceding sampled bar', async t => {
  const samples = Array.from({ length: 800 }, () => [{ greater: 5, less: 0 }]);
  [8, 6, 7, 9].forEach((greater, i) => { samples[i] = [{ greater, less: 0 }]; });
  const ui = thresholdSeriesUi(t, samples);
  ui.control.sync(ui.state); await tick(); await tick();
  assert.equal(solidBoxes(ui).length, 400); // Every other point is drawn at the default 800px width.
  const fills = ui.drawing().fills.filter(fill => fill.color.length === 7);
  assert.equal(fills.length, 1);
  closeTo(fills[0].path[0][1], 54.8); closeTo(fills[0].path[0][3], 7.6);
  const boxes = dashedBoxes(ui);
  assert.equal(boxes.length, 1);
  assert.equal(boxes[0].path[0][0], solidBoxes(ui)[2].path[0][0]);
  closeTo(boxes[0].path[0][1], 39.6); closeTo(boxes[0].path[0][3], 30.4);
});

test('window color drafts survive adding, removing and sorting windows and stay independent of the fixed color', async t => {
  const ui = setup(t), { root, control, window } = ui;
  control.restore({ ...control.capture(), view: 'changeThreshold', comparisonMode: 'relative', windows: [10, 20] });
  const edit = (n, value) => { const input = root.querySelector(`[data-cstats-window-color="${n}"]`); input.value = value; input.dispatchEvent(new window.Event('input', { bubbles: true })); };
  edit(10, '#ffbb22'); edit(20, '#8899ff');
  root.querySelector('[data-cstats-custom]').value = '7'; root.querySelector('[data-cstats-add]').click();
  root.querySelector('[data-cstats-remove="10"]').click(); root.querySelector('[data-cstats-window="10"]').click();
  assert.deepEqual([...root.querySelectorAll('[data-cstats-window-color]')].map(input => input.dataset.cstatsWindowColor), ['7', '10', '20']);
  assert.equal(root.querySelector('[data-cstats-window-color="10"]').value, '#ffbb22');
  const submit = () => root.querySelector('form').dispatchEvent(new window.Event('submit', { cancelable: true }));
  submit(); control.sync(ui.state); await tick(); await tick();
  const saved = control.capture();
  assert.equal(saved.windowColors['20'], '#8899ff');
  const mode = root.querySelector('[data-cstats-mode]'); mode.value = 'fixed'; mode.dispatchEvent(new window.Event('change'));
  assert.equal(root.querySelector('[data-cstats-fixed-color]').disabled, false);
  assert.ok([...root.querySelectorAll('[data-cstats-window-color]')].every(input => input.disabled));
  const fixed = root.querySelector('[data-cstats-fixed-color]'); fixed.value = '#33bb88'; fixed.dispatchEvent(new window.Event('input', { bubbles: true }));
  submit(); await tick(); await tick();
  assert.equal(control.capture().windowColors.fixed, '#33bb88'); assert.equal(control.capture().windowColors['10'], '#ffbb22');
  control.restore(saved); await tick(); await tick();
  assert.equal(root.querySelector('[data-cstats-window-color="10"]').value, '#ffbb22');
  assert.equal(root.querySelector('[data-cstats-window-color="20"]').value, '#8899ff');
  assert.equal(root.querySelector('[data-cstats-fixed-color]').disabled, true);
});

function changingUi(t, values, initial = {}, total = 20) {
  const jobs = new Map();
  const ui = setup(t, (path, options) => {
    if (path.endsWith('/jobs')) {
      const id = 'changes-' + jobs.size; jobs.set(id, options.body);
      return { id, version: id, status: 'complete' };
    }
    if (!path.endsWith('/query')) return;
    const body = jobs.get(options.body.version), data = comparisonStatsResult(body, options.body.version);
    const fill = (row, spec, transition = false) => {
      const eligible = spec.eligible ?? (transition ? row.cohortTotal : total);
      const up = eligible ? spec.up : 0, down = eligible ? spec.down || 0 : 0, flat = eligible - up - down;
      row.eligible = eligible; row.missing = (transition ? row.cohortTotal : total) - eligible;
      row.reasons = row.missing ? { '测试缺失': row.missing } : {};
      const rate = counts => Object.fromEntries(Object.entries(counts).map(([key, count]) => [key, eligible ? count / eligible * 100 : null]));
      if (transition) { row.counts = { up, down, flat }; row.rates = rate(row.counts); return; }
      if (body.analysis === 'records') { row.counts = { high: up, low: down }; row.rates = rate(row.counts); return; }
      row.flat = flat; row.direction = { up, down, flat }; row.thresholds = { greater: up, less: down };
      row.bins = Array(body.bins.length + 1).fill(0); row.bins[0] = up; row.bins[1] = down; row.bins[2] = flat;
      row.rates = { direction: rate(row.direction), thresholds: rate(row.thresholds), bins: row.bins.map(count => eligible ? count / eligible * 100 : null) };
    };
    data.series.forEach((point, i) => {
      if (body.analysis === 'transition') Object.values(point.groups || {}).forEach(row => fill(row, values[i], true));
      else point.windows.forEach(row => fill(row, values[i]));
    });
    return data;
  });
  const times = values.map((_, i) => `2026-01-05 ${String(10 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`);
  ui.state.context = { ...ui.state.context, timeline: times };
  ui.state.baselineAt = times[0];
  ui.state.stocks = Array.from({ length: total }, (_, i) => ({ key: String(i + 1).padStart(6, '0') }));
  ui.control.restore({ ...ui.control.capture(), ...initial });
  return ui;
}

test('change alerts migrate defaults and reject invalid units and limits', t => {
  const { api } = setup(t), legacy = api.defaults(); delete legacy.changeAlert;
  assert.deepEqual(JSON.parse(JSON.stringify(api.validate(legacy).changeAlert)), { enabled: true, points: 5 });
  for (const changeAlert of [null, false, {}, { enabled: 1, points: 5 }, ...[0, -.1, .001, 101, NaN, Infinity, '5'].map(points => ({ enabled: true, points }))]) {
    assert.throws(() => api.validate({ ...legacy, changeAlert }), /0.01—100个百分点/);
  }
});

test('period changes use percentage points and counts, support zero and preserve missing endpoints', t => {
  const { api } = setup(t), previous = { value: 0, count: 0, eligible: 10 };
  const delta = api.periodChange({ value: 50, count: 10, eligible: 20 }, previous, '2026-01-05 10:00');
  assert.equal(delta.points, 50); assert.equal(delta.count, 10); assert.equal(delta.eligible, 10);
  assert.equal(api.periodChange(previous, previous, 'previous').points, 0);
  assert.equal(api.periodChange(previous, previous).reason, '无上一时点');
  assert.equal(api.periodChange(previous, { value: null, count: 0, eligible: 0 }, 'previous').reason, '上期无有效数据');
  assert.equal(api.periodChange({ value: null, count: 0, eligible: 0 }, previous, 'previous').reason, '本期无有效数据');
});

test('all seven views show adjacent changes, counts and large warnings in readouts and tooltips', async t => {
  for (const view of ['direction', 'changeThreshold', 'changeBins', 'amplitudeThreshold', 'amplitudeBins', 'records', 'transitionProbability']) {
    const ui = changingUi(t, [{ up: 5, down: 5 }, { up: 6, down: 4 }, { up: 9, down: 1 }], { view });
    ui.control.sync(ui.state); await tick(); await tick(); ui.control.cursor(2, true);
    const delta = view === 'transitionProbability' ? 30 : 15;
    for (const area of [ui.root.querySelector(view === 'transitionProbability' ? '[data-cstats-transition-cursor]' : '[data-cstats-reading]'), ui.readout, ui.root.querySelector('[data-cstats-tooltip]')]) {
      assert.ok(area.querySelector(`[data-change-points="${delta}"]`), `${view}: missing ${delta} pp`);
      assert.match(area.textContent, /命中 \+3项/);
      assert.match(area.textContent, /大幅变化/);
    }
    assert.equal(ui.root.querySelector('[data-cstats-change-alert-summary]').hidden, false);
    if (view === 'transitionProbability') assert.equal(ui.root.querySelector('[data-cstats-reading-detail] [data-cstats-change]'), null, 'fixed horizons have no time-to-time comparison');
  }
});

test('first points and gaps cannot invent changes or skip an unavailable previous point', async t => {
  const ui = changingUi(t, [{ up: 5 }, { up: 0, eligible: 0 }, { up: 15 }]);
  ui.control.sync(ui.state); await tick(); await tick();
  for (const [index, reason] of [[0, '无上一时点'], [1, '本期无有效数据'], [2, '上期无有效数据']]) {
    ui.control.cursor(index, true);
    assert.match(ui.root.querySelector('[data-cstats-reading-detail]').textContent, new RegExp(reason));
    assert.equal(ui.root.querySelector('[data-cstats-change-alert-summary]').hidden, true);
    assert.equal(ui.root.querySelector('[data-cstats-reading-detail] [data-change-points]'), null);
  }
});

test('a visible first candle compares with its preceding full-time-axis point', async t => {
  const ui = changingUi(t, [{ up: 1 }, { up: 6 }, { up: 9 }], { view: 'changeThreshold' });
  ui.state.context.statisticsTimeline = [...ui.state.context.timeline];
  ui.state.context.timeline = ui.state.context.timeline.slice(-1);
  ui.control.sync(ui.state); await tick(); await tick(); ui.control.cursor(0, true);
  assert.ok(ui.root.querySelector('[data-cstats-reading-detail] [data-change-points="15"]'));
  assert.match(ui.root.querySelector('[data-cstats-reading-note]').textContent, /2026-01-05 10:30/);
});

test('changed denominators explain count and eligibility deltas and equal shares are not a large move', async t => {
  for (const up of [5, 10]) {
    const ui = changingUi(t, [{ up: 5, eligible: 10 }, { up, eligible: 20 }]);
    ui.control.sync(ui.state); await tick(); await tick();
    const change = ui.root.querySelector(`[data-cstats-reading-detail] [data-change-points="${up === 5 ? -25 : 0}"]`);
    assert.ok(change); assert.match(change.textContent, /有效 \+10项/);
    assert.match(change.textContent, up === 5 ? /命中 0项/ : /命中 \+5项/);
    assert.equal(ui.root.querySelector('[data-cstats-change-alert-summary]').hidden, up === 10);
  }
});

test('alert thresholds use unrounded changes, include equality and can be disabled without requests or lost drafts', async t => {
  const ui = changingUi(t, [{ up: 10000 }, { up: 10999 }], {}, 20000), { root, control, window } = ui;
  control.sync(ui.state); await tick(); await tick(); control.cursor(1, true);
  assert.equal(root.querySelector('[data-cstats-change-alert-summary]').hidden, true, '4.995 pp rounds to 5 but is below the 5 pp threshold');
  const raw = root.querySelector('[data-cstats-reading-detail] [data-change-points]').getAttribute('data-change-points');
  const input = root.querySelector('[data-cstats-change-points]'); input.value = raw;
  root.querySelector('[data-cstats-custom]').value = '13'; root.querySelector('[data-cstats-change-bins]').value = 'unfinished';
  const before = ui.requests.length;
  input.dispatchEvent(new window.Event('change'));
  assert.equal(root.querySelector('[data-cstats-change-alert-summary]').hidden, false);
  assert.equal(root.querySelector('[data-cstats-custom]').value, '13'); assert.equal(root.querySelector('[data-cstats-change-bins]').value, 'unfinished');
  assert.match(ui.readout.textContent, /已固定/);
  input.value = '0'; input.dispatchEvent(new window.Event('change'));
  assert.equal(control.capture().changeAlert.points, Number(raw));
  assert.match(root.querySelector('[data-cstats-change-error]').textContent, /0.01—100/);
  root.querySelector('[data-cstats-change-alert]').click();
  assert.equal(root.querySelector('[data-cstats-change-alert-summary]').hidden, true);
  assert.ok(root.querySelector('[data-cstats-reading-detail] [data-cstats-change]'));
  assert.equal(control.capture().changeAlert.enabled, false); assert.equal(ui.requests.length, before);
});

test('hidden series retain their changes and warnings clear while paused or leaving the pane', async t => {
  const ui = changingUi(t, [{ up: 1 }, { up: 10 }]);
  ui.control.sync(ui.state); await tick(); await tick();
  ui.root.querySelector('[data-cstats-series="up"]').click();
  assert.match(ui.root.querySelector('[data-cstats-change-alert-summary]').textContent, /已隐藏/);
  ui.control.sync({ ...ui.state, stale: true });
  assert.equal(ui.root.querySelector('[data-cstats-change-alert-summary]').hidden, true);
  assert.equal(ui.readout.querySelector('[data-cstats-side-change-alert]').hidden, true);
  ui.control.sync(ui.state); await tick(); await tick();
  ui.control.sync({ ...ui.state, active: false });
  assert.equal(ui.root.querySelector('[data-cstats-change-alert-summary]').hidden, true);
});
