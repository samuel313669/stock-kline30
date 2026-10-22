const test = require('node:test');
const assert = require('node:assert/strict');
const { fs, path, JSDOM, project, waitFor, comparisonRecentResult } = require('./ui-fixture.cjs');

const preferenceKey = 'kline30.comparison-colors.v1';
const stock = key => ({ key, code: key + '.SH', name: '股票' + key });
const index = { key: 'index-sh-881001', code: '881001.SH', name: '行业指数', category: '行业' };
const shift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 864e5).toISOString().slice(0, 10);
function statsResult(body, readings = {}) {
  const horizons = body.days ? [body.days] : [5, 10, 15, 20];
  const ranges = {}, segmentRanges = {};
  for (const n of horizons) {
    ranges[n] = { before: { start: shift(body.anchorDate, -n), end: body.anchorDate, days: n },
      after: { start: body.anchorDate, end: shift(body.anchorDate, n), days: n } };
    const size = Math.min(n, 5);
    segmentRanges[n] = { before: { start: shift(body.anchorDate, -n), end: shift(body.anchorDate, -n + size), days: size },
      after: { start: shift(body.anchorDate, n - size), end: shift(body.anchorDate, n), days: size } };
  }
  const fields = ['startClose', 'endClose', 'returnPct', 'segmentReturnPct', 'high', 'low', 'amplitude', 'volume', 'amount'];
  return { anchorDate: body.anchorDate, requestedAnchorDate: body.anchorDate, adjust: body.adjust, calendar: '共同日历', ranges, segmentRanges,
    rows: body.codes.map((key, i) => ({ key, windows: Object.fromEntries(horizons.map(n => [n, Object.fromEntries(['before', 'after'].map(side => [side,
      { ...Object.fromEntries(fields.map(field => [field, field === 'returnPct' ? i : 10])), expectedDays: n, observedDays: n,
        ...readings[key]?.[side], reasons: { ...Object.fromEntries(fields.map(field => [field, ''])), ...readings[key]?.[side]?.reasons } }]))])) })) };
}
function setup(t, { rows = [stock('600001'), stock('600002'), index], readings, intercept, saved, storageUnavailable } = {}) {
  const dom = new JSDOM('<section id="comparison"></section><aside id="information"></aside>',
    { url: 'http://localhost', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom, strokes = [], requests = [], errors = [];
  window.addEventListener('error', event => errors.push(event.error || event.message));
  if (saved !== undefined) window.localStorage.setItem(preferenceKey, saved);
  if (storageUnavailable) Object.defineProperty(window, 'localStorage', { get() { throw new Error('Storage unavailable'); } });
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip'].map(name => [name, () => {}]));
  drawing.stroke = () => strokes.push(drawing.strokeStyle);
  window.HTMLCanvasElement.prototype.getContext = () => drawing;
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.Element.prototype.getBoundingClientRect = () => ({ width: 1100, height: 420, left: 0, top: 0 });
  window.eval(fs.readFileSync(path.join(project, 'comparison-baseline-stats.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(project, 'stock-comparison.js'), 'utf8'));
  window.eval(fs.readFileSync(path.join(project, 'comparison-stats.js'), 'utf8'));
  const root = window.document.getElementById('comparison');
  const context = { stockKey: '600001', stockName: '参考股票', period: 'day', periodLabel: '日线', adjust: 'none',
    timeline: ['2026-02-09 15:00', '2026-02-10 15:00', '2026-02-11 15:00'] };
  const baselineStatsStore = window.createBaselineStatisticsStore({ request: async (route, options) => {
    requests.push({ route, ...options, statistics: true });
    return statsResult(options.body, readings);
  } });
  const module = window.createStockComparison({ root, baselineStatsStore, initialKey: '600001', getContext: () => context,
    initialComparisonStats: { ...window.ComparisonStats.defaults(), enabled: false },
    getScope: () => ({ stocks: rows, label: '测试范围' }), informationRoot: window.document.getElementById('information'),
    request: async (route, options) => {
      requests.push({ route, ...options });
      if (route === '/api/stock-comparison/baseline-stats') return intercept && options.body.days
        ? intercept(options.body, options.signal) : statsResult(options.body, readings);
      if (route === '/api/stock-comparison/recent') return comparisonRecentResult(options.body);
      return { baselineAt: options.body.baselineAt || options.body.timeline[0],
        series: options.body.codes.map(key => ({ key, segments: [options.body.timeline.map((_, i) => [i, i * 2])],
          count: options.body.timeline.length, missing: 0, lastAt: options.body.timeline.at(-1), lastPct: (options.body.timeline.length - 1) * 2, sampled: false, meta: {} })),
        issues: [], marketCaps: options.body.codes.map((key, i) => ({ key, totalMarketCap: (i + 1) * 1e9 })) };
    } });
  t.after(() => { module.dispose(); assert.deepEqual(errors, []); window.close(); });
  const $ = selector => root.querySelector(selector);
  const click = (name, value) => $(`[data-comparison-color-${name}${value === undefined ? '' : `="${value}"`}]`).click();
  const chip = key => $(`[data-comparison-row="${key}"] .comparison-color`).style.backgroundColor;
  const css = value => { const i = window.document.createElement('i'); i.style.backgroundColor = value; return i.style.backgroundColor; };
  const colorRequests = () => requests.filter(req => req.route.endsWith('/baseline-stats') && req.body.days && !req.statistics);
  const settled = () => waitFor(() => root.getAttribute('aria-busy') === 'false' && $('[data-comparison-color-controls]').dataset.loading === 'false');
  const days = n => { $('[data-comparison-color-input]').value = n; click('apply'); };
  return { window, root, module, context, requests, strokes, $, click, chip, css, colorRequests, settled, days,
    setScope(next) { rows = next; module.scopeChanged(); } };
}

test('default market-cap mode is unchanged; interval mode ranks stocks and indices together including negative values and ties', async t => {
  const ui = setup(t, { rows: [stock('600001'), stock('600002'), stock('600003'), stock('600004'), index], readings: {
    '600001': { before: { returnPct: -9 } }, '600002': { before: { returnPct: -2 } },
    '600003': { before: { returnPct: -2 } }, '600004': { before: { returnPct: null, reasons: { returnPct: '缺少因子 <待补>' } } },
    [index.key]: { before: { returnPct: 3 } }
  } });
  ui.module.activate(true); await ui.settled();
  assert.equal(ui.colorRequests().length, 0);
  assert.equal(ui.$('[data-comparison-color-basis="marketCap"]').getAttribute('aria-pressed'), 'true');
  const queries = ui.requests.filter(req => req.route.endsWith('/query')).length, sort = ui.module.getSortLabel();
  ui.click('basis', 'interval'); await ui.settled();
  assert.equal(ui.colorRequests().length, 1);
  assert.equal(ui.colorRequests()[0].body.anchorMode, 'exact');
  assert.equal(ui.colorRequests()[0].body.anchorDate, '2026-02-09');
  assert.equal(ui.colorRequests()[0].body.days, 20);
  assert.equal(ui.chip('600001'), ui.css('#22C55E'));
  assert.equal(ui.chip('600002'), ui.css('#60A5FA'));
  assert.equal(ui.chip('600003'), ui.chip('600002'));
  assert.equal(ui.chip(index.key), ui.css('#FF4D4F'));
  assert.equal(ui.chip('600004'), ui.css('#96a0b2'));
  assert.match(ui.$('[data-comparison-row="600004"] i').title, /缺少因子 <待补>/);
  assert.equal(ui.$('[data-comparison-row="600004"] 待补'), null);
  assert.equal(ui.root.dataset.participating, '5');
  assert.equal(ui.requests.filter(req => req.route.endsWith('/query')).length, queries);
  assert.equal(ui.module.getSortLabel(), sort);
  assert.match(ui.$('[data-comparison-cap-status]').textContent, /0轴前20日涨跌幅 · 有效 4\/5项/);
  assert.equal(ui.$('[data-comparison-color-min]').textContent, '-9.00%');
  assert.equal(ui.$('[data-comparison-color-max]').textContent, '+3.00%');
  ui.module.highlight(index.key);
  assert.equal(ui.$('[data-comparison-highlight]').style.color, ui.chip(index.key));
  assert.equal(ui.$(`[data-comparison-legend] [data-comparison-key="${index.key}"] i`).style.backgroundColor, ui.chip(index.key));
  assert.match(ui.$('[data-comparison-highlight]').title, /实际0轴 2026-02-09.*\+3.00%/);
  await waitFor(() => ui.strokes.includes('#ff4d4f') && ui.strokes.includes('#22c55e'));
});

test('side and metric switches reuse both sides; a single negative index is green while amplitude keeps its middle color', async t => {
  const ui = setup(t, { readings: { '600001': { after: { returnPct: null, amplitude: 7 } },
    '600002': { after: { returnPct: null, amplitude: 7 } }, [index.key]: { after: { returnPct: -3, amplitude: 7 } } } });
  ui.module.activate(true); await ui.settled(); ui.click('basis', 'interval'); await ui.settled();
  ui.click('side', 'after');
  assert.equal(ui.chip(index.key), ui.css('#22C55E'));
  assert.equal(ui.chip('600001'), ui.css('#96a0b2'));
  ui.click('metric', 'amplitude');
  assert.equal(ui.chip('600001'), ui.css('hsl(70 85% 60%)'));
  assert.equal(ui.chip(index.key), ui.chip('600001'));
  assert.match(ui.$('[data-comparison-color-context]').textContent, /0轴后20日振幅.*2026-02-09 — 2026-03-01/);
  assert.equal(ui.colorRequests().length, 1);
  ui.click('basis', 'marketCap'); ui.click('basis', 'interval'); await ui.settled();
  assert.equal(ui.colorRequests().length, 1);
});

for (const [name, values, colors] of [
  ['mixed ranks and close values', [-100, -1.003, -1.002, -1.001, -1, 0, 1, 1.001, 1.002, 1.003, 100, null],
    ['#22C55E', '#22CCA6', '#22D3EE', '#41BCF4', '#60A5FA', '#FFFFFF', '#FACC15', '#FBAF29', '#FB923C', '#FD7046', '#FF4D4F', '#96a0b2']],
  ['all gains and ties', [1, 1, 1.001, 1.002], ['#FACC15', '#FACC15', '#FB923C', '#FF4D4F']],
  ['all losses and ties', [-1, -1, -1.001, -1.002], ['#60A5FA', '#60A5FA', '#22D3EE', '#22C55E']],
  ['only zero', [0, 0], ['#FFFFFF', '#FFFFFF']],
  ['one gainer', [3], ['#FF4D4F']],
  ['one loser', [-3], ['#22C55E']],
  ['missing only', [null], ['#96a0b2']]
]) {
  test(`directional colors: ${name}; all consumers agree and repainting never reloads curves`, async t => {
    const rows = values.map((_, i) => i === values.length - 1 ? index : stock(String(600001 + i)));
    const readings = Object.fromEntries(rows.map((row, i) => [row.key, { before: { returnPct: values[i] } }]));
    const ui = setup(t, { rows, readings });
    ui.module.activate(true); await ui.settled();
    const queries = ui.requests.filter(req => req.route.endsWith('/query')).length;
    ui.click('basis', 'interval'); await ui.settled();
    const count = ui.colorRequests().length;
    assert.equal(ui.requests.filter(req => req.route.endsWith('/query')).length, queries);
    assert.equal(ui.$('[data-comparison-color-zero]').textContent, '下跌 — 0 — 上涨');
    assert.equal(ui.$('[data-comparison-color-zero]').hidden, false);
    assert.equal(ui.$('[data-comparison-cap-scale]').dataset.directional, 'true');
    if (!values.some(v => v < 0)) assert.equal(ui.$('[data-comparison-color-min]').textContent, '无下跌数据');
    if (!values.some(v => v > 0)) assert.equal(ui.$('[data-comparison-color-max]').textContent, '无上涨数据');
    rows.forEach((row, i) => {
      assert.equal(ui.chip(row.key), ui.css(colors[i]));
      ui.module.highlight(row.key);
      assert.equal(ui.$('[data-comparison-highlight]').style.color, ui.chip(row.key));
      assert.equal(ui.$(`[data-comparison-legend] [data-comparison-key="${row.key}"] i`).style.backgroundColor, ui.chip(row.key));
    });
    const focusedQueries = ui.requests.filter(req => req.route.endsWith('/query')).length;
    ui.module.focusTime('2026-02-11 15:00');
    ui.click('metric', 'amplitude'); ui.click('metric', 'returnPct'); await ui.settled();
    assert.equal(ui.colorRequests().length, count);
    assert.equal(ui.requests.filter(req => req.route.endsWith('/query')).length, focusedQueries);
    rows.forEach((row, i) => assert.equal(ui.chip(row.key), ui.css(colors[i])));
    await waitFor(() => colors.every(color => ui.strokes.includes(color.toLowerCase()) || color === '#FFFFFF' && ui.strokes.includes(color)));
  });
}

test('custom days apply only on Enter or Apply, reject invalid input and cache quick selections', async t => {
  const ui = setup(t); ui.module.activate(true); await ui.settled(); ui.click('basis', 'interval'); await ui.settled();
  const input = ui.$('[data-comparison-color-input]');
  input.value = '7'; input.dispatchEvent(new ui.window.Event('input')); input.dispatchEvent(new ui.window.Event('change'));
  assert.equal(ui.colorRequests().length, 1);
  for (const invalid of ['', '0', '3841', '-2', '1.2', '2e1', '七']) {
    input.value = invalid; ui.click('apply');
    assert.match(ui.$('[data-comparison-color-error]').textContent, /1—3840的整数.*20日/);
    assert.equal(input.getAttribute('aria-invalid'), 'true');
  }
  assert.equal(ui.colorRequests().length, 1);
  input.value = '7'; input.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await ui.settled();
  assert.equal(ui.colorRequests().at(-1).body.days, 7); assert.equal(input.getAttribute('aria-invalid'), null);
  ui.click('days', 5); await ui.settled();
  assert.equal(input.value, '5'); assert.equal(ui.colorRequests().at(-1).body.days, 5);
  ui.days(7); await ui.settled(); assert.equal(ui.colorRequests().length, 3);
  ui.days(3840); await ui.settled(); assert.equal(ui.colorRequests().at(-1).body.days, 3840);
});

for (const period of ['week', 'month', 'cycle']) {
  test(`${period} coloring uses actual zero-axis candle end, independent of cursor, stock selection and sidebar basis`, async t => {
    const ui = setup(t); ui.context.period = period;
    ui.context.periodStarts = { '2026-02-09': '2026-02-01', '2026-02-10': '2026-02-10', '2026-02-11': '2026-02-11' };
    ui.module.setBaselineDate('2026-02-05'); ui.module.activate(true); await ui.settled();
    ui.click('basis', 'interval'); await ui.settled();
    assert.equal(ui.colorRequests()[0].body.anchorDate, '2026-02-09');
    assert.match(ui.$('[data-comparison-color-context]').textContent, /实际0轴 2026-02-09.*输入日期 2026-02-05/);
    ui.module.focusTime('2026-02-11 15:00'); ui.module.highlight('600002');
    ui.window.document.querySelector('[data-baseline-stats-anchor="cursor"]').click();
    await waitFor(() => ui.requests.some(req => req.body.anchorMode === 'onOrBefore'));
    assert.equal(ui.colorRequests().length, 1);
    assert.equal(ui.module.getBaselineDate(), '2026-02-05');
    assert.match(ui.$('[data-comparison-color-context]').textContent, /实际0轴 2026-02-09/);
  });
}

test('window start follows viewport only when zero axis is automatic; cache fills new objects and keeps four groups', async t => {
  const ui = setup(t, { rows: [stock('600001'), stock('600002')] });
  ui.module.activate(true); await ui.settled(); ui.click('basis', 'interval'); await ui.settled();
  ui.setScope([stock('600001'), stock('600002'), index]);
  await waitFor(() => ui.colorRequests().length === 2); await ui.settled();
  assert.deepEqual(Array.from(ui.colorRequests()[1].body.codes), [index.key]);
  ui.setScope([stock('600001')]); await waitFor(() => ui.root.dataset.processed === '1');
  ui.setScope([stock('600001'), stock('600002'), index]); await waitFor(() => ui.root.dataset.processed === '3');
  assert.equal(ui.colorRequests().length, 2);
  for (const n of [5, 10, 15, 7]) { ui.days(n); await ui.settled(); }
  ui.days(20); await ui.settled(); assert.equal(ui.colorRequests().length, 7);
  ui.context.fullTimeline = [...ui.context.timeline]; ui.context.timeline = ui.context.timeline.slice(1); ui.module.contextChanged();
  await waitFor(() => ui.colorRequests().at(-1).body.anchorDate === '2026-02-10'); await ui.settled();
  ui.module.setBaselineDate('2026-02-09');
  await waitFor(() => ui.root.dataset.baseline === '2026-02-09 15:00'); await ui.settled();
  assert.equal(ui.colorRequests().at(-1).body.anchorDate, '2026-02-10'); // Manual anchor reuses its cached group.
  assert.match(ui.$('[data-comparison-color-context]').textContent, /实际0轴 2026-02-09/);
});

test('two batches of eight run concurrently; partial results stay gray and all current objects rank together', async t => {
  const queued = [];
  const rows = Array.from({ length: 17 }, (_, i) => stock(String(600001 + i)));
  const ui = setup(t, { rows, intercept: (body, signal) => new Promise(resolve => queued.push({ body, signal, resolve })) });
  ui.module.activate(true); await ui.settled(); ui.click('basis', 'interval');
  await waitFor(() => queued.length === 2);
  assert.deepEqual(queued.map(req => req.body.codes.length), [8, 8]);
  queued[0].resolve(statsResult(queued[0].body)); await waitFor(() => queued.length === 3);
  assert.equal(queued[2].body.codes.length, 1);
  assert.equal(ui.chip('600001'), ui.css('#96a0b2'));
  assert.match(ui.$('[data-comparison-cap-status]').textContent, /正在加载 8\/17项/);
  queued[1].resolve(statsResult(queued[1].body)); queued[2].resolve(statsResult(queued[2].body)); await ui.settled();
  assert.equal(ui.chip('600001'), ui.css('#FFFFFF'));
  assert.equal(ui.chip('600008'), ui.css('#FF4D4F'));
  assert.match(ui.$('[data-comparison-cap-status]').textContent, /有效 17\/17项/);
});

test('parameter changes abort immediately and reject late data; refresh clears cache and replaces values', async t => {
  let release, invert = false;
  const ui = setup(t, { intercept: (body, signal) => {
    if (body.days === 20 && !release) return new Promise(resolve => { release = { body, signal, resolve }; });
    return statsResult(body, { '600001': { before: { returnPct: invert ? 20 : -20 } } });
  } });
  ui.module.activate(true); await ui.settled(); ui.click('basis', 'interval'); await waitFor(() => release);
  ui.click('days', 5); await ui.settled(); assert.equal(release.signal.aborted, true);
  const before = ui.chip('600001');
  release.resolve(statsResult(release.body, { '600001': { before: { returnPct: 100 } } }));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(ui.chip('600001'), before);
  invert = true; await ui.module.refresh(); await ui.settled();
  assert.equal(ui.chip('600001'), ui.css('#FF4D4F'));
  assert.equal(ui.colorRequests().at(-1).body.refresh, true);
  ui.days(20); await ui.settled(); assert.equal(ui.colorRequests().length, 4);
});

test('scope and anchor changes cancel old subscriptions; reference, adjustment and synthetic baseline have separate cache groups', async t => {
  let old;
  const ui = setup(t, { intercept: (body, signal) => {
    if (!old) return new Promise(resolve => { old = { body, signal, resolve }; });
    return statsResult(body);
  } });
  ui.module.activate(true); await ui.settled(); ui.click('basis', 'interval'); await waitFor(() => old);
  ui.setScope([stock('600002'), index]); assert.equal(old.signal.aborted, true);
  await waitFor(() => ui.root.dataset.processed === '2'); await ui.settled();
  old.resolve(statsResult(old.body)); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(ui.$('[data-comparison-row="600001"]'), null);
  const count = ui.colorRequests().length;
  for (const [name, value] of [['stockKey', index.key], ['adjust', 'qfq'], ['baselineDate', '2025-01-02']]) {
    ui.context[name] = value; ui.module.contextChanged();
    await waitFor(() => ui.colorRequests().length > count + ['stockKey', 'adjust', 'baselineDate'].indexOf(name)); await ui.settled();
    assert.equal(ui.colorRequests().at(-1).body[name === 'stockKey' ? 'reference' : name], value);
  }
  ui.module.setBaselineDate('2026-02-11');
  await waitFor(() => ui.colorRequests().at(-1).body.anchorDate === '2026-02-11'); await ui.settled();
});

test('malformed, duplicate and absent object responses stay gray without discarding valid peers or curves', async t => {
  const ui = setup(t, { intercept: body => {
    const data = statsResult(body);
    data.rows[0].windows[body.days].before.returnPct = '3';
    data.rows.push(data.rows[1]);
    return data;
  } });
  ui.module.activate(true); await ui.settled(); ui.click('basis', 'interval'); await ui.settled();
  assert.equal(ui.chip('600001'), ui.css('#96a0b2'));
  assert.equal(ui.chip('600002'), ui.css('#96a0b2'));
  assert.equal(ui.chip(index.key), ui.css('#FF4D4F'));
  assert.match(ui.$('[data-comparison-row="600001"] i').title, /指标响应无效/);
  assert.match(ui.$('[data-comparison-row="600002"] i').title, /重复对象/);
  assert.equal(ui.root.dataset.participating, '3');
});

for (const mutate of [data => { data.anchorDate = '2026-02-10'; }, data => { data.ranges[20].before.end = '2026-02-08'; }, data => { data.adjust = 'hfq'; }]) {
  test('mismatched dates or adjustment never supply interval colors: ' + mutate, async t => {
    const ui = setup(t, { intercept: body => { const data = statsResult(body); mutate(data); return data; } });
    ui.module.activate(true); await ui.settled(); ui.click('basis', 'interval'); await ui.settled();
    assert.equal(ui.chip(index.key), ui.css('#96a0b2'));
    assert.match(ui.$('[data-comparison-highlight]').textContent, /响应的日期或跨度无效/);
  });
}

test('exact-date failures preserve the basis, explain gray curves and only retry after refresh', async t => {
  const ui = setup(t, { intercept: async () => { throw new Error('0轴日期不在共同已收盘交易日历中，不能替换为其他日期。'); } });
  ui.module.activate(true); await ui.settled(); ui.click('basis', 'interval'); await ui.settled();
  assert.equal(ui.chip(index.key), ui.css('#96a0b2'));
  assert.match(ui.$(`[data-comparison-row="${index.key}"] i`).title, /不在共同已收盘交易日历/);
  assert.equal(ui.root.dataset.participating, '3');
  assert.equal(ui.$('[data-comparison-color-basis="interval"]').getAttribute('aria-pressed'), 'true');
  ui.module.focusTime(ui.context.timeline[1]); ui.click('side', 'after'); assert.equal(ui.colorRequests().length, 1);
  await ui.module.refresh(); await ui.settled(); assert.equal(ui.colorRequests().length, 2);
});

test('preferences restore separately from statistics, controls remain accessible with hidden legend and fullscreen', async t => {
  const saved = JSON.stringify({ basis: 'interval', side: 'after', days: 7, metric: 'amplitude' });
  const ui = setup(t, { saved }); ui.module.activate(true); await ui.settled();
  assert.equal(ui.colorRequests()[0].body.days, 7);
  for (const [name, value] of [['basis', 'interval'], ['side', 'after'], ['metric', 'amplitude']]) {
    assert.equal(ui.$(`[data-comparison-color-${name}="${value}"]`).getAttribute('aria-pressed'), 'true');
  }
  ui.$('[data-comparison-legend-toggle]').click();
  assert.equal(ui.$('[data-comparison-legend]').hidden, true);
  assert.equal(ui.$('[data-comparison-color-controls]').hidden, false);
  assert.equal(ui.$('[data-comparison-cap-scale]').hidden, false);
  Object.defineProperty(ui.window.document, 'fullscreenElement', { configurable: true, value: ui.$('.comparison-panel') });
  ui.window.document.dispatchEvent(new ui.window.Event('fullscreenchange'));
  assert.ok(ui.$('.comparison-panel [data-comparison-color-input]'));
  ui.days(10); await ui.settled();
  assert.deepEqual(JSON.parse(ui.window.localStorage.getItem(preferenceKey)), { basis: 'interval', side: 'after', days: 10, metric: 'amplitude' });
  ui.module.activate(false); ui.module.activate(true); await ui.settled(); assert.equal(ui.colorRequests().length, 2);
});

test('invalid or unavailable preference storage preserves usable defaults', async t => {
  for (const options of [{ saved: '{bad' }, { saved: JSON.stringify({ basis: 'other', side: 'other', days: 0, metric: 'bad' }) }, { storageUnavailable: true }]) {
    const ui = setup(t, options); ui.module.activate(true); await ui.settled();
    assert.equal(ui.colorRequests().length, 0);
    ui.click('basis', 'interval'); await ui.settled();
    assert.equal(ui.colorRequests()[0].body.days, 20);
    assert.match(ui.$('[data-comparison-color-context]').textContent, /0轴前20日涨跌幅/);
  }
});
