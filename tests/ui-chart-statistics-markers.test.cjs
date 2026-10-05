const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../indicator-stats-core.js');
const { setup, waitFor, jsonResponse, dates, year, stocks, markerBoards, allTimeframesFixture, tradingFixture, tradingStorage, referenceFixture, savedPreferences } = require('./ui-fixture.cjs');

const change = (ui, selector, value) => { ui.$(selector).value = value; ui.$(selector).dispatchEvent(new ui.window.Event('change', { bubbles: true })); };
const chartStorage = () => ({ 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day', adjustment: 'none', view: 'chart' }) });
function statisticsFixture() {
  const jobs = new Map();
  return req => {
    if (/^\/api\/indicator-stats\/jobs\/[^/]+\/cancel$/.test(req.route)) return jsonResponse({ status: 'cancelled' });
    if (req.route === '/api/indicator-stats/jobs') {
      const id = 'markers-' + (jobs.size + 1), description = core.catalog(req.body.parameters, req.body.period, req.body.lookbacks);
      jobs.set(id, { ...req.body, ...description });
      return jsonResponse({ id, version: id, status: 'complete', total: 25, processed: 25 });
    }
    if (req.route === '/api/indicator-stats/query') {
      const job = jobs.get(req.body.version), metric = job.metrics.find(row => row.id === req.body.metric);
      const times = ['day', 'week', 'month'].includes(job.period) ? ['15:00'] : [570, 780].flatMap(start => Array.from({ length: 120 / Number(job.period) }, (_, i) => start + (i + 1) * Number(job.period)))
        .map(minute => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`);
      const series = dates.flatMap((date, day) => times.map(time => ({ ...metric, at: date + ' ' + time, eligible: day ? 20 : 0, scopeTotal: 25,
        counts: { high: day + 1, low: 2, bull: 3, bear: 4 }, denominators: { high: day ? 20 : 0, low: day ? 20 : 0, bull: day ? 20 : 0, bear: day ? 20 : 0 } })));
      return jsonResponse({ period: job.period, version: req.body.version, metric: metric.id, series, coverage: { total: 25, success: 20, issues: [{ reason: '缺行情' }] } });
    }
    return referenceFixture(req) || allTimeframesFixture(req);
  };
}

test('chart statistics are lazy, align counts to candle dates, explain missing samples and share both marker styles', async t => {
  const ui = setup(t, statisticsFixture(), undefined, chartStorage()), { $, window } = ui;
  await waitFor(() => $('.stock-view'));
  assert.equal(ui.requests.filter(row => row.route.startsWith('/api/indicator-stats')).length, 0);
  $('[data-chart-statistics]').click();
  await waitFor(() => $('[data-statistics-marker-at]'));
  assert.equal(ui.requests.find(row => row.route === '/api/indicator-stats/jobs').body.codes, null);
  assert.match($(`[data-statistics-marker-at="${dates[3]} 15:00"] title`).textContent, /新高 4只 · 新低 2只/);
  assert.match($(`[data-statistics-marker-at="${dates[0]} 15:00"] title`).textContent, /—（无有效样本）/);
  const calls = ui.requests.length;
  for (const style of ['triangle', 'line']) {
    change(ui, '.marker-style', style);
    await waitFor(() => $('[data-statistics-marker-at]')?.dataset.eventStyle === style);
    assert.equal($('[data-statistics-marker-at]').tagName.toLowerCase(), style === 'triangle' ? 'path' : 'line');
    assert.equal(ui.requests.length, calls);
  }
  $(`[data-date="${dates[3]}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.match($('.statistics-marker-tip').textContent, /新高 4只.*多头 3只.*空头 4只.*20\/25/);
  const saved = savedPreferences(ui), reopened = setup(t, statisticsFixture(), undefined, saved);
  await waitFor(() => reopened.$('[data-statistics-marker-at]'));
  assert.equal(reopened.$('[data-chart-statistics]').getAttribute('aria-pressed'), 'true');
  $('.stock-view').focusTime(dates[3] + ' 15:00');
  $('[data-chart-statistics]').click();
  await waitFor(() => !$('[data-statistics-marker-at]'));
  await waitFor(() => !$('.statistics-marker-tip'));
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
});

test('chart statistics follow all eight periods and matching intraday timestamps without carrying a previous period', async t => {
  const ui = setup(t, statisticsFixture(), undefined, chartStorage());
  await waitFor(() => ui.$('.stock-view')); ui.$('[data-chart-statistics]').click();
  for (const period of ['day', '5', '15', '30', '60', '120', 'week', 'month']) {
    if (period !== 'day') ui.$(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => ui.$('[data-stat-marker-status]').textContent.includes('个统计时间点')
      && ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').at(-1).body.period === period && ui.$('[data-statistics-marker-at]'));
    const at = ui.$('[data-statistics-marker-at]').dataset.statisticsMarkerAt;
    assert.ok(ui.$(`[data-date="${at.slice(0, 10)}"][data-time="${at.slice(11)}"]`), period + ' ' + at);
    assert.equal(ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').at(-1).body.adjust, 'none');
  }
  assert.deepEqual(ui.errors, []);
});

test('list scope, metric and window changes update the job and research schemes restore statistics marker settings', async t => {
  const ui = setup(t, statisticsFixture(), undefined, chartStorage());
  await waitFor(() => ui.$('.stock-view')); ui.$('[data-chart-statistics]').click();
  await waitFor(() => ui.$('[data-statistics-marker-at]'));
  change(ui, '[data-stat-marker-scope]', 'list');
  change(ui, '[data-stat-marker-lookback]', '5');
  change(ui, '[data-stat-marker-metric]', 'macd');
  await waitFor(() => ui.$('[data-statistics-marker-at] title')?.textContent.includes('MACD'));
  const body = ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').at(-1).body;
  assert.deepEqual(body.codes, stocks.map(stock => stock.key)); assert.deepEqual(body.lookbacks, [5]);
  ui.$('.scheme-name').value = '统计标记'; ui.$('.scheme-save').click();
  await waitFor(() => ui.$('.scheme-status').textContent.includes('已保存'));
  ui.$('[data-chart-statistics]').click(); ui.$('.scheme-restore').click();
  await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复') && ui.$('[data-statistics-marker-at]'));
  assert.equal(ui.$('[data-stat-marker-scope]').value, 'list'); assert.equal(ui.$('[data-stat-marker-lookback]').value, '5');
  assert.equal(ui.$('[data-stat-marker-metric]').value, 'macd'); assert.deepEqual(ui.errors, []);
  ui.$('#stock-search').value = 'gpj'; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  await waitFor(() => ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').at(-1).body.codes.length === 1 && ui.$('[data-statistics-marker-at]'));
  assert.deepEqual(ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').at(-1).body.codes, ['000001']);
  change(ui, '#adjustment', 'hfq');
  await waitFor(() => ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').at(-1).body.adjust === 'hfq' && ui.$('[data-statistics-marker-at]'));
  const calls = ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').length;
  ui.$('[data-chart-overlay="sma"]').click(); ui.$('[data-chart-parameters]').click();
  await waitFor(() => ui.$('#chart-indicators [data-parameter-group="ma"]'));
  ui.$('#chart-indicators [data-parameter-group="ma"]').value = '3,7,15';
  ui.$('#chart-indicators [data-parameter-group="ma"]').dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  ui.$('#chart-indicators .indicator-apply').click();
  await waitFor(() => ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').length > calls && ui.$('[data-statistics-marker-at]'));
  assert.deepEqual(ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').at(-1).body.parameters.dailyParameters.ma.periods, [3, 7, 15]);
  assert.deepEqual(ui.errors, []);
});

test('late statistics queries and starts cannot republish markers after period changes or disabling', async t => {
  const fixture = statisticsFixture(); let release, blockQuery = true, blockStart = false;
  const ui = setup(t, req => {
    const response = fixture(req);
    if ((req.route === '/api/indicator-stats/query' && blockQuery) || (req.route === '/api/indicator-stats/jobs' && blockStart)) {
      blockQuery = blockStart = false;
      return new Promise(resolve => { release = () => resolve(response); });
    }
    return response;
  }, undefined, chartStorage());
  await waitFor(() => ui.$('.stock-view')); ui.$('[data-chart-statistics]').click(); await waitFor(() => release);
  const oldQuery = release; ui.$('.chart-period-button[data-period="week"]').click();
  await waitFor(() => ui.$('[data-stat-marker-status]').textContent.startsWith('周线 ·') && ui.$('[data-statistics-marker-at]'));
  oldQuery(); await new Promise(resolve => setTimeout(resolve, 25));
  assert.ok(ui.$('[data-stat-marker-status]').textContent.startsWith('周线 ·'));
  release = null; blockStart = true; ui.$('[data-stat-marker-refresh]').click(); await waitFor(() => release);
  ui.$('[data-chart-statistics]').click(); release(); await new Promise(resolve => setTimeout(resolve, 25));
  await waitFor(() => ui.requests.some(req => req.route === '/api/indicator-stats/jobs/markers-3/cancel'));
  assert.equal(ui.$('[data-statistics-marker-at]'), null); assert.match(ui.$('[data-stat-marker-status]').textContent, /已关闭/);
  assert.deepEqual(ui.errors, []);
});

test('marker period, scope and visibility changes cancel running jobs before replacement starts', async t => {
  const fixture = statisticsFixture(); let cancelling, complete = false;
  const ui = setup(t, req => {
    const response = fixture(req);
    if (req.route === '/api/indicator-stats/jobs') return response.json().then(job => jsonResponse({ ...job, status: 'running', processed: 0 }));
    if (req.route === '/api/indicator-stats/jobs/markers-1/cancel') return new Promise(resolve => { cancelling = () => resolve(response); });
    if (/^\/api\/indicator-stats\/jobs\/[^/]+$/.test(req.route)) return jsonResponse({ id: req.route.split('/').at(-1), version: req.route.split('/').at(-1), status: complete ? 'complete' : 'running', total: 25 });
    return response;
  }, undefined, chartStorage());
  await waitFor(() => ui.$('.stock-view')); ui.$('[data-chart-statistics]').click();
  await waitFor(() => ui.$('[data-stat-marker-status]').textContent.includes('复用'));
  ui.$('.chart-period-button[data-period="week"]').click(); await waitFor(() => cancelling);
  change(ui, '[data-stat-marker-scope]', 'list');
  await new Promise(resolve => setTimeout(resolve, 225));
  assert.equal(ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').length, 1);
  cancelling(); await waitFor(() => ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').length === 2);
  assert.equal(ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').at(-1).body.period, 'week');
  assert.deepEqual(ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').at(-1).body.codes, stocks.map(stock => stock.key));
  await waitFor(() => ui.$('[data-stat-marker-status]').textContent.includes('复用'));
  ui.$('[data-chart-statistics]').click();
  await waitFor(() => ui.requests.some(req => req.route === '/api/indicator-stats/jobs/markers-2/cancel'));
  assert.equal(ui.$('[data-statistics-marker-at]'), null);
  const jobsBefore = ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').length;
  complete = true; await new Promise(resolve => setTimeout(resolve, 1100));
  assert.equal(ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').length, jobsBefore);
  assert.equal(ui.$('[data-statistics-marker-at]'), null);
  assert.deepEqual(ui.errors, []);
});

test('late marker creation responses are cancelled before starting the latest configuration', async t => {
  const fixture = statisticsFixture(); let release, creatingSignal;
  const ui = setup(t, req => {
    const response = fixture(req);
    if (req.route === '/api/indicator-stats/jobs' && req.body.period === 'day') {
      creatingSignal = req.signal;
      return new Promise(resolve => { release = () => response.json().then(job => resolve(jsonResponse({ ...job, status: 'queued' }))); });
    }
    return response;
  }, undefined, chartStorage());
  await waitFor(() => ui.$('.stock-view')); ui.$('[data-chart-statistics]').click(); await waitFor(() => release);
  ui.$('.chart-period-button[data-period="week"]').click(); change(ui, '[data-stat-marker-lookback]', '5');
  await new Promise(resolve => setTimeout(resolve, 225));
  assert.equal(ui.requests.filter(req => req.route === '/api/indicator-stats/jobs').length, 1);
  assert.equal(creatingSignal?.aborted || false, false);
  await release(); await waitFor(() => ui.$('[data-stat-marker-status]').textContent.startsWith('周线 ·') && ui.$('[data-statistics-marker-at]'));
  const cancelled = ui.requests.findIndex(req => req.route === '/api/indicator-stats/jobs/markers-1/cancel');
  const replacement = ui.requests.findIndex(req => req.route === '/api/indicator-stats/jobs' && req.body.period === 'week');
  assert.ok(cancelled >= 0 && replacement > cancelled);
  assert.deepEqual(ui.requests[replacement].body.lookbacks, [5]); assert.deepEqual(ui.errors, []);
});

const referenceSettings = { enabled: true, sourceMode: 'manual', boardIds: ['sh:000001', 'sh:881001'], thresholds: {
  up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: true, value: 5 }
} };
function overlapFixture(req) {
  if (req.route === '/api/board-indices') return jsonResponse({ indices: markerBoards, meta: {} });
  if (req.route === '/api/board-indices/markers') {
    const index = { boardId: 'sh:000001', name: '上证指数', change: 17, amplitude: 20, reasons: ['up', 'amplitude'] };
    const industry = { boardId: 'sh:881001', name: '煤炭', change: -1, amplitude: 8, reasons: ['amplitude'] };
    return jsonResponse({ markers: [{ date: dates[0], sources: [index] }, { date: dates[1], sources: [industry] }, { date: dates[3], sources: [index, industry] }], boards: [], issues: [] });
  }
  return referenceFixture(req) || tradingFixture(req);
}

test('industry shapes and colors dominate stronger index overlaps on main and comparison charts, with index fallback when hidden', async t => {
  const ui = setup(t, overlapFixture, referenceSettings, tradingStorage()), { $, window } = ui;
  await waitFor(() => $(`[data-reference-marker-date="${dates[3]}"]`) && !$('.trading-run').disabled);
  $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  $('.trading-add-comparison').click(); await waitFor(() => $('[data-comparison-reference-date]'));
  const main = date => $(`[data-reference-marker-date="${date}"]`);
  const comparison = date => $(`[data-comparison-reference-date="${date}"] [data-event-style]`);
  for (const style of ['line', 'triangle']) {
    change(ui, '.marker-style', style);
    await waitFor(() => main(dates[3])?.dataset.eventStyle === style);
    assert.equal(main(dates[0]).dataset.referenceMarkerType, 'index'); assert.equal(main(dates[3]).dataset.referenceMarkerType, 'industry');
    if (style === 'line') {
      assert.equal(main(dates[0]).getAttribute('stroke-dasharray'), '6,4'); assert.equal(main(dates[3]).getAttribute('stroke-dasharray'), 'none');
    } else {
      assert.equal(main(dates[0]).getAttribute('fill'), 'none'); assert.equal(main(dates[3]).getAttribute('fill'), main(dates[3]).getAttribute('stroke'));
    }
    assert.equal(main(dates[3]).getAttribute('stroke'), main(dates[1]).getAttribute('stroke'));
    assert.match(main(dates[3]).querySelector('title').textContent, /上证指数.*煤炭.*行业标记（重叠时优先）.*线色依据：煤炭/);
    assert.equal(comparison(dates[3]).getAttribute('stroke'), main(dates[3]).getAttribute('stroke'));
    assert.equal(comparison(dates[3]).getAttribute(style === 'line' ? 'stroke-dasharray' : 'fill'), main(dates[3]).getAttribute(style === 'line' ? 'stroke-dasharray' : 'fill'));
  }
  const reads = ui.requests.length;
  $('[data-chart-references="industries"]').click(); await waitFor(() => main(dates[3])?.dataset.referenceMarkerType === 'index');
  assert.equal(main(dates[3]).getAttribute('stroke'), main(dates[0]).getAttribute('stroke'));
  assert.equal(main(dates[3]).getAttribute('fill'), 'none'); assert.equal(ui.requests.length, reads);
  assert.equal($(`[data-comparison-reference-date="${dates[3]}"]`).dataset.comparisonReferenceType, 'index');
  assert.deepEqual(ui.errors, []);
});

test('industry priority also applies when daily sources merge into weekly or monthly candles', async t => {
  for (const period of ['week', 'month']) {
    const end = `${year}-01-${period === 'week' ? '09' : '30'}`, storage = chartStorage();
    storage['kline30.page-preferences.v1'] = JSON.stringify({ version: 1, year, stock: '000001', period, adjustment: 'none', view: 'chart' });
    const ui = setup(t, req => {
      if (/^\/api\/stocks\/\d{6}$/.test(req.route)) return jsonResponse({ ...stocks[0], bars: [[end, '15:00', 20, 22, 19, 21, 1000]], periodStarts: { [end]: dates[0] }, meta: { period } });
      return overlapFixture(req);
    }, referenceSettings, storage);
    await waitFor(() => ui.$(`[data-reference-marker-date="${end}"]`));
    const marker = ui.$(`[data-reference-marker-date="${end}"]`);
    assert.equal(marker.dataset.referenceMarkerType, 'industry'); assert.equal(marker.getAttribute('stroke-dasharray'), 'none');
    assert.match(marker.querySelector('title').textContent, /线色依据：煤炭/); assert.deepEqual(ui.errors, []);
  }
});
