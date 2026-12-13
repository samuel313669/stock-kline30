const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const engine = require('../frontend/trading-engine.js');
const parameters = require('../frontend/indicator-parameters.js');
const bars = Array.from({ length: 80 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), time: '15:00',
  o: 20 + Math.sin(i / 4), c: 20 + Math.sin(i / 4 + .5), h: 22, l: 18, v: 1000 + i }));
const result = strategy => engine.runBacktest({ bars, referenceData: require('./trading-fixture.cjs').referenceDataFor(bars), strategy, period: 'day' });
function setup(t, preferences, choices = [], viewport = {}) {
  const dom = new JSDOM('<section id="chart"></section><section id="settings"><div class="trading-editor"></div></section>', { url: 'http://127.0.0.1:8765', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const { window } = dom, selected = [], ran = [], scrolled = [], errors = [];
  window.addEventListener('error', event => errors.push(event.error));
  window.KlineTradingEngine = engine; window.KlineIndicatorParameters = parameters;
  window.KlineIndicators = require('../frontend/chart-indicators.js');
  window.HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this); };
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { if (this.open) { this.open = false; this.dispatchEvent(new window.Event('close')); } };
  if (preferences) window.localStorage.setItem('kline30.trading-chart.v1', JSON.stringify(preferences));
  window.eval(fs.readFileSync(path.join(__dirname, '../frontend/trading-chart-review.js'), 'utf8'));
  const $ = selector => window.document.querySelector(selector), all = selector => [...window.document.querySelectorAll(selector)];
  const review = window.createTradingChartReview({ getChartPanel: () => $('#chart'), settingsRoot: $('#settings'), getChoices: () => choices,
    getWindow: () => null, getBars: () => bars, ...viewport, onSelect: value => selected.push(value), onRun: value => ran.push(value), onDisplay() {}, onFocusChart() {} });
  review.setActive(true);
  return { window, $, all, review, selected, ran, scrolled, errors, filter: type => $(`.trading-chart-review [data-strategy-type="${type}"]`) };
}

test('optimized cards group two results, switch cached snapshots and keep range versions distinct', async t => {
  const ui = setup(t), strategy = engine.template('ma'); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  const pair = engine.runBacktest({ bars, strategy, period: 'day', riskOptimization: {} }), snapshot = JSON.stringify(pair);
  ui.review.show(pair);
  assert.equal(ui.all('.trading-chart-strategy-card').length, 1); assert.equal(ui.all('.trading-chart-strategy').length, 2);
  assert.equal(ui.$('[aria-selected="true"][data-risk-variant]').dataset.riskVariant, 'optimized');
  assert.match(ui.$('.trading-chart-strategy-card').textContent, /不使用止盈止损.*使用最优止盈止损/s);
  ui.$('[data-risk-variant="without"]').click(); assert.equal(ui.selected.at(-1), pair.riskOptimization.baselineResult);
  ui.review.show(ui.selected.at(-1)); assert.equal(ui.all('.trading-chart-strategy-card').length, 1);
  assert.match(ui.$('.trading-result-name').textContent, /不使用止盈止损/);
  assert.equal(ui.review.getRiskComparison(), pair);
  ui.$('.trading-result-parameters').click(); await Promise.resolve();
  assert.match(ui.$('.trading-review-snapshot').textContent, /止损搜索范围.*2.00%—10.00%.*步长2.00%/s);
  assert.match(ui.$('.trading-review-snapshot').textContent, /不使用止盈止损.*搜索25组/s);
  ui.$('.trading-review-snapshot').closest('dialog').close();
  ui.$('[data-risk-variant="optimized"]').click(); assert.equal(ui.selected.at(-1), pair);
  const changed = engine.runBacktest({ bars, strategy, period: 'day', riskOptimization: { stopLossRange: { min: 2, max: 4, step: 2 } } });
  ui.review.show(changed); assert.equal(ui.all('.trading-chart-strategy-card').length, 2);
  assert.match(ui.$('.trading-chart-strategy-card h4').textContent, /版本1/);
  assert.equal(JSON.stringify(pair), snapshot); assert.deepEqual(ui.errors, []);
});

test('chart type filters classify renamed templates and adjusted thresholds, keeping originals beside their reverses', t => {
  const ui = setup(t), entries = [];
  for (const [type, kinds] of Object.entries(engine.templateGroups)) for (const kind of kinds) {
    const strategy = engine.template(kind); strategy.name = '我的' + kind;
    for (const side of ['entry', 'exit']) for (const rule of strategy[side].conditions) if ('value' in rule.right) rule.right.value += 1;
    strategy.entry.conditions.reverse(); strategy.exit.conditions.reverse();
    const reverse = engine.reverseStrategy(strategy); reverse.name += ' · 反向';
    entries.push({ result: result(strategy) }, { result: result(reverse) });
  }
  ui.review.addResults(entries, { prioritize: true });
  const callbacks = ui.selected.length, before = JSON.stringify(entries);
  for (const [type, kinds] of Object.entries(engine.templateGroups)) {
    ui.filter(type).click();
    const labels = ui.all('.trading-chart-strategy > span').map(node => node.textContent);
    assert.equal(labels.length, kinds.length * 2);
    for (let i = 0; i < labels.length; i += 2) assert.equal(labels[i + 1], labels[i] + ' · 反向');
    assert.equal(ui.filter(type).querySelector('small').textContent, String(kinds.length * 2));
  }
  ui.filter('全部').click(); assert.equal(ui.all('.trading-chart-strategy').length, Object.keys(engine.templateNames).length * 2);
  assert.equal(ui.selected.length, callbacks); assert.equal(JSON.stringify(entries), before); assert.deepEqual(ui.scrolled, []); assert.deepEqual(ui.errors, []);
});

test('filtering keeps the viewed result, offers keyboard access and combines type and text filters in the chooser', async t => {
  const custom = engine.template(); custom.name = '我的价格策略'; custom.entry.conditions = [{ left: 'price:c', operator: 'gt', right: { value: 0 } }]; custom.exit.conditions = [];
  const ma = engine.template('ma'), choices = [{ id: 'custom', label: custom.name, strategy: custom }, { id: 'ma', label: '未运行均线', strategy: { ...ma, name: '未运行均线' } }];
  const ui = setup(t, undefined, choices), macd = result(engine.template('macd'));
  ui.review.show(macd); ui.review.addResults([{ result: result(ma) }]);
  const callbacks = ui.selected.length, metrics = ui.$('.trading-chart-metrics').textContent;
  ui.filter('均线与趋势').click();
  assert.equal(ui.selected.length, callbacks); assert.equal(ui.$('.trading-chart-metrics').textContent, metrics);
  assert.equal(ui.$('.trading-chart-strategy').tabIndex, 0); assert.equal(ui.$('.trading-chart-strategy').getAttribute('aria-selected'), 'false');
  assert.match(ui.$('.trading-type-note').textContent, /MACD交叉.*不在当前类型/); assert.equal(ui.$('.trading-type-note').hidden, false);
  ui.filter('自定义').click(); assert.equal(ui.all('.trading-chart-strategy').length, 0); assert.match(ui.$('.trading-chart-empty').textContent, /该类型暂无已运行结果/);
  ui.$('.trading-chart-all').click(); await Promise.resolve();
  assert.equal(ui.all('[data-review-run]').length, 1); assert.equal(ui.$('[data-review-run]').dataset.reviewRun, 'custom');
  ui.$('.trading-review-dialog [data-strategy-type="均线与趋势"]').click();
  assert.equal(ui.filter('均线与趋势').getAttribute('aria-pressed'), 'true'); assert.equal(ui.all('.trading-review-list [data-review-select]').length, 1);
  ui.$('.trading-review-search').value = '未运行'; ui.$('.trading-review-search').dispatchEvent(new ui.window.Event('input'));
  assert.equal(ui.all('.trading-review-list [data-review-select]').length, 0); assert.equal(ui.all('[data-review-run]').length, 1);
  ui.$('.trading-review-dialog [data-strategy-type="自定义"]').click(); assert.equal(ui.all('[data-review-run]').length, 0);
  ui.$('.trading-review-search').value = ''; ui.$('.trading-review-search').dispatchEvent(new ui.window.Event('input'));
  ui.$('[data-review-run]').click(); assert.deepEqual(ui.ran, [custom]);
  ui.filter('自定义').focus();
  const key = new ui.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }); ui.filter('自定义').dispatchEvent(key);
  assert.equal(key.defaultPrevented, true); assert.equal(ui.window.document.activeElement, ui.filter('全部')); assert.equal(ui.filter('全部').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.$('.trading-type-note').hidden, true); assert.equal(ui.selected.length, callbacks); assert.deepEqual(ui.errors, []);
});

test('saved type and display settings survive resets and reloads, invalid types and unavailable storage remain usable', t => {
  const ui = setup(t, { version: 1, type: '量价与资金', points: false, returns: true });
  ui.review.addResults([{ result: result(engine.template('ma')) }, { result: result(engine.template('obv')) }]);
  assert.equal(ui.selected.at(-1).strategy.name, 'OBV量价确认'); assert.equal(ui.all('.trading-chart-strategy').length, 1);
  ui.filter('均线与趋势').click(); ui.$('[data-trading-display="returns"]').click();
  const saved = JSON.parse(ui.window.localStorage.getItem('kline30.trading-chart.v1'));
  assert.deepEqual(saved, { version: 1, type: '均线与趋势', riskComparison: 'all', benchmarkComparison: 'all', windowBenchmarkComparison: 'all',
    minimumTrades: null, maximumTrades: null, minimumWindowTrades: null, maximumWindowTrades: null, points: false, returns: false });
  ui.review.reset(); assert.equal(ui.filter('均线与趋势').getAttribute('aria-pressed'), 'true'); assert.equal(ui.all('.trading-chart-strategy').length, 0);
  const restored = setup(t, saved); assert.equal(restored.filter('均线与趋势').getAttribute('aria-pressed'), 'true'); assert.equal(restored.review.getDisplay().returns, false);
  const invalid = setup(t, { version: 1, type: '未知类型' }); assert.equal(invalid.filter('全部').getAttribute('aria-pressed'), 'true');
  Object.defineProperty(invalid.window.Storage.prototype, 'setItem', { value() { throw new Error('storage unavailable'); } });
  invalid.filter('自定义').click(); assert.equal(invalid.filter('自定义').getAttribute('aria-pressed'), 'true'); assert.deepEqual(invalid.errors, []);
});

test('chart snapshot follows the viewed result and restores focus while style controls stay open across result renders', async t => {
  const ui = setup(t), first = result(engine.template('ma')), second = result(engine.template('extremaStall'));
  const button = ui.$('.trading-result-parameters'), styles = ui.$('.trading-display-settings');
  assert.equal(button.disabled, true);
  ui.review.show(first);
  assert.equal(ui.$('.trading-result-name').textContent, first.strategy.name);
  button.click(); await Promise.resolve();
  assert.equal(ui.$('#trading-snapshot-title').parentElement.parentElement.open, true);
  assert.match(ui.$('.trading-review-snapshot').textContent, new RegExp(first.strategy.name));
  ui.$('[aria-label="关闭参数快照"]').click();
  assert.equal(ui.window.document.activeElement, button);
  styles.open = true;
  ui.$('[data-trading-display="returns"]').click(); ui.review.show(second);
  assert.equal(styles.open, true);
  assert.equal(ui.$('.trading-result-name').textContent, second.strategy.name);
  button.click(); await Promise.resolve();
  assert.match(ui.$('.trading-review-snapshot').textContent, /高低点停滞反转/);
  assert.equal(ui.selected.length, 0);
  ui.review.reset(); assert.equal(button.disabled, true); assert.deepEqual(ui.errors, []);
});

function pairedResult(name, before, after, kind = 'ma') {
  const strategy = engine.template(kind); strategy.name = name;
  const pair = engine.runBacktest({ bars, strategy, period: 'day', riskOptimization: {
    stopLossRange: { min: 2, max: 2, step: 2 }, takeProfitRange: { min: 5, max: 5, step: 5 }
  } });
  pair.riskOptimization.baselineResult.summary.totalReturn = before;
  pair.summary.totalReturn = after;
  return pair;
}
function filterRisk(ui, value, root = '.trading-chart-review') {
  const select = ui.$(root + ' .trading-risk-filter');
  select.value = value; select.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
}

function filterBenchmark(ui, kind, value, root = '.trading-chart-review') {
  const select = ui.$(`${root} .trading-${kind}-filter`);
  select.value = value; select.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
}
function filterTrades(ui, kind, value, root = '.trading-chart-review') {
  const input = ui.$(`${root} .trading-${kind}-trades`);
  input.value = value; input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
}

test('strategy stepping cycles filtered variants and follows strip focus without changing cached results', t => {
  const ui = setup(t), pairs = [pairedResult('保留一', 0, 2), pairedResult('排除', 0, 3), pairedResult('保留二', 0, 4)];
  pairs.forEach((pair, i) => { pair.summary.closedTrades = i === 1 ? 0 : 3; });
  const snapshot = JSON.stringify(pairs);
  ui.review.addResults(pairs.map(result => ({ result })));
  filterTrades(ui, 'minimum', '1');
  const ids = ui.all('.trading-chart-strategies [data-review-select]').map(node => node.dataset.reviewSelect);
  assert.equal(ids.length, 4);
  const current = () => ui.$('.trading-chart-strategy[aria-selected="true"]');
  current().focus();
  assert.equal(ui.review.step(-1), true);
  assert.equal(ui.selected.at(-1), pairs[0].riskOptimization.baselineResult);
  assert.equal(ui.window.document.activeElement, current());
  assert.equal(ui.review.step(-1), true);
  assert.equal(current().dataset.reviewSelect, ids[3]);
  assert.equal(ui.selected.at(-1), pairs[2]);
  ui.$('[data-review-step="1"]').click();
  assert.equal(current().dataset.reviewSelect, ids[0]);
  assert.equal(ui.selected.at(-1), pairs[0].riskOptimization.baselineResult);
  assert.deepEqual(ui.scrolled, []); assert.equal(JSON.stringify(pairs), snapshot); assert.deepEqual(ui.errors, []);
});

test('strategy stepping recovers a filtered-out selection and pauses for empty results and review dialogs', async t => {
  const ui = setup(t), ma = pairedResult('均线', 0, 2), rsi = pairedResult('强弱', 0, 3, 'rsi');
  ui.review.show(rsi); ui.review.addResults([{ result: ma }]); ui.filter('均线与趋势').click();
  assert.equal(ui.review.step(1), true); assert.equal(ui.selected.at(-1), ma.riskOptimization.baselineResult);
  ui.review.show(rsi);
  assert.equal(ui.review.step(-1), true); assert.equal(ui.selected.at(-1), ma);
  ui.$('.trading-result-parameters').click(); await Promise.resolve();
  const count = ui.selected.length;
  assert.equal(ui.review.step(1), false);
  ui.$('.trading-review-snapshot').closest('dialog').close();
  ui.$('.trading-chart-all').click(); await Promise.resolve();
  assert.equal(ui.review.step(-1), false); ui.$('.trading-review-dialog').close();
  ui.review.setActive(false); assert.equal(ui.review.step(1), false); ui.review.setActive(true);
  ui.filter('自定义').click(); assert.equal(ui.review.step(1), false);
  assert.ok(ui.all('[data-review-step]').every(button => button.disabled));
  assert.equal(ui.selected.length, count); assert.deepEqual(ui.errors, []);
});

test('window trade filters count optimized sells, update with panning, and preserve viewed originals and total bounds', async t => {
  let range = { start: bars[1].date, end: bars[3].date, firstIndex: 1, lastIndex: 3 };
  const unrun = engine.template('ma'); unrun.name = '待运行';
  const ui = setup(t, undefined, [{ id: 'unrun', label: unrun.name, strategy: unrun }], { getWindow: () => range });
  const makePair = (name, sells) => {
    const pair = pairedResult(name, 0, 2); pair.summary.closedTrades = sells.length;
    pair.trades = sells.map((sellIndex, id) => ({ id, status: 'closed', buyIndex: Math.max(0, sellIndex - 1),
      buyDate: bars[Math.max(0, sellIndex - 1)].date, sellIndex, sellDate: bars[sellIndex].date, sellTime: bars[sellIndex].time,
      reason: '条件卖出', netProfit: 1 }));
    pair.trades.push({ status: 'open', buyIndex: 2, buyDate: bars[2].date, sellIndex: null, reason: '', netProfit: 0 });
    pair.riskOptimization.baselineResult.trades = []; pair.riskOptimization.baselineResult.summary.closedTrades = 0;
    return pair;
  };
  const pairs = [makePair('窗口一次', [0, 2, 4]), makePair('窗口两次', [1, 3]), makePair('窗口零次', [4]), makePair('无窗口行情', [])];
  pairs[3].curve = [];
  ui.review.addResults(pairs.map(result => ({ result }))); ui.$('[data-risk-variant="without"]').click();
  const callbacks = ui.selected.length, snapshot = JSON.stringify(pairs);
  filterTrades(ui, 'minimum-window', '1'); filterTrades(ui, 'maximum-window', '1');
  assert.deepEqual(ui.all('.trading-chart-strategy-card h4').map(node => node.textContent), ['窗口一次']);
  assert.equal(ui.all('.trading-chart-strategy').length, 2); assert.equal(ui.filter('全部').querySelector('small').textContent, '1');
  assert.equal(ui.$('.trading-type-note').hidden, true); assert.match(ui.$('.trading-chart-range').textContent, /窗口已平仓 0笔/);
  ui.$('.trading-chart-all').click(); await Promise.resolve();
  assert.equal(ui.$('.trading-review-dialog .trading-minimum-window-trades').value, '1');
  assert.equal(ui.all('.trading-review-list [data-review-select]').length, 1); assert.equal(ui.all('[data-review-run]').length, 1);
  range = { start: bars[4].date, end: bars[4].date, firstIndex: 4, lastIndex: 4 }; ui.review.syncWindow();
  assert.deepEqual(ui.all('.trading-chart-strategy-card h4').map(node => node.textContent), ['窗口一次', '窗口零次']);
  assert.equal(ui.all('.trading-review-list [data-review-select]').length, 2);
  filterTrades(ui, 'minimum', '3'); assert.equal(ui.all('.trading-chart-strategy-card').length, 1);
  filterTrades(ui, 'minimum', '');
  filterTrades(ui, 'minimum-window', '', '.trading-review-dialog'); filterTrades(ui, 'maximum-window', '0', '.trading-review-dialog');
  assert.deepEqual(ui.all('.trading-chart-strategy-card h4').map(node => node.textContent), ['窗口两次']);
  assert.match(ui.$('.trading-type-note').textContent, /不在当前窗口交易次数筛选内/);
  range = { start: '2027-01-01', end: '2027-01-02' }; ui.review.syncWindow();
  assert.equal(ui.all('.trading-chart-strategy-card').length, 0); assert.match(ui.$('.trading-chart-range').textContent, /窗口已平仓 —/);
  filterTrades(ui, 'maximum-window', ''); assert.equal(ui.all('.trading-chart-strategy-card').length, 4);
  assert.equal(ui.selected.length, callbacks); assert.equal(JSON.stringify(pairs), snapshot); assert.deepEqual(ui.errors, []);
});

test('window trade preferences persist independently, restore initial matching results and validate each range separately', t => {
  const replay = result(engine.template('ma')), count = replay.summary.closedTrades;
  assert.ok(count > 0);
  const ui = setup(t, { version: 1, minimumTrades: count, minimumWindowTrades: count, maximumWindowTrades: count });
  ui.review.addResults([{ result: replay }]); assert.equal(ui.selected.at(-1), replay); assert.equal(ui.all('.trading-chart-strategy').length, 1);
  filterTrades(ui, 'minimum-window', '-1'); assert.match(ui.$('.trading-filter-error').textContent, /窗口交易次数.*不小于0/);
  filterTrades(ui, 'maximum', String(count));
  assert.equal(ui.$('.trading-filter-error').hidden, false); assert.equal(ui.$('.trading-minimum-window-trades').value, '-1');
  filterTrades(ui, 'minimum-window', '1.5'); assert.match(ui.$('.trading-filter-error').textContent, /窗口交易次数.*整数/);
  filterTrades(ui, 'minimum-window', String(count + 1)); assert.match(ui.$('.trading-filter-error').textContent, /不能大于/);
  filterTrades(ui, 'minimum-window', String(count)); assert.equal(ui.$('.trading-filter-error').hidden, true);
  const saved = JSON.parse(ui.window.localStorage.getItem('kline30.trading-chart.v1'));
  assert.equal(saved.minimumWindowTrades, count); assert.equal(saved.maximumWindowTrades, count); assert.equal(saved.minimumTrades, count);
  ui.review.reset(); assert.equal(ui.$('.trading-minimum-window-trades').value, String(count));
  const restored = setup(t, saved); assert.equal(restored.$('.trading-maximum-window-trades').value, String(count));
  const invalid = setup(t, { version: 1, minimumTrades: 3, minimumWindowTrades: 3, maximumWindowTrades: 2 });
  assert.equal(invalid.$('.trading-minimum-window-trades').value, ''); assert.equal(invalid.$('.trading-maximum-window-trades').value, '');
  assert.equal(invalid.$('.trading-minimum-trades').value, '3');
  const wrongType = setup(t, { version: 1, minimumWindowTrades: -1, maximumWindowTrades: '2' });
  assert.equal(wrongType.$('.trading-minimum-window-trades').value, ''); assert.equal(wrongType.$('.trading-maximum-window-trades').value, '');
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []); assert.deepEqual(invalid.errors, []);
});

test('holding benchmark filters use unrounded returns, exclude missing comparisons and keep paired results', t => {
  const ui = setup(t);
  const values = [['跑赢', 5, 2], ['亏损但跑赢', -2, -3], ['微小跑赢', 1.00001, 1], ['持平', 1, 1], ['落后', 2, 3], ['缺基准', 1, null], ['缺收益', null, 1]];
  const pairs = values.map(([name, totalReturn, benchmarkReturn]) => {
    const pair = pairedResult(name, -10, totalReturn);
    pair.summary.benchmarkReturn = benchmarkReturn;
    // The original may differ from the optimized result; filters retain the complete pair.
    pair.riskOptimization.baselineResult.summary.benchmarkReturn = 20;
    return pair;
  });
  ui.review.addResults(pairs.map(result => ({ result }))); ui.$('[data-risk-variant="without"]').click();
  const callbacks = ui.selected.length, snapshot = JSON.stringify(pairs), metrics = ui.$('.trading-chart-metrics').textContent;
  filterBenchmark(ui, 'benchmark', 'better');
  assert.deepEqual(ui.all('.trading-chart-strategy-card h4').map(node => node.textContent), ['跑赢', '亏损但跑赢', '微小跑赢']);
  assert.equal(ui.all('[data-risk-variant="without"]').length, 3); assert.equal(ui.filter('全部').querySelector('small').textContent, '3');
  assert.equal(ui.$('.trading-type-note').hidden, true);
  filterBenchmark(ui, 'benchmark', 'notBetter');
  assert.deepEqual(ui.all('.trading-chart-strategy-card h4').map(node => node.textContent), ['持平', '落后']);
  assert.match(ui.$('.trading-type-note').textContent, /不在当前持有基准筛选内/);
  assert.equal(ui.$('.trading-chart-metrics').textContent, metrics); assert.equal(ui.selected.length, callbacks);
  filterBenchmark(ui, 'benchmark', 'all'); assert.equal(ui.all('.trading-chart-strategy-card').length, 7);
  assert.equal(JSON.stringify(pairs), snapshot); assert.deepEqual(ui.errors, []);
});

test('window filters follow viewport intersections and own costs without changing global filters or selected snapshots', t => {
  const windowBars = bars.slice(0, 3).map(bar => ({ ...bar, o: 10, c: 10 }));
  let range = { start: windowBars[0].date, end: windowBars[0].date }, availableBars = windowBars;
  const ui = setup(t, undefined, [], { getWindow: () => range, getBars: () => availableBars });
  const values = [['先赢后输', [10100, 9900, 9900]], ['先输后赢', [9900, 10100, 10100]], ['相同', [10000, 10000, 10000]], ['含成本跑赢', [10000, 10000, 10000]], ['缺窗口收益', [10000, 10000, 10000]]];
  const results = values.map(([name, equity], n) => {
    const replay = result(engine.template('ma')); replay.strategy.name = name;
    replay.strategy.costs = { fee: n === 3 ? 1 : 0, slippage: 0 };
    replay.summary.totalReturn = 5; replay.summary.benchmarkReturn = 2;
    replay.curve = windowBars.map((bar, index) => ({ date: bar.date, time: bar.time, index, equity: equity[index], openingEquity: index ? equity[index - 1] : 10000 }));
    if (n === 4) replay.curve.forEach(point => { point.openingEquity = null; });
    return replay;
  });
  ui.review.addResults(results.map(result => ({ result })));
  const callbacks = ui.selected.length, snapshot = JSON.stringify(results);
  filterBenchmark(ui, 'benchmark', 'better'); filterBenchmark(ui, 'window-benchmark', 'better');
  assert.deepEqual(ui.all('.trading-chart-strategy > span').map(node => node.textContent), ['先赢后输', '含成本跑赢']);
  assert.equal(ui.filter('全部').querySelector('small').textContent, '2');
  range = { start: windowBars[1].date, end: windowBars[1].date, firstIndex: 1, lastIndex: 1 }; ui.review.syncWindow();
  assert.deepEqual(ui.all('.trading-chart-strategy > span').map(node => node.textContent), ['先输后赢', '含成本跑赢']);
  assert.match(ui.$('.trading-type-note').textContent, /不在当前窗口基准筛选内/);
  filterBenchmark(ui, 'window-benchmark', 'notBetter');
  assert.deepEqual(ui.all('.trading-chart-strategy > span').map(node => node.textContent), ['先赢后输', '相同']);
  range = { start: '2027-01-01', end: '2027-01-02' }; ui.review.syncWindow();
  assert.equal(ui.all('.trading-chart-strategy').length, 0);
  range = null; availableBars = []; ui.review.syncWindow(); assert.equal(ui.all('.trading-chart-strategy').length, 0);
  availableBars = windowBars; range = { start: '2025-12-01', end: windowBars[0].date }; ui.review.syncWindow();
  assert.deepEqual(ui.all('.trading-chart-strategy > span').map(node => node.textContent), ['先输后赢', '相同']);
  filterBenchmark(ui, 'window-benchmark', 'all'); assert.equal(ui.all('.trading-chart-strategy').length, 5);
  assert.equal(ui.$('.trading-benchmark-filter').value, 'better');
  assert.equal(ui.selected.length, callbacks); assert.equal(JSON.stringify(results), snapshot); assert.deepEqual(ui.errors, []);
});

test('trade bounds include zero and boundaries, combine with type/risk/benchmark and reject invalid input', async t => {
  const unrun = engine.template('ma'); unrun.name = '待运行';
  const ui = setup(t, undefined, [{ id: 'unrun', label: unrun.name, strategy: unrun }]);
  const values = [['零交易', 0, 'ma'], ['两次', 2, 'ma'], ['三次', 3, 'macd'], ['四次', 4, 'ma'], ['缺次数', null, 'ma']];
  const pairs = values.map(([name, closedTrades, kind]) => {
    const pair = pairedResult(name, 1, 2, kind); pair.summary.closedTrades = closedTrades; pair.summary.benchmarkReturn = 1;
    pair.riskOptimization.baselineResult.summary.closedTrades = 100;
    return pair;
  });
  ui.review.addResults(pairs.map(result => ({ result })));
  const callbacks = ui.selected.length, snapshot = JSON.stringify(pairs);
  filterTrades(ui, 'maximum', '0'); assert.deepEqual(ui.all('.trading-chart-strategy-card h4').map(node => node.textContent), ['零交易']);
  filterTrades(ui, 'maximum', '3'); filterTrades(ui, 'minimum', '2');
  assert.deepEqual(ui.all('.trading-chart-strategy-card h4').map(node => node.textContent), ['两次', '三次']);
  assert.match(ui.$('.trading-type-note').textContent, /不在当前交易次数筛选内/);
  filterRisk(ui, 'better'); filterBenchmark(ui, 'benchmark', 'better'); ui.filter('均线与趋势').click();
  assert.deepEqual(ui.all('.trading-chart-strategy-card h4').map(node => node.textContent), ['两次']);
  assert.equal(ui.filter('全部').querySelector('small').textContent, '2');
  ui.$('.trading-chart-all').click(); await Promise.resolve();
  assert.equal(ui.window.document.activeElement, ui.$('.trading-review-search'));
  assert.equal(ui.$('.trading-review-dialog .trading-minimum-trades').value, '2');
  assert.equal(ui.all('.trading-review-list [data-review-select]').length, 1); assert.equal(ui.all('[data-review-run]').length, 1);
  ui.$('.trading-review-search').value = '两次'; ui.$('.trading-review-search').dispatchEvent(new ui.window.Event('input'));
  filterTrades(ui, 'maximum', '2', '.trading-review-dialog');
  assert.equal(ui.$('.trading-chart-review .trading-maximum-trades').value, '2');
  assert.equal(ui.all('.trading-review-list [data-review-select]').length, 1);
  const saved = ui.window.localStorage.getItem('kline30.trading-chart.v1');
  for (const [value, message] of [['-1', /不小于0/], ['1.5', /整数/], ['9007199254740992', /整数/], ['3', /不能大于/]]) {
    filterTrades(ui, 'minimum', value); assert.match(ui.$('.trading-chart-review .trading-filter-error').textContent, message);
    assert.equal(ui.$('.trading-chart-review .trading-filter-error').hidden, false);
    assert.equal(ui.window.localStorage.getItem('kline30.trading-chart.v1'), saved);
    assert.deepEqual(ui.all('.trading-chart-strategy-card h4').map(node => node.textContent), ['两次']);
  }
  filterTrades(ui, 'minimum', '2'); assert.equal(ui.$('.trading-chart-review .trading-filter-error').hidden, true);
  filterTrades(ui, 'minimum', ''); filterTrades(ui, 'maximum', ''); ui.filter('全部').click();
  assert.equal(ui.all('.trading-chart-strategy-card').length, 5);
  assert.equal(ui.selected.length, callbacks); assert.equal(JSON.stringify(pairs), snapshot); assert.deepEqual(ui.errors, []);
});

test('new filter preferences restore before selection, survive reset and ignore invalid saved values', t => {
  const first = result(engine.template('ma')), second = result(engine.template('macd'));
  first.summary.totalReturn = -2; first.summary.benchmarkReturn = 1; first.summary.closedTrades = 0;
  second.summary.totalReturn = 2; second.summary.benchmarkReturn = 1; second.summary.closedTrades = 3;
  const ui = setup(t, { version: 1, benchmarkComparison: 'better', minimumTrades: 3, maximumTrades: 3 });
  ui.review.addResults([first, second].map(result => ({ result })));
  assert.equal(ui.selected.at(-1), second); assert.equal(ui.all('.trading-chart-strategy').length, 1);
  filterBenchmark(ui, 'window-benchmark', 'notBetter');
  const saved = JSON.parse(ui.window.localStorage.getItem('kline30.trading-chart.v1'));
  ui.review.reset(); assert.equal(ui.$('.trading-benchmark-filter').value, 'better'); assert.equal(ui.$('.trading-minimum-trades').value, '3');
  const restored = setup(t, saved); assert.equal(restored.$('.trading-window-benchmark-filter').value, 'notBetter');
  assert.equal(restored.$('.trading-maximum-trades').value, '3');
  const invalid = setup(t, { version: 1, benchmarkComparison: 'unknown', windowBenchmarkComparison: 'unknown', minimumTrades: 4, maximumTrades: 2 });
  assert.equal(invalid.$('.trading-benchmark-filter').value, 'all'); assert.equal(invalid.$('.trading-window-benchmark-filter').value, 'all');
  assert.equal(invalid.$('.trading-minimum-trades').value, ''); assert.equal(invalid.$('.trading-maximum-trades').value, '');
  const badCounts = setup(t, { version: 1, minimumTrades: -1, maximumTrades: '3' });
  assert.equal(badCounts.$('.trading-minimum-trades').value, ''); assert.equal(badCounts.$('.trading-maximum-trades').value, '');
  Object.defineProperty(invalid.window.Storage.prototype, 'setItem', { value() { throw new Error('storage unavailable'); } });
  filterBenchmark(invalid, 'benchmark', 'better'); filterTrades(invalid, 'minimum', '0');
  assert.equal(invalid.$('.trading-benchmark-filter').value, 'better'); assert.equal(invalid.$('.trading-minimum-trades').value, '0');
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []); assert.deepEqual(invalid.errors, []);
});

test('risk filters compare full returns including losses, ties and unrounded changes, preserving both cached variants', t => {
  const ui = setup(t), pairs = [pairedResult('收益提高', 5, 10), pairedResult('亏损减少', -10, -5, 'macd'),
    pairedResult('微小提高', 1, 1.0001), pairedResult('收益相同', 1, 1), pairedResult('收益降低', 10, 5), pairedResult('零交易', 0, 0)];
  const unknown = result(engine.template('obv')); delete unknown.riskEffect;
  const entries = [...pairs, unknown].map(result => ({ result })), snapshot = JSON.stringify(entries);
  ui.review.addResults(entries); ui.$('[data-risk-variant="without"]').click();
  const callbacks = ui.selected.length, metrics = ui.$('.trading-chart-metrics').textContent;
  filterRisk(ui, 'better');
  assert.deepEqual(ui.all('.trading-chart-strategy-card h4').map(node => node.textContent), ['收益提高', '亏损减少', '微小提高']);
  assert.equal(ui.all('[data-risk-variant="without"]').length, 3); assert.equal(ui.all('[data-risk-variant="optimized"]').length, 3);
  assert.equal(ui.filter('全部').querySelector('small').textContent, '3');
  assert.equal(ui.$('.trading-type-note').hidden, true);
  assert.equal(ui.$('[aria-selected="true"][data-risk-variant]').dataset.riskVariant, 'without');
  assert.equal(ui.review.getRiskComparison(), pairs[0]);
  ui.filter('交叉与动量').click();
  assert.deepEqual(ui.all('.trading-chart-strategy-card h4').map(node => node.textContent), ['亏损减少']);
  ui.filter('全部').click(); filterRisk(ui, 'notBetter');
  assert.deepEqual(ui.all('.trading-chart-strategy-card h4').map(node => node.textContent), ['收益相同', '收益降低', '零交易']);
  assert.match(ui.$('.trading-type-note').textContent, /不在当前止盈止损效果筛选内/);
  assert.equal(ui.$('.trading-chart-metrics').textContent, metrics); assert.equal(ui.selected.length, callbacks);
  ui.review.syncWindow(); assert.equal(ui.all('.trading-chart-strategy-card').length, 3);
  filterRisk(ui, 'all'); assert.equal(ui.all('.trading-chart-strategy-card').length, 6);
  assert.equal(ui.all('.trading-chart-strategy').length, 13); assert.equal(ui.$('.trading-type-note').hidden, true);
  assert.equal(JSON.stringify(entries), snapshot); assert.deepEqual(ui.errors, []);
});

test('risk filters synchronize with chooser searches while unrun strategies remain available', async t => {
  const unrun = engine.template('ma'); unrun.name = '待运行均线';
  const ui = setup(t, undefined, [{ id: 'unrun', label: unrun.name, strategy: unrun }]);
  ui.review.addResults([pairedResult('均线改善', -4, -2), pairedResult('交叉改善', 1, 2, 'macd'), pairedResult('均线持平', 2, 2)].map(result => ({ result })));
  filterRisk(ui, 'better'); ui.$('.trading-chart-all').click(); await Promise.resolve();
  assert.equal(ui.$('.trading-review-dialog .trading-risk-filter').value, 'better');
  assert.equal(ui.all('.trading-review-list [data-review-select]').length, 2);
  ui.$('.trading-review-dialog [data-strategy-type="均线与趋势"]').click();
  assert.equal(ui.all('.trading-review-list [data-review-select]').length, 1); assert.equal(ui.all('[data-review-run]').length, 1);
  ui.$('.trading-review-search').value = '持平'; ui.$('.trading-review-search').dispatchEvent(new ui.window.Event('input'));
  assert.equal(ui.all('.trading-review-list [data-review-select]').length, 0);
  filterRisk(ui, 'notBetter', '.trading-review-dialog');
  assert.equal(ui.$('.trading-chart-review .trading-risk-filter').value, 'notBetter');
  assert.equal(ui.all('.trading-review-list [data-review-select]').length, 1);
  assert.equal(ui.$('.trading-chart-strategy-card h4').textContent, '均线持平');
  ui.$('.trading-review-search').value = ''; ui.$('.trading-review-search').dispatchEvent(new ui.window.Event('input'));
  ui.$('[data-review-run]').click(); assert.deepEqual(ui.ran, [unrun]);
  ui.filter('自定义').click(); assert.match(ui.$('.trading-chart-empty').textContent, /当前筛选暂无已运行结果/);
  assert.deepEqual(ui.errors, []);
});

test('risk preferences survive resets and reloads and legacy results require enabled finite comparisons', t => {
  const ui = setup(t, { version: 1, type: '全部', riskComparison: 'better', points: false, returns: true });
  const improved = result(engine.template('ma')); improved.strategy.risk.takeProfit = 1;
  improved.summary.totalReturn = -1; improved.riskEffect.enabled = true; improved.riskEffect.before = { ...improved.summary, totalReturn: -2 };
  const disabled = result(engine.template('macd'));
  const missing = result(engine.template('obv')); missing.riskEffect.enabled = true; missing.riskEffect.before.totalReturn = null;
  const invalid = result(engine.template('rsi')); invalid.riskEffect.enabled = true; invalid.riskEffect.before.totalReturn = NaN;
  ui.review.addResults([disabled, missing, invalid, improved].map(result => ({ result })));
  assert.equal(ui.selected.at(-1), improved); assert.equal(ui.all('.trading-chart-strategy').length, 1);
  filterRisk(ui, 'notBetter'); assert.equal(ui.all('.trading-chart-strategy').length, 0);
  const saved = JSON.parse(ui.window.localStorage.getItem('kline30.trading-chart.v1'));
  assert.equal(saved.riskComparison, 'notBetter'); assert.equal(saved.points, false);
  ui.review.reset(); assert.equal(ui.$('.trading-risk-filter').value, 'notBetter');
  const restored = setup(t, saved); assert.equal(restored.$('.trading-risk-filter').value, 'notBetter');
  const fallback = setup(t, { version: 1, riskComparison: 'unknown' }); assert.equal(fallback.$('.trading-risk-filter').value, 'all');
  Object.defineProperty(fallback.window.Storage.prototype, 'setItem', { value() { throw new Error('storage unavailable'); } });
  filterRisk(fallback, 'better'); assert.equal(fallback.$('.trading-risk-filter').value, 'better');
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []); assert.deepEqual(fallback.errors, []);
});

test('chart risk returns use the viewed snapshot and remain independent of filters, window sync and disabled controls', t => {
  const ui = setup(t), strategy = engine.template('ma'); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  strategy.risk.takeProfit = 1; strategy.risk.stopLoss = 1;
  const replay = result(strategy), snapshot = JSON.stringify(replay);
  const signed = (value, unit) => (value > 0 ? '+' : '') + value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + unit;
  ui.review.show(replay);
  assert.equal(ui.$('[data-chart-risk="before"] strong').textContent, signed(replay.riskEffect.before.totalReturn, '%'));
  assert.equal(ui.$('[data-chart-risk="after"] strong').textContent, signed(replay.summary.totalReturn, '%'));
  assert.equal(ui.$('[data-chart-risk="change"] strong').textContent, signed(replay.riskEffect.change.totalReturn, '百分点'));
  assert.match(ui.$('.trading-chart-risk-config').textContent, /止盈 1.00%.*止损 1.00%/);
  assert.match(ui.$('.trading-chart-risk-label').textContent, /止盈止损/);
  const text = ui.$('.trading-chart-risk').textContent;
  ui.filter('量价与资金').click(); ui.review.syncWindow(); assert.equal(ui.$('.trading-chart-risk').textContent, text);
  assert.equal(JSON.stringify(replay), snapshot);
  ui.review.show(result(engine.withoutExitControls(strategy)));
  assert.match(ui.$('.trading-chart-risk-config').textContent, /未启用/);
  assert.equal(ui.$('[data-chart-risk="before"]'), null); assert.equal(ui.$('.trading-chart-risk-trades').hidden, true);
  ui.review.show({ ...replay, strategy: { ...replay.strategy, name: '旧结果' }, riskEffect: undefined });
  assert.match(ui.$('.trading-chart-risk-metrics').textContent, /缺少启用前后的对照/);
  assert.equal(ui.$('[data-chart-risk="before"]'), null);
  ui.review.reset(); assert.equal(ui.$('.trading-chart-risk').hidden, true); assert.deepEqual(ui.errors, []);
});

test('risk exit earnings include closed percentage and volume exits with costs, exclude open trades and explain shared reasons', t => {
  const ui = setup(t), strategy = engine.template('ma'); strategy.risk.takeProfit = 5; strategy.risk.stopLoss = 3;
  const replay = result(strategy), first = replay.trades[0];
  replay.trades = [
    { ...first, status: 'closed', reason: '卖出条件、止盈', netProfit: -12.5 },
    { ...first, status: 'closed', reason: '量价止盈：天量', netProfit: 50 },
    { ...first, status: 'closed', reason: '量价止损：放量阳线', netProfit: -40 },
    { ...first, status: 'closed', reason: '止盈、止损', netProfit: 10 },
    { ...first, status: 'closed', reason: '持有到期', netProfit: 500 },
    { ...first, status: 'open', reason: '止盈', netProfit: 999 }
  ];
  const snapshot = JSON.stringify(replay); ui.review.show(replay);
  assert.equal(ui.$('[data-chart-risk-exit="takeProfit"] strong').textContent, '+47.50元');
  assert.equal(ui.$('[data-chart-risk-exit="stopLoss"] strong').textContent, '-30.00元');
  assert.match(ui.$('.trading-chart-risk-trades summary').textContent, /止盈 3笔.*止损 2笔/);
  assert.match(ui.$('.trading-chart-risk-note').textContent, /含费用与滑点.*未平仓及待执行信号不计.*金额不能直接相加/);
  assert.equal(JSON.stringify(replay), snapshot); assert.deepEqual(ui.errors, []);
});
