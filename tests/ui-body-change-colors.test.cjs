const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, allTimeframesFixture, jsonResponse, stocks, dates, savedPreferences, tradingStorage } = require('./ui-fixture.cjs');
const key = 'kline30.chart-indicators.v3';
const preferences = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
const examples = [[5, 2, '#dd4b5c'], [-2, -5, '#8db9ff'], [-5, -2, '#36b57a'], [-2, 1, '#6ed1a4'], [1, -2, '#f3959e'],
  [-2, -2, '#91a1b8'], [0, 0, '#91a1b8'], [.1 + .2, .3, '#91a1b8'], [1.0004, 1.0003, '#f3959e'], [-30, -5, '#17653f'], [2, 5, '#ffc675'],
  [30, 5, '#951f35'], [30, 40, '#965b12'], [-30, -40, '#244a87'], [0, -2, '#91a1b8'], [0, 2, '#91a1b8'], [-1.0004, -1.0003, '#84d9b4']];
const exampleDates = examples.map((_, i) => new Date(Date.parse(dates[0] + 'T00:00:00Z') + i * 86400000).toISOString().slice(0, 10));
function fixture(req) {
  if (req.route !== '/api/stocks/000001') return;
  return jsonResponse({ ...stocks[0], meta: { period: 'day', adjust: 'qfq' },
    bars: examples.map(([body], i) => {
      const o = 100 / (1 + body / 100);
      return [exampleDates[i], '15:00', o, Math.max(100, o) + 1, Math.min(100, o) - 1, 100, 1000, 100000];
    }), previousCloses: Object.fromEntries(examples.map(([, change], i) => [exampleDates[i], { date: exampleDates[i], close: 100 / (1 + change / 100) }])) });
}
const body = (ui, i) => ui.$(`[data-candle-body-index="${i}"]`);
const paint = node => node.getAttribute('fill') === 'none' ? node.getAttribute('stroke') : node.getAttribute('fill');
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const ready = ui => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false';
function change(ui, selector, value) {
  const input = ui.$(selector); input.value = String(value); input.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
}
function assertBodyComparisonColor(color, reference) {
  const value = reference.bodyChangePct;
  if (!Number.isFinite(value) || value === 0 || ['equal', 'missing'].includes(reference.comparison)) { assert.equal(color, '#91a1b8'); return; }
  const [red, green, blue] = [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));
  const matches = value > 0 ? reference.comparison === 'greater' ? red > blue && blue > green : red > green && green > blue
    : reference.comparison === 'less' ? green > red && green > blue : blue > green && green > red;
  assert.ok(matches, `${value} vs ${reference.changePct}: ${color}`);
}

test('four entity comparison categories color candles, wicks, volume and amount consistently', async t => {
  const ui = setup(t, fixture, null, preferences); await waitFor(() => ready(ui));
  const before = ui.requests.length;
  ui.$('[data-color-category="trend"]').click(); ui.$('[data-color-mode="bodyChangeVsChange"]').click(); await frame(ui);
  assert.equal(ui.$('.candle-body-change-settings').hidden, false);
  assert.equal(ui.$('.candle-body-change-period').value, '1');
  assert.equal(ui.$('[data-color-mode="bodyChangeVsChange"]').dataset.colorGroup, 'trend');
  assert.equal(ui.$('.color-preview line[stroke="#ffd000"]'), null);
  const expectedLegend = /实体上涨且值较大（红）.*实体上涨且值较小（橙）.*实体下跌且跌幅较大（绿）.*实体下跌且跌幅较小（蓝）/;
  assert.match(ui.$('.color-preview-chips').textContent, expectedLegend);
  assert.match(ui.$('.body-change-comparison-legend').textContent, expectedLegend);
  assert.deepEqual([...ui.window.document.querySelectorAll('.color-preview rect')].map(paint),
    ['#ee6d79', '#efa43b', '#58c994', '#548de0', '#91a1b8', '#951f35', '#17653f']);
  for (const style of ['solid', 'upHollow', 'hollow']) {
    ui.$(`[data-candle-style="${style}"]`).click(); await frame(ui);
    for (const kind of ['volume', 'amount']) {
      change(ui, '.sub-indicator-select', kind); await frame(ui);
      examples.forEach(([value, reference, color], i) => {
        assert.equal(paint(body(ui, i)), color, `${value} vs ${reference} ${style} ${kind}`);
        assert.equal(ui.$(`[data-candle-wick-index="${i}"]`).getAttribute('stroke'), color);
        assert.equal(paint(ui.$(`[data-${kind}-bar-index="${i}"]`)), color);
        assert.equal(body(ui, i).getAttribute('fill') === 'none', value !== 0 && (style === 'hollow' || style === 'upHollow' && value > 0));
        assert.equal(body(ui, i).dataset.colorReferenceValue, '');
      });
    }
  }
  assert.equal(paint(body(ui, 9)), '#17653f', 'entity decreases cap at 20 percent');
  change(ui, '#chart-indicators [data-price-default]', 'high');
  change(ui, '.candle-color-style', 'whole'); await frame(ui);
  examples.forEach(([, , color], i) => assert.equal(paint(body(ui, i)), color));
  ui.$('.stock-view').focusBar(1);
  for (const selector of ['.tooltip', '.body-change-color-legend', '.color-body-change-readout']) {
    assert.match(ui.$(selector).textContent, /N=1.*区间.*实体涨跌幅 -2.00%.*参考涨跌幅 -5.00%.*差值 \+3.00个百分点.*实体跌幅较小/);
    assert.match(ui.$(selector).textContent, /配色：实体下跌且跌幅较小（蓝）/);
  }
  assert.equal(ui.$('[data-color-reference-kind="bodyChangeVsChange"][y1]'), null);
  change(ui, '.candle-color-select', 'previousClose'); await frame(ui);
  assert.equal(ui.$('.body-change-comparison-legend').hidden, true);
  assert.equal(ui.$('.up-dot').parentElement.hidden, false);
  assert.equal(ui.$('.down-dot').parentElement.hidden, false);
  assert.equal(ui.requests.length, before); assert.deepEqual(ui.errors, []);
});

test('color N follows every timeframe, uses offscreen and hidden bars, persists independently of pane N and restores schemes', async t => {
  const ui = setup(t, allTimeframesFixture, null); await waitFor(() => ready(ui));
  change(ui, '.candle-color-select', 'bodyChangeVsChange'); await frame(ui);
  for (const period of ['30', '5', '15', '60', '120', 'day', 'week', 'month', 'cycle']) {
    if (period === 'cycle') ui.$('[data-cycle-toggle]').click();
    else ui.$(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => ready(ui) && ui.$('.stock-view').stockData.meta.period === period);
    assert.equal(ui.$('.candle-body-change-period').value, '1');
    const count = ui.requests.length;
    change(ui, '.candle-body-change-period', 2); await frame(ui);
    const bars = ui.$('.stock-view').stockData.bars;
    const times = [...new Set(bars.map(bar => bar.time))].sort();
    const refs = indicators.bodyChangeColorReferences(bars, 2, period, times);
    for (const hit of ui.window.document.querySelectorAll('[data-bar-index]')) {
      const i = Number(hit.dataset.barIndex);
      assert.equal(body(ui, i).dataset.colorBodyChangeN, '2');
      assert.equal(body(ui, i).dataset.colorBodyChangeComparison, refs[i].comparison);
      assertBodyComparisonColor(paint(body(ui, i)), refs[i]);
    }
    const last = bars.length - 1, color = paint(body(ui, last));
    ui.$('.stock-view').setDateWindow(1, 1); await frame(ui);
    const visible = ui.window.document.querySelector('[data-bar-index][display="inline"]');
    if (visible) {
      const i = Number(visible.dataset.barIndex);
      assertBodyComparisonColor(paint(body(ui, i)), refs[i]);
    }
    ui.$('.stock-view').setDateWindow(0, bars.length); await frame(ui);
    if (ui.$('.slot-toggle')) { ui.$('.slot-toggle').click(); await frame(ui); }
    assert.equal(paint(body(ui, last)), color);
    assert.equal(ui.requests.length, count);
  }
  const stored = JSON.parse(ui.window.localStorage.getItem(key));
  assert.equal(Object.values(stored.colorBodyChangePeriods).every(n => n === 2), true);
  assert.deepEqual(stored.bodyChangePeriods, {});
  for (const invalid of ['', 0, -1, 1.5, 12001]) {
    const previous = ui.$('.chart-svg').innerHTML;
    change(ui, '.candle-body-change-period', invalid); await frame(ui);
    assert.match(ui.$('.candle-body-change-status').textContent, /1—12000.*保留上次有效/);
    assert.equal(JSON.parse(ui.window.localStorage.getItem(key)).colorBodyChangePeriods.cycle, 2);
    assert.equal(ui.$('.chart-svg').innerHTML, previous);
  }
  change(ui, '.candle-body-change-period', 12000); await frame(ui);
  assert.equal(paint(body(ui, 0)), '#91a1b8');
  assert.match(ui.$('.body-change-color-legend').textContent, /N=12000.*历史不足/);
  change(ui, '.candle-body-change-period', 2);
  ui.$('.scheme-name').value = '实体比较配色N'; ui.$('.scheme-save').click();
  change(ui, '.candle-body-change-period', 1); ui.$('[data-color-mode="previousClose"]').click(); ui.$('.scheme-restore').click();
  await waitFor(() => ui.$('.scheme-status').textContent.includes('方案已恢复') && ready(ui));
  assert.equal(ui.$('.candle-body-change-period').value, '2');
  assert.equal(ui.$('.candle-color-select').value, 'bodyChangeVsChange');
  const saved = savedPreferences(ui), schemes = JSON.parse(saved['kline30.research-schemes.v1']);
  delete schemes[0].settings.chart.indicators.colorBodyChangePeriods;
  schemes[0].settings.chart.indicators.colorMode = 'previousClose';
  saved['kline30.research-schemes.v1'] = JSON.stringify(schemes);
  const restored = setup(t, allTimeframesFixture, null, saved); await waitFor(() => ready(restored));
  assert.equal(restored.$('.candle-body-change-period').value, '2');
  change(restored, '.scheme-list', schemes[0].id); restored.$('.scheme-restore').click();
  await waitFor(() => restored.$('.scheme-status').textContent.includes('方案已恢复') && ready(restored));
  assert.equal(restored.$('.candle-color-select').value, 'previousClose');
  assert.equal(restored.$('.candle-body-change-period').value, '1');
  ui.$('.indicator-reset').click(); assert.equal(ui.$('.candle-body-change-period').value, '1');
  assert.equal(ui.$('.candle-color-select').value, 'previousClose');
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('a missing adjusted reference is gray and discloses the missing comparison', async t => {
  const ui = setup(t, req => {
    const response = fixture(req);
    if (!response) return;
    return response.json().then(data => {
      data.previousCloses[exampleDates[0]].close = null;
      return jsonResponse(data);
    });
  }, null, preferences);
  await waitFor(() => ready(ui));
  change(ui, '.candle-color-select', 'bodyChangeVsChange'); await frame(ui);
  assert.equal(paint(body(ui, 0)), '#91a1b8');
  assert.equal(body(ui, 0).dataset.colorBodyChangeComparison, 'missing');
  ui.$('.stock-view').focusBar(0);
  assert.match(ui.$('.tooltip').textContent, /实体涨跌幅 \+5.00%.*参考涨跌幅 —.*必要价格或因子缺失/);
  assert.match(ui.$('.tooltip').textContent, /比较值缺失（灰）/);
  assert.deepEqual(ui.errors, []);
});

test('multi-bar entity comparison colors a flat final candle from the entire interval', async t => {
  const ui = setup(t, req => {
    if (req.route !== '/api/stocks/000001') return;
    return jsonResponse({ ...stocks[0], meta: { period: 'day' },
      bars: [[dates[0], '15:00', 100, 111, 99, 110, 1000, 100000], [dates[1], '15:00', 110, 111, 109, 110, 1000, 100000]],
      previousCloses: { [dates[0]]: { date: dates[0], close: 95 }, [dates[1]]: { date: dates[0], close: 110 } } });
  }, null, preferences);
  await waitFor(() => ready(ui));
  change(ui, '.candle-color-select', 'bodyChangeVsChange'); change(ui, '.candle-body-change-period', 2); await frame(ui);
  assert.equal(body(ui, 1).dataset.colorBodyChangeComparison, 'less');
  assert.equal(paint(body(ui, 1)), '#c78020');
  assert.equal(ui.$('[data-candle-wick-index="1"]').getAttribute('stroke'), '#c78020');
  change(ui, '.candle-body-change-period', 1); await frame(ui);
  assert.equal(paint(body(ui, 1)), '#91a1b8');
  assert.deepEqual(ui.errors, []);
});

test('strategy charts change color N and cycle modes without market requests, workers or backtests', async t => {
  const ui = setup(t, fixture, null, { ...tradingStorage(), ...preferences,
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none', view: 'trading' }) });
  await waitFor(() => ready(ui));
  const workers = []; ui.window.Worker = class { constructor() { workers.push(this); } postMessage() {} terminate() {} };
  let runs = 0; const run = ui.window.KlineTradingEngine.runBacktest;
  ui.window.KlineTradingEngine.runBacktest = (...args) => { runs++; return run(...args); };
  const count = ui.requests.length;
  change(ui, '.candle-color-select', 'bodyChangeVsChange'); change(ui, '.candle-body-change-period', 3); await frame(ui);
  assert.equal(body(ui, 4).dataset.colorBodyChangeN, '3');
  const press = shiftKey => ui.$('.chart-scroll').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'c', altKey: true, shiftKey, bubbles: true, cancelable: true }));
  press(false); press(true); await frame(ui);
  assert.equal(ui.$('.candle-color-select').value, 'bodyChangeVsChange');
  assert.equal(ui.requests.length, count); assert.equal(runs, 0); assert.equal(workers.length, 0);
  assert.deepEqual(ui.errors, []);
});
