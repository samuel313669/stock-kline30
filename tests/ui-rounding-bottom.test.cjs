const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { waitFor, comparisonRecentResult } = require('./ui-fixture.cjs');

const preferenceKey = 'kline30.stock-comparison-rounding-window.v1';
const dates = Array.from({ length: 80 }, (_, i) => new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10) + ' 15:00');

function shape(body, status = 'candidate') {
  const timeline = body.roundingTimeline || body.timeline.slice(-(body.roundingWindow || 60));
  const window = body.roundingWindow || 60, enough = timeline.length === window;
  return { algorithmVersion: 1, status: enough ? status : 'unavailable', matched: enough && ['candidate', 'breakout'].includes(status),
    window, points: timeline.length, validPoints: timeline.length, startAt: timeline[0], endAt: timeline.at(-1),
    bottomAt: timeline[Math.floor(timeline.length / 2)], fitPct: 96, depthPct: 12, recoveryPct: 95, bottomWidthPct: 35,
    reason: enough ? '价格形态候选，需结合量能观察。' : '已加载历史不足。' };
}

function turning(body, type = 'rounding-bottom', stage = 'candidate') {
  const base = shape(body), side = type?.endsWith('-top') ? 'top' : 'bottom';
  const timeline = body.roundingTimeline || body.timeline.slice(-(body.roundingWindow || 60));
  const status = base.points < base.window ? 'unavailable' : type ? stage : 'none';
  const count = type?.startsWith('double-') ? 3 : type?.startsWith('triple-') || type?.startsWith('head-shoulders-') ? 5 : 1;
  const patterns = ['candidate', 'breakout'].includes(status) ? [{ type, label: 'ignored backend label', side, stage,
    fitPct: 96, amplitudePct: 12, recoveryPct: 90, levelDistancePct: (side === 'bottom' ? 1 : -1) * (stage === 'breakout' ? 1 : -1),
    reason: '价格几何候选，未验证量能。', keyPoints: Array.from({ length: count }, (_, i) => ({
      at: timeline[Math.floor((i + 1) * (timeline.length - 1) / (count + 1))],
      role: i % 2 === 0 ? side === 'bottom' ? 'low' : 'high' : side === 'bottom' ? 'high' : 'low'
    })) }] : [];
  return { algorithmVersion: 1, status, matched: patterns.length > 0, window: base.window, points: base.points,
    validPoints: base.validPoints, startAt: base.startAt, endAt: base.endAt, type: patterns[0]?.type || null,
    side: patterns[0]?.side || null, patterns, reason: '收盘价形态候选。' };
}

function result(body) {
  return { baselineAt: body.curveMode === 'rolling' ? null : body.baselineAt || body.timeline[0], series: body.codes.map(key => ({ key,
    segments: [body.timeline.map((_, i) => [i, i / 10])], count: body.timeline.length, missing: 0,
    lastAt: body.timeline.at(-1), lastPct: (body.timeline.length - 1) / 10, sampled: false, meta: {},
    roundingBottom: shape(body), turningPattern: turning(body) })), issues: [] };
}

function setup(t, { intercept, saved, count = 1 } = {}) {
  const dom = new JSDOM('<section id="comparison"></section>', { url: 'http://localhost/', runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  if (saved !== undefined) window.localStorage.setItem(preferenceKey, JSON.stringify(saved));
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  window.HTMLCanvasElement.prototype.getContext = () => drawing;
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.Element.prototype.getBoundingClientRect = () => ({ width: 1100, height: 420, left: 0, top: 0 });
  for (const file of ['comparison-baseline-stats.js', 'stock-comparison.js', 'comparison-stats.js']) window.eval(fs.readFileSync(path.join(__dirname, '..', 'frontend', file), 'utf8'));
  const rows = Array.from({ length: count }, (_, i) => ({ key: String(i).padStart(6, '0'), code: String(i).padStart(6, '0') + '.SH', name: '对象' + i }));
  const context = { stockKey: rows[0].key, stockName: '参考股票', period: 'day', periodLabel: '日线', adjust: 'none',
    timeline: dates.slice(50, 60), fullTimeline: dates.filter((_, i) => i % 2), calculationTimeline: dates };
  const root = window.document.querySelector('#comparison'), requests = [];
  const module = window.createStockComparison({ root, initialKey: rows[0].key, getContext: () => context,
    getScope: () => ({ stocks: rows, label: '测试对象' }), onAdjustWindow: () => {},
    initialComparisonStats: { ...window.ComparisonStats.defaults(), enabled: false },
    request: async (route, options) => {
      if (route === '/api/stock-comparison/recent') return comparisonRecentResult(options.body);
      requests.push(options);
      return intercept ? intercept(options) : result(options.body);
    } });
  t.after(() => { module.dispose(); window.close(); });
  return { window, root, context, module, requests, $: selector => root.querySelector(selector),
    overview: () => requests.filter(row => row.body.includeMarketCaps) };
}

async function ready(ui, count = 1) {
  await waitFor(() => ui.root.dataset.processed === String(count) && ui.root.getAttribute('aria-busy') === 'false');
}

test('rounding uses current-period history including hidden slots, excludes future bars, and renders evidence', async t => {
  const ui = setup(t); ui.module.activate(true); await ready(ui);
  assert.deepEqual(Array.from(ui.overview()[0].body.roundingTimeline), dates.slice(0, 60));
  assert.equal(ui.overview()[0].body.roundingWindow, 60);
  assert.equal(ui.$('[data-comparison-rounding-heading]').textContent, '弧形底部（60根）');
  assert.equal(ui.$('[data-comparison-turning-heading]').textContent, '顶底特征（60根）');
  assert.equal(ui.$('[data-comparison-turning-pattern]').dataset.turningType, 'rounding-bottom');
  const cell = ui.$('[data-comparison-rounding-bottom]');
  assert.equal(cell.dataset.roundingStatus, 'candidate');
  assert.match(cell.textContent, /弧底候选.*96.0%.*12.0%/);
  assert.match(cell.title, /最低收盘时点.*回升比例.*底部宽度/);
  assert.match(ui.$('[data-comparison-rounding-context]').textContent, /日K线.*隐藏时段.*光标移动不改变/);
  assert.match(ui.$('[data-comparison-rounding-context]').textContent, /当前服务仍使用旧版整段识别/);
  const before = cell.outerHTML;
  const patternBefore = ui.$('[data-comparison-turning-pattern]').outerHTML;
  await waitFor(() => ui.root.dataset.drawn === '1');
  ui.$('.comparison-focus').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(ui.$('[data-comparison-rounding-bottom]').outerHTML, before);
  assert.equal(ui.$('[data-comparison-turning-pattern]').outerHTML, patternBefore);
  assert.equal(ui.overview().length, 1);
});

test('valid counts apply on Enter, persist, and invalid drafts keep current results without requests', async t => {
  const ui = setup(t); ui.module.activate(true); await ready(ui);
  const input = ui.$('[data-comparison-rounding-window]'), button = ui.$('[data-comparison-rounding-apply]');
  for (const value of ['', '19', '3841', '20.5']) {
    input.value = value; button.click();
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.match(ui.$('[data-comparison-rounding-error]').textContent, /当前仍使用60根/);
    assert.equal(ui.overview().length, 1);
  }
  input.value = '30'; input.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await ready(ui);
  assert.equal(ui.overview().length, 2);
  assert.deepEqual(Array.from(ui.overview().at(-1).body.roundingTimeline), dates.slice(30, 60));
  assert.equal(ui.$('[data-comparison-rounding-heading]').textContent, '弧形底部（30根）');
  assert.equal(ui.$('[data-comparison-turning-heading]').textContent, '顶底特征（30根）');
  assert.equal(input.hasAttribute('aria-invalid'), false);
  assert.equal(ui.window.localStorage.getItem(preferenceKey), '30');
  button.click(); assert.equal(ui.overview().length, 2);
  const restored = setup(t, { saved: JSON.parse(ui.window.localStorage.getItem(preferenceKey)) });
  restored.module.activate(true); await ready(restored);
  assert.equal(restored.$('[data-comparison-rounding-window]').value, '30');
  assert.equal(restored.overview()[0].body.roundingWindow, 30);
});

test('shape absence, missing history, failed objects and malformed metadata cannot appear as negative judgments', async t => {
  const ui = setup(t, { count: 7, intercept(options) {
    const body = options.body, data = result(body);
    if (!body.includeMarketCaps) return data;
    data.series.forEach((row, i) => {
      if (i === 0) row.roundingBottom = shape(body, 'breakout');
      if (i === 1) row.roundingBottom = shape(body, 'none');
      if (i === 2) row.roundingBottom = { ...shape(body, 'unavailable'), validPoints: 59 };
      if (i === 3) delete row.roundingBottom;
      if (i === 4) row.roundingBottom.endAt = dates[60];
      if (i === 5) row.roundingBottom = { ...shape(body, 'none'), validPoints: 59 };
    });
    data.series = data.series.filter(row => row.key !== '000006');
    data.issues = [{ key: '000006', reason: '复权因子不足' }];
    return data;
  } });
  ui.module.activate(true); await ready(ui, 7);
  const cell = key => ui.$(`[data-comparison-row="${key}"] [data-comparison-rounding-bottom]`);
  assert.match(cell('000000').textContent, /价格突破/);
  assert.equal(cell('000001').textContent, '未识别');
  assert.match(cell('000002').textContent, /数据不足.*59\/60/);
  assert.equal(cell('000003').textContent, '待更新');
  assert.match(cell('000003').title, /重启后端/);
  for (const key of ['000004', '000005', '000006']) assert.equal(cell(key).textContent, '无法判断');
  assert.equal(cell('000006').title, '复权因子不足');
  const short = setup(t); delete short.context.calculationTimeline; delete short.context.fullTimeline;
  short.module.activate(true); await ready(short);
  assert.match(short.$('[data-comparison-rounding-bottom]').textContent, /数据不足.*10\/60/);
});

test('changing count cancels previous overview and ignores its late pattern response', async t => {
  const held = [];
  const ui = setup(t, { intercept(options) {
    return options.body.includeMarketCaps ? new Promise(resolve => held.push({ options, resolve })) : result(options.body);
  } });
  ui.module.activate(true); await waitFor(() => held.length === 1);
  ui.$('[data-comparison-rounding-window]').value = '40'; ui.$('[data-comparison-rounding-apply]').click();
  await waitFor(() => held.length === 2);
  assert.equal(held[0].options.signal.aborted, true);
  held[1].resolve(result(held[1].options.body)); await ready(ui);
  const current = ui.$('[data-comparison-rounding-bottom]').outerHTML;
  const patternCurrent = ui.$('[data-comparison-turning-pattern]').outerHTML;
  held[0].resolve(result(held[0].options.body)); await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(ui.$('[data-comparison-rounding-bottom]').outerHTML, current);
  assert.equal(ui.$('[data-comparison-turning-pattern]').outerHTML, patternCurrent);
  assert.match(ui.$('[data-comparison-rounding-heading]').textContent, /40根/);
});

test('history changes invalidate pattern requests and paging and filtering retain the correct column', async t => {
  const ui = setup(t, { count: 65 }); ui.module.activate(true); await ready(ui, 65);
  assert.equal(ui.root.querySelectorAll('[data-comparison-rounding-bottom]').length, 60);
  assert.equal(ui.root.querySelectorAll('[data-comparison-turning-pattern]').length, 60);
  ui.$('[data-comparison-next]').click();
  assert.equal(ui.root.querySelectorAll('[data-comparison-rounding-bottom]').length, 5);
  assert.equal(ui.root.querySelectorAll('[data-comparison-turning-pattern]').length, 5);
  const search = ui.$('[data-comparison-search]'); search.value = '000064'; search.dispatchEvent(new ui.window.Event('input'));
  assert.equal(ui.root.querySelectorAll('[data-comparison-rounding-bottom]').length, 1);
  assert.match(ui.$('[data-comparison-rounding-bottom]').textContent, /弧底候选/);
  const before = ui.overview().length;
  ui.context.calculationTimeline = dates.slice(30); ui.module.contextChanged(); await ready(ui, 65);
  assert.ok(ui.overview().length > before);
  assert.deepEqual(Array.from(ui.overview().at(-1).body.roundingTimeline), dates.slice(30, 60));
  assert.match(ui.$('[data-comparison-rounding-bottom]').textContent, /数据不足.*30\/60/);
  assert.match(ui.$('[data-comparison-turning-pattern]').textContent, /数据不足.*30\/60/);
});

test('ten named shapes show their correct side, candidate stage and directional price break', async t => {
  const types = ['rounding-bottom', 'rounding-top', 'v-bottom', 'v-top', 'double-bottom', 'double-top',
    'triple-bottom', 'triple-top', 'head-shoulders-bottom', 'head-shoulders-top'];
  const names = ['圆弧底', '圆弧顶', 'V形底', '倒V形顶', '双底（W底）', '双顶（M顶）', '三重底', '三重顶', '头肩底', '头肩顶'];
  const ui = setup(t, { count: 10, intercept(options) {
    const data = result(options.body);
    for (const row of data.series) {
      const index = Number(row.key);
      row.turningPattern = turning(options.body, types[index], index >= 4 ? 'breakout' : 'candidate');
    }
    return data;
  } });
  ui.module.activate(true); await ready(ui, 10);
  for (let i = 0; i < types.length; i++) {
    const cell = ui.$(`[data-comparison-row="${String(i).padStart(6, '0')}"] [data-comparison-turning-pattern]`);
    assert.equal(cell.dataset.turningType, types[i]);
    assert.match(cell.textContent, new RegExp(names[i].replace(/[（）]/g, '.')));
    assert.ok(cell.querySelector(i % 2 ? '.is-top' : '.is-bottom'));
    assert.match(cell.title, /关键时点.*\d{4}-\d{2}-\d{2}/);
    assert.match(cell.title, /拟合度.*形态幅度.*右侧恢复.*颈线/);
    if (i >= 4) assert.match(cell.textContent, i % 2 ? /价格下破/ : /价格上破/);
    else assert.match(cell.textContent, /候选/);
  }
});

test('missing history, old servers and malformed pattern details do not invalidate good curves or imply no pattern', async t => {
  const ui = setup(t, { count: 8, intercept(options) {
    const data = result(options.body);
    for (const row of data.series) {
      const index = Number(row.key), value = row.turningPattern;
      if (index === 0) delete row.turningPattern;
      if (index === 1) row.turningPattern = turning(options.body, null);
      if (index === 2) { value.status = 'unavailable'; value.type = null; value.side = null; value.matched = false; value.patterns = []; value.validPoints = 59; }
      if (index === 3) value.endAt = dates[60];
      if (index === 4) value.patterns[0].side = 'top';
      if (index === 5) value.patterns[0].stage = 'breakout';
      if (index === 6) value.patterns[0].keyPoints[0].at = 'future';
      if (index === 7) value.patterns[0].type = 'unknown';
    }
    return data;
  } });
  ui.module.activate(true); await ready(ui, 8);
  assert.equal(ui.root.dataset.participating, '8');
  const cell = index => ui.$(`[data-comparison-row="${String(index).padStart(6, '0')}"] [data-comparison-turning-pattern]`);
  assert.equal(cell(0).textContent, '待更新'); assert.match(cell(0).title, /重启后端/);
  assert.equal(cell(1).textContent, '未识别'); assert.match(cell(2).textContent, /数据不足.*59\/60/);
  for (let i = 3; i < 8; i++) assert.equal(cell(i).textContent, '无法判断');
});

test('multiple candidates retain their primary label, describe alternatives and escape supplied evidence', async t => {
  const ui = setup(t, { intercept(options) {
    const data = result(options.body), value = data.series[0].turningPattern;
    value.patterns[0].reason = '<img src=x onerror="window.injected=1">';
    value.patterns.push(turning(options.body, 'v-bottom').patterns[0]);
    return data;
  } });
  ui.module.activate(true); await ready(ui);
  const cell = ui.$('[data-comparison-turning-pattern]');
  assert.equal(cell.dataset.turningType, 'rounding-bottom');
  assert.match(cell.textContent, /另1种/); assert.match(cell.title, /V形底/);
  assert.equal(ui.root.querySelector('img'), null); assert.equal(ui.window.injected, undefined);
});

test('v2 distinguishes the twenty-bar lookback from a recent fourteen-bar matched pattern', async t => {
  const ui = setup(t, { saved: 20, intercept(options) {
    const data = result(options.body), value = data.series[0].turningPattern;
    const points = options.body.roundingTimeline || options.body.timeline;
    value.algorithmVersion = 2;
    for (const pattern of value.patterns) {
      pattern.type = 'v-top'; pattern.side = 'top'; pattern.levelDistancePct = 1;
      pattern.startAt = points.at(-14); pattern.endAt = points.at(-1); pattern.points = 14;
      pattern.keyPoints = [{ at: points.at(-8), role: 'high' }];
    }
    if (value.patterns.length) { value.type = 'v-top'; value.side = 'top'; }
    return data;
  } });
  ui.module.activate(true); await ready(ui);
  const cell = ui.$('[data-comparison-turning-pattern]');
  assert.equal(ui.$('[data-comparison-turning-heading]').textContent, '顶底特征（20根）');
  assert.equal(cell.dataset.turningType, 'v-top');
  assert.match(cell.textContent, /倒V形顶.*匹配14根/);
  assert.match(cell.title, /匹配区间.*14根，回看20根/);
  assert.match(ui.$('[data-comparison-rounding-context]').textContent, /近期局部形态.*弧底列按全区间/);
  assert.equal(ui.$('[data-comparison-rounding-context]').textContent.includes('当前服务仍使用旧版'), false);
});

test('v2 rejects impossible segment ranges, future endpoints and turning points before the fitted interval', async t => {
  const ui = setup(t, { count: 7, saved: 20, intercept(options) {
    const data = result(options.body), timeline = options.body.roundingTimeline || options.body.timeline;
    for (const row of data.series) {
      const value = row.turningPattern, pattern = value.patterns[0], index = Number(row.key);
      value.algorithmVersion = 2;
      if (!pattern) continue;
      pattern.type = 'v-bottom'; value.type = 'v-bottom';
      pattern.points = 14; pattern.startAt = timeline.at(-14); pattern.endAt = timeline.at(-1);
      pattern.keyPoints = [{ at: timeline.at(-8), role: 'low' }];
      if (index === 1) pattern.points = 11;
      if (index === 2) pattern.startAt = timeline[0];
      if (index === 3) pattern.endAt = dates[60];
      if (index === 4) pattern.keyPoints[0].at = timeline[0];
      if (index === 5) { pattern.type = 'rounding-bottom'; value.type = 'rounding-bottom'; }
      if (index === 6) value.algorithmVersion = 99;
    }
    return data;
  } });
  ui.module.activate(true); await ready(ui, 7);
  const cells = [...ui.root.querySelectorAll('[data-comparison-turning-pattern]')];
  assert.match(cells.find(cell => cell.closest('tr').dataset.comparisonRow === '000000').textContent, /V形底.*匹配14根/);
  for (const cell of cells.filter(cell => cell.closest('tr').dataset.comparisonRow !== '000000')) assert.equal(cell.textContent, '无法判断');
  assert.equal(ui.root.dataset.participating, '7');
});
