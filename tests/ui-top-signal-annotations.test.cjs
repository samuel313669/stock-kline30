const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, rangeReturnFixture, year } = require('./ui-fixture.cjs');
const key = 'kline30.chart-indicators.v3';
const ready = ui => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false';
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const config = () => {
  let settings = indicators.activateSubPane(indicators.defaults(), 3);
  settings = indicators.updateSubPane(settings, 4, { subIndicator: 'rangeReturn' });
  settings.subPanes.forEach((pane, i) => { pane.visible = [1, 2, 3].includes(i); });
  return settings;
};
const storage = settings => ({ [key]: JSON.stringify(settings),
  'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', adjustment: 'none', period: 'day' }) });
function fixture(req) {
  const response = rangeReturnFixture(req);
  if (!response) return;
  return (async () => {
    const value = await (await response).json();
    const daily = value.bars.filter(bar => bar[1] === '15:00');
    value.signalContext = { dates: daily.map(bar => bar[0]), forwardReturns: Object.fromEntries(daily.map((bar, i) => [bar[0],
      Object.fromEntries([1, 3, 5, 10, 20].map(days => [days, { days, targetDate: daily[i + days]?.[0] || null,
        returnPct: daily[i + days] ? (daily[i + days][5] / bar[5] - 1) * 100 : null,
        reason: daily[i + days] ? null : '后续交易日尚未到期' }]))])), priorFiveReturns: Object.fromEntries(daily.map((bar, i) => [bar[0], {
      returnPct: i >= 6 ? (daily[i - 1][5] / daily[i - 6][5] - 1) * 100 : null,
      reason: i < 6 ? '历史样本不足' : null }])) };
    return new Response(JSON.stringify(value), { headers: { 'Content-Type': 'application/json' } });
  })();
}
const mode = async (ui, selector, value) => {
  ui.$(selector).value = value;
  ui.$(selector).dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await frame(ui);
};
const pin = (ui, index) => ui.$(`[data-bar-index="${index}"]`).dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
const signals = (ui, number) => [...ui.window.document.querySelectorAll(`.chart-svg > g[data-sub-pane="${number}"] [data-sub-signal-index]`)];

test('right sidebar groups existing readings and states by stable pane numbers, including duplicate indicators and visibility updates', async t => {
  const ui = setup(t, fixture, null, storage(config()));
  await waitFor(() => ready(ui)); pin(ui, 39);
  const groups = () => [...ui.window.document.querySelectorAll('#chart-information [data-tooltip-sub-pane]')];
  assert.deepEqual(groups().map(node => node.dataset.tooltipSubPane), ['2', '3', '4']);
  assert.match(groups()[0].querySelector('h4').textContent, /副图 2.*涨跌幅/);
  assert.match(groups()[1].querySelector('h4').textContent, /副图 3.*区间/);
  assert.equal(groups()[1].querySelectorAll('.tooltip-sub-reading').length, 5);
  assert.equal(groups()[2].querySelectorAll('.tooltip-sub-reading').length, 5);
  assert.match(groups()[1].textContent, /当日涨跌.*5日涨幅.*9日涨幅.*20日涨幅.*30日涨幅/s);
  assert.equal(groups()[1].querySelector('[data-sub-top-statistics]'), null);
  ui.$('.stock-view [data-toggle-sub-pane="3"]').click(); await frame(ui);
  assert.deepEqual(groups().map(node => node.dataset.tooltipSubPane), ['2', '4']);
  ui.$('.stock-view [data-toggle-sub-pane="3"]').click(); await frame(ui);
  assert.deepEqual(groups().map(node => node.dataset.tooltipSubPane), ['2', '3', '4']);
  assert.deepEqual(ui.errors, []);
});

test('Top thresholds and five forward returns follow selected signals without extra requests', async t => {
  const ui = setup(t, fixture, null, storage(config()));
  await waitFor(() => ready(ui));
  const reads = ui.requests.length;
  await mode(ui, '.range-return-top-mode', 'both');
  await mode(ui, '.range-return-top-percent', '100');
  const first = signals(ui, 3).map(node => Number(node.dataset.subSignalIndex)).sort((a, b) => a - b)[0];
  pin(ui, first);
  const legend = ui.$('.sub-indicator-legend[data-sub-pane="3"]');
  assert.match(legend.querySelector('[data-sub-top-thresholds]').textContent, /实际阈值.*≥.*%/);
  for (const days of [1, 3, 5, 10, 20]) {
    const reading = legend.querySelector(`[data-sub-reading="forwardReturn${days}"]`);
    assert.ok(reading);
    assert.match(reading.textContent, /[+-]?\d+\.\d{2}%/);
    assert.match(reading.title, /收盘.*同复权/);
  }
  assert.match(ui.$('[data-tooltip-sub-pane="3"]').textContent, /次日涨跌幅.*后3日区间涨跌幅.*后20日区间涨跌幅/s);
  const last = signals(ui, 3).map(node => Number(node.dataset.subSignalIndex)).sort((a, b) => a - b).at(-1);
  pin(ui, last);
  assert.match(legend.querySelector('[data-sub-reading="forwardReturn20"]').textContent, /—（未到期）/);
  await mode(ui, '.range-return-top-mode', 'off');
  assert.equal(legend.querySelector('[data-sub-reading="forwardReturn1"]'), null);
  assert.equal(legend.querySelector('[data-sub-top-thresholds]'), null);
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(ui.errors, []);
});

test('Top annotations match unioned retained candles, expose complete cursor information and keep duplicate pane settings isolated', async t => {
  const ui = setup(t, fixture, null, storage(config()));
  await waitFor(() => ready(ui)); pin(ui, 39);
  const reads = ui.requests.length, calculations = { main: 0, sub: 0 };
  for (const name of ['calculateMain', 'calculateSub']) {
    const original = ui.window.KlineIndicators[name];
    ui.window.KlineIndicators[name] = (...args) => { calculations[name === 'calculateMain' ? 'main' : 'sub']++; return original(...args); };
  }
  await mode(ui, '.range-return-top-mode', 'both');
  const retained = [...new Set([...ui.window.document.querySelectorAll('.chart-svg > g[data-sub-pane="3"] [data-sub-histogram-series]')]
    .map(node => Number(node.dataset.subHistogramIndex)))].sort((a, b) => a - b);
  assert.deepEqual(signals(ui, 3).map(node => Number(node.dataset.subSignalIndex)).sort((a, b) => a - b), retained);
  assert.equal(signals(ui, 4).length, 0);
  assert.equal(ui.window.document.querySelectorAll('.chart-svg > g[data-sub-pane="3"] [data-sub-signal-band]').length, retained.length * 2);
  for (const label of ui.window.document.querySelectorAll('.chart-svg > g[data-sub-pane="3"] [data-sub-signal-label]')) {
    assert.match(label.textContent, label.dataset.subSignalLabel === 'gap' ? /^(\d+|—)$/ : /^(-?\d+\.\d{2}|—)$/);
  }
  const group = ui.$('[data-tooltip-sub-pane="3"]');
  assert.match(group.textContent, /前5日累计涨跌幅.*距上次信号.*\d+日/s);
  assert.equal(ui.$('[data-tooltip-sub-pane="4"]').querySelectorAll('.tooltip-sub-reading').length, 5);
  assert.match(ui.$('.sub-indicator-legend[data-sub-pane="3"] [data-sub-reading="priorFiveReturn"]').textContent, /%/);
  ui.$('.range-preset[data-days="5"]').click(); await frame(ui);
  ui.$('.latest-window').click(); await frame(ui);
  const first = signals(ui, 3).sort((a, b) => Number(a.dataset.subSignalIndex) - Number(b.dataset.subSignalIndex))[0];
  pin(ui, Number(first.dataset.subSignalIndex));
  assert.doesNotMatch(ui.$('[data-tooltip-sub-pane="3"]').textContent, /无此前信号/);
  await mode(ui, '.range-return-top-mode', 'off');
  assert.equal(signals(ui, 3).length, 0);
  assert.doesNotMatch(ui.$('[data-tooltip-sub-pane="3"]').textContent, /前5日累计涨跌幅|距上次信号/);
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(calculations, { main: 0, sub: 0 });
  assert.deepEqual(ui.errors, []);
});

test('change Top has its own annotations, dense bands retain cursor values and old responses remain usable', async t => {
  const settings = indicators.activateSubPane(config(), 2);
  const ui = setup(t, rangeReturnFixture, null, storage(settings));
  await waitFor(() => ready(ui));
  ui.window.Element.prototype.getBoundingClientRect = () => ({ width: 280, height: 440, left: 0, top: 0, right: 280, bottom: 440 });
  await mode(ui, '.change-amplitude-top-mode', 'both');
  assert.ok(signals(ui, 2).length > 0);
  assert.equal(signals(ui, 3).length, 0);
  assert.ok([...ui.window.document.querySelectorAll('.chart-svg > g[data-sub-pane="2"] [data-sub-signal-label]')]
    .every(node => node.getAttribute('display') === 'none'));
  pin(ui, Number(signals(ui, 2)[0].dataset.subSignalIndex));
  assert.match(ui.$('[data-tooltip-sub-pane="2"]').textContent, /前5日累计涨跌幅.*缺少.*日线辅助数据.*距上次信号/s);
  assert.doesNotMatch(ui.$('.tooltip').textContent, /NaN|Infinity/);
  await mode(ui, '.change-amplitude-top-mode', 'off');
  assert.equal(signals(ui, 2).length, 0);
  assert.deepEqual(ui.errors, []);
});
