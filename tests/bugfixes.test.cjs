const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('../frontend/trading-engine.js');
const statsCore = require('../frontend/indicator-stats-core.js');
const indicators = require('../frontend/chart-indicators.js');
const { setup, waitFor, allTimeframesFixture, tradingFixture } = require('./ui-fixture.cjs');
const { referenceDataFor } = require('./trading-fixture.cjs');

function cycleSearchFixture() {
  const baseBars = [];
  for (let i = 0; i < 60; i++) {
    const day = new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10);
    const wave = 100 + Math.sin(i / 3) * 8 + i * 0.2;
    baseBars.push({ date: day, time: '15:00', o: wave - 0.5, h: wave + 1.5, l: wave - 1.5, c: wave, v: 1000 + i * 10 });
  }
  const bars = [];
  for (let start = 0; start < baseBars.length; start += 2) {
    const end = Math.min(baseBars.length - 1, start + 1);
    const confirm = end + 1 < baseBars.length ? end + 1 : null;
    const rows = baseBars.slice(start, end + 1);
    bars.push({
      ...rows.at(-1),
      o: rows[0].o,
      h: Math.max(...rows.map(r => r.h)),
      l: Math.min(...rows.map(r => r.l)),
      v: rows.reduce((sum, r) => sum + r.v, 0),
      cycle: {
        start: rows[0].date + ' 15:00',
        end: rows.at(-1).date + ' 15:00',
        confirmedAt: confirm === null ? null : baseBars[confirm].date + ' 15:00',
        forming: confirm === null,
        sourceCount: rows.length,
      },
    });
  }
  return { bars, baseBars, cycleContext: { basePeriod: 'day', basis: 'close', reference: '000001' }, period: 'cycle' };
}

test('trading-engine runSearch supports period=cycle without crashing or leaking validation bars', () => {
  const { bars, baseBars, cycleContext, period } = cycleSearchFixture();
  const res = engine.runSearch({
    bars,
    baseBars,
    cycleContext,
    period,
    referenceData: referenceDataFor(baseBars),
    strategy: engine.template('ma'),
    options: { depth: 'quick', minimumTrades: 1, riskMode: 'current' },
  });
  assert.ok(res && Array.isArray(res.rows));
  assert.equal(res.training.bars, Math.floor(baseBars.length * 0.7));
  assert.equal(res.training.end, baseBars[res.training.bars - 1].date);
  assert.equal(res.validation.start, baseBars[res.training.bars].date);
});

test('trading-engine intraday cycle fills on immediate next bar i+1 instead of skipping to i+2', () => {
  const times = ['10:00', '10:30', '11:00', '11:30', '13:30', '14:00'];
  const baseBars = times.map((time, i) => ({
    date: '2026-01-05', time, o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i, v: 500,
  }));
  const bars = [
    {
      ...baseBars[1], o: baseBars[0].o, h: baseBars[1].h, l: baseBars[0].l, v: 1000,
      cycle: { start: '2026-01-05 10:00', end: '2026-01-05 10:30', confirmedAt: '2026-01-05 11:00', forming: false, sourceCount: 2 },
    },
    {
      ...baseBars[5], o: baseBars[2].o, h: baseBars[5].h, l: baseBars[2].l, v: 2000,
      cycle: { start: '2026-01-05 11:00', end: '2026-01-05 14:00', confirmedAt: null, forming: true, sourceCount: 4 },
    },
  ];
  const strategy = engine.template();
  strategy.entry = { mode: 'all', conditions: [{ left: 'price:c', operator: 'gte', right: { value: 102 } }] };
  strategy.exit = { mode: 'all', conditions: [] };
  strategy.risk.stopLoss = null; strategy.risk.takeProfit = null; strategy.risk.maxBars = null;
  const result = engine.runBacktest({
    bars, baseBars, period: 'cycle',
    cycleContext: { basePeriod: '30', basis: 'close', reference: '000001' },
    strategy,
  });
  assert.equal(result.baseSignals.length, 1);
  assert.equal(result.baseSignals[0].index, 2); // confirmed at 11:00 (bar 2)
  assert.equal(result.trades.length, 1);
  assert.equal(result.baseTrades[0].buyIndex, 3); // filled at 11:30 (bar 3, NOT bar 4)
});

test('trading-engine highest and lowest series do not collide when default priceSource is close', () => {
  const bars = Array.from({ length: 30 }, (_, i) => {
    const c = 10 + (i % 5) * 2;
    return { date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), time: '15:00', o: c, h: c + 2, l: c - 2, c, v: 1000 };
  });
  const strategy = engine.template();
  strategy.parameters.priceSources.default = 'close';
  strategy.entry = {
    mode: 'all',
    conditions: [
      { left: 'highest:0', operator: 'gt', right: { series: 'lowest:0' } },
    ],
  };
  strategy.exit = { mode: 'all', conditions: [] };
  strategy.risk.stopLoss = null; strategy.risk.takeProfit = null; strategy.risk.maxBars = null;
  const result = engine.runBacktest({ bars, period: 'day', strategy });
  assert.ok(result.signals.length > 0, 'highest:0 must exceed lowest:0 instead of colliding on cache key');
});

test('indicator-stats-core adjacent() supports period=cycle', () => {
  const bars = [10, 10, 10, 12, 5, 14].map((c, i) => ({
    date: `2026-01-0${i + 1}`, time: '15:00', o: c, h: c + 0.2, l: c - 0.2, c, v: 100 + i,
  }));
  const small = { dailyParameters: { ma: { periods: [2, 3] } }, periodOverrides: {} };
  const result = statsCore.calculate({ bars, parameters: small, period: 'cycle', metricIds: ['sma'] });
  assert.equal(Boolean(result.states.sma[3] & statsCore.bits.golden), true);
  assert.equal(Boolean(result.states.sma[4] & statsCore.bits.dead), true);
});

test('chart-indicators filterChangeAmplitudeTop counts directions accurately and annotateTopSignals skips change when disabled', () => {
  const bars = ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08'].map(date => ({ date, time: '15:00' }));
  const raw = {
    id: 'changeAmplitude',
    rawValues: { change: [5, -6, 4, -3], amplitude: [8, 9, 7, 6] },
    histogram: [5, -6, 4, -3],
    lines: [{ values: [8, 9, 7, 6] }],
  };
  const upOnly = indicators.filterChangeAmplitudeTop(raw, { mode: 'up', percent: 50 }, [0, 1, 2, 3]);
  assert.equal(upOnly.topSummary.mode, 'up');
  assert.equal(upOnly.topSummary.up.total, 2);
  assert.equal(upOnly.topSummary.up.displayed, 1);

  // Only amplitude Top enabled (change disabled via rawRanking): annotateTopSignals must NOT annotate change bars
  const ampOnly = indicators.filterChangeAmplitudeTop(raw, { mode: 'off', percent: 100 }, [0, 1, 2, 3], {
    change: { enabled: false, percent: 100, rank: 'max', group: 'separate' },
    amplitude: { enabled: true, percent: 50, rank: 'max' },
  });
  assert.equal(ampOnly.topSummary, null);
  const annotated = indicators.annotateTopSignals(bars, raw, ampOnly, ['15:00'], { dates: bars.map(b => b.date), priorFiveReturns: {} });
  // Only top 50% amplitude indices (0 and 1, values 8 and 9) should have annotations; indices 2 and 3 (values 7 and 6) must NOT be annotated via change!
  assert.ok(annotated.signalAnnotations[0]);
  assert.ok(annotated.signalAnnotations[1]);
  assert.equal(annotated.signalAnnotations[2], null);
  assert.equal(annotated.signalAnnotations[3], null);
});

test('V3 UI bugfixes: radar segments tab checks segment-mode and basket popover stays open on remove', async t => {
  const ui = setup(t, allTimeframesFixture, undefined, {}, { freshView: true });
  const { $, window } = ui;
  const doc = window.document;
  await waitFor(() => doc.body.dataset.workspaceView === 'statistics' && !$('#stats-results').hidden);

  // Market Radar segments tab checks #stats-segment-mode
  $('[data-statistics-tab="segments"]').click();
  assert.equal($('#market-statistics').dataset.radarPane, 'segments');
  assert.equal($('#stats-segment-mode').checked, true);

  // Basket popover stays open when removing an item inside it
  $('[data-statistics-tab="slots"]').click();
  $('[data-matrix-basket="000001"]').click();
  $('#workbench-basket-toggle').click();
  assert.equal($('#research-basket-popover').hidden, false);
  const removeBtn = $('[data-basket-remove="000001"]');
  assert.ok(removeBtn);
  removeBtn.click();
  assert.equal($('#research-basket-popover').hidden, false);
  assert.equal($('#workbench-basket-count').textContent, '0');
  assert.deepEqual(ui.errors, []);
});

test('V3 UI quotes: patternDiag sorts properly and toggling pattern scan off cleans up cleanly', async t => {
  const ui = setup(t, tradingFixture);
  const { $, window } = ui;
  const doc = window.document;
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');

  $('[data-view="quotes"]').click();
  await waitFor(() => doc.body.dataset.workspaceView === 'quotes' && $('#stock-quotes').getAttribute('aria-busy') === 'false');

  // Open pattern scan via preset
  $('[data-screener-preset="patterns"]').click();
  await waitFor(() => ($('[data-quote-key="000001"] [data-field="patternDiag"]')?.textContent || '').includes('圆弧底'));
  const sortBtn = $('[data-quote-sort="patternDiag"]');
  assert.ok(sortBtn);
  sortBtn.click();
  await waitFor(() => $('[data-quote-column="patternDiag"]')?.getAttribute('aria-sort') === 'ascending');
  $('[data-quote-sort="patternDiag"]').click();
  await waitFor(() => $('[data-quote-column="patternDiag"]')?.getAttribute('aria-sort') === 'descending');

  // Toggle pattern scan off via toolbar toggle
  $('[data-quote-pattern-toggle]').click();
  await waitFor(() => $('[data-quote-pattern-toggle]').getAttribute('aria-pressed') === 'false');
  assert.equal($('[data-screener-pattern-bar]').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('V3 UI review fixes: radar display toggle safe in segments, Ctrl+K toggles closed, V3 command labels clean, and data-status notice clears', async t => {
  const ui = setup(t, allTimeframesFixture, undefined, {}, { freshView: true });
  const { $, window } = ui;
  const doc = window.document;
  await waitFor(() => doc.body.dataset.workspaceView === 'statistics' && !$('#stats-results').hidden);

  // H5: switching to segments marks segments dirty and clicking display toggle must not throw TypeError
  $('[data-statistics-tab="segments"]').click();
  assert.equal($('#stats-segment-mode').checked, true);
  assert.equal($('#stats-results').hidden, true);
  $('[data-stats-display="table"]').click();
  assert.deepEqual(ui.errors, []);

  // H6 + M9: Ctrl+K opens global search, .1 label is not doubled, and Ctrl+K inside input closes it
  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  assert.equal($('#global-stock-search').hidden, false);
  const input = $('#global-stock-search-input');
  input.value = '.1';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal($('[data-command="1"] strong').textContent.startsWith('.1 · 市场雷达'), true);
  input.focus();
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  assert.equal($('#global-stock-search').hidden, true);

  // M6: data-status notice clears on view change and same-stock reload
  window.KlineDataStatus.setContext({ notice: '测试历史提示' });
  assert.match($('#data-status summary').textContent, /测试历史提示/);
  window.KlineDataStatus.setContext({ view: 'chart' });
  assert.doesNotMatch($('#data-status summary').textContent, /测试历史提示/);
  window.KlineDataStatus.setContext({ stock: '000001' });
  window.KlineDataStatus.setContext({ notice: '同股提示' });
  assert.match($('#data-status summary').textContent, /同股提示/);
  window.KlineDataStatus.setContext({ stock: '000001' });
  assert.doesNotMatch($('#data-status summary').textContent, /同股提示/);
  assert.deepEqual(ui.errors, []);
});

test('V3 UI quotes review fixes: technical->all preset resets view and patternDiag is non-draggable', async t => {
  const ui = setup(t, tradingFixture);
  const { $, window } = ui;
  const doc = window.document;
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');

  $('[data-view="quotes"]').click();
  await waitFor(() => doc.body.dataset.workspaceView === 'quotes' && $('#stock-quotes').getAttribute('aria-busy') === 'false');

  // M5a: technical -> all resets view from indicators back to all
  $('[data-screener-preset="technical"]').click();
  assert.equal($('[data-screener-preset="technical"]').getAttribute('aria-pressed'), 'true');
  $('[data-screener-preset="all"]').click();
  assert.equal($('[data-screener-preset="all"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('[data-screener-preset="technical"]').getAttribute('aria-pressed'), 'false');

  // M5c: patternDiag header is draggable="false" and Alt+ArrowLeft on adjacent column does not corrupt layout
  $('[data-screener-preset="patterns"]').click();
  await waitFor(() => ($('[data-quote-key="000001"] [data-field="patternDiag"]')?.textContent || '').includes('圆弧底'));
  assert.equal($('[data-quote-column="patternDiag"]').getAttribute('draggable'), 'false');
  const layoutBefore = $('[data-quote-header-layout="custom"]').getAttribute('aria-pressed');
  const afterDiag = $('[data-quote-column="patternDiag"]').nextElementSibling?.querySelector('[data-quote-sort]');
  if (afterDiag) {
    afterDiag.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true }));
  }
  assert.equal($('[data-quote-header-layout="custom"]').getAttribute('aria-pressed'), layoutBefore);
  assert.deepEqual(ui.errors, []);
});

test('trading-chart-review counts trades inside the first visible cycle bar', t => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { JSDOM } = require('jsdom');
  const parameters = require('../frontend/indicator-parameters.js');
  const dom = new JSDOM('<section id="chart"></section><section id="settings"><div class="trading-editor"></div></section>', {
    url: 'http://127.0.0.1:8765', runScripts: 'outside-only', pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const { window } = dom, doc = window.document;
  window.KlineTradingEngine = engine;
  window.KlineIndicatorParameters = parameters;
  window.KlineIndicators = indicators;
  window.HTMLElement.prototype.scrollIntoView = function () {};
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { if (this.open) { this.open = false; this.dispatchEvent(new window.Event('close')); } };
  window.eval(fs.readFileSync(path.join(__dirname, '../frontend/trading-chart-review.js'), 'utf8'));

  const cycleBars = [
    { date: '2026-01-06', time: '15:00', o: 10, h: 11, l: 9.8, c: 10.8, v: 1000, cycle: { start: '2026-01-05 15:00', end: '2026-01-06 15:00', confirmedAt: '2026-01-07 15:00', forming: false, sourceCount: 2 } },
    { date: '2026-01-08', time: '15:00', o: 10.8, h: 11.5, l: 10.5, c: 11.2, v: 1000, cycle: { start: '2026-01-07 15:00', end: '2026-01-08 15:00', confirmedAt: null, forming: true, sourceCount: 2 } },
  ];
  const baseCurve = [
    { index: 0, date: '2026-01-05', time: '15:00', openingEquity: 100000, equity: 100000 },
    { index: 1, date: '2026-01-06', time: '15:00', openingEquity: 100000, equity: 101000 },
    { index: 2, date: '2026-01-07', time: '15:00', openingEquity: 101000, equity: 102000 },
    { index: 3, date: '2026-01-08', time: '15:00', openingEquity: 102000, equity: 103000 },
  ];
  const review = window.createTradingChartReview({
    getChartPanel: () => doc.querySelector('#chart'),
    settingsRoot: doc.querySelector('#settings'),
    getChoices: () => [],
    getBars: () => cycleBars,
    // Viewport starts at first visible cycle's end ('2026-01-06 15:00'), while trade bought at '2026-01-05 15:00' inside that same cycle!
    getWindow: () => ({ start: '2026-01-06 15:00', end: '2026-01-08' }),
    onSelect: () => {},
    onRun: () => {},
    onDisplay: () => {},
    onFocusChart: () => {},
  });
  review.setActive(true);
  const result = {
    period: 'cycle',
    start: '2026-01-05',
    end: '2026-01-08',
    strategy: engine.template('ma'),
    summary: { totalReturn: 3, winRate: 100, closedTrades: 1, maxDrawdown: 0, profitFactor: null, averageReturn: 3, totalFees: 0 },
    cycleIntervals: [
      { start: '2026-01-05 15:00', end: '2026-01-06 15:00' },
      { start: '2026-01-07 15:00', end: '2026-01-08 15:00' },
    ],
    baseCurve,
    curve: baseCurve,
    trades: [{ status: 'open', buyDate: '2026-01-05', buyTime: '15:00', buyBarAt: '2026-01-05 15:00', sellDate: null, sellTime: null, sellBarAt: null, netProfit: 0, reason: '持仓中' }],
    baseTrades: [{ status: 'open', buyIndex: 0, sellIndex: null, netProfit: 0 }],
  };
  review.show(result);
  const rangeText = doc.querySelector('.trading-chart-range')?.textContent || '';
  assert.match(rangeText, /当前窗口 1笔交易/);
});
