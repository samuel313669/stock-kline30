const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, dates, stocks, year, jsonResponse } = require('./ui-fixture.cjs');
const { baselineResult, horizons } = require('./baseline-stats-fixture.cjs');

function fixture(req) {
  if (req.route === '/api/stock-comparison/query') return jsonResponse({ baselineAt: req.body.baselineAt || req.body.timeline[0],
    series: req.body.codes.map(key => ({ key, segments: [req.body.timeline.map((_, i) => [i, i])],
      count: req.body.timeline.length, missing: 0, lastAt: req.body.timeline.at(-1), lastPct: req.body.timeline.length - 1, meta: {} })), issues: [] });
  const period = new URL(req.url, 'http://localhost').searchParams.get('period');
  if (/^\/api\/stocks\/\d{6}$/.test(req.route) && ['week', 'month'].includes(period)) {
    const stock = stocks.find(row => row.key === req.route.split('/').at(-1));
    const groups = period === 'week' ? [[0, 4], [5, 9]] : [[0, 9]];
    return jsonResponse({ ...stock, bars: groups.map(([start, end]) => [dates[end], '15:00', 10, 12, 9, 11, 100]),
      periodStarts: Object.fromEntries(groups.map(([start, end]) => [dates[end], dates[start]])), meta: { period } });
  }
  if (req.route === '/api/stock-comparison/baseline-stats') {
    const anchorDate = req.body.anchorMode === 'onOrBefore' && req.body.anchorDate === dates[9] ? dates[8] : req.body.anchorDate;
    return jsonResponse({ ...baselineResult({ ...req.body, anchorDate }), requestedAnchorDate: req.body.anchorDate });
  }
  return allTimeframesFixture(req);
}
function assertSame(ui) {
  const info = ui.$('#chart-information .comparison-baseline-stats'), top = ui.$('[data-chart-baseline-span]');
  for (const days of horizons) for (const side of ['before', 'after']) {
    const cell = info.querySelector(`[data-baseline-stats-metric="returnPct"][data-baseline-stats-horizon="${days}"] td:${side === 'before' ? 'first' : 'last'}-of-type span`);
    assert.ok(top.querySelector(`[data-baseline-offset="${side === 'before' ? -days : days}"]`).textContent.endsWith(cell.textContent));
  }
}

for (const period of ['30', 'day', 'week', 'month', 'cycle']) {
  test(`${period} analysis and strategy tops share information returns and resolve cursor candle end dates`, async t => {
    const ui = setup(t, fixture, null, { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, period, view: 'chart', adjustment: 'none' }) });
    const { $, window } = ui;
    window.HTMLCanvasElement.prototype.getContext = () => Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
    await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
    assert.equal($('[data-chart-baseline-span]').hidden, true);
    const input = $('[data-comparison-baseline-date]'); input.value = dates[2]; input.dispatchEvent(new window.Event('change'));
    await waitFor(() => $('#chart-information .comparison-baseline-stats table'));
    const statsRoot = () => $('#chart-information .comparison-baseline-stats');
    const settled = () => waitFor(() => statsRoot()?.getAttribute('aria-busy') === 'false' && statsRoot().querySelector('table') && $('[data-chart-baseline-span]')?.getAttribute('aria-busy') === 'false');
    await settled();
    for (const days of [30, 40]) {
      assert.equal($(`[data-chart-baseline-span] [data-baseline-offset="-${days}"]`).textContent, `前${days}日 +20.00%`);
      assert.equal($(`[data-chart-baseline-span] [data-baseline-offset="${days}"]`).textContent, `后${days}日 +25.00%`);
    }
    assertSame(ui);
    let top = $('[data-chart-baseline-span]'), plot = $('.chart-scroll');
    const count = () => ui.requests.filter(req => req.route === '/api/stock-comparison/baseline-stats').length;
    const fixedCount = count(), svg = $('.chart-svg');
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    statsRoot().querySelector('[data-baseline-stats-anchor="cursor"]').click();
    assert.equal(count(), fixedCount);
    const bars = $('.stock-view').stockData.bars;
    const hit = svg.querySelector(`[data-bar-index="${bars.at(-1).i}"]`);
    hit.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 600, clientY: 200 }));
    await waitFor(() => statsRoot().querySelector('h4')?.textContent === '光标前后统计');
    $('.stock-view').syncComparisonBaseline();
    await settled();
    assert.equal(ui.requests.filter(req => req.route === '/api/stock-comparison/baseline-stats').at(-1).body.anchorDate, bars.at(-1).date);
    const actual = bars.at(-1).date === dates[9] ? dates[8] : bars.at(-1).date;
    assert.match(top.textContent, new RegExp('光标前后区间涨跌幅 · 实际统计日期 ' + actual));
    assertSame(ui);
    const beforePin = count();
    hit.dispatchEvent(new window.MouseEvent('click', { bubbles: true, button: 0 }));
    svg.dispatchEvent(new window.MouseEvent('mouseleave', { bubbles: true }));
    assert.match(statsRoot().querySelector('.baseline-stats-anchor-date').textContent, /已固定/);
    assert.equal(count(), beforePin);
    plot.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settled(); assert.match(top.textContent, /0轴前后区间涨跌幅/); assertSame(ui);
    const baseline = $('.stock-view').querySelector('[data-comparison-baseline]')?.dataset.comparisonBaseline;
    $('[data-view="trading"]').click();
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false');
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    top = $('[data-chart-baseline-span]'); plot = $('.chart-scroll'); await settled();
    assert.equal(statsRoot().querySelector('[data-baseline-stats-anchor="cursor"]').getAttribute('aria-pressed'), 'true');
    assert.match(top.textContent, /0轴前后区间涨跌幅/); assertSame(ui);
    plot.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', ctrlKey: true, bubbles: true, cancelable: true }));
    await settled(); assert.match(top.textContent, /光标前后区间涨跌幅/); assertSame(ui);
    assert.equal($('.stock-view').querySelector('[data-comparison-baseline]')?.dataset.comparisonBaseline, baseline);
    $('[data-view="chart"]').click();
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false');
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    top = $('[data-chart-baseline-span]'); await settled();
    assert.match(top.textContent, /0轴前后区间涨跌幅/); assertSame(ui);
    $('#refresh-stock').click();
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-chart-baseline-span]') !== top);
    await settled(); assertSame(ui);
    assert.ok(ui.requests.some(req => req.route === '/api/stock-comparison/baseline-stats' && req.body.refresh));
    assert.deepEqual(ui.errors, []);
  });
}
