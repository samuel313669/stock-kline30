const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../frontend/indicator-stats-core.js');
const { setup, waitFor, stocks, dates, year, jsonResponse, allTimeframesFixture, savedPreferences } = require('./ui-fixture.cjs');

const samples = [
  { change: [], amplitude: [] },
  { change: [5, -5, 0], amplitude: [7, 7, 0] },
  { change: [6, -6, 0], amplitude: [8, 8, 7] },
  { change: [10, 0, 0], amplitude: [9, 7, 1] },
  { change: [0, 0, 0], amplitude: [10, 0, 0] },
  { change: [0, 0, 0], amplitude: [0, 0, 0] },
  { change: [0, 0, 0], amplitude: [0, 0, 0] },
  { change: [-10, 0, 0], amplitude: [9, 0, 0] },
  { change: [0, 0, 0], amplitude: [0, 0, 0] },
  { change: [0, 0, 0], amplitude: [0, 0, 0] }
];

function priceRows(thresholds) {
  return samples.map((sample, i) => {
    const row = { date: dates[i], at: dates[i] + ' 15:00', scopeTotal: 4 };
    for (const group of ['change', 'amplitude']) {
      const values = sample[group], eligible = values.length;
      const counts = group === 'change' ? { up: values.filter(value => value > thresholds.change).length,
        down: values.filter(value => value < -thresholds.change).length }
        : { above: values.filter(value => value > thresholds.amplitude).length };
      row[group] = { eligible, scopeTotal: 4, unavailable: 4 - eligible, counts,
        denominators: Object.fromEntries(Object.keys(counts).map(key => [key, eligible])),
        rates: Object.fromEntries(Object.entries(counts).map(([key, count]) => [key, eligible ? count / eligible * 100 : null])) };
    }
    return row;
  });
}

function fixture({ legacy = false } = {}) {
  const jobs = new Map(), completed = new Map();
  return req => {
    if (req.route === '/api/stocks') return jsonResponse({ stocks: [...stocks,
      { ...stocks[0], key: '000003', code: '000003.SZ', name: '股票丙' },
      { ...stocks[0], key: '000004', code: '000004.SZ', name: '股票丁' }], meta: {} });
    if (req.route === '/api/groups') return jsonResponse({ groups: { industry: [{ id: 'industry:a', name: '行业甲', codes: ['000001'] }],
      concept: [], board: [], style: [] }, watchlist: [], meta: {} });
    if (/^\/api\/indicator-stats\/jobs\/[^/]+\/cancel$/.test(req.route)) return jsonResponse({ status: 'cancelled' });
    if (req.route === '/api/indicator-stats/jobs') {
      const key = JSON.stringify({ ...req.body, refresh: false });
      if (!req.body.refresh && completed.has(key)) return jsonResponse({ ...completed.get(key), cacheHit: true });
      const id = 'prices-' + (jobs.size + 1);
      jobs.set(id, { ...req.body, ...core.catalog(req.body.parameters, req.body.period, req.body.lookbacks) });
      const job = { id, version: id, status: 'complete', total: 4, processed: 4 };
      completed.set(key, job); return jsonResponse(job);
    }
    if (req.route === '/api/indicator-stats/query') {
      const job = jobs.get(req.body.version), selected = req.body.metricIds || [req.body.metric];
      const times = ['day', 'week', 'month'].includes(job.period) ? ['15:00'] : ['10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00'];
      const series = job.metrics.filter(row => selected.includes(row.id)).flatMap(metric => dates.flatMap((date, i) => times.map(time => ({
        ...metric, at: date + ' ' + time, scopeTotal: 4, eligible: i ? 3 : 0,
        counts: { high: 2, low: 1, bull: 2, bear: 1 }, denominators: { high: i ? 3 : 0, low: i ? 3 : 0, bull: i ? 3 : 0, bear: i ? 3 : 0 }
      }))));
      const dailyBreadth = dates.map(date => ({ date, at: date + ' 15:00', eligible: 4, scopeTotal: 4,
        up: 1, down: 1, flat: 2, upRate: 25, downRate: 25 }));
      return jsonResponse({ version: req.body.version, period: job.period, series, dailyBreadth, coverage: { total: 4, issues: [] },
        ...(req.body.dailyThresholds && !legacy ? { dailyThresholds: req.body.dailyThresholds, dailyThresholdStats: priceRows(req.body.dailyThresholds) } : {}) });
    }
    if (req.route === '/api/stock-comparison/query') return jsonResponse({ series: req.body.codes.map(key => ({ key,
      segments: [req.body.timeline.map((_, i) => [i, i / 10])], lastPct: 1, count: req.body.timeline.length,
      lastAt: req.body.timeline.at(-1), missing: 0, meta: {} })), issues: [] });
    return allTimeframesFixture(req);
  };
}

function create(t, { intercept, period = 'day', storage = {}, legacy = false } = {}) {
  const respond = fixture({ legacy });
  const ui = setup(t, req => intercept?.(req, respond) || respond(req), null, {
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period, adjustment: 'none', view: 'chart' }), ...storage
  });
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  ui.window.HTMLCanvasElement.prototype.getContext = () => drawing;
  return ui;
}

const node = (ui, group, i = 3) => ui.$(`[data-statistics-group="${group}"][data-statistics-marker-at="${dates[i]} 15:00"]`);
const jobs = ui => ui.requests.filter(req => req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'chart-markers').length;
const queries = ui => ui.requests.filter(req => req.route === '/api/indicator-stats/query');
const settings = ui => JSON.parse(savedPreferences(ui)['kline30.chart-statistics-markers.v1']);
function edit(ui, group, value) {
  const input = ui.$(`[data-stat-marker-price-threshold="${group}"]`);
  input.value = String(value); input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
}
async function enable(ui) {
  await waitFor(() => ui.$('.chart-svg'));
  ui.$('[data-chart-statistics]').click(); await waitFor(() => ui.$('[data-statistics-group="amplitude"]'));
}

test('daily price markers use 5%/7% defaults and ignore the breadth date filter while showing valid counts', async t => {
  const ui = create(t); await enable(ui);
  assert.equal(ui.$('[data-stat-marker-price-threshold="change"]').value, '5');
  assert.equal(ui.$('[data-stat-marker-price-threshold="amplitude"]').value, '7');
  assert.equal(ui.$('[data-statistics-group="records"]'), null);
  assert.equal(ui.$('[data-statistics-group="breadth"]'), null);
  assert.equal(node(ui, 'change', 1), null); assert.equal(node(ui, 'amplitude', 1), null);
  assert.equal(node(ui, 'change', 2).dataset.statisticsState, 'neutral');
  assert.equal(node(ui, 'change', 2).getAttribute('stroke'), '#91a1b8');
  assert.equal(node(ui, 'change', 3).dataset.statisticsState, 'rise');
  assert.equal(node(ui, 'change', 7).dataset.statisticsState, 'fall');
  assert.equal(node(ui, 'amplitude', 2).dataset.statisticsState, 'amplitude');
  ui.$('.stock-view').focusTime(dates[2] + ' 15:00');
  assert.match(ui.$('.statistics-marker-tip').textContent, /上涨 > \+5% 1只 \(33.33%\).*下跌 < −5% 1只 \(33.33%\)/s);
  assert.match(ui.$('.statistics-threshold-summary').textContent, /日振幅 > 7%：2只 \(66.67%\).*有效 3\/4/s);
  ui.$('[data-stat-marker-filter]').click(); await waitFor(() => node(ui, 'records'));
  const positions = ['records', 'breadth', 'change', 'amplitude'].map(group => Number(node(ui, group).getAttribute('x1')));
  assert.ok(positions.every((value, i) => i === 0 || value > positions[i - 1]));
  const oldPosition = node(ui, 'amplitude').getAttribute('x1'), calls = ui.requests.length;
  ui.$('[data-stat-marker-group="records"]').click();
  assert.equal(node(ui, 'amplitude').getAttribute('x1'), oldPosition);
  assert.equal(ui.requests.length, calls); assert.deepEqual(ui.errors, []);
});

test('threshold changes query cached samples without jobs and reject invalid input while persisting valid settings', async t => {
  const ui = create(t); await enable(ui);
  const builds = jobs(ui);
  edit(ui, 'change', 6.5); await waitFor(() => queries(ui).at(-1).body.dailyThresholds.change === 6.5 && !node(ui, 'change', 2) && node(ui, 'amplitude', 2));
  assert.equal(jobs(ui), builds); assert.ok(node(ui, 'amplitude', 2));
  const count = queries(ui).length;
  for (const value of ['', '-1', 'NaN', 'Infinity']) {
    edit(ui, 'change', value);
    assert.match(ui.$('[data-stat-marker-price-note]').textContent, /非负有限数/);
    assert.equal(settings(ui).priceThresholdsByScope.all.change, 6.5);
    assert.equal(queries(ui).length, count); assert.ok(node(ui, 'change', 3));
  }
  edit(ui, 'amplitude', ''); edit(ui, 'change', 6.25);
  assert.equal(settings(ui).priceThresholdsByScope.all.change, 6.5);
  edit(ui, 'amplitude', 7);
  await waitFor(() => queries(ui).at(-1).body.dailyThresholds.change === 6.25 && node(ui, 'amplitude', 2));
  assert.equal(settings(ui).priceThresholdsByScope.all.change, 6.25);
  edit(ui, 'change', 6.5); edit(ui, 'amplitude', 1000);
  await waitFor(() => queries(ui).at(-1).body.dailyThresholds.amplitude === 1000 && !ui.$('[data-statistics-group="amplitude"]'));
  edit(ui, 'amplitude', 0); await waitFor(() => node(ui, 'amplitude', 1));
  ui.$('.scheme-name').value = '每日幅度统计'; ui.$('.scheme-save').click();
  edit(ui, 'change', 20); await waitFor(() => !ui.$('[data-statistics-group="change"]'));
  ui.$('.scheme-restore').click(); await waitFor(() => node(ui, 'change', 3));
  assert.equal(ui.$('[data-stat-marker-price-threshold="change"]').value, '6.5');
  assert.equal(ui.$('[data-stat-marker-price-threshold="amplitude"]').value, '0');
  const reopened = create(t, { storage: savedPreferences(ui) }); await waitFor(() => node(reopened, 'change', 3));
  assert.equal(reopened.$('[data-stat-marker-price-threshold="change"]').value, '6.5');
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
});

test('scope profiles keep independent price thresholds and old settings migrate new groups to defaults', async t => {
  const ui = create(t, { storage: { 'kline30.chart-statistics-markers.v1': JSON.stringify({ enabled: false, scope: 'all', lookback: 20,
    metric: 'sma', groups: { records: false, breadth: true } }) } }); await enable(ui);
  assert.deepEqual(settings(ui).groups, { records: false, breadth: true, change: true, amplitude: true });
  edit(ui, 'change', 9); await waitFor(() => queries(ui).at(-1).body.dailyThresholds.change === 9 && !node(ui, 'change', 2) && node(ui, 'change', 3));
  ui.$('[data-category="industry"]').click();
  const group = ui.$('#stock-group'); group.value = 'industry:a'; group.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  const scope = ui.$('[data-stat-marker-scope]'); scope.value = 'list'; scope.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await waitFor(() => node(ui, 'change', 2));
  assert.equal(ui.$('[data-stat-marker-price-threshold="change"]').value, '5');
  edit(ui, 'change', 8); await waitFor(() => queries(ui).at(-1).body.dailyThresholds.change === 8 && !node(ui, 'change', 2) && node(ui, 'change', 3));
  ui.$('[data-category="all"]').click(); await waitFor(() => node(ui, 'change', 2));
  assert.equal(ui.$('[data-stat-marker-price-threshold="change"]').value, '5');
  scope.value = 'all'; scope.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await waitFor(() => !node(ui, 'change', 2) && node(ui, 'change', 3));
  assert.equal(ui.$('[data-stat-marker-price-threshold="change"]').value, '9');
  assert.equal(settings(ui).priceThresholdsByScope.industry.change, 8); assert.deepEqual(ui.errors, []);
});

test('new minute groups are drawn once per date on desktop and mobile even with the breadth filter off', async t => {
  for (const width of [1440, 390]) {
    const ui = create(t, { period: '30' }); await enable(ui);
    ui.window.innerWidth = width; ui.window.dispatchEvent(new ui.window.Event('resize'));
    ui.$('[data-stat-marker-filter]').click();
    for (const group of ['change', 'amplitude']) {
      const shapes = [...ui.window.document.querySelectorAll(`[data-statistics-group="${group}"]`)];
      const markedDates = shapes.map(shape => shape.dataset.statisticsMarkerAt.slice(0, 10));
      assert.equal(markedDates.length, new Set(markedDates).size);
      assert.ok(shapes.every(shape => shape.dataset.statisticsMarkerAt.endsWith('10:00')));
    }
    assert.deepEqual(ui.errors, []);
  }
});

test('week and month markers choose the last qualifying date separately for each group and retain daily details', async t => {
  for (const period of ['week', 'month']) {
    const ui = create(t, { period }); await enable(ui);
    const container = ui.window.document.createElement('section');
    const respond = fixture();
    const markers = ui.window.createChartStatisticsMarkers({ root: container, request: async (url, options = {}) => {
      const response = await respond({ route: url, body: options.body || {} }); return response.json();
    }, getScope: () => ({ category: 'all', label: '全市场', codes: stocks.map(stock => stock.key) }),
    getContext: () => ({ period, adjustment: 'none', settings: ui.window.KlineIndicators.defaults() }), onChange() {}, escapeHTML: value => value });
    markers.setEnabled(true); await waitFor(() => markers.snapshot(dates[6], '15:00', period));
    const point = markers.snapshot(period === 'week' ? dates[6] : dates[9], '15:00', period);
    const styles = markers.markerStyles(point);
    assert.equal(styles.find(style => style.group === 'change').at, dates[period === 'week' ? 3 : 7] + ' 15:00');
    assert.equal(styles.find(style => style.group === 'amplitude').at, dates[period === 'week' ? 4 : 7] + ' 15:00');
    const details = markers.lines(point).join(' ');
    assert.ok(details.includes(dates[2] + ' 日涨跌幅')); assert.ok(details.includes(dates[4] + ' 日振幅'));
    markers.setEnabled(false); assert.deepEqual(ui.errors, []);
  }
});

test('stale price queries cannot replace newer thresholds or republish after disabling', async t => {
  let pending;
  const ui = create(t, { intercept: (req, respond) => req.route === '/api/indicator-stats/query' && req.body.dailyThresholds?.change === 8
    ? new Promise(resolve => { pending = { req, resolve, respond }; }) : undefined }); await enable(ui);
  edit(ui, 'change', 8); await waitFor(() => pending);
  edit(ui, 'change', 6.5); await waitFor(() => queries(ui).at(-1).body.dailyThresholds.change === 6.5 && node(ui, 'change', 3));
  assert.equal(pending.req.signal.aborted, true);
  pending.resolve(pending.respond(pending.req)); await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(node(ui, 'change', 3)); assert.equal(node(ui, 'change', 2), null);
  pending = null; edit(ui, 'change', 8); await waitFor(() => pending);
  ui.$('[data-chart-statistics]').click(); assert.equal(pending.req.signal.aborted, true);
  pending.resolve(pending.respond(pending.req)); await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(ui.$('[data-statistics-marker-at]'), null); assert.deepEqual(ui.errors, []);
});

test('price settings changed during initial loading are queried again before publishing the new groups', async t => {
  let pending;
  const ui = create(t, { intercept: (req, respond) => req.route === '/api/indicator-stats/query' && req.body.dailyThresholds?.change === 5
    ? new Promise(resolve => { pending = { req, resolve, respond }; }) : undefined });
  await waitFor(() => ui.$('.chart-svg')); ui.$('[data-chart-statistics]').click(); await waitFor(() => pending);
  edit(ui, 'change', 6.5); pending.resolve(pending.respond(pending.req));
  await waitFor(() => node(ui, 'change', 3));
  assert.equal(node(ui, 'change', 2), null); assert.equal(jobs(ui), 1); assert.equal(queries(ui).length, 2);
  assert.deepEqual(ui.errors, []);
});

test('legacy services report missing price statistics while preserving the original groups', async t => {
  const ui = create(t, { legacy: true }); await waitFor(() => ui.$('.chart-svg'));
  ui.$('[data-chart-statistics]').click();
  await waitFor(() => ui.$('[data-stat-marker-price-note]').textContent.includes('服务尚未提供'));
  assert.equal(ui.$('[data-statistics-group="change"]'), null); assert.equal(ui.$('[data-statistics-group="amplitude"]'), null);
  ui.$('[data-stat-marker-filter]').click(); await waitFor(() => node(ui, 'records'));
  assert.deepEqual(ui.errors, []);
});

test('new marker styles are independent and stock comparison uses the same groups and daily deduplication', async t => {
  const ui = create(t); await enable(ui);
  const select = ui.$('[data-stat-marker-style="amplitude"]'); select.value = 'diamond'; select.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await waitFor(() => node(ui, 'amplitude')?.dataset.eventStyle === 'diamond'); assert.equal(node(ui, 'change').dataset.eventStyle, 'line');
  const calls = jobs(ui);
  ui.$('[data-view="comparison"]').click();
  await waitFor(() => ui.$('[data-comparison-marker-kind="statisticsChange"]') && ui.$('[data-comparison-marker-kind="statisticsAmplitude"]'));
  assert.equal(ui.$('[data-comparison-marker-kind="statisticsAmplitude"]').dataset.eventStyle, 'diamond');
  const matches = [...ui.window.document.querySelectorAll('[data-comparison-marker-kind="statisticsAmplitude"]')].map(shape => shape.dataset.comparisonMarkerAt);
  assert.equal(matches.length, new Set(matches).size); assert.equal(jobs(ui), calls);
  assert.deepEqual(ui.errors, []);
});
