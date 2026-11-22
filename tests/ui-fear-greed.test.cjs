const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, savedPreferences, indicators, indicatorParameters, allTimeframesFixture } = require('./ui-fixture.cjs');
const kinds = ['fearGreedAtr', 'fearGreedBoll', 'fearGreedPercent'];
const path = (ui, kind, side = 'lower') => ui.$(`[data-main-indicator="${kind}${side}"]`);
const input = (ui, kind, field) => ui.$(`.main-parameter-editor [data-parameter-group="${kind}"][data-parameter-field="${field}"]`);
const ready = ui => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false';
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const reads = ui => ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
const saved = ui => JSON.parse(ui.window.localStorage.getItem('kline30.chart-indicators.v3'));
function change(ui, selector, value) {
  const node = ui.$(selector); node.value = value;
  node.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
}
async function enable(ui) {
  for (const kind of kinds) ui.$(`[data-chart-overlay="${kind}"]`).click();
  await waitFor(() => kinds.every(kind => path(ui, kind)));
}

test('both entry points independently toggle six colored styled lines alongside MA without price requests', async t => {
  const ui = setup(t, allTimeframesFixture, null), { $, window } = ui;
  await waitFor(() => ready(ui));
  const initialReads = reads(ui);
  $('[data-chart-overlay="sma"]').click();
  await enable(ui);
  assert.equal(window.document.querySelectorAll('[data-main-indicator^="fearGreed"]').length, 6);
  assert.ok($('[data-main-indicator^="sma"]'));
  assert.deepEqual(saved(ui).overlays, ['sma', ...kinds]);
  for (const [i, kind] of kinds.entries()) {
    assert.equal($(`[data-chart-overlay="${kind}"]`).getAttribute('aria-pressed'), 'true');
    assert.equal($(`[data-main-mode="${kind}"]`).getAttribute('aria-pressed'), 'true');
    assert.equal(path(ui, kind).getAttribute('stroke'), '#45c791');
    assert.equal(path(ui, kind, 'upper').getAttribute('stroke'), '#f16b73');
    assert.equal(path(ui, kind).getAttribute('stroke-dasharray'), ['none', '6,4', '1,4'][i]);
    assert.ok(path(ui, kind).getAttribute('d').includes('L'));
    assert.equal(input(ui, kind, 'period').value, '20');
  }
  assert.equal(input(ui, 'fearGreedAtr', 'atrPeriod').value, '14');
  assert.match($('.indicator-legend').textContent, /恐慌线.*EMA20.*2×ATR14.*实线.*贪婪线/);
  assert.match($('.indicator-legend').textContent, /恐贪布林.*虚线.*恐贪百分比.*点线/);
  $('[data-main-mode="fearGreedBoll"]').click(); await frame(ui);
  assert.equal(path(ui, 'fearGreedBoll'), null);
  assert.ok(path(ui, 'fearGreedAtr')); assert.ok(path(ui, 'fearGreedPercent'));
  $('[data-main-mode="fearGreedBoll"]').click(); await frame(ui);
  $('[data-main-mode="ema"]').click(); await frame(ui);
  assert.ok(kinds.every(kind => path(ui, kind)), 'changing the moving-average preset preserves independent channels');
  assert.equal(reads(ui), initialReads);
  assert.deepEqual(ui.errors, []);
});

test('cursor and legend use full-history channel values through zoom, hidden slots and cached stock changes', async t => {
  const ui = setup(t, allTimeframesFixture, null), { $, window } = ui;
  await waitFor(() => ready(ui)); await enable(ui);
  const stock = $('.stock-view').stockData;
  const expected = indicators.calculateMain(stock.bars, saved(ui), { period: '30', calendar: stock.calendar });
  const target = stock.bars.at(-1), initialReads = reads(ui);
  const verify = () => {
    $(`[data-bar-index="${target.i}"]`).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    for (const line of expected.overlays) {
      const value = line.values[target.i].toFixed(2);
      assert.equal($(`[data-main-value="${line.key}"]`).textContent, value);
      assert.ok($('.tooltip').textContent.includes(line.label + ' ' + value));
    }
  };
  verify();
  $('.range-preset[data-days="1"]').click(); await frame(ui); verify();
  $('.slot-toggle').click(); await frame(ui); verify();
  assert.equal(reads(ui), initialReads);
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => ready(ui) && $('.stock-name h2').textContent === '股票乙');
  $('.stock-nav[data-key="000001"]').click(); await waitFor(() => ready(ui) && $('.stock-name h2').textContent === '股票甲');
  assert.equal(reads(ui), initialReads + 1, 'returning to the first stock uses cached prices');
  verify();
  assert.deepEqual(ui.errors, []);
});

test('algorithm parameters and sources isolate each timeframe and survive research schemes and reload', async t => {
  const ui = setup(t, allTimeframesFixture, null), { $, window } = ui;
  await waitFor(() => ready(ui)); await enable(ui);
  input(ui, 'fearGreedAtr', 'period').value = '7';
  input(ui, 'fearGreedAtr', 'atrPeriod').value = '4';
  input(ui, 'fearGreedAtr', 'multiplier').value = '1.5';
  input(ui, 'fearGreedBoll', 'multiplier').value = '3';
  input(ui, 'fearGreedPercent', 'percent').value = '6';
  $('.main-parameter-editor .indicator-apply').click(); await frame(ui);
  assert.equal(saved(ui).periodOverrides['30'].fearGreedAtr.period, 7);
  assert.equal(saved(ui).dailyParameters.fearGreedAtr.period, 20);
  change(ui, '[data-price-kind="fearGreedAtr"][data-price-role="price"]', 'open');
  change(ui, '[data-price-kind="fearGreedBoll"][data-price-role="price"]', 'low');
  await frame(ui);
  assert.match($('.indicator-legend').textContent, /EMA7.*1.5×ATR4.*开盘价/);
  assert.match($('.indicator-legend').textContent, /MA20.*3×标准差20.*最低价/);
  $('.chart-period-button[data-period="day"]').click(); await waitFor(() => ready(ui) && input(ui, 'fearGreedAtr', 'period')?.value === '20');
  input(ui, 'fearGreedPercent', 'period').value = '5';
  $('.main-parameter-editor .indicator-apply').click(); await frame(ui);
  assert.equal(saved(ui).periodOverrides['30'].fearGreedAtr.period, 7, 'daily edits retain current-bar overrides');
  $('.chart-period-button[data-period="30"]').click(); await waitFor(() => ready(ui) && input(ui, 'fearGreedAtr', 'period')?.value === '7');
  $('.scheme-name').value = '恐贪三通道'; $('.scheme-save').click();
  const snapshot = saved(ui);
  $('.indicator-reset').click(); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && path(ui, 'fearGreedAtr'));
  assert.deepEqual(saved(ui), snapshot);
  const reopened = setup(t, allTimeframesFixture, null, savedPreferences(ui));
  await waitFor(() => ready(reopened) && path(reopened, 'fearGreedAtr'));
  assert.deepEqual(saved(reopened), snapshot);
  input(reopened, 'fearGreedAtr', 'multiplier').value = '0';
  reopened.$('.main-parameter-editor .indicator-apply').click();
  assert.match(reopened.$('.indicator-status').textContent, /倍数/);
  assert.deepEqual(saved(reopened), snapshot, 'invalid drafts cannot overwrite valid saved parameters');
  // Resetting the one edited channel leaves hidden channels' overrides intact.
  reopened.$('[data-main-mode="fearGreedBoll"]').click();
  reopened.$('[data-main-mode="fearGreedPercent"]').click();
  reopened.$('.main-parameter-editor .parameter-reset').click();
  await frame(reopened);
  assert.equal(input(reopened, 'fearGreedAtr', 'period').value, '20');
  assert.equal(saved(reopened).periodOverrides['30'].fearGreedBoll.multiplier, 3);
  assert.equal(saved(reopened).periodOverrides['30'].fearGreedPercent.percent, 6);
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
});

test('log scale omits nonpositive geometry while cursor values and channel calculations stay intact', async t => {
  const settings = { ...indicators.defaults(), overlays: kinds };
  settings.dailyParameters.fearGreedAtr = { period: 2, atrPeriod: 2, multiplier: 100 };
  settings.dailyParameters.fearGreedBoll = { period: 2, multiplier: 100 };
  settings.dailyParameters.fearGreedPercent = { period: 2, percent: 200 };
  const ui = setup(t, allTimeframesFixture, null, {
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }),
    'kline30.chart-indicators.v3': JSON.stringify(settings)
  }), { $, window } = ui;
  await waitFor(() => ready(ui) && path(ui, 'fearGreedPercent'));
  const before = kinds.map(kind => path(ui, kind).getAttribute('d')), initialReads = reads(ui);
  $('[data-bar-index="9"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const tooltip = $('.tooltip').textContent;
  change(ui, '[data-price-scale]', 'log'); await waitFor(() => $('.chart-svg').dataset.priceScale === 'log');
  for (const kind of kinds) {
    assert.equal(path(ui, kind).getAttribute('d'), '');
    assert.ok(path(ui, kind, 'upper').getAttribute('d').includes('L'));
  }
  for (const node of window.document.querySelectorAll('.chart-svg path')) assert.doesNotMatch(node.getAttribute('d'), /NaN|Infinity/);
  assert.equal($('.tooltip').textContent, tooltip);
  change(ui, '[data-price-scale]', 'linear'); await waitFor(() => $('.chart-svg').dataset.priceScale === 'linear');
  assert.deepEqual(kinds.map(kind => path(ui, kind).getAttribute('d')), before);
  assert.equal(reads(ui), initialReads);
  assert.deepEqual(ui.errors, []);
});

test('legacy saved charts keep their old selections and migrate new channel defaults without enabling them', async t => {
  const settings = { ...indicators.defaults(), overlays: ['ema'] };
  for (const kind of kinds) delete settings.dailyParameters[kind];
  const ui = setup(t, allTimeframesFixture, null, { 'kline30.chart-indicators.v3': JSON.stringify(settings) });
  await waitFor(() => ready(ui));
  assert.equal(ui.window.document.querySelectorAll('[data-main-indicator^="fearGreed"]').length, 0);
  await enable(ui);
  assert.ok(ui.$('[data-main-indicator^="ema"]'));
  assert.deepEqual(indicatorParameters.resolveParameters(saved(ui), '30').fearGreedAtr, { period: 20, atrPeriod: 14, multiplier: 2 });
  assert.deepEqual(ui.errors, []);
});
