const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, indicatorParameters, rangeReturnFixture, allTimeframesFixture,
  tradingFixture, tradingStorage, year } = require('./ui-fixture.cjs');

const key = 'kline30.chart-indicators.v3';
function config(duplicate = false) {
  let settings = indicators.activateSubPane(indicators.defaults(), 3);
  if (duplicate) settings = indicators.updateSubPane(settings, 5, { subIndicator: 'rangeReturn' });
  settings.subPanes.forEach((pane, i) => { pane.visible = i === 2 || duplicate && i === 4; });
  return settings;
}
const storage = (settings = config(), period = 'day') => ({ [key]: JSON.stringify(settings),
  'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', adjustment: 'none', period }) });
const ready = ui => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false';
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const legend = (ui, n = 3) => ui.$(`.sub-indicator-legend[data-sub-pane="${n}"]`);
const header = (ui, n = 3) => ui.$(`.sub-pane-header[data-sub-pane="${n}"]`);
const pane = (ui, n = 3) => ui.$(`.chart-svg > g[data-sub-pane="${n}"]`);
const button = (ui, series, n = 3) => header(ui, n).querySelector(`[data-range-return-series="${series}"]`);
const keys = (ui, n = 3) => [...header(ui, n).querySelectorAll('[data-range-return-series]')].map(node => node.dataset.rangeReturnSeries);
const drawn = (ui, n = 3) => [...new Set([...pane(ui, n).querySelectorAll('[data-sub-histogram-series]')].map(node => node.dataset.subHistogramSeries))].sort();
const all = ['dailyReturn', 'rangeReturn5', 'rangeReturn9', 'rangeReturn20', 'rangeReturn30'];
async function hover(ui, series, n = 3, entering = true) {
  button(ui, series, n).dispatchEvent(new ui.window.MouseEvent(entering ? 'pointerover' : 'pointerout', { bubbles: true }));
  await frame(ui);
}
async function input(ui, selector, value, type = 'change') {
  ui.$(selector).value = String(value);
  ui.$(selector).dispatchEvent(new ui.window.Event(type, { bubbles: true })); await frame(ui);
}
async function changePeriod(ui, period) {
  ui.$(`.chart-period-button[data-period="${period}"]`).click();
  await waitFor(() => ready(ui) && ui.$('.chart-period-button[aria-pressed="true"]').dataset.period === period);
}
function clipPath(ui, column) {
  return ui.window.document.querySelector(column.parentElement.getAttribute('clip-path').slice(4, -1)).firstElementChild.getAttribute('d');
}

test('hover isolates one series with full clipping and a fixed scale, retaining buttons and cached calculations', async t => {
  const ui = setup(t, rangeReturnFixture, null, storage()); await waitFor(() => ready(ui));
  assert.deepEqual(keys(ui), all);
  assert.deepEqual([...header(ui).querySelectorAll('[data-range-return-series]')].map(node => node.textContent),
    ['当日涨跌', '5日涨幅', '9日涨幅', '20日涨幅', '30日涨幅']);
  const long = button(ui, 'rangeReturn30');
  assert.ok(ui.$('.chart-scroll').contains(long));
  assert.equal(legend(ui).querySelector('.range-return-legend'), null);
  assert.equal(header(ui).querySelectorAll('[data-sub-header-reading]').length, 5);
  for (const series of all) {
    assert.equal(header(ui).querySelector(`[data-sub-header-reading="${series}"] b`).textContent,
      legend(ui).querySelector(`[data-sub-reading="${series}"] b`).textContent.split('（')[0]);
  }
  const axes = () => [...pane(ui).querySelectorAll('.axis-text, [data-sub-reference]')].map(node => node.outerHTML).sort();
  const originalAxes = axes(), requests = ui.requests.length;
  const saved = ui.window.localStorage.getItem(key), calculations = { calculateMain: 0, calculateSub: 0 };
  for (const name of Object.keys(calculations)) {
    const original = ui.window.KlineIndicators[name];
    ui.window.KlineIndicators[name] = (...args) => { calculations[name]++; return original(...args); };
  }
  const selector = '[data-sub-histogram-series="rangeReturn30"][data-sub-histogram-index="40"]';
  const covered = clipPath(ui, pane(ui).querySelector(selector));
  await hover(ui, 'rangeReturn30');
  assert.deepEqual(drawn(ui), ['rangeReturn30']); assert.deepEqual(axes(), originalAxes);
  assert.equal(button(ui, 'rangeReturn30'), long); assert.equal(long.getAttribute('aria-pressed'), 'true');
  assert.equal(keys(ui).length, 5);
  const columns = [...pane(ui).querySelectorAll('[data-sub-histogram-series]')], path = clipPath(ui, columns[0]);
  const clips = [...path.matchAll(/M([^,]+),([^H]+)H([^V]+)V([^H]+)H([^Z]+)Z/g)].map(match => match.slice(1).map(Number));
  assert.equal(clips.length, columns.length);
  const baseline = Number(pane(ui).querySelector('[data-sub-reference="0"]').getAttribute('y1'));
  assert.notEqual(path, covered, 'the hidden shorter columns must no longer cut holes in the long series');
  for (const [index, column] of columns.entries()) {
    const width = Number(column.dataset.subColumnWidth), outline = Number(column.getAttribute('stroke-width'));
    const left = Number(column.getAttribute('x')) - outline / 2;
    const top = Number(column.getAttribute('y')) - outline / 2;
    const bottom = top + Number(column.getAttribute('height')) + outline;
    for (const [i, expected] of [left, top, left + width, bottom, left].entries()) assert.ok(Math.abs(clips[index][i] - expected) < 1e-9);
    assert.ok(Math.abs((Number(column.dataset.subReturnValue) > 0 ? bottom : top) - baseline) < 1e-9);
  }
  // A cursor-only update must preserve the element under the pointer.
  ui.$('[data-bar-index="21"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  assert.equal(button(ui, 'rangeReturn30'), long);
  assert.equal(legend(ui).dataset.readingIndex, '21');
  assert.equal(header(ui).dataset.readingIndex, '21');
  for (const series of all) {
    assert.equal(header(ui).querySelector(`[data-sub-header-reading="${series}"] b`).textContent,
      legend(ui).querySelector(`[data-sub-reading="${series}"] b`).textContent.split('（')[0]);
  }
  ui.$('.sub-pane-expand').click(); await frame(ui);
  assert.deepEqual(drawn(ui), ['rangeReturn30']); assert.equal(button(ui, 'rangeReturn30'), long);
  ui.$('.sub-pane-expand').click(); await frame(ui);
  ui.$('.range-preset[data-days="20"]').click(); await frame(ui);
  ui.$('.first-window').click(); await frame(ui);
  assert.deepEqual(drawn(ui), [], 'an isolated un-warmed series remains empty');
  assert.equal(long.getAttribute('aria-pressed'), 'true');
  ui.$('.reset-zoom').click(); await frame(ui);
  await hover(ui, 'rangeReturn30', 3, false);
  assert.deepEqual(drawn(ui), all.slice().sort()); assert.deepEqual(axes(), originalAxes);
  assert.equal(clipPath(ui, pane(ui).querySelector(selector)), covered);
  assert.equal(ui.requests.length, requests); assert.deepEqual(calculations, { calculateMain: 0, calculateSub: 0 });
  assert.equal(ui.window.localStorage.getItem(key), saved);
  assert.deepEqual(ui.errors, []);
});

test('focus, blur, pointer exit and Escape restore independently in duplicate panes', async t => {
  const ui = setup(t, rangeReturnFixture, null, storage(config(true))); await waitFor(() => ready(ui));
  await hover(ui, 'rangeReturn20'); await hover(ui, 'dailyReturn', 5);
  assert.deepEqual(drawn(ui), ['rangeReturn20']); assert.deepEqual(drawn(ui, 5), ['dailyReturn']);
  await hover(ui, 'rangeReturn20', 3, false);
  assert.deepEqual(drawn(ui), all.slice().sort()); assert.deepEqual(drawn(ui, 5), ['dailyReturn']);
  const focus = button(ui, 'rangeReturn9'); focus.focus(); await frame(ui);
  assert.deepEqual(drawn(ui), ['rangeReturn9']); assert.equal(ui.window.document.activeElement, focus);
  focus.blur(); await frame(ui); assert.deepEqual(drawn(ui), all.slice().sort());
  focus.focus(); await frame(ui);
  focus.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await frame(ui);
  assert.deepEqual(drawn(ui), all.slice().sort()); assert.deepEqual(drawn(ui, 5), all.slice().sort());
  assert.equal(ui.window.document.activeElement, focus);
  ui.$('.sub-pane-expand').click(); await frame(ui);
  assert.equal(focus.getAttribute('aria-pressed'), 'false', 'redrawing after Escape must not reactivate focus');
  focus.blur(); await hover(ui, 'rangeReturn20');
  const control = ui.$('.range-return-top-percent'); control.focus();
  control.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await frame(ui);
  assert.deepEqual(drawn(ui), all.slice().sort(), 'Escape also clears mouse isolation while focus is in settings');
  assert.deepEqual(ui.errors, []);
});

test('actual deduplicated series and units follow every timeframe; context switches clear isolation', async t => {
  const ui = setup(t, allTimeframesFixture, null, storage()); await waitFor(() => ready(ui));
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month']) {
    await changePeriod(ui, period);
    const settings = JSON.parse(ui.window.localStorage.getItem(key));
    const periods = [...new Set(indicatorParameters.resolveParameters(settings.subPanes[2], period).rangeReturn.periods)];
    assert.deepEqual(keys(ui), ['dailyReturn', ...periods.map(n => 'rangeReturn' + n)]);
    const unit = { day: '日', week: '周', month: '月' }[period] || '根';
    assert.equal(button(ui, 'rangeReturn' + periods[0]).textContent, periods[0] + unit + '涨幅');
    assert.equal(button(ui, 'dailyReturn').textContent, ['week', 'month'].includes(period) ? '期末日涨跌' : '当日涨跌');
    assert.equal(header(ui).querySelector('[aria-pressed="true"].range-return-legend-item'), null);
    await hover(ui, 'dailyReturn'); assert.ok(drawn(ui).every(key => key === 'dailyReturn'));
    assert.equal(button(ui, 'dailyReturn').getAttribute('aria-pressed'), 'true');
  }
  await changePeriod(ui, 'day'); await hover(ui, 'dailyReturn');
  ui.$('.sub-parameter-editor .indicator-return-periods').value = '2,2,4,6';
  ui.$('.sub-parameter-editor .indicator-apply').click(); await frame(ui);
  assert.deepEqual(keys(ui), ['dailyReturn', 'rangeReturn2', 'rangeReturn4', 'rangeReturn6']);
  assert.equal(button(ui, 'dailyReturn').getAttribute('aria-pressed'), 'false');
  await hover(ui, 'dailyReturn');
  ui.$('[data-toggle-sub-pane="3"]').click(); await frame(ui); assert.equal(legend(ui), null);
  assert.equal(header(ui), null);
  ui.$('[data-toggle-sub-pane="3"]').click(); await frame(ui);
  assert.equal(button(ui, 'dailyReturn').getAttribute('aria-pressed'), 'false');
  await hover(ui, 'dailyReturn');
  ui.$('[data-chart-sub="volume"]').click(); await frame(ui); assert.ok(header(ui).querySelector('[data-sub-legend-series="volume"]'));
  ui.$('[data-chart-sub="rangeReturn"]').click(); await frame(ui);
  assert.equal(button(ui, 'dailyReturn').getAttribute('aria-pressed'), 'false');
  await hover(ui, 'dailyReturn');
  ui.$('.stock-nav[data-key="000002"]').click(); await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === '000002');
  ui.$('.stock-nav[data-key="000001"]').click(); await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.key === '000001');
  assert.equal(button(ui, 'dailyReturn').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(ui.errors, []);
});

test('positive, negative, zero and missing values keep raw readings and independent Top filtering during isolation', async t => {
  const settings = config(); settings.subPanes[2].dailyParameters.rangeReturn.periods = [1, 2, 3, 4];
  const fixture = req => {
    if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return;
    return allTimeframesFixture(req).json().then(data => {
      const prices = [100, 110, 90, 90, 120, 80, 100, 100, 90, 110];
      data.bars = data.bars.map((row, i) => [row[0], row[1], prices[i], prices[i], prices[i], prices[i], 100]);
      data.previousCloses = Object.fromEntries(data.bars.map((row, i) =>
        [row[0], { close: i ? prices[i - 1] : 100, date: row[0] }]).filter((_, i) => i !== 6));
      return new Response(JSON.stringify(data));
    });
  };
  const ui = setup(t, fixture, null, storage(settings)); await waitFor(() => ready(ui));
  await hover(ui, 'dailyReturn');
  const columns = () => [...pane(ui).querySelectorAll('[data-sub-histogram-series="dailyReturn"]')];
  assert.ok(columns().some(node => Number(node.dataset.subReturnValue) > 0 && node.getAttribute('fill') === 'none'));
  assert.ok(columns().some(node => Number(node.dataset.subReturnValue) < 0 && node.getAttribute('fill') !== 'none'));
  assert.ok(columns().some(node => Number(node.dataset.subReturnValue) === 0 && node.getAttribute('height') === '1'));
  assert.ok(!columns().some(node => node.dataset.subHistogramIndex === '6'));
  const before = columns().length;
  await input(ui, '.range-return-top-mode', 'both');
  assert.deepEqual(drawn(ui), ['dailyReturn']); assert.ok(columns().length < before);
  assert.ok(columns().every(node => Number(node.dataset.subReturnValue) !== 0));
  ui.$('[data-bar-index="3"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  assert.match(legend(ui).querySelector('[data-sub-reading="dailyReturn"]').textContent, /0\.00%（已过滤）/);
  assert.equal(header(ui).querySelector('[data-sub-header-reading="dailyReturn"] b').textContent, '0.00%');
  assert.match(header(ui).querySelector('[data-sub-header-reading="dailyReturn"]').title, /已过滤/);
  ui.$('[data-bar-index="6"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  assert.equal(header(ui).querySelector('[data-sub-header-reading="dailyReturn"] b').textContent, '—');
  assert.match(header(ui).querySelector('[data-sub-header-reading="dailyReturn"]').title, /昨收缺失/);
  await hover(ui, 'dailyReturn', 3, false);
  assert.ok(drawn(ui).includes('rangeReturn4')); assert.doesNotMatch(pane(ui).innerHTML, /NaN|Infinity/);
  assert.deepEqual(ui.errors, []);
});

test('wrapped headers reserve their measured height independently and keep the plot controls usable', async t => {
  let settings = config(true);
  settings = indicators.updateSubPane(settings, 6, { visible: true, subIndicator: 'volume' });
  const ui = setup(t, rangeReturnFixture, null, storage(settings)); await waitFor(() => ready(ui));
  const first = header(ui), second = header(ui, 5), original = button(ui, 'rangeReturn30');
  const svgHeight = () => Number(ui.$('.chart-svg').getAttribute('viewBox').split(' ')[3]);
  const before = svgHeight(), priceHeight = ui.$('.chart-svg').dataset.priceHeight;
  const subHeight = Number(ui.$('.chart-svg').dataset.subHeight);
  Object.defineProperty(first, 'scrollHeight', { configurable: true, value: 120 });
  Object.defineProperty(second, 'scrollHeight', { configurable: true, value: 80 });
  ui.$('.stock-view').syncPriceScale(); await frame(ui);
  assert.equal(pane(ui).dataset.subHeaderHeight, '150'); assert.equal(pane(ui, 5).dataset.subHeaderHeight, '96');
  assert.equal(svgHeight(), before + 108 + 54);
  assert.equal(ui.$('.chart-svg').dataset.priceHeight, priceHeight);
  assert.equal(Number(pane(ui, 5).dataset.subTop), Number(pane(ui).dataset.subTop) + subHeight + 96);
  assert.equal(Number(pane(ui, 6).dataset.subTop), Number(pane(ui, 5).dataset.subTop) + subHeight + 42);
  assert.ok(parseFloat(first.style.top) + 120 < Number(pane(ui).dataset.subTop));
  assert.ok(parseFloat(second.style.top) + 80 < Number(pane(ui, 5).dataset.subTop));
  assert.equal(button(ui, 'rangeReturn30'), original);
  await hover(ui, 'rangeReturn30'); original.focus(); await frame(ui);
  assert.deepEqual(drawn(ui), ['rangeReturn30']);
  second.querySelector('[data-edit-sub-pane]').click(); await frame(ui);
  assert.equal(ui.$('.active-sub-pane').value, '5');
  assert.equal(button(ui, 'rangeReturn30'), original);
  ui.$('[data-toggle-sub-pane="3"]').click(); await frame(ui);
  assert.equal(header(ui), null); assert.equal(header(ui, 5), second);
  assert.equal(pane(ui, 5).dataset.subHeaderHeight, '110');
  assert.equal(svgHeight(), before - (42 + subHeight) + 68);
  const retained = button(ui, 'dailyReturn', 5); retained.focus(); await frame(ui);
  ui.$('[data-toggle-sub-pane="3"]').click(); await frame(ui);
  assert.deepEqual([...ui.$('.sub-pane-headers').children].map(node => node.dataset.subPane), ['3', '5', '6']);
  assert.equal(ui.window.document.activeElement, retained);
  assert.deepEqual(ui.errors, []);
});

test('legend pointer, keyboard, wheel and double-click events never drag, move the cursor or zoom the chart', async t => {
  const ui = setup(t, rangeReturnFixture, null, storage()); await waitFor(() => ready(ui));
  ui.$('.range-preset[data-days="20"]').click(); await frame(ui);
  ui.$('[data-bar-index="30"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  const before = ui.$('.stock-view').getDateWindow(), requests = ui.requests.length, target = button(ui, 'rangeReturn30');
  let fullscreenClicks = 0; ui.$('.chart-fullscreen').click = () => { fullscreenClicks++; };
  const pointer = (type, x) => {
    const event = new ui.window.MouseEvent(type, { clientX: x, clientY: 500, button: 0, bubbles: true, cancelable: true });
    Object.defineProperties(event, { isPrimary: { value: true }, pointerId: { value: 1 } }); target.dispatchEvent(event);
  };
  pointer('pointerdown', 300); pointer('pointermove', 500); pointer('pointerup', 500);
  assert.equal(ui.$('.chart-scroll').classList.contains('dragging'), false);
  target.dispatchEvent(new ui.window.MouseEvent('mousemove', { clientX: 500, clientY: 500, bubbles: true }));
  target.dispatchEvent(new ui.window.MouseEvent('dblclick', { button: 0, bubbles: true }));
  target.focus(); await frame(ui);
  for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End', ' ', 'Enter']) {
    target.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }
  target.dispatchEvent(new ui.window.WheelEvent('wheel', { ctrlKey: true, deltaY: -120, bubbles: true, cancelable: true }));
  await frame(ui);
  assert.deepEqual(ui.$('.stock-view').getDateWindow(), before);
  assert.equal(legend(ui).dataset.readingIndex, '30'); assert.equal(fullscreenClicks, 0);
  assert.equal(ui.window.document.activeElement, target); assert.deepEqual(drawn(ui), ['rangeReturn30']);
  target.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: '4', altKey: true, bubbles: true, cancelable: true })); await frame(ui);
  assert.ok(pane(ui, 4), 'global pane shortcuts remain available from a focused legend button');
  assert.equal(ui.window.document.activeElement, target);
  assert.equal(ui.requests.length, requests); assert.deepEqual(ui.errors, []);
});

test('legend interactions leave a completed backtest and market requests untouched', async t => {
  const ui = setup(t, tradingFixture, null, { ...tradingStorage(), [key]: JSON.stringify(config()) }, { initialStrategyRun: true });
  await waitFor(() => ready(ui) && ui.$('.trading-equity path'));
  let runs = 0;
  const engine = ui.window.KlineTradingEngine, original = engine.runBacktest;
  engine.runBacktest = (...args) => { runs++; return original(...args); };
  const result = ui.$('.trading-equity').innerHTML, requests = ui.requests.length;
  await hover(ui, 'rangeReturn30'); await hover(ui, 'rangeReturn30', 3, false);
  button(ui, 'dailyReturn').focus(); await frame(ui); button(ui, 'dailyReturn').blur(); await frame(ui);
  assert.equal(runs, 0); assert.equal(ui.requests.length, requests); assert.equal(ui.$('.trading-equity').innerHTML, result);
  assert.deepEqual(ui.errors, []);
});
