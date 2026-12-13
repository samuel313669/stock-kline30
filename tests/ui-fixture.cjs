/* Shared browser fixtures; each UI test file runs in a separate Node process. */
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const indicators = require('../frontend/chart-indicators.js');
const indicatorParameters = require('../frontend/indicator-parameters.js');
const { baselineResult } = require('./baseline-stats-fixture.cjs');
// Preserve the old single-volume fixture; multi-pane tests provide explicit v4 settings.
const legacyChartDefaults = () => {
  const { subPanes, activeSubPane, ...settings } = indicators.defaults();
  return { ...settings, version: 3, subIndicator: 'volume' };
};
const currentBarDefaults = () => ({ 'kline30.chart-indicators.v3': JSON.stringify({ ...legacyChartDefaults(), periodOverrides: { '30': indicatorParameters.defaults() } }) });

function allTimeframesFixture(req) {
  if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return;
  const stock = stocks.find(stock => stock.key === req.route.split('/')[3]);
  const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
  const basePeriod = period === 'cycle' ? new URL(req.url, 'http://localhost').searchParams.get('basePeriod') || '30' : period;
  const slots = ['day', 'week', 'month'].includes(basePeriod) ? ['15:00'] : [570, 780].flatMap(start =>
    Array.from({ length: 120 / Number(basePeriod) }, (_, i) => start + (i + 1) * Number(basePeriod)).map(end => `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`));
  const baseBars = dates.flatMap((date, day) => slots.map((time, i) => [date, time, 10 + day, 11 + day, 9 + day, 10.5 + day + i * .01, 100]));
  if (period === 'cycle') {
    const rows = [baseBars.slice(0, 1), baseBars.slice(1)].filter(group => group.length);
    const cycles = Object.fromEntries(rows.map((group, i) => [group.at(-1)[0] + ' ' + group.at(-1)[1], {
      start: group[0][0] + ' ' + group[0][1], labelStart: group[0][0] + ' ' + group[0][1], end: group.at(-1)[0] + ' ' + group.at(-1)[1],
      sourceCount: group.length, observedCount: group.length, missingCount: 0, direction: i ? 1 : null,
      confirmedAt: i ? null : baseBars[1][0] + ' ' + baseBars[1][1], forming: Boolean(i)
    }]));
    const cycleContext = { reference: new URL(req.url, 'http://localhost').searchParams.get('reference') || stock.key, basePeriod,
      basis: new URL(req.url, 'http://localhost').searchParams.get('basis') || 'close', adjust: 'none', signature: 'fixture-cycle' };
    return jsonResponse({ ...stock, baseBars, cycles, cycleContext, bars: rows.map(group => [group.at(-1)[0], group.at(-1)[1], group[0][2], Math.max(...group.map(row => row[3])), Math.min(...group.map(row => row[4])), group.at(-1)[5], group.reduce((sum, row) => sum + row[6], 0)]), meta: { period, basePeriod } });
  }
  return jsonResponse({ ...stock, bars: baseBars, meta: { period } });
}

const project = path.resolve(__dirname, '..', 'frontend');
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

async function waitFor(check, message = 'UI did not settle', timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

function closeFixture(holder) {
  holder.window.close();
  holder.window = null;
}

function setup(t, intercept, markerSettings = { enabled: true, boardIds: ['sz:399006', 'sh:000680'], thresholds: {
  up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: false, value: 5 }
} }, savedStorage = {}, { initialStrategyRun = false, freshChart = false, freshView = false } = {}) {
  const dom = new JSDOM(fs.readFileSync(path.join(project, 'index.html'), 'utf8'), {
    url: 'http://127.0.0.1:8765', runScripts: 'outside-only', pretendToBeVisual: true
  });
  t.after(closeFixture.bind(null, { window: dom.window }));
  const { window } = dom, requests = [], errors = [], downloads = [];
  if (!freshView) {
    window.__kline30DefaultView = 'chart';
  }
  const quoteJobs = new Map();
  window.innerWidth = 1440;
  // Existing chart tests isolate their own feature; event tests explicitly enable announcements.
  window.localStorage.setItem('kline30.stock-event-markers.v1', JSON.stringify({ enabled: false, up: true, down: true }));
  // Most existing feature tests exercise an upgraded single-volume chart.
  if (!freshChart && !Object.keys(savedStorage).some(key => key.startsWith('kline30.chart-indicators.'))) {
    window.localStorage.setItem('kline30.chart-indicators.v3', JSON.stringify(legacyChartDefaults()));
  }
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
    else if (route === '/api/bank-resonance') value = bankResonanceEmpty();
    else if (route === '/api/quotes/calendar') value = { dates, asOf: `${year}-10-17T16:00:00+08:00` };
    else if (route === '/api/quotes/patterns') value = {
      date: dates.at(-1), asOf: `${dates.at(-1)}T15:00:00+08:00`, window: body.window || 60, adjust: body.adjust || 'qfq',
      rows: (body.codes || []).map(item => {
        const key = typeof item === 'string' ? item : item?.key;
        if (key === '000001') return { key, status: 'candidate', matched: true, type: 'rounding-bottom', label: '圆弧底', side: 'bottom', fitPct: 91.2, depthPct: 16.4, recoveryPct: 102.0, bottomWidthPct: 34.0, reason: '模拟圆弧底候选' };
        return { key, status: 'none', matched: false, type: null, label: '未命形态', side: null, fitPct: null, depthPct: null, recoveryPct: null, bottomWidthPct: null, reason: '未达到形态拟合规则' };
      })
    };
    else if (route === '/api/quotes/analysis/jobs') {
      const id = 'quotes-' + quoteJobs.size;
      value = { id, status: 'complete', total: body.codes.length, completed: body.codes.length, date: body.date === 'latest' ? dates.at(-1) : body.date,
        rows: body.codes.map(({ key }) => ({ key, missing: {} })) };
      quoteJobs.set(id, value);
    }
    else if (route.startsWith('/api/quotes/analysis/jobs/')) {
      const id = route.split('/')[5], job = quoteJobs.get(id) || { total: 0, completed: 0, rows: [] };
      const offset = Number(new URL(url, window.location.href).searchParams.get('offset') || 0);
      value = { ...job, status: route.endsWith('/cancel') ? 'cancelled' : 'complete', rows: job.rows.slice(offset, offset + 300) };
    }
    else if (route === '/api/stock-events/jobs') value = { id: 'events-' + body.key, key: body.key, status: 'complete',
      events: [], processed: 0, total: 0, coverageComplete: true, lastUpdated: null };
    else if (route === '/api/stock-comparison/baseline-stats') value = baselineResult(body);
    else if (route === '/api/stock-comparison/recent') value = comparisonRecentResult(body);
    else if (/\/strategy-context$/.test(route)) {
      const query = new URL(url, window.location.href).searchParams, anchor = query.get('anchorDate');
      const bars = Array.from({ length: 300 }, (_, i) => [new Date(Date.parse(anchor + 'T00:00:00Z') - (299 - i) * 86400000).toISOString().slice(0, 10), '15:00', 20, 22, 18, 20 + Math.sin(i / 5), 1000]);
      value = { ...require('./trading-fixture.cjs').referenceDataFor(bars), key: route.split('/')[3], period: query.get('period'), anchorDate: anchor, adjustment: query.get('adjust') };
    }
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
    else if (route === '/api/market-stats/query') {
      const slotMatrix = stocks.map((stock, idx) => ({
        key: stock.key, code: stock.code, name: stock.name,
        slots: Object.fromEntries(times.map((slot, sIdx) => {
          if (idx === 1 && slot === '15:00') return [slot, null];
          const avgReturn = Number((((idx === 0 ? 0.65 : -0.35) + (sIdx % 3 - 1) * 0.25)).toFixed(2));
          const upRate = avgReturn > 0 ? 65 : avgReturn < 0 ? 35 : 50;
          return [slot, { slot, count: 20, up: Math.round(upRate / 5), down: 20 - Math.round(upRate / 5), flat: 0,
            upRate, avgReturn, avgAmplitude: Number((1.1 + sIdx * 0.15).toFixed(2)), avgVolume: 100, totalVolume: 2000 }];
        }))
      }));
      value = {
        version: 'v1', start: body.start || dates[0], end: body.end || dates.at(-1), calendarEnd: dates.at(-1),
        tradingDays: 10, summary, coverage, page: 1, pageSize: 60, total: 2,
        ranking: stocks.map(stock => ({ ...stock, ...summary[0] })), slotMatrix, dataMeta: { updatedAt: dates.at(-1) }
      };
    }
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
  let restoredTrading = false;
  try { restoredTrading = JSON.parse(savedStorage['kline30.page-preferences.v1'] || 'null')?.view === 'trading'; } catch { /* Exercise malformed preferences in the app. */ }
  for (const script of window.document.querySelectorAll('script[src]')) {
    // Feature tests use an idle editor; startup tests opt into the real automatic batch.
    if (script.getAttribute('src') === 'app.js' && !initialStrategyRun && restoredTrading) {
      const create = window.createTradingSystem;
      window.createTradingSystem = options => {
        const system = create(options), activate = system.activate; let firstActivation = true;
        system.activate = (value, options = {}) => {
          const initial = firstActivation; firstActivation = false;
          return activate(value, initial ? { ...options, runAll: false } : options);
        };
        return system;
      };
    }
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
const bankResonanceGroups = () => ({
  'bank-resonance': { id: 'bank-resonance', name: '银行共振60+', indexKey: 'index-custom-equal-bank-resonance', count: 0, codes: [], members: [] },
  'bank-opposite': { id: 'bank-opposite', name: '银行反向60+', indexKey: 'index-custom-equal-bank-opposite', count: 0, codes: [], members: [] },
  'bank-remainder': { id: 'bank-remainder', name: '银行其余', indexKey: 'index-custom-equal-bank-remainder', count: 0, codes: [], members: [] }
});
const bankResonanceEmpty = () => ({
  generated: false, status: 'empty', algorithmVersion: 1, refreshThresholdPct: 60, groups: bankResonanceGroups(),
  indices: [
    ['resonance', '银行共振60+ · 等权'], ['opposite', '银行反向60+ · 等权'], ['remainder', '银行其余 · 等权']
  ].map(([id, name]) => ({ id: `index-custom-equal-bank-${id}`, key: `index-custom-equal-bank-${id}`,
    name, code: null, exchange: null, category: '自定义', synthetic: true, custom: true, generated: false,
    calculationMethod: 'equal', industryLevel: '自定义共振', memberTotal: 0, hasDailyData: false, hasMinuteData: false })),
  job: null
});
const tradingEngine = require('../frontend/trading-engine.js');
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
    'kline30.trading-system.v1': JSON.stringify({ version: 1, draft: strategy, records: [], ranges: {}, search: { ...tradingEngine.searchDefaults(), riskMode: 'current' } }) };
}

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

function chipResponse(req, rows = [ `${year}-01-02`, ...dates ].map((date, i) => ({ date,
  cost5: 8 + i * .1, cost50: 10 + i * .1, cost95: 12 + i * .1, average: 10.5 + i * .1 }))) {
  const query = new URL(req.url, 'http://localhost').searchParams;
  const source = query.get('source') || 'local';
  return jsonResponse({ key: req.route.split('/')[3], rows, meta: { source: source === 'local' ? '通达信本地成交量分布估算' : 'Tushare cyq_perf',
    sourceMode: source, estimated: source === 'local', lookback: Number(query.get('lookback')), adjust: query.get('adjust'),
    anchorDate: query.get('anchorDate'), dataEnd: rows.at(-1)?.date, fetchedAt: new Date().toISOString(), cache: false } });
}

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
  const conditionsFor = source => {
    const board = markerBoards.find(board => board.id === source.boardId);
    const category = board?.category?.startsWith('行业') ? '行业' : board?.category;
    return body.boardThresholds?.[source.boardId] || body.categoryThresholds?.[category] || thresholds;
  };
  const matches = source => Object.entries({ up: source.change, down: -source.change, amplitude: source.amplitude })
    .filter(([key, value]) => conditionsFor(source)[key] !== null && conditionsFor(source)[key] !== undefined && value > conditionsFor(source)[key]).map(([key]) => key);
  return { start: body.start, end: body.end, markers: events.filter(event => (!body.start || event.date >= body.start) && (!body.end || event.date <= body.end))
    .map(event => ({ ...event, sources: event.sources.filter(source => body.boardIds.includes(source.boardId) && matches(source).length)
    .map(source => ({ ...source, reasons: matches(source), thresholds: conditionsFor(source) })) })).filter(event => event.sources.length),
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

function comparisonRecentResult(body) {
  const end = body.endDate || dates.at(-1);
  const earlier = offset => new Date(Date.parse(end + 'T00:00:00Z') - offset * 86400000).toISOString().slice(0, 10);
  const spans = { recent3: [3, 0], recent6: [6, 0], recent10: [10, 0], recent20: [20, 0], days6to10: [10, 5], days11to20: [20, 10] };
  const future = { future1: 1, future3: 3, future5: 5, future10: 10, future20: 20 };
  const later = offset => new Date(Date.parse(end + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
  return { days: body.days, adjust: body.adjust, start: earlier(body.days), end, calendar: '测试日历',
    ...(body.includeRanges ? { ranges: Object.fromEntries(Object.entries(spans).map(([name, [far, near]]) =>
      [name, { start: earlier(far), end: earlier(near), days: far - near }])) } : {}),
    ...(body.includeFuture ? { forwardRanges: Object.fromEntries(Object.entries(future).map(([name, distance]) =>
      [name, { start: end, end: later(distance), days: distance }])) } : {}),
    rows: body.codes.map(key => ({ key, returnPct: key === '000001' ? 5 : -3, reason: '', meta: {},
      ...(body.includeRanges ? { ranges: Object.fromEntries(Object.keys(spans).map(name => [name, { returnPct: key === '000001' ? 5 : -3, reason: '' }])) } : {}),
      ...(body.includeFuture ? { forwardRanges: Object.fromEntries(Object.keys(future).map(name => [name, { returnPct: key === '000001' ? 2 : null, reason: key === '000001' ? '' : '后续行情缺失' }])) } : {}) })) };
}

module.exports = { fs, path, JSDOM, indicators, indicatorParameters, currentBarDefaults, allTimeframesFixture, comparisonRecentResult, project, times, year, dates, stocks, summary, coverage, overallSummary, dailySummary, indices, waitFor, setup, markerBoards, jsonResponse, bankResonanceEmpty, bankResonanceGroups, tradingEngine, tradingFixture, tradingStorage, rangeReturnFixture, chipResponse, markerPayload, referenceFixture, setMarkerThresholds, savedPreferences };
