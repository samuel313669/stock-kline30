const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, rangeReturnFixture, allTimeframesFixture, savedPreferences,
  tradingFixture, tradingStorage, year } = require('./ui-fixture.cjs');
const key = 'kline30.chart-indicators.v3';
const config = () => {
  const settings = indicators.activateSubPane(indicators.defaults(), 3);
  settings.subPanes.forEach((pane, index) => { pane.visible = index === 2; });
  return settings;
};
const storage = (settings = config(), period = 'day') => ({ [key]: JSON.stringify(settings),
  'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', adjustment: 'none', period }) });
const current = ui => JSON.parse(ui.window.localStorage.getItem(key));
const rendered = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const ready = ui => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false';
const root = (ui, number = 3) => `.sub-indicator-legend[data-sub-pane="${number}"]`;
const stats = (ui, series, number = 3) => ui.$(`${root(ui, number)} [data-range-return-top-series="${series}"]`);
const columns = (ui, series, number = 3) => [...ui.window.document.querySelectorAll(
  `.chart-svg > g[data-sub-pane="${number}"] [data-sub-histogram-series="${series}"]`)]
  .map(node => Number(node.dataset.subHistogramIndex)).sort((a, b) => a - b);
const mode = async (ui, value) => {
  ui.$('.range-return-top-mode').value = value;
  ui.$('.range-return-top-mode').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await rendered(ui);
};
const percent = async (ui, value) => {
  ui.$('.range-return-top-percent').value = String(value);
  ui.$('.range-return-top-percent').dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  await rendered(ui);
};
const edit = async (ui, number) => {
  ui.$('.active-sub-pane').value = String(number);
  ui.$('.active-sub-pane').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await rendered(ui);
};

test('each interval and daily columns retain their own Top, show full statistics and keep raw pinned readings', async t => {
  const ui = setup(t, rangeReturnFixture, null, storage());
  await waitFor(() => ready(ui));
  assert.equal(ui.$('.range-return-filter').hidden, false);
  assert.equal(ui.$('.change-amplitude-filter').hidden, true);
  assert.equal(stats(ui, 'dailyReturn'), null);
  ui.$('[data-bar-index="21"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  const raw = ui.$(`${root(ui)} [data-sub-reading="rangeReturn5"]`).textContent;
  const reads = ui.requests.length, calculations = { main: 0, sub: 0 };
  for (const name of ['calculateMain', 'calculateSub']) {
    const original = ui.window.KlineIndicators[name];
    ui.window.KlineIndicators[name] = (...args) => { calculations[name === 'calculateMain' ? 'main' : 'sub']++; return original(...args); };
  }
  await mode(ui, 'both');
  assert.deepEqual(columns(ui, 'dailyReturn'), [1, 13, 14, 25, 39]);
  assert.deepEqual(columns(ui, 'rangeReturn5'), [15, 16, 27, 28, 41]);
  assert.deepEqual(columns(ui, 'rangeReturn9'), [17, 18, 29, 30]);
  assert.deepEqual(columns(ui, 'rangeReturn20'), [22, 35, 36]);
  assert.deepEqual(columns(ui, 'rangeReturn30'), [30, 40]);
  assert.match(stats(ui, 'rangeReturn5').textContent, /上涨Top 10%：显示 2 \/ 18 根.*下跌Top 10%：显示 3 \/ 22 根/);
  assert.match(stats(ui, 'rangeReturn5').textContent, /上涨 2 根（40\.00%）.*下跌 3 根（60\.00%）.*合计 5 根/);
  assert.match(stats(ui, 'rangeReturn5').textContent, /上涨统计：次数 2.*最大涨幅.*最小涨幅.*平均涨幅.*中位涨幅/);
  assert.match(stats(ui, 'rangeReturn5').textContent, /下跌统计：次数 3.*最大跌幅 -14\.62%.*最小跌幅 -13\.85%/);
  assert.equal(ui.$(`${root(ui)} [data-sub-reading="rangeReturn5"]`).textContent, raw + '（已过滤）');
  assert.match(ui.$('.sub-information-groups').textContent, /5日涨幅.*（已过滤）/);
  assert.equal(ui.$(root(ui)).dataset.readingIndex, '21');
  assert.equal(ui.$('[data-sub-reference="-50"]').getAttribute('data-sub-reference'), '-50');
  const long = ui.$('[data-sub-histogram-series="rangeReturn30"][data-sub-histogram-index="30"]');
  const clip = long.parentElement.getAttribute('clip-path').slice(5, -1);
  assert.ok(ui.window.document.getElementById(clip).querySelector('path').getAttribute('d'), 'filtered shorter columns must not erase the longer retained column');
  await mode(ui, 'up');
  assert.deepEqual(columns(ui, 'rangeReturn5'), [27, 28]);
  await mode(ui, 'down');
  assert.deepEqual(columns(ui, 'rangeReturn5'), [15, 16, 41]);
  await percent(ui, 100); await mode(ui, 'both');
  assert.equal(columns(ui, 'dailyReturn').length, 44, 'Top 100 still excludes flat values');
  await mode(ui, 'off');
  assert.equal(columns(ui, 'dailyReturn').length, 45);
  assert.equal(stats(ui, 'dailyReturn'), null);
  assert.equal(ui.$('.range-return-top-percent').value, '100');
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(calculations, { main: 0, sub: 0 });
  assert.deepEqual(ui.errors, []);
});

test('window changes rank again using full-history returns and restore earlier selections without recalculation', async t => {
  const ui = setup(t, rangeReturnFixture, null, storage());
  await waitFor(() => ready(ui)); await mode(ui, 'both');
  const original = columns(ui, 'rangeReturn5'), reads = ui.requests.length;
  const main = ui.$('.chart-svg').dataset.priceHeight;
  ui.$('.range-preset[data-days="5"]').click(); await rendered(ui);
  ui.$('.latest-window').click(); await rendered(ui);
  assert.deepEqual(columns(ui, 'dailyReturn'), [40]);
  assert.deepEqual(columns(ui, 'rangeReturn5'), [41]);
  ui.$('.first-window').click(); await rendered(ui);
  assert.deepEqual(columns(ui, 'rangeReturn5'), []);
  assert.match(stats(ui, 'rangeReturn5').textContent, /合计 0 根.*最大涨幅 —.*中位跌幅 —/);
  assert.match(stats(ui, 'rangeReturn5').textContent, /本组无符合Top筛选/);
  ui.$('.range-preset[data-days="960"]').click(); await rendered(ui);
  assert.deepEqual(columns(ui, 'rangeReturn5'), original);
  assert.equal(ui.$('.chart-svg').dataset.priceHeight, main);
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(ui.errors, []);
});

test('invalid input, closing, clearing, indicator switching, refresh and research schemes preserve settings and drafts', async t => {
  const ui = setup(t, rangeReturnFixture, null, storage());
  await waitFor(() => ready(ui)); await mode(ui, 'up'); await percent(ui, .5);
  const retained = columns(ui, 'rangeReturn5');
  for (const value of [0, -1, 101, '', 'invalid', 'Infinity']) {
    await percent(ui, value);
    assert.match(ui.$('.range-return-status').textContent, /大于0且不超过100/);
    assert.deepEqual(current(ui).subPanes[2].rangeReturnTop, { mode: 'up', percent: .5 });
    assert.deepEqual(columns(ui, 'rangeReturn5'), retained);
  }
  await percent(ui, .5);
  ui.$('.sub-parameter-editor .indicator-return-periods').value = '2,4,6,8';
  ui.$('.sub-parameter-editor .indicator-return-periods').dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  ui.$('.scheme-name').value = '区间Top'; ui.$('.scheme-save').click();
  ui.$('.range-return-clear').click(); await rendered(ui);
  assert.equal(ui.$('.range-return-status').textContent, '');
  assert.deepEqual(current(ui).subPanes[2].rangeReturnTop, { mode: 'off', percent: 10 });
  assert.equal(ui.$('.sub-parameter-editor .indicator-return-periods').value, '2,4,6,8');
  assert.equal(columns(ui, 'dailyReturn').length, 45);
  ui.$('.scheme-restore').click();
  await waitFor(() => ready(ui) && stats(ui, 'rangeReturn5') && current(ui).rangeReturnTop.percent === .5);
  assert.deepEqual(columns(ui, 'rangeReturn5'), retained);
  ui.$('[data-chart-sub="changeAmplitude"]').click(); await rendered(ui);
  assert.equal(ui.$('.range-return-filter').hidden, true);
  assert.equal(ui.$('.change-amplitude-top-mode').value, 'off');
  ui.$('[data-chart-sub="rangeReturn"]').click(); await rendered(ui);
  assert.equal(ui.$('.range-return-top-mode').value, 'up');
  await mode(ui, 'off'); assert.equal(ui.$('.range-return-top-percent').value, '0.5');
  const reopened = setup(t, rangeReturnFixture, null, savedPreferences(ui));
  await waitFor(() => ready(reopened));
  assert.deepEqual(current(reopened).subPanes[2].rangeReturnTop, { mode: 'off', percent: .5 });
  assert.deepEqual(ui.errors, []); assert.deepEqual(reopened.errors, []);
});

test('duplicate interval panes save separate Top settings and clearing one leaves the other unchanged', async t => {
  const settings = indicators.updateSubPane(config(), 5, { visible: true, subIndicator: 'rangeReturn' });
  const ui = setup(t, rangeReturnFixture, null, storage(settings));
  await waitFor(() => ready(ui) && ui.$('.chart-svg > g[data-sub-pane="5"]'));
  await mode(ui, 'up'); await percent(ui, 20);
  const first = columns(ui, 'rangeReturn5');
  assert.equal(columns(ui, 'rangeReturn5', 5).length, 40);
  await edit(ui, 5); await mode(ui, 'down'); await percent(ui, .5);
  assert.deepEqual(columns(ui, 'rangeReturn5', 5), [15]);
  assert.deepEqual(columns(ui, 'rangeReturn5'), first);
  ui.$('.range-return-clear').click(); await rendered(ui);
  assert.deepEqual(current(ui).subPanes[2].rangeReturnTop, { mode: 'up', percent: 20 });
  assert.equal(columns(ui, 'rangeReturn5', 5).length, 40);
  await percent(ui, 0);
  assert.match(ui.$('.range-return-status').textContent, /保留上次有效/);
  await edit(ui, 3);
  assert.equal(ui.$('.range-return-status').textContent, '');
  assert.equal(ui.$('.range-return-top-mode').value, 'up');
  assert.equal(ui.$('.range-return-top-percent').value, '20');
  assert.deepEqual(ui.errors, []);
});

test('hidden intraday slots, stock changes and all eight timeframes keep independent Top settings and valid output', async t => {
  const settings = config();
  settings.subPanes[2].dailyParameters.rangeReturn.periods = [1, 2, 3, 4];
  for (const period of ['5', '15', '30', '60', '120', 'week', 'month'])
    settings.subPanes[2].periodOverrides[period] = { rangeReturn: { periods: [1, 2, 3, 4] } };
  const ui = setup(t, allTimeframesFixture, null, storage(settings, '30'));
  await waitFor(() => ready(ui)); await mode(ui, 'both');
  assert.match(stats(ui, 'rangeReturn1').textContent, /显示 8 \/ 79 根/);
  ui.window.document.querySelectorAll('.slot-toggle')[7].click(); await rendered(ui);
  assert.match(stats(ui, 'rangeReturn1').textContent, /显示 7 \/ 69 根/);
  assert.ok(columns(ui, 'rangeReturn1').every(index => index % 8 !== 7));
  ui.window.document.querySelectorAll('.slot-toggle')[7].click(); await rendered(ui);
  assert.match(stats(ui, 'rangeReturn1').textContent, /显示 8 \/ 79 根/);
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month']) {
    ui.$(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => ready(ui) && ui.$('.chart-period-button[aria-pressed="true"]').dataset.period === period);
    assert.equal(ui.$('.range-return-top-mode').value, 'both');
    assert.ok(stats(ui, 'dailyReturn'));
    if (['week', 'month'].includes(period)) assert.match(stats(ui, 'dailyReturn').textContent, /期末日涨跌/);
    assert.doesNotMatch(ui.$('.chart-svg').innerHTML, /NaN|Infinity/);
  }
  ui.$('.stock-nav[data-key="000002"]').click();
  await waitFor(() => ready(ui) && ui.$('.stock-name h2').textContent === '股票乙');
  assert.equal(ui.$('.range-return-top-mode').value, 'both');
  assert.deepEqual(ui.errors, []);
});

test('empty chart distinguishes excluded directions from missing yesterday closes and insufficient history', async t => {
  const filteredSettings = config();
  filteredSettings.subPanes[2].dailyParameters.rangeReturn.periods = [1, 2, 3, 4];
  filteredSettings.subPanes[2].rangeReturnTop = { mode: 'down', percent: 10 };
  const filtered = setup(t, allTimeframesFixture, null, storage(filteredSettings));
  await waitFor(() => filtered.$('[data-sub-empty="rangeReturn"]'));
  assert.match(filtered.$('[data-sub-empty="rangeReturn"]').textContent, /无符合Top筛选的数据/);
  const missingSettings = config();
  missingSettings.subPanes[2].dailyParameters.rangeReturn.periods = [20, 30, 40, 50];
  missingSettings.subPanes[2].rangeReturnTop = { mode: 'both', percent: 10 };
  const missing = setup(t, allTimeframesFixture, null, storage(missingSettings));
  await waitFor(() => missing.$('[data-sub-empty="rangeReturn"]'));
  assert.match(missing.$('[data-sub-empty="rangeReturn"]').textContent, /昨收缺失或历史样本不足/);
  assert.deepEqual(filtered.errors, []); assert.deepEqual(missing.errors, []);
});

test('Top changes keep the strategy result, cursor and window without rerunning the backtest', async t => {
  const ui = setup(t, tradingFixture, null, { ...tradingStorage(), [key]: JSON.stringify(config()) }, { initialStrategyRun: true });
  await waitFor(() => ready(ui) && ui.$('.trading-equity path'));
  const engine = ui.window.KlineTradingEngine, run = engine.runBacktest;
  let runs = 0; engine.runBacktest = (...args) => { runs++; return run(...args); };
  const reads = ui.requests.length, result = ui.$('.trading-equity').innerHTML;
  const dateWindow = ui.$('.stock-view').getDateWindow();
  ui.$('[data-bar-index="100"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  await mode(ui, 'both'); await percent(ui, 20);
  assert.equal(ui.$(root(ui)).dataset.readingIndex, '100');
  assert.deepEqual(ui.$('.stock-view').getDateWindow(), dateWindow);
  assert.equal(ui.$('.trading-equity').innerHTML, result);
  assert.equal(ui.requests.length, reads); assert.equal(runs, 0);
  assert.deepEqual(ui.errors, []);
});
