const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, tradingFixture } = require('./ui-fixture.cjs');

test('V3 fresh landing opens 1 市场雷达 with 4 macro KPIs, 3 sub-views, and cross-view basket handoff', async t => {
  const ui = setup(t, allTimeframesFixture, undefined, {}, { freshView: true });
  const { $, window } = ui;
  const doc = window.document;

  await waitFor(() => doc.body.dataset.workspaceView === 'statistics' && !$('#stats-results').hidden);

  // Top nav order reflects V3 5-stage workflow: statistics -> quotes -> chart -> comparison -> trading.
  const navOrder = [...doc.querySelectorAll('.view-switch [data-view]')].map(btn => btn.dataset.view);
  assert.deepEqual(navOrder, ['statistics', 'quotes', 'chart', 'comparison', 'trading']);
  assert.equal($('[data-view="statistics"]').getAttribute('aria-pressed'), 'true');

  // Market Radar shows 4 macro KPI cards + summary wrapped in details.
  assert.equal(doc.querySelectorAll('#stats-macro-kpis .stats-kpi-card').length, 4);
  assert.match($('#stats-macro-kpis').textContent, /有效参与样本/);
  assert.match($('#stats-macro-kpis').textContent, /全市场最强时段/);
  assert.equal($('.stats-summary-table-details').open, false);

  // Switch between 3 Market Radar sub-tabs cleanly.
  $('[data-statistics-tab="segments"]').click();
  assert.equal($('#market-statistics').dataset.radarPane, 'segments');
  $('[data-statistics-tab="indicators"]').click();
  assert.equal($('#indicator-statistics').hidden, false);
  assert.equal($('#market-statistics').hidden, true);
  $('[data-statistics-tab="slots"]').click();
  assert.equal($('#market-statistics').hidden, false);
  assert.equal($('#market-statistics').dataset.radarPane, 'matrix');

  // Add stock to cross-view basket from Market Radar detail panel and inspect popover.
  const basketBtn = $('[data-matrix-basket="000001"]');
  assert.ok(basketBtn);
  basketBtn.click();
  assert.equal($('#workbench-basket-count').textContent, '1');
  $('#workbench-basket-toggle').click();
  assert.equal($('#research-basket-popover').hidden, false);
  assert.match($('#research-basket-popover').textContent, /股票甲/);

  // Send basket items directly into Comparison view (4 同图对比).
  $('[data-basket-send-comparison]').click();
  await waitFor(() => doc.body.dataset.workspaceView === 'comparison' && $('#stock-comparison').dataset.drawn);
  assert.ok($('[data-comparison-import-basket]'));
  assert.match($('[data-comparison-v3-filter-summary]').textContent, /过滤条件/);
  assert.deepEqual(ui.errors, []);
});

test('V3 right sidebar consolidates into 3 task groups and Ctrl+K command search jumps across views', async t => {
  const ui = setup(t, allTimeframesFixture);
  const { $, window } = ui;
  const doc = window.document;
  await waitFor(() => $('.chart-svg [data-bar-index]'));

  // Right sidebar exposes 3 V3 groups: research / overlay / style.
  assert.equal($('.v3-tool-groups').hidden, false);
  assert.equal($('#chart-tools').dataset.v3Group, 'overlay');
  $('[data-v3-tool-group="research"]').click();
  assert.equal($('#chart-tools').dataset.v3Group, 'research');
  assert.equal($('#chart-information').hidden, false);
  assert.equal($('.tool-tabs').hidden, true);

  $('[data-v3-tool-group="style"]').click();
  assert.equal($('#chart-tools').dataset.v3Group, 'style');
  assert.equal($('#candle-color-tools').hidden, false);
  assert.equal($('.tool-tabs').hidden, false);

  // Add current stock to basket via toolbar toggle & toggle sidebar gear.
  $('#basket-current-stock').click();
  assert.equal($('#workbench-basket-count').textContent, '1');
  $('#stock-nav-settings-toggle').click();
  assert.equal($('#stock-navigation').classList.contains('is-settings-open'), true);

  // Ctrl+K opens global command search and .2 jumps to 2 选股扫描.
  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true }));
  assert.equal($('#global-stock-search').hidden, false);
  const input = $('#global-stock-search-input');
  input.value = '.2';
  input.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.ok($('[data-command="2"]'));
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await waitFor(() => doc.body.dataset.workspaceView === 'quotes' && $('#stock-quotes').getAttribute('aria-busy') === 'false');
  assert.deepEqual(ui.errors, []);
});

test('V3 选股扫描 pattern scan, row checkboxes, batch compare, and 5 策略实验 6-KPI strip', async t => {
  const ui = setup(t, tradingFixture);
  const { $, window } = ui;
  const doc = window.document;
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');

  $('[data-view="quotes"]').click();
  await waitFor(() => doc.body.dataset.workspaceView === 'quotes' && $('#stock-quotes').getAttribute('aria-busy') === 'false');

  // Switch preset to classic pattern scan (all stocks + /api/quotes/patterns).
  $('[data-screener-preset="patterns"]').click();
  await waitFor(() => ($('[data-quote-key="000001"] [data-field="patternDiag"]')?.textContent || '').includes('圆弧底'));
  assert.match($('[data-quote-key="000001"] [data-field="patternDiag"]').textContent, /91\.2%/);

  // Check a row and trigger floating batch action bar -> Comparison.
  const checkbox = $('[data-quote-check="000001"]');
  checkbox.checked = true;
  checkbox.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($('[data-screener-batch-bar]').hidden, false);
  $('[data-screener-send-comparison]').click();
  await waitFor(() => doc.body.dataset.workspaceView === 'comparison' && $('#stock-comparison').dataset.drawn);

  // Switch to 5 策略实验 and verify 6-KPI strip renders after backtest.
  $('[data-view="trading"]').click();
  await waitFor(() => doc.querySelectorAll('.trading-kpi-card').length === 6);
  assert.equal($('.trading-lab-tabs').hidden, false);
  assert.match($('.trading-kpi-grid').textContent, /策略总收益/);
  assert.match($('.trading-kpi-grid').textContent, /相对持有超额/);
  assert.deepEqual(ui.errors, []);
});
