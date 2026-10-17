const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, indicators, savedPreferences, year } = require('./ui-fixture.cjs');

const key = 'kline30.chart-indicators.v3';
const prices = [110, 90, 100, 120, 80];
function fixture(req) {
  const response = allTimeframesFixture(req);
  return response?.json().then(data => {
    data.bars = data.bars.map((row, i) => {
      const c = prices[i % prices.length];
      return [row[0], row[1], c, c + 10, c - 10, c, 100];
    });
    data.previousCloses = Object.fromEntries(data.bars.map((row, i) => [row[0], { date: row[0], close: i ? prices[(i - 1) % prices.length] : 100 }]));
    data.periodStarts = Object.fromEntries(data.bars.map(row => [row[0], row[0]]));
    return new Response(JSON.stringify(data));
  });
}
function storage(duplicate = false) {
  let settings = indicators.activateSubPane(indicators.defaults(), 2);
  if (duplicate) settings = indicators.updateSubPane(settings, 4, { subIndicator: 'changeAmplitude', changeAmplitudePeriods: { day: 3 } });
  settings.subPanes.forEach((pane, i) => { pane.visible = i === 1 || duplicate && i === 3; });
  settings.records.enabled = false;
  return { [key]: JSON.stringify(settings),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', adjustment: 'none', period: 'day' }) };
}
const ready = ui => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false';
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const saved = ui => JSON.parse(ui.window.localStorage.getItem(key));
const pane = (ui, n = 2) => ui.$(`.chart-svg > g[data-sub-pane="${n}"]`);
const legend = (ui, n = 2) => ui.$(`.sub-indicator-legend[data-sub-pane="${n}"]`);
const information = (ui, n = 2) => ui.$(`[data-tooltip-sub-pane="${n}"]`);
const columns = ui => [...pane(ui).querySelectorAll('[data-sub-histogram-index]')].map(node => Number(node.dataset.subHistogramIndex)).sort((a, b) => a - b);
const input = async (ui, selector, value, type = 'input') => {
  const node = ui.$(selector); node.value = String(value);
  node.dispatchEvent(new ui.window.Event(type, { bubbles: true })); await frame(ui);
};
const setN = (ui, n) => input(ui, '.change-amplitude-periods', n);
const edit = (ui, n) => input(ui, '.active-sub-pane', n, 'change');
const cursor = (ui, index) => ui.$(`[data-bar-index="${index}"]`).dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
async function period(ui, p) {
  ui.$(`.chart-period-button[data-period="${p}"]`).click();
  await waitFor(() => ready(ui) && ui.$('.chart-period-button[aria-pressed="true"]').dataset.period === p);
}

test('N updates raw cursor, labels, thresholds, Top and independent window/history statistics without requests or main recalculation', async t => {
  const ui = setup(t, fixture, null, storage(true));
  await waitFor(() => ready(ui));
  assert.match(information(ui).textContent, /有效 10根 · 缺失 0根/);
  assert.match(information(ui, 4).textContent, /有效 8根 · 缺失 2根/);
  const requests = ui.requests.length, viewport = ui.$('.stock-view').getDateWindow();
  const candle = ui.$('[data-candle-body-index="2"]').outerHTML;
  let mainCalls = 0;
  const calculateMain = ui.window.KlineIndicators.calculateMain;
  ui.window.KlineIndicators.calculateMain = (...args) => { mainCalls++; return calculateMain(...args); };
  cursor(ui, 2);
  await setN(ui, 2);
  assert.match(legend(ui).textContent, /涨跌幅及振幅（2日）/);
  assert.match(ui.$('.sub-indicator-description').textContent, /计算周期数N：2日/);
  assert.match(legend(ui).querySelector('[data-sub-window-summary]').textContent, /有效 9 \/ 10 根 · 缺失 1 根/);
  assert.match(information(ui).textContent, /有效 9根 · 缺失 1根/);
  assert.match(information(ui, 4).textContent, /有效 8根 · 缺失 2根/);
  assert.match(legend(ui).querySelector('[data-sub-reading="change"]').textContent, /-9\.09%/);
  assert.match(legend(ui).querySelector('[data-sub-reading="amplitude"]').textContent, /27\.27%/);
  const labels = pane(ui).querySelector('[data-sub-column-index="2"]');
  assert.equal(labels.querySelector('[data-sub-column-label="change"]').textContent, '-9.09');
  assert.equal(labels.querySelector('[data-sub-column-label="amplitude"]').textContent, '27.27');
  await input(ui, '.change-amplitude-top-mode', 'both', 'change');
  await input(ui, '.change-amplitude-top-percent', 50);
  assert.deepEqual(columns(ui), [1, 3, 4, 8, 9]);
  await input(ui, '[data-change-amplitude-threshold="change"]', 15);
  assert.deepEqual(columns(ui), [3, 4, 8, 9]);
  assert.match(legend(ui).querySelector('[data-sub-top-statistics]').textContent, /合计 4 根/);
  assert.match(legend(ui).querySelector('[data-sub-reading="change"]').textContent, /-9\.09%（已过滤）/);
  assert.match(legend(ui).querySelector('[data-sub-window-summary]').textContent, /有效 9 \/ 10 根/);
  ui.$('.change-amplitude-clear').click(); await frame(ui);
  assert.equal(ui.$('.change-amplitude-periods').value, '2');
  assert.equal(saved(ui).subPanes[1].changeAmplitudePeriods.day, 2);
  assert.equal(legend(ui).querySelector('[data-sub-top-statistics]'), null);
  await setN(ui, 3);
  assert.match(information(ui).textContent, /有效 8根 · 缺失 2根/);
  await setN(ui, 1);
  assert.match(information(ui).textContent, /有效 10根 · 缺失 0根/);
  assert.match(information(ui, 4).textContent, /有效 8根 · 缺失 2根/);
  assert.equal(ui.$('[data-candle-body-index="2"]').outerHTML, candle);
  assert.deepEqual(ui.$('.stock-view').getDateWindow(), viewport);
  assert.equal(ui.requests.length, requests);
  assert.equal(mainCalls, 0);
  assert.deepEqual(ui.errors, []);
});

test('each pane and timeframe remembers N through navigation, reload and research schemes; unconfigured periods default to one', async t => {
  const ui = setup(t, fixture, null, storage(true));
  await waitFor(() => ready(ui));
  assert.equal(ui.$('[data-change-amplitude-unit]').textContent, '日');
  await setN(ui, 5);
  await period(ui, '30');
  assert.equal(ui.$('.change-amplitude-periods').value, '1');
  assert.equal(ui.$('[data-change-amplitude-unit]').textContent, '根');
  await setN(ui, 8);
  await period(ui, 'week');
  assert.equal(ui.$('.change-amplitude-periods').value, '1');
  assert.equal(ui.$('[data-change-amplitude-unit]').textContent, '周');
  await period(ui, 'day');
  assert.equal(ui.$('.change-amplitude-periods').value, '5');
  await edit(ui, 4);
  assert.equal(ui.$('.change-amplitude-periods').value, '3');
  await edit(ui, 2);
  assert.equal(ui.$('.change-amplitude-periods').value, '5');
  ui.$('.scheme-name').value = '各周期N'; ui.$('.scheme-save').click();
  const reopened = setup(t, fixture, null, savedPreferences(ui));
  await waitFor(() => ready(reopened));
  assert.equal(reopened.$('.change-amplitude-periods').value, '5');
  await period(reopened, '30');
  assert.equal(reopened.$('.change-amplitude-periods').value, '8');
  await setN(ui, 2);
  ui.$('.scheme-restore').click();
  await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复') && ready(ui));
  assert.equal(ui.$('.change-amplitude-periods').value, '5');
  await period(ui, '30');
  assert.equal(ui.$('.change-amplitude-periods').value, '8');
  assert.deepEqual(saved(ui).subPanes[1].changeAmplitudePeriods, { day: 5, 30: 8 });
  assert.deepEqual(saved(ui).subPanes[3].changeAmplitudePeriods, { day: 3 });
  assert.equal(saved(ui).version, 4);
  assert.deepEqual(ui.errors, []); assert.deepEqual(reopened.errors, []);
});

test('invalid N preserves saved results and viewport; parameter button and Alt I focus N; insufficient history explains blanks', async t => {
  const ui = setup(t, fixture, null, storage());
  await waitFor(() => ready(ui)); await setN(ui, 2);
  const before = columns(ui), requests = ui.requests.length;
  for (const n of ['', 'invalid', 0, -1, 1.5, 12001]) {
    await setN(ui, n);
    assert.match(ui.$('.change-amplitude-status').textContent, /1—12000的整数/);
    assert.equal(ui.$('.change-amplitude-periods').checkValidity(), false);
    assert.equal(saved(ui).changeAmplitudePeriods.day, 2);
    assert.deepEqual(columns(ui), before);
  }
  await setN(ui, 3);
  assert.equal(ui.$('.change-amplitude-periods').checkValidity(), true);
  assert.equal(ui.$('.change-amplitude-status').textContent, '');
  ui.$('.sub-parameter-edit').click();
  assert.equal(ui.window.document.activeElement, ui.$('.change-amplitude-periods'));
  ui.$('.chart-scroll').focus();
  ui.$('.chart-scroll').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'i', altKey: true, bubbles: true, cancelable: true }));
  assert.equal(ui.window.document.activeElement, ui.$('.change-amplitude-periods'));
  await setN(ui, 12000);
  assert.match(pane(ui).querySelector('[data-sub-empty="changeAmplitude"]').textContent, /历史不足12000日/);
  cursor(ui, 2);
  assert.match(legend(ui).querySelector('[data-sub-reading="change"]').textContent, /历史不足12000日/);
  assert.match(information(ui).textContent, /有效 0根 · 缺失 10根/);
  assert.equal(ui.requests.length, requests);
  assert.doesNotMatch(ui.$('.chart-svg').innerHTML, /NaN|Infinity/);
  assert.deepEqual(ui.errors, []);
});

test('window, hidden slots and panning keep interval calculations from complete loaded history including offscreen baselines', async t => {
  const ui = setup(t, fixture, null, storage());
  await waitFor(() => ready(ui)); await setN(ui, 3);
  const value = pane(ui).querySelector('[data-sub-histogram-index="8"]').getAttribute('data-sub-change-value');
  const requests = ui.requests.length;
  ui.$('.stock-view').setDateWindow(8, 1); await frame(ui);
  assert.equal(pane(ui).querySelector('[data-sub-histogram-index="8"]').getAttribute('data-sub-change-value'), value);
  assert.match(legend(ui).querySelector('[data-sub-window-summary]').textContent, /有效 1 \/ 1 根/);
  assert.match(information(ui).textContent, /有效 8根 · 缺失 2根/);
  await period(ui, '30'); await setN(ui, 3);
  ui.$('.stock-view').setDateWindow(0, 10); await frame(ui);
  const index = 10;
  const previous = pane(ui).querySelector(`[data-sub-histogram-index="${index}"]`).getAttribute('data-sub-change-value');
  ui.$('.slot-toggle').click(); await frame(ui);
  assert.equal(pane(ui).querySelector(`[data-sub-histogram-index="${index}"]`).getAttribute('data-sub-change-value'), previous);
  const minuteRequests = ui.requests.length;
  ui.$('.stock-view').setDateWindow(1, 2); await frame(ui);
  assert.equal(pane(ui).querySelector(`[data-sub-histogram-index="${index}"]`).getAttribute('data-sub-change-value'), previous);
  assert.equal(ui.requests.length, minuteRequests);
  assert.ok(minuteRequests > requests, 'only the timeframe change loads its existing market-data endpoint');
  assert.deepEqual(ui.errors, []);
});
