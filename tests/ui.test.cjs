const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const project = path.resolve(__dirname, '..');
const times = ['10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00'];
const year = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric' }).format(new Date());
const dates = Array.from({ length: 10 }, (_, i) => `${year}-01-${String(5 + i).padStart(2, '0')}`);
const stocks = [
  { key: '000001', code: '000001.SZ', name: '股票甲', exchange: 'sz', searchKeys: ['gupiaojia', 'gpj'] },
  { key: '000002', code: '000002.SZ', name: '股票乙', exchange: 'sz', searchKeys: ['gupiaoyi', 'gpy'] }
];
const summary = times.map(slot => ({ slot, stocks: 2, count: 20, up: 12, down: 6, flat: 2,
  upRate: 60, avgReturn: .2, avgAmplitude: 1, avgVolume: 100, totalVolume: 2000 }));
const coverage = { total: 2, participating: 2, success: 2, missing: 0, empty: 0, error: 0,
  noSamples: 0, issues: [], earliestLastDate: dates.at(-1), latestLastDate: dates.at(-1) };
const overallSummary = { ...summary[0], slot: undefined, count: 160, up: 96, down: 48, flat: 16, totalVolume: 16000 };
const dailySummary = { stocks: 2, scopeTotal: 2, up: 2, down: 0, flat: 0, upRate: 100,
  avgReturn: 3, medianReturn: 3, avgAmplitude: 5, totalVolume: 2000, avgDailyVolume: 100 };
const indices = [{ id: 'sh:000001', code: '000001.SH', name: '上证指数', category: '沪市指数',
  hasDailyData: true, exchange: 'sh', searchKeys: ['shangzhengzhishu', 'szzs'] }];

async function waitFor(check, message = 'UI did not settle') {
  const deadline = Date.now() + 2500;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function setup(t, intercept) {
  const dom = new JSDOM(fs.readFileSync(path.join(project, 'index.html'), 'utf8'), {
    url: 'http://127.0.0.1:8765', runScripts: 'outside-only', pretendToBeVisual: true
  });
  t.after(() => dom.window.close());
  const { window } = dom, requests = [], errors = [], downloads = [];
  window.addEventListener('error', event => errors.push(event.error || event.message));
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.Element.prototype.getBoundingClientRect = () => ({ width: 1200, height: 440, left: 0, top: 0, right: 1200, bottom: 440 });
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  window.URL.createObjectURL = () => 'blob:test-download';
  window.URL.revokeObjectURL = () => {};
  window.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
  window.fetch = async (url, options = {}) => {
    const route = new URL(url, window.location.href).pathname;
    const body = options.body ? JSON.parse(options.body) : {};
    const request = { route, body, signal: options.signal, url };
    requests.push(request);
    const override = intercept?.(request);
    if (override) return await override;
    let value;
    if (route === '/api/stocks') value = { stocks, meta: { counts: { sz: 2, sh: 0, bj: 0 } } };
    else if (route === '/api/groups') value = { groups: { industry: [], concept: [], board: [], style: [] }, watchlist: [], meta: {} };
    else if (route === '/api/board-indices') value = { indices, meta: {} };
    else if (/\/daily-returns$/.test(route)) value = { key: route.split('/')[3], rows: dates.map((date, i) => ({ date,
      previousDate: dates[i - 1] || `${year}-01-02`, returnPct: 1, returnRatio: ['1', '1'] })), excluded: [],
      meta: { source: '通达信日线', adjustment: '前复权', dataEnd: dates.at(-1), cutoff: dates.at(-1), factorFetchedAt: dates.at(-1) } };
    else if (/^\/api\/stocks\/\d{6}$/.test(route)) {
      const stock = stocks.find(stock => stock.key === route.split('/')[3]);
      value = { ...stock, bars: dates.flatMap((date, day) => times.map((time, i) => {
        const price = 10 + day * .3 + i * .02;
        return [date, time, price, price + .1, price - .05, price + .04, 100];
      })), meta: { source: '通达信分钟', adjustment: '前复权', dataEnd: dates.at(-1) } };
      value.previousCloses = Object.fromEntries(dates.map((date, i) => [date, { date: dates[i - 1] || `${year}-01-02`, close: 10 + i * .3 }]));
    } else if (route.startsWith('/api/market-stats/jobs')) value = { id: 'v1', status: 'complete', processed: 2, total: 2, success: 2, missing: 0, empty: 0, error: 0, cached: 2 };
    else if (route === '/api/market-stats/query') value = {
      version: 'v1', start: body.start || dates[0], end: body.end || dates.at(-1), calendarEnd: dates.at(-1),
      tradingDays: 10, summary, coverage, page: 1, pageSize: 60, total: 2,
      ranking: stocks.map(stock => ({ ...stock, ...summary[0] })), dataMeta: { updatedAt: dates.at(-1) }
    };
    else if (route.startsWith('/api/period-stats/jobs')) value = { id: 'p1', status: 'complete', warnings: [] };
    else if (route === '/api/period-stats/query') value = {
      version: 'v1', periodVersion: 'p1', start: body.start, end: body.end, tradingDays: 10,
      summary: dailySummary, excluded: 0, issues: [], page: 1, pageSize: 60, total: 2, warnings: [],
      ranking: stocks.map(stock => ({ ...stock, periodReturn: 3, amplitude: 5, upDays: 10, downDays: 0,
        flatDays: 0, tradingDays: 10, totalVolume: 1000, avgDailyVolume: 100 })),
      periods: (body.ranges || []).map(range => ({ ...range, summary: dailySummary, excluded: 0 })),
      dataMeta: { dataEnd: dates.at(-1), factorFetchedAt: dates.at(-1), updatedAt: dates.at(-1) }
    };
    else if (route === '/api/market-stats/compare') {
      const span = range => ({ ...range, tradingDays: 10, summary, coverage, overallSummary });
      value = { version: 'v1', scopeTotal: 2, a: span(body.a), b: span(body.b),
        difference: summary.map(row => ({ ...row, ...Object.fromEntries(Object.keys(row).filter(k => k !== 'slot').map(k => [k, 0])) })),
        overallDifference: Object.fromEntries(Object.keys(overallSummary).map(k => [k, 0])), periodStatus: 'complete',
        periodStats: { periodVersion: 'p1', a: { summary: dailySummary, excluded: 0 }, b: { summary: dailySummary, excluded: 0 },
          difference: Object.fromEntries(Object.keys(dailySummary).map(k => [k, 0])), warnings: [] }
      };
    } else if (route === '/api/exports/csv') return new Response('\ufeff股票代码,股票名称\r\n000001,股票甲', { headers: { 'Content-Type': 'text/csv' } });
    else throw new Error(`Unexpected mock endpoint ${route}`);
    return new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
  };
  for (const script of window.document.querySelectorAll('script[src]')) {
    window.eval(fs.readFileSync(path.join(project, script.getAttribute('src')), 'utf8'));
  }
  const $ = selector => window.document.querySelector(selector);
  return { window, $, dom, requests, errors, downloads };
}

const markerBoards = [
  { id: 'sz:399006', code: '399006.SZ', name: '创业板指', category: '主要指数', hasDailyData: true },
  { id: 'sh:000680', code: '000680.SH', name: '科创综指', category: '主要指数', hasDailyData: true },
  { id: 'sh:881001', code: '881001.SH', name: '煤炭', category: '行业', hasDailyData: true, searchKeys: ['meitan', 'mt'] }
];
const jsonResponse = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
function markerPayload(body) {
  const events = [
    { date: dates[2], sources: [{ boardId: 'sz:399006', name: '创业板指', change: 6 }, { boardId: 'sh:000680', name: '科创综指', change: -7 }] },
    { date: dates[5], sources: [{ boardId: 'sz:399006', name: '创业板指', change: -6 }] },
    { date: dates[7], sources: [{ boardId: 'sh:881001', name: '煤炭', change: 8 }] }
  ];
  return { markers: events.map(event => ({ ...event, sources: event.sources.filter(source => body.boardIds.includes(source.boardId) && Math.abs(source.change) > body.threshold) })).filter(event => event.sources.length),
    boards: markerBoards.filter(board => body.boardIds.includes(board.id)).map(board => ({ ...board, dataEnd: dates.at(-1) })), issues: [] };
}
function referenceFixture(req) {
  if (req.route === '/api/board-indices') return Promise.resolve(jsonResponse({ indices: markerBoards, meta: {} }));
  if (req.route === '/api/board-indices/markers') return Promise.resolve(jsonResponse(markerPayload(req.body)));
  if (/\/daily-returns$/.test(req.route)) {
    const changes = [-.5, 2, -3, 3, -1, null, 0, 5, 1, -5];
    return Promise.resolve(jsonResponse({ key: req.route.split('/')[3], rows: changes.map((returnPct, i) => ({ date: dates[i], returnPct,
      returnRatio: returnPct === null ? undefined : [String(Math.round(returnPct * 100)), '100'], baselineDate: dates[i - 1] || `${year}-01-02`, reason: returnPct === null ? '缺少复权因子' : undefined })),
      meta: { source: '通达信日线', adjustment: '前复权', cutoff: dates.at(-1), dataEnd: dates.at(-1) } }));
  }
}

test('reference markers merge sources and follow stock zoom, visibility and industry settings', async t => {
  const ui = setup(t, referenceFixture), { $, window } = ui;
  const lines = () => [...window.document.querySelectorAll('[data-reference-marker-date]')];
  await waitFor(() => lines().length === 2 && !$('.daily-content').hidden);
  assert.deepEqual(lines().map(line => line.dataset.referenceMarkerDate), [dates[2], dates[5]]);
  for (const line of lines()) {
    const hit = $(`[data-date="${line.dataset.referenceMarkerDate}"]`);
    assert.ok(Math.abs(Number(line.getAttribute('x1')) - Number(hit.getAttribute('x')) - Number(hit.getAttribute('width')) / 2) < 1e-8);
    assert.equal(line.getAttribute('x1'), line.getAttribute('x2'));
    assert.equal(Number(line.getAttribute('y2')), Number($('.chart-svg').getAttribute('viewBox').split(' ')[3]) - 30);
  }
  assert.match(lines()[0].textContent, /创业板指 \+6.00%.*科创综指 -7.00%/);
  $(`[data-date="${dates[2]}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.match($('.reference-marker-tip').textContent, /创业板指.*科创综指/);
  $('.hide-all').click(); await waitFor(() => $('.chart-svg [data-bar-index]').getAttribute('display') === 'none');
  assert.equal(lines().length, 2);
  $('.show-all').click(); $('.range-preset[data-days="5"]').click();
  await waitFor(() => lines().length === 1 && lines()[0].dataset.referenceMarkerDate === dates[5]);
  $('.first-window').click();
  await waitFor(() => lines().length === 1 && lines()[0].dataset.referenceMarkerDate === dates[2]);
  const reads = ui.requests.filter(req => req.route === '/api/board-indices/markers').length;
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙' && lines().length === 1);
  assert.equal(ui.requests.filter(req => req.route === '/api/board-indices/markers').length, reads);
  $('.marker-industry-search').value = 'MT'; $('.marker-industry-search').dispatchEvent(new window.Event('input'));
  assert.equal(window.document.querySelectorAll('.marker-industry-list label').length, 1);
  $('[data-marker-board="sh:881001"]').checked = true;
  $('[data-marker-board="sh:881001"]').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => lines().some(line => line.dataset.referenceMarkerDate === dates[7]));
  $('.marker-threshold').value = '6'; $('.marker-threshold').dispatchEvent(new window.Event('input'));
  await waitFor(() => $('.marker-status').textContent.includes('阈值 > ±6%') && lines().length === 1);
  assert.equal(lines()[0].dataset.referenceMarkerDate, dates[7]);
  const saved = JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  assert.equal(saved.threshold, 6); assert.ok(saved.boardIds.includes('sh:881001'));
  $('.marker-enabled').checked = false; $('.marker-enabled').dispatchEvent(new window.Event('change'));
  await waitFor(() => lines().length === 0 && $('.daily-marker-comparison').hidden);
  assert.deepEqual(ui.errors, []);
});

test('daily distribution compares complete marker intervals with valid-day denominators and B minus A differences', async t => {
  const ui = setup(t, referenceFixture), { $, window } = ui;
  await waitFor(() => $('[data-comparison-metric="count"]'));
  const cells = metric => [...$(`[data-comparison-metric="${metric}"]`).querySelectorAll('td')].map(cell => cell.textContent);
  assert.deepEqual(cells('count'), ['2', '4', '+2']);
  assert.deepEqual(cells('up'), ['1', '2', '+1']);
  assert.deepEqual(cells('flat'), ['0', '1', '+1']);
  assert.deepEqual(cells('average'), ['+1.00%', '+0.25%', '-0.75 个百分点']);
  assert.match($('.daily-comparison-note').textContent, /排除无有效日收益 A 1 日 \/ B 0 日/);
  const bin = $('[data-comparison-bin="up:2"]');
  assert.equal(bin.querySelector('.daily-comparison-bar-a').style.width, '50%');
  assert.equal(bin.querySelector('.daily-comparison-bar-b').style.width, '0%');
  assert.match(bin.querySelector('.daily-comparison-delta').textContent, /-50.00/);
  $('.range-preset[data-days="1"]').click(); await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  assert.deepEqual(cells('count'), ['2', '4', '+2']);
  $('.hide-all').click(); await waitFor(() => $('.chart-svg [data-bar-index]').getAttribute('display') === 'none');
  assert.deepEqual(cells('average'), ['+1.00%', '+0.25%', '-0.75 个百分点']);
  $('.daily-comparison-swap').click();
  assert.deepEqual(cells('count'), ['4', '2', '-2']);
  assert.deepEqual(cells('average'), ['+0.25%', '+1.00%', '+0.75 个百分点']);
  const select = $('.daily-comparison-a'); select.value = select.options[0].value; select.dispatchEvent(new window.Event('change'));
  assert.deepEqual(cells('count'), ['3', '2', '-1']);
  assert.deepEqual(cells('average'), ['-0.50%', '+1.00%', '+1.50 个百分点']);
  $('.scheme-name').value = '竖线区间对比'; $('.scheme-save').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已保存'));
  $('.marker-threshold').value = '6'; $('.marker-threshold').dispatchEvent(new window.Event('input'));
  await waitFor(() => $('.marker-status').textContent.includes('阈值 > ±6%'));
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('[data-comparison-metric="count"]'));
  assert.equal($('.marker-threshold').value, '5');
  assert.deepEqual(cells('count'), ['3', '2', '-1']);
  assert.deepEqual(cells('average'), ['-0.50%', '+1.00%', '+1.50 个百分点']);
  assert.deepEqual(ui.errors, []);
});

test('changing marker thresholds cancels old results and does not restore stale lines', async t => {
  let oldRequest, resolveOld;
  const ui = setup(t, req => {
    if (req.route === '/api/board-indices/markers' && req.body.threshold === 5) {
      oldRequest = req; return new Promise(resolve => { resolveOld = resolve; });
    }
    return referenceFixture(req);
  });
  const { $, window } = ui;
  await waitFor(() => oldRequest && $('.chart-svg [data-bar-index]'));
  $('.marker-threshold').value = '6'; $('.marker-threshold').dispatchEvent(new window.Event('input'));
  await waitFor(() => $('.marker-status').textContent.includes('阈值 > ±6%'));
  assert.equal(oldRequest.signal.aborted, true);
  resolveOld(jsonResponse(markerPayload(oldRequest.body)));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual([...window.document.querySelectorAll('[data-reference-marker-date]')].map(line => line.dataset.referenceMarkerDate), [dates[2]]);
  assert.match($('[data-reference-marker-date]').textContent, /科创综指/);
  assert.doesNotMatch($('[data-reference-marker-date]').textContent, /创业板指/);
  assert.deepEqual(ui.errors, []);
});

test('chart retains candle nodes, gaps and statistics when visibility changes', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]') && !$('.daily-content').hidden);
  const hit = $('.chart-svg [data-bar-index]'), gapRows = $('.gap-rows').textContent;
  const dailyMetrics = $('.daily-metrics').textContent;
  const baselineLine = $('.chart-svg [data-previous-close-day]');
  function checkDailyLines(expectedDays) {
    const lines = [...window.document.querySelectorAll('.chart-svg [data-previous-close-day]')];
    assert.equal(lines.length, expectedDays);
    for (const line of lines) {
      const day = line.dataset.previousCloseDay;
      const hits = [...window.document.querySelectorAll(`.chart-svg [data-date="${day}"]`)];
      assert.equal(Number(line.getAttribute('x1')), Number(hits[0].getAttribute('x')));
      assert.ok(Math.abs(Number(line.getAttribute('x2')) - Number(hits.at(-1).getAttribute('x')) - Number(hits.at(-1).getAttribute('width'))) < 1e-8);
      const paint = hits[0].previousElementSibling.previousElementSibling.previousElementSibling.getAttribute('stroke');
      const gradient = window.document.getElementById(paint.slice(5, -1));
      const boundary = Number(gradient.getAttribute('y1')) + Number(gradient.querySelector('[data-return-pct="0"]').getAttribute('offset'))
        * (Number(gradient.getAttribute('y2')) - Number(gradient.getAttribute('y1')));
      assert.ok(Math.abs(Number(line.getAttribute('y1')) - boundary) < 1e-8);
      assert.equal(line.getAttribute('y1'), line.getAttribute('y2'));
    }
  }
  checkDailyLines(10);
  $('.slot-toggle').click();
  await waitFor(() => hit.getAttribute('display') === 'none');
  assert.equal($('.chart-svg [data-bar-index]'), hit);
  assert.equal($('.gap-rows').textContent, gapRows);
  assert.equal($('.daily-metrics').textContent, dailyMetrics);
  assert.equal($('.chart-svg [data-previous-close-day]'), baselineLine);
  checkDailyLines(10);
  $('.slot-toggle').click(); await waitFor(() => hit.getAttribute('display') === 'inline');
  hit.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.match($('.tooltip').textContent, /10:00/);
  $('.hide-all').click(); await waitFor(() => hit.getAttribute('display') === 'none');
  assert.match($('.chart-svg').textContent, /所有K线已隐藏/);
  checkDailyLines(10);
  $('.show-all').click(); $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.chart-svg').querySelectorAll('[data-bar-index]').length === 40);
  assert.equal($('.chart-svg [data-date="' + dates.at(-1) + '"]').getAttribute('display'), 'inline');
  checkDailyLines(5);
  assert.deepEqual(ui.errors, []);
});

test('daily previous-close lines remain visible when yesterday lies outside candle prices', async t => {
  const bars = dates.slice(0, 2).map(date => [date, '10:00', 11, 12, 10, 11.5, 100]);
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? Promise.resolve(new Response(JSON.stringify({
    ...stocks[0], bars, previousCloses: { [dates[0]]: { date: `${year}-01-02`, close: 20 },
      [dates[1]]: { date: dates[0], close: 8 } }, meta: {}
  }))) : null);
  await waitFor(() => ui.$('.chart-svg [data-bar-index]'));
  const lines = [...ui.window.document.querySelectorAll('[data-previous-close-day]')];
  const gradients = [...ui.window.document.querySelectorAll('.chart-svg linearGradient')];
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map(line => Number(line.dataset.previousCloseValue)), [20, 8]);
  lines.forEach((line, i) => {
    const y = Number(line.getAttribute('y1'));
    assert.ok(y > Number(gradients[i].getAttribute('y1')) && y < Number(gradients[i].getAttribute('y2')));
  });
  assert.deepEqual(ui.errors, []);
});

test('rapid stock changes cancel obsolete requests and keep the latest card', async t => {
  let oldRequest;
  const ui = setup(t, request => {
    if (request.route === '/api/stocks/000001') {
      oldRequest = request;
      return new Promise((resolve, reject) => request.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }))));
    }
  });
  await waitFor(() => oldRequest);
  ui.$('.stock-nav[data-key="000002"]').click();
  await waitFor(() => ui.$('.stock-name h2')?.textContent === '股票乙');
  assert.equal(oldRequest.signal.aborted, true);
  assert.equal(ui.$('#app').getAttribute('aria-busy'), 'false');
  assert.deepEqual(ui.errors, []);
});

test('candles split body and wick at yesterday while volume follows the close', async t => {
  const bars = [
    [dates[0], '10:00', 12, 13, 10, 11, 100], // Entirely above yesterday.
    [dates[0], '10:30', 8, 10, 7, 9, 100], // Entirely below yesterday.
    [dates[0], '11:00', 9, 12, 8, 11, 100], // Both body and wick cross yesterday.
    [dates[0], '11:30', 12, 13, 9, 11, 100], // Only wick crosses yesterday.
    [dates[0], '13:30', 10, 12, 8, 10, 100], // Flat body at baseline; split wick.
    [dates[0], '14:00', 9, 10, 8, 10, 100], // Body ends at baseline from below.
    [dates[0], '14:30', 10, 12, 10, 11, 100], // Body starts at baseline from above.
    [dates[1], '10:00', 11, 13, 10, 12, 100] // Unknown baseline: neutral.
  ];
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? Promise.resolve(new Response(JSON.stringify({
    ...stocks[0], bars, previousCloses: { [dates[0]]: { date: `${year}-01-02`, close: 10 } }, meta: {}
  }))) : null);
  const { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]'));
  const hits = [...window.document.querySelectorAll('.chart-svg [data-bar-index]')];
  const expected = ['#bd273c', '#238956', '#bd273c', '#bd273c', '#91a1b8', '#91a1b8', '#bd273c', '#91a1b8'];
  const parts = hit => ({ volume: hit.previousElementSibling, body: hit.previousElementSibling.previousElementSibling,
    wick: hit.previousElementSibling.previousElementSibling.previousElementSibling });
  let gradient = $('.chart-svg linearGradient');
  assert.equal(gradient.getAttribute('gradientUnits'), 'userSpaceOnUse');
  const stops = [...gradient.children];
  const zeroStops = stops.filter(stop => Number(stop.dataset.returnPct) === 0);
  assert.deepEqual(zeroStops.map(stop => stop.getAttribute('stop-color')), ['#f6b8bd', '#a8e6ca']);
  assert.equal(zeroStops[0].getAttribute('offset'), zeroStops[1].getAttribute('offset')); // Hard boundary, no blending.
  const baselineY = () => Number(gradient.getAttribute('y1')) + Number(gradient.querySelector('[data-return-pct="0"]').getAttribute('offset'))
    * (Number(gradient.getAttribute('y2')) - Number(gradient.getAttribute('y1')));
  const paint = `url(#${gradient.id})`;
  for (let i = 0; i < hits.length; i++) {
    const { volume, body, wick } = parts(hits[i]);
    assert.equal(volume.getAttribute('fill'), expected[i]);
    assert.equal(body.getAttribute('fill'), i === 4 || i === 7 ? '#91a1b8' : paint);
    assert.equal(wick.getAttribute('stroke'), i === 7 ? '#91a1b8' : paint);
  }
  function checkGeometry() {
    const nodes = [...window.document.querySelectorAll('.chart-svg [data-date="' + dates[0] + '"]')];
    const bounds = nodes.map(hit => {
      const { body, wick } = parts(hit);
      return { top: Number(body.getAttribute('y')), bottom: Number(body.getAttribute('y')) + Number(body.getAttribute('height')),
        high: Number(wick.getAttribute('y1')), low: Number(wick.getAttribute('y2')) };
    });
    const boundary = baselineY(), epsilon = 1e-8;
    assert.ok(bounds[0].bottom <= boundary + epsilon);
    assert.ok(bounds[1].top >= boundary - epsilon);
    assert.ok(bounds[2].top < boundary && bounds[2].bottom > boundary);
    assert.ok(bounds[2].high < boundary && bounds[2].low > boundary);
    assert.ok(bounds[3].bottom < boundary && bounds[3].low > boundary);
    assert.ok(Math.abs(bounds[5].top - boundary) < epsilon);
    assert.ok(Math.abs(bounds[6].bottom - boundary) < epsilon);
  }
  checkGeometry();
  hits[0].dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.match($('.tooltip').textContent, /昨收 10.00/);
  assert.match($('.tooltip .up').textContent, /较昨收 \+10.00%/);
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.chart-svg').querySelectorAll('[data-bar-index]').length === 1);
  $('.first-window').click();
  await waitFor(() => $('.chart-svg').querySelectorAll('[data-bar-index]').length === 7);
  assert.equal($('.chart-svg [data-bar-index]').previousElementSibling.getAttribute('fill'), expected[0]);
  const gradientId = gradient.id;
  gradient = $('.chart-svg linearGradient');
  assert.equal(gradient.id, gradientId);
  checkGeometry();
  const splitHit = $('.chart-svg [data-time="11:00"]');
  window.document.querySelectorAll('.slot-toggle')[2].click();
  await waitFor(() => splitHit.getAttribute('display') === 'none');
  assert.equal(parts(splitHit).body.getAttribute('display'), 'none');
  assert.equal(parts(splitHit).wick.getAttribute('display'), 'none');
  assert.equal($('.chart-svg linearGradient'), gradient);
  assert.deepEqual(ui.errors, []);
});

test('pinyin search supports normalized full names, initials and existing scopes without fetching', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]') && !$('#import-watchlist').disabled);
  const stockReads = () => ui.requests.filter(req => /^\/api\/stocks(?:\/\d{6})?$/.test(req.route)).length;
  const initialReads = stockReads();
  for (const query of ['gpj', "ＧＵ ｐｉａｏ'ｊｉａ", 'gu-piao-jia', '股票甲', '000001']) {
    $('#stock-search').value = query;
    $('#stock-search').dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.deepEqual([...window.document.querySelectorAll('.stock-nav')].map(node => node.dataset.key), ['000001']);
  }
  $('[data-market="sh"]').click();
  assert.equal(window.document.querySelectorAll('.stock-nav').length, 0);
  $('[data-market="all"]').click();
  $('[data-category="favorites"]').click();
  assert.equal(window.document.querySelectorAll('.stock-nav').length, 0);
  $('[data-category="all"]').click();
  assert.equal(stockReads(), initialReads);
  $('#stock-search').value = 'GPY';
  $('#stock-search').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('#stock-search').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  assert.deepEqual(ui.errors, []);
});

test('stock switches and adjustment changes share the current zoom even for cached views', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]'));
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.zoom-size').textContent === '5 / 10 天');
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙' && $('.zoom-size').textContent === '5 / 10 天');
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  $('.stock-nav[data-key="000001"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票甲' && $('.zoom-size').textContent === '1 / 10 天');
  $('#adjustment').value = 'none';
  $('#adjustment').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => ui.requests.some(req => req.route === '/api/stocks/000001' && req.url.includes('adjust=none')) && $('.zoom-size')?.textContent === '1 / 10 天');
  assert.deepEqual(ui.errors, []);
});

test('a stock with fewer dates temporarily clamps zoom and leaves the shared request intact', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000002' ? Promise.resolve(new Response(JSON.stringify({
    ...stocks[1], bars: dates.slice(0, 3).map(date => [date, '10:00', 10, 11, 9, 10, 100]), meta: {}
  }))) : null);
  const { $ } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]'));
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.zoom-size').textContent === '5 / 10 天');
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  assert.equal($('.zoom-size').textContent, '3 / 3 天');
  $('.stock-nav[data-key="000001"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票甲' && $('.zoom-size').textContent === '5 / 10 天');
  assert.deepEqual(ui.errors, []);
});

test('color depth increases with absolute return and stays fixed when zooming', async t => {
  const returns = [1, 3, 5, 10, 20, -1, -3, -5];
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? Promise.resolve(new Response(JSON.stringify({
    ...stocks[0], bars: dates.slice(0, 2).flatMap(date => returns.map((change, i) => {
      const price = 10 * (1 + change * (date === dates[0] ? 2 : 1) / 100);
      return [date, times[i], price, price + .01, price - .01, price, 100];
    })), previousCloses: Object.fromEntries(dates.slice(0, 2).map(date => [date, { date: `${year}-01-02`, close: 10 }])), meta: {}
  }))) : null);
  const { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]'));
  const colors = () => [...window.document.querySelectorAll('.chart-svg [data-date="' + dates[1] + '"]')].map(hit => hit.previousElementSibling.getAttribute('fill'));
  const before = colors();
  const colorStop = () => window.document.querySelector(`.chart-svg linearGradient[id$="${dates[1]}"] [data-return-pct="10"]`);
  const beforeOffset = colorStop().getAttribute('offset'), beforeStopColor = colorStop().getAttribute('stop-color');
  const luminance = color => {
    const channels = [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));
    return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
  };
  for (const start of [0, 5]) for (let i = start + 1; i < (start === 0 ? 5 : 8); i++) assert.ok(luminance(before[i]) < luminance(before[i - 1]));
  const stops = [...$('.chart-svg linearGradient').children];
  assert.ok(stops.every((stop, i) => !i || Number(stop.getAttribute('offset')) >= Number(stops[i - 1].getAttribute('offset'))));
  const boundary = stops.filter(stop => Number(stop.dataset.returnPct) === 0);
  assert.equal(boundary.length, 2);
  assert.equal(boundary[0].getAttribute('offset'), boundary[1].getAttribute('offset'));
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 2 天');
  assert.deepEqual(colors(), before);
  assert.notEqual(colorStop().getAttribute('offset'), beforeOffset);
  assert.equal(colorStop().getAttribute('stop-color'), beforeStopColor);
  assert.deepEqual(ui.errors, []);
});

test('scheme restore reads fresh catalog and prices and uses current favorites', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.stock-view') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-favorite-key="000001"]').click(); $('[data-category="favorites"]').click();
  $('.slot-toggle').click(); await waitFor(() => $('.slot-toggle').getAttribute('aria-pressed') === 'false');
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.zoom-size').textContent === '5 / 10 天');
  $('.scheme-name').value = '自选研究'; $('.scheme-save').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已保存'));
  $('[data-category="all"]').click(); $('[data-favorite-key="000002"]').click(); $('.show-all').click();
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  const oldReads = ui.requests.filter(r => r.route === '/api/stocks/000001').length;
  const oldCatalogReads = ui.requests.filter(r => r.route === '/api/stocks').length;
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('.stock-view'));
  assert.equal($('[data-category="favorites"]').getAttribute('aria-pressed'), 'true');
  assert.equal(window.document.querySelectorAll('.stock-nav').length, 2);
  assert.equal($('.slot-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal($('.zoom-size').textContent, '5 / 10 天');
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙' && $('.zoom-size').textContent === '5 / 10 天');
  assert.equal(ui.requests.filter(r => r.route === '/api/stocks/000001').length, oldReads + 1);
  assert.equal(ui.requests.filter(r => r.route === '/api/stocks').length, oldCatalogReads + 1);
  assert.match($('#data-status').textContent, /通达信|已加载/);
  const saved = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  saved.year = String(Number(year) - 1);
  window.localStorage.setItem('kline30.research-schemes.v1', JSON.stringify([saved]));
  // A fresh store refuses an old year before applying any settings.
  const root = window.document.createElement('div'); window.document.body.appendChild(root);
  let applied = false;
  window.createResearchTools({ root, year, capture: () => ({}), validate: async () => {}, restore: async () => { applied = true; } });
  const list = root.querySelector('.scheme-list'); list.value = saved.id; list.dispatchEvent(new window.Event('change'));
  root.querySelector('.scheme-restore').click();
  await waitFor(() => root.querySelector('.scheme-status').textContent.includes('当前仅支持'));
  assert.equal(applied, false);
  assert.deepEqual(ui.errors, []);
});

test('rankings, comparison exports and index favorites use applied settings', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.stock-view'));
  $('[data-view="statistics"]').click();
  await waitFor(() => !$('#stats-results').hidden && !$('#stats-ranking-panel .export-button').disabled);
  $('#stats-ranking-panel .export-button').click();
  await waitFor(() => ui.downloads.length === 1);
  const first = ui.requests.find(r => r.route === '/api/exports/csv');
  assert.equal(first.body.type, 'market-ranking'); assert.equal(first.body.query.version, 'v1');
  $('#stats-ranking-mode').value = 'period'; $('#stats-ranking-mode').dispatchEvent(new window.Event('change'));
  await waitFor(() => $('#stats-ranking-title').textContent.includes('整段表现') && !$('#stats-ranking-panel .export-button').disabled);
  $('#stats-ranking-panel .export-button').click(); await waitFor(() => ui.downloads.length === 2);
  const second = ui.requests.filter(r => r.route === '/api/exports/csv')[1];
  assert.equal(second.body.type, 'period-ranking'); assert.equal(second.body.query.periodVersion, 'p1');
  $('#compare-run').click(); await waitFor(() => !$('#compare-output').hidden);
  $('.comparison-actions .export-button').click(); await waitFor(() => ui.downloads.length === 3);
  assert.equal(ui.requests.filter(r => r.route === '/api/exports/csv')[2].body.type, 'comparison');
  $('#stats-segment-mode').checked = true; $('#stats-segment-mode').dispatchEvent(new window.Event('change'));
  await waitFor(() => $('[data-favorite-board]'));
  const segmentReads = ui.requests.filter(r => r.route === '/api/market-stats/segments').length;
  $('[data-favorite-board]').click();
  assert.equal($('.board-favorites [data-favorite-board]').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.requests.filter(r => r.route === '/api/market-stats/segments').length, segmentReads);
  assert.equal($('.search-validation').value, 'holdout70');
  assert.deepEqual(ui.errors, []);
});
