const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, indicators, savedPreferences, year } = require('./ui-fixture.cjs');
const quoteFixture = require('./quote-table-fixture.cjs');
const key = 'kline30.chart-indicators.v3';
const saved = ui => JSON.parse(ui.window.localStorage.getItem(key));
const ready = ui => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false';
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
async function setN(ui, value) {
  const input = ui.$('.body-change-periods'); input.value = String(value);
  input.dispatchEvent(new ui.window.Event('input', { bubbles: true })); await frame(ui);
}
const rows = ui => [...ui.root.querySelectorAll('[data-quote-key]')].map(row => row.dataset.quoteKey);

test('body pane renders raw signed returns, zero line, N and actual range; N restores per slot, timeframe and research scheme', async t => {
  let settings = indicators.updateSubPane(indicators.defaults(), 2, { subIndicator: 'bodyChange' });
  settings = indicators.updateSubPane(settings, 4, { subIndicator: 'bodyChange', bodyChangePeriods: { day: 3 } });
  settings = indicators.activateSubPane(settings, 2);
  settings.subPanes.forEach((pane, i) => { pane.visible = [1, 3].includes(i); });
  settings.priceSources.default = 'high';
  const ui = setup(t, allTimeframesFixture, null, { [key]: JSON.stringify(settings),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', adjustment: 'none', period: 'day' }) });
  await waitFor(() => ready(ui));
  const requestCount = ui.requests.length;
  const legend = () => ui.$('.sub-indicator-legend[data-sub-pane="2"]');
  assert.equal(ui.$('.body-change-controls').hidden, false);
  assert.equal(ui.$('.body-change-periods').value, '1');
  assert.ok(ui.$('.chart-svg > g[data-sub-pane="2"] [data-sub-reference="0"]'));
  ui.$('[data-bar-index="2"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  await setN(ui, 2);
  assert.match(legend().textContent, /实体涨幅.*N=2/);
  assert.match(legend().textContent, new RegExp(`${year}-01-06 15:00 — ${year}-01-07 15:00`));
  assert.match(legend().querySelector('[data-sub-reading="bodyChange"]').textContent, /\+13.64%/);
  assert.match(ui.$('[data-tooltip-sub-pane="2"]').textContent, /N=2/);
  assert.match(ui.$('[data-body-change-range]').textContent, /N=2/);
  assert.equal(saved(ui).subPanes[3].bodyChangePeriods.day, 3);
  assert.equal(ui.requests.length, requestCount);
  for (const invalid of ['', 0, -1, 1.5, 12001]) {
    await setN(ui, invalid);
    assert.match(ui.$('.body-change-status').textContent, /1—12000/);
    assert.equal(saved(ui).bodyChangePeriods.day, 2);
  }
  await setN(ui, 12000);
  assert.match(ui.$('[data-sub-empty="bodyChange"]').textContent, /历史不足12000日/);
  await setN(ui, 5);
  ui.$('.chart-period-button[data-period="30"]').click();
  await waitFor(() => ready(ui) && ui.$('.body-change-periods').value === '1');
  await setN(ui, 8);
  ui.$('.scheme-name').value = '实体N'; ui.$('.scheme-save').click();
  const reopened = setup(t, allTimeframesFixture, null, savedPreferences(ui)); await waitFor(() => ready(reopened));
  assert.equal(reopened.$('.body-change-periods').value, '8');
  await setN(ui, 2); ui.$('.scheme-restore').click();
  await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复') && ready(ui));
  assert.equal(ui.$('.body-change-periods').value, '8');
  ui.$('.sub-parameter-edit').click();
  assert.equal(ui.window.document.activeElement, ui.$('.body-change-periods'));
  ui.$('.chart-period-button[data-period="day"]').click();
  await waitFor(() => ready(ui) && ui.$('.body-change-periods').value === '5');
  assert.deepEqual(saved(ui).subPanes[1].bodyChangePeriods, { day: 5, 30: 8 });
  assert.deepEqual(ui.errors, []); assert.deepEqual(reopened.errors, []);
});

test('body histogram uses red gains, green losses and a zero tick, independent of candle color source', async t => {
  const settings = indicators.updateSubPane(indicators.defaults(), 1, { subIndicator: 'bodyChange' });
  settings.colorMode = 'todayOpen';
  const ui = setup(t, req => {
    const response = allTimeframesFixture(req);
    return response?.json().then(data => {
      data.bars = data.bars.map((row, i) => [row[0], row[1], 10, 13, 7, [12, 8, 10][i % 3], 100]);
      return new Response(JSON.stringify(data));
    });
  }, null, { [key]: JSON.stringify(settings),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', adjustment: 'none', period: 'day' }) });
  await waitFor(() => ready(ui));
  const pane = ui.$('.chart-svg > g[data-sub-pane="1"]');
  assert.ok(pane.querySelector('[data-sub-histogram-index][fill="var(--up)"]'));
  const falling = pane.querySelector('[data-sub-histogram-index][fill="var(--down)"]');
  assert.ok(falling);
  assert.ok(pane.querySelector('line[data-sub-histogram-index]'));
  ui.$(`[data-bar-index="${falling.dataset.subHistogramIndex}"]`).dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  assert.match(ui.$('[data-sub-reading="bodyChange"]').textContent, /-20.00%/);
  assert.deepEqual(ui.errors, []);
});

test('quote body columns support signed raw sorting, filters, summaries and saved column settings without extra requests', async t => {
  const values = [-3, 0, 2.004, 2.006, null];
  const options = { count: 5, quoteValues: key => ({ bodyChangePct: values[Number(key) - 1] }),
    analysisValues: key => ({ windows: Object.fromEntries(['1', 'prev', '3', '7', '13', '23', '37'].map(n => [n, { bodyChangePct: values[Number(key) - 1] }])) }) };
  const ui = quoteFixture.setup(t, options); ui.activate(); await ui.settled();
  assert.equal(ui.$('[data-quote-key="000003"] [data-field="bodyChangePct"]').textContent, '+2.00%');
  assert.equal(ui.$('[data-quote-key="000001"] [data-field="bodyChangePct"]').textContent, '-3.00%');
  assert.equal(ui.summary('bodyChangePct').textContent, '+0.25%');
  assert.equal(ui.summary('bodyChangePct', 'median').textContent, '+1.00%');
  for (const n of ['1', 'prev', '3', '7', '13', '23', '37']) assert.equal(ui.summary(`w${n}:bodyChangePct`).textContent, '+0.25%');
  const count = ui.requests.length;
  ui.$('[data-quote-sort="bodyChangePct"]').click();
  assert.deepEqual(rows(ui), ['000001', '000002', '000003', '000004', '000005']);
  ui.$('[data-quote-sort="bodyChangePct"]').click();
  assert.deepEqual(rows(ui), ['000004', '000003', '000002', '000001', '000005']);
  ui.$('[data-quote-filter-add]').click(); ui.change('[data-quote-filter-field]', 'w3:bodyChangePct');
  ui.change('[data-quote-filter-op]', 'gt'); ui.$('[data-quote-filter-value]').value = '2.005';
  ui.$('[data-quote-filter-form]').dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));
  assert.deepEqual(rows(ui), ['000004']);
  assert.equal(ui.summary('bodyChangePct').textContent, '+2.01%');
  ui.$('[data-quote-visible="w3:bodyChangePct"]').click();
  assert.equal(ui.$('[data-quote-column="w3:bodyChangePct"]'), null);
  assert.equal(ui.requests.length, count);
  const restored = quoteFixture.setup(t, { ...options, saved: ui.table.capture() }); restored.activate(); await restored.settled();
  assert.deepEqual(rows(restored), ['000004']);
  assert.equal(restored.$('[data-quote-column="w3:bodyChangePct"]'), null);
});
