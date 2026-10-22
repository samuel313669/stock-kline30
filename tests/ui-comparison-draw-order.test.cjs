const test = require('node:test');
const assert = require('node:assert/strict');
const { fs, path, JSDOM, project, waitFor, comparisonRecentResult } = require('./ui-fixture.cjs');

const preferenceKey = 'kline30.stock-comparison-draw-order.v1';
const makeStocks = count => Array.from({ length: count }, (_, i) => ({ key: String(600000 + i), code: `${600000 + i}.SH`, name: `股票${i}` }));

function setup(t, { stocks = makeStocks(4), metrics = {}, preference, manualFrames = false, hold } = {}) {
  const { window } = new JSDOM('<main></main>', { url: 'http://localhost', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => window.close());
  if (preference !== undefined) window.localStorage.setItem(preferenceKey, preference);
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.Element.prototype.getBoundingClientRect = () => ({ width: 1100, height: 420, left: 0, top: 0 });
  const frames = new Map(), canceled = [];
  let frameId = 0, clock = 0;
  if (manualFrames) {
    window.requestAnimationFrame = callback => { frames.set(++frameId, callback); return frameId; };
    window.cancelAnimationFrame = id => { if (frames.has(id)) canceled.push(frames.get(id)); frames.delete(id); };
    Object.defineProperty(window.performance, 'now', { value: () => (clock += 10) });
  }
  const buffers = new Map(), commits = [], focusStrokes = [];
  window.HTMLCanvasElement.prototype.getContext = function () {
    if (buffers.has(this)) return buffers.get(this).drawing;
    let dash = [];
    const strokes = [], canvas = this;
    const drawing = Object.fromEntries(['setTransform', 'clearRect', 'beginPath', 'moveTo', 'lineTo', 'fill', 'arc', 'fillText', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
    drawing.setLineDash = value => { dash = [...value]; };
    drawing.stroke = () => {
      const row = { color: drawing.strokeStyle, alpha: drawing.globalAlpha, width: drawing.lineWidth, dash: [...dash] };
      strokes.push(row);
      if (canvas.classList.contains('comparison-focus') && row.alpha === 1 && row.width === 2.5) focusStrokes.push(row);
    };
    drawing.drawImage = source => {
      if (canvas.classList.contains('comparison-base')) commits.push({ source, strokes: buffers.get(source).strokes.filter(row => row.alpha === .35 && row.width === 1) });
    };
    buffers.set(canvas, { drawing, strokes }); return drawing;
  };
  for (const file of ['comparison-baseline-stats.js', 'comparison-stats.js', 'stock-comparison.js']) window.eval(fs.readFileSync(path.join(project, file), 'utf8'));
  const dates = Array.from({ length: 10 }, (_, i) => `2026-01-${String(i + 5).padStart(2, '0')} 15:00`);
  const context = { stockKey: stocks[0].key, stockName: stocks[0].name, period: 'day', periodLabel: '日线', adjust: 'qfq', timeline: dates.slice(0, 4) };
  const requests = [], root = window.document.querySelector('main');
  const result = body => ({ baselineAt: body.baselineAt || body.timeline[0], issues: [],
    series: [...body.codes].reverse().map(key => {
      const i = stocks.findIndex(stock => stock.key === key);
      return { key, segments: [body.timeline.map((_, at) => [at, at * (i + 1)])], count: body.timeline.length,
        missing: 0, lastAt: body.timeline.at(-1), lastPct: (body.timeline.length - 1) * (i + 1),
        drawMetrics: metrics[key], meta: {} };
    }), marketCaps: body.codes.filter(key => !key.startsWith('index-')).map(key => ({ key, totalMarketCap: stocks.findIndex(stock => stock.key === key) + 1 })) });
  const module = window.createStockComparison({ root, initialSelectionCleared: true, getContext: () => context,
    initialComparisonStats: { ...window.ComparisonStats.defaults(), enabled: false },
    getScope: () => ({ stocks, label: '测试' }), request: async (route, options) => {
      requests.push({ route, ...options });
      if (route === '/api/stock-comparison/recent') return comparisonRecentResult(options.body);
      const held = hold?.(options.body, result, options.signal);
      return held === undefined ? result(options.body) : held;
    } });
  t.after(() => module.dispose());
  const select = root.querySelector('[data-comparison-draw-order]');
  const choose = value => { select.value = value; select.dispatchEvent(new window.Event('change')); };
  const color = key => root.querySelector(`[data-comparison-row="${key}"] .comparison-color`).getAttribute('style').slice('background:'.length);
  const order = commit => commit.strokes.map(stroke => stocks.find(stock => color(stock.key) === stroke.color)?.key);
  const flush = () => { const batch = [...frames.values()]; frames.clear(); batch.forEach(callback => callback()); };
  const finish = async () => {
    await waitFor(() => { flush(); return root.dataset.drawn === String(stocks.length) && commits.length; });
  };
  return { window, root, module, requests, stocks, metrics, context, dates, select, choose, color, order, commits, buffers, focusStrokes, frames, canceled, flush, finish };
}

test('all three metrics control actual Canvas order for stocks and indices without changing list ranking or requesting data', async t => {
  const stocks = makeStocks(4);
  stocks[2] = { key: 'index-sh-000001', code: '000001', name: '上证指数', category: '主要指数' };
  const keys = stocks.map(row => row.key);
  const metrics = Object.fromEntries(keys.map((key, i) => [key, { maxAbsPct: [8, 2, 5, 1][i], rangePct: [1, 6, 4, 2][i], returnStdPct: [3, 2, 1, null][i] }]));
  const ui = setup(t, { stocks, metrics }); ui.module.activate(true);
  await ui.finish();
  assert.equal(ui.select.value, 'maxAbsPct');
  assert.deepEqual(ui.order(ui.commits.at(-1)), [keys[3], keys[1], keys[2], keys[0]]);
  const ranking = ui.module.sortStocks(stocks).map(row => row.key), requests = ui.requests.length;
  for (const [metric, expected] of [['rangePct', [0, 3, 2, 1]], ['returnStdPct', [3, 2, 1, 0]]]) {
    const before = ui.commits.length; ui.choose(metric);
    await waitFor(() => ui.commits.length > before);
    assert.deepEqual(ui.order(ui.commits.at(-1)), expected.map(i => keys[i]));
    assert.equal(ui.requests.length, requests);
    assert.deepEqual(ui.module.sortStocks(stocks).map(row => row.key), ranking);
    assert.equal(JSON.parse(ui.window.localStorage.getItem(preferenceKey)), metric);
    assert.ok(ui.commits.at(-1).strokes.every(stroke => JSON.stringify(stroke.dash) === '[6,4]'));
  }
  ui.module.highlight(keys[3]);
  await waitFor(() => ui.focusStrokes.length);
  assert.equal(ui.focusStrokes.at(-1).color, ui.color(keys[3]));
  assert.deepEqual(ui.focusStrokes.at(-1).dash, []);
  // The first ordinary curve is still drawn on the separate topmost focus canvas.
  assert.ok(ui.root.querySelector('.comparison-base').compareDocumentPosition(ui.root.querySelector('.comparison-focus')) & ui.window.Node.DOCUMENT_POSITION_FOLLOWING);
  ui.module.highlight(null);
  const restored = setup(t, { stocks, metrics, preference: ui.window.localStorage.getItem(preferenceKey) });
  restored.module.activate(true); await restored.finish();
  assert.equal(restored.select.value, 'returnStdPct');
  assert.deepEqual(restored.order(restored.commits.at(-1)), [keys[3], keys[2], keys[1], keys[0]]);
});

test('missing metrics draw first and equal metrics retain scope order despite reversed rows and asynchronous batches', async t => {
  const stocks = makeStocks(10), held = [];
  const metrics = Object.fromEntries(stocks.map((stock, i) => [stock.key, { maxAbsPct: i === 0 ? null : i === 3 ? '0' : i === 4 ? Infinity : i === 5 ? 0 : 1 }]));
  delete metrics[stocks[2].key];
  const ui = setup(t, { stocks, metrics, preference: '"invalid"', hold: (body, result) => new Promise(resolve => held.push(() => resolve(result(body)))) });
  ui.module.activate(true); await waitFor(() => held.length === 2);
  held[1](); await waitFor(() => ui.root.dataset.processed === '2'); held[0]();
  await ui.finish();
  assert.equal(ui.select.value, 'maxAbsPct');
  assert.deepEqual(ui.order(ui.commits.at(-1)), [0, 2, 3, 4, 5, 1, 6, 7, 8, 9].map(i => stocks[i].key));
});

test('rapid metric switches discard in-flight frame buffers and retain only the latest order', async t => {
  const stocks = makeStocks(4), metrics = Object.fromEntries(stocks.map((stock, i) => [stock.key,
    { maxAbsPct: i, rangePct: 4 - i, returnStdPct: [2, 0, 3, 1][i] }]));
  const ui = setup(t, { stocks, metrics, manualFrames: true }); ui.module.activate(true);
  await waitFor(() => ui.frames.size > 0);
  ui.flush(); // One ordinary curve per frame; the buffer is still unfinished.
  const ordinary = [...ui.buffers.values()].flatMap(row => row.strokes).filter(row => row.alpha === .35);
  assert.equal(ordinary.length, 1); assert.equal(ui.commits.length, 0);
  ui.choose('rangePct'); ui.choose('returnStdPct'); ui.choose('rangePct');
  assert.equal(ui.frames.size, 0);
  await ui.finish();
  assert.equal(ui.commits.length, 1);
  assert.deepEqual(ui.order(ui.commits[0]), stocks.map(row => row.key).reverse());
  ui.canceled.forEach(callback => callback());
  assert.equal(ui.commits.length, 1);
});

test('window and period changes cancel old draws and ignore delayed requests while recomputing the selected order', async t => {
  const stocks = makeStocks(4), held = [], metrics = Object.fromEntries(stocks.map((stock, i) => [stock.key, { rangePct: i }]));
  let holdRequests = false;
  const ui = setup(t, { stocks, metrics, manualFrames: true, preference: '"rangePct"', hold: (body, result, signal) => {
    if (holdRequests) return new Promise(resolve => held.push({ body, signal, resolve: () => resolve(result(body)) }));
  } });
  ui.module.activate(true); await waitFor(() => ui.frames.size > 0); ui.flush();
  ui.context.timeline = ui.dates.slice(1, 5); holdRequests = true; ui.module.contextChanged();
  await waitFor(() => held.length === 1);
  ui.choose('returnStdPct'); ui.context.timeline = ui.dates.slice(2, 6); ui.context.period = 'week'; ui.context.periodLabel = '周线';
  ui.module.contextChanged();
  assert.ok(held[0].signal.aborted);
  await waitFor(() => held.length === 2);
  stocks.forEach((stock, i) => { metrics[stock.key] = { returnStdPct: 4 - i }; });
  held[1].resolve(); await ui.finish();
  assert.equal(ui.commits.length, 1);
  assert.deepEqual(ui.order(ui.commits[0]), stocks.map(row => row.key).reverse());
  const commits = ui.commits.length;
  held[0].resolve(); ui.canceled.forEach(callback => callback());
  await new Promise(resolve => setTimeout(resolve, 300)); ui.flush();
  assert.equal(ui.commits.length, commits);
  assert.equal(ui.select.value, 'returnStdPct');
});
