const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture } = require('./ui-fixture.cjs');

test('permanent slot rhythm strip links with chart visibility, cursor, and window metrics', async t => {
  const ui = setup(t, allTimeframesFixture), { $, window } = ui;
  const doc = window.document;
  await waitFor(() => $('.chart-svg [data-bar-index]') && doc.querySelectorAll('.slot-rhythm-card').length === 8);

  const panel = $('[data-slot-rhythm-panel]');
  assert.equal(panel.hidden, false);
  assert.equal($('.analysis-section').open, false);
  assert.equal($('[data-rhythm-scope-badge]').textContent, '全部 8 时段');
  assert.equal($('[data-rhythm-reset]').hidden, true);
  assert.equal($('[data-slot-rhythm-detail]').hidden, true);

  const initialWindowMetrics = $('.window-metrics').textContent;
  const requestsBefore = ui.requests.length;

  // Clicking a card expands the inline rhythm detail bar without network requests.
  $('[data-rhythm-slot="10:30"]').click();
  assert.equal($('[data-rhythm-slot="10:30"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('[data-slot-rhythm-detail]').hidden, false);
  assert.match($('[data-slot-rhythm-detail]').textContent, /10:00–10:30/);
  assert.equal(ui.requests.length, requestsBefore);

  // Soloing a slot isolates the chart to that slot without altering windowMetrics (CHART-006).
  $('[data-rhythm-solo="10:30"]').click();
  await waitFor(() => $('.visible-count').textContent.startsWith('1 / 8 个'));
  assert.equal($('.window-metrics').textContent, initialWindowMetrics);
  assert.equal($('[data-rhythm-scope-badge]').textContent, '仅看 10:30');
  assert.equal($('[data-rhythm-reset]').hidden, false);
  assert.equal(doc.querySelectorAll('.slot-rhythm-card.is-muted').length, 7);
  assert.equal($('[data-rhythm-slot="10:30"]').classList.contains('is-muted'), false);

  // Resetting restores all 8 slots.
  $('[data-rhythm-reset]').click();
  await waitFor(() => $('.visible-count').textContent.startsWith('8 / 8 个'));
  assert.equal(doc.querySelectorAll('.slot-rhythm-card.is-muted').length, 0);
  assert.equal($('[data-rhythm-reset]').hidden, true);

  // Hiding the selected slot updates .slot-toggle, and locating re-shows it and pins the cursor.
  $('[data-rhythm-toggle="10:30"]').click();
  await waitFor(() => $('.visible-count').textContent.startsWith('7 / 8 个'));
  const toggles = [...doc.querySelectorAll('.slot-toggle')];
  assert.equal(toggles[1].getAttribute('aria-pressed'), 'false');
  $('[data-rhythm-locate="10:30"]').click();
  await waitFor(() => $('.visible-count').textContent.startsWith('8 / 8 个') && $('[data-candle-cursor-date] b').textContent.includes('10:30'));

  // Clicking "完整时段表" opens the slots tab inside analysis-section.
  $('[data-rhythm-open-table]').click();
  assert.equal($('.analysis-section').open, true);
  assert.equal($('.analysis-tab[aria-selected="true"]').dataset.analysis, 'slots');

  // Switching to day period hides the intraday rhythm strip cleanly.
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => $('.chart-period-button[data-period="day"]').getAttribute('aria-pressed') === 'true' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal($('[data-slot-rhythm-panel]').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('market statistics heatmap matrix supports drill-down, keyboard navigation, metric switch, and display modes', async t => {
  const ui = setup(t), { $, window } = ui;
  const doc = window.document;
  await waitFor(() => $('.chart-svg'));
  $('[data-view="statistics"]').click();
  await waitFor(() => !$('#stats-results').hidden && doc.querySelectorAll('#stats-matrix-body .heat-cell').length === 16);

  // Default view is matrix with 2 stocks x 8 slots; missing slot renders "—" with heat-empty.
  assert.equal($('#stats-matrix-layout').hidden, false);
  assert.equal($('#stats-ranking-table-wrap').hidden, true);
  const missingCell = $('[data-matrix-key="000002"][data-matrix-slot="15:00"]');
  assert.equal(missingCell.textContent, '—');
  assert.equal(missingCell.classList.contains('heat-empty'), true);

  const queriesBefore = ui.requests.filter(r => r.route === '/api/market-stats/query').length;

  // Clicking a cell updates the right-side drill-down without issuing a query.
  const targetCell = $('[data-matrix-key="000002"][data-matrix-slot="10:30"]');
  targetCell.click();
  assert.equal(targetCell.getAttribute('aria-pressed'), 'true');
  assert.match($('#stats-matrix-detail').textContent, /股票乙/);
  assert.match($('#stats-matrix-detail').textContent, /10:00–10:30/);
  assert.match($('#stats-matrix-detail').textContent, /相对市场超额/);
  assert.equal(ui.requests.filter(r => r.route === '/api/market-stats/query').length, queriesBefore);

  // ArrowRight moves selection and focus to 11:00; Enter opens the stock chart.
  targetCell.focus();
  targetCell.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  const nextCell = $('[data-matrix-key="000002"][data-matrix-slot="11:00"]');
  assert.equal(nextCell.getAttribute('aria-pressed'), 'true');
  assert.equal(doc.activeElement, nextCell);
  assert.match($('#stats-matrix-detail').textContent, /10:30–11:00/);

  // Switching metric updates cell formatting without extra queries.
  $('[data-matrix-metric="upRate"]').click();
  assert.equal($('[data-matrix-metric="upRate"]').getAttribute('aria-pressed'), 'true');
  assert.match($('[data-matrix-key="000001"][data-matrix-slot="10:00"]').textContent, /65\.0%/);
  $('[data-matrix-metric="avgAmplitude"]').click();
  assert.match($('#stats-matrix-scale').textContent, /振幅更大/);
  assert.equal(ui.requests.filter(r => r.route === '/api/market-stats/query').length, queriesBefore);

  // Switching to detailed table view toggles display without extra queries.
  $('[data-stats-display="table"]').click();
  assert.equal($('#stats-matrix-layout').hidden, true);
  assert.equal($('#stats-ranking-table-wrap').hidden, false);
  assert.equal(ui.requests.filter(r => r.route === '/api/market-stats/query').length, queriesBefore);

  // Switching back to matrix and then to period mode hides matrix cleanly.
  $('[data-stats-display="matrix"]').click();
  assert.equal($('#stats-matrix-layout').hidden, false);
  $('#stats-ranking-mode').value = 'period';
  $('#stats-ranking-mode').dispatchEvent(new window.Event('change'));
  await waitFor(() => $('#stats-ranking-title').textContent.includes('整段表现') && $('#stats-matrix-layout').hidden);
  assert.equal($('#stats-ranking-table-wrap').hidden, false);
  assert.equal($('[data-stats-display="matrix"]').disabled, true);

  // Switch back to slot mode and press Enter on a matrix cell to open the stock chart.
  $('.stats-rhythm-card[data-stats-slot="10:00"]').click();
  await waitFor(() => !$('#stats-matrix-layout').hidden && !$('[data-stats-display="matrix"]').disabled);
  const cellToOpen = $('[data-matrix-key="000002"][data-matrix-slot="10:00"]');
  cellToOpen.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await waitFor(() => $('.stock-view h2')?.textContent === '股票乙' && $('#app').getAttribute('aria-busy') === 'false');
  assert.deepEqual(ui.errors, []);
});

test('legacy saved market statistics preferences without displayMode or matrixMetric still restore cleanly', async t => {
  const year = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric' }).format(new Date());
  const legacyPrefs = {
    version: 1,
    year,
    settings: {
      state: { days: 60, start: null, end: null, scope: 'all', slot: '10:30', sort: 'upRate', order: 'desc', search: '', minSamples: 0, page: 1 },
      preset: '60',
      boardId: '',
      segmentMode: false,
      thresholds: { up: { value: 3, enabled: true }, down: { value: 3, enabled: true }, amplitude: { value: 5, enabled: true } },
      selectedRange: null,
      rankingMode: 'slot',
      periodSort: { sort: 'periodReturn', order: 'desc' },
      searchSettings: { validation: 'holdout70', horizon: 6, minSamples: 5, ranges: { up: { min: 0.5, max: 5, step: 0.5 }, down: { min: 0.5, max: 5, step: 0.5 }, amplitude: { min: 1, max: 8, step: 0.5 } } },
      comparison: {}
    }
  };
  const ui = setup(t, undefined, undefined, { 'kline30.market-preferences.v1': JSON.stringify(legacyPrefs) });
  const { $ } = ui;
  await waitFor(() => $('.chart-svg'));
  $('[data-view="statistics"]').click();
  await waitFor(() => !$('#stats-results').hidden && !$('#stats-matrix-layout').hidden);
  assert.equal($('#stats-slot').value, '10:30');
  assert.equal($('[data-stats-display="matrix"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('[data-matrix-metric="avgReturn"]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(ui.errors, []);
});
