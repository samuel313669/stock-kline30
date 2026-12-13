const test = require('node:test');
const assert = require('node:assert/strict');
const filter = require('../frontend/comparison-filter.js');
const { setup, waitFor, dates, year, savedPreferences, jsonResponse, allTimeframesFixture } = require('./ui-fixture.cjs');

function settings(change = {}, amplitude = {}) {
  return { enabled: true, start: dates[1], end: dates[7], change: { enabled: true, min: 10, max: 10, ...change },
    amplitude: { enabled: false, min: 25, max: null, mode: 'amplitude', ...amplitude } };
}
function result(body) {
  return { start: body.start, end: body.end, period: body.period, adjust: body.adjust, calendar: '共同日历',
    rows: body.codes.map(key => ({ key, returnPct: key === '000001' ? 10 : -4,
      amplitude: key === '000001' ? 12 : 30, maxAmplitude: key === '000001' ? 4 : 6, avgAmplitude: key === '000001' ? 2 : 3,
      reasons: { returnPct: '', amplitude: '', maxAmplitude: '', avgAmplitude: '' }, coverage: {} })) };
}
function fixture(req) {
  if (req.route === '/api/stock-comparison/filter-metrics') return jsonResponse(result(req.body));
  if (req.route === '/api/stock-comparison/query') return jsonResponse({ series: req.body.codes.map(key => ({ key,
    segments: [req.body.timeline.map((at, i) => [i, i])], count: req.body.timeline.length, missing: 0,
    lastAt: req.body.timeline.at(-1), lastPct: req.body.timeline.length - 1, sampled: false, meta: {} })), issues: [] });
  return allTimeframesFixture(req);
}
function create(t, intercept, storage = {}) {
  const ui = setup(t, req => intercept?.(req) || fixture(req), null, { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day', view: 'chart', windows: { day: 5 } }), ...storage });
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  ui.window.HTMLCanvasElement.prototype.getContext = () => drawing;
  return ui;
}
async function open(ui) {
  await waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false');
  ui.$('[data-view="comparison"]').click(); await waitFor(() => ui.$('#stock-comparison').dataset.drawn === '2');
  ui.$('[data-comparison-filter]').click();
}
function apply(ui, value) {
  const $ = ui.$;
  $('[data-filter-start]').value = value.start; $('[data-filter-end]').value = value.end;
  for (const key of ['change', 'amplitude']) {
    $(`[data-filter-${key}-enabled]`).checked = value[key].enabled;
    $(`[data-filter-${key}-operator]`).value = value[key].operator || 'range';
    $(`[data-filter-${key}-operator]`).dispatchEvent(new ui.window.Event('change', { bubbles: true }));
    for (const bound of ['min', 'max']) $(`[data-filter-${key}-${bound}]`).value = value[key][bound] ?? '';
  }
  $('[data-filter-mode]').value = value.amplitude.mode; $('[data-filter-apply]').click();
}
const reads = ui => ui.requests.filter(req => req.route === '/api/stock-comparison/filter-metrics');
const boundaries = ui => [...ui.window.document.querySelectorAll('[data-comparison-filter-boundary]')];
const boundary = (ui, name) => ui.$(`[data-comparison-filter-boundary="${name}"]`);

test('operator drafts apply explicitly, reuse all cached metrics and persist through refresh and research restore', async t => {
  const ui = create(t); await open(ui);
  const { $, window } = ui;
  apply(ui, settings({ min: -4, max: 10 }, { enabled: true, min: 0 }));
  await waitFor(() => $('#stock-comparison').dataset.filterPending === 'false' && $('#stock-comparison').dataset.drawn === '2');
  const before = reads(ui).length;
  $('[data-filter-change-operator]').value = 'gt'; $('[data-filter-change-operator]').dispatchEvent(new window.Event('change'));
  $('[data-filter-change-min]').value = '10';
  assert.equal($('[data-filter-change-max]').closest('label').hidden, true);
  assert.equal($('[data-filter-change-min]').closest('label').hidden, false);
  assert.equal($('#stock-comparison').dataset.drawn, '2');
  assert.equal(reads(ui).length, before);
  apply(ui, settings({ operator: 'gt', min: 10, max: 99 }, { enabled: true, operator: 'lt', min: 99, max: 25 }));
  await waitFor(() => $('#stock-comparison').dataset.drawn === '1' && $('[data-comparison-row]')?.dataset.comparisonRow === '000001');
  assert.equal(reads(ui).length, before);
  assert.equal($('[data-filter-amplitude-min]').closest('label').hidden, true);
  assert.equal($('[data-filter-amplitude-max]').closest('label').hidden, false);
  $('[data-filter-amplitude-max]').value = '-1'; $('[data-filter-apply]').click();
  assert.match($('[data-filter-error]').textContent, /上次已应用/);
  assert.equal($('#stock-comparison').dataset.drawn, '1');
  for (const mode of ['maxAmplitude', 'avgAmplitude', 'amplitude']) {
    apply(ui, settings({ operator: 'gt', min: 10 }, { enabled: true, operator: 'lt', max: mode === 'amplitude' ? 25 : 5, mode }));
    await waitFor(() => $('#stock-comparison').dataset.filterPending === 'false');
    assert.equal(reads(ui).length, before);
  }
  $('[data-filter-close]').click(); $('.scheme-name').value = '严格过滤'; $('.scheme-save').click();
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1') || '[]').length === 1);
  const storage = savedPreferences(ui), saved = JSON.parse(storage['kline30.page-preferences.v1']).comparisonFilter;
  assert.equal(saved.change.operator, 'gt'); assert.equal(saved.change.min, 10); assert.equal(saved.change.max, null);
  assert.equal(saved.amplitude.operator, 'lt'); assert.equal(saved.amplitude.min, null); assert.equal(saved.amplitude.max, 25);
  $('[data-comparison-filter]').click(); $('[data-filter-clear]').click(); $('[data-filter-close]').click();
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复') && $('#stock-comparison').dataset.drawn === '1');
  $('[data-comparison-filter]').click(); assert.equal($('[data-filter-change-operator]').value, 'gt');
  const restored = create(t, null, storage);
  await waitFor(() => restored.$('#stock-comparison').dataset.drawn === '1');
  restored.$('[data-comparison-filter]').click();
  assert.equal(restored.$('[data-filter-amplitude-operator]').value, 'lt');
  const standaloneStorage = { ...storage }, page = JSON.parse(storage['kline30.page-preferences.v1']);
  delete page.comparisonFilter; standaloneStorage['kline30.page-preferences.v1'] = JSON.stringify(page);
  const standalone = create(t, null, standaloneStorage);
  await waitFor(() => standalone.$('#stock-comparison').dataset.drawn === '1');
  standalone.$('[data-comparison-filter]').click();
  assert.equal(standalone.$('[data-filter-change-operator]').value, 'gt');
  assert.equal(standalone.$('[data-filter-amplitude-operator]').value, 'lt');
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
  assert.deepEqual(standalone.errors, []);
});

test('filter boundaries, negative changes, all amplitude modes and OR missing data are explicit', () => {
  const config = settings();
  assert.equal(filter.verdict({ returnPct: 10 }, config), 'matched');
  assert.equal(filter.verdict({ returnPct: 9.999 }, config), 'unmatched');
  assert.equal(filter.verdict({ returnPct: null }, config), 'unknown');
  assert.equal(filter.verdict({ returnPct: -4 }, settings({ min: -5, max: 0 })), 'matched');
  for (const mode of Object.keys(filter.modes)) {
    const value = settings({}, { enabled: true, mode });
    assert.equal(filter.verdict({ returnPct: null, [mode]: 25 }, value), 'matched');
    assert.equal(filter.verdict({ returnPct: 10, [mode]: null }, value), 'matched');
    assert.equal(filter.verdict({ returnPct: -5, [mode]: null }, value), 'unknown');
  }
  for (const value of [settings({ min: 20, max: 10 }), settings({}, { min: -1 }), settings({ min: null, max: null }), { ...config, end: '2026-02-30' }])
    assert.throws(() => filter.validate(value, '2026-12-31'));
});

test('cycle filter dates use the first interval start and date-only endpoints on open and use-window', async t => {
  const ui = create(t, null, { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day', cycleEnabled: true }) });
  await open(ui);
  ui.$('[data-filter-close]').click(); ui.$('.stock-view').setDateWindow(1, 1);
  await waitFor(() => ui.$('.stock-view').getDateWindow().count === 1 && ui.$('#stock-comparison').getAttribute('aria-busy') === 'false');
  ui.$('[data-comparison-filter]').click();
  const range = ui.$('.stock-view').getDateWindow();
  assert.ok(range.start.includes(' '));
  assert.notEqual(range.labelStart.slice(0, 10), range.start.slice(0, 10));
  assert.equal(ui.$('[data-filter-start]').value, range.labelStart.slice(0, 10));
  assert.equal(ui.$('[data-filter-end]').value, range.end.slice(0, 10));
  ui.$('[data-filter-start]').value = ''; ui.$('[data-filter-end]').value = '';
  ui.$('[data-filter-window]').click();
  assert.equal(ui.$('[data-filter-start]').value, range.labelStart.slice(0, 10));
  assert.equal(ui.$('[data-filter-end]').value, range.end.slice(0, 10));
  assert.deepEqual(ui.errors, []);
});

test('fixed-date filtering synchronizes curves, navigation and detail, reuses thresholds and clears back to candidates', async t => {
  const ui = create(t); await open(ui);
  const { $ } = ui;
  apply(ui, settings());
  await waitFor(() => $('#stock-comparison').dataset.drawn === '1' && $('[data-comparison-row]')?.dataset.comparisonRow === '000001');
  assert.equal($('.stock-nav').dataset.key, '000001'); assert.equal(reads(ui).length, 1);
  assert.match($('[data-filter-status]').textContent, /保留 1 \/ 2/);
  const overview = () => ui.requests.filter(req => req.route === '/api/stock-comparison/query' && req.body.maxPoints === 800).at(-1);
  assert.deepEqual(overview().body.codes, ['000001']);
  const saved = JSON.parse(savedPreferences(ui)['kline30.page-preferences.v1']);
  assert.equal(saved.comparisonFilter.enabled, true);
  apply(ui, settings({ min: 9, max: 11 })); await waitFor(() => !$('#stock-comparison').dataset.filterPending || $('#stock-comparison').dataset.filterPending === 'false');
  assert.equal(reads(ui).length, 1);
  apply(ui, settings({}, { enabled: true })); await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  assert.equal(reads(ui).length, 2); // The first return-only query did not request amplitudes.
  for (const mode of ['maxAmplitude', 'avgAmplitude', 'amplitude']) {
    apply(ui, settings({}, { enabled: true, mode, min: mode === 'amplitude' ? 25 : 3 }));
    await waitFor(() => $('#stock-comparison').dataset.filterPending === 'false');
    assert.equal(reads(ui).length, 2);
  }
  const before = reads(ui).length;
  $('[data-filter-close]').click(); $('.comparison-focus').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  $('[data-comparison-earliest]').click();
  await waitFor(() => $('#stock-comparison').getAttribute('aria-busy') === 'false');
  assert.equal(reads(ui).length, before);
  $('[data-comparison-filter]').click(); $('[data-filter-clear]').click();
  await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  assert.match($('[data-filter-status]').textContent, /未开启/);
  assert.deepEqual(ui.errors, []);
});

test('filter restores from preferences and research schemes, excludes manual additions without deleting them and retains last valid draft', async t => {
  const first = create(t); await open(first); apply(first, settings());
  await waitFor(() => first.$('#stock-comparison').dataset.filterMatched === '1');
  first.$('[data-filter-start]').value = dates[8]; first.$('[data-filter-apply]').click();
  assert.match(first.$('[data-filter-error]').textContent, /上次已应用/);
  assert.equal(first.$('#stock-comparison').dataset.filterMatched, '1');
  const second = create(t, null, savedPreferences(first));
  await waitFor(() => second.$('#stock-comparison').dataset.drawn === '1');
  assert.equal(second.$('[data-comparison-row]').dataset.comparisonRow, '000001');
  second.$('[data-comparison-filter]').click(); second.$('[data-filter-close]').click();
  second.$('.scheme-name').value = '日期过滤'; second.$('.scheme-save').click();
  await waitFor(() => second.$('.scheme-list option[value]'));
  const schemes = JSON.parse(second.window.localStorage.getItem('kline30.research-schemes.v1'));
  assert.equal(schemes[0].settings.comparisonFilter.change.min, 10);
  second.$('[data-comparison-filter]').click(); second.$('[data-filter-clear]').click(); second.$('[data-filter-close]').click();
  second.$('.scheme-restore').click(); await waitFor(() => second.$('.scheme-status').textContent.includes('已恢复') && second.$('#stock-comparison').dataset.drawn === '1' && second.$('#stock-comparison').dataset.filterMatched === '1');
  assert.equal(second.$('#stock-comparison').dataset.filterMatched, '1');
  assert.deepEqual(second.errors, []);
});

test('new dates cancel stale filter requests and pending results never enter the comparison', async t => {
  const held = [];
  const ui = create(t, req => req.route === '/api/stock-comparison/filter-metrics' ? new Promise(resolve => held.push({ req, resolve })) : undefined);
  const strict = settings({ operator: 'gt', min: 5, max: null });
  await open(ui); apply(ui, strict); await waitFor(() => held.length === 1);
  assert.equal(ui.$('.comparison-plot').inert, true);
  apply(ui, { ...strict, start: dates[2] }); await waitFor(() => held.length === 2);
  assert.equal(held[0].req.signal.aborted, true);
  const fresh = result(held[1].req.body); fresh.rows[0].returnPct = 5; fresh.rows[1].returnPct = 10;
  held[1].resolve(jsonResponse(fresh));
  await waitFor(() => ui.$('#stock-comparison').dataset.drawn === '1' && ui.$('[data-comparison-row]').dataset.comparisonRow === '000002');
  held[0].resolve(jsonResponse(result(held[0].req.body)));
  await new Promise(resolve => ui.window.requestAnimationFrame(resolve));
  assert.equal(ui.$('[data-comparison-row]').dataset.comparisonRow, '000002');
  assert.equal(ui.$('.comparison-plot').inert, false);
  await waitFor(() => boundaries(ui).length === 1);
  assert.equal(boundaries(ui)[0].dataset.filterDate, dates[7]);
  ui.$('[data-filter-close]').click(); ui.$('[data-comparison-reset]').click();
  await waitFor(() => boundaries(ui).length === 2);
  assert.equal(boundary(ui, 'start').dataset.filterDate, dates[2]);
  assert.deepEqual(ui.errors, []);
});

test('filter date boundaries follow the plotted window, keep valid settings and update when the retained objects stay unchanged', async t => {
  const ui = create(t); await open(ui); ui.$('[data-filter-close]').click();
  ui.$('[data-comparison-reset]').click();
  await waitFor(() => ui.$('#stock-comparison').getAttribute('aria-busy') === 'false' && ui.$('.stock-view').getDateWindow().count === 10);
  ui.$('[data-comparison-filter]').click(); apply(ui, settings({ min: -10, max: 10 }));
  await waitFor(() => boundaries(ui).length === 2 && ui.$('#stock-comparison').dataset.drawn === '2');
  for (const [name, index] of [['start', 1], ['end', 7]]) {
    const line = boundary(ui, name);
    assert.equal(line.dataset.filterDate, dates[index]); assert.equal(line.dataset.filterAt, dates[index] + ' 15:00');
    assert.equal(Number(line.getAttribute('x1')), 66 + (1200 - 82) * index / 9);
    assert.equal(line.getAttribute('x1'), line.getAttribute('x2')); assert.equal(line.getAttribute('stroke-dasharray'), '8,5');
    assert.match(ui.$(`[data-comparison-filter-label="${name}"]`).textContent, new RegExp(dates[index]));
  }
  assert.notEqual(boundary(ui, 'start').getAttribute('stroke'), boundary(ui, 'end').getAttribute('stroke'));
  const prices = () => ui.requests.filter(req => req.route === '/api/stock-comparison/query').length, before = prices();
  const next = { ...settings({ min: -10, max: 10 }), start: dates[2], end: dates[6] }; apply(ui, next);
  await waitFor(() => boundary(ui, 'start')?.dataset.filterDate === dates[2] && boundary(ui, 'end')?.dataset.filterDate === dates[6]
    && ui.$('#stock-comparison').dataset.filterPending === 'false' && ui.$('#stock-comparison').getAttribute('aria-busy') === 'false');
  assert.equal(prices(), before);
  ui.$('[data-filter-start]').value = dates[8]; ui.$('[data-filter-apply]').click();
  assert.match(ui.$('[data-filter-error]').textContent, /上次已应用/); assert.equal(boundary(ui, 'start').dataset.filterDate, dates[2]);
  ui.$('[data-filter-close]').click(); ui.$('.comparison-focus').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  assert.equal(boundary(ui, 'start').dataset.filterDate, dates[2]);
  ui.$('.stock-view').setDateWindow(5, 5);
  await waitFor(() => boundaries(ui).length === 1 && ui.$('#stock-comparison').getAttribute('aria-busy') === 'false');
  assert.equal(boundaries(ui)[0].dataset.comparisonFilterBoundary, 'end');
  assert.equal(Number(boundaries(ui)[0].getAttribute('x1')), 66 + (1200 - 82) / 4);
  assert.equal(reads(ui).length, 2);
  ui.$('[data-comparison-filter]').click(); ui.$('[data-filter-clear]').click(); await waitFor(() => boundaries(ui).length === 0);
  assert.deepEqual(ui.errors, []);
});

test('unseen filter lines report their location and locating them preserves applied filtering and reuses its metrics', async t => {
  const ui = create(t); await open(ui);
  const value = { ...settings({ min: -10, max: 10 }), start: dates[0], end: dates[3] }; apply(ui, value);
  await waitFor(() => ui.$('#stock-comparison').dataset.filterPending === 'false' && ui.$('#stock-comparison').getAttribute('aria-busy') === 'false'
    && ui.$('[data-comparison-filter-visibility]').textContent.includes('起点在当前窗口外') && !ui.$('[data-comparison-filter-locate]').disabled);
  assert.equal(boundaries(ui).length, 0); assert.match(ui.$('[data-comparison-filter-visibility]').textContent, /起点在当前窗口外.*终点在当前窗口外/);
  ui.$('[data-filter-close]').click(); const before = reads(ui).length;
  ui.$('[data-comparison-filter-locate]').click();
  await waitFor(() => boundaries(ui).length === 2 && ui.$('#stock-comparison').dataset.drawn === '2');
  assert.equal(ui.$('.stock-view').getDateWindow().start, dates[0]); assert.equal(ui.$('.stock-view').getDateWindow().end, dates[3]);
  assert.equal(ui.$('.stock-view').getDateWindow().count, 4); assert.equal(reads(ui).length, before);
  assert.match(ui.$('[data-comparison-filter-visibility]').textContent, /起点竖线已显示.*终点竖线已显示/);
  assert.equal(ui.$('.comparison-filter-markers [data-comparison-filter-boundary="start"]'), boundary(ui, 'start'));
  const saved = JSON.parse(savedPreferences(ui)['kline30.page-preferences.v1']).comparisonFilter;
  assert.equal(saved.start, value.start); assert.equal(saved.end, value.end);
  ui.$('[data-comparison-filter]').click(); ui.$('[data-filter-clear]').click();
  await waitFor(() => boundaries(ui).length === 0 && ui.$('[data-comparison-filter-location]').hidden);
  apply(ui, { ...value, start: `${year}-01-01`, end: `${year}-01-03` });
  await waitFor(() => ui.$('#stock-comparison').getAttribute('aria-busy') === 'false' && ui.$('[data-comparison-filter-visibility]').textContent.includes('不在已加载行情内'));
  assert.equal(ui.$('[data-comparison-filter-locate]').disabled, true); assert.equal(boundaries(ui).length, 0);
  assert.deepEqual(ui.errors, []);
});

test('locating weekend dates draws both effective trading boundaries while retaining requested date labels', async t => {
  const ui = create(t, req => {
    if (req.route !== '/api/stock-comparison/filter-metrics') return;
    const data = result(req.body); data.start = dates[0]; data.end = dates[4]; return jsonResponse(data);
  });
  await open(ui); apply(ui, { ...settings({ min: -10, max: 10 }), start: `${year}-01-04`, end: dates[5] });
  await waitFor(() => ui.$('#stock-comparison').dataset.filterPending === 'false' && !ui.$('[data-comparison-filter-locate]').disabled); ui.$('[data-filter-close]').click();
  ui.$('[data-comparison-filter-locate]').click();
  await waitFor(() => boundaries(ui).length === 2);
  assert.equal(ui.$('.stock-view').getDateWindow().start, dates[0]); assert.equal(ui.$('.stock-view').getDateWindow().end, dates[4]);
  assert.equal(boundary(ui, 'start').dataset.filterAt, dates[0] + ' 15:00');
  assert.equal(boundary(ui, 'start').dataset.filterDate, `${year}-01-04`);
  assert.equal(boundary(ui, 'end').dataset.filterAt, dates[4] + ' 15:00'); assert.equal(boundary(ui, 'end').dataset.filterDate, dates[5]);
  assert.match(ui.$('[data-comparison-filter-label="start"]').textContent, /01-04/);
  assert.equal(boundary(ui, 'start').getAttribute('x1'), '66');
  assert.equal(boundary(ui, 'end').getAttribute('x1'), String(1200 - 16));
  assert.deepEqual(ui.errors, []);
});

test('minute range boundaries use first and last visible slots and aggregated periods use the dates within their bars', async t => {
  const ui = create(t, req => {
    if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return;
    const period = new URL(req.url, 'http://localhost').searchParams.get('period');
    if (!['week', 'month'].includes(period)) return;
    const spans = period === 'week' ? [[dates[0], dates[4]], [dates[7], `${year}-01-16`], [`${year}-01-19`, `${year}-01-23`]]
      : [[dates[0], `${year}-01-30`], [`${year}-02-02`, `${year}-02-27`]];
    return jsonResponse({ key: req.route.split('/')[3], code: req.route.split('/')[3] + '.SZ', name: '股票甲', meta: { period },
      periodStarts: Object.fromEntries(spans.map(([start, end]) => [end, start])),
      bars: spans.map(([, end], i) => [end, '15:00', 10 + i, 12 + i, 9 + i, 11 + i, 100]) });
  });
  await open(ui); apply(ui, settings({ min: -10, max: 10 }));
  await waitFor(() => ui.$('#stock-comparison').dataset.filterPending === 'false'); ui.$('[data-filter-close]').click();
  ui.$('[data-comparison-period="30"]').click();
  await waitFor(() => ui.$('[data-comparison-period="30"]').getAttribute('aria-pressed') === 'true' && ui.$('#stock-comparison').getAttribute('aria-busy') === 'false');
  ui.$('[data-comparison-reset]').click(); await waitFor(() => boundaries(ui).length === 2);
  assert.equal(boundary(ui, 'start').dataset.filterAt, dates[1] + ' 10:00');
  assert.equal(boundary(ui, 'end').dataset.filterAt, dates[7] + ' 15:00');
  ui.$('[data-view="chart"]').click(); ui.$('.slot-toggle').click(); ui.$('[data-view="comparison"]').click();
  await waitFor(() => boundary(ui, 'start')?.dataset.filterAt === dates[1] + ' 10:30');
  for (const [period, start, end] of [['week', dates[4], `${year}-01-16`], ['month', `${year}-01-30`, `${year}-01-30`]]) {
    ui.$(`[data-comparison-period="${period}"]`).click();
    await waitFor(() => boundary(ui, 'start')?.dataset.filterAt === start + ' 15:00' && boundary(ui, 'end')?.dataset.filterAt === end + ' 15:00');
    assert.equal(boundary(ui, 'start').dataset.filterDate, dates[1]); assert.equal(boundary(ui, 'end').dataset.filterDate, dates[7]);
    if (period === 'month') assert.equal(boundary(ui, 'start').getAttribute('x1'), boundary(ui, 'end').getAttribute('x1'));
    ui.$('[data-comparison-filter-locate]').click();
    await waitFor(() => ui.$('.stock-view').getDateWindow().count === (period === 'week' ? 2 : 1) && boundaries(ui).length === 2);
  }
  assert.deepEqual(ui.errors, []);
});

test('manual objects pass the same filter and remain saved when excluded, while stock-only changes preserve the filter cache', async t => {
  const ui = create(t); await open(ui);
  const { $, window } = ui;
  $('[data-filter-close]').click(); $('.favorite-toggle[data-favorite-key="000001"]').click(); $('[data-category="favorites"]').click();
  await waitFor(() => $('#stock-comparison').dataset.drawn === '1');
  $('[data-comparison-add]').click(); $('#comparison-add-type').value = 'stocks'; $('#comparison-add-type').dispatchEvent(new window.Event('change'));
  $('[data-comparison-add-key="000002"]').click(); $('#comparison-add-close').click();
  await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  $('[data-comparison-filter]').click(); apply(ui, settings());
  await waitFor(() => $('#stock-comparison').dataset.drawn === '1' && $('[data-comparison-added-key="000002"]').textContent.includes('已过滤'));
  assert.deepEqual(JSON.parse(savedPreferences(ui)['kline30.page-preferences.v1']).comparisonAddedStocks, ['000002']);
  const before = reads(ui).length; $('[data-filter-close]').click(); $('[data-comparison-added-key="000002"]').click();
  assert.match($('[data-comparison-filter-summary]').textContent, /未满足过滤条件/);
  assert.equal(reads(ui).length, before); assert.equal($('#stock-comparison').dataset.drawn, '1');
  $('[data-category="all"]').click(); await waitFor(() => $('#stock-comparison').dataset.filterPending === 'false');
  assert.equal(reads(ui).length, before);
  $('[data-comparison-filter]').click(); $('[data-filter-clear]').click();
  await waitFor(() => $('#stock-comparison').dataset.drawn === '2');
  assert.equal($('[data-comparison-added-key="000002"]').textContent.includes('已过滤'), false);
  assert.deepEqual(ui.errors, []);
});

test('period and adjustment changes recompute fixed-date metrics, refresh invalidates caches and empty matches show a usable clear action', async t => {
  const ui = create(t); await open(ui); apply(ui, settings({}, { enabled: true }));
  await waitFor(() => ui.$('#stock-comparison').dataset.filterPending === 'false' && reads(ui).length === 1);
  ui.$('[data-filter-close]').click();
  ui.$('[data-comparison-period="week"]').click();
  await waitFor(() => reads(ui).length === 2 && ui.$('#stock-comparison').getAttribute('aria-busy') === 'false');
  assert.equal(reads(ui).at(-1).body.period, 'week'); assert.equal(reads(ui).at(-1).body.start, dates[1]);
  ui.$('#adjustment').value = 'none'; ui.$('#adjustment').dispatchEvent(new ui.window.Event('change'));
  await waitFor(() => reads(ui).length === 3 && ui.$('#stock-comparison').getAttribute('aria-busy') === 'false');
  assert.equal(reads(ui).at(-1).body.adjust, 'none');
  ui.$('[data-comparison-refresh]').click();
  await waitFor(() => reads(ui).length > 3 && ui.$('#stock-comparison').getAttribute('aria-busy') === 'false');
  assert.equal(reads(ui).at(-1).body.refresh, true);
  ui.$('[data-comparison-filter]').click(); apply(ui, settings({ min: 100, max: 200 }));
  await waitFor(() => ui.$('#stock-comparison').dataset.filterMatched === '0' && ui.$('#stock-comparison').getAttribute('aria-busy') === 'false' && !ui.$('[data-comparison-rows] [data-comparison-row]'));
  assert.equal(ui.$('[data-comparison-rows] [data-comparison-row]'), null);
  ui.$('[data-filter-clear]').click(); await waitFor(() => ui.$('#stock-comparison').dataset.drawn === '2');
  assert.deepEqual(ui.errors, []);
});
