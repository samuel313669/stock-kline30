const test = require('node:test');
const assert = require('node:assert/strict');
const { fs, path, JSDOM, project, waitFor, comparisonRecentResult } = require('./ui-fixture.cjs');

function setup(t) {
  const { window } = new JSDOM('<main></main>', { runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => window.close());
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.Element.prototype.getBoundingClientRect = () => ({ width: 1100, height: 420, left: 0, top: 0 });
  const contexts = new Map(), strokes = [], images = [];
  window.HTMLCanvasElement.prototype.getContext = function () {
    if (contexts.has(this)) return contexts.get(this);
    let dash = [], points = [], stack = [];
    const drawing = Object.fromEntries(['setTransform', 'clearRect', 'fill', 'arc', 'fillText', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
    Object.assign(drawing, {
      setLineDash: value => { dash = [...value]; }, getLineDash: () => dash.slice(),
      beginPath: () => { points = []; }, moveTo: (x, y) => points.push([x, y]), lineTo: (x, y) => points.push([x, y]),
      stroke: () => strokes.push({ canvas: this, dash: dash.slice(), alpha: drawing.globalAlpha,
        width: drawing.lineWidth, color: drawing.strokeStyle, points: points.slice() }),
      drawImage: source => images.push({ canvas: this, source }),
      save: () => stack.push({ dash: dash.slice(), alpha: drawing.globalAlpha, width: drawing.lineWidth, color: drawing.strokeStyle }),
      restore: () => { const state = stack.pop(); dash = state.dash; drawing.globalAlpha = state.alpha; drawing.lineWidth = state.width; drawing.strokeStyle = state.color; }
    });
    contexts.set(this, drawing); return drawing;
  };
  for (const file of ['comparison-baseline-stats.js', 'comparison-stats.js', 'stock-comparison.js']) window.eval(fs.readFileSync(path.join(project, file), 'utf8'));
  const dates = Array.from({ length: 100 }, (_, i) => new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10));
  const context = { stockKey: '000001', stockName: '甲', period: 'day', periodLabel: '日线', adjust: 'none',
    timeline: dates.slice(20, 60).map(date => date + ' 15:00') };
  let range = { startIndex: 20, count: 40, total: 100 };
  const requests = [], root = window.document.querySelector('main');
  const module = window.createStockComparison({ root, initialKey: '000001', getContext: () => context,
    initialComparisonStats: { ...window.ComparisonStats.defaults(), enabled: false },
    getScope: () => ({ stocks: [{ key: '000001', code: '000001.SZ', name: '甲' }, { key: '000002', code: '000002.SZ', name: '乙' }], label: '测试' }),
    getChartWindow: () => range, onChartWindowChange: (startIndex, count) => {
      range = { ...range, startIndex, count }; context.timeline = dates.slice(startIndex, startIndex + count).map(date => date + ' 15:00');
    }, request: async (route, options) => {
      requests.push({ route, ...options }); const body = options.body;
      if (route === '/api/stock-comparison/recent') return comparisonRecentResult(body);
      return { baselineAt: body.baselineAt || body.timeline[0], issues: [], series: body.codes.map((key, index) => ({ key,
        segments: [body.timeline.map((_, i) => [i, i * (index + 1) / 10])], count: body.timeline.length, missing: 0,
        lastAt: body.timeline.at(-1), lastPct: (body.timeline.length - 1) / 10, meta: {} })) };
    } });
  t.after(() => module.dispose());
  const normal = () => strokes.filter(row => row.alpha === .35 && row.width === 1);
  const focused = () => strokes.filter(row => row.alpha === 1 && row.width === 2.5);
  const reset = () => { strokes.length = 0; images.length = 0; };
  return { window, root, module, contexts, strokes, images, requests, normal, focused, reset };
}
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
function pointer(ui, type, x) {
  const event = new ui.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 150, button: 0 });
  Object.defineProperty(event, 'pointerId', { value: 1 }); ui.root.querySelector('.comparison-focus').dispatchEvent(event);
}
function assertReset(ui) {
  for (const drawing of ui.contexts.values()) assert.deepEqual(drawing.getLineDash(), []);
}

test('actual curve strokes use ordinary dashes and solid highlights, and cancellation restores the dashed overview', async t => {
  const ui = setup(t); ui.module.activate(true);
  await waitFor(() => ui.root.dataset.drawn === '2' && ui.focused().length);
  assert.equal(ui.normal().length, 2);
  for (const row of ui.normal()) assert.deepEqual(row.dash, [6, 4]);
  for (const row of ui.focused()) assert.deepEqual(row.dash, []);
  assertReset(ui);
  const overview = ui.normal().map(row => ({ color: row.color, alpha: row.alpha, width: row.width }));
  ui.reset(); ui.module.highlight('000002'); await waitFor(() => ui.focused().length);
  assert.ok(ui.focused().every(row => row.dash.length === 0)); assertReset(ui);
  ui.reset(); ui.module.highlight(null); await frame(ui);
  assert.equal(ui.focused().length, 0); assertReset(ui);
  ui.module.refresh(); await waitFor(() => ui.normal().length === 2);
  assert.deepEqual(ui.normal().map(row => ({ color: row.color, alpha: row.alpha, width: row.width })), overview);
  assert.ok(ui.normal().every(row => JSON.stringify(row.dash) === '[6,4]'));
  assert.equal(ui.focused().length, 0); assertReset(ui);
});

test('pan and zoom previews retain dashed base images and solid selected strokes without intermediate requests', async t => {
  const ui = setup(t); ui.module.activate(true);
  await waitFor(() => ui.root.dataset.drawn === '2' && ui.focused().length);
  assert.ok(ui.normal().every(row => JSON.stringify(row.dash) === '[6,4]'));
  const base = ui.root.querySelector('.comparison-base'), canvas = ui.root.querySelector('.comparison-focus');
  ui.reset(); const requests = ui.requests.length;
  pointer(ui, 'pointerdown', 300); pointer(ui, 'pointermove', 500);
  await waitFor(() => ui.root.querySelector('[data-comparison-cursor]').textContent.includes('松开'));
  assert.ok(ui.images.some(row => row.source === base)); assert.ok(ui.focused().length);
  assert.ok(ui.focused().every(row => row.dash.length === 0)); assertReset(ui);
  assert.equal(ui.requests.length, requests); pointer(ui, 'pointercancel', 500); await frame(ui);
  ui.reset();
  canvas.dispatchEvent(new ui.window.WheelEvent('wheel', { deltaY: -60, ctrlKey: true, bubbles: true, cancelable: true, clientX: 400, clientY: 150 }));
  await waitFor(() => ui.root.querySelector('[data-comparison-cursor]').textContent.includes('缩放预览'));
  assert.ok(ui.images.some(row => row.source === base)); assert.ok(ui.focused().length);
  assert.ok(ui.focused().every(row => row.dash.length === 0)); assertReset(ui);
  assert.equal(ui.requests.length, requests);
  await waitFor(() => ui.normal().length >= 2 && !canvas.classList.contains('zooming') && ui.requests.length > requests
    && ui.root.getAttribute('aria-busy') === 'false');
  assert.ok(ui.normal().every(row => JSON.stringify(row.dash) === '[6,4]')); assertReset(ui);
});
