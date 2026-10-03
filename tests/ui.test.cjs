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

function setup(t, intercept, markerSettings = { enabled: true, boardIds: ['sz:399006', 'sh:000680'], thresholds: {
  up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: false, value: 5 }
} }) {
  const dom = new JSDOM(fs.readFileSync(path.join(project, 'index.html'), 'utf8'), {
    url: 'http://127.0.0.1:8765', runScripts: 'outside-only', pretendToBeVisual: true
  });
  t.after(() => dom.window.close());
  const { window } = dom, requests = [], errors = [], downloads = [];
  if (markerSettings) window.localStorage.setItem('kline30.chart-reference-markers.v1', JSON.stringify(markerSettings));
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
  { id: 'sz:399006', code: '399006.SZ', name: '创业板指', category: '深市指数', hasDailyData: true },
  { id: 'sh:000680', code: '000680.SH', name: '科创综指', category: '沪市指数', hasDailyData: true },
  { id: 'sh:000001', code: '000001.SH', name: '上证指数', category: '沪市指数', hasDailyData: true },
  { id: 'sz:399001', code: '399001.SZ', name: '深证成指', category: '深市指数', hasDailyData: true },
  { id: 'bj:899050', code: '899050.BJ', name: '北证50', category: '北证指数', hasDailyData: true },
  { id: 'sh:881001', code: '881001.SH', name: '煤炭', category: '行业', hasDailyData: true, searchKeys: ['meitan', 'mt'] },
  { id: 'sh:880301', code: '880301.SH', name: '旧版煤炭', category: '行业（旧版）', hasDailyData: true },
  { id: 'sh:880501', code: '880501.SH', name: '测试概念', category: '概念', hasDailyData: true, searchKeys: ['ceshigainian', 'csgn'] },
  { id: 'sh:880801', code: '880801.SH', name: '测试风格', category: '风格', hasDailyData: false, searchKeys: ['ceshifengge', 'csfg'] }
];
const jsonResponse = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
function markerPayload(body) {
  const events = [
    { date: dates[1], sources: [{ boardId: 'sh:000001', name: '上证指数', change: 0, amplitude: 10 }] },
    { date: dates[2], sources: [{ boardId: 'sz:399006', name: '创业板指', change: 6, amplitude: 8 }, { boardId: 'sh:000680', name: '科创综指', change: -7, amplitude: 10 }] },
    { date: dates[3], sources: [{ boardId: 'sz:399001', name: '深证成指', change: 6, amplitude: 8 }] },
    { date: dates[4], sources: [{ boardId: 'bj:899050', name: '北证50', change: -8, amplitude: 12 }, { boardId: 'sh:880501', name: '测试概念', change: 4, amplitude: 7 }] },
    { date: dates[5], sources: [{ boardId: 'sz:399006', name: '创业板指', change: -6, amplitude: 9 }] },
    { date: dates[7], sources: [{ boardId: 'sh:881001', name: '煤炭', change: 8, amplitude: 10 }] }
  ];
  const thresholds = body.thresholds || { up: body.threshold, down: body.threshold, amplitude: null };
  const matches = source => Object.entries({ up: source.change, down: -source.change, amplitude: source.amplitude })
    .filter(([key, value]) => thresholds[key] !== null && thresholds[key] !== undefined && value > thresholds[key]).map(([key]) => key);
  return { markers: events.map(event => ({ ...event, sources: event.sources.filter(source => body.boardIds.includes(source.boardId) && matches(source).length)
    .map(source => ({ ...source, reasons: matches(source) })) })).filter(event => event.sources.length),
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

function setMarkerThresholds(ui, value) {
  for (const key of ['up', 'down']) {
    ui.$('.marker-threshold-' + key).value = String(value);
    ui.$('.marker-threshold-' + key).dispatchEvent(new ui.window.Event('input'));
  }
}

test('marker sources include main markets, concepts and styles with searchable category selection', async t => {
  const ui = setup(t, referenceFixture), { $, window } = ui;
  await waitFor(() => $('.marker-status').textContent.includes('个触发日'));
  assert.equal(window.document.querySelectorAll('.marker-main-indices input').length, 5);
  for (const id of ['sh:000001', 'sz:399001', 'bj:899050']) {
    const input = $(`.marker-main-indices [data-marker-board="${id}"]`);
    input.checked = true; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 4);
  const reads = ui.requests.filter(req => req.route === '/api/board-indices/markers').length;
  $('.marker-index-category').value = '概念'; $('.marker-index-category').dispatchEvent(new window.Event('change'));
  $('.marker-index-search').value = 'CSGN'; $('.marker-index-search').dispatchEvent(new window.Event('input'));
  assert.equal(window.document.querySelectorAll('.marker-index-list label').length, 1);
  assert.match($('.marker-index-list').textContent, /测试概念/);
  assert.equal(ui.requests.filter(req => req.route === '/api/board-indices/markers').length, reads);
  $('.marker-index-all').click();
  await waitFor(() => $('.marker-status').textContent.includes('个触发日'));
  const saved = () => JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  assert.ok(saved().boardIds.includes('sh:880501'));
  $('.marker-index-search').value = ''; $('.marker-index-search').dispatchEvent(new window.Event('input'));
  $('.marker-index-category').value = '行业'; $('.marker-index-category').dispatchEvent(new window.Event('change'));
  assert.equal(window.document.querySelectorAll('.marker-index-list label').length, 2);
  $('.marker-index-all').click();
  assert.ok(saved().boardIds.includes('sh:881001')); assert.ok(saved().boardIds.includes('sh:880301'));
  $('.marker-index-category').value = '风格'; $('.marker-index-category').dispatchEvent(new window.Event('change'));
  assert.match($('.marker-index-list').textContent, /测试风格.*缺日线/);
  $('.marker-index-all').click(); assert.ok(saved().boardIds.includes('sh:880801'));
  $('.marker-index-clear').click();
  assert.ok(!saved().boardIds.includes('sh:880801')); assert.ok(saved().boardIds.includes('sh:880501'));
  $('.marker-index-clear-all').click();
  await waitFor(() => $('.marker-status').textContent === '请选择至少一个参考指数。'
    && window.document.querySelectorAll('[data-reference-marker-date]').length === 0);
  assert.deepEqual(saved().boardIds, []);
  assert.equal(window.document.querySelectorAll('[data-reference-marker-date]').length, 0);
  assert.deepEqual(ui.errors, []);
});

test('amplitude-only markers update intervals, explain flat triggers, reject invalid inputs and restore schemes', async t => {
  const ui = setup(t, referenceFixture), { $, window } = ui;
  await waitFor(() => $('.marker-status').textContent.includes('个触发日') && $('.chart-svg'));
  const trigger = (key, checked) => {
    $('.marker-trigger-' + key).checked = checked;
    $('.marker-trigger-' + key).dispatchEvent(new window.Event('change'));
  };
  const input = $('.marker-main-indices [data-marker-board="sh:000001"]');
  input.checked = true; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  trigger('up', false); trigger('down', false);
  assert.match($('.marker-status').textContent, /至少启用一个/);
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 0);
  assert.equal(window.document.querySelectorAll('[data-reference-marker-date]').length, 0);
  trigger('amplitude', true);
  await waitFor(() => $('.marker-status').textContent.includes('振幅 > 5%') && window.document.querySelectorAll('[data-reference-marker-date]').length === 3);
  assert.deepEqual(ui.requests.filter(req => req.route === '/api/board-indices/markers').at(-1).body.thresholds,
    { up: null, down: null, amplitude: 5 });
  assert.match($(`[data-reference-marker-date="${dates[1]}"]`).textContent, /上证指数 0.00% · 振幅 10.00%（振幅触发）/);
  assert.equal($(`[data-reference-marker-date="${dates[1]}"]`).getAttribute('stroke'), '#8258b5');
  assert.match($(`[data-reference-marker-date="${dates[1]}"]`).textContent, /线色依据：上证指数 仅振幅达标 · 振幅 10.00%/);
  assert.notEqual($(`[data-reference-marker-date="${dates[5]}"]`).getAttribute('stroke'), '#8258b5');
  assert.match($(`[data-reference-marker-date="${dates[1]}"]`).textContent, /当日平盘（紫色）/);
  $(`[data-date="${dates[1]}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.match($('.reference-marker-tip').textContent, /振幅 10.00%（振幅触发）/);
  await waitFor(() => $('[data-comparison-metric="count"]'));
  $('.scheme-name').value = '振幅竖线'; $('.scheme-save').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已保存'));
  const amplitude = $('.marker-threshold-amplitude');
  amplitude.value = ''; amplitude.dispatchEvent(new window.Event('input'));
  assert.match($('.marker-status').textContent, /非负有限的振幅/);
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 0);
  assert.equal(window.document.querySelectorAll('[data-reference-marker-date]').length, 0);
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).thresholds.amplitude.value, 5);
  amplitude.value = '10'; amplitude.dispatchEvent(new window.Event('input'));
  await waitFor(() => $('.marker-status').textContent.includes('共 0 个触发日'));
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && window.document.querySelectorAll('[data-reference-marker-date]').length === 3);
  assert.equal(amplitude.value, '5');
  assert.equal($('.marker-trigger-up').checked, false);
  assert.equal($('.marker-trigger-down').checked, false);
  assert.equal($('.marker-trigger-amplitude').checked, true);
  assert.equal($('.marker-main-indices [data-marker-board="sh:000001"]').checked, true);
  assert.deepEqual(ui.errors, []);
});

test('amplitude-only colors use the largest amplitude and yield to price triggers on merged days', async t => {
  const events = [
    { date: dates[2], sources: [
      { boardId: 'sz:399006', name: '创业板指', change: 9, amplitude: 18, reasons: ['amplitude'] },
      { boardId: 'sh:000680', name: '科创综指', change: -6, amplitude: 8, reasons: ['down', 'amplitude'] }
    ] },
    { date: dates[3], sources: [
      { boardId: 'sz:399006', name: '创业板指', change: 8, amplitude: 6, reasons: ['amplitude'] },
      { boardId: 'sh:000680', name: '科创综指', change: -4, amplitude: 12, reasons: ['amplitude'] }
    ] },
    { date: dates[4], sources: [
      { boardId: 'sz:399006', name: '创业板指', change: 1, amplitude: 5, reasons: ['amplitude'] }
    ] },
    { date: dates[5], sources: [
      { boardId: 'sz:399006', name: '创业板指', change: 12, amplitude: 20, reasons: ['up', 'amplitude'] }
    ] },
    { date: dates[6], sources: [
      { boardId: 'sz:399006', name: '创业板指', change: -1, amplitude: 5, reasons: ['amplitude'] }
    ] },
    { date: dates[7], sources: [
      { boardId: 'sz:399006', name: '创业板指', change: 1, amplitude: 10, reasons: ['amplitude'] }
    ] }
  ];
  const ui = setup(t, req => {
    if (req.route !== '/api/board-indices/markers') return referenceFixture(req);
    const markers = events.map(marker => ({ ...marker, sources: marker.sources
      .filter(source => req.body.boardIds.includes(source.boardId))
      .map(source => ({ ...source, reasons: source.reasons.filter(reason => req.body.thresholds[reason] !== null) }))
      .filter(source => source.reasons.length) })).filter(marker => marker.sources.length);
    return Promise.resolve(jsonResponse({ markers, boards: [], issues: [] }));
  }, { enabled: true, boardIds: ['sz:399006', 'sh:000680'], thresholds: {
    up: { enabled: true, value: 10 }, down: { enabled: true, value: 5 }, amplitude: { enabled: true, value: 4 }
  } });
  const { $, window } = ui;
  const line = day => $(`[data-reference-marker-date="${day}"]`);
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 6);
  assert.equal(line(dates[2]).getAttribute('stroke'), '#32ac73');
  assert.match(line(dates[2]).textContent, /线色依据：科创综指 -6.00%/);
  assert.equal(line(dates[3]).getAttribute('stroke'), '#3261ac');
  assert.match(line(dates[3]).textContent, /线色依据：科创综指 仅振幅达标 · 振幅 12.00%/);
  assert.equal(line(dates[4]).getAttribute('stroke'), '#efa43b');
  assert.equal(line(dates[6]).getAttribute('stroke'), '#548de0');
  assert.equal(line(dates[7]).getAttribute('stroke'), '#c78020');
  assert.match(line(dates[4]).textContent, /当日上涨（橙色）/);
  assert.match(line(dates[3]).textContent, /当日下跌（蓝色）/);
  assert.equal(line(dates[5]).getAttribute('stroke'), '#b5253b');
  $(`[data-date="${dates[2]}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  const coloredSources = $('.reference-marker-tip').querySelectorAll('span');
  assert.equal(coloredSources[0].getAttribute('style'), 'color:#a06215');
  assert.equal(coloredSources[1].getAttribute('style'), 'color:#32ac73');
  const retained = line(dates[2]);
  $('.marker-trigger-amplitude').checked = false;
  $('.marker-trigger-amplitude').dispatchEvent(new window.Event('change'));
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 2);
  assert.equal(line(dates[3]), null);
  assert.equal(line(dates[4]), null);
  assert.equal(line(dates[2]), retained);
  assert.equal(retained.getAttribute('stroke'), '#32ac73');
  assert.equal(line(dates[5]).getAttribute('stroke'), '#b5253b');
  assert.deepEqual(ui.errors, []);
});

test('legacy marker preferences migrate without changing thresholds or selected sources', async t => {
  const ui = setup(t, referenceFixture, { enabled: true, threshold: 6, boardIds: ['sh:881001'] });
  await waitFor(() => ui.$('.marker-status').textContent.includes('个触发日'));
  assert.equal(ui.$('.marker-threshold-up').value, '6');
  assert.equal(ui.$('.marker-threshold-down').value, '6');
  assert.equal(ui.$('.marker-trigger-amplitude').checked, false);
  assert.deepEqual([...ui.window.document.querySelectorAll('[data-reference-marker-date]')].map(line => line.dataset.referenceMarkerDate), [dates[7]]);
  const saved = JSON.parse(ui.window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  assert.deepEqual(saved.boardIds, ['sh:881001']);
  assert.deepEqual(saved.thresholds, { up: { enabled: true, value: 6 }, down: { enabled: true, value: 6 }, amplitude: { enabled: false, value: 5 } });
  assert.deepEqual(ui.errors, []);
});

test('stock switches default to the closest industry and market index while retaining thresholds and explicit schemes', async t => {
  const catalogStocks = [stocks[0], { ...stocks[1], exchange: 'sh', code: '000002.SH' },
    { key: '000003', code: '000003.BJ', exchange: 'bj', name: '股票丙' }];
  const industryBoards = [...markerBoards,
    { id: 'sh:881002', name: '煤炭开采', code: '881002.SH', category: '行业', hasDailyData: true }];
  const ui = setup(t, req => {
    if (req.route === '/api/stocks') return Promise.resolve(jsonResponse({ stocks: catalogStocks, meta: {} }));
    if (req.route === '/api/groups') return Promise.resolve(jsonResponse({ groups: {
      industry: [
        { id: 'industry:X10', name: '煤炭', codes: ['000001', '000002'], section: '行业大类' },
        { id: 'industry:X1001', name: '煤炭开采', codes: ['000001'], section: '行业' },
        { id: 'industry:X100101', name: '本地缺失细分行业', codes: ['000001'], section: '细分行业' }
      ], concept: [], board: [], style: [] }, watchlist: [], meta: {} }));
    if (req.route === '/api/board-indices') return Promise.resolve(jsonResponse({ indices: industryBoards, meta: {} }));
    if (req.route === '/api/stocks/000003') return Promise.resolve(jsonResponse({ ...catalogStocks[2],
      bars: dates.flatMap(date => times.map(time => [date, time, 10, 11, 9, 10.5, 100])), meta: {} }));
    return referenceFixture(req);
  }, null);
  const { $, window } = ui;
  const saved = () => JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  await waitFor(() => saved()?.boardIds.includes('sh:881002') && $('.chart-svg'));
  assert.deepEqual(saved().boardIds, ['sh:881002', 'sz:399001']);
  assert.match($('.marker-source-summary').textContent, /股票甲 · 默认来源：.*煤炭开采/);
  assert.equal($('.workspace-content').firstElementChild.id, 'app');
  assert.equal($('.stock-view').firstElementChild.className, 'stock-heading');
  assert.equal($('#chart-reference-markers').closest('aside').className, 'workspace-tools');
  assert.equal($('.page-header'), null);
  setMarkerThresholds(ui, 6);
  await waitFor(() => $('.marker-status').textContent.includes('上涨 > 6%'));
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => saved().boardIds.includes('sh:000001') && $('.stock-name h2')?.textContent === '股票乙');
  assert.deepEqual(saved().boardIds, ['sh:881001', 'sh:000001']);
  assert.equal($('.marker-threshold-up').value, '6');
  assert.equal($('.marker-threshold-down').value, '6');
  const input = $('.marker-main-indices [data-marker-board="sz:399006"]');
  input.checked = true; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.match($('.marker-source-summary').textContent, /当前来源/);
  const customIds = saved().boardIds;
  $('.scheme-name').value = '手动竖线来源'; $('.scheme-save').click();
  $('.stock-nav[data-key="000003"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票丙' && saved().boardIds.includes('bj:899050'));
  assert.deepEqual(saved().boardIds, ['bj:899050']);
  assert.match($('.marker-source-summary').textContent, /未匹配到行业指数/);
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('.stock-name h2')?.textContent === '股票乙');
  assert.deepEqual(saved().boardIds, customIds);
  assert.match($('.marker-source-summary').textContent, /股票乙 · 当前来源/);
  $('[data-view="statistics"]').click();
  assert.equal($('#app').hidden, true);
  assert.equal($('#chart-reference-markers').hidden, true);
  assert.equal($('.workspace-tools').hidden, false);
  $('[data-view="chart"]').click();
  assert.equal($('#app').hidden, false);
  assert.deepEqual(saved().boardIds, customIds);
  assert.deepEqual(ui.errors, []);
});

test('late industry data replaces market-only defaults and cancels stale marker results', async t => {
  let resolveGroups, resolveOld, oldRequest;
  const ui = setup(t, req => {
    if (req.route === '/api/groups') return new Promise(resolve => { resolveGroups = resolve; });
    if (req.route === '/api/board-indices/markers' && req.body.boardIds.join(',') === 'sz:399001') {
      oldRequest = req; return new Promise(resolve => { resolveOld = resolve; });
    }
    return referenceFixture(req);
  }, null);
  const { $, window } = ui;
  await waitFor(() => oldRequest && resolveGroups && $('.chart-svg'));
  resolveGroups(jsonResponse({ groups: { industry: [{ id: 'industry:X10', name: '煤炭', codes: ['000001'], section: '行业大类' }],
    concept: [], board: [], style: [] }, watchlist: [], meta: {} }));
  await waitFor(() => $('.marker-source-summary').textContent.includes('煤炭') && $('.marker-status').textContent.includes('个触发日'));
  assert.equal(oldRequest.signal.aborted, true);
  resolveOld(jsonResponse(markerPayload(oldRequest.body)));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).boardIds, ['sh:881001', 'sz:399001']);
  assert.deepEqual([...window.document.querySelectorAll('[data-reference-marker-date]')].map(line => line.dataset.referenceMarkerDate), [dates[3], dates[7]]);
  const input = $('.marker-main-indices [data-marker-board="sz:399006"]');
  input.checked = true; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  const custom = JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).boardIds;
  const firstGroupRequest = resolveGroups;
  $('#reload-groups').click();
  await waitFor(() => resolveGroups !== firstGroupRequest);
  resolveGroups(jsonResponse({ groups: { industry: [], concept: [], board: [], style: [] }, watchlist: [], meta: {} }));
  await waitFor(() => !$('#reload-groups').disabled);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).boardIds, custom);
  assert.match($('.marker-source-summary').textContent, /当前来源/);
  assert.deepEqual(ui.errors, []);
});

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
  assert.equal(lines()[0].getAttribute('stroke'), '#2ea36c');
  assert.equal(lines()[1].getAttribute('stroke'), '#32ac73');
  assert.match(lines()[0].textContent, /线色依据：科创综指 -7.00%/);
  $(`[data-date="${dates[2]}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.match($('.reference-marker-tip').textContent, /创业板指.*科创综指/);
  const coloredSources = $('.reference-marker-tip').querySelectorAll('span');
  assert.equal(coloredSources[0].getAttribute('style'), 'color:#d74456');
  assert.equal(coloredSources[1].getAttribute('style'), 'color:#2ea36c');
  $('.hide-all').click(); await waitFor(() => $('.chart-svg [data-bar-index]').getAttribute('display') === 'none');
  assert.equal(lines().length, 2);
  $('.show-all').click(); $('.range-preset[data-days="5"]').click();
  await waitFor(() => lines().length === 1 && lines()[0].dataset.referenceMarkerDate === dates[5]);
  $('.first-window').click();
  await waitFor(() => lines().length === 1 && lines()[0].dataset.referenceMarkerDate === dates[2]);
  assert.equal(lines()[0].getAttribute('stroke'), '#2ea36c');
  const reads = ui.requests.filter(req => req.route === '/api/board-indices/markers').length;
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙' && $('.marker-status').textContent.includes('共 1 个触发日'));
  assert.equal(lines().length, 0);
  assert.ok(ui.requests.filter(req => req.route === '/api/board-indices/markers').length > reads);
  assert.deepEqual(ui.requests.filter(req => req.route === '/api/board-indices/markers').at(-1).body.boardIds, ['sz:399001']);
  $('.marker-index-search').value = 'MT'; $('.marker-index-search').dispatchEvent(new window.Event('input'));
  assert.equal(window.document.querySelectorAll('.marker-index-list label').length, 1);
  $('[data-marker-board="sh:881001"]').checked = true;
  $('[data-marker-board="sh:881001"]').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => lines().some(line => line.dataset.referenceMarkerDate === dates[7]));
  setMarkerThresholds(ui, 6);
  await waitFor(() => $('.marker-status').textContent.includes('上涨 > 6% / 下跌 > 6%') && lines().length === 1);
  assert.equal(lines()[0].dataset.referenceMarkerDate, dates[7]);
  const saved = JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  assert.equal(saved.thresholds.up.value, 6); assert.ok(saved.boardIds.includes('sh:881001'));
  $('.marker-enabled').checked = false; $('.marker-enabled').dispatchEvent(new window.Event('change'));
  await waitFor(() => lines().length === 0 && $('.daily-marker-comparison').hidden);
  assert.deepEqual(ui.errors, []);
});

test('merged marker color breaks magnitude ties by index ID and updates reused lines when sources change', async t => {
  let reverse = false;
  const ui = setup(t, req => {
    if (req.route !== '/api/board-indices/markers') return referenceFixture(req);
    const sources = [
      { boardId: 'sz:399006', name: '创业板指', change: 6, amplitude: 8 },
      { boardId: 'sh:000680', name: '科创综指', change: -6, amplitude: 8 }
    ].filter(source => req.body.boardIds.includes(source.boardId));
    return Promise.resolve(jsonResponse({ markers: sources.length ? [{ date: dates[2], sources: reverse ? sources.reverse() : sources }] : [], boards: [], issues: [] }));
  });
  const { $, window } = ui;
  const line = () => $(`[data-reference-marker-date="${dates[2]}"]`);
  await waitFor(() => line());
  assert.equal(line().getAttribute('stroke'), '#32ac73');
  assert.match(line().textContent, /线色依据：科创综指 -6.00%/);
  reverse = true;
  $('.marker-refresh').click();
  await waitFor(() => line()?.textContent.includes('科创综指 -6.00% · 振幅 8.00%；创业板指 +6.00%'));
  assert.equal(line().getAttribute('stroke'), '#32ac73');
  const sameLine = line();
  const source = $('.marker-main-indices [data-marker-board="sh:000680"]');
  source.checked = false; source.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => line()?.getAttribute('stroke') === '#d74456');
  assert.equal(line(), sameLine);
  assert.match(line().textContent, /线色依据：创业板指 \+6.00%/);
  assert.doesNotMatch(line().textContent, /科创综指/);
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
  setMarkerThresholds(ui, 6);
  await waitFor(() => $('.marker-status').textContent.includes('上涨 > 6% / 下跌 > 6%'));
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('[data-comparison-metric="count"]'));
  assert.equal($('.marker-threshold-up').value, '5');
  assert.deepEqual(cells('count'), ['3', '2', '-1']);
  assert.deepEqual(cells('average'), ['-0.50%', '+1.00%', '+1.50 个百分点']);
  assert.deepEqual(ui.errors, []);
});

test('changing marker thresholds cancels old results and does not restore stale lines', async t => {
  let oldRequest, resolveOld;
  const ui = setup(t, req => {
    if (req.route === '/api/board-indices/markers' && req.body.thresholds?.up === 5 && req.body.thresholds?.down === 5) {
      oldRequest = req; return new Promise(resolve => { resolveOld = resolve; });
    }
    return referenceFixture(req);
  });
  const { $, window } = ui;
  await waitFor(() => oldRequest && $('.chart-svg [data-bar-index]'));
  setMarkerThresholds(ui, 6);
  await waitFor(() => $('.marker-status').textContent.includes('上涨 > 6% / 下跌 > 6%'));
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
  const cursor = $('.chart-date-cursor'), cursorLine = $('.chart-date-cursor-line');
  assert.equal(cursor.getAttribute('display'), 'inline');
  assert.equal(cursor.dataset.cursorDate, dates[0]);
  assert.equal($('.chart-date-cursor-label').textContent, dates[0] + ' 10:00');
  assert.equal(Number(cursorLine.getAttribute('x1')), Number(hit.getAttribute('x')) + Number(hit.getAttribute('width')) / 2);
  $('.chart-svg').dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true,
    clientX: Number(hit.getAttribute('x')) + Number(hit.getAttribute('width')) / 2, clientY: 100 }));
  assert.equal(cursor.getAttribute('display'), 'inline');
  assert.equal(cursor.dataset.cursorDate, dates[0]);
  const svgWidth = Number($('.chart-svg').getAttribute('viewBox').split(' ')[2]);
  const lastHit = $(`[data-date="${dates.at(-1)}"][data-time="15:00"]`);
  lastHit.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 1190, clientY: 100 }));
  assert.equal($('.chart-date-cursor-label').textContent, dates.at(-1) + ' 15:00');
  assert.ok(Number($('.chart-date-cursor-background').getAttribute('x')) + Number($('.chart-date-cursor-background').getAttribute('width')) <= svgWidth - 18);
  $('.chart-svg').dispatchEvent(new window.MouseEvent('mouseleave'));
  assert.equal(cursor.getAttribute('display'), 'none');
  hit.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  $('.hide-all').click(); await waitFor(() => hit.getAttribute('display') === 'none');
  assert.equal(cursor.getAttribute('display'), 'none');
  assert.equal($('.tooltip').style.display, 'none');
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

test('candles split at yesterday while volume colors follow prior close and hollow fills follow open versus close', async t => {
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
  const hollow = new Set([1, 2, 5, 6, 7]);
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
    assert.equal(volume.getAttribute('fill'), hollow.has(i) ? 'none' : expected[i]);
    assert.equal(volume.getAttribute('stroke'), hollow.has(i) ? expected[i] : 'none');
    assert.equal(volume.dataset.volumeDirection, i === 4 ? 'flat' : hollow.has(i) ? 'up' : 'down');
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
