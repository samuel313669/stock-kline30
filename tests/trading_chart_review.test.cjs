const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const engine = require('../trading-engine.js');
const parameters = require('../indicator-parameters.js');
const bars = Array.from({ length: 80 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), time: '15:00',
  o: 20 + Math.sin(i / 4), c: 20 + Math.sin(i / 4 + .5), h: 22, l: 18, v: 1000 + i }));
const result = strategy => engine.runBacktest({ bars, referenceData: require('./trading-fixture.cjs').referenceDataFor(bars), strategy, period: 'day' });
function setup(t, preferences, choices = []) {
  const dom = new JSDOM('<section id="chart"></section><section id="settings"><div class="trading-editor"></div></section>', { url: 'http://127.0.0.1:8765', runScripts: 'outside-only', pretendToBeVisual: true });
  t.after(() => dom.window.close());
  const { window } = dom, selected = [], ran = [], scrolled = [], errors = [];
  window.addEventListener('error', event => errors.push(event.error));
  window.KlineTradingEngine = engine; window.KlineIndicatorParameters = parameters;
  window.KlineIndicators = require('../chart-indicators.js');
  window.HTMLElement.prototype.scrollIntoView = function () { scrolled.push(this); };
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  if (preferences) window.localStorage.setItem('kline30.trading-chart.v1', JSON.stringify(preferences));
  window.eval(fs.readFileSync(path.join(__dirname, '../trading-chart-review.js'), 'utf8'));
  const $ = selector => window.document.querySelector(selector), all = selector => [...window.document.querySelectorAll(selector)];
  const review = window.createTradingChartReview({ getChartPanel: () => $('#chart'), settingsRoot: $('#settings'), getChoices: () => choices,
    getWindow: () => null, onSelect: value => selected.push(value), onRun: value => ran.push(value), onDisplay() {}, onFocusChart() {} });
  review.setActive(true);
  return { window, $, all, review, selected, ran, scrolled, errors, filter: type => $(`.trading-chart-review [data-strategy-type="${type}"]`) };
}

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
  ui.filter('全部').click(); assert.equal(ui.all('.trading-chart-strategy').length, 68);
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
  assert.deepEqual(saved, { version: 1, type: '均线与趋势', points: false, returns: false });
  ui.review.reset(); assert.equal(ui.filter('均线与趋势').getAttribute('aria-pressed'), 'true'); assert.equal(ui.all('.trading-chart-strategy').length, 0);
  const restored = setup(t, saved); assert.equal(restored.filter('均线与趋势').getAttribute('aria-pressed'), 'true'); assert.equal(restored.review.getDisplay().returns, false);
  const invalid = setup(t, { version: 1, type: '未知类型' }); assert.equal(invalid.filter('全部').getAttribute('aria-pressed'), 'true');
  Object.defineProperty(invalid.window.Storage.prototype, 'setItem', { value() { throw new Error('storage unavailable'); } });
  invalid.filter('自定义').click(); assert.equal(invalid.filter('自定义').getAttribute('aria-pressed'), 'true'); assert.deepEqual(invalid.errors, []);
});
