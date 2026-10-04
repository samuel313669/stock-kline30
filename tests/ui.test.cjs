const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const indicators = require('../chart-indicators.js');
const indicatorParameters = require('../indicator-parameters.js');
const currentBarDefaults = () => ({ 'kline30.chart-indicators.v3': JSON.stringify({ ...indicators.defaults(), periodOverrides: { '30': indicatorParameters.defaults() } }) });

function allTimeframesFixture(req) {
  if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return;
  const stock = stocks.find(stock => stock.key === req.route.split('/')[3]);
  const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
  const slots = ['day', 'week', 'month'].includes(period) ? ['15:00'] : [570, 780].flatMap(start =>
    Array.from({ length: 120 / Number(period) }, (_, i) => start + (i + 1) * Number(period)).map(end => `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`));
  return jsonResponse({ ...stock, bars: dates.flatMap((date, day) => slots.map((time, i) => [date, time, 10 + day, 11 + day, 9 + day, 10.5 + day + i * .01, 100])), meta: { period } });
}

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
const indices = [{ id: 'sh:000001', code: '000001.SH', name: '上证指数', category: '主要指数',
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
} }, savedStorage = {}) {
  const dom = new JSDOM(fs.readFileSync(path.join(project, 'index.html'), 'utf8'), {
    url: 'http://127.0.0.1:8765', runScripts: 'outside-only', pretendToBeVisual: true
  });
  t.after(() => dom.window.close());
  const { window } = dom, requests = [], errors = [], downloads = [];
  window.innerWidth = 1440;
  if (markerSettings) window.localStorage.setItem('kline30.chart-reference-markers.v1', JSON.stringify(markerSettings));
  for (const [key, value] of Object.entries(savedStorage)) window.localStorage.setItem(key, value);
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
      value.previousCloses = Object.fromEntries(dates.map((date, i) => [date, { date: dates[i - 1] || `${year}-01-02`, close: 10 + i * .3,
        high: 10.2 + i * .3, low: 9.8 + i * .3, open: 10.1 + i * .3 }]));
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
  { id: 'sz:399006', code: '399006.SZ', name: '创业板指', exchange: 'sz', category: '主要指数', hasDailyData: true },
  { id: 'sh:000680', code: '000680.SH', name: '科创综指', exchange: 'sh', category: '主要指数', hasDailyData: true },
  { id: 'sh:000001', code: '000001.SH', name: '上证指数', exchange: 'sh', category: '主要指数', hasDailyData: true },
  { id: 'sz:399001', code: '399001.SZ', name: '深证成指', exchange: 'sz', category: '主要指数', hasDailyData: true },
  { id: 'bj:899050', code: '899050.BJ', name: '北证50', exchange: 'bj', category: '主要指数', hasDailyData: true },
  { id: 'sh:000300', code: '000300.SH', name: '沪深300', exchange: 'sh', category: '主要指数', hasDailyData: true },
  { id: 'sh:881001', code: '881001.SH', name: '煤炭', category: '行业', hasDailyData: true, searchKeys: ['meitan', 'mt'] },
  { id: 'sh:880301', code: '880301.SH', name: '旧版煤炭', category: '行业（旧版）', hasDailyData: true },
  { id: 'sh:880501', code: '880501.SH', name: '测试概念', category: '概念', hasDailyData: true, searchKeys: ['ceshigainian', 'csgn'] },
  { id: 'sh:880801', code: '880801.SH', name: '测试风格', category: '风格', hasDailyData: false, searchKeys: ['ceshifengge', 'csfg'] }
];
const jsonResponse = value => new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
const tradingEngine = require('../trading-engine.js');
function tradingFixture(req) {
  if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return;
  const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
  if (period !== 'day') return allTimeframesFixture(req);
  const stock = stocks.find(row => row.key === req.route.split('/')[3]);
  const rows = Array.from({ length: 120 }, (_, i) => {
    const date = new Date(Date.UTC(Number(year), 0, 5 + i)).toISOString().slice(0, 10), c = 20 + Math.sin(i / 5) * 3 + i * .01, o = i ? 20 + Math.sin((i - 1) / 5) * 3 + (i - 1) * .01 : 20;
    return [date, '15:00', o, Math.max(o, c) + .2, Math.min(o, c) - .2, c, 1000];
  });
  return jsonResponse({ ...stock, bars: rows, previousCloses: Object.fromEntries(rows.map((row, i) => [row[0], { date: rows[Math.max(0, i - 1)][0], close: i ? rows[i - 1][5] : 20 }])), meta: { period: 'day', historyDays: 480 } });
}
function tradingStorage(strategy = tradingEngine.template()) {
  return { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day', adjustment: 'none', view: 'trading' }),
    'kline30.trading-system.v1': JSON.stringify({ version: 1, draft: strategy, records: [], ranges: {} }) };
}

test('trading view reuses the chart, runs full history and links immutable results to marks and trade cursor', async t => {
  const strategy = tradingEngine.template(); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  const ui = setup(t, tradingFixture, undefined, tradingStorage(strategy)), { $, window } = ui;
  await waitFor(() => $('.chart-svg') && !$('.trading-run').disabled);
  assert.equal(window.document.body.dataset.workspaceView, 'trading'); assert.equal($('#app').hidden, false);
  assert.equal($('#chart-indicators').hidden, true); assert.equal($('#trading-settings').hidden, false);
  const priceRequests = () => ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length, reads = priceRequests();
  $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  await waitFor(() => $('[data-trading-fill]'));
  const data = JSON.parse(window.localStorage.getItem('kline30.trading-system.v1'));
  assert.deepEqual(data.draft.parameters.dailyParameters.ma.periods, [3, 8]);
  assert.equal(priceRequests(), reads); assert.match($('.trading-result-note').textContent, /股票甲.*日线/);
  const marks = window.document.querySelectorAll('[data-trading-fill]').length;
  $('.range-preset[data-days="20"]').click(); await waitFor(() => $('.zoom-size').textContent === '20 / 120 天');
  assert.ok(window.document.querySelectorAll('[data-trading-fill]').length < marks);
  const button = $('.trading-trades button'), index = button.dataset.tradingIndex;
  button.click(); await waitFor(() => $('.sub-indicator-legend').dataset.readingIndex === index);
  assert.equal($('.tooltip').dataset.pinned, 'true'); assert.match($('.tooltip').textContent, /买入成交/);
  $('.trading-export').click(); assert.match(ui.downloads.at(-1), /^kline30-trading-000001-/);
  $('[data-view="chart"]').click(); assert.equal($('#trading-system').hidden, true);
  await waitFor(() => !$('[data-trading-fill]'));
  $('[data-view="trading"]').click(); await waitFor(() => $('[data-trading-fill]'));
  assert.deepEqual(ui.errors, []);
});

test('trading rules, independent parameters and named strategies persist without modifying chart settings', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  const before = window.localStorage.getItem('kline30.chart-indicators.v3');
  $('.trading-template').value = 'rsi'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('#trading-settings .trading-name').value = '反转研究'; $('.trading-name').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('#trading-settings [data-side="entry"] .trading-add-condition').click();
  const added = $('#trading-settings [data-side="entry"] [data-condition="1"] .trading-rule-value');
  added.value = '18'; added.dispatchEvent(new window.Event('input', { bubbles: true }));
  $('#trading-settings .trading-parameters').open = true;
  const field = $('#trading-settings [data-parameter-group="rsi"]'); field.value = '7,14'; field.dispatchEvent(new window.Event('input', { bubbles: true }));
  $('#trading-settings .indicator-apply').click();
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), before);
  $('.trading-save').click();
  const saved = JSON.parse(window.localStorage.getItem('kline30.trading-system.v1'));
  assert.deepEqual(saved.draft.parameters.dailyParameters.rsi.periods, [7, 14]); assert.equal(saved.records.length, 1);
  assert.equal(saved.records[0].strategy.entry.conditions.length, 2);
  const reloaded = setup(t, tradingFixture, undefined, tradingStorage(saved.draft));
  await waitFor(() => !reloaded.$('.trading-run').disabled);
  assert.equal(reloaded.$('.trading-name').value, '反转研究'); assert.equal(reloaded.$('#trading-settings [data-parameter-group="rsi"]').value, '7,14');
  $('.trading-copy').click(); assert.equal(JSON.parse(window.localStorage.getItem('kline30.trading-system.v1')).records.length, 2);
  $('.trading-delete').click(); assert.equal(JSON.parse(window.localStorage.getItem('kline30.trading-system.v1')).records.length, 1);
  assert.equal($('.trading-name').value, '反转研究'); assert.deepEqual(ui.errors, []);
});

test('trading keyboard works by default, preserves editing and IME, and keeps view during stock and period changes', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-name').focus();
  window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, isComposing: true, bubbles: true, cancelable: true }));
  assert.doesNotMatch($('.trading-status').textContent, /正在/);
  window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
  await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  $('.trading-name').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, $('.trading-name'));
  $('.trading-name').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }));
  assert.equal($('.tooltip').dataset.pinned, 'true');
  $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'PageDown', bubbles: true, cancelable: true }));
  await waitFor(() => $('.stock-name')?.textContent.includes('股票乙') && !$('.trading-run').disabled);
  assert.equal(window.document.body.dataset.workspaceView, 'trading'); assert.equal($('.trading-result-data').hidden, true);
  $('.chart-period-button[data-period="30"]').click(); await waitFor(() => $('.trading-coverage').textContent.startsWith('30分钟'));
  assert.equal(window.document.body.dataset.workspaceView, 'trading');
  assert.deepEqual(ui.errors, []);
});

test('old worker completions cannot publish after cancelling, editing, or changing stocks', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(value) { this.input = value; } terminate() { this.terminated = true; } };
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-run').click(); const old = workers[0]; assert.equal($('.trading-cancel').hidden, false);
  $('.trading-cancel').click(); assert.equal(old.terminated, true);
  old.onmessage({ data: { id: old.input.id, result: tradingEngine.runBacktest(old.input.input) } });
  assert.equal($('.trading-result-data').hidden, true);
  $('.trading-run').click(); const editing = workers[1];
  $('.trading-position').value = '50'; $('.trading-position').dispatchEvent(new window.Event('input', { bubbles: true }));
  editing.onmessage({ data: { id: editing.input.id, result: tradingEngine.runBacktest(editing.input.input) } });
  assert.equal($('.trading-result-data').hidden, true);
  $('.trading-run').click(); const switching = workers[2];
  $('#stock-list [data-key="000002"]').click(); await waitFor(() => $('.stock-name')?.textContent.includes('股票乙'));
  switching.onmessage({ data: { id: switching.input.id, result: tradingEngine.runBacktest(switching.input.input) } });
  assert.equal($('.trading-result-data').hidden, true); assert.equal(window.document.body.dataset.workspaceView, 'trading');
  assert.deepEqual(ui.errors, []);
});

test('trading scheme restore keeps old schemes compatible and invalid dates or conditions show useful errors', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  $('.scheme-name').value = '交易方案'; $('.scheme-save').click();
  const records = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'));
  assert.equal(records[0].settings.view, 'trading'); assert.equal(records[0].settings.trading.version, 1);
  $('.trading-template').value = 'macd'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.scheme-restore').click(); await waitFor(() => $('.scheme-status').textContent.startsWith('方案已恢复'));
  assert.equal($('.trading-name').value, '均线交叉'); assert.equal(window.document.body.dataset.workspaceView, 'trading');
  $('.trading-start').value = '2000-01-01'; $('.trading-start').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.includes('日期须在'));
  $('.trading-full-range').click();
  $('#trading-settings [data-side="entry"] .trading-remove-condition').click();
  $('.trading-run').click(); assert.match($('.trading-status').textContent, /买入至少1条/);
  assert.deepEqual(ui.errors, []);
});

test('strategy choices immediately run, default to ten percent, and save configurable volume profit and loss exits', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  assert.equal($('.trading-position').value, '10');
  assert.equal(window.document.querySelectorAll('.trading-template optgroup').length, 5);
  assert.equal(window.document.querySelectorAll('.trading-template option').length, 25);
  $('.trading-template').value = 'ema'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('.trading-run').disabled, true);
  await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  assert.match($('.trading-result-note').textContent, /EMA趋势/);
  $('.trading-volume-exits').open = true;
  $('#trading-settings .trading-risk-event[data-risk-side="takeEvents"][value="volumeBear"]').click();
  $('#trading-settings .trading-risk-event[data-risk-side="takeEvents"][value="volumeHigh"]').click();
  $('#trading-settings .trading-risk-event[data-risk-side="stopEvents"][value="volumeBull"]').click();
  $('.trading-volumePeriod').value = '5'; $('.trading-volumePeriod').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.trading-volumeRecordPeriod').value = '10'; $('.trading-volumeRecordPeriod').dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.match($('.trading-volume-note').textContent, /此前5根均量.*此前10根/);
  $('.trading-save').click();
  const saved = JSON.parse(window.localStorage.getItem('kline30.trading-system.v1'));
  assert.deepEqual(saved.draft.risk.takeEvents.types, ['volumeBear', 'volumeHigh']);
  assert.deepEqual(saved.draft.risk.stopEvents.types, ['volumeBull']); assert.equal(saved.draft.risk.eventRelation, 'any');
  $('.trading-template').value = 'mfi'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  $('.trading-saved').value = saved.selectedId; $('.trading-saved').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('.trading-run').disabled, true);
  await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  assert.match($('.trading-result-note').textContent, /EMA趋势/);
  assert.equal($('.trading-volumePeriod').value, '5'); assert.equal($('.trading-volumeRecordPeriod').value, '10');
  assert.equal($('#trading-settings .trading-risk-event[data-risk-side="takeEvents"][value="volumeBear"]').checked, true);
  assert.equal(window.document.activeElement?.closest('#trading-settings') !== null, false);
  assert.deepEqual(ui.errors, []);
});

test('rapid automatic strategy choices cancel old workers and publish only the most recent selected strategy', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.terminated = true; } };
  await waitFor(() => !$('.trading-run').disabled);
  for (const key of ['ema', 'dmi', 'obv']) { $('.trading-template').value = key; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true })); }
  assert.equal(workers.length, 3); assert.ok(workers[0].terminated && workers[1].terminated);
  workers[0].onmessage({ data: { id: workers[0].data.id, result: tradingEngine.runBacktest(workers[0].data.input) } });
  assert.equal($('.trading-result-data').hidden, true);
  workers[2].onmessage({ data: { id: workers[2].data.id, result: tradingEngine.runBacktest(workers[2].data.input) } });
  assert.match($('.trading-result-note').textContent, /OBV量价确认/);
  workers[1].onmessage({ data: { id: workers[1].data.id, result: tradingEngine.runBacktest(workers[1].data.input) } });
  assert.match($('.trading-result-note').textContent, /OBV量价确认/);
  assert.deepEqual(ui.errors, []);
});

test('strategy selection waits for the latest stock load and starts only the last choice', async t => {
  const loads = [], workers = [];
  const ui = setup(t, request => {
    if (/^\/api\/stocks\/\d{6}$/.test(request.route)) return new Promise(resolve => loads.push({ request, resolve }));
  }, undefined, tradingStorage()), { $, window } = ui;
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => loads.length === 1);
  for (const key of ['ema', 'obv']) { $('.trading-template').value = key; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true })); }
  assert.equal(workers.length, 0); assert.match($('.trading-status').textContent, /行情载入后自动回测/);
  $('#stock-list [data-key="000002"]').click();
  await waitFor(() => loads.length === 2);
  loads[1].resolve(tradingFixture(loads[1].request));
  await waitFor(() => workers.length === 1);
  assert.equal(workers[0].data.input.strategy.name, 'OBV量价确认');
  loads[0].resolve(tradingFixture(loads[0].request));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(workers.length, 1);
  workers[0].onmessage({ data: { id: workers[0].data.id, result: tradingEngine.runBacktest(workers[0].data.input) } });
  assert.match($('.trading-result-note').textContent, /股票乙.*OBV量价确认/);
  assert.deepEqual(ui.errors, []);
});

test('editing a selected strategy during loading cancels its automatic run', async t => {
  let load;
  const workers = [], ui = setup(t, request => {
    if (/^\/api\/stocks\/\d{6}$/.test(request.route)) return new Promise(resolve => { load = { request, resolve }; });
  }, undefined, tradingStorage()), { $, window } = ui;
  window.Worker = class { constructor() { workers.push(this); } postMessage() {} terminate() {} };
  await waitFor(() => load);
  $('.trading-template').value = 'ema'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.trading-position').value = '7'; $('.trading-position').dispatchEvent(new window.Event('input', { bubbles: true }));
  load.resolve(tradingFixture(load.request));
  await waitFor(() => !$('.trading-run').disabled);
  assert.equal(workers.length, 0); assert.equal($('.trading-position').value, '7');
  assert.match($('.trading-status').textContent, /点击运行回测/);
  assert.deepEqual(ui.errors, []);
});

test('strategy search shows separate training and validation, applies a candidate immediately and retains independent search preferences', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-search').disabled);
  assert.equal($('.trading-search-objective').value, 'balanced'); assert.equal($('.trading-search-minimum').value, '3');
  $('.trading-search-minimum').value = '1'; $('.trading-search-minimum').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.trading-position').value = '15'; $('.trading-position').dispatchEvent(new window.Event('input', { bubbles: true }));
  const prices = ui.requests.filter(row => /^\/api\/stocks\/\d{6}$/.test(row.route)).length;
  const chartBefore = window.localStorage.getItem('kline30.chart-indicators.v3');
  $('.trading-search').click(); assert.equal($('.trading-run').disabled, true);
  await waitFor(() => $('.trading-status').textContent.startsWith('搜索完成'));
  assert.equal($('.trading-search-results').hidden, false); assert.match($('.trading-search-note').textContent, /训练.*验证/);
  assert.match($('.trading-search-data').textContent, /验证不参与筛选或排名/);
  assert.ok(window.document.querySelectorAll('.trading-ranking tbody tr').length > 0);
  const name = $('.trading-ranking tbody strong').textContent.replace(/^\d+\. /, '');
  $('[data-trading-candidate]').click();
  await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  assert.equal($('.trading-name').value, name); assert.equal($('.trading-position').value, '15');
  assert.ok($('.trading-result-note').textContent.includes(name)); assert.ok($('.trading-ranking'));
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), chartBefore);
  assert.equal(ui.requests.filter(row => /^\/api\/stocks\/\d{6}$/.test(row.route)).length, prices);
  $('.trading-search-minimum').value = '2'; $('.trading-search-minimum').dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal($('.trading-ranking'), null); assert.match($('.trading-search-note').textContent, /重新寻找/);
  const stored = JSON.parse(window.localStorage.getItem('kline30.trading-system.v1'));
  assert.equal(stored.search.minimumTrades, 2);
  const reload = setup(t, tradingFixture, undefined, { ...tradingStorage(), 'kline30.trading-system.v1': JSON.stringify(stored) });
  await waitFor(() => !reload.$('.trading-search').disabled);
  assert.equal(reload.$('.trading-search-minimum').value, '2'); assert.equal(reload.$('.trading-position').value, '15');
  assert.deepEqual(ui.errors, []); assert.deepEqual(reload.errors, []);
});

test('search workers cancel on settings or stock changes and late rankings cannot overwrite the latest context', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.terminated = true; } };
  await waitFor(() => !$('.trading-search').disabled);
  $('.trading-search').click(); const first = workers[0]; assert.equal(first.data.mode, 'search');
  $('.trading-cancel').click(); assert.ok(first.terminated); assert.match($('.trading-status').textContent, /搜索已取消/);
  first.onmessage({ data: { id: first.data.id, optimization: tradingEngine.runSearch(first.data.input) } });
  assert.equal($('.trading-search-results').hidden, true);
  $('.trading-search').click(); const second = workers[1];
  $('.trading-search-objective').value = 'return'; $('.trading-search-objective').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.ok(second.terminated);
  $('.trading-search').click(); const third = workers[2];
  $('#stock-list [data-key="000002"]').click(); await waitFor(() => $('.stock-name')?.textContent.includes('股票乙'));
  assert.ok(third.terminated);
  third.onmessage({ data: { id: third.data.id, optimization: tradingEngine.runSearch(third.data.input) } });
  assert.equal($('.trading-search-results').hidden, true); assert.equal($('.trading-result-data').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('search reports invalid filters and empty rankings without silently applying a strategy', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-search').disabled);
  $('.trading-search-minimum').value = '0'; $('.trading-search-minimum').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.trading-search').click(); assert.match($('.trading-status').textContent, /最少平仓/);
  $('.trading-search-minimum').value = '1000'; $('.trading-search-minimum').dispatchEvent(new window.Event('input', { bubbles: true }));
  const before = $('.trading-name').value;
  $('.trading-search').click(); await waitFor(() => $('.trading-status').textContent.startsWith('搜索完成'));
  assert.match($('.trading-search-empty').textContent, /没有满足/);
  assert.equal($('[data-trading-candidate]'), null); assert.equal($('.trading-name').value, before);
  assert.equal($('.trading-result-data').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('one action runs all strategies over the full range, includes zero-trade rows and paginates saved strategies', async t => {
  const storage = tradingStorage(), saved = JSON.parse(storage['kline30.trading-system.v1']);
  saved.search = { ...tradingEngine.searchDefaults(), minimumTrades: 1000, maximumDrawdown: .001 };
  saved.records = Array.from({ length: 6 }, (_, i) => {
    const strategy = tradingEngine.template('ma'); strategy.name = '保存均线' + i; strategy.parameters.dailyParameters.ma.periods = [3 + i, 8 + i];
    return { id: 'saved-' + i, strategy };
  });
  storage['kline30.trading-system.v1'] = JSON.stringify(saved);
  const ui = setup(t, tradingFixture, undefined, storage), { $, window } = ui;
  await waitFor(() => !$('.trading-all').disabled);
  $('.trading-all').click(); assert.equal($('.trading-search').disabled, true);
  await waitFor(() => $('.trading-status').textContent.startsWith('批量回测完成'));
  assert.equal($('.trading-comparison').hidden, false);
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 31);
  assert.equal($('.trading-selected-count').textContent, '已选31项');
  assert.match($('.trading-status').textContent, /共31组/); assert.equal($('.trading-search-title').textContent, '所有策略回测');
  assert.match($('.trading-search-data').textContent, /零成交策略也显示/);
  assert.equal(window.document.querySelectorAll('.trading-ranking tbody tr').length, 25);
  assert.equal(window.document.querySelectorAll('.trading-ranking th').length, 6);
  $('[data-trading-ranking-page="1"]').click();
  assert.equal(window.document.querySelectorAll('.trading-ranking tbody tr').length, 6);
  assert.match($('.trading-ranking tbody strong').textContent, /^26\./);
  $('[data-trading-candidate]').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  assert.equal($('.trading-position').value, '10'); assert.equal($('.trading-search-minimum').value, '1000');
  assert.ok($('.trading-ranking')); assert.deepEqual(ui.errors, []);
});

test('backtest snapshots accumulate for comparison with stable colors, hidden curves, exports and instant trade details', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  $('.trading-add-comparison').click(); assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 1);
  $('.trading-add-comparison').click(); assert.match($('.trading-status').textContent, /已在对比中/);
  $('.trading-template').value = 'macd'; $('.trading-template').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  $('.trading-add-comparison').click();
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 2);
  assert.equal(window.document.querySelectorAll('.trading-comparison-table tbody tr').length, 2);
  assert.equal($('[data-comparison-benchmark-curve]'), null);
  $('[data-comparison-benchmark-toggle]').click(); assert.ok($('[data-comparison-benchmark-curve]'));
  $('[data-comparison-benchmark-toggle]').click(); assert.equal($('[data-comparison-benchmark-curve]'), null);
  const secondPath = window.document.querySelectorAll('[data-comparison-curve]')[1], secondColor = secondPath.getAttribute('stroke');
  $('.trading-comparison-toggle').click(); assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 1);
  assert.equal($('.trading-comparison-toggle').getAttribute('aria-pressed'), 'false');
  $('.trading-comparison-toggle').click(); assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 2);
  $('.trading-comparison-export').click(); assert.ok(ui.downloads.at(-1).startsWith('kline30-comparison-000001-'));
  const calls = ui.requests.length;
  $('[data-comparison-view]').click(); assert.match($('.trading-result-note').textContent, /均线交叉/);
  assert.equal($('.trading-name').value, '均线交叉'); assert.equal(ui.requests.length, calls);
  $('[data-comparison-remove]').click(); assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 1);
  assert.equal($('[data-comparison-curve]').getAttribute('stroke'), secondColor);
  $('.trading-start').value = dates[0]; $('.trading-start').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('.trading-comparison').hidden, true); assert.equal($('.trading-add-comparison').disabled, true);
  assert.deepEqual(ui.errors, []);
});

test('batch comparison selections survive pagination and select all strategies without limiting curves or mutating the editor', async t => {
  const storage = tradingStorage(), saved = JSON.parse(storage['kline30.trading-system.v1']);
  saved.records = Array.from({ length: 3 }, (_, i) => ({ id: 'saved-' + i, strategy: { ...tradingEngine.template('ma'), name: '保存策略' + i } }));
  storage['kline30.trading-system.v1'] = JSON.stringify(saved);
  const ui = setup(t, tradingFixture, undefined, storage), { $, window } = ui;
  await waitFor(() => !$('.trading-all').disabled);
  $('.trading-all').click(); await waitFor(() => $('.trading-status').textContent.startsWith('批量回测完成'));
  $('.trading-unselect').click();
  const first = $('[data-trading-compare]'); first.click(); assert.equal($('.trading-compare-selected').disabled, true);
  $('[data-trading-ranking-page="1"]').click(); $('[data-trading-compare]').click();
  assert.match($('.trading-selected-count').textContent, /已选2/); assert.equal($('.trading-compare-selected').disabled, false);
  $('[data-trading-ranking-page="-1"]').click(); assert.equal($('[data-trading-compare]').checked, true);
  const editorBefore = $('.trading-name').value, requests = ui.requests.length;
  $('.trading-compare-selected').click(); await waitFor(() => $('.trading-status').textContent.startsWith('对比完成'));
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 2);
  assert.equal($('.trading-name').value, editorBefore); assert.equal(ui.requests.length, requests);
  $('.trading-unselect').click();
  for (const input of [...window.document.querySelectorAll('[data-trading-compare]')].slice(0, 7)) input.click();
  assert.equal(window.document.querySelectorAll('[data-trading-compare]:checked').length, 7);
  assert.equal($('.trading-selected-count').textContent, '已选7项');
  $('.trading-select-all').click(); assert.equal($('.trading-selected-count').textContent, '已选28项');
  $('[data-trading-ranking-page="1"]').click();
  assert.equal(window.document.querySelectorAll('[data-trading-compare]:checked').length, 3);
  $('.trading-compare-selected').click(); await waitFor(() => $('.trading-status').textContent.startsWith('对比完成'));
  const paths = [...window.document.querySelectorAll('[data-comparison-curve]')], colors = paths.map(path => path.getAttribute('stroke'));
  assert.equal(paths.length, 28); assert.equal(window.document.querySelectorAll('.trading-comparison-table tbody tr').length, 28);
  assert.equal(new Set(colors).size, 28); assert.ok(colors.every(color => color && color !== 'undefined'));
  assert.equal($('.trading-name').value, editorBefore); assert.equal(ui.requests.length, requests);
  $('.trading-unselect').click(); assert.equal($('.trading-selected-count').textContent, '已选0项');
  assert.equal(window.document.querySelectorAll('[data-trading-compare]:checked').length, 0);
  $('.trading-select-leading').click(); assert.match($('.trading-selected-count').textContent, /已选3/);
  $('.trading-comparison-clear').click(); assert.equal($('.trading-comparison').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('comparison buy and sell points follow actual fills and partial-range curve positions, toggle independently and persist', async t => {
  const strategy = tradingEngine.template(); strategy.name = '成交对照<研究>';
  strategy.entry = { mode: 'all', conditions: [{ left: 'price:c', operator: 'gt', right: { value: 0 } }] };
  strategy.exit = { mode: 'all', conditions: [{ left: 'price:c', operator: 'gt', right: { value: 1000 } }] };
  strategy.risk.maxBars = 1;
  const ui = setup(t, tradingFixture, undefined, tradingStorage(strategy)), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-start').value = new Date(Date.UTC(Number(year), 0, 15)).toISOString().slice(0, 10);
  $('.trading-start').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.trading-run').click(); const worker = workers[0], replay = tradingEngine.runBacktest(worker.data.input);
  worker.onmessage({ data: { id: worker.data.id, result: replay } }); $('.trading-add-comparison').click();
  const pointCount = side => window.document.querySelectorAll(`[data-comparison-point="${side}"]`).length;
  assert.equal(pointCount('buy'), replay.trades.length);
  assert.equal(pointCount('sell'), replay.trades.filter(row => row.status === 'closed').length);
  assert.ok(replay.trades.some(row => row.status === 'open')); assert.ok(replay.signals.some(row => row.status === 'pending'));
  const path = $('[data-comparison-curve]'), vertices = path.getAttribute('d').match(/L[^L]+/g).map(value => value.slice(1).split(',').map(Number));
  for (const point of window.document.querySelectorAll('[data-comparison-point]')) {
    const side = point.dataset.comparisonPoint, trade = replay.trades.find(row => String(row.id) === point.dataset.comparisonTrade);
    const index = Number(point.dataset.comparisonIndex), offset = replay.curve.findIndex(row => row.index === index);
    assert.equal(index, trade[side + 'Index']); assert.notEqual(index, trade[side + 'SignalIndex']);
    assert.ok(Math.abs(Number(point.getAttribute('x')) - vertices[offset][0]) < .01);
    assert.ok(Math.abs(Number(point.getAttribute('y')) - vertices[offset][1]) < .01);
    assert.equal(point.firstChild.textContent, side === 'buy' ? 'B' : 'S');
    assert.equal(point.getAttribute('fill'), path.getAttribute('stroke'));
    assert.ok(point.querySelector('title').textContent.includes(trade[side + 'Date']));
    assert.match(point.querySelector('title').textContent, /成交对照<研究>.*成交价/);
  }
  const originalPath = path.getAttribute('d'), expectedSells = pointCount('sell'), calls = ui.requests.length;
  $('[data-comparison-points="buy"]').click(); assert.equal(pointCount('buy'), 0); assert.equal(pointCount('sell'), expectedSells);
  assert.equal($('[data-comparison-points="buy"]').getAttribute('aria-pressed'), 'false');
  assert.equal($('[data-comparison-curve]').getAttribute('d'), originalPath);
  $('[data-comparison-points="sell"]').click(); assert.equal(pointCount('sell'), 0);
  assert.equal(workers.length, 1); assert.equal(ui.requests.length, calls);
  const saved = JSON.parse(window.localStorage.getItem('kline30.trading-system.v1'));
  assert.deepEqual(saved.comparisonPoints, { buy: false, sell: false });
  $('[data-comparison-points="buy"]').click(); $('[data-comparison-points="sell"]').click();
  $('.trading-comparison-toggle').click(); assert.equal(pointCount('buy') + pointCount('sell'), 0);
  $('.trading-comparison-toggle').click(); assert.equal(pointCount('buy'), replay.trades.length);
  $('[data-comparison-points="buy"]').click(); $('[data-comparison-points="sell"]').click();
  const restored = setup(t, tradingFixture, undefined, { ...tradingStorage(strategy), 'kline30.trading-system.v1': window.localStorage.getItem('kline30.trading-system.v1') });
  await waitFor(() => !restored.$('.trading-run').disabled);
  restored.$('.trading-run').click(); await waitFor(() => restored.$('.trading-status').textContent.startsWith('回测完成'));
  restored.$('.trading-add-comparison').click();
  assert.equal(restored.$('[data-comparison-points="buy"]').getAttribute('aria-pressed'), 'false');
  assert.equal(restored.$('[data-comparison-points="sell"]').getAttribute('aria-pressed'), 'false');
  assert.equal(restored.window.document.querySelectorAll('[data-comparison-point]').length, 0);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('batch run immediately displays all comparisons and reuses completed results when the selection changes', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [], scrolled = [];
  window.HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this); };
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-all').disabled);
  const name = $('.trading-name').value, requests = ui.requests.length;
  $('.trading-all').click(); const worker = workers[0], batch = tradingEngine.runBatch(worker.data.input);
  worker.onmessage({ data: { id: worker.data.id, optimization: batch } });
  assert.equal($('.trading-comparison').hidden, false);
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, batch.rows.length);
  assert.equal($('.trading-selected-count').textContent, `已选${batch.rows.length}项`);
  assert.equal(scrolled.at(-1), $('.trading-comparison'));
  assert.match($('.trading-status').textContent, /已显示全部对比结果/);
  $('.trading-select-leading').click(); $('.trading-compare-selected').click();
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 3);
  assert.equal(workers.length, 1); assert.equal(ui.requests.length, requests); assert.equal($('.trading-name').value, name);
  assert.equal(scrolled.at(-1), $('.trading-comparison'));
  assert.deepEqual(ui.errors, []);
});

test('comparison zoom, wheel anchoring, drag, keyboard panning and reset preserve backtests and align visible trades', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-all').disabled);
  $('.trading-all').click(); const worker = workers[0], batch = tradingEngine.runBatch(worker.data.input), snapshot = JSON.stringify(batch);
  worker.onmessage({ data: { id: worker.data.id, optimization: batch } });
  const svg = $('.trading-comparison-curve'), fullPath = $('[data-comparison-curve]').getAttribute('d'), requests = ui.requests.length;
  const count = () => ($('[data-comparison-curve]').getAttribute('d').match(/L/g) || []).length;
  assert.equal(count(), 120); assert.equal($('[data-comparison-reset]').disabled, true);
  $('[data-comparison-zoom="in"]').click(); assert.equal(count(), 80); assert.match($('.trading-comparison-window').textContent, /80 \/ 120根/);
  svg.dispatchEvent(new window.MouseEvent('pointermove', { clientX: 900, clientY: 100, bubbles: true }));
  const dateBefore = $('.trading-comparison-reading').textContent;
  const wheel = new window.WheelEvent('wheel', { deltaY: -160, clientX: 900, clientY: 100, bubbles: true, cancelable: true });
  svg.dispatchEvent(wheel); assert.equal(wheel.defaultPrevented, true);
  await waitFor(() => count() < 80);
  assert.equal($('.trading-comparison-reading').textContent, dateBefore);
  const countBeforeDrag = count(), windowBeforeDrag = $('.trading-comparison-window').textContent;
  const pointer = (type, x) => { const event = new window.MouseEvent(type, { clientX: x, clientY: 100, button: 0, bubbles: true, cancelable: true }); Object.defineProperty(event, 'pointerId', { value: 7 }); svg.dispatchEvent(event); };
  pointer('pointerdown', 600); pointer('pointermove', 860);
  await waitFor(() => $('.trading-comparison-window').textContent !== windowBeforeDrag);
  assert.equal(count(), countBeforeDrag); assert.equal(svg.classList.contains('dragging'), true);
  pointer('pointerup', 860); assert.equal(svg.classList.contains('dragging'), false);
  svg.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
  const visible = batch.rows[0].result.curve.slice(-count());
  for (const point of window.document.querySelectorAll('[data-comparison-point]')) {
    const row = batch.rows.find(row => row.id === point.dataset.comparisonStrategy), index = Number(point.dataset.comparisonIndex);
    const offset = visible.findIndex(bar => bar.index === index); assert.ok(offset >= 0);
    const vertex = window.document.querySelector(`[data-comparison-curve="${row.id}"]`).getAttribute('d').match(/L[^L]+/g)[offset].slice(1).split(',').map(Number);
    assert.ok(Math.abs(Number(point.getAttribute('x')) - vertex[0]) < .01);
    assert.ok(Math.abs(Number(point.getAttribute('y')) - vertex[1]) < .01);
  }
  svg.dispatchEvent(new window.MouseEvent('pointermove', { clientX: 1000, clientY: 100, bubbles: true }));
  assert.equal($('.trading-comparison-cursor').getAttribute('visibility'), 'visible');
  svg.dispatchEvent(new window.MouseEvent('dblclick', { bubbles: true })); assert.equal(count(), 120);
  assert.equal($('[data-comparison-curve]').getAttribute('d'), fullPath);
  assert.equal(JSON.stringify(batch), snapshot); assert.equal(workers.length, 1); assert.equal(ui.requests.length, requests);
  assert.deepEqual(ui.errors, []);
});

test('comparison index lines reuse main-chart colors and thresholds and update or hide without changing strategy curves', async t => {
  const markerSettings = { enabled: true, automaticSources: false, boardIds: ['sh:000001', 'sz:399006', 'sh:000680'], thresholds: {
    up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: true, value: 5 }
  } };
  const ui = setup(t, req => tradingFixture(req) || referenceFixture(req), markerSettings, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-all').disabled && $('.marker-status').textContent.includes('触发日'));
  assert.equal($('#chart-reference-markers').hidden, false);
  $('.range-preset[data-days="120"]').click();
  $('.trading-all').click(); await waitFor(() => $('.trading-status').textContent.startsWith('批量回测完成'));
  const lines = () => [...window.document.querySelectorAll('[data-comparison-reference-date]')];
  assert.ok(lines().length >= 3);
  for (const line of lines()) {
    const main = $(`#app [data-reference-marker-date="${line.dataset.comparisonReferenceDate}"]`); assert.ok(main);
    assert.equal(line.querySelector('line').getAttribute('stroke'), main.getAttribute('stroke'));
    assert.equal(line.querySelector('title').textContent, main.querySelector('title').textContent);
  }
  const expected = lines().length, path = $('[data-comparison-curve]').getAttribute('d'), calls = ui.requests.length;
  $('[data-comparison-references]').click(); assert.equal(lines().length, 0);
  assert.equal(window.document.querySelectorAll('#app [data-reference-marker-date]').length, expected);
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.trading-system.v1')).comparisonReferences, false);
  $('[data-comparison-references]').click(); assert.equal(lines().length, expected); assert.equal(ui.requests.length, calls);
  $('.marker-enabled').checked = false; $('.marker-enabled').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(lines().length, 0); assert.equal($('[data-comparison-curve]').getAttribute('d'), path);
  assert.deepEqual(ui.errors, []);
});

test('weekly and monthly comparison lines aggregate daily index events into the same observed periods as the main chart', async t => {
  for (const period of ['week', 'month']) {
    const storage = tradingStorage(), prefs = JSON.parse(storage['kline30.page-preferences.v1']); prefs.period = period;
    storage['kline30.page-preferences.v1'] = JSON.stringify(prefs);
    const markerSettings = { enabled: true, automaticSources: false, boardIds: ['sh:000001', 'sz:399006', 'sh:000680'], thresholds: {
      up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: true, value: 5 }
    } };
    const ends = period === 'week' ? ['01-09', '01-16', '01-23'] : ['01-30'];
    const starts = period === 'week' ? ['01-05', '01-12', '01-19'] : ['01-05'];
    const ui = setup(t, req => {
      if (/^\/api\/stocks\/\d{6}$/.test(req.route)) return jsonResponse({ ...stocks.find(stock => stock.key === req.route.split('/')[3]),
        bars: ends.map((end, i) => [`${year}-${end}`, '15:00', 20 + i, 22 + i, 19 + i, 21 + i, 1000]),
        periodStarts: Object.fromEntries(ends.map((end, i) => [`${year}-${end}`, `${year}-${starts[i]}`])), meta: { period } });
      return referenceFixture(req);
    }, markerSettings, storage);
    await waitFor(() => !ui.$('.trading-all').disabled && ui.$('.marker-status').textContent.includes('触发日'));
    ui.$('.trading-all').click(); await waitFor(() => ui.$('.trading-status').textContent.startsWith('批量回测完成'));
    const lines = [...ui.window.document.querySelectorAll('[data-comparison-reference-date]')];
    assert.equal(lines.length, 1);
    for (const line of lines) {
      const main = ui.$(`#app [data-reference-marker-date="${line.dataset.comparisonReferenceDate}"]`); assert.ok(main);
      assert.equal(line.querySelector('line').getAttribute('stroke'), main.getAttribute('stroke'));
      assert.equal(line.querySelector('title').textContent, main.querySelector('title').textContent);
      assert.match(line.querySelector('title').textContent, /（01-0[67]）/);
    }
    assert.deepEqual(ui.errors, []);
  }
});

test('comparison and Kline date windows synchronize both ways, retain the viewport across batch choices and persist', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-all').disabled);
  $('.range-preset[data-days="20"]').click();
  await waitFor(() => $('.stock-view').getDateWindow().count === 20);
  $('.trading-all').click(); const worker = workers[0], batch = tradingEngine.runBatch(worker.data.input), snapshot = JSON.stringify(batch);
  worker.onmessage({ data: { id: worker.data.id, optimization: batch } });
  const synchronized = () => $('.stock-view').dataset.windowStart === $('.stock-view').getDateWindow().labelStart && $('.stock-view').dataset.windowEnd === $('.stock-view').getDateWindow().end
    && $('.stock-view').dataset.windowStart === $('.trading-comparison-curve').dataset.windowStart && $('.stock-view').dataset.windowEnd === $('.trading-comparison-curve').dataset.windowEnd;
  await waitFor(synchronized); assert.equal(($('[data-comparison-curve]').getAttribute('d').match(/L/g) || []).length, 20);
  $('.first-window').click(); await waitFor(synchronized);
  assert.equal($('.stock-view').getDateWindow().startIndex, 0);
  const slider = $('.date-slider'); slider.value = 17; slider.dispatchEvent(new window.Event('input', { bubbles: true }));
  await waitFor(synchronized); assert.equal($('.stock-view').getDateWindow().startIndex, 17);
  $('[data-comparison-zoom="in"]').click(); await waitFor(synchronized);
  assert.equal($('.stock-view').getDateWindow().count, 13);
  $('.trading-comparison-curve').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true }));
  await waitFor(synchronized); assert.equal($('.stock-view').getDateWindow().startIndex, 107);
  const datesBefore = $('.trading-comparison-window').textContent;
  $('.trading-select-leading').click(); $('.trading-compare-selected').click();
  assert.equal($('.trading-comparison-window').textContent, datesBefore);
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1')).windows.day === 13);
  const preferences = window.localStorage.getItem('kline30.page-preferences.v1');
  const restored = setup(t, tradingFixture, undefined, { ...tradingStorage(), 'kline30.page-preferences.v1': preferences });
  await waitFor(() => !restored.$('.trading-all').disabled);
  assert.equal(restored.$('.stock-view').getDateWindow().count, 13);
  assert.equal(restored.$('.stock-view').getDateWindow().end, $('.stock-view').getDateWindow().end);
  assert.equal(JSON.stringify(batch), snapshot); assert.equal(workers.length, 1); assert.deepEqual(ui.errors, []);
});

test('intraday comparison uses complete observed date groups without adding missing days or bars', async t => {
  const storage = tradingStorage(), prefs = JSON.parse(storage['kline30.page-preferences.v1']); prefs.period = '30'; prefs.windows = { '30': 5 };
  storage['kline30.page-preferences.v1'] = JSON.stringify(prefs);
  const rows = dates.flatMap((date, day) => day === 2 ? [] : times.flatMap((time, slot) => day === 5 && slot === 3 ? [] : [[date, time, 20, 21, 19, 20.5, 1000]]));
  const ui = setup(t, req => /^\/api\/stocks\/\d{6}$/.test(req.route) ? jsonResponse({ ...stocks[0], bars: rows, meta: { period: '30' } }) : undefined, undefined, storage), { $, window } = ui;
  await waitFor(() => !$('.trading-all').disabled);
  $('.trading-all').click(); await waitFor(() => $('.trading-status').textContent.startsWith('批量回测完成'));
  const count = () => ($('[data-comparison-curve]').getAttribute('d').match(/L/g) || []).length;
  assert.equal(count(), 39); assert.match($('.trading-comparison-window').textContent, /39 \/ 71根/);
  $('.first-window').click(); await waitFor(() => $('.trading-comparison-curve').dataset.windowStart === dates[0]);
  assert.equal(count(), 39); assert.equal($('.trading-comparison-curve').dataset.windowEnd, dates[5]);
  $('[data-comparison-zoom="in"]').click();
  await waitFor(() => $('.stock-view').dataset.windowStart === $('.trading-comparison-curve').dataset.windowStart);
  assert.equal($('.stock-view').getDateWindow().count, 3);
  const visible = rows.filter(row => row[0] >= $('.stock-view').getDateWindow().start && row[0] <= $('.stock-view').getDateWindow().end);
  assert.equal(count(), visible.length);
  $('.trading-comparison-curve').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  await waitFor(() => $('.stock-view').dataset.windowStart === dates[0]);
  assert.equal(count(), 24); assert.equal($('.trading-comparison-curve').dataset.windowEnd, dates[3]);
  assert.deepEqual(ui.errors, []);
});

test('a Kline window outside the backtest shows an honest empty view and partial overlap keeps fills on the actual dates', async t => {
  const strategy = tradingEngine.template(); strategy.entry = { mode: 'all', conditions: [{ left: 'price:c', operator: 'gt', right: { value: 0 } }] };
  strategy.risk.maxBars = 1;
  const storage = tradingStorage(strategy), prefs = JSON.parse(storage['kline30.page-preferences.v1']); prefs.windows = { day: 20 };
  storage['kline30.page-preferences.v1'] = JSON.stringify(prefs);
  const ui = setup(t, tradingFixture, undefined, storage), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-end').value = `${year}-01-14`; $('.trading-end').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.trading-run').click(); const worker = workers[0], replay = tradingEngine.runBacktest(worker.data.input), snapshot = JSON.stringify(replay);
  worker.onmessage({ data: { id: worker.data.id, result: replay } }); $('.trading-add-comparison').click();
  assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, 0);
  assert.match($('.trading-comparison-curve').textContent, /当前K线窗口不在回测区间内/);
  assert.equal($('[data-comparison-value]').textContent, '—');
  const calls = ui.requests.length;
  $('.first-window').click(); await waitFor(() => $('[data-comparison-curve]'));
  assert.equal(($('[data-comparison-curve]').getAttribute('d').match(/L/g) || []).length, 10);
  for (const point of window.document.querySelectorAll('[data-comparison-point]')) {
    const index = Number(point.dataset.comparisonIndex);
    assert.ok(Math.abs(Number(point.getAttribute('x')) - (66 + (index + 1) / 20 * (1200 - 78))) < .01);
  }
  $('.trading-comparison-curve').dispatchEvent(new window.MouseEvent('pointermove', { clientX: 1200, bubbles: true }));
  assert.match($('.trading-comparison-reading').textContent, /不在回测区间内/); assert.equal($('[data-comparison-value]').textContent, '—');
  $('.trading-comparison-curve').dispatchEvent(new window.MouseEvent('pointermove', { clientX: 290, bubbles: true }));
  assert.doesNotMatch($('.trading-comparison-reading').textContent, /不在回测区间内/); assert.notEqual($('[data-comparison-value]').textContent, '—');
  assert.equal(workers.length, 1); assert.equal(ui.requests.length, calls); assert.equal(JSON.stringify(replay), snapshot); assert.deepEqual(ui.errors, []);
});

test('individual backtests can accumulate more than six snapshots and retain all curves and colors after removal and addition', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui;
  await waitFor(() => !$('.trading-run').disabled);
  for (let i = 0; i < 9; i++) {
    $('.trading-name').value = '仓位研究' + i;
    $('.trading-position').value = String(10 + i * 5);
    $('.trading-position').dispatchEvent(new window.Event('input', { bubbles: true }));
    $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
    $('.trading-add-comparison').click();
    assert.equal(window.document.querySelectorAll('[data-comparison-curve]').length, i + 1);
  }
  assert.equal($('.trading-status').textContent, '已加入对比：9个策略。');
  const paths = [...window.document.querySelectorAll('[data-comparison-curve]')];
  const colors = new Map(paths.map(path => [path.dataset.comparisonCurve, path.getAttribute('stroke')]));
  assert.equal(new Set(colors.values()).size, 9);
  assert.ok([...colors.values()].every(color => color && color !== 'undefined'));
  $('[data-comparison-remove]').click();
  $('.trading-name').value = '追加仓位研究'; $('.trading-position').value = '60';
  $('.trading-position').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  $('.trading-add-comparison').click();
  const remaining = [...window.document.querySelectorAll('[data-comparison-curve]')];
  assert.equal(remaining.length, 9); assert.equal(new Set(remaining.map(path => path.getAttribute('stroke'))).size, 9);
  for (const path of remaining.slice(0, -1)) assert.equal(path.getAttribute('stroke'), colors.get(path.dataset.comparisonCurve));
  assert.equal(window.document.querySelectorAll('.trading-comparison-table tbody tr').length, 9);
  $('.trading-comparison-export').click(); assert.ok(ui.downloads.at(-1).startsWith('kline30-comparison-000001-'));
  assert.deepEqual(ui.errors, []);
});

test('pending comparison cancels when its selection or stock changes and late results cannot repopulate the comparison', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() { this.terminated = true; } };
  await waitFor(() => !$('.trading-all').disabled);
  $('.trading-search-minimum').value = '1'; $('.trading-search-depth').value = 'quick';
  $('.trading-search').click(); const search = workers[0];
  search.onmessage({ data: { id: search.data.id, optimization: tradingEngine.runSearch(search.data.input) } });
  $('.trading-select-leading').click(); $('.trading-compare-selected').click(); const old = workers[1];
  assert.equal(old.data.mode, 'compare');
  $('[data-trading-compare]:checked').click(); assert.ok(old.terminated);
  old.onmessage({ data: { id: old.data.id, comparison: tradingEngine.runComparison(old.data.input) } });
  assert.equal($('.trading-comparison').hidden, true);
  $('.trading-compare-selected').click(); const pending = workers[2];
  $('#stock-list [data-key="000002"]').click(); await waitFor(() => $('.stock-name')?.textContent.includes('股票乙'));
  assert.ok(pending.terminated);
  pending.onmessage({ data: { id: pending.data.id, comparison: tradingEngine.runComparison(pending.data.input) } });
  assert.equal($('.trading-comparison').hidden, true); assert.deepEqual(ui.errors, []);
});

function rangeReturnFixture(req) {
  if (req.route === '/api/stocks/000001' && new URL(req.url, 'http://localhost').searchParams.get('period') === 'day') {
    const rows = Array.from({ length: 45 }, (_, i) => {
      const date = new Date(Date.UTC(Number(year), 0, 5 + i)).toISOString().slice(0, 10), c = 20 + Math.sin(i / 4) * 3 + i * .05;
      return [date, '15:00', c, c + .1, c - .1, c, 100];
    });
    const previousCloses = Object.fromEntries(rows.map((row, i) => [row[0], {
      date: i ? rows[i - 1][0] : `${year}-01-02`, close: i ? rows[i - 1][5] : 20 }]));
    return jsonResponse({ ...stocks[0], bars: rows, previousCloses, meta: { period: 'day', historyDays: 480 } });
  }
  return allTimeframesFixture(req);
}

test('range return subchart overlays equal-width signed columns with short periods in front, warmup and stable offscreen history', async t => {
  const ui = setup(t, rangeReturnFixture), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => $('.zoom-size')?.textContent === '45 / 45 天');
  const reads = ui.requests.length;
  $('.sub-indicator-button[data-sub-mode="rangeReturn"]').click();
  await waitFor(() => $('[data-sub-histogram-series="rangeReturn20"]'));
  assert.equal($('.sub-indicator-select').value, 'rangeReturn');
  assert.equal($('.sub-indicator-button[data-sub-mode="rangeReturn"]').getAttribute('aria-pressed'), 'true');
  assert.match($('.sub-indicator-legend').textContent, /当日涨跌.*5日涨幅.*9日涨幅.*20日涨幅.*30日涨幅.*%.*涨空心.*跌实心/);
  assert.match($('.sub-legend-title').textContent, /5\/9\/20\/30.*%/);
  assert.match($('[data-sub-indicator="rangeReturn"]').textContent, /%/);
  assert.equal(window.document.querySelectorAll('[data-sub-series]').length, 0);
  const axis = Number($('[data-sub-reference="0"]').getAttribute('y1'));
  assert.ok([...window.document.querySelectorAll('.axis-text')].some(node => node.textContent === '0.00' && Number(node.getAttribute('y')) === axis + 3));
  const daily = [...window.document.querySelectorAll('[data-sub-histogram-series="dailyReturn"]')];
  const bounds = node => {
    const stroke = Number(node.getAttribute('stroke-width'));
    const left = Number(node.getAttribute('x')) - stroke / 2, top = Number(node.getAttribute('y')) - stroke / 2;
    return { left, top, width: Number(node.getAttribute('width')) + stroke, bottom: top + Number(node.getAttribute('height')) + stroke };
  };
  assert.equal(daily.length, 45);
  assert.equal(daily[0].dataset.subReturnValue, '0');
  assert.equal(daily[0].getAttribute('stroke'), '#ff4d4f');
  assert.equal(daily[0].getAttribute('height'), '1');
  assert.equal(daily[0].getAttribute('fill'), '#ff4d4f');
  assert.equal(bounds(daily[0]).width, Number(daily[0].dataset.subColumnWidth));
  assert.ok(daily.some(node => Number(node.dataset.subReturnValue) > 0 && node.getAttribute('stroke') === '#ff4d4f'));
  assert.ok(daily.some(node => Number(node.dataset.subReturnValue) < 0 && node.getAttribute('stroke') === '#ff4d4f'));
  for (const n of [5, 9, 20, 30]) {
    const columns = [...window.document.querySelectorAll(`[data-sub-histogram-series="rangeReturn${n}"]`)];
    assert.equal(columns.length, 45 - n);
    assert.equal(columns[0].dataset.subHistogramIndex, String(n));
    assert.ok(columns.every(node => Math.abs((Number(node.dataset.subReturnValue) > 0 ? bounds(node).bottom : bounds(node).top) - axis) < 1e-8));
    assert.ok(columns.some(node => Number(node.dataset.subReturnValue) > 0 && bounds(node).top < axis));
    assert.ok(columns.some(node => Number(node.dataset.subReturnValue) < 0 && bounds(node).bottom > axis));
    for (const node of columns) {
      const up = Number(node.dataset.subReturnValue) > 0;
      assert.equal(node.getAttribute('fill'), up ? 'none' : node.getAttribute('stroke'));
      assert.equal(Number(node.getAttribute('stroke-width')) > 0, up);
    }
  }
  for (const node of daily) assert.equal(node.getAttribute('fill'), Number(node.dataset.subReturnValue) > 0 ? 'none' : node.getAttribute('stroke'));
  const row = [5, 9, 20].map(n => $(`[data-sub-histogram-series="rangeReturn${n}"][data-sub-histogram-index="21"]`));
  const today = $('[data-sub-histogram-series="dailyReturn"][data-sub-histogram-index="21"]');
  assert.equal(bounds(today).left, bounds(row[0]).left);
  assert.equal(bounds(today).width, bounds(row[0]).width);
  assert.deepEqual(row.map(node => node.getAttribute('stroke')), ['#f5f5f5', '#ffd000', '#da48d6']);
  assert.ok(bounds(row[2]).width > 8);
  assert.equal(bounds(row[0]).left, bounds(row[1]).left);
  assert.equal(bounds(row[1]).left, bounds(row[2]).left);
  assert.equal(bounds(row[0]).width, bounds(row[1]).width);
  assert.equal(bounds(row[1]).width, bounds(row[2]).width);
  assert.equal(row[2].compareDocumentPosition(row[1]) & window.Node.DOCUMENT_POSITION_FOLLOWING, window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(row[1].compareDocumentPosition(row[0]) & window.Node.DOCUMENT_POSITION_FOLLOWING, window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(row[0].compareDocumentPosition(today) & window.Node.DOCUMENT_POSITION_FOLLOWING, window.Node.DOCUMENT_POSITION_FOLLOWING);
  $('[data-bar-index="21"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.tooltip').textContent, /5日涨幅 [-+−]?[\d.]+%.*9日涨幅 [-+−]?[\d.]+%.*20日涨幅 [-+−]?[\d.]+%/);
  assert.match($('.tooltip').textContent, /当日涨跌 [-+−]?[\d.]+%/);
  const last = $('[data-sub-histogram-series="rangeReturn20"][data-sub-histogram-index="44"]');
  const value = last.dataset.subReturnValue;
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.zoom-size').textContent === '5 / 45 天');
  assert.equal($('[data-sub-histogram-series="rangeReturn20"][data-sub-histogram-index="44"]'), last);
  assert.equal(last.dataset.subReturnValue, value);
  assert.equal(window.document.querySelectorAll('[data-sub-histogram-series]').length, 25);
  // Retained SVG nodes must be ordered again when the selected periods change.
  $('.indicator-return-periods').value = '2,5,9,30'; $('.indicator-apply').click();
  await waitFor(() => $('[data-sub-histogram-series="rangeReturn2"]'));
  const layers = [...window.document.querySelectorAll('[data-sub-histogram-series][data-sub-histogram-index="44"]')];
  assert.deepEqual(layers.map(node => node.dataset.subReturnPeriod), ['30', '9', '5', '2', 'day']);
  assert.equal(new Set(layers.map(node => bounds(node).left)).size, 1);
  assert.equal(new Set(layers.map(node => node.dataset.subColumnWidth)).size, 1);
  assert.equal(new Set(layers.map(node => bounds(node).width)).size, 1);
  $('.sub-indicator-button[data-sub-mode="volume"]').click();
  await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'volume');
  assert.equal(window.document.querySelectorAll('[data-sub-histogram-series]').length, 0);
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(ui.errors, []);
});

test('daily return columns show before lookbacks warm up, scale correctly and leave absent yesterday closes empty', async t => {
  const preferences = {
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', adjustment: 'none', period: 'day' }),
    'kline30.chart-indicators.v3': JSON.stringify({ ...indicators.defaults(), subIndicator: 'rangeReturn' })
  };
  const fixture = baseline => req => req.route === '/api/stocks/000001' ? jsonResponse({ ...stocks[0],
    bars: [[dates[0], '15:00', 11, 13, 10, 12, 100]], previousCloses: baseline ? { [dates[0]]: { date: `${year}-01-02`, close: baseline } } : {},
    meta: { period: 'day' } }) : undefined;
  const ui = setup(t, fixture(10), null, preferences), { $, window } = ui;
  await waitFor(() => $('[data-sub-histogram-series="dailyReturn"]'));
  const daily = $('[data-sub-histogram-series="dailyReturn"]');
  assert.ok(Math.abs(Number(daily.dataset.subReturnValue) - 20) < 1e-8);
  assert.equal(daily.getAttribute('stroke'), '#ff4d4f');
  assert.equal(window.document.querySelectorAll('[data-sub-histogram-series]').length, 1);
  assert.equal(daily.getAttribute('fill'), 'none');
  assert.ok(Number(daily.getAttribute('height')) > 0);
  assert.ok(Number(daily.getAttribute('y')) < Number($('[data-sub-reference="0"]').getAttribute('y1')));
  assert.equal($('[data-sub-empty]'), null);
  assert.ok([...window.document.querySelectorAll('.axis-text')].some(node => node.textContent === '20.00'));
  $('[data-bar-index="0"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.tooltip').textContent, /当日涨跌 \+20.00%.*5日涨幅 —.*9日涨幅 —.*20日涨幅 —/);
  const missing = setup(t, fixture(null), null, preferences);
  await waitFor(() => missing.$('[data-sub-empty="rangeReturn"]'));
  assert.equal(missing.window.document.querySelectorAll('[data-sub-histogram-series]').length, 0);
  assert.match(missing.$('[data-sub-empty]').textContent, /昨收缺失/);
  missing.$('[data-bar-index="0"]').dispatchEvent(new missing.window.MouseEvent('click', { bubbles: true }));
  assert.match(missing.$('.tooltip').textContent, /当日涨跌 —（昨收缺失）/);
  assert.deepEqual(ui.errors, []); assert.deepEqual(missing.errors, []);
});

test('range return periods and choice persist through timeframe overrides, schemes and refresh', async t => {
  const ui = setup(t, rangeReturnFixture), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const choose = value => { $('.sub-indicator-select').value = value; $('.sub-indicator-select').dispatchEvent(new window.Event('change', { bubbles: true })); };
  const switchPeriod = async period => {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === period && $('#app').getAttribute('aria-busy') === 'false');
  };
  choose('rangeReturn');
  await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'rangeReturn');
  assert.equal($('.indicator-return-periods').value, '40,72,160,240');
  assert.match($('.sub-indicator-legend').textContent, /40根涨幅.*72根涨幅.*160根涨幅/);
  $('.parameter-edit').click();
  $('.indicator-return-periods').value = '3,6,12,24'; $('.indicator-apply').click();
  await waitFor(() => $('[data-sub-histogram-series="rangeReturn12"]'));
  const current = () => JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  assert.deepEqual(current().periodOverrides['30'].rangeReturn.periods, [3, 6, 12, 24]);
  await switchPeriod('day');
  assert.equal($('.indicator-return-periods').value, '5,9,20,30');
  await switchPeriod('week');
  assert.equal($('.indicator-return-periods').value, '1,2,4,6');
  assert.match($('.sub-indicator-legend').textContent, /1周涨幅.*2周涨幅.*4周涨幅/);
  await switchPeriod('month');
  assert.equal($('.indicator-return-periods').value, '1,1,1,2');
  assert.equal(new Set([...window.document.querySelectorAll('[data-sub-histogram-series]')].map(node => node.dataset.subHistogramSeries)).size, 2);
  assert.match($('.sub-indicator-legend').textContent, /1月涨幅/);
  await switchPeriod('30');
  assert.equal($('.indicator-return-periods').value, '3,6,12,24');
  $('.scheme-name').value = '区间涨幅'; $('.scheme-save').click();
  choose('macd'); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复') && $('[data-sub-indicator]').dataset.subIndicator === 'rangeReturn');
  const restored = setup(t, rangeReturnFixture, null, savedPreferences(ui));
  await waitFor(() => restored.$('[data-sub-histogram-series="rangeReturn12"]'));
  assert.equal(restored.$('.sub-indicator-select').value, 'rangeReturn');
  assert.equal(restored.$('.indicator-return-periods').value, '3,6,12,24');
  assert.deepEqual(JSON.parse(restored.window.localStorage.getItem('kline30.chart-indicators.v3')).dailyParameters.rangeReturn.periods, [5, 9, 20, 30]);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

function chipResponse(req, rows = [ `${year}-01-02`, ...dates ].map((date, i) => ({ date,
  cost5: 8 + i * .1, cost50: 10 + i * .1, cost95: 12 + i * .1, average: 10.5 + i * .1 }))) {
  const query = new URL(req.url, 'http://localhost').searchParams;
  const source = query.get('source') || 'local';
  return jsonResponse({ key: req.route.split('/')[3], rows, meta: { source: source === 'local' ? '通达信本地成交量分布估算' : 'Tushare cyq_perf',
    sourceMode: source, estimated: source === 'local', lookback: Number(query.get('lookback')), adjust: query.get('adjust'),
    anchorDate: query.get('anchorDate'), dataEnd: rows.at(-1)?.date, fetchedAt: new Date().toISOString(), cache: false } });
}

test('local cost source and window apply immediately and persist through reload', async t => {
  const intercept = req => req.route.endsWith('/chip-costs') ? Promise.resolve(chipResponse(req)) : undefined;
  const ui = setup(t, intercept), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  assert.equal($('.chip-source').value, 'local');
  assert.equal($('.chip-lookback').value, '120');
  $('.cost-overlay-toggle[data-overlay="chipCost"]').click();
  await waitFor(() => $('.chip-cost-status').textContent.includes('本地估算'));
  assert.match(ui.requests.filter(req => req.route.endsWith('/chip-costs')).at(-1).url, /source=local&lookback=120/);
  $('.chip-lookback').value = '240'; $('.chip-lookback').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.chip-cost-status').textContent.includes('240交易日'));
  $('.chip-source').value = 'tushare'; $('.chip-source').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.chip-cost-status').textContent.includes('Tushare'));
  assert.equal($('.chip-lookback-label').hidden, true);
  $('.chip-source').value = 'local'; $('.chip-source').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.chip-cost-status').textContent.includes('240交易日'));
  assert.equal($('.chip-lookback-label').hidden, false);
  const saved = window.localStorage.getItem('kline30.chart-indicators.v3');
  const restored = setup(t, intercept, undefined, { 'kline30.chart-indicators.v3': saved });
  await waitFor(() => restored.$('.chip-cost-status').textContent.includes('240交易日'));
  assert.equal(restored.$('.chip-source').value, 'local');
  assert.equal(restored.$('.chip-lookback').value, '240');
  assert.match(restored.$('.indicator-legend').textContent, /筹码估算/);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('flat period controls support click and keyboard selection and retain focus', async t => {
  const ui = setup(t, allTimeframesFixture), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  assert.equal(window.document.querySelectorAll('.chart-period-button').length, 8);
  assert.equal($('.chart-period-options select'), null);
  const selected = () => $('.chart-period-button[aria-pressed="true"]');
  assert.equal(selected().dataset.period, '30');
  selected().focus();
  selected().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  await waitFor(() => selected()?.dataset.period === '60' && window.document.activeElement === selected());
  selected().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
  await waitFor(() => selected()?.dataset.period === 'month' && window.document.activeElement === selected());
  assert.equal(window.document.querySelectorAll('.chart-period-button[tabindex="0"]').length, 1);
  assert.deepEqual(ui.errors, []);
});

test('daily charts load 480 cross-year days and preserve a chosen older window', async t => {
  const days = Array.from({ length: 500 }, (_, i) => new Date(Date.UTC(Number(year), 0, 14 - i)).toISOString().slice(0, 10)).reverse();
  const intercept = req => {
    if (req.route === '/api/stocks/000001' && new URL(req.url, 'http://localhost').searchParams.get('period') === 'day')
      return jsonResponse({ ...stocks[0], bars: days.map((date, i) => [date, '15:00', 10, 11, 9, 10.5 + i / 1000, 100]), meta: { period: 'day', historyDays: 480 } });
    if (req.route === '/api/stocks/000001/daily-returns' && req.url.includes('historyDays=480'))
      return jsonResponse({ ...stocks[0], rows: days.slice(-480).map(date => ({ date, returnPct: 1, baselineDate: date })), meta: {} });
  };
  const ui = setup(t, intercept), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => $('.zoom-size')?.textContent === '480 / 480 天' && $('.daily-content').hidden === false);
  assert.match($('.window-range').textContent, new RegExp(days.at(-480)));
  assert.equal($('.range-preset[data-days="480"]').textContent, '全部480日');
  assert.equal(window.document.querySelectorAll('[data-bar-index]').length, 480);
  assert.match($('.daily-metrics').textContent, /480/);
  $('.range-preset[data-days="60"]').click();
  await waitFor(() => $('.zoom-size').textContent === '60 / 480 天');
  $('.first-window').click();
  await waitFor(() => $('.window-range').textContent.includes(days.at(-480)));
  $('.scheme-name').value = '跨年日线'; $('.scheme-save').click();
  const saved = Object.fromEntries(Array.from({ length: window.localStorage.length }, (_, i) => {
    const key = window.localStorage.key(i); return [key, window.localStorage.getItem(key)];
  }));
  $('.reset-zoom').click();
  await waitFor(() => $('.zoom-size').textContent === '480 / 480 天');
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复') && $('.zoom-size').textContent === '60 / 480 天');
  assert.match($('.window-range').textContent, new RegExp(days.at(-480)));
  const restored = setup(t, intercept, undefined, saved);
  await waitFor(() => restored.$('.zoom-size')?.textContent === '60 / 480 天');
  assert.match(restored.$('.window-range').textContent, new RegExp(days.at(-480)));
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('cost overlays load on demand, coexist with trend indicators and persist parameters and line visibility', async t => {
  const ui = setup(t, req => req.route.endsWith('/chip-costs') ? Promise.resolve(chipResponse(req)) : undefined), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  assert.equal(ui.requests.filter(req => req.route.endsWith('/chip-costs')).length, 0);
  $('.main-indicator-button[data-main-mode="sma"]').click();
  $('.cost-overlay-toggle[data-overlay="chipCost"]').click();
  $('.cost-overlay-toggle[data-overlay="vwma"]').click();
  await waitFor(() => $('[data-main-indicator="chipCostcost50"]')?.getAttribute('d').startsWith('M'));
  assert.ok($('[data-main-indicator="sma40"]'));
  assert.ok($('[data-main-indicator="vwma480"]'));
  assert.equal($('[data-main-indicator="chipCostcost5"]').getAttribute('stroke-dasharray'), '5,4');
  assert.notEqual($('[data-main-indicator="chipCostcost50"]').getAttribute('stroke'), $('[data-main-indicator="chipCostaverage"]').getAttribute('stroke'));
  const chipReads = () => ui.requests.filter(req => req.route.endsWith('/chip-costs')).length;
  assert.equal(chipReads(), 1);
  $('.main-indicator-button[data-main-mode="regression"]').click();
  await waitFor(() => $('[data-main-indicator="regression2"]'));
  assert.ok($('.cost-overlay-toggle[data-overlay="chipCost"]').checked);
  assert.ok($('[data-main-indicator="vwma40"]'));
  $('.indicator-vwma-periods').value = '3,8'; $('.indicator-apply').click();
  $('.chip-line-toggle[data-chip-line="cost95"]').click();
  await waitFor(() => $('[data-main-indicator="vwma3"]') && !$('[data-main-indicator="chipCostcost95"]'));
  const saved = JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  assert.deepEqual(saved.periodOverrides['30'].vwma.periods, [3, 8]);
  assert.deepEqual(saved.chipLines, ['cost5', 'cost50', 'average']);
  $('.indicator-vwma-periods').value = '0'; $('.indicator-apply').click();
  assert.match($('.indicator-status').textContent, /VWMA周期/);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).periodOverrides['30'].vwma.periods, [3, 8]);
  $('[data-bar-index="0"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.tooltip').textContent, new RegExp(`筹码日期 ${year}-01-02`));
  assert.match($('.tooltip').textContent, /筹码估算50%成本 10\.00/);
  $('.scheme-name').value = '成本组合'; $('.scheme-save').click();
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-code')?.textContent === '000002.SZ' && $('.chip-cost-status').textContent.includes('截至'));
  $('#adjustment').value = 'hfq'; $('#adjustment').dispatchEvent(new window.Event('change'));
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chip-cost-status').textContent.includes('截至'));
  const beforeRestore = ui.requests.length;
  $('.indicator-reset').click(); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复') && $('[data-main-indicator="vwma3"]'));
  assert.equal(ui.requests.slice(beforeRestore).some(req => req.route === '/api/stocks/000002/chip-costs'), false);
  assert.equal($('.indicator-vwma-periods').value, '3,8');
  assert.equal($('.chip-line-toggle[data-chip-line="cost95"]').checked, false);
  const restored = setup(t, req => req.route.endsWith('/chip-costs') ? Promise.resolve(chipResponse(req)) : undefined, undefined,
    { 'kline30.chart-indicators.v3': JSON.stringify(saved) });
  await waitFor(() => restored.$('[data-main-indicator="chipCostcost50"]')?.getAttribute('d').startsWith('M'));
  assert.equal(restored.$('.indicator-vwma-periods').value, '3,8');
  assert.equal(restored.$('.chip-line-toggle[data-chip-line="cost95"]').checked, false);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('chip failures leave prices, VWMA and price data status usable and retry only chip data', async t => {
  let fail = true;
  const ui = setup(t, req => req.route.endsWith('/chip-costs') ? Promise.resolve(fail
    ? new Response(JSON.stringify({ error: '没有筹码接口权限' }), { status: 422 }) : chipResponse(req)) : undefined), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  const priceReads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  $('.cost-overlay-toggle[data-overlay="vwma"]').click();
  $('.cost-overlay-toggle[data-overlay="chipCost"]').click();
  await waitFor(() => $('.chip-cost-status').textContent.includes('权限') && $('[data-main-indicator="vwma40"]'));
  assert.equal($('#app').getAttribute('aria-busy'), 'false');
  assert.ok($('[data-candle-body-index]'));
  assert.match($('#data-status').textContent, /分钟行情截至.*已加载/);
  fail = false; $('.chip-cost-retry').click();
  await waitFor(() => $('.chip-cost-status').textContent.includes('截至') && $('[data-main-indicator="chipCostcost50"]')?.getAttribute('d').startsWith('M'));
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, priceReads);
  assert.match(ui.requests.filter(req => req.route.endsWith('/chip-costs')).at(-1).url, /refresh=1/);
  assert.deepEqual(ui.errors, []);
});

test('chip loading is independent of prices and a late stock response cannot change the current chart', async t => {
  let release, pending;
  const ui = setup(t, req => {
    if (!req.route.endsWith('/chip-costs')) return;
    if (req.route.includes('000001')) {
      pending = req;
      return new Promise(resolve => { release = () => resolve(chipResponse(req)); });
    }
    return Promise.resolve(chipResponse(req, [ `${year}-01-02`, ...dates ].map(date => ({ date, cost5: 18, cost50: 20, cost95: 22, average: 21 }))));
  }), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  $('.cost-overlay-toggle[data-overlay="chipCost"]').click();
  await waitFor(() => release);
  assert.equal($('#app').getAttribute('aria-busy'), 'false');
  $('.cost-overlay-toggle[data-overlay="vwma"]').click();
  await waitFor(() => $('[data-main-indicator="vwma40"]'));
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-code')?.textContent === '000002.SZ' && $('[data-main-indicator="chipCostcost50"]')?.getAttribute('d').startsWith('M'));
  assert.equal(pending.signal.aborted, true);
  release(); await new Promise(resolve => setTimeout(resolve, 25));
  $('[data-bar-index="0"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.tooltip').textContent, /筹码估算50%成本 20\.00/);
  assert.equal($('.stock-code').textContent, '000002.SZ');
  assert.deepEqual(ui.errors, []);
});

test('all eight chart periods align chips to prior minute days or the daily period endpoint', async t => {
  const ui = setup(t, req => {
    if (req.route.endsWith('/chip-costs')) return Promise.resolve(chipResponse(req));
    if (req.route !== '/api/stocks/000001') return;
    const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
    const slots = ['day', 'week', 'month'].includes(period) ? ['15:00'] : [570, 780].flatMap(start =>
      Array.from({ length: 120 / Number(period) }, (_, i) => start + (i + 1) * Number(period)).map(end => `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`));
    return Promise.resolve(jsonResponse({ ...stocks[0], meta: { period }, bars: dates.flatMap(date => slots.map(time => [date, time, 10, 11, 9, 10.5, 100])),
      previousCloses: Object.fromEntries(dates.map((date, i) => [date, { date: dates[i - 1] || `${year}-01-02`, close: 10 }])) }));
  }), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  $('.cost-overlay-toggle[data-overlay="chipCost"]').click();
  for (const period of ['30', '5', '15', '60', '120', 'day', 'week', 'month']) {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === period && $('[data-main-indicator="chipCostcost50"]')?.getAttribute('d').startsWith('M'));
    const hit = $('[data-bar-index]');
    hit.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const dayIndex = dates.indexOf(hit.dataset.date);
    const expected = ['day', 'week', 'month'].includes(period) ? hit.dataset.date : dates[dayIndex - 1] || `${year}-01-02`;
    assert.match($('.tooltip').textContent, new RegExp(`筹码日期 ${expected}`));
    for (const path of window.document.querySelectorAll('[data-main-indicator]')) assert.doesNotMatch(path.getAttribute('d'), /NaN|Infinity/);
  }
  assert.equal(ui.requests.filter(req => req.route.endsWith('/chip-costs')).length, 1);
  assert.deepEqual(ui.errors, []);
});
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

function savedPreferences(ui) {
  ui.window.dispatchEvent(new ui.window.Event('pagehide'));
  return Object.fromEntries(Array.from({ length: ui.window.localStorage.length }, (_, i) => {
    const key = ui.window.localStorage.key(i);
    return [key, ui.window.localStorage.getItem(key)];
  }));
}

test('reload restores applied chart parameters, both regression lines, filters, zoom and empty slot choices', async t => {
  const fixture = req => {
    if (req.route === '/api/groups') return jsonResponse({ groups: { industry: [{ id: 'industry:test', name: '测试行业', codes: ['000001', '000002'] }], concept: [], board: [], style: [] }, watchlist: [], meta: {} });
    if (/^\/api\/stocks\/\d{6}$/.test(req.route)) {
      const stock = stocks.find(stock => stock.key === req.route.split('/')[3]);
      const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
      const slots = period === '60' ? ['10:30', '11:30', '14:00', '15:00'] : times;
      return jsonResponse({ ...stock, bars: dates.flatMap((date, day) => slots.map((time, i) => [date, time, 10 + day, 11 + day, 9 + day, 10.5 + day + i * .1, 100])), meta: { period } });
    }
    return referenceFixture(req);
  };
  const ui = setup(t, fixture), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && !$('#stock-group').disabled);
  const change = (selector, value, type = 'change') => {
    const control = $(selector);
    if (control.type === 'checkbox') control.checked = value; else control.value = value;
    control.dispatchEvent(new window.Event(type, { bubbles: true }));
  };
  $('.hide-all').click(); await waitFor(() => $('.slot-toggle').getAttribute('aria-pressed') === 'false');
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  change('#adjustment', 'none'); await waitFor(() => ui.requests.some(req => req.route === '/api/stocks/000002' && req.url.includes('adjust=none')) && $('#app').getAttribute('aria-busy') === 'false');
   $(`.chart-period-button[data-period="${'60'}"]`).click(); await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === '60');
  $('.slot-toggle').click(); await waitFor(() => $('.slot-toggle').getAttribute('aria-pressed') === 'false');
  $('.range-preset[data-days="5"]').click(); await waitFor(() => $('.zoom-size').textContent === '5 / 10 天');
  $('.first-window').click(); await waitFor(() => $('.window-range').textContent.includes(dates[0]));
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
  await waitFor(() => $('.window-range').textContent.includes(dates[1]));
  $('.analysis-tab[data-analysis="gaps"]').click();
  change('.main-indicator-select', 'regression');
  change('.indicator-regression-period', '7', 'input'); change('.indicator-regression-period-2', '11', 'input');
  $('.indicator-apply').click(); await waitFor(() => $('[data-main-indicator="regression2"]'));
  change('.sub-indicator-select', 'rsi'); $('.candle-color-button[data-color-mode="previousHigh"]').click();
  change('.record-period[data-record-period="120"]', true); change('.record-period[data-record-period="240"]', true);
  change('.daily-threshold-up', '2.2', 'input'); change('.daily-threshold-down', '3.3', 'input');
  change('.marker-threshold-up', '6.25', 'input');
  $('[data-category="industry"]').click(); await waitFor(() => $('#stock-group option[value="industry:test"]'));
  change('#stock-group', 'industry:test'); change('#group-search', '测试', 'input');
  $('[data-market="sz"]').click(); change('#stock-search', 'gpy', 'input');
  $('#toggle-left-sidebar').click(); change('#shortcuts-enabled', false);
  const persisted = savedPreferences(ui);
  const reloaded = setup(t, fixture, null, persisted), q = reloaded.$;
  await waitFor(() => q('#app').getAttribute('aria-busy') === 'false' && !q('#stock-group').disabled && q('.chart-svg'));
  assert.equal(q('.stock-name h2').textContent, '股票乙'); assert.equal(q('#adjustment').value, 'none');
  assert.equal(q('.chart-period-button[aria-pressed="true"]').dataset.period, '60'); assert.equal(q('.slot-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(q('.zoom-size').textContent, '5 / 10 天'); assert.match(q('.window-range').textContent, new RegExp(dates[1]));
  assert.equal(q('.analysis-tab[aria-selected="true"]').dataset.analysis, 'gaps');
  assert.equal(q('.main-indicator-select').value, 'regression');
  assert.equal(q('.indicator-regression-period').value, '7'); assert.equal(q('.indicator-regression-period-2').value, '11');
  assert.equal(q('[data-main-indicator="regression"]').getAttribute('stroke'), '#f5f5f5');
  assert.equal(q('[data-main-indicator="regression2"]').getAttribute('stroke'), '#ffd000');
  assert.equal(q('.sub-indicator-select').value, 'rsi'); assert.equal(q('[data-color-mode="previousHigh"]').getAttribute('aria-pressed'), 'true');
  assert.equal(q('.record-period[data-record-period="120"]').checked, true); assert.equal(q('.record-period[data-record-period="240"]').checked, true);
  assert.equal(q('.daily-threshold-up').value, '2.2'); assert.equal(q('.daily-threshold-down').value, '3.3'); assert.equal(q('.marker-threshold-up').value, '6.25');
  assert.equal(q('[data-category="industry"]').getAttribute('aria-pressed'), 'true'); assert.equal(q('#stock-group').value, 'industry:test');
  assert.equal(q('[data-market="sz"]').getAttribute('aria-pressed'), 'true'); assert.equal(q('#stock-search').value, 'gpy'); assert.equal(q('#group-search').value, '测试');
  assert.equal(q('#stock-navigation').hidden, true); assert.equal(q('#shortcuts-enabled').checked, true);
  assert.equal(reloaded.requests.some(req => req.route.startsWith('/api/market-stats/jobs')), false);
  q(`.chart-period-button[data-period="${'30'}"]`).click();
  await waitFor(() => q('.chart-period-button[aria-pressed="true"]')?.dataset.period === '30');
  assert.ok([...reloaded.window.document.querySelectorAll('.slot-toggle')].every(button => button.getAttribute('aria-pressed') === 'false'));
  assert.deepEqual(ui.errors, []); assert.deepEqual(reloaded.errors, []);
});

test('reload restores statistics filters and date drafts without applying drafts or starting a hidden market scan', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  $('[data-view="statistics"]').click(); await waitFor(() => $('#stats-summary').children.length === 8);
  const change = (selector, value, type = 'change') => { $(selector).value = value; $(selector).dispatchEvent(new window.Event(type, { bubbles: true })); };
  change('#stats-scope', 'list'); change('#stats-days', 'custom');
  change('#stats-start', dates[2], 'input'); change('#stats-end', dates[8], 'input'); $('#stats-apply').click();
  change('#stats-slot', '14:00'); change('#stats-ranking-mode', 'period');
  change('#stats-minimum', '8', 'input'); change('#stats-search', 'gpy', 'input');
  await waitFor(() => $('#stats-ranking-head [data-stats-sort="periodReturn"]'));
  $('#stats-ranking-head [data-stats-sort="periodReturn"]').click();
  change('.search-horizon', '3'); change('.search-validation', 'none'); change('.search-minimum', '2', 'input');
  change('#stats-threshold-up', '4.75', 'input'); change('#stats-board-search', '上证', 'input');
  change('#compare-a-start', dates[0], 'input'); change('#compare-a-end', dates[3], 'input');
  change('#compare-b-start', dates[4], 'input'); change('#compare-b-end', dates[7], 'input');
  // Editing another valid date does not change the last applied query.
  change('#stats-start', dates[3], 'input');
  $('[data-view="chart"]').click();
  const reloaded = setup(t, undefined, null, savedPreferences(ui)), q = reloaded.$;
  await waitFor(() => q('.chart-svg') && q('#stats-search').value === 'gpy');
  assert.equal(reloaded.requests.some(req => req.route.startsWith('/api/market-stats/jobs')), false);
  assert.equal(q('#stats-scope').value, 'list'); assert.equal(q('#stats-days').value, 'custom');
  assert.equal(q('#stats-start').value, dates[3]); assert.equal(q('#stats-end').value, dates[8]);
  assert.equal(q('#stats-start').disabled, false); assert.equal(q('#stats-minimum').value, '8');
  assert.equal(q('#stats-slot').value, '14:00'); assert.equal(q('#stats-ranking-mode').value, 'period');
  assert.equal(q('#stats-slot').disabled, true); assert.equal(q('#stats-minimum').disabled, true);
  assert.equal(q('.search-horizon').value, '3'); assert.equal(q('.search-validation').value, 'none'); assert.equal(q('.search-minimum').value, '2');
  assert.equal(q('#stats-threshold-up').value, '4.75'); assert.equal(q('#stats-board-search').value, '上证');
  assert.equal(q('#compare-a-start').value, dates[0]); assert.equal(q('#compare-b-end').value, dates[7]);
  q('[data-view="statistics"]').click();
  await waitFor(() => reloaded.requests.some(req => req.route === '/api/market-stats/query'));
  const query = reloaded.requests.find(req => req.route === '/api/market-stats/query').body;
  assert.equal(query.start, dates[2]); assert.equal(query.end, dates[8]); assert.equal(query.slot, '14:00');
  assert.equal(query.search, 'gpy'); assert.equal(query.minSamples, 8); assert.deepEqual(query.codes, ['000001', '000002']);
  await waitFor(() => reloaded.requests.some(req => req.route === '/api/period-stats/query' && req.body.sort === 'periodReturn'));
  assert.equal(reloaded.requests.find(req => req.route === '/api/period-stats/query' && req.body.sort === 'periodReturn').body.order, 'asc');
  assert.deepEqual(ui.errors, []); assert.deepEqual(reloaded.errors, []);
});

test('saved segment configuration retains an explicit all-disabled choice without scanning from the chart view', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  $('[data-view="statistics"]').click(); await waitFor(() => $('#stats-summary').children.length === 8);
  $('#stats-segment-mode').checked = true; $('#stats-segment-mode').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('[data-board-id="sh:000001"]'));
  $('[data-board-id="sh:000001"]').click();
  for (const key of ['up', 'down', 'amplitude']) {
    $('#stats-trigger-' + key).checked = false;
    $('#stats-trigger-' + key).dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  $('[data-view="chart"]').click();
  const reloaded = setup(t, undefined, null, savedPreferences(ui)), q = reloaded.$;
  await waitFor(() => q('.chart-svg') && q('#stats-segment-mode').checked);
  for (const key of ['up', 'down', 'amplitude']) {
    assert.equal(q('#stats-trigger-' + key).checked, false);
    assert.equal(q('#stats-threshold-' + key).disabled, true);
  }
  assert.equal(reloaded.requests.some(req => req.route.startsWith('/api/market-stats/jobs')), false);
  q('[data-view="statistics"]').click();
  await waitFor(() => q('[data-board-id="sh:000001"]'));
  assert.equal(q('[data-board-id="sh:000001"]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(ui.errors, []); assert.deepEqual(reloaded.errors, []);
});

test('invalid and prior-year saved preferences retain usable settings without reviving old date positions', async t => {
  const ui = setup(t, undefined, null, { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year: String(Number(year) - 1), stock: '999999',
    adjustment: 'none', period: 'unknown', view: 'invalid', shortcutsEnabled: false,
    timeSelections: { '30': [], '60': ['invalid'] }, windows: { '30': 5, '60': -1 },
    positions: [['000001:none:30', { anchorStart: `${Number(year) - 1}-01-01`, analysis: 'gaps' }], null],
    filters: { category: 'all', market: 'invalid', search: '', groups: { industry: 'removed' } } }) });
  await waitFor(() => ui.$('#app').getAttribute('aria-busy') === 'false' && ui.$('.chart-svg'));
  assert.equal(ui.$('.stock-name h2').textContent, '股票甲'); assert.equal(ui.$('#adjustment').value, 'none');
  assert.equal(ui.$('.chart-period-button[aria-pressed="true"]').dataset.period, '30'); assert.equal(ui.$('.zoom-size').textContent, '5 / 10 天');
  assert.match(ui.$('.window-range').textContent, new RegExp(dates.at(-1)));
  assert.equal(ui.$('.analysis-tab[aria-selected="true"]').dataset.analysis, 'daily');
  assert.equal(ui.$('.slot-toggle').getAttribute('aria-pressed'), 'false'); assert.equal(ui.$('#shortcuts-enabled').checked, true);
  const broken = setup(t, undefined, null, { 'kline30.page-preferences.v1': '{bad json', 'kline30.market-preferences.v1': '{bad json' });
  await waitFor(() => broken.$('.chart-svg')); assert.equal(broken.$('#adjustment').value, 'qfq');
  assert.equal(broken.$('.slot-toggle').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(ui.errors, []); assert.deepEqual(broken.errors, []);
});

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

test('exchange filters include major indices in search and bulk selection while excluding industry baskets', async t => {
  const ui = setup(t, referenceFixture), { $, window } = ui;
  await waitFor(() => $('.marker-status').textContent.includes('个触发日'));
  const selectCategory = category => {
    $('.marker-index-category').value = category;
    $('.marker-index-category').dispatchEvent(new window.Event('change'));
  };
  const ids = () => [...window.document.querySelectorAll('.marker-index-list [data-marker-board]')].map(input => input.dataset.markerBoard);
  selectCategory('沪市指数');
  assert.deepEqual(ids(), ['sh:000680', 'sh:000001', 'sh:000300']);
  $('.marker-index-clear-all').click(); $('.marker-index-all').click();
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).boardIds, ids());
  $('.marker-index-search').value = '沪深300'; $('.marker-index-search').dispatchEvent(new window.Event('input'));
  assert.deepEqual(ids(), ['sh:000300']);
  $('.marker-index-search').value = ''; $('.marker-index-search').dispatchEvent(new window.Event('input'));
  selectCategory('深市指数'); assert.deepEqual(ids(), ['sz:399006', 'sz:399001']);
  selectCategory('北证指数'); assert.deepEqual(ids(), ['bj:899050']);
  $('.marker-index-clear-all').click(); $('.marker-index-all').click();
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).boardIds, ['bj:899050']);
  $('.marker-index-clear').click();
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).boardIds, []);
  assert.deepEqual(ui.errors, []);
});

test('switching from manual to default sources persists stock mode even when index IDs stay identical', async t => {
  const preferences = { enabled: true, sourceMode: 'manual', boardIds: ['sh:000001'], thresholds: {
    up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: false, value: 5 }
  } };
  const ui = setup(t, req => {
    if (req.route === '/api/stocks') return Promise.resolve(jsonResponse({ stocks: [stocks[0], { ...stocks[1], exchange: 'sh' }], meta: {} }));
    return referenceFixture(req);
  }, preferences);
  const { $, window } = ui;
  await waitFor(() => $('.stock-name h2')?.textContent === '股票甲' && $('.marker-status').textContent.includes('个触发日'));
  const reads = ui.requests.filter(req => req.route === '/api/board-indices/markers').length;
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  const saved = JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  assert.equal(saved.sourceMode, 'stock');
  assert.deepEqual(saved.boardIds, ['sh:000001']);
  assert.equal(ui.requests.filter(req => req.route === '/api/board-indices/markers').length, reads);
  const reopened = setup(t, referenceFixture, saved);
  await waitFor(() => reopened.$('.marker-source-summary').textContent.includes('默认来源：深证成指'));
  assert.deepEqual(JSON.parse(reopened.window.localStorage.getItem('kline30.chart-reference-markers.v1')).boardIds, ['sz:399001']);
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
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
  assert.equal($('#layout-controls-home').hidden, true);
  assert.equal($('#toggle-left-sidebar').closest('header').className, 'stock-heading');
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

test('keyboard candle cursor follows the mouse, skips hidden slots, scrolls dates and preserves input shortcuts', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  const press = (key, options = {}, target = window.document) => {
    const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event;
  };
  const label = () => $('.chart-date-cursor-label').textContent;
  const hover = (date, time) => $(`[data-date="${date}"][data-time="${time}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  hover(dates[0], '10:00');
  $('[data-bar-index="0"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.equal($('[data-bar-index="0"]').getAttribute('display'), 'inline');
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(press('ArrowRight').defaultPrevented, true);
  assert.equal(label(), dates[0] + ' 10:30');
  assert.match($('.tooltip').textContent, /10:30/);
  window.document.querySelectorAll('.slot-toggle')[1].click();
  await waitFor(() => $('[data-bar-index="1"]').getAttribute('display') === 'none');
  hover(dates[0], '10:00'); press('ArrowRight');
  assert.equal(label(), dates[0] + ' 11:00');
  assert.equal(press('ArrowRight', {}, $('#stock-search')).defaultPrevented, false);
  assert.equal(label(), dates[0] + ' 11:00');
  press('ArrowRight', { altKey: true }); press('ArrowRight', { isComposing: true });
  assert.equal(label(), dates[0] + ' 11:00');
  $('#shortcuts-enabled').checked = false; press('ArrowRight');
  assert.equal(label(), dates[0] + ' 11:00'); $('#shortcuts-enabled').checked = true;
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  hover(dates.at(-1), '10:00'); press('ArrowLeft');
  assert.equal(label(), dates.at(-2) + ' 15:00');
  assert.match($('.window-range').textContent, new RegExp(dates.at(-2)));
  press('ArrowRight'); assert.equal(label(), dates.at(-1) + ' 10:00');
  press('ArrowRight', { repeat: true }); assert.equal(label(), dates.at(-1) + ' 11:00');
  $('.candle-color-button[data-color-mode="firstHigh"]').click();
  await waitFor(() => $('.tooltip').textContent.includes('配色基准：首根最高'));
  assert.equal(label(), dates.at(-1) + ' 11:00');
  $('.chart-svg').dispatchEvent(new window.MouseEvent('mouseleave'));
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'inline');
  press('Escape'); assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  assert.equal($('.tooltip').style.display, 'none');
  press('ArrowLeft', { shiftKey: true });
  await waitFor(() => $('.window-range').textContent.includes(dates.at(-2)));
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  press('ArrowRight', { shiftKey: true });
  await waitFor(() => $('.window-range').textContent.includes(dates.at(-1)));
  hover(dates.at(-1), '15:00'); press('ArrowRight');
  assert.equal(label(), dates.at(-1) + ' 15:00');
  $('.tooltip-close').click();
  assert.equal($('.tooltip').style.display, 'none');
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  press('ArrowRight'); assert.equal($('.chart-date-cursor').getAttribute('display'), 'inline');
  $('.hide-all').click(); await waitFor(() => $('[data-bar-index="79"]').getAttribute('display') === 'none');
  press('ArrowLeft'); assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('Ctrl and Command arrows move ten visible candles, scroll the window, repeat and clamp at history boundaries', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  const press = (key, options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true, ...options });
    $('.chart-scroll').dispatchEvent(event); return event.defaultPrevented;
  };
  const label = () => $('.chart-date-cursor-label').textContent;
  const pin = index => $(`[data-bar-index="${index}"]`).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const expected = index => dates[Math.floor(index / 8)] + ' ' + times[index % 8];
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  pin(72); $('.tooltip').scrollTop = 80;
  assert.equal(press('ArrowLeft'), true);
  assert.equal(label(), expected(62));
  assert.match($('.window-range').textContent, new RegExp(dates[7]));
  assert.equal($('.zoom-size').textContent, '1 / 10 天');
  assert.equal($('.tooltip').scrollTop, 0);
  assert.equal(press('ArrowRight', { ctrlKey: false, metaKey: true }), true);
  assert.equal(label(), expected(72));
  $('.range-preset[data-days="10"]').click();
  await waitFor(() => $('.zoom-size').textContent === '10 / 10 天');
  window.document.querySelectorAll('.slot-toggle')[1].click();
  await waitFor(() => $('[data-bar-index="1"]').getAttribute('display') === 'none');
  const visible = Array.from({ length: 80 }, (_, i) => i).filter(i => i % 8 !== 1);
  pin(0);
  press('ArrowRight'); assert.equal(label(), expected(visible[10]));
  press('ArrowRight', { repeat: true }); assert.equal(label(), expected(visible[20]));
  press('ArrowLeft'); assert.equal(label(), expected(visible[10]));
  press('ArrowLeft'); assert.equal(label(), expected(0));
  press('ArrowLeft'); assert.equal(label(), expected(0));
  pin(78); press('ArrowRight'); assert.equal(label(), expected(79));
  press('ArrowRight', { repeat: true }); assert.equal(label(), expected(79));
  $('.hide-all').click(); press('ArrowLeft');
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.match($('.chart-help').textContent, /快移10根/);
  assert.match($('.chart-scroll').getAttribute('aria-keyshortcuts'), /Control\+ArrowLeft.*Meta\+ArrowRight/);
  assert.deepEqual(ui.errors, []);
});

test('fast candle navigation uses observed bars and preserves editors, other modifiers, disabled keys, dialogs and loading', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? jsonResponse({ ...stocks[0],
    bars: [[dates[0], '10:00', 10, 11, 9, 10.5, 100], [dates[0], '11:00', 11, 12, 10, 11.5, 100],
      [dates[1], '13:30', 12, 13, 11, 12.5, 100], [dates[1], '15:00', 13, 14, 12, 13.5, 100]], meta: {} }) : undefined);
  const { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  const press = (key = 'ArrowRight', target = $('.chart-scroll'), options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const label = () => $('.chart-date-cursor-label').textContent;
  assert.equal(press(), true); assert.equal(label(), dates[1] + ' 15:00');
  assert.equal(press('Process', $('.chart-scroll'), { code: 'ArrowLeft', keyCode: 229, isComposing: true }), true);
  assert.equal(label(), dates[0] + ' 10:00');
  $('.main-indicator-button[data-main-mode="sma"]').click();
  const text = window.document.createElement('div'); text.setAttribute('contenteditable', 'true'); $('#app').append(text);
  for (const target of [$('#stock-search'), $('.main-indicator-select'), $('.indicator-periods'), $('.date-slider'), $('.analysis-tab'), text]) {
    assert.equal(press('ArrowRight', target), false);
    assert.equal(label(), dates[0] + ' 10:00');
  }
  for (const options of [{ altKey: true }, { shiftKey: true, altKey: true }, { metaKey: true }]) assert.equal(press('ArrowRight', $('.chart-scroll'), options), false);
  assert.equal(press('ArrowUp'), false);
  $('#shortcuts-enabled').checked = false; assert.equal(press(), false); $('#shortcuts-enabled').checked = true;
  $('#show-shortcuts').click(); assert.equal(press(), false); $('#close-shortcuts').click();
  $('#app').setAttribute('aria-busy', 'true'); assert.equal(press(), false); $('#app').setAttribute('aria-busy', 'false');
  assert.equal(label(), dates[0] + ' 10:00');
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  $('#toggle-right-sidebar').click(); assert.equal(press(), false); $('#sidebar-backdrop').click();
  $('[data-view="statistics"]').click(); assert.equal(press('ArrowRight', window.document), false);
  assert.deepEqual(ui.errors, []);
});

test('extended cursor shortcuts move fifty visible candles and locate loaded history edges without changing zoom', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  const press = (key, options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true, ...options });
    $('.chart-scroll').dispatchEvent(event); return event.defaultPrevented;
  };
  const index = () => Number($(`[data-date="${$('.chart-date-cursor').dataset.cursorDate}"][data-time="${$('.chart-date-cursor').dataset.cursorTime}"]`).dataset.barIndex);
  const pin = i => $(`[data-bar-index="${i}"]`).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  pin(72); $('.tooltip').scrollTop = 60;
  assert.equal(press('ArrowLeft', { shiftKey: true }), true); assert.equal(index(), 22);
  assert.match($('.window-range').textContent, new RegExp(dates[2]));
  assert.equal($('.tooltip').scrollTop, 0);
  press('ArrowRight', { ctrlKey: false, metaKey: true, shiftKey: true }); assert.equal(index(), 72);
  press('ArrowRight', { shiftKey: true, repeat: true }); assert.equal(index(), 79);
  press('End'); assert.equal(index(), 79);
  press('Home'); assert.equal(index(), 0);
  assert.equal($('.zoom-size').textContent, '1 / 10 天');
  window.document.querySelectorAll('.slot-toggle')[0].click();
  window.document.querySelectorAll('.slot-toggle')[7].click();
  press('Home'); assert.equal(index(), 1);
  const visible = Array.from({ length: 80 }, (_, i) => i).filter(i => i % 8 !== 0 && i % 8 !== 7);
  press('ArrowRight', { shiftKey: true }); assert.equal(index(), visible[50]);
  press('End', { ctrlKey: false, metaKey: true }); assert.equal(index(), 78);
  press('Home', { ctrlKey: false, metaKey: true }); assert.equal(index(), 1);
  press('End', { ctrlKey: false });
  await waitFor(() => $('.window-range').textContent.includes(dates.at(-1)));
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  press('Home', { ctrlKey: false });
  await waitFor(() => $('.window-range').textContent.includes(dates[0]));
  press('Home'); assert.equal(index(), 1);
  $('.hide-all').click(); press('End');
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.match($('#shortcut-help').textContent, /快速移动50根/);
  assert.match($('.chart-scroll').getAttribute('aria-keyshortcuts'), /Control\+Home/);
  assert.deepEqual(ui.errors, []);
});

test('date cursor shortcuts compare matching observed slots, skip missing dates and preserve pinned scroll behavior', async t => {
  const rows = [[dates[0], '10:00'], [dates[0], '11:00'], [dates[1], '10:00'],
    [dates[3], '10:00'], [dates[3], '11:00'], [dates[6], '10:00'], [dates[6], '11:00']];
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? jsonResponse({ ...stocks[0],
    bars: rows.map(([date, time]) => [date, time, 10, 11, 9, 10.5, 100]), meta: {} }) : undefined);
  const { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  const press = (key, options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
    $('.chart-scroll').dispatchEvent(event); return event.defaultPrevented;
  };
  const label = () => $('.chart-date-cursor-label').textContent;
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  window.document.querySelectorAll('.slot-toggle')[0].click();
  assert.equal(press(']'), true); assert.equal(label(), dates[0] + ' 11:00');
  $('.tooltip').scrollTop = 90;
  press(']'); assert.equal(label(), dates[3] + ' 11:00');
  assert.equal($('.tooltip').scrollTop, 0);
  press(']', { repeat: true }); assert.equal(label(), dates[6] + ' 11:00');
  $('.tooltip').scrollTop = 90;
  press(']'); assert.equal(label(), dates[6] + ' 11:00'); assert.equal($('.tooltip').scrollTop, 90);
  press('Process', { code: 'BracketLeft', keyCode: 229, isComposing: true });
  assert.equal(label(), dates[3] + ' 11:00'); assert.equal($('.tooltip').scrollTop, 0);
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 4 天');
  press('['); assert.equal(label(), dates[6] + ' 11:00');
  press('['); assert.equal(label(), dates[3] + ' 11:00');
  press('['); assert.equal(label(), dates[0] + ' 11:00');
  press('['); assert.equal(label(), dates[0] + ' 11:00');
  press(']'); assert.equal(label(), dates[3] + ' 11:00');
  assert.match($('.window-range').textContent, new RegExp(dates[3]));
  assert.equal($('.zoom-size').textContent, '1 / 4 天');
  press('End'); await waitFor(() => $('.window-range').textContent.includes(dates[6]));
  press('['); assert.equal(label(), dates[6] + ' 11:00');
  press('['); assert.equal(label(), dates[3] + ' 11:00');
  $('.hide-all').click(); press(']'); assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('date cursor shortcuts use the current candle period for minute, daily, weekly and monthly charts', async t => {
  const ui = setup(t, allTimeframesFixture), { $, window } = ui;
  const press = (key, options = {}) => $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month']) {
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-period-button[aria-pressed="true"]')?.dataset.period === period);
    press('Home', { ctrlKey: true });
    const time = $('.chart-date-cursor').dataset.cursorTime;
    assert.equal($('.chart-date-cursor').dataset.cursorDate, dates[0]);
    press(']'); assert.equal($('.chart-date-cursor').dataset.cursorDate, dates[1]);
    assert.equal($('.chart-date-cursor').dataset.cursorTime, time);
    press('['); assert.equal($('.chart-date-cursor').dataset.cursorDate, dates[0]);
    press('End', { ctrlKey: true }); assert.equal($('.chart-date-cursor').dataset.cursorDate, dates.at(-1));
    press(']'); assert.equal($('.chart-date-cursor').dataset.cursorDate, dates.at(-1));
  }
  assert.deepEqual(ui.errors, []);
});

test('indicator and analysis shortcuts open hidden settings, retain drafts, switch common subcharts and wrap analysis panels', async t => {
  const ui = setup(t, undefined, undefined, currentBarDefaults()), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  const press = (key, target = $('.chart-scroll'), options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const settings = () => JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  $('.main-indicator-button[data-main-mode="sma"]').click();
  const before = settings();
  press('s'); assert.equal($('#chart-tools').hidden, true);
  assert.equal(press('e'), true); assert.equal($('#chart-tools').hidden, false);
  assert.equal($('.indicator-advanced').open, true);
  assert.equal(window.document.activeElement, $('.indicator-periods'));
  $('.indicator-periods').value = '4,8,16'; $('.indicator-periods').dispatchEvent(new window.Event('input', { bubbles: true }));
  press('Escape', $('.indicator-periods'));
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  press('e'); assert.equal($('.indicator-periods').value, '4,8,16');
  assert.deepEqual(settings(), before);
  press('Escape', $('.indicator-periods'));
  press('b'); await waitFor(() => $('[data-sub-indicator="rangeReturn"]'));
  assert.deepEqual(settings().overlays, before.overlays);
  assert.deepEqual(settings().periodOverrides, before.periodOverrides);
  press('b', $('.chart-scroll'), { shiftKey: true }); await waitFor(() => $('[data-sub-indicator="volume"]'));
  press('b', $('.chart-scroll'), { repeat: true }); assert.equal(settings().subIndicator, 'volume');
  const active = () => $('.analysis-tab[aria-selected="true"]').dataset.analysis;
  const panel = () => $('.analysis-panel:not([hidden])').dataset.analysis;
  press('p'); assert.equal(active(), 'gaps'); assert.equal(panel(), 'gaps');
  press('p'); assert.equal(active(), 'slots'); assert.equal(panel(), 'slots');
  press('p'); assert.equal(active(), 'daily'); assert.equal(panel(), 'daily');
  press('p', $('.chart-scroll'), { shiftKey: true }); assert.equal(active(), 'slots');
  press('p', $('.chart-scroll'), { repeat: true }); assert.equal(active(), 'slots');
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  press('e'); assert.equal($('#chart-tools').getAttribute('aria-modal'), 'true');
  assert.equal(window.document.activeElement, $('.indicator-periods')); assert.equal($('.indicator-periods').value, '4,8,16');
  press('Escape', $('.indicator-periods')); assert.equal($('#chart-tools').hidden, true);
  assert.deepEqual(settings().periodOverrides, before.periodOverrides);
  $('.main-indicator-button[data-main-mode="none"]').click();
  press('e'); assert.equal(window.document.activeElement, $('[data-parameter-group="volume"]'));
  press('Escape', $('[data-parameter-group="volume"]'));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(ui.errors, []);
});

test('new shortcuts preserve text selection and native controls and pause in dialogs, loading and disabled keyboard mode', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  $('.main-indicator-button[data-main-mode="sma"]').click();
  const press = (key, options = {}, target = $('.chart-scroll')) => {
    const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const combinations = [['ArrowRight', { ctrlKey: true, shiftKey: true }], ['Home', { ctrlKey: true }], ['End', { metaKey: true }]];
  for (const target of [$('#stock-search'), $('.main-indicator-select'), $('.indicator-periods'), $('.date-slider'), $('.analysis-tab')]) {
    for (const [key, options] of combinations) assert.equal(press(key, options, target), false);
  }
  for (const target of [$('#stock-search'), $('.indicator-periods'), $('.sub-indicator-select')]) {
    for (const key of ['e', 'b', 'p', '[', ']']) assert.equal(press(key, {}, target), false);
  }
  const commands = [...combinations, ...['e', 'b', 'p', '[', ']'].map(key => [key, {}])];
  const paused = () => { for (const [key, options] of commands) assert.equal(press(key, options), false); };
  $('#shortcuts-enabled').checked = false; paused(); $('#shortcuts-enabled').checked = true;
  $('#show-shortcuts').click(); paused(); $('#close-shortcuts').click();
  $('#app').setAttribute('aria-busy', 'true'); paused(); $('#app').setAttribute('aria-busy', 'false');
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  $('#toggle-right-sidebar').click(); paused(); $('#sidebar-backdrop').click();
  assert.equal(press('Home', { ctrlKey: true, shiftKey: true }), false);
  assert.equal(press('p', { ctrlKey: true }), false);
  assert.equal(press('e', { altKey: true }), false);
  assert.equal($('.indicator-advanced').open, false);
  assert.equal($('.sub-indicator-select').value, 'volume');
  assert.equal($('.analysis-tab[aria-selected="true"]').dataset.analysis, 'daily');
  assert.deepEqual(ui.errors, []);
});

test('pinned candle cursor ignores hover and remains interactive until closed or explicitly relocated', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  const cursor = $('.chart-date-cursor'), tip = $('.tooltip');
  const hit = index => $(`[data-bar-index="${index}"]`);
  const move = (index, x) => hit(index).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: 100 }));
  move(0, 100);
  hit(0).dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 100, clientY: 100 }));
  const pinnedText = tip.innerHTML;
  tip.scrollTop = 90;
  move(0, 101); move(1, 114);
  $('.chart-svg').dispatchEvent(new window.MouseEvent('mouseleave'));
  assert.equal(cursor.getAttribute('display'), 'inline');
  assert.equal(cursor.dataset.cursorTime, '10:00');
  assert.equal(tip.dataset.pinned, 'true');
  assert.equal(tip.innerHTML, pinnedText);
  assert.equal(tip.scrollTop, 90);
  assert.ok($('.tooltip-close'));
  hit(1).dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 114, clientY: 100 }));
  assert.equal(cursor.dataset.cursorTime, '10:30');
  assert.equal(tip.scrollTop, 0);
  $('.tooltip-close').click();
  assert.equal(cursor.getAttribute('display'), 'none');
  move(0, 100);
  assert.equal(cursor.dataset.cursorTime, '10:00');
  assert.equal(tip.dataset.pinned, 'false');
  assert.equal($('.tooltip-close'), null);
  $('.chart-svg').dispatchEvent(new window.MouseEvent('mouseleave'));
  assert.equal(tip.style.display, 'none');
  assert.deepEqual(ui.errors, []);
});

test('keyboard cursor resets tooltip scroll for another candle within the current window', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  const press = key => $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  const tip = $('.tooltip');
  $('[data-bar-index="0"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const range = $('.window-range').textContent;
  tip.scrollTop = 120; press('ArrowRight');
  assert.equal($('.chart-date-cursor').dataset.cursorTime, '10:30');
  assert.equal(tip.scrollTop, 0);
  assert.equal($('.window-range').textContent, range);
  tip.scrollTop = 90; press('ArrowLeft');
  assert.equal($('.chart-date-cursor').dataset.cursorTime, '10:00');
  assert.equal(tip.scrollTop, 0);
  tip.scrollTop = 90; press('ArrowLeft');
  assert.equal(tip.scrollTop, 90, 'the same candle at the history boundary keeps its scroll position');
  assert.deepEqual(ui.errors, []);
});

test('keyboard cursor uses only observed candles and starts fresh on another stock', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? Promise.resolve(jsonResponse({ ...stocks[0],
    bars: [[dates[0], '10:00', 10, 11, 9, 10.5, 100], [dates[0], '11:00', 11, 12, 10, 11.5, 100],
      [dates[1], '13:30', 12, 13, 11, 12.5, 100], [dates[1], '15:00', 13, 14, 12, 13.5, 100]], meta: {} })) : undefined);
  const { $, window } = ui;
  const press = key => window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }));
  const label = () => $('.chart-date-cursor-label').textContent;
  await waitFor(() => $('[data-bar-index]'));
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 2 天');
  press('ArrowRight'); assert.equal(label(), dates[1] + ' 13:30');
  press('ArrowLeft'); assert.equal(label(), dates[0] + ' 11:00');
  press('ArrowLeft'); press('ArrowLeft'); assert.equal(label(), dates[0] + ' 10:00');
  press('ArrowRight'); press('ArrowRight'); press('ArrowRight');
  assert.equal(label(), dates[1] + ' 15:00');
  press('ArrowRight'); assert.equal(label(), dates[1] + ' 15:00');
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  press('ArrowLeft'); assert.equal(label(), dates.at(-1) + ' 15:00');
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

test('subchart readouts track visible candles and pinned cursors while display toggles, hiding and zoom preserve calculations', async t => {
  const ui = setup(t, undefined, undefined, currentBarDefaults()), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  const reads = ui.requests.length;
  $('.sub-indicator-button[data-sub-mode="rsi"]').click();
  await waitFor(() => $('[data-sub-series="rsi24"]'));
  assert.equal($('.sub-indicator-legend').dataset.readingIndex, '79');
  assert.match($('.sub-legend-values').textContent, /RSI6.*RSI12.*RSI24/);
  assert.match($('.sub-legend-states').textContent, /RSI6：超买区/);
  assert.equal(window.document.querySelectorAll('[data-sub-reference]').length, 3);
  let calculations = 0;
  const calculate = window.KlineIndicators.calculate;
  window.KlineIndicators.calculate = (...args) => { calculations++; return calculate(...args); };
  $('[data-bar-index="73"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal($('.sub-indicator-legend').dataset.readingIndex, '73');
  assert.match($('.sub-legend-date').textContent, new RegExp(dates[9] + ' 10:30'));
  $('.sub-reference-toggle').focus(); $('.sub-reference-toggle').click();
  await waitFor(() => window.document.querySelectorAll('[data-sub-reference]').length === 0);
  assert.equal(window.document.activeElement, $('.sub-reference-toggle'));
  assert.equal($('.sub-reference-enabled').checked, false);
  assert.equal($('.chart-date-cursor').dataset.cursorTime, '10:30');
  $('.sub-state-toggle').click();
  await waitFor(() => $('.sub-legend-states').hidden);
  assert.ok(!$('.tooltip').textContent.includes('副图状态：'));
  assert.equal($('.sub-state-enabled').checked, false);
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  assert.equal($('.sub-indicator-legend').dataset.readingIndex, '74');
  assert.match($('.tooltip').textContent, /RSI6.*RSI12.*RSI24/);
  $('.tooltip-close').click(); assert.equal($('.sub-indicator-legend').dataset.readingIndex, '79');
  window.document.querySelectorAll('.slot-toggle')[7].click();
  await waitFor(() => $('.sub-indicator-legend').dataset.readingIndex === '78');
  $('.hide-all').click(); await waitFor(() => $('.sub-legend-date').textContent === '无可见K线');
  assert.equal($('.sub-legend-values').querySelectorAll('[data-sub-reading]').length, 0);
  assert.equal(calculations, 0);
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(ui.errors, []);
});

test('legacy v2 oscillator settings migrate unchanged and common combinations edit only drafts before explicit application', async t => {
  const old = { ...indicators.defaults(), version: 2, overlays: ['sma'], subIndicator: 'rsi' };
  old.dailyParameters.rsi = { period: 14 }; old.dailyParameters.wr = { period: 11 };
  old.periodOverrides = { '30': { rsi: { period: 23 }, wr: { period: 29 } } };
  delete old.subDisplay;
  const snapshot = JSON.stringify(old);
  const ui = setup(t, allTimeframesFixture, null, { 'kline30.chart-indicators.v2': snapshot, 'kline30.chart-indicators.v3': '{broken' });
  const { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-sub-series="rsi23"]'));
  const settings = () => JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  assert.equal(settings().version, 3);
  assert.deepEqual(settings().dailyParameters.rsi.periods, [14]);
  assert.deepEqual(settings().periodOverrides['30'].rsi.periods, [23]);
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v2'), snapshot);
  $('.sub-parameter-edit').click(); assert.equal($('.indicator-advanced').open, true);
  $('.indicator-periods').value = '8,16'; $('.indicator-periods').dispatchEvent(new window.Event('input', { bubbles: true }));
  const rsi = () => $('[data-parameter-group="rsi"]');
  rsi().value = '7,21'; rsi().dispatchEvent(new window.Event('input', { bubbles: true }));
  const before = window.localStorage.getItem('kline30.chart-indicators.v3');
  $('[data-parameter-preset="rsi"]').click();
  assert.equal(rsi().value, '48,96,192'); assert.equal($('.indicator-periods').value, '8,16');
  assert.equal(window.document.activeElement, rsi());
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), before);
  rsi().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), before);
  $('.sub-parameter-edit').click(); assert.equal(rsi().value, '48,96,192');
  rsi().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await waitFor(() => $('[data-sub-series="rsi48"]'));
  assert.deepEqual(settings().periodOverrides['30'].rsi.periods, [48, 96, 192]);
  assert.deepEqual(settings().periodOverrides['30'].ma.periods, [8, 16]);
  assert.deepEqual(settings().dailyParameters.rsi.periods, [14]);
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-period-button[aria-pressed="true"]')?.dataset.period === 'day');
  assert.equal(rsi().value, '14');
  $('[data-parameter-preset="rsi"]').click(); assert.equal(rsi().value, '6,12,24');
  assert.deepEqual(settings().dailyParameters.rsi.periods, [14]);
  assert.deepEqual(ui.errors, []);
});

test('subchart axes include offscreen volume averages, fit positive OBV and keep unbounded KDJ lines inside the panel', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? jsonResponse({ ...stocks[0],
    bars: dates.flatMap((date, day) => times.map((time, i) => [date, time, 10 + day + i, 11 + day + i, 9 + day + i, 10.5 + day + i, day === 9 ? 10 : 10000])), meta: {} }) : undefined,
    undefined, currentBarDefaults());
  const { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  $('.range-preset[data-days="1"]').click(); await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  const top = () => Number($('[data-sub-indicator]').getAttribute('y')) + 9;
  const bottom = Number($('[data-volume-bar-index="79"]').getAttribute('y')) + Number($('[data-volume-bar-index="79"]').getAttribute('height'));
  const inside = path => {
    const values = [...path.getAttribute('d').matchAll(/[ML][-\d.]+,([-\d.]+)/g)].map(match => Number(match[1]));
    assert.ok(values.length); assert.ok(values.every(value => value >= top() - .02 && value <= bottom + .02));
  };
  inside($('[data-sub-series="volumeMa20"]'));
  $('.sub-indicator-button[data-sub-mode="obv"]').click(); await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'obv');
  inside($('[data-sub-series="obv"]')); inside($('[data-sub-series="obvMa"]'));
  assert.equal($('[data-sub-reference="0"]'), null);
  $('.sub-indicator-button[data-sub-mode="kdj"]').click(); await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'kdj');
  inside($('[data-sub-series="j"]'));
  for (const path of window.document.querySelectorAll('[data-sub-series]')) assert.ok(!/NaN|Infinity/.test(path.getAttribute('d')));
  assert.deepEqual(ui.errors, []);
});

test('subchart display choices and multi-period parameters survive research schemes and page reload', async t => {
  const ui = setup(t, allTimeframesFixture, null, currentBarDefaults()), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  $('.sub-indicator-button[data-sub-mode="wr"]').click();
  $('[data-parameter-group="wr"]').value = '3,7,14'; $('.indicator-apply').click();
  $('.sub-reference-toggle').click(); $('.sub-state-toggle').click();
  await waitFor(() => $('[data-sub-series="wr14"]') && $('.sub-state-toggle').getAttribute('aria-pressed') === 'false');
  $('.scheme-name').value = '副图升级'; $('.scheme-save').click();
  $('.sub-reference-toggle').click(); $('.sub-state-toggle').click(); $('.sub-indicator-button[data-sub-mode="macd"]').click();
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复') && $('[data-sub-series="wr14"]'));
  assert.equal($('.sub-reference-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal($('.sub-state-enabled').checked, false);
  assert.equal(window.document.querySelectorAll('[data-sub-reference]').length, 0);
  const restored = setup(t, allTimeframesFixture, null, savedPreferences(ui));
  await waitFor(() => restored.$('#app').getAttribute('aria-busy') === 'false' && restored.$('[data-sub-series="wr14"]'));
  assert.equal(restored.$('[data-parameter-group="wr"]').value, '3,7,14');
  assert.equal(restored.$('.sub-reference-enabled').checked, false);
  assert.equal(restored.$('.sub-state-toggle').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('chart overlays and every sub-indicator switch without refetching prices and survive scheme restoration', async t => {
  const ui = setup(t, undefined, undefined, currentBarDefaults()), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]'));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  const choose = (kind, key) => $(`.${kind}-indicator-button[data-${kind}-mode="${key}"]`).click();
  for (const [key, count] of [['sma', 4], ['ema', 4], ['wma', 4], ['gmma', 12], ['regression', 2], ['boll', 3], ['none', 0]]) {
    choose('main', key);
    await waitFor(() => window.document.querySelectorAll('[data-main-indicator]').length === count);
    assert.equal($('.main-indicator-button[aria-pressed="true"]').dataset.mainMode, key);
  }
  for (const key of ['sma', 'ema', 'gmma', 'regression', 'boll']) {
    const input = $(`.chart-overlay[data-overlay="${key}"]`);
    input.checked = true; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  await waitFor(() => window.document.querySelectorAll('[data-main-indicator]').length === 25);
  assert.equal($('.main-indicator-custom').hidden, false);
  assert.equal(window.document.querySelectorAll('[data-main-indicator^="gmma"]').length, 12);
  assert.match($('[data-main-indicator="sma60"]').getAttribute('d'), /^M/);
  const longAverage = $('[data-main-indicator="sma60"]');
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  assert.equal($('[data-main-indicator="sma60"]'), longAverage);
  assert.match(longAverage.getAttribute('d'), /^M/); // Uses the earlier 59 bars beyond the one-day viewport.
  for (const [key, lines] of [['macd', 2], ['kdj', 3], ['rsi', 3], ['cci', 1], ['wr', 2], ['obv', 2], ['atr', 1], ['bias', 3], ['volume', 3]]) {
    choose('sub', key);
    await waitFor(() => $('[data-sub-indicator]')?.dataset.subIndicator === key);
    assert.equal(window.document.querySelectorAll('[data-sub-series]').length, lines);
    assert.equal(window.document.querySelectorAll('[data-volume-bar-index]').length, key === 'volume' ? 8 : 0);
    assert.equal(window.document.querySelectorAll('[data-sub-empty]').length, 0);
    for (const line of window.document.querySelectorAll('[data-sub-series]')) assert.ok(!/NaN|Infinity/.test(line.getAttribute('d')));
    if (key === 'macd') assert.equal(window.document.querySelectorAll('[data-sub-histogram-index]').length, 8);
    else assert.equal(window.document.querySelectorAll('[data-sub-histogram-index]').length, 0);
  }
  choose('sub', 'macd'); $('.candle-color-button[data-color-mode="firstLow"]').click();
  await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'macd');
  $('.scheme-name').value = '指标与配色'; $('.scheme-save').click();
  choose('sub', 'volume'); $('.candle-color-button[data-color-mode="previousClose"]').click();
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('[data-sub-indicator]').dataset.subIndicator === 'macd');
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'firstLow');
  assert.equal(window.document.querySelectorAll('.chart-overlay:checked').length, 5);
  assert.equal(window.document.querySelectorAll('[data-main-indicator]').length, 25);
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads + 1); // Scheme restores fresh prices.
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙' && $('[data-sub-indicator]').dataset.subIndicator === 'macd');
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'firstLow');
  assert.equal(window.document.querySelectorAll('[data-main-indicator]').length, 25);
  $('.indicator-periods').value = '0,5'; $('.indicator-apply').click();
  assert.match($('.indicator-status').textContent, /周期/);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).dailyParameters.ma.periods, [5, 10, 20, 60]);
  $('.indicator-periods').value = '3，6'; $('.indicator-regression-period').value = '6'; $('.indicator-apply').click();
  await waitFor(() => $('[data-main-indicator="sma3"]'));
  assert.equal($('[data-main-indicator="sma60"]'), null);
  assert.equal(window.document.querySelectorAll('[data-main-indicator]').length, 21);
  assert.deepEqual(ui.errors, []);
});

test('indicator buttons handle keyboard focus without moving the stock or cursor and preserve parameter drafts', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  const main = $('.main-indicator-button[data-main-mode="none"]');
  main.focus();
  const next = new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
  main.dispatchEvent(next);
  assert.equal(next.defaultPrevented, true);
  assert.equal(window.document.activeElement.dataset.mainMode, 'sma');
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  assert.equal(window.document.querySelectorAll('.indicator-options[aria-label="主图指标"] button[tabindex="0"]').length, 1);
  assert.equal($('.indicator-advanced').open, false);
  $('.indicator-advanced').open = true;
  $('.indicator-periods').value = '3,6'; $('.indicator-periods').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.main-indicator-button[data-main-mode="wma"]').click();
  const volume = $('.sub-indicator-button[data-sub-mode="volume"]');
  volume.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement.dataset.subMode, 'kdj');
  assert.equal($('.stock-name h2').textContent, '股票甲');
  assert.equal($('.indicator-periods').value, '3,6');
  assert.equal($('.indicator-regression-period'), null);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).dailyParameters.ma.periods, [5, 10, 20, 60]);
  $('.indicator-apply').click(); await waitFor(() => $('[data-main-indicator="wma3"]'));
  assert.equal(window.document.querySelectorAll('[data-main-indicator]').length, 2);
  $('.indicator-reset').click();
  await waitFor(() => $('.indicator-legend').hidden && $('[data-sub-indicator]').dataset.subIndicator === 'volume');
  assert.equal($('.main-indicator-button[aria-pressed="true"]').dataset.mainMode, 'none');
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'previousClose');
  assert.equal($('.indicator-periods'), null);
  assert.equal($('.parameter-empty').hidden, true);
  assert.ok($('[data-parameter-group="volume"]'));
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('categorized selectors apply every added indicator, synchronize shortcuts and keep pinned cursors and price caches', async t => {
  const ui = setup(t, undefined, undefined, currentBarDefaults()), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  const choose = (kind, value) => {
    const select = $(`.${kind}-indicator-select`);
    select.value = value; select.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  assert.equal(window.document.querySelectorAll('.main-indicator-select optgroup').length, 4);
  assert.equal(window.document.querySelectorAll('.sub-indicator-select optgroup').length, 3);
  assert.equal(window.document.querySelectorAll('.sub-indicator-select option').length, 17);
  $('[data-bar-index="79"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 100, clientY: 100 }));
  for (const [kind, count] of [['bbi', 1], ['hma', 4], ['dema', 4], ['tema', 4], ['donchian', 3]]) {
    choose('main', kind);
    await waitFor(() => window.document.querySelectorAll('[data-main-indicator]').length === count);
    assert.equal($('.main-indicator-select').value, kind);
    assert.ok($('.main-indicator-description').textContent.length > 5);
    for (const path of window.document.querySelectorAll('[data-main-indicator]')) assert.ok(!/NaN|Infinity/.test(path.getAttribute('d')));
    assert.equal($('.tooltip').style.display, 'block');
    assert.equal($('.tooltip-close').hidden, false);
  }
  for (const [kind, count] of [['dmi', 4], ['roc', 2], ['mtm', 2], ['trix', 2], ['mfi', 1], ['cmf', 1], ['psy', 2]]) {
    choose('sub', kind);
    await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === kind);
    assert.equal(window.document.querySelectorAll('[data-sub-series]').length, count);
    assert.equal($('.sub-indicator-select').value, kind);
    assert.ok($('.sub-indicator-description').textContent.length > 5);
    assert.equal($('.sub-indicator-legend').hidden, false);
    for (const path of window.document.querySelectorAll('[data-sub-series]')) assert.match(path.getAttribute('d'), /^M/);
  }
  const chosen = JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  assert.equal(chosen.subIndicator, 'psy'); assert.deepEqual(chosen.overlays, ['donchian']);
  $('.main-indicator-button[data-main-mode="sma"]').click();
  $('.sub-indicator-button[data-sub-mode="volume"]').click();
  await waitFor(() => $('[data-sub-indicator]')?.dataset.subIndicator === 'volume');
  assert.equal($('.main-indicator-select').value, 'sma');
  assert.equal($('.sub-indicator-select').value, 'volume');
  assert.equal($('.sub-indicator-legend').hidden, false);
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('new indicator combinations restore with schemes, shared parameters and empty warm-up notices', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  for (const kind of ['bbi', 'hma', 'donchian']) {
    const input = $(`.chart-overlay[data-overlay="${kind}"]`);
    input.checked = true; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  assert.equal($('.main-indicator-select').value, 'custom');
  assert.match($('.main-indicator-custom').textContent, /BBI \+ HMA \+ 唐奇安通道/);
  $('.sub-indicator-select').value = 'dmi';
  $('.sub-indicator-select').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.indicator-periods').value = '3,6'; $('.indicator-apply').click();
  await waitFor(() => $('[data-main-indicator="hma3"]'));
  assert.ok($('[data-main-indicator="hma3"]')); assert.equal($('[data-main-indicator="hma60"]'), null);
  $('.scheme-name').value = '新增指标组合'; $('.scheme-save').click();
  $('.indicator-reset').click(); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('[data-main-indicator="hma3"]'));
  assert.equal($('.main-indicator-select').value, 'custom');
  assert.equal($('.sub-indicator-select').value, 'dmi');
  assert.equal($('.indicator-periods').value, '3,6');
  assert.ok($('[data-main-indicator="hma3"]'));
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  assert.equal($('[data-sub-indicator]').dataset.subIndicator, 'dmi');
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  $('.first-window').click();
  await waitFor(() => $('[data-sub-empty="dmi"]'));
  assert.match($('[data-sub-empty="dmi"]').textContent, /样本不足/);
  assert.deepEqual(ui.errors, []);
});

test('daily record backgrounds retain history across hiding and zooming and persist independent display choices', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-record-type="high"]'));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  assert.equal($('.record-legend').hidden, false);
  assert.equal(window.document.querySelectorAll('.chart-svg [data-record-type="high"]').length, 5);
  const day = dates.at(-1), key = `[data-record-day="${day}"][data-record-type="high"]`;
  const band = $(key), opacity = band.getAttribute('fill-opacity');
  assert.equal(band.dataset.recordPeriod, '5');
  const hover = () => $(`[data-date="${day}"][data-time="11:00"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
  hover(); assert.match($('.tooltip').textContent, /新高：5日/);
  $('.slot-toggle').click(); $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  assert.equal($(key), band);
  assert.equal(band.getAttribute('fill-opacity'), opacity);
  assert.ok(Number(band.getAttribute('width')) > 1000);
  $('.sub-indicator-button[data-sub-mode="macd"]').click();
  await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'macd');
  assert.equal($(key), band);
  const change = input => { input.checked = !input.checked; input.dispatchEvent(new window.Event('change', { bubbles: true })); };
  change($('.record-period[data-record-period="5"]'));
  await waitFor(() => !$(key));
  change($('.record-period[data-record-period="5"]'));
  await waitFor(() => $(key));
  change($('.record-type[data-record-type="high"]'));
  await waitFor(() => !$(key)); hover(); assert.doesNotMatch($('.tooltip').textContent, /日信号/);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).records.types, ['low', 'volumeLow', 'volumeHigh']);
  change($('.record-enabled'));
  await waitFor(() => $('.record-legend').hidden);
  $('.indicator-reset').click();
  await waitFor(() => $(key) && !$('.record-legend').hidden);
  assert.equal($('.record-enabled').checked, true);
  assert.equal(window.document.querySelectorAll('.record-type:checked').length, 4);
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('extended record periods persist in schemes and high and low labels use opposite edges', async t => {
  const recordDates = Array.from({ length: 40 }, (_, i) => new Date(Date.UTC(Number(year), 0, 5 + i)).toISOString().slice(0, 10));
  const ui = setup(t, ({ route }) => {
    if (route !== '/api/stocks/000001') return;
    const value = { ...stocks[0], bars: recordDates.flatMap((date, i) => times.map(time =>
      [date, time, 100, 102 + i, 100 - i, 101, 1000 - i])), meta: { source: '测试行情', adjustment: '不复权', dataEnd: recordDates.at(-1) } };
    return jsonResponse(value);
  }), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-record-type="high"]'));
  assert.deepEqual([...window.document.querySelectorAll('.record-period')].map(input => Number(input.dataset.recordPeriod)), [5, 10, 20, 30, 60, 120, 240]);
  const change = (period, checked) => {
    const input = $(`.record-period[data-record-period="${period}"]`);
    input.checked = checked; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  change(10, true); change(30, true); change(120, true); change(240, true); change(5, false); change(20, false); change(60, false);
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('[data-record-type="high"]').dataset.recordPeriod === '30' && $('[data-record-label="high"]'));
  for (const type of ['high', 'low']) {
    const label = $(`[data-record-label="${type}"]`);
    assert.equal(label.textContent, '30');
    assert.equal(label.getAttribute('aria-label'), '30日' + (type === 'high' ? '新高' : '新低'));
    assert.equal($(`[data-record-type="${type}"]`).getAttribute('fill-opacity'), '0.14');
  }
  assert.equal($('[data-record-label="volumeLow"]').textContent, '30');
  for (const label of window.document.querySelectorAll('[data-record-label]')) {
    const band = $(`rect[data-record-day="${label.dataset.recordLabelDay}"][data-record-type="${label.dataset.recordLabel}"]`);
    const isLow = ['low', 'volumeLow'].includes(label.dataset.recordLabel);
    assert.equal(Number(label.getAttribute('y')), Number(band.getAttribute('y')) + (isLow ? Number(band.getAttribute('height')) - 4 : 13));
    assert.equal(label.parentNode.compareDocumentPosition(band.parentNode) & window.Node.DOCUMENT_POSITION_PRECEDING, window.Node.DOCUMENT_POSITION_PRECEDING);
  }
  $('[data-bar-index="319"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.tooltip').textContent, /新高：10\/30日/);
  assert.match($('.tooltip').textContent, /新低：10\/30日/);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).records.periods, [10, 30, 120, 240]);
  $('.scheme-name').value = '扩展周期背景'; $('.scheme-save').click();
  $('.indicator-reset').click(); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('[data-record-type="high"]')?.dataset.recordPeriod === '30');
  assert.deepEqual([...window.document.querySelectorAll('.record-period:checked')].map(input => Number(input.dataset.recordPeriod)), [10, 30, 120, 240]);
  change(30, false);
  await waitFor(() => $('[data-record-type="high"]').dataset.recordPeriod === '10');
  assert.equal($('[data-record-label="high"]').textContent, '10');
  assert.equal($('[data-record-type="high"]').getAttribute('fill-opacity'), '0.07');
  assert.deepEqual([...window.document.querySelectorAll('.record-depth-chip')].map(node => Number(node.dataset.recordDepthPeriod)), [10, 120, 240]);
  assert.deepEqual(ui.errors, []);
});

test('analysis tabs preserve data and the candle cursor while keyboard navigation stays within the tabs', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg') && $('.daily-metrics').textContent);
  const candle = $('[data-bar-index="8"]');
  candle.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const cursorTime = $('.chart-date-cursor').dataset.cursorTime, reads = ui.requests.length;
  const daily = $('.daily-metrics').textContent, gaps = $('.gap-rows').textContent;
  const key = value => window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
  $('.analysis-tab[data-analysis="daily"]').focus();
  key('ArrowRight');
  assert.equal(window.document.activeElement.dataset.analysis, 'gaps');
  assert.equal($('.gap-panel').hidden, false);
  assert.equal($('.daily-return-panel').hidden, true);
  assert.equal($('.chart-date-cursor').dataset.cursorTime, cursorTime);
  key('ArrowDown');
  assert.equal($('.stock-name h2').textContent, '股票甲');
  key('End');
  assert.equal($('.analysis-tab[aria-selected="true"]').dataset.analysis, 'slots');
  assert.equal($('.analysis-panel[data-analysis="slots"]').hidden, false);
  key('Home');
  assert.equal($('.daily-return-panel').hidden, false);
  assert.equal($('.daily-metrics').textContent, daily);
  assert.equal($('.gap-rows').textContent, gaps);
  assert.equal($('[data-bar-index="8"]'), candle);
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(ui.errors, []);
});

test('header layout controls recover hidden sidebars and stay available across cached stocks and views', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const controls = $('.layout-controls');
  $('#toggle-left-sidebar').click(); $('#toggle-right-sidebar').click();
  assert.equal($('#stock-navigation').hidden, true);
  assert.equal($('#chart-tools').hidden, true);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.layout.v1')), { left: false, right: false });
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  assert.equal(controls.closest('header').className, 'stock-heading');
  $('.stock-nav[data-key="000001"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票甲');
  assert.equal($('.layout-controls'), controls);
  $('[data-view="statistics"]').click();
  assert.equal($('#layout-controls-home').hidden, false);
  assert.equal(controls.parentElement.id, 'layout-controls-home');
  $('#toggle-right-sidebar').click();
  assert.equal($('#chart-tools').hidden, false);
  $('[data-view="chart"]').click();
  assert.equal($('#layout-controls-home').hidden, true);
  $('#toggle-left-sidebar').click();
  assert.equal($('#stock-navigation').hidden, false);
  assert.equal(window.document.querySelectorAll('#toggle-left-sidebar').length, 1);
  assert.deepEqual(ui.errors, []);
});

test('narrow sidebars open on demand, respect modal keyboard focus and retain desktop preferences', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  $('#toggle-left-sidebar').click();
  const desktop = window.localStorage.getItem('kline30.layout.v1');
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  assert.equal($('#stock-navigation').hidden, true);
  assert.equal($('#chart-tools').hidden, true);
  $('#toggle-right-sidebar').click();
  assert.equal($('#chart-tools').getAttribute('aria-modal'), 'true');
  assert.equal($('.workspace-content').inert, true);
  assert.equal(window.document.activeElement.dataset.closeSidebar, 'right');
  const key = value => window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true }));
  key('ArrowDown');
  assert.equal($('.stock-name h2').textContent, '股票甲');
  $('#shortcuts-enabled').checked = false;
  key('Escape');
  assert.equal($('#chart-tools').hidden, true);
  assert.equal($('.workspace-content').inert, false);
  assert.equal(window.document.activeElement.id, 'toggle-right-sidebar');
  $('#shortcuts-enabled').checked = true;
  key('/');
  assert.equal($('#stock-navigation').hidden, false);
  assert.equal(window.document.activeElement.id, 'stock-search');
  $('#stock-search').value = 'gpy'; $('#stock-search').dispatchEvent(new window.Event('input'));
  key('Enter');
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  assert.equal($('#stock-navigation').hidden, true);
  assert.equal(window.localStorage.getItem('kline30.layout.v1'), desktop);
  window.innerWidth = 1440; window.dispatchEvent(new window.Event('resize'));
  assert.equal($('#stock-navigation').hidden, true);
  assert.equal($('#chart-tools').hidden, false);
  assert.deepEqual(ui.errors, []);
});

test('volume record backgrounds stay inside the subchart through indicator changes and resizing', async t => {
  const ui = setup(t, req => {
    if (req.route !== '/api/stocks/000001') return;
    return Promise.resolve(jsonResponse({ ...stocks[0], bars: dates.flatMap((date, day) => times.map(time =>
      [date, time, 10 + day, 11 + day, 9 + day, 10.5 + day, day === 9 ? 10 : 100 + day * 10])), meta: {} }));
  }), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-record-type="volumeHigh"]') && $('.chart-svg [data-record-type="volumeLow"]'));
  function checkBounds() {
    const subTop = Number($('[data-sub-indicator]').getAttribute('y')) + 9;
    const bottom = Number($('.chart-svg').getAttribute('viewBox').split(' ')[3]) - 30;
    for (const band of window.document.querySelectorAll('.chart-svg [data-record-day]')) {
      const top = Number(band.getAttribute('y')), end = top + Number(band.getAttribute('height'));
      if (band.dataset.recordType.startsWith('volume')) {
        assert.equal(band.dataset.recordPanel, 'sub');
        assert.ok(top >= subTop && end <= bottom, `volume band outside subchart: ${top}–${end}`);
      } else {
        assert.equal(band.dataset.recordPanel, 'price');
        assert.ok(end < subTop);
      }
    }
  }
  checkBounds();
  const band = $('[data-record-type="volumeLow"]');
  $('.sub-indicator-button[data-sub-mode="macd"]').click();
  await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'macd');
  assert.equal($('[data-record-type="volumeLow"]'), band); checkBounds();
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  await waitFor(() => $('.chart-svg').getAttribute('viewBox').endsWith(' 560'));
  checkBounds();
  assert.deepEqual(ui.errors, []);
});

test('first-high and first-low candle colors use the same baseline in body, wick, volume, and tooltip', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]'));
  const volumeColor = index => $(`[data-volume-bar-index="${index}"]`).getAttribute('stroke');
  const previousColor = volumeColor(1);
  const body = $('[data-candle-body-index="1"]');
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'previousClose');
  const priceRequests = () => ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  const reads = priceRequests();
  $('.candle-color-button[data-color-mode="firstHigh"]').click();
  await waitFor(() => body.dataset.colorReferenceKind === 'firstHigh');
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'firstHigh');
  assert.match($('.candle-color-rule').textContent, /其余比首根最高价/);
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).colorMode, 'firstHigh');
  assert.equal($('[data-candle-body-index="0"]').dataset.colorReferenceValue, '10');
  assert.equal(body.dataset.colorReferenceValue, '10.1');
  const paintId = body.getAttribute('fill').slice(5, -1);
  assert.equal($(`[id="${paintId}"]`).dataset.colorReferenceValue, '10.1');
  assert.equal($('[data-candle-wick-index="1"]').getAttribute('stroke'), body.getAttribute('fill'));
  assert.notEqual(volumeColor(1), previousColor);
  let rgb = [1, 3, 5].map(offset => parseInt(volumeColor(1).slice(offset, offset + 2), 16));
  assert.ok(rgb[1] > rgb[0]);
  $('[data-bar-index="1"]').dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.match($('.tooltip').textContent, /配色基准：首根最高 10.10/);
  $('.slot-toggle').click(); await waitFor(() => $('[data-bar-index="0"]').getAttribute('display') === 'none');
  assert.equal(body.dataset.colorReferenceValue, '10.1'); // A hidden first candle is still the reference.
  $('.candle-color-button[data-color-mode="firstLow"]').click();
  await waitFor(() => body.dataset.colorReferenceKind === 'firstLow');
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'firstLow');
  assert.match($('.candle-color-rule').textContent, /其余比首根最低价/);
  assert.equal(body.dataset.colorReferenceValue, '9.95');
  rgb = [1, 3, 5].map(offset => parseInt(volumeColor(1).slice(offset, offset + 2), 16));
  assert.ok(rgb[0] > rgb[1]);
  assert.equal($('[data-candle-body-index="0"]').dataset.colorReferenceKind, 'previousClose');
  $('.candle-color-button[data-color-mode="previousClose"]').click();
  await waitFor(() => body.dataset.colorReferenceKind === 'previousClose');
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'previousClose');
  assert.equal(priceRequests(), reads);
  assert.deepEqual(ui.errors, []);
});

test('previous daily high, low and open modes drive gradients, volume colors, reference lines and persisted tooltip labels', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]'));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  for (const [mode, value, label] of [['previousLow', 9.8, '昨日最低'], ['previousHigh', 10.2, '昨日最高'], ['previousOpen', 10.1, '昨日开盘']]) {
    $(`.candle-color-button[data-color-mode="${mode}"]`).click();
    await waitFor(() => $('[data-candle-body-index="0"]').dataset.colorReferenceKind === mode);
    assert.equal($(`[data-color-reference-kind="${mode}"]`).getAttribute('data-color-reference-value'), String(value));
    assert.equal($(`[data-previous-price-reference-day="${dates[0]}"]`).getAttribute('data-previous-price-reference-value'), String(value));
    assert.equal(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).colorMode, mode);
    $('[data-bar-index="0"]').dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
    assert.match($('.tooltip').textContent, new RegExp(label + ' ' + value.toFixed(2)));
    const color = $('[data-volume-bar-index="0"]').getAttribute('stroke');
    assert.notEqual(color, 'var(--muted)');
    assert.equal($('[data-candle-body-index="1"]').dataset.colorReferenceKind, mode);
  }
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('period switching isolates cached views and slot choices, restores schemes and recovers from unavailable data', async t => {
  const periodTimes = period => {
    if (['day', 'week', 'month'].includes(period)) return ['15:00'];
    const rows = [];
    for (const start of [570, 780]) for (let end = start + Number(period); end <= start + 120; end += Number(period)) rows.push(`${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`);
    return rows;
  };
  let rejectMonth = false;
  const ui = setup(t, req => {
    if (req.route !== '/api/stocks/000001') return;
    const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
    if (period === 'month' && rejectMonth) return Promise.resolve(new Response(JSON.stringify({ error: '日线正在更新' }), { status: 422, headers: { 'Content-Type': 'application/json' } }));
    return Promise.resolve(jsonResponse({ ...stocks[0], bars: dates.flatMap(date => periodTimes(period).map(time => [date, time, 10, 11, 9, 10.5, 100])),
      meta: { period, adjustment: '前复权' }, previousCloses: Object.fromEntries(dates.map(date => [date, { close: 10, date: `${year}-01-02` }])) }));
  }), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const change = period => { const button = $(`.chart-period-button[data-period="${period}"]`); if (button) button.click(); else { const select = $('#fallback-chart-period'); select.value = period; select.dispatchEvent(new window.Event('change')); } };
  const reads = () => ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  $('.slot-toggle').click(); await waitFor(() => $('.slot-toggle').getAttribute('aria-pressed') === 'false');
  const initialCandle = $('[data-bar-index="0"]');
  for (const [period, count] of [['5', 48], ['15', 16], ['60', 4], ['120', 2], ['day', 1], ['week', 1], ['month', 1]]) {
    change(period);
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-period-button[aria-pressed="true"]')?.dataset.period === period);
    assert.equal(window.document.querySelectorAll('.slot-toggle').length, count);
    assert.equal($('[data-candle-body-index]').dataset.colorReferenceKind, 'previousClose');
    assert.equal($('.slot-toggle').getAttribute('aria-pressed'), 'true');
    window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: '*', code: 'Digit8', shiftKey: true, bubbles: true, cancelable: true }));
  }
  const count = reads(); change('30');
  await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === '30');
  assert.equal(reads(), count);
  assert.equal($('[data-bar-index="0"]'), initialCandle);
  assert.equal($('.slot-toggle').getAttribute('aria-pressed'), 'false');
  change('week'); await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === 'week');
  $('.scheme-name').value = '周线研究'; $('.scheme-save').click();
  const saved = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  assert.equal(saved.settings.chart.period, 'week');
  assert.deepEqual(saved.settings.chart.selectedTimes, ['15:00']);
  change('30'); await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === '30');
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复') && $('.chart-period-button[aria-pressed="true"]')?.dataset.period === 'week');
  rejectMonth = true; change('month');
  await waitFor(() => $('.retry-stock'));
  assert.equal($('#layout-controls-home').hidden, false);
  assert.equal($('#fallback-chart-period').value, 'month');
  change('30');
  await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === '30');
  assert.deepEqual(ui.errors, []);
});

test('reassigned navigation keys separate cursor, zoom, stocks, timeframes and shifted slots', async t => {
  const recordDates = Array.from({ length: 32 }, (_, i) => new Date(Date.UTC(Number(year), 0, 5 + i)).toISOString().slice(0, 10));
  const ui = setup(t, req => {
    if (req.route !== '/api/stocks/000001') return;
    const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
    const slots = [];
    if (['day', 'week', 'month'].includes(period)) slots.push('15:00');
    else for (const start of [570, 780]) for (let end = start + Number(period); end <= start + 120; end += Number(period)) {
      slots.push(`${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`);
    }
    return jsonResponse({ ...stocks[0], bars: recordDates.flatMap(date => slots.map(time => [date, time, 10, 11, 9, 10.5, 100])), meta: { period } });
  }), { $, window } = ui;
  const press = (key, options = {}) => window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-svg'));
  press('ArrowRight'); assert.equal($('.chart-date-cursor').textContent, recordDates[0] + ' 10:00');
  press('ArrowRight'); assert.equal($('.chart-date-cursor').textContent, recordDates[0] + ' 10:30');
  press('ArrowUp'); await waitFor(() => $('.zoom-size').textContent === '21 / 32 天');
  press('ArrowDown'); await waitFor(() => $('.zoom-size').textContent === '32 / 32 天');
  assert.equal($('.stock-name h2').textContent, '股票甲');
  $('.range-preset[data-days="5"]').click(); await waitFor(() => $('.zoom-size').textContent === '5 / 32 天');
  press('Home'); await waitFor(() => $('.window-range').textContent.includes(recordDates[0]));
  press('PageDown', { shiftKey: true }); await waitFor(() => $('.window-range').textContent.includes(recordDates[10]));
  assert.equal($('.stock-name h2').textContent, '股票甲');
  press('PageDown'); await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  const reads = ui.requests.length;
  press('PageDown', { repeat: true }); assert.equal(ui.requests.length, reads);
  press('PageUp'); await waitFor(() => $('.stock-name h2')?.textContent === '股票甲');
  press('!', { code: 'Digit1', shiftKey: true }); await waitFor(() => $('.slot-toggle').getAttribute('aria-pressed') === 'false');
  assert.equal($('.chart-period-button[aria-pressed="true"]').dataset.period, '30');
  for (const [key, period, count] of [['1', '5', 48], ['2', '15', 16], ['3', '30', 8], ['4', '60', 4], ['5', '120', 2], ['6', 'day', 1], ['7', 'week', 1], ['8', 'month', 1]]) {
    press(key, { code: 'Digit' + key });
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-period-button[aria-pressed="true"]')?.dataset.period === period);
    assert.equal(window.document.querySelectorAll('.slot-toggle').length, count);
  }
  press('3'); await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === '30');
  assert.equal($('.slot-toggle').getAttribute('aria-pressed'), 'false');
  press('t'); assert.equal($('.slot-filter').open, true);
  assert.ok(window.document.activeElement.matches('.slot-toggle[aria-pressed="true"]'));
  assert.deepEqual(ui.errors, []);
});

test('daily indicator parameters, isolated timeframe drafts and overrides survive schemes and refresh', async t => {
  const ui = setup(t, allTimeframesFixture), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const change = (selector, value, type = 'change') => { $(selector).value = value; $(selector).dispatchEvent(new window.Event(type, { bubbles: true })); };
  const current = () => JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  const switchPeriod = async period => {
     $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === period && $('#app').getAttribute('aria-busy') === 'false');
  };
  assert.equal($('.parameter-empty').hidden, true);
  assert.ok($('[data-parameter-group="volume"]'));
  $('.main-indicator-button[data-main-mode="sma"]').click();
  $('.sub-indicator-button[data-sub-mode="macd"]').click();
  $('.parameter-edit').click();
  assert.equal($('.indicator-advanced').open, true);
  assert.equal(window.document.activeElement, $('.indicator-periods'));
  assert.equal($('.indicator-periods').value, '40,80,160,480');
  assert.match($('.parameter-source').textContent, /自动/);
  assert.match($('.sub-indicator-select option[value="macd"]').textContent, /96.*208.*72/);
  assert.match($('.sub-indicator-description').textContent, /96.*208.*72/);
  const reads = ui.requests.length;
  change('.indicator-periods', '7,11', 'input');
  change('[data-parameter-group="macd"][data-parameter-field="slow"]', '10', 'input');
  const before = JSON.stringify(current());
  $('.indicator-apply').click(); assert.match($('.indicator-status').textContent, /慢周期/);
  assert.equal(JSON.stringify(current()), before);
  change('[data-parameter-group="macd"][data-parameter-field="slow"]', '208', 'input');
  $('.indicator-apply').click();
  await waitFor(() => $('[data-main-indicator="sma7"]'));
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(current().periodOverrides['30'].ma.periods, [7, 11]);
  assert.equal(current().dailyParameters.ma.periods[2], 20);
  assert.match($('.parameter-source').textContent, /自定义/);
  $('[data-bar-index="79"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.tooltip').textContent, /MA7/);
  assert.match($('.tooltip').textContent, /MACD.*96.*208.*72/);
  for (const [period, value] of [['5', '240,480,960,2880'], ['15', '80,160,320,960'], ['120', '10,20,40,120'], ['week', '1,2,4,12'], ['month', '1,1,1,3'], ['day', '5,10,20,60']]) {
    await switchPeriod(period);
    assert.equal($('.indicator-periods').value, value);
    assert.equal($('.parameter-reset').hidden, period === 'day');
  }
  await switchPeriod('60'); assert.equal($('.indicator-periods').value, '20,40,80,240');
  change('.indicator-periods', '9,17', 'input');
  $('[data-parameter-target="daily"]').click(); assert.equal($('.indicator-periods').value, '5,10,20,60');
  change('.indicator-periods', '10,30', 'input');
  $('[data-parameter-target="current"]').click(); assert.equal($('.indicator-periods').value, '9,17');
  await switchPeriod('30'); assert.equal($('.indicator-periods').value, '7,11');
  await switchPeriod('60'); assert.equal($('.indicator-periods').value, '9,17');
  $('.indicator-apply').click();
  assert.deepEqual(current().periodOverrides['60'].ma.periods, [9, 17]);
  $('.scheme-name').value = '多周期指标'; $('.scheme-save').click();
  const saved = current();
  $('.parameter-reset').click();
  assert.equal(current().periodOverrides['60'], undefined);
  assert.ok(current().periodOverrides['30']);
  assert.equal($('.indicator-periods').value, '20,40,80,240');
  change('.sub-indicator-select', 'rsi');
  $('[data-parameter-target="daily"]').click(); assert.equal($('.indicator-periods').value, '10,30');
  assert.match($('.indicator-timeframe-note').textContent, /清除所有/);
  assert.equal($('.indicator-apply').textContent, '应用日线基准并重算全部周期');
  $('.indicator-apply').click();
  assert.deepEqual(current().dailyParameters.ma.periods, [10, 30]);
  assert.deepEqual(current().periodOverrides, {}); // Also clears MACD, even though RSI is now selected.
  $('[data-parameter-target="current"]').click(); assert.equal($('.indicator-periods').value, '40,120');
  await switchPeriod('30'); assert.equal($('.indicator-periods').value, '80,240');
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复') && $('.chart-period-button[aria-pressed="true"]')?.dataset.period === '60');
  assert.deepEqual(current().dailyParameters, saved.dailyParameters);
  assert.deepEqual(current().periodOverrides, saved.periodOverrides);
  assert.equal($('.indicator-periods').value, '9,17');
  change('.indicator-periods', '999', 'input');
  const reloaded = setup(t, allTimeframesFixture, null, savedPreferences(ui));
  await waitFor(() => reloaded.$('.chart-svg'));
  assert.equal(reloaded.$('.chart-period-button[aria-pressed="true"]').dataset.period, '60');
  assert.equal(reloaded.$('.indicator-periods').value, '9,17');
  assert.deepEqual(JSON.parse(reloaded.window.localStorage.getItem('kline30.chart-indicators.v3')).periodOverrides, saved.periodOverrides);
  assert.deepEqual(ui.errors, []); assert.deepEqual(reloaded.errors, []);
});

test('legacy indicator preferences migrate to a daily baseline and a corrupt new version falls back safely', async t => {
  const legacy = { overlays: ['sma', 'regression', 'vwma'], periods: [20], regressionPeriod: 30, regressionPeriod2: 60, vwmaPeriods: [10], subIndicator: 'rsi', colorMode: 'previousHigh' };
  const storage = { 'kline30.chart-indicators.v1': JSON.stringify(legacy), 'kline30.chart-indicators.v3': '{broken' };
  const ui = setup(t, allTimeframesFixture, null, storage), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  assert.equal($('.indicator-periods').value, '160');
  assert.equal($('.indicator-regression-period').value, '240');
  assert.equal($('.indicator-vwma-periods').value, '80');
  const migrated = JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  assert.equal(migrated.version, 3);
  assert.deepEqual(migrated.dailyParameters.ma.periods, [20]);
  assert.deepEqual(migrated.periodOverrides, {});
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v1'), JSON.stringify(legacy));
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'previousHigh');
  assert.deepEqual(ui.errors, []);
});

test('long minute lookbacks show warm-up notices and accept values beyond the old limit', async t => {
  const ui = setup(t, allTimeframesFixture), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  $('.main-indicator-select').value = 'regression'; $('.main-indicator-select').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.sub-indicator-select').value = 'trix'; $('.sub-indicator-select').dispatchEvent(new window.Event('change', { bubbles: true }));
  $(`.chart-period-button[data-period="${'5'}"]`).click();
  await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === '5' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal($('.indicator-regression-period').value, '960');
  assert.equal($('.indicator-regression-period-2').value, '2880');
  assert.match($('.indicator-legend').textContent, /历史样本不足/);
  assert.ok($('[data-sub-empty="trix"]'));
  $('.indicator-regression-period').value = '300'; $('.indicator-regression-period-2').value = '12000';
  const input = $('[data-parameter-group="trix"][data-parameter-field="period"]');
  input.value = '5'; $('[data-parameter-group="trix"][data-parameter-field="signal"]').value = '3';
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await waitFor(() => $('[data-main-indicator="regression"]')?.getAttribute('d').startsWith('M'));
  const saved = JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  assert.deepEqual(saved.periodOverrides['5'].regression, { period: 300, period2: 12000 });
  assert.match($('.indicator-legend').textContent, /回归300/);
  assert.match($('.sub-indicator-description').textContent, /5.*3/);
  assert.deepEqual(ui.errors, []);
});

test('checkboxes keep chart shortcuts active and native sliders and text editing retain their own keys', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const press = (target, key) => {
    const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const checkbox = $('.record-enabled');
  checkbox.click(); checkbox.focus();
  assert.equal(press(checkbox, 'ArrowRight'), true);
  assert.equal($('.tooltip').dataset.pinned, 'true');
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  checkbox.focus();
  assert.equal(press(checkbox, ' '), false);
  assert.equal(press(checkbox, 'm'), true);
  assert.equal($('.main-indicator-select').value, 'sma');
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.zoom-size').textContent === '5 / 10 天');
  const slider = $('.date-slider'); slider.focus();
  for (const key of ['ArrowRight', 'ArrowUp', 'Home', 'End', 'PageDown']) assert.equal(press(slider, key), false);
  assert.equal(press(slider, 'i'), true);
  assert.equal($('.sub-indicator-select').value, 'obv');
  assert.equal(window.document.activeElement, slider);
  assert.equal(press(slider, 'Escape'), true);
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  const richText = window.document.createElement('div'); richText.setAttribute('contenteditable', 'true');
  const child = window.document.createElement('span'); richText.append(child); window.document.body.append(richText);
  const before = $('.main-indicator-select').value;
  assert.equal(press(child, 'm'), false); assert.equal($('.main-indicator-select').value, before);
  assert.equal(press($('#stock-search'), 'm'), false);
  assert.deepEqual(ui.errors, []);
});

test('mouse analysis tabs and date slider release return to chart shortcuts while keyboard navigation stays native', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const press = key => {
    const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    window.document.activeElement.dispatchEvent(event); return event.defaultPrevented;
  };
  const tab = $('.analysis-tab[data-analysis="gaps"]');
  tab.focus(); tab.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }));
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(press('ArrowUp'), true);
  await waitFor(() => $('.zoom-size').textContent === '7 / 10 天');
  assert.equal(press('ArrowRight'), true);
  assert.equal($('.tooltip').dataset.pinned, 'true');
  assert.equal(press('ArrowRight', $('.chart-scroll'), { keyCode: 0, isComposing: false }), true);
  assert.equal($('.analysis-tab[aria-selected="true"]').dataset.analysis, 'gaps');
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.zoom-size').textContent === '5 / 10 天');
  const slider = $('.date-slider'); slider.focus();
  assert.equal(press('ArrowRight'), false);
  assert.equal(window.document.activeElement, slider);
  slider.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, button: 0 }));
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(press('ArrowUp'), true);
  await waitFor(() => $('.zoom-size').textContent === '3 / 10 天');
  tab.focus(); press('ArrowRight');
  assert.equal(window.document.activeElement.dataset.analysis, 'slots');
  assert.equal(press('Escape'), true);
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(press('ArrowLeft'), true);
  assert.equal($('.analysis-tab[aria-selected="true"]').dataset.analysis, 'slots');
  assert.deepEqual(ui.errors, []);
});

test('index dropdown pointer changes and Enter confirmation restore chart keys without stealing newer focus or input keys', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const press = (target, key, type = 'keydown') => {
    const event = new window.KeyboardEvent(type, { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const category = $('.marker-index-category'); $('.marker-index-picker').open = true;
  category.focus(); category.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
  category.value = '沪市指数'; category.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(press($('.chart-scroll'), 'i'), true);
  assert.equal($('.sub-indicator-select').value, 'obv');
  category.focus();
  assert.equal(press(category, 'ArrowDown'), false);
  category.value = '深市指数'; category.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.activeElement, category);
  press(category, 'Enter', 'keyup');
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(press($('.chart-scroll'), 'm'), true);
  assert.equal($('.main-indicator-select').value, 'sma');
  category.focus(); category.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
  $('#stock-search').focus();
  category.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.activeElement, $('#stock-search'));
  const input = $('.indicator-periods'); input.focus(); input.value = '3,7';
  press(input, 'Enter', 'keyup'); assert.equal(window.document.activeElement, input);
  category.focus(); $('#shortcuts-enabled').checked = false;
  press(category, 'Enter', 'keyup'); assert.equal(window.document.activeElement, category);
  $('#shortcuts-enabled').checked = true;
  assert.deepEqual(ui.errors, []);
});

test('Escape exits keyboard indicator and period groups before candle navigation', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const press = key => {
    const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    window.document.activeElement.dispatchEvent(event); return event.defaultPrevented;
  };
  for (const selector of ['.main-indicator-button[data-main-mode="sma"]', '.sub-indicator-button[data-sub-mode="rangeReturn"]',
    '.candle-color-button[data-color-mode="previousLow"]', '.chart-period-button[data-period="30"]']) {
    $(selector).focus(); $(selector).click();
    assert.equal(press('Escape'), true);
    assert.equal(window.document.activeElement, $('.chart-scroll'));
    assert.equal(press('ArrowRight'), true);
    assert.equal($('.tooltip').dataset.pinned, 'true');
    assert.equal($('.chart-period-button[aria-pressed="true"]').dataset.period, '30');
  }
  assert.deepEqual(ui.errors, []);
});

test('mouse indicator and period choices return to chart keys while keyboard choices keep group focus', async t => {
  const ui = setup(t, allTimeframesFixture), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const mouse = selector => { const button = $(selector); button.focus(); button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 })); };
  const press = key => window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  mouse('.main-indicator-button[data-main-mode="sma"]');
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  press('ArrowUp'); await waitFor(() => $('.zoom-size').textContent === '7 / 10 天');
  assert.equal($('.main-indicator-select').value, 'sma');
  mouse('.chart-period-button[data-period="day"]');
  await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === 'day' && window.document.activeElement === $('.chart-scroll'));
  press('ArrowRight');
  assert.equal($('.tooltip').dataset.pinned, 'true');
  assert.equal($('.chart-period-button[aria-pressed="true"]').dataset.period, 'day');
  $('.chart-period-button[data-period="day"]').focus(); press('ArrowRight');
  await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === 'week' && window.document.activeElement === $('.chart-period-button[data-period="week"]'));
  $('.main-indicator-button[data-main-mode="gmma"]').focus(); press('ArrowRight');
  assert.equal(window.document.activeElement.dataset.mainMode, 'regression');
  assert.equal($('.main-indicator-select').value, 'regression');
  assert.deepEqual(ui.errors, []);
});

test('pointer select choices return to the chart and Escape exits keyboard editing without applying drafts', async t => {
  const ui = setup(t, allTimeframesFixture), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const press = (target, key) => {
    const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const select = $('.main-indicator-select'); select.focus();
  select.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
  select.value = 'sma'; select.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  select.focus();
  assert.equal(press(select, 'ArrowDown'), false);
  select.value = 'ema'; select.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.activeElement, select);
  assert.equal(press(select, 'm'), false);
  assert.equal(press(select, 'Escape'), true);
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  $('.parameter-edit').click();
  const input = $('.indicator-periods'), saved = window.localStorage.getItem('kline30.chart-indicators.v3');
  input.value = '7,13'; input.dispatchEvent(new window.Event('input', { bubbles: true })); input.focus();
  assert.equal(press(input, 'ArrowRight'), false);
  assert.equal(press(input, 'Escape'), true);
  assert.equal(input.value, '7,13');
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), saved);
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  const adjustment = $('#adjustment'); adjustment.focus();
  adjustment.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
  adjustment.value = 'none'; adjustment.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && window.document.activeElement === $('.chart-scroll'));
  assert.deepEqual(ui.errors, []);
});

test('finishing a pointer period request preserves any newer editing focus', async t => {
  let release;
  const ui = setup(t, req => {
    if (req.route === '/api/stocks/000001' && new URL(req.url, 'http://localhost').searchParams.get('period') === 'day')
      return new Promise(resolve => { release = () => resolve(allTimeframesFixture(req)); });
    return allTimeframesFixture(req);
  }), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const button = $('.chart-period-button[data-period="day"]'); button.focus();
  button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }));
  await waitFor(() => release);
  $('#stock-search').focus(); $('#stock-search').value = '保留输入';
  release();
  await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === 'day' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal(window.document.activeElement, $('#stock-search'));
  assert.equal($('#stock-search').value, '保留输入');
  assert.deepEqual(ui.errors, []);
});

test('indicator and layout hotkeys cycle both ways and respect editing, dialogs, repeats and mobile focus', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-svg'));
  const press = (key, options = {}, target = window.document) => {
    const event = new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const settings = () => JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  press('m'); assert.equal($('.main-indicator-select').value, 'sma');
  press('m', { repeat: true }); assert.equal($('.main-indicator-select').value, 'sma');
  press('M', { shiftKey: true }); assert.equal($('.main-indicator-select').value, 'none');
  press('i'); assert.equal($('.sub-indicator-select').value, 'obv');
  press('I', { shiftKey: true }); assert.equal($('.sub-indicator-select').value, 'volume');
  press('c'); assert.equal(settings().colorMode, 'previousLow');
  press('C', { shiftKey: true }); assert.equal(settings().colorMode, 'previousClose');
  press('d'); assert.equal($('.record-enabled').checked, false);
  press('d'); assert.equal($('.record-enabled').checked, true);
  press('f'); assert.equal($('#favorite-current').getAttribute('aria-pressed'), 'true');
  press('f'); assert.equal($('#favorite-current').getAttribute('aria-pressed'), 'false');
  const saved = window.localStorage.getItem('kline30.chart-indicators.v3');
  for (const target of [$('#stock-search'), $('.main-indicator-select'), $('.indicator-periods'), $('.date-pan')]) {
    if (!target) continue;
    for (const key of ['m', 'c', '1', 'ArrowUp', 'PageDown', 's']) assert.equal(press(key, {}, target), false);
  }
  for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }, { keyCode: 229 }]) assert.equal(press('m', options), false);
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), saved);
  press('F1'); assert.equal($('#shortcut-help').open, true);
  press('m'); press('s'); assert.equal($('.main-indicator-select').value, 'none'); assert.equal($('#chart-tools').hidden, false);
  $('#close-shortcuts').click();
  press('l'); press('s'); assert.equal($('#stock-navigation').hidden, true); assert.equal($('#chart-tools').hidden, true);
  press('s', { repeat: true }); assert.equal($('#chart-tools').hidden, true);
  press('l'); press('s'); assert.equal($('#stock-navigation').hidden, false); assert.equal($('#chart-tools').hidden, false);
  $('#shortcuts-enabled').checked = false; press('d'); assert.equal($('.record-enabled').checked, true);
  $('#shortcuts-enabled').checked = true;
  press('v'); assert.equal($('#app').hidden, true);
  press('m'); assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), saved);
  press('v'); assert.equal($('#app').hidden, false);
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  press('s'); assert.equal($('#chart-tools').getAttribute('aria-modal'), 'true');
  assert.equal(window.document.activeElement.dataset.closeSidebar, 'right');
  press('s', {}, window.document.activeElement); assert.equal($('#chart-tools').hidden, true);
  assert.equal(window.document.activeElement.id, 'toggle-right-sidebar');
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('physical chart shortcuts work through IME Process events while composing in editors remains native', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-svg'));
  const press = (code, target = $('.chart-scroll'), options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key: 'Process', code, keyCode: 229, isComposing: true, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  assert.equal(press('KeyM'), true);
  assert.equal($('.main-indicator-select').value, 'sma');
  assert.equal(press('KeyI'), true);
  assert.equal($('.sub-indicator-select').value, 'obv');
  assert.equal(press('ArrowRight'), true);
  assert.equal($('.tooltip').dataset.pinned, 'true');
  assert.equal(press('KeyC', $('.record-enabled')), true);
  for (const target of [$('#stock-search'), $('.main-indicator-select'), $('.indicator-periods')]) {
    const settings = window.localStorage.getItem('kline30.chart-indicators.v3');
    assert.equal(press('KeyM', target), false);
    assert.equal(press('ArrowRight', target), false);
    assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), settings);
  }
  assert.equal(press('KeyM', $('.chart-scroll'), { ctrlKey: true }), false);
  $('#shortcuts-enabled').checked = false;
  assert.equal(press('KeyM'), false);
  assert.deepEqual(ui.errors, []);
});

test('keyboard control starts enabled despite old disabled preferences, can pause for the session and retains drafts when resumed', async t => {
  const ui = setup(t, undefined, null, { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, shortcutsEnabled: false }) }), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('#resume-chart-shortcuts').textContent === '键盘控制：已开启');
  assert.equal($('#shortcuts-enabled').checked, true);
  assert.equal($('#resume-chart-shortcuts').textContent, '键盘控制：已开启');
  $('#shortcuts-enabled').checked = false;
  $('#shortcuts-enabled').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('#resume-chart-shortcuts').textContent.includes('未启用'));
  $('#resume-chart-shortcuts').click();
  assert.equal($('#shortcuts-enabled').checked, true);
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  $('.main-indicator-button[data-main-mode="sma"]').click();
  $('.parameter-edit').click();
  const input = $('.indicator-periods'); input.value = '7,13'; input.focus();
  await waitFor(() => $('#resume-chart-shortcuts').textContent.includes('继续'));
  $('#resume-chart-shortcuts').click();
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(input.value, '7,13');
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).dailyParameters.ma.periods, [5, 10, 20, 60]);
  $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  assert.equal($('.tooltip').dataset.pinned, 'true');
  $('#shortcuts-enabled').checked = false;
  $('#shortcuts-enabled').dispatchEvent(new window.Event('change', { bubbles: true }));
  const persisted = savedPreferences(ui);
  assert.equal(Object.hasOwn(JSON.parse(persisted['kline30.page-preferences.v1']), 'shortcutsEnabled'), false);
  const reloaded = setup(t, undefined, null, persisted), q = reloaded.$;
  await waitFor(() => q('#app').getAttribute('aria-busy') === 'false' && q('#resume-chart-shortcuts').textContent === '键盘控制：已开启');
  assert.equal(q('#shortcuts-enabled').checked, true);
  q('.chart-scroll').dispatchEvent(new reloaded.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  assert.equal(q('.tooltip').dataset.pinned, 'true');
  assert.deepEqual(ui.errors, []); assert.deepEqual(reloaded.errors, []);
});

test('missing 10:00 candles remain gray and short indicator history shows an explicit empty state', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? Promise.resolve(jsonResponse({ ...stocks[0],
    bars: [[dates[0], '10:30', 10, 11, 9, 10.5, 100], [dates[0], '11:00', 10.5, 12, 10, 11, 100]],
    previousCloses: { [dates[0]]: { date: `${year}-01-02`, close: 10 } }, meta: {} })) : undefined);
  const { $, window } = ui;
  await waitFor(() => $('[data-candle-body-index="0"]'));
  for (const mode of ['firstHigh', 'firstLow']) {
    $(`.candle-color-button[data-color-mode="${mode}"]`).click();
    await waitFor(() => $('[data-candle-body-index="0"]').dataset.colorReferenceKind === mode);
    assert.equal($('[data-candle-body-index="0"]').getAttribute('fill'), '#91a1b8');
    assert.equal($('[data-volume-bar-index="0"]').getAttribute('stroke'), '#91a1b8');
    assert.equal($('[data-first-bar-reference-day]'), null);
    $('[data-bar-index="0"]').dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
    assert.match($('.tooltip').textContent, /配色基准：首根.*缺失（灰色）/);
  }
  $('.sub-indicator-button[data-sub-mode="macd"]').click();
  await waitFor(() => $('[data-sub-empty="macd"]'));
  assert.match($('[data-sub-empty]').textContent, /样本不足/);
  assert.equal(window.document.querySelectorAll('[data-sub-histogram-index]').length, 0);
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
