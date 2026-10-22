const test = require('node:test');
const assert = require('node:assert/strict');
const { fs, path, JSDOM, project, waitFor, comparisonRecentResult } = require('./ui-fixture.cjs');

const stock = key => ({ key, code: key + '.SH', name: '股票' + key });
const cap = (key, value) => ({ key, totalMarketCap: value, priceDate: '2026-01-09', sharesDate: '2026-01-01' });
function result(body, values) {
  return { series: body.codes.map(key => ({ key, segments: [body.timeline.map((_, i) => [i, i * 2])],
    count: body.timeline.length, missing: 0, lastAt: body.timeline.at(-1), lastPct: (body.timeline.length - 1) * 2, sampled: false, meta: {} })),
    issues: [], ...(body.includeMarketCaps ? { marketCaps: values.filter(row => body.codes.includes(row.key)) } : {}) };
}
function setup(t, rows, values, intercept) {
  const dom = new JSDOM('<section id="comparison"></section><aside id="information"></aside>',
    { url: 'http://localhost', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const { window } = dom, strokes = [], requests = [];
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip'].map(name => [name, () => {}]));
  drawing.stroke = () => strokes.push(drawing.strokeStyle);
  window.HTMLCanvasElement.prototype.getContext = () => drawing;
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.Element.prototype.getBoundingClientRect = () => ({ width: 1100, height: 420, left: 0, top: 0 });
  window.eval(fs.readFileSync(path.join(project, 'comparison-baseline-stats.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(project, 'stock-comparison.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(project, 'comparison-stats.js'), 'utf8'));
  const root = window.document.getElementById('comparison');
  const context = { stockKey: rows[0].key, stockName: '参考股票', period: 'day', periodLabel: '日线', adjust: 'none',
    timeline: ['2026-01-05 15:00', '2026-01-06 15:00', '2026-01-07 15:00'] };
  const module = window.createStockComparison({ root, initialKey: rows[0].key, getContext: () => context,
    initialComparisonStats: { ...window.ComparisonStats.defaults(), enabled: false },
    getScope: () => ({ stocks: rows, label: '测试范围' }), informationRoot: window.document.getElementById('information'),
    request: async (route, options) => {
      requests.push({ route, ...options });
      if (route === '/api/stock-comparison/recent') return comparisonRecentResult(options.body);
      return intercept ? intercept(options.body, values) : result(options.body, values);
    } });
  t.after(() => module.dispose());
  const chip = key => root.querySelector(`[data-comparison-row="${key}"] .comparison-color`).style.backgroundColor;
  const css = value => { const i = window.document.createElement('i'); i.style.backgroundColor = value; return i.style.backgroundColor; };
  return { window, root, module, context, requests, strokes, chip, css, setScope: next => { rows = next; } };
}

test('curves, rows, legend and information use increasing total-cap colors with ties and independent indices', async t => {
  const index = { key: 'index-sh-881001', code: '881001.SH', name: '行业指数', category: '行业' };
  const ui = setup(t, [stock('600001'), stock('600002'), stock('600003'), stock('600004'), stock('600005'), index],
    [cap('600001', 1e9), cap('600002', 3e9), cap('600003', 3e9), cap('600004', 9e11), cap('600005', null)]);
  ui.module.activate(true);
  await waitFor(() => ui.root.getAttribute('aria-busy') === 'false' && ui.root.dataset.drawn === '6');
  assert.equal(ui.chip('600001'), ui.css('hsl(0 85% 60%)'));
  assert.equal(ui.chip('600004'), ui.css('hsl(140 85% 60%)'));
  assert.equal(ui.chip('600002'), ui.chip('600003'));
  assert.equal(ui.chip('600005'), ui.css('#96a0b2'));
  assert.notEqual(ui.chip(index.key), ui.chip('600005'));
  assert.equal(ui.root.querySelector('[data-comparison-legend] [data-comparison-key="600001"] i').style.backgroundColor, ui.chip('600001'));
  assert.ok(ui.strokes.includes('hsl(0.00 85% 60%)'));
  assert.ok(ui.strokes.includes('hsl(140.00 85% 60%)'));
  assert.match(ui.root.querySelector('[data-comparison-cap-status]').textContent, /有效 4\/5只/);
  const cell = ui.root.querySelector('[data-comparison-row="600001"] [data-comparison-market-cap]');
  assert.equal(cell.textContent, '10.00亿');
  assert.match(cell.title, /不复权收盘 2026-01-09.*股本更新 2026-01-01/);
  assert.match(ui.window.document.querySelector('[data-comparison-info-market-cap]').textContent, /10.00亿/);
  assert.equal(ui.requests.filter(req => req.body.maxPoints === 800).length, 1);
  assert.equal(ui.requests.find(req => req.body.maxPoints === 800).body.includeMarketCaps, true);
  assert.equal(ui.requests.some(req => /market-cap/.test(req.route)), false);
});

test('highlighting, cursor, sorting and chart period changes preserve current-cap color mapping', async t => {
  const ui = setup(t, [stock('600001'), stock('600002'), stock('600003')],
    [cap('600001', 1e9), cap('600002', 2e9), cap('600003', 3e9)]);
  ui.module.activate(true);
  await waitFor(() => ui.root.getAttribute('aria-busy') === 'false');
  const colors = ['600001', '600002', '600003'].map(ui.chip);
  ui.module.highlight('600003'); ui.module.focusTime(ui.context.timeline[0]);
  ui.root.querySelector('[data-comparison-sort-column="window"]').click();
  assert.deepEqual(['600001', '600002', '600003'].map(ui.chip), colors);
  assert.match(ui.window.document.querySelector('[data-comparison-info-market-cap]').textContent, /30.00亿/);
  const queries = ui.requests.filter(req => req.body.maxPoints === 800).length;
  ui.context.period = 'week'; ui.module.contextChanged();
  await waitFor(() => ui.requests.filter(req => req.body.maxPoints === 800).length > queries && ui.root.getAttribute('aria-busy') === 'false');
  assert.deepEqual(['600001', '600002', '600003'].map(ui.chip), colors);
});

test('single or equal-cap samples share the middle color and missing invalid responses remain gray', async t => {
  const ui = setup(t, [stock('600001'), stock('600002'), stock('600003'), stock('600004')],
    [cap('600001', 2e9), cap('600002', 2e9), cap('600003', -10), cap('600004', Infinity)]);
  ui.module.activate(true);
  await waitFor(() => ui.root.getAttribute('aria-busy') === 'false');
  assert.equal(ui.chip('600001'), ui.css('hsl(70 85% 60%)'));
  assert.equal(ui.chip('600002'), ui.chip('600001'));
  assert.equal(ui.chip('600003'), ui.css('#96a0b2'));
  assert.equal(ui.chip('600004'), ui.chip('600003'));
  ui.setScope([stock('600001')]); ui.module.scopeChanged();
  await waitFor(() => ui.root.getAttribute('aria-busy') === 'false' && ui.root.dataset.processed === '1');
  assert.equal(ui.chip('600001'), ui.css('hsl(70 85% 60%)'));
});

test('duplicate or absent market caps do not remove valid comparison curves', async t => {
  const ui = setup(t, [stock('600001'), stock('600002')], [cap('600001', 1e9), cap('600001', 2e9)]);
  ui.module.activate(true);
  await waitFor(() => ui.root.getAttribute('aria-busy') === 'false');
  assert.equal(ui.root.dataset.participating, '2');
  assert.equal(ui.chip('600001'), ui.css('#96a0b2'));
  assert.equal(ui.chip('600002'), ui.chip('600001'));
  assert.match(ui.root.querySelector('[data-comparison-row="600001"] [data-comparison-market-cap]').title, /重复对象/);
  assert.match(ui.root.querySelector('[data-comparison-row="600002"] [data-comparison-market-cap]').title, /未返回/);
});

test('late responses cannot recolor a newly filtered scope and refresh applies updated caps', async t => {
  let release, calls = 0;
  const ui = setup(t, [stock('600001'), stock('600002')], [cap('600001', 1e9), cap('600002', 2e9)], (body, values) => {
    if (body.maxPoints === 800 && ++calls === 1) return new Promise(resolve => { release = () => resolve(result(body, values)); });
    return result(body, values);
  });
  ui.module.activate(true);
  await waitFor(() => release);
  ui.setScope([stock('600002')]); ui.module.scopeChanged();
  await waitFor(() => ui.root.getAttribute('aria-busy') === 'false' && ui.root.dataset.processed === '1');
  release(); await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(ui.chip('600002'), ui.css('hsl(70 85% 60%)'));
  assert.equal(ui.root.querySelector('[data-comparison-row="600001"]'), null);
  const values = [cap('600001', 1e9), cap('600002', 2e9)];
  const other = setup(t, [stock('600001'), stock('600002')], values);
  other.module.activate(true);
  await waitFor(() => other.root.getAttribute('aria-busy') === 'false');
  const oldRed = other.chip('600001'), oldGreen = other.chip('600002');
  values[0].totalMarketCap = 3e9;
  // Keep the same scope and timestamps; refresh must replace the old data.
  await other.module.refresh();
  assert.equal(other.chip('600001'), oldGreen);
  assert.equal(other.chip('600002'), oldRed);
  assert.ok(other.requests.find(req => req.body.maxPoints === 800 && req.body.refresh));
});

test('tied minimum and maximum market caps still use both ends of the color scale', async t => {
  const ui = setup(t, ['600001', '600002', '600003', '600004'].map(stock),
    [cap('600001', 1e9), cap('600002', 1e9), cap('600003', 2e9), cap('600004', 2e9)]);
  ui.module.activate(true);
  await waitFor(() => ui.root.getAttribute('aria-busy') === 'false');
  assert.equal(ui.chip('600001'), ui.css('hsl(0 85% 60%)'));
  assert.equal(ui.chip('600002'), ui.chip('600001'));
  assert.equal(ui.chip('600004'), ui.css('hsl(140 85% 60%)'));
  assert.equal(ui.chip('600003'), ui.chip('600004'));
});
