const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../indicator-stats-core.js');
const { setup, waitFor, jsonResponse, dates, year, stocks, markerBoards, allTimeframesFixture, tradingFixture, tradingStorage, referenceFixture, savedPreferences } = require('./ui-fixture.cjs');

const change = (ui, selector, value) => { ui.$(selector).value = value; ui.$(selector).dispatchEvent(new ui.window.Event('change', { bubbles: true })); };
const chartStorage = () => ({ 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day', adjustment: 'none', view: 'chart' }),
  'kline30.chart-statistics-markers.v1': JSON.stringify({ enabled: false, scope: 'all', lookback: 20, metric: 'sma' }) });
function statisticsFixture(reuseCompleted = false) {
  const jobs = new Map(), completed = new Map();
  return req => {
    if (/^\/api\/indicator-stats\/jobs\/[^/]+\/cancel$/.test(req.route)) return jsonResponse({ status: 'cancelled' });
    if (req.route === '/api/indicator-stats/jobs') {
      const key = JSON.stringify({ ...req.body, refresh: false });
      if (reuseCompleted && !req.body.refresh && completed.has(key)) return jsonResponse({ ...completed.get(key), cacheHit: true });
      const id = 'markers-' + (jobs.size + 1), description = core.catalog(req.body.parameters, req.body.period, req.body.lookbacks);
      jobs.set(id, { ...req.body, ...description });
      const job = { id, version: id, status: 'complete', total: 25, processed: 25 };
      completed.set(key, job);
      return jsonResponse(job);
    }
    if (req.route === '/api/indicator-stats/query') {
      const job = jobs.get(req.body.version), metric = job.metrics.find(row => row.id === req.body.metric);
      const metrics = job.metrics.filter(row => (req.body.metricIds || [req.body.metric]).includes(row.id));
      const times = ['day', 'week', 'month'].includes(job.period) ? ['15:00'] : [570, 780].flatMap(start => Array.from({ length: 120 / Number(job.period) }, (_, i) => start + (i + 1) * Number(job.period)))
        .map(minute => `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`);
      const series = metrics.flatMap(metric => dates.flatMap((date, day) => times.map(time => ({ ...metric, at: date + ' ' + time, eligible: day ? 20 : 0, scopeTotal: 25,
        counts: { high: day + 1, low: 2, bull: 3, bear: 4 }, denominators: { high: day ? 20 : 0, low: day ? 20 : 0, bull: day ? 20 : 0, bear: day ? 20 : 0 } }))));
      const dailyBreadth = dates.map((date, i) => {
        const rate = [null, 40, 70, 75, 10, 70, 80, 55, 0, 100][i], eligible = rate === null ? 0 : 20;
        return { date, at: date + ' 15:00', eligible, scopeTotal: 25, up: rate === null ? 0 : rate / 5,
          down: rate === null ? 0 : (100 - rate) / 5, flat: 0, upRate: rate, downRate: rate === null ? null : 100 - rate };
      });
      return jsonResponse({ period: job.period, version: req.body.version, metric: metric.id, series, dailyBreadth, coverage: { total: 25, success: 20, issues: [{ reason: '缺行情' }] } });
    }
    return referenceFixture(req) || allTimeframesFixture(req);
  };
}

test('chart statistics are lazy, align counts to candle dates and remain lines under both global marker styles', async t => {
  const ui = setup(t, statisticsFixture(), undefined, chartStorage()), { $, window } = ui;
  await waitFor(() => $('.stock-view'));
  assert.equal(ui.requests.filter(row => row.route.startsWith('/api/indicator-stats')).length, 0);
  $('[data-chart-statistics]').click();
  await waitFor(() => $('[data-statistics-marker-at]'));
  assert.equal(ui.requests.find(row => row.route === '/api/indicator-stats/jobs').body.codes, null);
  assert.deepEqual(ui.requests.find(row => row.route === '/api/indicator-stats/jobs').body.metricIds, ['record:20', 'sma']);
  assert.equal(ui.requests.filter(row => row.route === '/api/indicator-stats/query').length, 1);
  assert.deepEqual(ui.requests.find(row => row.route === '/api/indicator-stats/query').body.metricIds, ['record:20', 'sma']);
  assert.match($(`[data-statistics-marker-at="${dates[3]} 15:00"] title`).textContent, /新高 4只 · 新低 2只/);
  assert.equal($(`[data-statistics-marker-at="${dates[0]} 15:00"]`), null);
  const calls = ui.requests.length;
  for (const style of ['triangle', 'line']) {
    change(ui, '.marker-style', style);
    await waitFor(() => $(`[data-reference-kind-key="index"] svg > ${style === 'triangle' ? 'path' : 'line'}`));
    assert.equal($('[data-statistics-marker-at]').dataset.eventStyle, 'line');
    assert.equal($('[data-statistics-marker-at]').tagName.toLowerCase(), 'line');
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

test('statistics reuse completed data after toggles and period changes while refresh reads a new version', async t => {
  const ui = setup(t, statisticsFixture(true), undefined, chartStorage()), { $ } = ui;
  const queries = () => ui.requests.filter(row => row.route === '/api/indicator-stats/query').length;
  const jobs = () => ui.requests.filter(row => row.route === '/api/indicator-stats/jobs');
  await waitFor(() => $('.stock-view')); $('[data-chart-statistics]').click();
  await waitFor(() => $('[data-statistics-marker-at]'));
  assert.equal(queries(), 1);
  $('[data-chart-statistics]').click(); await waitFor(() => !$('[data-statistics-marker-at]'));
  $('[data-chart-statistics]').click();
  await waitFor(() => $('[data-statistics-marker-at]') && $('[data-stat-marker-status]').textContent.includes('复用统计缓存'));
  assert.equal(queries(), 1, 're-enabling should reuse the validated completed version');
  assert.match($('[data-stat-marker-status]').textContent, /复用.*缓存/);
  $('.chart-period-button[data-period="week"]').click();
  await waitFor(() => $('[data-stat-marker-status]').textContent.startsWith('周线 ·') && $('[data-statistics-marker-at]'));
  assert.equal(queries(), 2);
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => $('[data-stat-marker-status]').textContent.startsWith('日线 ·') && $('[data-statistics-marker-at]'));
  assert.equal(queries(), 2, 'returning to a cached period should not read the series again');
  assert.equal(jobs().length, 4, 'each reuse still validates prices and factors with the server');
  $('[data-stat-marker-refresh]').click();
  await waitFor(() => queries() === 3 && $('[data-statistics-marker-at]'));
  assert.equal(jobs().at(-1).body.refresh, true);
  assert.deepEqual(ui.errors, []);
});

test('paired statistics lines use independent sample ratios, four colors, neutral ties and explain missing counts', async t => {
  const fixture = statisticsFixture();
  const cases = [
    [0, 0, 0, 0, 0, 0], [20, 6, 2, 20, 8, 4], [20, 2, 6, 20, 4, 8],
    [20, 4, 4, 20, 4, 4], [10, 3, 1, 40, 16, 8], [10, 8, 0, 10, 0, 8],
    [0, 0, 0, 20, 0, 0], [20, 6, 2, 20, null, 4], [20, null, 2, 20, 3, null],
    [20, 20, 0, 20, 20, 0]
  ];
  const ui = setup(t, req => {
    const response = fixture(req);
    if (req.route !== '/api/indicator-stats/query') return response;
    return response.json().then(result => jsonResponse({ ...result, series: result.series.map(row => {
      const [recordsN, high, low, breadthN, bull, bear] = cases[dates.indexOf(row.at.slice(0, 10))];
      const records = row.id.startsWith('record:'), eligible = records ? recordsN : breadthN;
      return { ...row, eligible, scopeTotal: 100, counts: { high, low, bull, bear },
        denominators: Object.fromEntries(['high', 'low', 'bull', 'bear'].map(key => [key, eligible])) };
    }) }));
  }, undefined, chartStorage()), { $, window } = ui;
  await waitFor(() => $('.stock-view')); $('[data-chart-statistics]').click();
  await waitFor(() => $('[data-statistics-marker-at]'));
  const line = (day, group) => $(`[data-statistics-marker-at="${dates[day]} 15:00"][data-statistics-group="${group}"]`);
  assert.equal(line(1, 'records').getAttribute('stroke'), '#f2b5c3');
  assert.equal(line(1, 'breadth').getAttribute('stroke'), '#f1cb96');
  assert.equal(line(2, 'records').getAttribute('stroke'), '#99dcce');
  assert.equal(line(2, 'breadth').getAttribute('stroke'), '#abc5f0');
  assert.equal(line(3, 'records').getAttribute('stroke'), '#91a1b8');
  assert.equal(line(3, 'breadth').dataset.statisticsState, 'neutral');
  for (const group of ['records', 'breadth']) assert.equal(line(4, group).getAttribute('stroke'), line(1, group).getAttribute('stroke'));
  const brightness = node => [1, 3, 5].reduce((sum, offset) => sum + parseInt(node.getAttribute('stroke').slice(offset, offset + 2), 16), 0);
  assert.ok(brightness(line(5, 'records')) < brightness(line(1, 'records')));
  assert.ok(brightness(line(5, 'breadth')) < brightness(line(2, 'breadth')));
  assert.equal(line(9, 'records').getAttribute('stroke'), '#be3455');
  assert.equal(line(9, 'breadth').getAttribute('stroke'), '#bb6e16');
  assert.equal(line(0, 'records'), null); assert.equal(line(0, 'breadth'), null);
  assert.equal(line(6, 'records'), null); assert.equal(line(6, 'breadth').getAttribute('stroke'), '#91a1b8');
  assert.ok(line(7, 'records')); assert.equal(line(7, 'breadth'), null);
  assert.equal(line(8, 'records'), null); assert.equal(line(8, 'breadth'), null);
  assert.equal(window.document.querySelectorAll('[data-statistics-kind-key]').length, 4);
  for (const day of [1, 4]) {
    line(day, 'breadth').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    assert.match($('[data-statistics-difference="records"]').textContent, new RegExp(`新高−新低：\\+${day === 1 ? 4 : 2}只 · 占比差 \\+20.00个百分点`));
    assert.match($('.statistics-marker-tip').textContent, /多头−空头：\+\d+只 · 占比差 \+20.00个百分点/);
    $('.tooltip-close').click();
  }
  $('[data-date="' + dates[8] + '"]').dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
  assert.match($('.statistics-marker-tip').textContent, /新高−新低：—（无有效样本）.*多头−空头：—（无有效样本）/s);
  assert.equal($('[data-statistics-count="high"]').textContent, '—（无有效样本）');
  assert.equal($('[data-statistics-count="bear"]').textContent, '—（无有效样本）');
  assert.doesNotMatch($('.statistics-marker-tip').textContent, /NaN|null只/);
  assert.deepEqual(ui.errors, []);
});

test('daily statistics thresholds strictly filter up/down proportions, update locally and preserve valid sample details', async t => {
  const storage = chartStorage(); delete storage['kline30.chart-statistics-markers.v1'];
  const ui = setup(t, statisticsFixture(), undefined, storage), { $, window } = ui;
  await waitFor(() => $('.stock-view')); $('[data-chart-statistics]').click();
  await waitFor(() => $('[data-stat-marker-status]').textContent.includes('5个触发日期'));
  const ats = () => [...window.document.querySelectorAll('[data-statistics-at]')].map(node => node.dataset.statisticsAt);
  await waitFor(() => ats().length === 5);
  assert.deepEqual(ats(), [3, 4, 6, 8, 9].map(i => dates[i] + ' 15:00'));
  assert.equal(ui.requests.find(row => row.route === '/api/indicator-stats/query').body.dailyBreadth, true);
  assert.match($(`[data-statistics-marker-at="${dates[3]} 15:00"] title`).textContent, /上涨占比 75.00% > 70%/);
  assert.match($(`[data-statistics-marker-at="${dates[4]} 15:00"] title`).textContent, /下跌占比 90.00% > 70%/);
  const calls = () => ui.requests.filter(row => row.route.startsWith('/api/indicator-stats')).length, previousCalls = calls();
  const setThreshold = (key, value) => { const input = $(`[data-stat-marker-threshold="${key}"]`); input.value = value; input.dispatchEvent(new window.Event('input', { bubbles: true })); };
  setThreshold('up', '75'); await waitFor(() => ats().length === 4);
  $('[data-stat-marker-trigger="down"]').click(); await waitFor(() => ats().length === 2);
  setThreshold('up', '100'); await waitFor(() => !ats().length);
  assert.equal($('[data-chart-statistics-summary]').hidden, false);
  assert.match($('.statistics-trigger-summary').textContent, /上涨 100.00%.*未超过/);
  setThreshold('up', '');
  assert.match($('[data-stat-marker-filter-note]').textContent, /0到100/);
  setThreshold('down', '90');
  assert.match($('[data-stat-marker-filter-note]').textContent, /0到100/, 'another valid field must not hide an outstanding invalid field');
  setThreshold('up', '70'); await waitFor(() => ats().length === 3);
  assert.equal(calls(), previousCalls, 'filter edits must reuse loaded daily counts');
  $('[data-stat-marker-filter]').click(); await waitFor(() => ats().length === 9);
  assert.equal($(`[data-statistics-marker-at="${dates[0]} 15:00"]`), null);
  assert.deepEqual(ui.errors, []);
});

test('filtered minute charts mark each triggered date once with two fixed lines', async t => {
  const storage = chartStorage(); delete storage['kline30.chart-statistics-markers.v1'];
  const ui = setup(t, statisticsFixture(), undefined, storage), { $, window } = ui;
  await waitFor(() => $('.stock-view')); $('.chart-period-button[data-period="30"]').click();
  await waitFor(() => $('.chart-period-button[data-period="30"]').getAttribute('aria-pressed') === 'true');
  $('[data-chart-statistics]').click();
  await waitFor(() => $('[data-stat-marker-status]').textContent.includes('5个触发日期'));
  const markers = () => [...window.document.querySelectorAll('[data-statistics-at]')];
  await waitFor(() => markers().length === 5);
  assert.equal(new Set(markers().map(node => node.dataset.statisticsAt.slice(0, 10))).size, 5);
  assert.ok(markers().every(node => node.dataset.statisticsAt.endsWith('10:00')));
  assert.equal(window.document.querySelectorAll('[data-statistics-marker-at]').length, 10);
  change(ui, '.marker-style', 'triangle');
  await waitFor(() => $('[data-reference-kind-key="index"] svg > path'));
  assert.ok([...window.document.querySelectorAll('[data-statistics-marker-at]')].every(node => node.dataset.eventStyle === 'line'));
  const hit = $('[data-statistics-marker-hit]'); hit.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal($('.tooltip').dataset.pinned, 'true');
  assert.match($('.statistics-marker-tip').textContent, /上涨占比 75.00%/);
  assert.deepEqual(ui.errors, []);
});

test('trigger settings persist in preferences and research schemes while legacy settings keep all dates', async t => {
  const ui = setup(t, statisticsFixture(), undefined, chartStorage()), { $, window } = ui;
  await waitFor(() => $('.stock-view'));
  assert.equal($('[data-stat-marker-filter]').checked, false);
  $('[data-stat-marker-filter]').click(); $('[data-chart-statistics]').click();
  await waitFor(() => $('[data-statistics-marker-at]'));
  const input = $('[data-stat-marker-threshold="up"]'); input.value = '80'; input.dispatchEvent(new window.Event('input', { bubbles: true }));
  $('[data-stat-marker-trigger="down"]').click();
  await waitFor(() => window.document.querySelectorAll('[data-statistics-at]').length === 1);
  $('.scheme-name').value = '占比触发'; $('.scheme-save').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已保存'));
  $('[data-stat-marker-filter]').click(); $('.scheme-restore').click();
  await waitFor(() => $('[data-stat-marker-filter]').checked);
  assert.equal($('[data-stat-marker-threshold="up"]').value, '80');
  assert.equal($('[data-stat-marker-trigger="down"]').checked, false);
  const reopened = setup(t, statisticsFixture(), undefined, savedPreferences(ui));
  await waitFor(() => reopened.$('[data-statistics-marker-at]'));
  assert.equal(reopened.$('[data-stat-marker-threshold="up"]').value, '80');
  assert.equal(reopened.$('[data-stat-marker-trigger="down"]').checked, false);
  assert.equal(reopened.window.document.querySelectorAll('[data-statistics-at]').length, 1);
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
});

test('missing daily breadth reports an explicit service error instead of silent empty threshold markers', async t => {
  const fixture = statisticsFixture(), storage = chartStorage(); delete storage['kline30.chart-statistics-markers.v1'];
  const ui = setup(t, req => {
    const response = fixture(req);
    if (req.route === '/api/indicator-stats/query') return response.json().then(({ dailyBreadth, ...result }) => jsonResponse(result));
    return response;
  }, undefined, storage);
  await waitFor(() => ui.$('.stock-view')); ui.$('[data-chart-statistics]').click();
  await waitFor(() => ui.$('[data-chart-statistics-status]').textContent.includes('请重启服务'));
  assert.equal(ui.$('[data-statistics-marker-at]'), null);
  assert.equal(ui.$('[data-chart-statistics]').getAttribute('aria-busy'), 'false');
  assert.deepEqual(ui.errors, []);
});

test('the chart statistics toggle immediately shows progress, completion and failure without opening the sidebar', async t => {
  const fixture = statisticsFixture(); let release, fail = false;
  const ui = setup(t, req => {
    if (fail && req.route === '/api/indicator-stats/jobs') throw new Error('统计服务暂不可用');
    const response = fixture(req);
    if (req.route === '/api/indicator-stats/jobs') return new Promise(resolve => {
      release = () => response.json().then(job => resolve(jsonResponse({ ...job, status: 'running', phase: '正在统计', processed: 7 })));
    });
    if (req.route === '/api/indicator-stats/jobs/markers-1') return jsonResponse({ id: 'markers-1', version: 'markers-1', status: 'complete' });
    return response;
  }, undefined, chartStorage()), { $ } = ui;
  await waitFor(() => $('.stock-view'));
  assert.equal($('[data-chart-statistics-status]').hidden, true);
  assert.equal($('#chart-reference-markers').hidden, true);
  $('[data-chart-statistics]').click();
  assert.equal($('[data-chart-statistics]').getAttribute('aria-pressed'), 'true');
  assert.equal($('[data-chart-statistics]').getAttribute('aria-busy'), 'true');
  assert.equal($('[data-chart-statistics-status]').hidden, false);
  assert.match($('[data-chart-statistics-status]').textContent, /正在准备/);
  await waitFor(() => release); await release();
  await waitFor(() => $('[data-chart-statistics-status]').textContent.includes('7 / 25只股票'));
  await waitFor(() => $('[data-statistics-marker-at]'));
  assert.equal($('[data-chart-statistics]').getAttribute('aria-busy'), 'false');
  assert.match($('[data-chart-statistics-status]').textContent, /10个统计时间点.*行情缺失或异常/);
  fail = true; $('[data-stat-marker-refresh]').click();
  await waitFor(() => $('[data-chart-statistics-status]').textContent.includes('可刷新统计标记重试'));
  assert.equal($('[data-chart-statistics]').getAttribute('aria-busy'), 'false');
  assert.equal($('[data-chart-statistics-status]').hidden, false);
  assert.equal($('[data-statistics-marker-at]'), null);
  $('[data-chart-statistics]').click();
  assert.equal($('[data-chart-statistics]').getAttribute('aria-pressed'), 'false');
  assert.equal($('[data-chart-statistics-status]').hidden, true);
  assert.equal($('#chart-reference-markers').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('clicking either statistics line pins the matching counts and survives chart redraws', async t => {
  const ui = setup(t, statisticsFixture(), undefined, chartStorage()), { $, window } = ui;
  await waitFor(() => $('.stock-view')); $('[data-chart-statistics]').click();
  await waitFor(() => $('[data-statistics-marker-at]'));
  for (const [group, style] of [['records', 'line'], ['breadth', 'triangle']]) {
    change(ui, '.marker-style', style);
    await waitFor(() => $(`[data-reference-kind-key="index"] svg > ${style === 'triangle' ? 'path' : 'line'}`));
    const marker = $(`[data-statistics-marker-at="${dates[3]} 15:00"][data-statistics-group="${group}"]`);
    marker.dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 400, clientY: 45 }));
    assert.equal($('.tooltip').dataset.pinned, 'true');
    assert.equal($('[data-cursor-date]').dataset.cursorDate, dates[3]);
    assert.match($('.statistics-marker-tip').textContent, /新高 4只.*新低 2只.*多头 3只.*空头 4只/);
    $(`[data-date="${dates[4]}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 600, clientY: 100 }));
    $('.chart-svg').dispatchEvent(new window.MouseEvent('mouseleave'));
    assert.equal($('[data-cursor-date]').dataset.cursorDate, dates[3]);
    $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert.equal($('.tooltip').style.display, 'none');
    $(`[data-statistics-marker-hit="${dates[4]} 15:00"]`).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    assert.equal($('.tooltip').dataset.pinned, 'true');
    assert.equal($('[data-cursor-date]').dataset.cursorDate, dates[4]);
    assert.match($('.statistics-marker-tip').textContent, /新高 5只/);
    $('[data-chart-sub="macd"]').click();
    await waitFor(() => $('[data-sub-indicator]')?.dataset.subIndicator === 'macd');
    assert.equal($('.tooltip').dataset.pinned, 'true');
    assert.equal($('[data-cursor-date]').dataset.cursorDate, dates[4]);
    const overlay = $('.statistics-candle-marker').parentNode;
    assert.ok($(`[data-date="${dates[4]}"]`).compareDocumentPosition(overlay) & window.Node.DOCUMENT_POSITION_FOLLOWING);
    $('.tooltip-close').click();
    assert.equal($('.tooltip').style.display, 'none');
    $('[data-chart-sub="volume"]').click();
    await waitFor(() => $('[data-sub-indicator]')?.dataset.subIndicator === 'volume');
  }
  $('.chart-period-button[data-period="30"]').click();
  await waitFor(() => $('[data-stat-marker-status]').textContent.startsWith('30分钟 ·') && $('[data-statistics-marker-at]'));
  const at = dates[3] + ' 14:00';
  $(`[data-statistics-marker-hit="${at}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.equal($('[data-cursor-time]').dataset.cursorTime, '14:00');
  $(`[data-statistics-marker-at="${at}"]`).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal($('.tooltip').dataset.pinned, 'true');
  assert.equal($('[data-cursor-date]').dataset.cursorDate, dates[3]);
  assert.equal($('[data-cursor-time]').dataset.cursorTime, '14:00');
  $('.hide-all').click();
  await waitFor(() => !$('[data-statistics-marker-at]'));
  assert.equal($('.tooltip').style.display, 'none');
  $('.show-all').click();
  await waitFor(() => $(`[data-statistics-marker-hit="${at}"]`));
  assert.deepEqual(ui.errors, []);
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

test('weekly and monthly statistics align by calendar period when a stock closes earlier than the market', async t => {
  for (const period of ['week', 'month']) {
    const end = `${year}-01-08`, marketEnd = `${year}-01-${period === 'week' ? '09' : '30'}`, fixture = statisticsFixture();
    const storage = chartStorage();
    storage['kline30.page-preferences.v1'] = JSON.stringify({ version: 1, year, stock: '000001', period, adjustment: 'none', view: 'chart' });
    const ui = setup(t, req => {
      if (/^\/api\/stocks\/\d{6}$/.test(req.route)) return jsonResponse({ ...stocks[0], bars: [[end, '15:00', 20, 22, 19, 21, 1000]],
        periodStarts: { [end]: dates[0] }, meta: { period } });
      const response = fixture(req);
      if (req.route === '/api/indicator-stats/query') return response.json().then(result => jsonResponse({ ...result,
        series: result.series.filter(row => row.at === end + ' 15:00').map(row => ({ ...row, at: marketEnd + ' 15:00' })) }));
      return response;
    }, undefined, storage);
    await waitFor(() => ui.$('.stock-view')); ui.$('[data-chart-statistics]').click();
    await waitFor(() => ui.$('[data-stat-marker-status]').textContent.includes('个统计时间点'));
    await waitFor(() => ui.$(`[data-statistics-marker-at="${end} 15:00"]`), 'statistics should align with the observed stock candle');
    ui.$(`[data-statistics-marker-hit="${end} 15:00"]`).dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
    assert.equal(ui.$('[data-cursor-date]').dataset.cursorDate, end);
    assert.match(ui.$('.statistics-marker-tip').textContent, new RegExp(marketEnd));
    assert.match(ui.$('.statistics-marker-tip').textContent, /新高 4只.*多头 3只/);
    assert.deepEqual(ui.errors, []);
  }
});

test('statistics markers recover when a service returns only the primary metric from a batch query', async t => {
  const fixture = statisticsFixture();
  const ui = setup(t, req => fixture(req.route === '/api/indicator-stats/query'
    ? { ...req, body: { ...req.body, metricIds: undefined } } : req), undefined, chartStorage());
  await waitFor(() => ui.$('.stock-view')); ui.$('[data-chart-statistics]').click();
  await waitFor(() => ui.$('[data-statistics-marker-at]'));
  const queries = ui.requests.filter(req => req.route === '/api/indicator-stats/query');
  assert.equal(queries.length, 2);
  assert.equal(queries[1].body.metric, 'sma');
  assert.equal(queries[1].body.metricIds, undefined);
  assert.match(ui.$(`[data-statistics-marker-at="${dates[3]} 15:00"] title`).textContent, /新高 4只.*多头 3只/);
  assert.deepEqual(ui.errors, []);
});

test('enabling statistics immediately shows visible counts that follow hover, pinning and the current window', async t => {
  const ui = setup(t, statisticsFixture(), undefined, chartStorage()), { $, window } = ui;
  await waitFor(() => $('.stock-view'));
  assert.equal($('[data-chart-statistics-summary]').hidden, true);
  $('[data-chart-statistics]').click();
  await waitFor(() => !$('[data-chart-statistics-summary]').hidden);
  $('[data-tool-tab="information"]').click();
  assert.equal($('#chart-information').hidden, false);
  assert.equal($('[data-chart-statistics-summary]').closest('#chart-information'), $('#chart-information'));
  assert.equal($('.stock-view').querySelector('[data-chart-statistics-summary]'), null);
  const summary = () => $('[data-chart-statistics-summary]');
  assert.equal(summary().dataset.statisticsSummaryAt, dates.at(-1) + ' 15:00');
  assert.equal($('[data-statistics-count="high"]').textContent, '10只');
  assert.equal($('[data-statistics-count="low"]').textContent, '2只');
  assert.equal($('[data-statistics-count="bull"]').textContent, '3只');
  assert.equal($('[data-statistics-count="bear"]').textContent, '4只');
  assert.match(summary().textContent, /新高新低有效 20\/25.*多空有效 20\/25/);
  $(`[data-date="${dates[0]}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
  assert.equal(summary().dataset.statisticsSummaryAt, dates[0] + ' 15:00');
  assert.equal($('.tooltip').closest('#chart-information'), $('#chart-information'));
  assert.equal($('.chart-wrap').querySelector('.tooltip'), null);
  assert.equal($('[data-statistics-count="high"]').textContent, '—（无有效样本）');
  $('.chart-svg').dispatchEvent(new window.MouseEvent('mouseleave'));
  assert.equal(summary().dataset.statisticsSummaryAt, dates.at(-1) + ' 15:00');
  $(`[data-statistics-marker-hit="${dates[3]} 15:00"]`).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal(summary().dataset.statisticsSummaryAt, dates[3] + ' 15:00');
  assert.equal($('[data-statistics-count="high"]').textContent, '4只');
  $(`[data-date="${dates[4]}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
  assert.equal(summary().dataset.statisticsSummaryAt, dates[3] + ' 15:00');
  $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(summary().dataset.statisticsSummaryAt, dates.at(-1) + ' 15:00');
  $('.hide-all').click(); await waitFor(() => summary().hidden);
  $('.show-all').click(); await waitFor(() => !summary().hidden);
  $('[data-chart-statistics]').click(); await waitFor(() => summary().hidden);
  assert.equal(summary().textContent, '');
  assert.deepEqual(ui.errors, []);
});

test('empty stock views replace prior chart information and cached charts restore their own details', async t => {
  const fixture = statisticsFixture(), storage = chartStorage();
  storage['kline30.chart-statistics-markers.v1'] = JSON.stringify({ enabled: true, scope: 'all', lookback: 20, metric: 'sma' });
  const emptyFixture = req => req.route === '/api/stocks/000002'
    ? jsonResponse({ ...stocks[1], bars: [], meta: { period: 'day', notice: '本地没有日线行情。' } }) : fixture(req);
  const ui = setup(t, emptyFixture, undefined, storage), { $, window } = ui;
  await waitFor(() => $('[data-statistics-marker-at]'));
  $('[data-tool-tab="information"]').click();
  $(`[data-statistics-marker-hit="${dates[3]} 15:00"]`).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const originalCard = $('.stock-view'), originalInformation = $('.chart-information-content');
  assert.equal($('.tooltip').dataset.pinned, 'true');
  assert.equal($('[data-chart-statistics-summary]').hidden, false);
  const verifyEmpty = () => {
    assert.match($('.stock-view').textContent, /股票乙暂无日线数据/);
    assert.match($('#chart-information').textContent, /股票乙.*日线/);
    assert.match($('#chart-information').textContent, /暂无|没有/);
    assert.doesNotMatch($('#chart-information').textContent, /股票甲/);
    assert.equal($('#chart-information').querySelector('.tooltip'), null);
    assert.equal($('#chart-information').querySelector('[data-chart-statistics-summary]'), null);
    assert.equal($('#chart-information').querySelector('[data-statistics-count]'), null);
  };
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-view').stockData.key === '000002' && $('#app').getAttribute('aria-busy') === 'false');
  verifyEmpty();
  $('[data-stat-marker-refresh]').click();
  await waitFor(() => $('[data-stat-marker-status]').textContent.startsWith('日线 ·'));
  verifyEmpty();
  $('.stock-nav[data-key="000001"]').click();
  await waitFor(() => $('.stock-view') === originalCard && $('[data-chart-statistics-summary]')?.hidden === false);
  assert.equal($('.chart-information-content'), originalInformation);
  assert.match($('#chart-information h3').textContent, /股票甲.*日线/);
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, 1);
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-view').stockData.key === '000002' && $('#app').getAttribute('aria-busy') === 'false');
  verifyEmpty();
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000002').length, 1);
  const initiallyEmpty = { ...storage, 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000002', period: 'day', adjustment: 'none', view: 'chart' }) };
  const reopened = setup(t, emptyFixture, undefined, initiallyEmpty);
  await waitFor(() => reopened.$('.stock-view')?.stockData.key === '000002' && reopened.$('#app').getAttribute('aria-busy') === 'false');
  assert.match(reopened.$('#chart-information').textContent, /股票乙.*日线/);
  assert.equal(reopened.$('#chart-information').querySelector('.tooltip'), null);
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
});

test('daily 120-day windows show paired color heads and keep fixed lines without recomputing', async t => {
  const fixture = statisticsFixture(), history = Array.from({ length: 160 }, (_, i) => new Date(Date.UTC(Number(year), 0, 1 + i)).toISOString().slice(0, 10));
  const ui = setup(t, req => {
    if (/^\/api\/stocks\/\d{6}$/.test(req.route)) return jsonResponse({ ...stocks[0],
      bars: history.map((date, i) => [date, '15:00', 10 + i * .01, 11 + i * .01, 9 + i * .01, 10.5 + i * .01, 100]), meta: { period: 'day' } });
    const response = fixture(req);
    if (req.route === '/api/indicator-stats/query') return response.json().then(result => {
      const metrics = [...new Map(result.series.filter(row => row.eligible).map(row => [row.id, row])).values()];
      return jsonResponse({ ...result, series: metrics.flatMap(row => history.map(date => ({ ...row, at: date + ' 15:00' }))) });
    });
    return response;
  }, undefined, chartStorage());
  await waitFor(() => ui.$('.range-preset[data-days="120"]'));
  ui.$('.range-preset[data-days="120"]').click(); ui.$('[data-chart-statistics]').click();
  await waitFor(() => ui.window.document.querySelectorAll('.statistics-candle-marker').length === 120);
  assert.equal(ui.window.document.querySelectorAll('[data-statistics-marker-head]').length, 240);
  const head = ui.$('[data-statistics-marker-head]');
  assert.equal(head.getAttribute('stroke'), ui.$('[data-statistics-marker-at]').getAttribute('stroke'));
  assert.equal(head.getAttribute('stroke-opacity'), '1');
  assert.equal(Number(head.getAttribute('y2')) - Number(head.getAttribute('y1')), 12);
  const pair = [...ui.window.document.querySelectorAll('[data-statistics-group]')].slice(0, 2);
  assert.deepEqual(pair.map(node => node.dataset.statisticsGroup), ['records', 'breadth']);
  assert.ok(Number(pair[0].getAttribute('x1')) < Number(pair[1].getAttribute('x1')));
  assert.ok(Number(pair[1].getAttribute('x1')) - Number(pair[0].getAttribute('x1')) > Number(head.getAttribute('stroke-width')));
  assert.equal(pair[0].getAttribute('y2'), pair[1].getAttribute('y2'));
  const colors = pair.map(node => node.getAttribute('stroke'));
  ui.$('.range-preset[data-days="60"]').click();
  await waitFor(() => ui.window.document.querySelectorAll('.statistics-candle-marker').length === 60);
  assert.deepEqual([...ui.window.document.querySelectorAll('[data-statistics-group]')].slice(0, 2).map(node => node.getAttribute('stroke')), colors);
  ui.$('.range-preset[data-days="120"]').click();
  await waitFor(() => ui.window.document.querySelectorAll('.statistics-candle-marker').length === 120);
  const calls = ui.requests.length;
  change(ui, '.marker-style', 'triangle');
  await waitFor(() => ui.$('[data-reference-kind-key="index"] svg > path'));
  assert.equal(ui.$('[data-statistics-marker-at]').dataset.eventStyle, 'line');
  assert.equal(ui.window.document.querySelectorAll('[data-statistics-marker-head]').length, 240);
  assert.equal(ui.window.document.querySelectorAll('[data-statistics-marker-at]').length, 240);
  assert.equal(ui.requests.length, calls);
  assert.equal(ui.$('[data-chart-statistics-summary]').hidden, false);
  assert.deepEqual(ui.errors, []);
});

test('incomplete statistics cannot silently report success without markers or retain visible counts', async t => {
  const fixture = statisticsFixture(); let incomplete = false;
  const ui = setup(t, req => {
    const response = fixture(req);
    if (incomplete && req.route === '/api/indicator-stats/query') return response.json().then(result => jsonResponse({ ...result,
      series: result.series.filter(row => row.id.startsWith('record:')) }));
    return response;
  }, undefined, chartStorage());
  await waitFor(() => ui.$('.stock-view')); ui.$('[data-chart-statistics]').click();
  await waitFor(() => !ui.$('[data-chart-statistics-summary]').hidden);
  incomplete = true; ui.$('[data-stat-marker-refresh]').click();
  await waitFor(() => ui.$('[data-stat-marker-status]').textContent.includes('缺少新高新低或多空数量'));
  assert.equal(ui.$('[data-chart-statistics-summary]').hidden, true);
  assert.equal(ui.$('[data-statistics-marker-at]'), null);
  assert.equal(ui.$('[data-chart-statistics]').getAttribute('aria-busy'), 'false');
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
  assert.deepEqual(body.metricIds, ['record:5', 'macd']);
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
      const plotHeight = Number($('.chart-svg').getAttribute('viewBox').split(' ')[3]);
      const plotBottom = plotHeight - 30;
      const volumeHeight = Math.min(140, Math.max(100, Math.round(plotHeight * .19)));
      const priceHeight = plotHeight - 24 - 30 - 42 - volumeHeight;
      const onePercentHeightRatio = .1445324131589439;
      assert.equal(main(dates[0]).getAttribute('stroke-dasharray'), '6,4'); assert.equal(main(dates[3]).getAttribute('stroke-dasharray'), 'none');
      assert.equal(Number(main(dates[0]).getAttribute('y1')), 24); assert.equal(Number(main(dates[0]).getAttribute('y2')), plotBottom);
      assert.equal(Number(main(dates[1]).getAttribute('y1')), 24);
      assert.equal(Number(main(dates[1]).getAttribute('y2')), 24 + priceHeight * onePercentHeightRatio);
      assert.equal(Number(main(dates[3]).getAttribute('y2')), 24 + priceHeight * onePercentHeightRatio);
      assert.ok(Number(main(dates[1]).getAttribute('y2')) < 24 + priceHeight);
      const comparisonBox = $('.trading-comparison-curve').getAttribute('viewBox').split(' ').map(Number);
      const comparisonBottom = comparisonBox[3] - 32;
      assert.equal(Number(comparison(dates[0]).getAttribute('y2')), comparisonBottom);
      assert.equal(Number(comparison(dates[3]).getAttribute('y1')), 12);
      assert.equal(Number(comparison(dates[3]).getAttribute('y2')), 12 + (comparisonBottom - 12) * onePercentHeightRatio);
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
