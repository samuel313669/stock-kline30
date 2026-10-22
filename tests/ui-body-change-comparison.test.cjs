const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, indicators, savedPreferences, year } = require('./ui-fixture.cjs');
const quotes = require('./quote-table-fixture.cjs');
const storageKey = 'kline30.chart-indicators.v3';
const ready = ui => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false';
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const pane = (ui, n = 1) => ui.$(`.chart-svg > g[data-sub-pane="${n}"]`);
const backgrounds = (ui, n = 1) => [...pane(ui, n).querySelectorAll('[data-body-comparison-index]')]
  .sort((a, b) => Number(a.dataset.bodyComparisonIndex) - Number(b.dataset.bodyComparisonIndex));
const cell = (ui, key = '000001', field = 'bodyChangePct') => ui.$(`[data-quote-key="${key}"] [data-field="${field}"]`);
const windows = ['1', 'prev', '3', '7', '13', '23', '37'];
const pairs = [[-2, -5, 'greater'], [-5, -2, 'less'], [1, -1, 'greater'], [-1, 1, 'less'],
  [0, -1, 'greater'], [0, 1, 'less'], [0, 0, 'equal'], [.1 + .2, .3, 'equal'],
  [1.0004, 1.0003, 'greater'], [2, null, 'missing'], [null, 2, 'missing']];
const quoteValues = key => {
  const [bodyChangePct, changePct] = pairs[Number(key) - 1];
  return { bodyChangePct, changePct, change: changePct, missing: changePct === null ? { changePct: '昨收因子缺失' } : {} };
};
const analysisValues = key => ({ windows: Object.fromEntries(windows.map(n => [n, quoteValues(key)])),
  missing: Number(key) === 10 ? { 'window:3:changePct': '区间首根前收因子缺失' } : {} });

function fixture(req) {
  const response = allTimeframesFixture(req);
  return response?.json().then(data => {
    data.bars = data.bars.map((row, i) => [row[0], row[1], [10, 14, 10, 12, 10][i % 5], 15, 8, 12, 100]);
    data.previousCloses = Object.fromEntries(data.bars.map((row, i) => [row[0], { date: row[0], close: [11, 11, null, 12, 9][i % 5] }]));
    return new Response(JSON.stringify(data));
  });
}
function storage() {
  let settings = indicators.updateSubPane(indicators.defaults(), 1, { subIndicator: 'bodyChange' });
  settings = indicators.updateSubPane(settings, 4, { subIndicator: 'bodyChange', bodyChangePeriods: { day: 2 } });
  settings.subPanes.forEach((p, i) => { p.visible = [0, 3].includes(i); });
  settings.priceSources.default = 'high'; settings.showBackgroundBlocks = false;
  return { [storageKey]: JSON.stringify(settings),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', adjustment: 'none', period: 'day' }) };
}

test('pane paints full-height slots below histograms, retains missing-reference bodies and updates N independently without reads', async t => {
  const ui = setup(t, fixture, null, storage()); await waitFor(() => ready(ui));
  const requestCount = ui.requests.length;
  const greater = pane(ui).querySelector('[data-body-comparison-index="0"]');
  const less = pane(ui).querySelector('[data-body-comparison-index="1"]');
  assert.equal(greater.getAttribute('fill'), '#F16B73'); assert.equal(less.getAttribute('fill'), '#60A5FA');
  assert.equal(greater.getAttribute('fill-opacity'), '0.18'); assert.equal(greater.getAttribute('pointer-events'), 'none');
  assert.equal(greater.getAttribute('width'), less.getAttribute('width'));
  assert.equal(greater.getAttribute('y'), less.getAttribute('y')); assert.equal(greater.getAttribute('height'), less.getAttribute('height'));
  assert.ok(Number(greater.getAttribute('height')) > Number(pane(ui).querySelector('[data-sub-histogram-index="0"]').getAttribute('height')));
  assert.equal(pane(ui).firstElementChild, greater.parentElement);
  assert.equal(pane(ui).querySelector('[data-body-comparison-index="2"]'), null);
  assert.equal(pane(ui).querySelector('[data-body-comparison-index="3"]'), null);
  assert.ok(pane(ui).querySelector('[data-sub-histogram-index="2"]'), 'valid body remains visible without a reference');
  ui.$('[data-bar-index="2"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  assert.match(ui.$('[data-sub-reading="comparisonChange"]').textContent, /参考涨跌幅.*昨收.*缺失.*无背景/);
  assert.match(ui.$('[data-tooltip-sub-pane="1"]').textContent, /同周期、同N区间、同复权.*未舍入/);
  assert.match(ui.$('[data-body-change-range]').textContent, /参考涨跌幅.*比较值缺失/);
  const otherPane = pane(ui, 4).outerHTML;
  const input = ui.$('.body-change-periods'); input.value = '2';
  input.dispatchEvent(new ui.window.Event('input', { bubbles: true })); await frame(ui);
  assert.equal(pane(ui).querySelector('[data-body-comparison-index="0"]'), null);
  assert.ok(pane(ui).querySelector('[data-body-comparison-index="2"]'), 'newly valid reference is repainted');
  assert.equal(pane(ui).firstElementChild.dataset.bodyComparisonLayer, '');
  assert.equal(pane(ui, 4).outerHTML, otherPane);
  assert.equal(ui.requests.length, requestCount);
  const beforeToggle = backgrounds(ui).map(node => node.outerHTML);
  ui.$('[data-chart-backgrounds]').click(); await frame(ui);
  assert.deepEqual(backgrounds(ui).map(node => node.outerHTML), beforeToggle);
  ui.$('.scheme-name').value = '实体比较'; ui.$('.scheme-save').click();
  input.value = '3'; input.dispatchEvent(new ui.window.Event('input', { bubbles: true })); await frame(ui);
  ui.$('.scheme-restore').click(); await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复') && ready(ui));
  assert.equal(ui.$('.body-change-periods').value, '2');
  assert.deepEqual(backgrounds(ui).map(node => node.outerHTML), beforeToggle);
  const restored = setup(t, fixture, null, savedPreferences(ui)); await waitFor(() => ready(restored));
  assert.deepEqual(backgrounds(restored).map(node => node.outerHTML), beforeToggle);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('every F6 body detail compares signed raw values with its own window, including hidden reference columns, sorting and filtering', async t => {
  const ui = quotes.setup(t, { count: pairs.length, quoteValues, analysisValues }); ui.activate(); await ui.settled();
  function check() {
    pairs.forEach(([body, change, expected], i) => {
      const key = String(i + 1).padStart(6, '0');
      for (const field of ['bodyChangePct', ...windows.map(n => `w${n}:bodyChangePct`)]) {
        const node = cell(ui, key, field);
        assert.ok(node.classList.contains('body-comparison-' + expected), `${key} ${field}`);
        if (body < 0) assert.ok(node.classList.contains('down'));
        assert.match(node.title, /参考涨跌幅.*同周期、同N区间、同复权/);
      }
    });
  }
  check();
  assert.equal(cell(ui, '000009').textContent, '+1.00%');
  assert.match(cell(ui, '000010').title, /昨收因子缺失/);
  assert.match(cell(ui, '000010', 'w3:bodyChangePct').title, /区间首根前收因子缺失/);
  assert.ok(!ui.summary('bodyChangePct').className.includes('body-comparison'));
  const requestCount = ui.requests.length;
  for (const field of ['changePct', ...windows.map(n => `w${n}:changePct`)]) ui.$(`[data-quote-visible="${field}"]`).click();
  check();
  for (const field of ['changePct', ...windows.map(n => `w${n}:changePct`)]) assert.equal(ui.$(`[data-quote-column="${field}"]`), null);
  ui.$('[data-quote-sort="bodyChangePct"]').click(); check();
  ui.$('[data-quote-sort="bodyChangePct"]').click(); check();
  ui.$('[data-quote-filter-add]').click(); ui.change('[data-quote-filter-field]', 'w3:bodyChangePct');
  ui.change('[data-quote-filter-op]', 'lt'); ui.$('[data-quote-filter-value]').value = '-1';
  ui.$('[data-quote-filter-form]').dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));
  assert.deepEqual([...ui.root.querySelectorAll('[data-quote-key]')].map(row => row.dataset.quoteKey), ['000001', '000002']);
  assert.ok(cell(ui, '000001').classList.contains('body-comparison-greater'));
  assert.ok(cell(ui, '000002').classList.contains('body-comparison-less'));
  assert.equal(ui.requests.length, requestCount);
  const restored = quotes.setup(t, { count: pairs.length, saved: ui.table.capture(), quoteValues, analysisValues });
  restored.activate(); await restored.settled();
  assert.equal(restored.$('[data-quote-column="w3:changePct"]'), null);
  assert.ok(cell(restored, '000001', 'w3:bodyChangePct').classList.contains('body-comparison-greater'));
});

test('pane comparisons follow visible times and windows and retain independent N after timeframe switches', async t => {
  const ui = setup(t, fixture, null, storage()); await waitFor(() => ready(ui));
  for (const period of ['30', 'week', 'month', 'day']) {
    ui.$(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => ready(ui) && ui.$('.chart-period-button[aria-pressed="true"]').dataset.period === period);
    assert.equal(ui.$('.body-change-periods').value, '1');
    assert.ok(backgrounds(ui).length);
    const count = ui.requests.length;
    const snapshot = backgrounds(ui).map(node => node.outerHTML);
    ui.$('.hide-all').click(); await frame(ui); assert.equal(backgrounds(ui).length, 0);
    ui.$('.show-all').click(); await frame(ui); assert.deepEqual(backgrounds(ui).map(node => node.outerHTML), snapshot);
    if (period === '30') {
      ui.$('.slot-toggle').click(); await frame(ui);
      assert.ok(backgrounds(ui).every(node => Number(node.dataset.bodyComparisonIndex) % 8 !== 0));
      const input = ui.$('.body-change-periods'); input.value = '3'; input.dispatchEvent(new ui.window.Event('input', { bubbles: true })); await frame(ui);
      assert.ok(backgrounds(ui).every(node => Number(node.dataset.bodyComparisonIndex) >= 2));
    }
    if (period === 'day') {
      ui.$('.range-preset[data-days="5"]').click(); await frame(ui);
      const hits = new Set([...ui.window.document.querySelectorAll('[data-bar-index]')].map(node => node.dataset.barIndex));
      assert.ok(backgrounds(ui).every(node => hits.has(node.dataset.bodyComparisonIndex)));
      assert.ok(backgrounds(ui).every(node => Number(node.dataset.bodyComparisonIndex) >= 5));
    }
    assert.equal(ui.requests.length, count);
  }
  ui.$('.chart-period-button[data-period="30"]').click(); await waitFor(() => ready(ui) && ui.$('.body-change-periods').value === '3');
  assert.deepEqual(ui.errors, []);
});

test('different quote windows use their own comparison values and new dates reject stale analysis colors', async t => {
  const late = quotes.deferred(), next = quotes.deferred();
  const ui = quotes.setup(t, { count: 1, quoteValues: (key, body) => ({ ...quoteValues(key), date: body.date === 'latest' ? quotes.target : body.date }),
    analysisValues: (key, body) => ({ date: body.date, windows: { 1: { bodyChangePct: -2, changePct: -5 }, prev: { bodyChangePct: -2, changePct: -1 }, 3: { bodyChangePct: -2, changePct: -2 } } }),
    intercept: req => req.route.includes('/job-1/results') ? late.promise : req.route === '/api/quotes/query' && req.body.date === quotes.previous ? next.promise : undefined });
  ui.activate(); await waitFor(() => ui.requests.some(req => req.route.includes('/job-1/results')));
  assert.ok(cell(ui).classList.contains('body-comparison-greater'));
  ui.change('[data-quote-date]', quotes.previous);
  assert.ok(cell(ui).classList.contains('body-comparison-greater'), 'held date keeps its comparison until replacement data arrives');
  next.resolve({ rows: [quotes.quote('000001', { date: quotes.previous, bodyChangePct: -2, changePct: -1 })] });
  await ui.settled();
  assert.ok(cell(ui).classList.contains('body-comparison-less'));
  assert.ok(cell(ui, '000001', 'w1:bodyChangePct').classList.contains('body-comparison-greater'));
  assert.ok(cell(ui, '000001', 'wprev:bodyChangePct').classList.contains('body-comparison-less'));
  assert.ok(cell(ui, '000001', 'w3:bodyChangePct').classList.contains('body-comparison-equal'));
  late.resolve({ status: 'complete', total: 1, date: quotes.target, rows: [quotes.quote('000001', { windows: { prev: { bodyChangePct: 999, changePct: -999 } } })] });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(cell(ui, '000001', 'wprev:bodyChangePct').classList.contains('body-comparison-less'));
  assert.equal(cell(ui, '000001', 'wprev:bodyChangePct').textContent, '-2.00%');
});
