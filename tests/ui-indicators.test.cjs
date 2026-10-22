const test = require('node:test');
const assert = require('node:assert/strict');
const {
  fs, path, JSDOM, indicators, indicatorParameters,
  currentBarDefaults, allTimeframesFixture, project, times, year,
  dates, stocks, summary, coverage, overallSummary,
  dailySummary, indices, waitFor, setup, markerBoards,
  jsonResponse, tradingEngine, tradingFixture, tradingStorage, rangeReturnFixture,
  chipResponse, markerPayload, referenceFixture, setMarkerThresholds, savedPreferences
} = require('./ui-fixture.cjs');

test('range return subchart overlays equal-width signed columns with short periods in front, warmup and stable offscreen history', async t => {
  const ui = setup(t, rangeReturnFixture), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => $('.zoom-size')?.textContent === '45 / 45 天');
  const reads = ui.requests.length;
  $('.sub-indicator-button[data-sub-mode="rangeReturn"]').click();
  await waitFor(() => $('[data-sub-histogram-series="rangeReturn20"]'));
  assert.equal($('.sub-indicator-select').value, 'rangeReturn');
  assert.equal($('.sub-indicator-button[data-sub-mode="rangeReturn"]').getAttribute('aria-pressed'), 'true');
  assert.match($('.sub-indicator-legend').textContent, /当日涨跌.*5日涨幅.*9日涨幅.*20日涨幅.*30日涨幅.*%.*涨空心.*跌实心/);
  assert.match($('.sub-legend-title').textContent, /5\/9\/20\/30.*%/);
  assert.match($('[data-sub-indicator="rangeReturn"]').textContent, /%/);
  assert.equal(window.document.querySelectorAll('[data-sub-series]').length, 0);
  const axis = Number($('[data-sub-reference="0"]').getAttribute('y1'));
  assert.ok([...window.document.querySelectorAll('.axis-text')].some(node => node.textContent === '0.00' && Number(node.getAttribute('y')) === axis + 3));
  const daily = [...window.document.querySelectorAll('[data-sub-histogram-series="dailyReturn"]')];
  const bounds = node => {
    const stroke = Number(node.getAttribute('stroke-width'));
    const left = Number(node.getAttribute('x')) - stroke / 2, top = Number(node.getAttribute('y')) - stroke / 2;
    return { left, top, width: Number(node.getAttribute('width')) + stroke, bottom: top + Number(node.getAttribute('height')) + stroke };
  };
  assert.equal(daily.length, 45);
  assert.equal(daily[0].dataset.subReturnValue, '0');
  assert.equal(daily[0].getAttribute('stroke'), '#ff4d4f');
  assert.equal(daily[0].getAttribute('height'), '1');
  assert.equal(daily[0].getAttribute('fill'), '#ff4d4f');
  assert.equal(bounds(daily[0]).width, Number(daily[0].dataset.subColumnWidth));
  assert.ok(daily.some(node => Number(node.dataset.subReturnValue) > 0 && node.getAttribute('stroke') === '#ff4d4f'));
  assert.ok(daily.some(node => Number(node.dataset.subReturnValue) < 0 && node.getAttribute('stroke') === '#ff4d4f'));
  for (const n of [5, 9, 20, 30]) {
    const columns = [...window.document.querySelectorAll(`[data-sub-histogram-series="rangeReturn${n}"]`)];
    assert.equal(columns.length, 45 - n);
    assert.equal(columns[0].dataset.subHistogramIndex, String(n));
    assert.ok(columns.every(node => Math.abs((Number(node.dataset.subReturnValue) > 0 ? bounds(node).bottom : bounds(node).top) - axis) < 1e-8));
    assert.ok(columns.some(node => Number(node.dataset.subReturnValue) > 0 && bounds(node).top < axis));
    assert.ok(columns.some(node => Number(node.dataset.subReturnValue) < 0 && bounds(node).bottom > axis));
    for (const node of columns) {
      const up = Number(node.dataset.subReturnValue) > 0;
      assert.equal(node.getAttribute('fill'), up ? 'none' : node.getAttribute('stroke'));
      assert.equal(Number(node.getAttribute('stroke-width')) > 0, up);
    }
  }
  for (const node of daily) assert.equal(node.getAttribute('fill'), Number(node.dataset.subReturnValue) > 0 ? 'none' : node.getAttribute('stroke'));
  const row = [5, 9, 20].map(n => $(`[data-sub-histogram-series="rangeReturn${n}"][data-sub-histogram-index="21"]`));
  const today = $('[data-sub-histogram-series="dailyReturn"][data-sub-histogram-index="21"]');
  assert.equal(bounds(today).left, bounds(row[0]).left);
  assert.equal(bounds(today).width, bounds(row[0]).width);
  assert.deepEqual(row.map(node => node.getAttribute('stroke')), ['#f5f5f5', '#ffd000', '#da48d6']);
  assert.ok(bounds(row[2]).width > 8);
  assert.equal(bounds(row[0]).left, bounds(row[1]).left);
  assert.equal(bounds(row[1]).left, bounds(row[2]).left);
  assert.equal(bounds(row[0]).width, bounds(row[1]).width);
  assert.equal(bounds(row[1]).width, bounds(row[2]).width);
  assert.equal(row[2].compareDocumentPosition(row[1]) & window.Node.DOCUMENT_POSITION_FOLLOWING, window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(row[1].compareDocumentPosition(row[0]) & window.Node.DOCUMENT_POSITION_FOLLOWING, window.Node.DOCUMENT_POSITION_FOLLOWING);
  assert.equal(row[0].compareDocumentPosition(today) & window.Node.DOCUMENT_POSITION_FOLLOWING, window.Node.DOCUMENT_POSITION_FOLLOWING);
  $('[data-bar-index="21"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.sub-information-groups').textContent, /5日涨幅 [-+−]?[\d.]+%.*9日涨幅 [-+−]?[\d.]+%.*20日涨幅 [-+−]?[\d.]+%/);
  assert.match($('.sub-information-groups').textContent, /当日涨跌 [-+−]?[\d.]+%/);
  const last = $('[data-sub-histogram-series="rangeReturn20"][data-sub-histogram-index="44"]');
  const value = last.dataset.subReturnValue;
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.zoom-size').textContent === '5 / 45 天');
  assert.equal($('[data-sub-histogram-series="rangeReturn20"][data-sub-histogram-index="44"]'), last);
  assert.equal(last.dataset.subReturnValue, value);
  assert.equal(window.document.querySelectorAll('[data-sub-histogram-series]').length, 25);
  // Retained SVG nodes must be ordered again when the selected periods change.
  $('.indicator-return-periods').value = '2,5,9,30'; $('.indicator-apply').click();
  await waitFor(() => $('[data-sub-histogram-series="rangeReturn2"]'));
  const layers = [...window.document.querySelectorAll('[data-sub-histogram-series][data-sub-histogram-index="44"]')];
  assert.deepEqual(layers.map(node => node.dataset.subReturnPeriod), ['30', '9', '5', '2', 'day']);
  assert.equal(new Set(layers.map(node => bounds(node).left)).size, 1);
  assert.equal(new Set(layers.map(node => node.dataset.subColumnWidth)).size, 1);
  assert.equal(new Set(layers.map(node => bounds(node).width)).size, 1);
  $('.sub-indicator-button[data-sub-mode="volume"]').click();
  await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'volume');
  assert.equal(window.document.querySelectorAll('[data-sub-return-period]').length, 0);
  assert.equal(window.document.querySelectorAll('[data-sub-histogram-series="volume"]').length, 5);
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(ui.errors, []);
});

test('range return reference lines span every ten percent, expand for large returns and persist their toggle', async t => {
  const referenceValues = [-50, -40, -30, -20, -10, 0, 10, 20, 30, 40, 50];
  const preferences = {
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', adjustment: 'none', period: 'day' }),
    'kline30.chart-indicators.v3': JSON.stringify({ ...indicators.defaults(), version: 3, subIndicator: 'rangeReturn', records: { ...indicators.defaults().records, enabled: false } })
  };
  const fixture = req => req.route === '/api/stocks/000001' ? jsonResponse({ ...stocks[0],
    bars: [10.5, 16.5, 2.5].map((close, i) => [dates[i], '15:00', close, close + .1, close - .1, close, 100]),
    previousCloses: Object.fromEntries(dates.slice(0, 3).map((date, i) => [date, { date: dates[i - 1] || `${year}-01-02`, close: 10 }])),
    meta: { period: 'day' } }) : undefined;
  const ui = setup(t, fixture, null, preferences), { $, window } = ui;
  await waitFor(() => $('[data-sub-histogram-series="dailyReturn"]'));
  const references = () => [...window.document.querySelectorAll('[data-sub-reference]')];
  const referenceY = value => Number($(`[data-sub-reference="${value}"]`).getAttribute('y1'));
  const verifyReferences = () => {
    assert.deepEqual(references().map(node => Number(node.dataset.subReference)), referenceValues);
    const zero = referenceY(0), step = zero - referenceY(10);
    assert.ok(step > 0);
    for (const value of referenceValues) {
      const line = $(`[data-sub-reference="${value}"]`);
      assert.equal(line.getAttribute('stroke-dasharray'), '3,4');
      assert.equal(line.getAttribute('y1'), line.getAttribute('y2'));
      assert.ok(Number(line.getAttribute('x2')) > Number(line.getAttribute('x1')));
      assert.ok(Math.abs((zero - referenceY(value)) / step * 10 - value) < 1e-8);
      assert.equal($(`[data-sub-reference-label="${value}"]`).textContent, value.toFixed(2));
    }
  };
  verifyReferences();
  const positive = $('[data-sub-histogram-series="dailyReturn"][data-sub-histogram-index="1"]');
  const negative = $('[data-sub-histogram-series="dailyReturn"][data-sub-histogram-index="2"]');
  assert.ok(Math.abs(Number(positive.dataset.subReturnValue) - 65) < 1e-8);
  assert.equal(Number(negative.dataset.subReturnValue), -75);
  assert.ok(Number(positive.getAttribute('y')) < referenceY(50));
  assert.ok(Number(negative.getAttribute('y')) + Number(negative.getAttribute('height')) > referenceY(-50));
  const panelTop = Number($('[data-sub-indicator]').getAttribute('y')) + 9;
  const panelBottom = Number($('.chart-svg').getAttribute('viewBox').split(' ')[3]) - 30;
  assert.ok(Number(positive.getAttribute('y')) > panelTop);
  assert.ok(Number(negative.getAttribute('y')) + Number(negative.getAttribute('height')) < panelBottom);
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent.startsWith('1 / 3'));
  $('.first-window').click();
  await waitFor(() => $('[data-sub-histogram-series="dailyReturn"]')?.dataset.subHistogramIndex === '0');
  verifyReferences();
  assert.ok(Math.abs(referenceY(0) - (referenceY(-50) + referenceY(50)) / 2) < 1e-8);
  assert.ok(Number($('[data-sub-histogram-series="dailyReturn"]').getAttribute('y')) > referenceY(10));
  $('.sub-reference-toggle').click();
  await waitFor(() => references().length === 0);
  assert.equal(window.document.querySelectorAll('[data-sub-reference-label]').length, 0);
  const reopened = setup(t, fixture, null, savedPreferences(ui));
  await waitFor(() => reopened.$('[data-sub-indicator]'));
  assert.equal(reopened.window.document.querySelectorAll('[data-sub-reference]').length, 0);
  assert.equal(reopened.$('.sub-reference-toggle').getAttribute('aria-pressed'), 'false');
  $('.sub-reference-toggle').click();
  await waitFor(() => references().length === 11);
  verifyReferences();
  $('.sub-indicator-button[data-sub-mode="rsi"]').click();
  await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'rsi');
  assert.deepEqual(references().map(node => Number(node.dataset.subReference)), [30, 50, 70]);
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
});

test('daily return columns show before lookbacks warm up, scale correctly and leave absent yesterday closes empty', async t => {
  const preferences = {
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', adjustment: 'none', period: 'day' }),
    'kline30.chart-indicators.v3': JSON.stringify({ ...indicators.defaults(), version: 3, subIndicator: 'rangeReturn' })
  };
  const fixture = baseline => req => req.route === '/api/stocks/000001' ? jsonResponse({ ...stocks[0],
    bars: [[dates[0], '15:00', 11, 13, 10, 12, 100]], previousCloses: baseline ? { [dates[0]]: { date: `${year}-01-02`, close: baseline } } : {},
    meta: { period: 'day' } }) : undefined;
  const ui = setup(t, fixture(10), null, preferences), { $, window } = ui;
  await waitFor(() => $('[data-sub-histogram-series="dailyReturn"]'));
  const daily = $('[data-sub-histogram-series="dailyReturn"]');
  assert.ok(Math.abs(Number(daily.dataset.subReturnValue) - 20) < 1e-8);
  assert.equal(daily.getAttribute('stroke'), '#ff4d4f');
  assert.equal(window.document.querySelectorAll('[data-sub-histogram-series]').length, 1);
  assert.equal(daily.getAttribute('fill'), 'none');
  assert.ok(Number(daily.getAttribute('height')) > 0);
  assert.ok(Number(daily.getAttribute('y')) < Number($('[data-sub-reference="0"]').getAttribute('y1')));
  assert.equal($('[data-sub-empty]'), null);
  assert.ok([...window.document.querySelectorAll('.axis-text')].some(node => node.textContent === '20.00'));
  $('[data-bar-index="0"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.sub-information-groups').textContent, /当日涨跌 \+20.00%.*5日涨幅 —.*9日涨幅 —.*20日涨幅 —/);
  const missing = setup(t, fixture(null), null, preferences);
  await waitFor(() => missing.$('[data-sub-empty="rangeReturn"]'));
  assert.equal(missing.window.document.querySelectorAll('[data-sub-histogram-series]').length, 0);
  assert.match(missing.$('[data-sub-empty]').textContent, /昨收缺失/);
  missing.$('[data-bar-index="0"]').dispatchEvent(new missing.window.MouseEvent('click', { bubbles: true }));
  assert.match(missing.$('.sub-information-groups').textContent, /当日涨跌 —（昨收缺失）/);
  assert.deepEqual(ui.errors, []); assert.deepEqual(missing.errors, []);
});

test('range return periods and choice persist through timeframe overrides, schemes and refresh', async t => {
  const ui = setup(t, rangeReturnFixture), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const choose = value => { $('.sub-indicator-select').value = value; $('.sub-indicator-select').dispatchEvent(new window.Event('change', { bubbles: true })); };
  const switchPeriod = async period => {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === period && $('#app').getAttribute('aria-busy') === 'false');
  };
  choose('rangeReturn');
  await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'rangeReturn');
  assert.equal($('.indicator-return-periods').value, '40,72,160,240');
  assert.match($('.sub-indicator-legend').textContent, /40根涨幅.*72根涨幅.*160根涨幅/);
  $('.parameter-edit').click();
  $('.indicator-return-periods').value = '3,6,12,24'; $('.indicator-apply').click();
  await waitFor(() => $('[data-sub-histogram-series="rangeReturn12"]'));
  const current = () => JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  assert.deepEqual(current().subPanes[current().activeSubPane - 1].periodOverrides['30'].rangeReturn.periods, [3, 6, 12, 24]);
  await switchPeriod('day');
  assert.equal($('.indicator-return-periods').value, '5,9,20,30');
  await switchPeriod('week');
  assert.equal($('.indicator-return-periods').value, '1,2,4,6');
  assert.match($('.sub-indicator-legend').textContent, /1周涨幅.*2周涨幅.*4周涨幅/);
  await switchPeriod('month');
  assert.equal($('.indicator-return-periods').value, '1,1,1,2');
  assert.equal(new Set([...window.document.querySelectorAll('[data-sub-histogram-series]')].map(node => node.dataset.subHistogramSeries)).size, 2);
  assert.match($('.sub-indicator-legend').textContent, /1月涨幅/);
  await switchPeriod('30');
  assert.equal($('.indicator-return-periods').value, '3,6,12,24');
  $('.scheme-name').value = '区间涨幅'; $('.scheme-save').click();
  choose('macd'); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复') && $('[data-sub-indicator]').dataset.subIndicator === 'rangeReturn');
  const restored = setup(t, rangeReturnFixture, null, savedPreferences(ui));
  await waitFor(() => restored.$('[data-sub-histogram-series="rangeReturn12"]'));
  assert.equal(restored.$('.sub-indicator-select').value, 'rangeReturn');
  assert.equal(restored.$('.indicator-return-periods').value, '3,6,12,24');
  assert.deepEqual(JSON.parse(restored.window.localStorage.getItem('kline30.chart-indicators.v3')).dailyParameters.rangeReturn.periods, [5, 9, 20, 30]);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('local cost source and window apply immediately and persist through reload', async t => {
  const intercept = req => req.route.endsWith('/chip-costs') ? Promise.resolve(chipResponse(req)) : undefined;
  const ui = setup(t, intercept), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  assert.equal($('.chip-source').value, 'local');
  assert.equal($('.chip-lookback').value, '120');
  $('.cost-overlay-toggle[data-overlay="chipCost"]').click();
  await waitFor(() => $('.chip-cost-status').textContent.includes('本地估算'));
  assert.match(ui.requests.filter(req => req.route.endsWith('/chip-costs')).at(-1).url, /source=local&lookback=120/);
  $('.chip-lookback').value = '240'; $('.chip-lookback').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.chip-cost-status').textContent.includes('240交易日'));
  $('.chip-source').value = 'tushare'; $('.chip-source').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.chip-cost-status').textContent.includes('Tushare'));
  assert.equal($('.chip-lookback-label').hidden, true);
  $('.chip-source').value = 'local'; $('.chip-source').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.chip-cost-status').textContent.includes('240交易日'));
  assert.equal($('.chip-lookback-label').hidden, false);
  const saved = window.localStorage.getItem('kline30.chart-indicators.v3');
  const restored = setup(t, intercept, undefined, { 'kline30.chart-indicators.v3': saved });
  await waitFor(() => restored.$('.chip-cost-status').textContent.includes('240交易日'));
  assert.equal(restored.$('.chip-source').value, 'local');
  assert.equal(restored.$('.chip-lookback').value, '240');
  assert.match(restored.$('.indicator-legend').textContent, /筹码估算/);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('flat period controls support click and keyboard selection and retain focus', async t => {
  const ui = setup(t, allTimeframesFixture), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  assert.equal(window.document.querySelectorAll('.chart-period-button').length, 8);
  assert.equal($('.chart-period-options select'), null);
  const selected = () => $('.chart-period-button[aria-pressed="true"]');
  assert.equal(selected().dataset.period, '30');
  selected().focus();
  selected().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  await waitFor(() => selected()?.dataset.period === '60' && window.document.activeElement === selected());
  selected().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }));
  await waitFor(() => selected()?.dataset.period === 'month' && window.document.activeElement === selected());
  assert.equal(window.document.querySelectorAll('.chart-period-button[tabindex="0"]').length, 1);
  assert.deepEqual(ui.errors, []);
});

test('daily charts load 480 cross-year days and preserve a chosen older window', async t => {
  const days = Array.from({ length: 500 }, (_, i) => new Date(Date.UTC(Number(year), 0, 14 - i)).toISOString().slice(0, 10)).reverse();
  const intercept = req => {
    if (req.route === '/api/stocks/000001' && new URL(req.url, 'http://localhost').searchParams.get('period') === 'day')
      return jsonResponse({ ...stocks[0], bars: days.map((date, i) => [date, '15:00', 10, 11, 9, 10.5 + i / 1000, 100]), meta: { period: 'day', historyDays: 480 } });
    if (req.route === '/api/stocks/000001/daily-returns' && req.url.includes('historyDays=480'))
      return jsonResponse({ ...stocks[0], rows: days.slice(-480).map(date => ({ date, returnPct: 1, baselineDate: date })), meta: {} });
  };
  const ui = setup(t, intercept), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => $('.zoom-size')?.textContent === '480 / 480 天' && $('.daily-content').hidden === false);
  assert.match($('.window-range').textContent, new RegExp(days.at(-480)));
  assert.equal($('.range-preset[data-days="480"]').textContent, '480');
  assert.equal($('.range-preset[data-days="480"]').title, '全部已载入行情');
  assert.equal(window.document.querySelectorAll('[data-bar-index]').length, 480);
  assert.match($('.daily-metrics').textContent, /480/);
  $('.range-preset[data-days="60"]').click();
  await waitFor(() => $('.zoom-size').textContent === '60 / 480 天');
  $('.first-window').click();
  await waitFor(() => $('.window-range').textContent.includes(days.at(-480)));
  $('.scheme-name').value = '跨年日线'; $('.scheme-save').click();
  const saved = Object.fromEntries(Array.from({ length: window.localStorage.length }, (_, i) => {
    const key = window.localStorage.key(i); return [key, window.localStorage.getItem(key)];
  }));
  $('.reset-zoom').click();
  await waitFor(() => $('.zoom-size').textContent === '480 / 480 天');
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复') && $('.zoom-size').textContent === '60 / 480 天');
  assert.match($('.window-range').textContent, new RegExp(days.at(-480)));
  const restored = setup(t, intercept, undefined, saved);
  await waitFor(() => restored.$('.zoom-size')?.textContent === '60 / 480 天');
  assert.match(restored.$('.window-range').textContent, new RegExp(days.at(-480)));
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('cost overlays load on demand, coexist with trend indicators and persist parameters and line visibility', async t => {
  const ui = setup(t, req => req.route.endsWith('/chip-costs') ? Promise.resolve(chipResponse(req)) : undefined), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  assert.equal(ui.requests.filter(req => req.route.endsWith('/chip-costs')).length, 0);
  $('.main-indicator-button[data-main-mode="sma"]').click();
  $('.cost-overlay-toggle[data-overlay="chipCost"]').click();
  $('.cost-overlay-toggle[data-overlay="vwma"]').click();
  await waitFor(() => $('[data-main-indicator="chipCostcost50"]')?.getAttribute('d').startsWith('M'));
  assert.ok($('[data-main-indicator="sma40"]'));
  assert.ok($('[data-main-indicator="vwma480"]'));
  assert.equal($('[data-main-indicator="chipCostcost5"]').getAttribute('stroke-dasharray'), '5,4');
  assert.notEqual($('[data-main-indicator="chipCostcost50"]').getAttribute('stroke'), $('[data-main-indicator="chipCostaverage"]').getAttribute('stroke'));
  const chipReads = () => ui.requests.filter(req => req.route.endsWith('/chip-costs')).length;
  assert.equal(chipReads(), 1);
  $('.main-indicator-button[data-main-mode="regression"]').click();
  await waitFor(() => $('[data-main-indicator="regression2"]'));
  assert.ok($('.cost-overlay-toggle[data-overlay="chipCost"]').checked);
  assert.ok($('[data-main-indicator="vwma40"]'));
  $('.indicator-vwma-periods').value = '3,8'; $('.indicator-apply').click();
  $('.chip-line-toggle[data-chip-line="cost95"]').click();
  await waitFor(() => $('[data-main-indicator="vwma3"]') && !$('[data-main-indicator="chipCostcost95"]'));
  const saved = JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  assert.deepEqual(saved.periodOverrides['30'].vwma.periods, [3, 8]);
  assert.deepEqual(saved.chipLines, ['cost5', 'cost50', 'average']);
  $('.indicator-vwma-periods').value = '0'; $('.indicator-apply').click();
  assert.match($('.indicator-status').textContent, /VWMA周期/);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).periodOverrides['30'].vwma.periods, [3, 8]);
  $('[data-bar-index="0"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.tooltip').textContent, new RegExp(`筹码日期 ${year}-01-02`));
  assert.match($('.tooltip').textContent, /筹码估算50%成本 10\.00/);
  $('.scheme-name').value = '成本组合'; $('.scheme-save').click();
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-code')?.textContent === '000002.SZ' && $('.chip-cost-status').textContent.includes('截至'));
  $('#adjustment').value = 'hfq'; $('#adjustment').dispatchEvent(new window.Event('change'));
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chip-cost-status').textContent.includes('截至'));
  const beforeRestore = ui.requests.length;
  $('.indicator-reset').click(); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复') && $('[data-main-indicator="vwma3"]'));
  assert.equal(ui.requests.slice(beforeRestore).some(req => req.route === '/api/stocks/000002/chip-costs'), false);
  assert.equal($('.indicator-vwma-periods').value, '3,8');
  assert.equal($('.chip-line-toggle[data-chip-line="cost95"]').checked, false);
  const restored = setup(t, req => req.route.endsWith('/chip-costs') ? Promise.resolve(chipResponse(req)) : undefined, undefined,
    { 'kline30.chart-indicators.v3': JSON.stringify(saved) });
  await waitFor(() => restored.$('[data-main-indicator="chipCostcost50"]')?.getAttribute('d').startsWith('M'));
  assert.equal(restored.$('.indicator-vwma-periods').value, '3,8');
  assert.equal(restored.$('.chip-line-toggle[data-chip-line="cost95"]').checked, false);
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('chip failures leave prices, VWMA and price data status usable and retry only chip data', async t => {
  let fail = true;
  const ui = setup(t, req => req.route.endsWith('/chip-costs') ? Promise.resolve(fail
    ? new Response(JSON.stringify({ error: '没有筹码接口权限' }), { status: 422 }) : chipResponse(req)) : undefined), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  const priceReads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  $('.cost-overlay-toggle[data-overlay="vwma"]').click();
  $('.cost-overlay-toggle[data-overlay="chipCost"]').click();
  await waitFor(() => $('.chip-cost-status').textContent.includes('权限') && $('[data-main-indicator="vwma40"]'));
  assert.equal($('#app').getAttribute('aria-busy'), 'false');
  assert.ok($('[data-candle-body-index]'));
  assert.match($('#data-status').textContent, /分钟行情截至.*已加载/);
  fail = false; $('.chip-cost-retry').click();
  await waitFor(() => $('.chip-cost-status').textContent.includes('截至') && $('[data-main-indicator="chipCostcost50"]')?.getAttribute('d').startsWith('M'));
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, priceReads);
  assert.match(ui.requests.filter(req => req.route.endsWith('/chip-costs')).at(-1).url, /refresh=1/);
  assert.deepEqual(ui.errors, []);
});

test('chip loading is independent of prices and a late stock response cannot change the current chart', async t => {
  let release, pending;
  const ui = setup(t, req => {
    if (!req.route.endsWith('/chip-costs')) return;
    if (req.route.includes('000001')) {
      pending = req;
      return new Promise(resolve => { release = () => resolve(chipResponse(req)); });
    }
    return Promise.resolve(chipResponse(req, [ `${year}-01-02`, ...dates ].map(date => ({ date, cost5: 18, cost50: 20, cost95: 22, average: 21 }))));
  }), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  $('.cost-overlay-toggle[data-overlay="chipCost"]').click();
  await waitFor(() => release);
  assert.equal($('#app').getAttribute('aria-busy'), 'false');
  $('.cost-overlay-toggle[data-overlay="vwma"]').click();
  await waitFor(() => $('[data-main-indicator="vwma40"]'));
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-code')?.textContent === '000002.SZ' && $('[data-main-indicator="chipCostcost50"]')?.getAttribute('d').startsWith('M'));
  assert.equal(pending.signal.aborted, true);
  release(); await new Promise(resolve => setTimeout(resolve, 25));
  $('[data-bar-index="0"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.tooltip').textContent, /筹码估算50%成本 20\.00/);
  assert.equal($('.stock-code').textContent, '000002.SZ');
  assert.deepEqual(ui.errors, []);
});

test('all eight chart periods align chips to prior minute days or the daily period endpoint', async t => {
  const ui = setup(t, req => {
    if (req.route.endsWith('/chip-costs')) return Promise.resolve(chipResponse(req));
    if (req.route !== '/api/stocks/000001') return;
    const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
    const slots = ['day', 'week', 'month'].includes(period) ? ['15:00'] : [570, 780].flatMap(start =>
      Array.from({ length: 120 / Number(period) }, (_, i) => start + (i + 1) * Number(period)).map(end => `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`));
    return Promise.resolve(jsonResponse({ ...stocks[0], meta: { period }, bars: dates.flatMap(date => slots.map(time => [date, time, 10, 11, 9, 10.5, 100])),
      previousCloses: Object.fromEntries(dates.map((date, i) => [date, { date: dates[i - 1] || `${year}-01-02`, close: 10 }])) }));
  }), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  $('.cost-overlay-toggle[data-overlay="chipCost"]').click();
  for (const period of ['30', '5', '15', '60', '120', 'day', 'week', 'month']) {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === period && $('[data-main-indicator="chipCostcost50"]')?.getAttribute('d').startsWith('M'));
    const hit = $('[data-bar-index]');
    hit.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    const dayIndex = dates.indexOf(hit.dataset.date);
    const expected = ['day', 'week', 'month'].includes(period) ? hit.dataset.date : dates[dayIndex - 1] || `${year}-01-02`;
    assert.match($('.tooltip').textContent, new RegExp(`筹码日期 ${expected}`));
    for (const path of window.document.querySelectorAll('[data-main-indicator]')) assert.doesNotMatch(path.getAttribute('d'), /NaN|Infinity/);
  }
  assert.equal(ui.requests.filter(req => req.route.endsWith('/chip-costs')).length, 1);
  assert.deepEqual(ui.errors, []);
});

test('reload restores applied chart parameters, both regression lines, filters, zoom and empty slot choices', async t => {
  const fixture = req => {
    if (req.route === '/api/groups') return jsonResponse({ groups: { industry: [{ id: 'industry:test', name: '测试行业', codes: ['000001', '000002'] }], concept: [], board: [], style: [] }, watchlist: [], meta: {} });
    if (/^\/api\/stocks\/\d{6}$/.test(req.route)) {
      const stock = stocks.find(stock => stock.key === req.route.split('/')[3]);
      const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
      const slots = period === '60' ? ['10:30', '11:30', '14:00', '15:00'] : times;
      return jsonResponse({ ...stock, bars: dates.flatMap((date, day) => slots.map((time, i) => [date, time, 10 + day, 11 + day, 9 + day, 10.5 + day + i * .1, 100])), meta: { period } });
    }
    return referenceFixture(req);
  };
  const ui = setup(t, fixture), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && !$('#stock-group').disabled);
  const change = (selector, value, type = 'change') => {
    const control = $(selector);
    if (control.type === 'checkbox') control.checked = value; else control.value = value;
    control.dispatchEvent(new window.Event(type, { bubbles: true }));
  };
  $('.hide-all').click(); await waitFor(() => $('.slot-toggle').getAttribute('aria-pressed') === 'false');
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  change('#adjustment', 'none'); await waitFor(() => ui.requests.some(req => req.route === '/api/stocks/000002' && req.url.includes('adjust=none')) && $('#app').getAttribute('aria-busy') === 'false');
   $(`.chart-period-button[data-period="${'60'}"]`).click(); await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === '60');
  $('.slot-toggle').click(); await waitFor(() => $('.slot-toggle').getAttribute('aria-pressed') === 'false');
  $('.range-preset[data-days="5"]').click(); await waitFor(() => $('.zoom-size').textContent === '5 / 10 天');
  $('.first-window').click(); await waitFor(() => $('.window-range').textContent.includes(dates[0]));
  window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true }));
  await waitFor(() => $('.window-range').textContent.includes(dates[1]));
  $('.analysis-tab[data-analysis="gaps"]').click();
  change('.main-indicator-select', 'regression');
  change('.indicator-regression-period', '7', 'input'); change('.indicator-regression-period-2', '11', 'input');
  $('.indicator-apply').click(); await waitFor(() => $('[data-main-indicator="regression2"]'));
  change('.sub-indicator-select', 'rsi'); $('.candle-color-button[data-color-mode="previousHigh"]').click();
  change('.record-range[data-record-range-type="volumeHigh"][data-record-range-bound="min"]', '5');
  change('.record-range[data-record-range-type="volumeHigh"][data-record-range-bound="max"]', '120');
  change('.record-range[data-record-range-type="volumeLow"][data-record-range-bound="max"]', '60');
  change('.daily-threshold-up', '2.2', 'input'); change('.daily-threshold-down', '3.3', 'input');
  change('.marker-threshold-up', '6.25', 'input');
  $('#toggle-left-sidebar').click();
  $('[data-category="industry"]').click(); await waitFor(() => $('#stock-group option[value="industry:test"]'));
  change('#stock-group', 'industry:test'); change('#group-search', '测试', 'input');
  $('[data-market="sz"]').click(); change('#stock-search', 'gpy', 'input');
  $('#toggle-left-sidebar').click(); change('#shortcuts-enabled', false);
  const persisted = savedPreferences(ui);
  const reloaded = setup(t, fixture, null, persisted), q = reloaded.$;
  await waitFor(() => q('#app').getAttribute('aria-busy') === 'false' && !q('#stock-group').disabled && q('.chart-svg'));
  assert.equal(q('.stock-name h2').textContent, '股票乙'); assert.equal(q('#adjustment').value, 'none');
  assert.equal(q('.chart-period-button[aria-pressed="true"]').dataset.period, '60'); assert.equal(q('.slot-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal(q('.zoom-size').textContent, '5 / 10 天'); assert.match(q('.window-range').textContent, new RegExp(dates[1]));
  assert.equal(q('.analysis-tab[aria-selected="true"]').dataset.analysis, 'gaps');
  assert.equal(q('.main-indicator-select').value, 'regression');
  assert.equal(q('.indicator-regression-period').value, '7'); assert.equal(q('.indicator-regression-period-2').value, '11');
  assert.equal(q('[data-main-indicator="regression"]').getAttribute('stroke'), '#f5f5f5');
  assert.equal(q('[data-main-indicator="regression2"]').getAttribute('stroke'), '#ffd000');
  assert.equal(q('.sub-indicator-select').value, 'rsi'); assert.equal(q('[data-color-mode="previousHigh"]').getAttribute('aria-pressed'), 'true');
  assert.equal(q('.record-range[data-record-range-type="volumeHigh"][data-record-range-bound="min"]').value, '5');
  assert.equal(q('.record-range[data-record-range-type="volumeHigh"][data-record-range-bound="max"]').value, '120');
  assert.equal(q('.record-range[data-record-range-type="volumeLow"][data-record-range-bound="max"]').value, '60');
  assert.equal(q('.daily-threshold-up').value, '2.2'); assert.equal(q('.daily-threshold-down').value, '3.3'); assert.equal(q('.marker-threshold-up').value, '6.25');
  assert.equal(q('[data-category="industry"]').getAttribute('aria-pressed'), 'true'); assert.equal(q('#stock-group').value, 'industry:test');
  assert.equal(q('[data-market="sz"]').getAttribute('aria-pressed'), 'true'); assert.equal(q('#stock-search').value, 'gpy'); assert.equal(q('#group-search').value, '测试');
  assert.equal(q('#stock-navigation').hidden, true); assert.equal(q('#shortcuts-enabled').checked, true);
  assert.equal(reloaded.requests.some(req => req.route.startsWith('/api/market-stats/jobs')), false);
  q(`.chart-period-button[data-period="${'30'}"]`).click();
  await waitFor(() => q('.chart-period-button[aria-pressed="true"]')?.dataset.period === '30');
  assert.ok([...reloaded.window.document.querySelectorAll('.slot-toggle')].every(button => button.getAttribute('aria-pressed') === 'false'));
  assert.deepEqual(ui.errors, []); assert.deepEqual(reloaded.errors, []);
});

test('reload restores statistics filters and date drafts without applying drafts or starting a hidden market scan', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  $('[data-view="statistics"]').click(); await waitFor(() => $('#stats-summary').children.length === 8);
  const change = (selector, value, type = 'change') => { $(selector).value = value; $(selector).dispatchEvent(new window.Event(type, { bubbles: true })); };
  change('#stats-scope', 'list'); change('#stats-days', 'custom');
  change('#stats-start', dates[2], 'input'); change('#stats-end', dates[8], 'input'); $('#stats-apply').click();
  change('#stats-slot', '14:00'); change('#stats-ranking-mode', 'period');
  change('#stats-minimum', '8', 'input'); change('#stats-search', 'gpy', 'input');
  await waitFor(() => $('#stats-ranking-head [data-stats-sort="periodReturn"]'));
  $('#stats-ranking-head [data-stats-sort="periodReturn"]').click();
  change('.search-horizon', '3'); change('.search-validation', 'none'); change('.search-minimum', '2', 'input');
  change('#stats-threshold-up', '4.75', 'input'); change('#stats-board-search', '上证', 'input');
  change('#compare-a-start', dates[0], 'input'); change('#compare-a-end', dates[3], 'input');
  change('#compare-b-start', dates[4], 'input'); change('#compare-b-end', dates[7], 'input');
  // Editing another valid date does not change the last applied query.
  change('#stats-start', dates[3], 'input');
  $('[data-view="chart"]').click();
  const reloaded = setup(t, undefined, null, savedPreferences(ui)), q = reloaded.$;
  await waitFor(() => q('.chart-svg') && q('#stats-search').value === 'gpy');
  assert.equal(reloaded.requests.some(req => req.route.startsWith('/api/market-stats/jobs')), false);
  assert.equal(q('#stats-scope').value, 'list'); assert.equal(q('#stats-days').value, 'custom');
  assert.equal(q('#stats-start').value, dates[3]); assert.equal(q('#stats-end').value, dates[8]);
  assert.equal(q('#stats-start').disabled, false); assert.equal(q('#stats-minimum').value, '8');
  assert.equal(q('#stats-slot').value, '14:00'); assert.equal(q('#stats-ranking-mode').value, 'period');
  assert.equal(q('#stats-slot').disabled, true); assert.equal(q('#stats-minimum').disabled, true);
  assert.equal(q('.search-horizon').value, '3'); assert.equal(q('.search-validation').value, 'none'); assert.equal(q('.search-minimum').value, '2');
  assert.equal(q('#stats-threshold-up').value, '4.75'); assert.equal(q('#stats-board-search').value, '上证');
  assert.equal(q('#compare-a-start').value, dates[0]); assert.equal(q('#compare-b-end').value, dates[7]);
  q('[data-view="statistics"]').click();
  await waitFor(() => reloaded.requests.some(req => req.route === '/api/market-stats/query'));
  const query = reloaded.requests.find(req => req.route === '/api/market-stats/query').body;
  assert.equal(query.start, dates[2]); assert.equal(query.end, dates[8]); assert.equal(query.slot, '14:00');
  assert.equal(query.search, 'gpy'); assert.equal(query.minSamples, 8); assert.deepEqual(query.codes, ['000001', '000002']);
  await waitFor(() => reloaded.requests.some(req => req.route === '/api/period-stats/query' && req.body.sort === 'periodReturn'));
  assert.equal(reloaded.requests.find(req => req.route === '/api/period-stats/query' && req.body.sort === 'periodReturn').body.order, 'asc');
  assert.deepEqual(ui.errors, []); assert.deepEqual(reloaded.errors, []);
});

test('saved segment configuration retains an explicit all-disabled choice without scanning from the chart view', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  $('[data-view="statistics"]').click(); await waitFor(() => $('#stats-summary').children.length === 8);
  $('#stats-segment-mode').checked = true; $('#stats-segment-mode').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('[data-board-id="sh:000001"]'));
  $('[data-board-id="sh:000001"]').click();
  for (const key of ['up', 'down', 'amplitude']) {
    $('#stats-trigger-' + key).checked = false;
    $('#stats-trigger-' + key).dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  $('[data-view="chart"]').click();
  const reloaded = setup(t, undefined, null, savedPreferences(ui)), q = reloaded.$;
  await waitFor(() => q('.chart-svg') && q('#stats-segment-mode').checked);
  for (const key of ['up', 'down', 'amplitude']) {
    assert.equal(q('#stats-trigger-' + key).checked, false);
    assert.equal(q('#stats-threshold-' + key).disabled, true);
  }
  assert.equal(reloaded.requests.some(req => req.route.startsWith('/api/market-stats/jobs')), false);
  q('[data-view="statistics"]').click();
  await waitFor(() => q('[data-board-id="sh:000001"]'));
  assert.equal(q('[data-board-id="sh:000001"]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(ui.errors, []); assert.deepEqual(reloaded.errors, []);
});

test('invalid and prior-year saved preferences retain usable settings without reviving old date positions', async t => {
  const ui = setup(t, undefined, null, { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year: String(Number(year) - 1), stock: '999999',
    adjustment: 'none', period: 'unknown', view: 'invalid', shortcutsEnabled: false,
    timeSelections: { '30': [], '60': ['invalid'] }, windows: { '30': 5, '60': -1 },
    positions: [['000001:none:30', { anchorStart: `${Number(year) - 1}-01-01`, analysis: 'gaps' }], null],
    filters: { category: 'all', market: 'invalid', search: '', groups: { industry: 'removed' } } }) });
  await waitFor(() => ui.$('#app').getAttribute('aria-busy') === 'false' && ui.$('.chart-svg'));
  assert.equal(ui.$('.stock-name h2').textContent, '股票甲'); assert.equal(ui.$('#adjustment').value, 'none');
  assert.equal(ui.$('.chart-period-button[aria-pressed="true"]').dataset.period, '30'); assert.equal(ui.$('.zoom-size').textContent, '5 / 10 天');
  assert.match(ui.$('.window-range').textContent, new RegExp(dates.at(-1)));
  assert.equal(ui.$('.analysis-tab[aria-selected="true"]').dataset.analysis, 'daily');
  assert.equal(ui.$('.slot-toggle').getAttribute('aria-pressed'), 'false'); assert.equal(ui.$('#shortcuts-enabled').checked, true);
  const broken = setup(t, undefined, null, { 'kline30.page-preferences.v1': '{bad json', 'kline30.market-preferences.v1': '{bad json' });
  await waitFor(() => broken.$('.chart-svg')); assert.equal(broken.$('#adjustment').value, 'qfq');
  assert.equal(broken.$('.slot-toggle').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(ui.errors, []); assert.deepEqual(broken.errors, []);
});

test('daily previous-close lines remain visible when yesterday lies outside candle prices', async t => {
  const bars = dates.slice(0, 2).map(date => [date, '10:00', 11, 12, 10, 11.5, 100]);
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? Promise.resolve(new Response(JSON.stringify({
    ...stocks[0], bars, previousCloses: { [dates[0]]: { date: `${year}-01-02`, close: 20 },
      [dates[1]]: { date: dates[0], close: 8 } }, meta: {}
  }))) : null);
  await waitFor(() => ui.$('.chart-svg [data-bar-index]'));
  const lines = [...ui.window.document.querySelectorAll('[data-previous-close-day]')];
  const gradients = [...ui.window.document.querySelectorAll('.chart-svg linearGradient')];
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map(line => Number(line.dataset.previousCloseValue)), [20, 8]);
  lines.forEach((line, i) => {
    const y = Number(line.getAttribute('y1'));
    assert.ok(y > Number(gradients[i].getAttribute('y1')) && y < Number(gradients[i].getAttribute('y2')));
  });
  assert.deepEqual(ui.errors, []);
});

test('rapid stock changes cancel obsolete requests and keep the latest card', async t => {
  let oldRequest;
  const ui = setup(t, request => {
    if (request.route === '/api/stocks/000001') {
      oldRequest = request;
      return new Promise((resolve, reject) => request.signal.addEventListener('abort', () => reject(Object.assign(new Error('cancelled'), { name: 'AbortError' }))));
    }
  });
  await waitFor(() => oldRequest);
  ui.$('.stock-nav[data-key="000002"]').click();
  await waitFor(() => ui.$('.stock-name h2')?.textContent === '股票乙');
  assert.equal(oldRequest.signal.aborted, true);
  assert.equal(ui.$('#app').getAttribute('aria-busy'), 'false');
  assert.deepEqual(ui.errors, []);
});

test('candles split at yesterday while volume colors follow prior close and hollow fills follow open versus close', async t => {
  const bars = [
    [dates[0], '10:00', 12, 13, 10, 11, 100], // Entirely above yesterday.
    [dates[0], '10:30', 8, 10, 7, 9, 100], // Entirely below yesterday.
    [dates[0], '11:00', 9, 12, 8, 11, 100], // Both body and wick cross yesterday.
    [dates[0], '11:30', 12, 13, 9, 11, 100], // Only wick crosses yesterday.
    [dates[0], '13:30', 10, 12, 8, 10, 100], // Flat body at baseline; split wick.
    [dates[0], '14:00', 9, 10, 8, 10, 100], // Body ends at baseline from below.
    [dates[0], '14:30', 10, 12, 10, 11, 100], // Body starts at baseline from above.
    [dates[1], '10:00', 11, 13, 10, 12, 100] // Unknown baseline: neutral.
  ];
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? Promise.resolve(new Response(JSON.stringify({
    ...stocks[0], bars, previousCloses: { [dates[0]]: { date: `${year}-01-02`, close: 10 } }, meta: {}
  }))) : null);
  const { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]'));
  const hits = [...window.document.querySelectorAll('.chart-svg [data-bar-index]')];
  const expected = ['#bd273c', '#238956', '#bd273c', '#bd273c', '#91a1b8', '#91a1b8', '#bd273c', '#91a1b8'];
  const hollow = new Set([1, 2, 5, 6, 7]);
  const parts = hit => ({ volume: $(`[data-volume-bar-index="${hit.dataset.barIndex}"]`), body: $(`[data-candle-body-index="${hit.dataset.barIndex}"]`),
    wick: $(`[data-candle-wick-index="${hit.dataset.barIndex}"]`) });
  let gradient = $('.chart-svg linearGradient');
  assert.equal(gradient.getAttribute('gradientUnits'), 'userSpaceOnUse');
  const stops = [...gradient.children];
  const zeroStops = stops.filter(stop => Number(stop.dataset.returnPct) === 0);
  assert.deepEqual(zeroStops.map(stop => stop.getAttribute('stop-color')), ['#f6b8bd', '#a8e6ca']);
  assert.equal(zeroStops[0].getAttribute('offset'), zeroStops[1].getAttribute('offset')); // Hard boundary, no blending.
  const baselineY = () => Number(gradient.getAttribute('y1')) + Number(gradient.querySelector('[data-return-pct="0"]').getAttribute('offset'))
    * (Number(gradient.getAttribute('y2')) - Number(gradient.getAttribute('y1')));
  const paint = `url(#${gradient.id})`;
  for (let i = 0; i < hits.length; i++) {
    const { volume, body, wick } = parts(hits[i]);
    assert.equal(volume.getAttribute('fill'), hollow.has(i) ? 'none' : expected[i]);
    assert.equal(volume.getAttribute('stroke'), hollow.has(i) ? expected[i] : 'none');
    assert.equal(volume.dataset.volumeDirection, i === 4 ? 'flat' : hollow.has(i) ? 'up' : 'down');
    assert.equal(body.getAttribute('fill'), i === 4 || i === 7 ? '#91a1b8' : paint);
    assert.equal(wick.getAttribute('stroke'), i === 7 ? '#91a1b8' : paint);
  }
  function checkGeometry() {
    const nodes = [...window.document.querySelectorAll('.chart-svg [data-date="' + dates[0] + '"]')];
    const bounds = nodes.map(hit => {
      const { body, wick } = parts(hit);
      const [, high, , low] = wick.getAttribute('d').match(/[-+]?\d*\.?\d+(?:e[-+]?\d+)?/gi).map(Number);
      return { top: Number(body.getAttribute('y')), bottom: Number(body.getAttribute('y')) + Number(body.getAttribute('height')),
        high, low };
    });
    const boundary = baselineY(), epsilon = 1e-8;
    assert.ok(bounds[0].bottom <= boundary + epsilon);
    assert.ok(bounds[1].top >= boundary - epsilon);
    assert.ok(bounds[2].top < boundary && bounds[2].bottom > boundary);
    assert.ok(bounds[2].high < boundary && bounds[2].low > boundary);
    assert.ok(bounds[3].bottom < boundary && bounds[3].low > boundary);
    assert.ok(Math.abs(bounds[5].top - boundary) < epsilon);
    assert.ok(Math.abs(bounds[6].bottom - boundary) < epsilon);
  }
  checkGeometry();
  hits[0].dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.match($('.tooltip').textContent, /昨收 10.00/);
  assert.match($('.tooltip .up').textContent, /较昨收 \+10.00%/);
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.chart-svg').querySelectorAll('[data-bar-index]').length === 1);
  $('.first-window').click();
  await waitFor(() => $('.chart-svg').querySelectorAll('[data-bar-index]').length === 7);
  assert.equal($('[data-volume-bar-index="0"]').getAttribute('fill'), expected[0]);
  const gradientId = gradient.id;
  gradient = $('.chart-svg linearGradient');
  assert.equal(gradient.id, gradientId);
  checkGeometry();
  const splitHit = $('.chart-svg [data-time="11:00"]');
  window.document.querySelectorAll('.slot-toggle')[2].click();
  await waitFor(() => splitHit.getAttribute('display') === 'none');
  assert.equal(parts(splitHit).body.getAttribute('display'), 'none');
  assert.equal(parts(splitHit).wick.getAttribute('display'), 'none');
  assert.equal($('.chart-svg linearGradient'), gradient);
  assert.deepEqual(ui.errors, []);
});

test('pinyin search supports normalized full names and initials across all scopes without fetching', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]') && !$('#import-watchlist').disabled);
  const stockReads = () => ui.requests.filter(req => /^\/api\/stocks(?:\/\d{6})?$/.test(req.route)).length;
  const initialReads = stockReads(); $('#toggle-global-search').click();
  $('#global-stock-search-input').value = 'gpj'; $('#global-stock-search-input').dispatchEvent(new window.Event('input'));
  await waitFor(() => $('#global-stock-status').textContent.includes('找到') && !$('#global-stock-status').textContent.includes('正在补充'));
  for (const query of ['gpj', "ＧＵ ｐｉａｏ'ｊｉａ", 'gu-piao-jia', '股票甲', '000001']) {
    $('#global-stock-search-input').value = query;
    $('#global-stock-search-input').dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.deepEqual([...window.document.querySelectorAll('.global-stock-result')].map(node => node.dataset.key), query === '000001' ? ['000001', 'index-sh-000001'] : ['000001']);
  }
  $('[data-market="sh"]').click();
  assert.deepEqual([...window.document.querySelectorAll('.global-stock-result')].map(node => node.dataset.key), ['000001', 'index-sh-000001']);
  $('[data-market="all"]').click();
  $('[data-category="favorites"]').click();
  assert.deepEqual([...window.document.querySelectorAll('.global-stock-result')].map(node => node.dataset.key), ['000001', 'index-sh-000001']);
  $('#global-stock-search-input').value = ''; $('#global-stock-search-input').dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal(window.document.querySelectorAll('.global-stock-result').length, 0);
  $('[data-category="all"]').click();
  assert.equal(stockReads(), initialReads);
  $('#global-stock-search-input').value = 'GPY';
  $('#global-stock-search-input').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('#global-stock-search-input').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  assert.deepEqual(ui.errors, []);
});

test('stock switches and adjustment changes share the current zoom even for cached views', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]'));
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.zoom-size').textContent === '5 / 10 天');
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙' && $('.zoom-size').textContent === '5 / 10 天');
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  $('.stock-nav[data-key="000001"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票甲' && $('.zoom-size').textContent === '1 / 10 天');
  $('#adjustment').value = 'none';
  $('#adjustment').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && ui.requests.some(req => req.route === '/api/stocks/000001' && req.url.includes('adjust=none')) && $('.zoom-size')?.textContent === '1 / 10 天');
  assert.deepEqual(ui.errors, []);
});

test('a stock with fewer dates temporarily clamps zoom and leaves the shared request intact', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000002' ? Promise.resolve(new Response(JSON.stringify({
    ...stocks[1], bars: dates.slice(0, 3).map(date => [date, '10:00', 10, 11, 9, 10, 100]), meta: {}
  }))) : null);
  const { $ } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]'));
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.zoom-size').textContent === '5 / 10 天');
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  assert.equal($('.zoom-size').textContent, '3 / 3 天');
  $('.stock-nav[data-key="000001"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票甲' && $('.zoom-size').textContent === '5 / 10 天');
  assert.deepEqual(ui.errors, []);
});

test('color depth increases with absolute return and stays fixed when zooming', async t => {
  const returns = [1, 3, 5, 10, 20, -1, -3, -5];
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? Promise.resolve(new Response(JSON.stringify({
    ...stocks[0], bars: dates.slice(0, 2).flatMap(date => returns.map((change, i) => {
      const price = 10 * (1 + change * (date === dates[0] ? 2 : 1) / 100);
      return [date, times[i], price, price + .01, price - .01, price, 100];
    })), previousCloses: Object.fromEntries(dates.slice(0, 2).map(date => [date, { date: `${year}-01-02`, close: 10 }])), meta: {}
  }))) : null);
  const { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]'));
  const colors = () => [...window.document.querySelectorAll('.chart-svg [data-date="' + dates[1] + '"]')].map(hit => $(`[data-volume-bar-index="${hit.dataset.barIndex}"]`).getAttribute('fill'));
  const before = colors();
  const colorStop = () => window.document.querySelector(`.chart-svg linearGradient[id$="${dates[1]}"] [data-return-pct="10"]`);
  const beforeOffset = colorStop().getAttribute('offset'), beforeStopColor = colorStop().getAttribute('stop-color');
  const luminance = color => {
    const channels = [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));
    return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
  };
  for (const start of [0, 5]) for (let i = start + 1; i < (start === 0 ? 5 : 8); i++) assert.ok(luminance(before[i]) < luminance(before[i - 1]));
  const stops = [...$('.chart-svg linearGradient').children];
  assert.ok(stops.every((stop, i) => !i || Number(stop.getAttribute('offset')) >= Number(stops[i - 1].getAttribute('offset'))));
  const boundary = stops.filter(stop => Number(stop.dataset.returnPct) === 0);
  assert.equal(boundary.length, 2);
  assert.equal(boundary[0].getAttribute('offset'), boundary[1].getAttribute('offset'));
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 2 天');
  assert.deepEqual(colors(), before);
  assert.notEqual(colorStop().getAttribute('offset'), beforeOffset);
  assert.equal(colorStop().getAttribute('stop-color'), beforeStopColor);
  assert.deepEqual(ui.errors, []);
});

test('subchart readouts track visible candles and pinned cursors while display toggles, hiding and zoom preserve calculations', async t => {
  const ui = setup(t, undefined, undefined, currentBarDefaults()), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  const reads = ui.requests.length;
  $('.sub-indicator-button[data-sub-mode="rsi"]').click();
  await waitFor(() => $('[data-sub-series="rsi24"]'));
  assert.equal($('.sub-indicator-legend').dataset.readingIndex, '79');
  assert.match($('.sub-legend-values').textContent, /RSI6.*RSI12.*RSI24/);
  assert.match($('.sub-legend-states').textContent, /RSI6：超买区/);
  assert.equal(window.document.querySelectorAll('[data-sub-reference]').length, 3);
  let calculations = 0;
  const calculate = window.KlineIndicators.calculate;
  window.KlineIndicators.calculate = (...args) => { calculations++; return calculate(...args); };
  $('[data-bar-index="73"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.equal($('.sub-indicator-legend').dataset.readingIndex, '73');
  assert.match($('.sub-legend-date').textContent, new RegExp(dates[9] + ' 10:30'));
  $('.sub-reference-toggle').focus(); $('.sub-reference-toggle').click();
  await waitFor(() => window.document.querySelectorAll('[data-sub-reference]').length === 0);
  assert.equal(window.document.activeElement, $('.sub-reference-toggle'));
  assert.equal($('.sub-reference-enabled').checked, false);
  assert.equal($('.chart-date-cursor').dataset.cursorTime, '10:30');
  $('.sub-state-toggle').click();
  await waitFor(() => $('.sub-legend-states').hidden);
  assert.ok(!$('.tooltip').textContent.includes('副图状态：'));
  assert.equal($('.sub-state-enabled').checked, false);
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  assert.equal($('.sub-indicator-legend').dataset.readingIndex, '74');
  assert.match($('.sub-information-groups').textContent, /RSI6.*RSI12.*RSI24/);
  $('.tooltip-close').click(); assert.equal($('.sub-indicator-legend').dataset.readingIndex, '79');
  window.document.querySelectorAll('.slot-toggle')[7].click();
  await waitFor(() => $('.sub-indicator-legend').dataset.readingIndex === '78');
  $('.hide-all').click(); await waitFor(() => $('.sub-legend-date').textContent === '无可见K线');
  assert.equal($('.sub-legend-values').querySelectorAll('[data-sub-reading]').length, 0);
  assert.equal(calculations, 0);
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(ui.errors, []);
});

test('legacy v2 oscillator settings migrate unchanged and common combinations edit only drafts before explicit application', async t => {
  const old = { ...indicators.defaults(), version: 2, overlays: ['sma'], subIndicator: 'rsi' };
  old.dailyParameters.rsi = { period: 14 }; old.dailyParameters.wr = { period: 11 };
  old.periodOverrides = { '30': { rsi: { period: 23 }, wr: { period: 29 } } };
  delete old.subDisplay;
  const snapshot = JSON.stringify(old);
  const ui = setup(t, allTimeframesFixture, null, { 'kline30.chart-indicators.v2': snapshot, 'kline30.chart-indicators.v3': '{broken' });
  const { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-sub-series="rsi23"]'));
  const settings = () => JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  assert.equal(settings().version, 4);
  assert.deepEqual(settings().dailyParameters.rsi.periods, [14]);
  assert.deepEqual(settings().subPanes[6].periodOverrides['30'].rsi.periods, [23]);
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v2'), snapshot);
  $('.sub-parameter-edit').click(); assert.equal($('#tool-tab-sub-indicators').getAttribute('aria-selected'), 'true');
  $('.indicator-periods').value = '8,16'; $('.indicator-periods').dispatchEvent(new window.Event('input', { bubbles: true }));
  const rsi = () => $('[data-parameter-group="rsi"]');
  rsi().value = '7,21'; rsi().dispatchEvent(new window.Event('input', { bubbles: true }));
  const before = window.localStorage.getItem('kline30.chart-indicators.v3');
  $('[data-parameter-preset="rsi"]').click();
  assert.equal(rsi().value, '48,96,192'); assert.equal($('.indicator-periods').value, '8,16');
  assert.equal(window.document.activeElement, rsi());
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), before);
  rsi().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), before);
  $('.sub-parameter-edit').click(); assert.equal(rsi().value, '48,96,192');
  rsi().dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await waitFor(() => $('[data-sub-series="rsi48"]'));
  assert.deepEqual(settings().subPanes[6].periodOverrides['30'].rsi.periods, [48, 96, 192]);
  assert.equal(settings().periodOverrides['30'].ma, undefined);
  assert.equal($('.indicator-periods').value, '8,16');
  $('.main-parameter-editor .indicator-apply').click();
  assert.deepEqual(settings().periodOverrides['30'].ma.periods, [8, 16]);
  assert.deepEqual(settings().dailyParameters.rsi.periods, [14]);
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-period-button[aria-pressed="true"]')?.dataset.period === 'day');
  assert.equal(rsi().value, '14');
  $('[data-parameter-preset="rsi"]').click(); assert.equal(rsi().value, '6,12,24');
  assert.deepEqual(settings().dailyParameters.rsi.periods, [14]);
  assert.deepEqual(ui.errors, []);
});

test('subchart axes include offscreen volume averages, fit positive OBV and keep unbounded KDJ lines inside the panel', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? jsonResponse({ ...stocks[0],
    bars: dates.flatMap((date, day) => times.map((time, i) => [date, time, 10 + day + i, 11 + day + i, 9 + day + i, 10.5 + day + i, day === 9 ? 10 : 10000])), meta: {} }) : undefined,
    undefined, currentBarDefaults());
  const { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  $('.range-preset[data-days="1"]').click(); await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  const top = () => Number($('[data-sub-indicator]').getAttribute('y')) + 9;
  const bottom = Number($('[data-volume-bar-index="79"]').getAttribute('y')) + Number($('[data-volume-bar-index="79"]').getAttribute('height'));
  const inside = path => {
    const values = [...path.getAttribute('d').matchAll(/[ML][-\d.]+,([-\d.]+)/g)].map(match => Number(match[1]));
    assert.ok(values.length); assert.ok(values.every(value => value >= top() - .02 && value <= bottom + .02));
  };
  inside($('[data-sub-series="volumeMa20"]'));
  $('.sub-indicator-button[data-sub-mode="obv"]').click(); await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'obv');
  inside($('[data-sub-series="obv"]')); inside($('[data-sub-series="obvMa"]'));
  assert.equal($('[data-sub-reference="0"]'), null);
  $('.sub-indicator-button[data-sub-mode="kdj"]').click(); await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'kdj');
  inside($('[data-sub-series="j"]'));
  for (const path of window.document.querySelectorAll('[data-sub-series]')) assert.ok(!/NaN|Infinity/.test(path.getAttribute('d')));
  assert.deepEqual(ui.errors, []);
});

test('subchart display choices and multi-period parameters survive research schemes and page reload', async t => {
  const ui = setup(t, allTimeframesFixture, null, currentBarDefaults()), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  $('.sub-indicator-button[data-sub-mode="wr"]').click();
  $('[data-parameter-group="wr"]').value = '3,7,14'; $('.indicator-apply').click();
  $('.sub-reference-toggle').click(); $('.sub-state-toggle').click();
  await waitFor(() => $('[data-sub-series="wr14"]') && $('.sub-state-toggle').getAttribute('aria-pressed') === 'false');
  $('.scheme-name').value = '副图升级'; $('.scheme-save').click();
  $('.sub-reference-toggle').click(); $('.sub-state-toggle').click(); $('.sub-indicator-button[data-sub-mode="macd"]').click();
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复') && $('[data-sub-series="wr14"]'));
  assert.equal($('.sub-reference-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal($('.sub-state-enabled').checked, false);
  assert.equal(window.document.querySelectorAll('[data-sub-reference]').length, 0);
  const restored = setup(t, allTimeframesFixture, null, savedPreferences(ui));
  await waitFor(() => restored.$('#app').getAttribute('aria-busy') === 'false' && restored.$('[data-sub-series="wr14"]'));
  assert.equal(restored.$('[data-parameter-group="wr"]').value, '3,7,14');
  assert.equal(restored.$('.sub-reference-enabled').checked, false);
  assert.equal(restored.$('.sub-state-toggle').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('chart overlays and every sub-indicator switch without refetching prices and survive scheme restoration', async t => {
  const ui = setup(t, undefined, undefined, currentBarDefaults()), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]'));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  const choose = (kind, key) => $(`.${kind}-indicator-button[data-${kind}-mode="${key}"]`).click();
  for (const [key, count] of [['sma', 4], ['ema', 4], ['wma', 4], ['gmma', 12], ['regression', 2], ['boll', 3], ['none', 0]]) {
    choose('main', key);
    await waitFor(() => window.document.querySelectorAll('[data-main-indicator]').length === count);
    assert.equal($('.main-indicator-button[aria-pressed="true"]').dataset.mainMode, key);
  }
  for (const key of ['sma', 'ema', 'gmma', 'regression', 'boll']) {
    const input = $(`.chart-overlay[data-overlay="${key}"]`);
    input.checked = true; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  await waitFor(() => window.document.querySelectorAll('[data-main-indicator]').length === 25);
  assert.equal($('.main-indicator-custom').hidden, false);
  assert.equal(window.document.querySelectorAll('[data-main-indicator^="gmma"]').length, 12);
  assert.match($('[data-main-indicator="sma60"]').getAttribute('d'), /^M/);
  const longAverage = $('[data-main-indicator="sma60"]');
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  assert.equal($('[data-main-indicator="sma60"]'), longAverage);
  assert.match(longAverage.getAttribute('d'), /^M/); // Uses the earlier 59 bars beyond the one-day viewport.
  for (const [key, lines] of [['macd', 2], ['kdj', 3], ['rsi', 3], ['cci', 1], ['wr', 2], ['obv', 2], ['atr', 1], ['bias', 3], ['volume', 3]]) {
    choose('sub', key);
    await waitFor(() => $('[data-sub-indicator]')?.dataset.subIndicator === key);
    assert.equal(window.document.querySelectorAll('[data-sub-series]').length, lines);
    assert.equal(window.document.querySelectorAll('[data-volume-bar-index]').length, key === 'volume' ? 8 : 0);
    assert.equal(window.document.querySelectorAll('[data-sub-empty]').length, 0);
    for (const line of window.document.querySelectorAll('[data-sub-series]')) assert.ok(!/NaN|Infinity/.test(line.getAttribute('d')));
    if (key === 'macd') assert.equal(window.document.querySelectorAll('[data-sub-histogram-index]').length, 8);
    else assert.equal(window.document.querySelectorAll('[data-sub-histogram-index]').length, 0);
  }
  choose('sub', 'macd'); $('.candle-color-button[data-color-mode="firstLow"]').click();
  await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'macd');
  $('.scheme-name').value = '指标与配色'; $('.scheme-save').click();
  choose('sub', 'volume'); $('.candle-color-button[data-color-mode="previousClose"]').click();
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('[data-sub-indicator]').dataset.subIndicator === 'macd');
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'firstLow');
  assert.equal(window.document.querySelectorAll('.chart-overlay:checked').length, 5);
  assert.equal(window.document.querySelectorAll('[data-main-indicator]').length, 25);
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads + 1); // Scheme restores fresh prices.
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙' && $('[data-sub-indicator]').dataset.subIndicator === 'macd');
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'firstLow');
  assert.equal(window.document.querySelectorAll('[data-main-indicator]').length, 25);
  $('.indicator-periods').value = '0,5'; $('.indicator-apply').click();
  assert.match($('.indicator-status').textContent, /周期/);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).dailyParameters.ma.periods, [5, 10, 20, 60]);
  $('.indicator-periods').value = '3，6'; $('.indicator-regression-period').value = '6'; $('.indicator-apply').click();
  await waitFor(() => $('[data-main-indicator="sma3"]'));
  assert.equal($('[data-main-indicator="sma60"]'), null);
  assert.equal(window.document.querySelectorAll('[data-main-indicator]').length, 21);
  assert.deepEqual(ui.errors, []);
});

test('indicator buttons handle keyboard focus without moving the stock or cursor and preserve parameter drafts', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  const main = $('.main-indicator-button[data-main-mode="none"]');
  main.focus();
  const next = new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
  main.dispatchEvent(next);
  assert.equal(next.defaultPrevented, true);
  assert.equal(window.document.activeElement.dataset.mainMode, 'sma');
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  assert.equal(window.document.querySelectorAll('.indicator-options[aria-label="主图指标"] button[tabindex="0"]').length, 1);
  assert.equal($('.indicator-advanced').open, false);
  $('.indicator-advanced').open = true;
  $('.indicator-periods').value = '3,6'; $('.indicator-periods').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.main-indicator-button[data-main-mode="wma"]').click();
  const volume = $('.sub-indicator-button[data-sub-mode="volume"]');
  volume.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  assert.equal(window.document.activeElement.dataset.subMode, 'amount');
  assert.equal($('.stock-name h2').textContent, '股票甲');
  assert.equal($('.indicator-periods').value, '3,6');
  assert.equal($('.indicator-regression-period'), null);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).dailyParameters.ma.periods, [5, 10, 20, 60]);
  $('.indicator-apply').click(); await waitFor(() => $('[data-main-indicator="wma3"]'));
  assert.equal(window.document.querySelectorAll('[data-main-indicator]').length, 2);
  $('.indicator-reset').click();
  await waitFor(() => $('.indicator-legend').hidden && $('[data-sub-indicator]').dataset.subIndicator === 'amount');
  assert.equal($('.main-indicator-button[aria-pressed="true"]').dataset.mainMode, 'none');
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'previousClose');
  assert.equal($('.indicator-periods'), null);
  assert.equal($('.sub-parameter-editor .parameter-empty').hidden, true);
  assert.ok($('[data-parameter-group="amount"]'));
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('categorized selectors apply every added indicator, synchronize shortcuts and keep pinned cursors and price caches', async t => {
  const ui = setup(t, undefined, undefined, currentBarDefaults()), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  const choose = (kind, value) => {
    const select = $(`.${kind}-indicator-select`);
    select.value = value; select.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  assert.equal(window.document.querySelectorAll('.main-indicator-select optgroup').length, 4);
  assert.equal(window.document.querySelectorAll('.sub-indicator-select optgroup').length, 5);
  assert.ok(window.document.querySelector('.sub-indicator-select optgroup[label="当前列表统计"]'));
  assert.equal(window.document.querySelectorAll('.sub-indicator-select option').length, Object.keys(indicators.subNames).length);
  $('[data-bar-index="79"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 100, clientY: 100 }));
  for (const [kind, count] of [['bbi', 1], ['hma', 4], ['dema', 4], ['tema', 4], ['donchian', 3]]) {
    choose('main', kind);
    await waitFor(() => window.document.querySelectorAll('[data-main-indicator]').length === count);
    assert.equal($('.main-indicator-select').value, kind);
    assert.ok($('.main-indicator-description').textContent.length > 5);
    for (const path of window.document.querySelectorAll('[data-main-indicator]')) assert.ok(!/NaN|Infinity/.test(path.getAttribute('d')));
    assert.equal($('.tooltip').style.display, 'block');
    assert.equal($('.tooltip-close').hidden, false);
  }
  for (const [kind, count] of [['dmi', 4], ['roc', 2], ['mtm', 2], ['trix', 2], ['mfi', 1], ['cmf', 1], ['psy', 2]]) {
    choose('sub', kind);
    await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === kind);
    assert.equal(window.document.querySelectorAll('[data-sub-series]').length, count);
    assert.equal($('.sub-indicator-select').value, kind);
    assert.ok($('.sub-indicator-description').textContent.length > 5);
    assert.equal($('.sub-indicator-legend').hidden, false);
    for (const path of window.document.querySelectorAll('[data-sub-series]')) assert.match(path.getAttribute('d'), /^M/);
  }
  const chosen = JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  assert.equal(chosen.subIndicator, 'psy'); assert.deepEqual(chosen.overlays, ['donchian']);
  $('.main-indicator-button[data-main-mode="sma"]').click();
  $('.sub-indicator-button[data-sub-mode="volume"]').click();
  await waitFor(() => $('[data-sub-indicator]')?.dataset.subIndicator === 'volume');
  assert.equal($('.main-indicator-select').value, 'sma');
  assert.equal($('.sub-indicator-select').value, 'volume');
  assert.equal($('.sub-indicator-legend').hidden, false);
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('new indicator combinations restore with schemes, shared parameters and empty warm-up notices', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  for (const kind of ['bbi', 'hma', 'donchian']) {
    const input = $(`.chart-overlay[data-overlay="${kind}"]`);
    input.checked = true; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  assert.equal($('.main-indicator-select').value, 'custom');
  assert.match($('.main-indicator-custom').textContent, /BBI \+ HMA \+ 唐奇安通道/);
  $('.sub-indicator-select').value = 'dmi';
  $('.sub-indicator-select').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.indicator-periods').value = '3,6'; $('.indicator-apply').click();
  await waitFor(() => $('[data-main-indicator="hma3"]'));
  assert.ok($('[data-main-indicator="hma3"]')); assert.equal($('[data-main-indicator="hma60"]'), null);
  $('.scheme-name').value = '新增指标组合'; $('.scheme-save').click();
  $('.indicator-reset').click(); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('[data-main-indicator="hma3"]'));
  assert.equal($('.main-indicator-select').value, 'custom');
  assert.equal($('.sub-indicator-select').value, 'dmi');
  assert.equal($('.indicator-periods').value, '3,6');
  assert.ok($('[data-main-indicator="hma3"]'));
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  assert.equal($('[data-sub-indicator]').dataset.subIndicator, 'dmi');
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  $('.first-window').click();
  await waitFor(() => $('[data-sub-empty="dmi"]'));
  assert.match($('[data-sub-empty="dmi"]').textContent, /样本不足/);
  assert.deepEqual(ui.errors, []);
});

test('price backgrounds retain offscreen history across hiding and zooming and persist independent display choices', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-record-type="high"]'));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  assert.equal($('.record-legend').hidden, false);
  assert.equal(window.document.querySelectorAll('.chart-svg [data-record-type="high"]').length, 77);
  const day = dates.at(-1), key = `[data-record-at="${day} 11:00"][data-record-type="high"]`;
  const band = $(key), opacity = band.getAttribute('fill-opacity');
  assert.equal(band.dataset.recordPeriod, '74');
  const hover = () => $(`[data-date="${day}"][data-time="11:00"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
  hover(); assert.match($('.tooltip').textContent, /74根新高.*仅验证已加载/);
  $('.slot-toggle').click(); $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  assert.equal($(key), band);
  assert.equal(band.getAttribute('fill-opacity'), opacity);
  assert.equal($(`[data-record-label="high"][data-record-label-at="${day} 11:00"]`).textContent, '74');
  $('.sub-indicator-button[data-sub-mode="macd"]').click();
  await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'macd');
  assert.equal($(key), band);
  const change = input => { input.checked = !input.checked; input.dispatchEvent(new window.Event('change', { bubbles: true })); };
  const volumeMin = $('.record-range[data-record-range-type="volumeHigh"][data-record-range-bound="min"]');
  volumeMin.value = '5'; volumeMin.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal($(key), band, 'volume window changes must not alter price windows');
  change($('.record-type[data-record-type="high"]'));
  await waitFor(() => !$(key)); hover(); assert.doesNotMatch($('.tooltip').textContent, /价格信号/);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).records.types, ['low', 'volumeLow', 'volumeHigh']);
  change($('.record-enabled'));
  await waitFor(() => $('.record-legend').hidden);
  $('.indicator-reset').click();
  await waitFor(() => $(key) && !$('.record-legend').hidden);
  assert.equal($('.record-enabled').checked, true);
  assert.equal(window.document.querySelectorAll('.record-type:checked').length, 4);
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('actual price ranges persist in schemes and reload while high, low and daily volume use separate windows', async t => {
  const recordDates = Array.from({ length: 39 }, (_, i) => new Date(Date.UTC(Number(year), 0, 5 + i)).toISOString().slice(0, 10));
  const fixture = ({ route }) => {
    if (route !== '/api/stocks/000001') return;
    return jsonResponse({ ...stocks[0], bars: recordDates.map((date, i) => [date, '15:00', 100, i ? 100 + i : 150, i ? 50 - i : 1, 100, 1000 - i]),
      meta: { period: 'day', source: '测试行情', adjustment: '不复权', dataEnd: recordDates.at(-1) } });
  };
  const storage = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day', adjustment: 'none', view: 'chart' }) };
  const ui = setup(t, fixture, undefined, storage), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-record-type="high"]'));
  const range = (type, bound, value) => {
    const input = $(`.record-range[data-record-range-type="${type}"][data-record-range-bound="${bound}"]`);
    input.value = value; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  range('low', 'min', 5); range('low', 'max', 20);
  range('volumeLow', 'min', 5); range('volumeLow', 'max', 20);
  range('volumeHigh', 'min', 7); range('volumeHigh', 'max', 30);
  $('.range-preset[data-days="5"]').click();
  const day = recordDates.at(-1), band = type => $(`[data-record-type="${type}"][data-record-day="${day}"]`);
  const label = type => $(`[data-record-label="${type}"][data-record-label-day="${day}"]`);
  await waitFor(() => label('high')?.textContent === '37' && label('low')?.textContent === '20');
  assert.equal(label('high').getAttribute('aria-label'), '37日新高');
  assert.equal(label('low').textContent, '20');
  assert.equal(label('low').getAttribute('aria-label'), '20日新低');
  assert.equal(band('high').getAttribute('fill-opacity'), String(indicators.recordOpacity(37)));
  assert.equal(band('low').getAttribute('fill-opacity'), '0.1');
  assert.equal(label('volumeLow').textContent, '20');
  assert.equal(label('volumeLow').getAttribute('aria-label'), '20日地量');
  assert.equal($('.record-period'), null);
  assert.match($('.record-legend').textContent, /地量 5—20日/);
  for (const type of ['high', 'low', 'volumeLow']) {
    assert.equal(Number(label(type).getAttribute('y')), Number(band(type).getAttribute('y')) + (type === 'high' ? Number(band(type).getAttribute('height')) - 2 : Math.min(13, Number(band(type).getAttribute('height')) - 2)));
    assert.equal(label(type).parentNode.compareDocumentPosition(band(type).parentNode) & window.Node.DOCUMENT_POSITION_PRECEDING, window.Node.DOCUMENT_POSITION_PRECEDING);
  }
  $('[data-bar-index="38"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.tooltip').textContent, /37日新高.*20日新低/);
  const input = $('.record-range[data-record-range-type="high"][data-record-range-bound="min"]');
  for (const invalid of ['', '0', '3.5', '2401']) {
    input.value = invalid; input.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.match($('.record-range-status').textContent, /1—2400/);
    input.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(label('high').textContent, '37');
    assert.equal(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).records.priceRanges.high.min, 3);
  }
  range('high', 'min', 3); range('high', 'max', 30);
  await waitFor(() => label('high').textContent === '30');
  range('high', 'min', 31);
  assert.match($('.record-range-status').textContent, /最小周期不得大于最大周期/);
  range('high', 'min', 3);
  $('.scheme-name').value = '实际新高新低范围'; $('.scheme-save').click();
  $('.indicator-reset').click(); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && label('high')?.textContent === '30');
  assert.equal(label('low').textContent, '20');
  assert.equal(label('volumeLow').textContent, '20');
  const saved = savedPreferences(ui), reopened = setup(t, fixture, undefined, saved);
  await waitFor(() => reopened.$(`[data-record-label="high"][data-record-label-day="${day}"]`)?.textContent === '30');
  assert.equal(reopened.$('.record-range[data-record-range-type="low"][data-record-range-bound="min"]').value, '5');
  assert.equal(reopened.$('.record-range[data-record-range-type="volumeLow"][data-record-range-bound="max"]').value, '20');
  assert.equal(reopened.$('.record-range[data-record-range-type="volumeHigh"][data-record-range-bound="min"]').value, '7');
  range('high', 'min', 31);
  range('high', 'max', 40);
  await waitFor(() => label('high')?.textContent === '37');
  range('high', 'min', 38);
  await waitFor(() => !band('high'));
  assert.equal(label('low').textContent, '20');
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
});

test('price background units and counts follow all eight chart periods and do not reuse daily volume signals', async t => {
  const ui = setup(t, allTimeframesFixture), { $, window } = ui;
  window.Element.prototype.getBoundingClientRect = () => ({ width: 1440, height: 440, left: 0, top: 0, right: 1440, bottom: 440 });
  await waitFor(() => $('.stock-view'));
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month']) {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === period && $('#app').getAttribute('aria-busy') === 'false' && $('.chart-svg [data-record-type="high"]'));
    $('.range-preset[data-days="1"]').click();
    await waitFor(() => $('[data-record-label="high"]'));
    const unit = indicators.recordUnit(period);
    assert.equal($('.record-price-unit').textContent, unit === '日' ? '交易日' : unit);
    assert.match($('[data-record-label="high"]').getAttribute('aria-label'), new RegExp(unit + '新高$'));
    assert.equal($('.chart-svg [data-record-type="volumeHigh"]'), null);
    assert.equal($('.chart-svg [data-record-type="low"]'), null);
  }
  assert.deepEqual(ui.errors, []);
});

test('legacy volume periods migrate to independent ranges and empty periods keep volume types disabled', async t => {
  for (const periods of [[5, 20, 60], []]) {
    const legacy = indicators.defaults(); delete legacy.records.volumeRanges;
    legacy.records.periods = periods;
    const ui = setup(t, undefined, null, { 'kline30.chart-indicators.v3': JSON.stringify(legacy) });
    const { $, window } = ui;
    await waitFor(() => $('.chart-svg'));
    assert.equal($('.record-enabled').checked, true);
    assert.equal($('.record-type[data-record-type="high"]').checked, true);
    for (const type of ['volumeHigh', 'volumeLow']) {
      assert.equal($(`.record-range[data-record-range-type="${type}"][data-record-range-bound="min"]`).value, periods.length ? '5' : '3');
      assert.equal($(`.record-range[data-record-range-type="${type}"][data-record-range-bound="max"]`).value, periods.length ? '60' : '480');
      assert.equal($(`.record-type[data-record-type="${type}"]`).checked, Boolean(periods.length));
    }
    $('.scheme-name').value = '旧量能周期'; $('.scheme-save').click();
    $('.indicator-reset').click(); $('.scheme-restore').click();
    await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复'));
    assert.equal($('.record-type[data-record-type="volumeHigh"]').checked, Boolean(periods.length));
    const saved = JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
    assert.equal(saved.records.volumeRanges.volumeHigh.max, periods.length ? 60 : 480);
    assert.deepEqual(ui.errors, []);
  }
});

test('daily volume ranges show exact days on all eight chart periods and preserve history across display changes', async t => {
  const recordDates = Array.from({ length: 39 }, (_, i) => new Date(Date.UTC(Number(year), 0, 5 + i)).toISOString().slice(0, 10));
  const daily = recordDates.map((date, i) => [date, '15:00', 10, 11, 9, 10, i === 0 ? 200 : i === 38 ? 199 : 50 + i]);
  const fixture = req => {
    if (req.route !== '/api/stocks/000001') return;
    const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
    const long = ['day', 'week', 'month'].includes(period);
    const slots = long ? ['15:00'] : [570, 780].flatMap(start => Array.from({ length: 120 / Number(period) }, (_, i) => {
      const end = start + (i + 1) * Number(period);
      return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
    }));
    const bars = long ? (period === 'day' ? daily : [daily[20], [...daily.at(-1).slice(0, 6), 10000]])
      : daily.flatMap(row => slots.map(time => [row[0], time, ...row.slice(2, 6), row[6] / slots.length]));
    return jsonResponse({ ...stocks[0], bars, ...(long ? { dailyBars: daily } : {}), meta: { period } });
  };
  const ui = setup(t, fixture, null), { $, window } = ui;
  const day = recordDates.at(-1), band = () => $(`.chart-svg [data-record-type="volumeHigh"][data-record-day="${day}"]`);
  const label = () => $(`[data-record-label="volumeHigh"][data-record-label-day="${day}"]`);
  await waitFor(() => band());
  for (const period of ['30', '5', '15', '60', '120', 'day', 'week', 'month']) {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-period-button[aria-pressed="true"]').dataset.period === period);
    $('.range-preset[data-days="1"]').click();
    await waitFor(() => label());
    assert.equal(label().textContent, '37');
    assert.equal(label().getAttribute('aria-label'), '37日天量');
    assert.equal(band().dataset.recordPanel, 'sub');
    assert.equal(band().getAttribute('fill-opacity'), String(indicators.recordOpacity(37)));
    assert.equal(Number(label().getAttribute('y')), Number(band().getAttribute('y')) + Math.min(13, Number(band().getAttribute('height')) - 2));
    $(`[data-date="${day}"][data-time="15:00"]`).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    assert.match($('.tooltip').textContent, /37日天量/);
  }
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  const range = (bound, value, event = 'change') => {
    const input = $(`.record-range[data-record-range-type="volumeHigh"][data-record-range-bound="${bound}"]`);
    input.value = value; input.dispatchEvent(new window.Event(event, { bubbles: true }));
  };
  for (const invalid of ['', '0', '3.5', '2401']) {
    range('min', invalid, 'input'); assert.match($('.record-range-status').textContent, /天量、地量范围.*1—2400/);
    range('min', invalid); assert.equal(label().textContent, '37');
  }
  range('min', 3); range('max', 30);
  await waitFor(() => label()?.textContent === '30');
  range('min', 31); assert.match($('.record-range-status').textContent, /最小周期不得大于最大周期/);
  assert.equal(label().textContent, '30');
  range('max', 40); await waitFor(() => label()?.textContent === '37');
  range('min', 38); await waitFor(() => !band());
  range('min', 3); range('max', 240);
  $('.sub-indicator-button[data-sub-mode="macd"]').click();
  await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'macd');
  assert.equal(label().textContent, '37');
  const toggle = $('.record-type[data-record-type="volumeHigh"]');
  toggle.checked = false; toggle.dispatchEvent(new window.Event('change', { bubbles: true })); await waitFor(() => !band());
  toggle.checked = true; toggle.dispatchEvent(new window.Event('change', { bubbles: true })); await waitFor(() => label()?.textContent === '37');
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('limited daily volume history appears in tooltips and minute visibility never changes the day record', async t => {
  const fixture = req => {
    if (req.route !== '/api/stocks/000001') return;
    return jsonResponse({ ...stocks[0], bars: dates.flatMap((date, day) => times.map(time => [date, time, 10, 11, 9, 10, 100 + day])), meta: { period: '30' } });
  };
  const ui = setup(t, fixture, null), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-record-type="volumeHigh"]'));
  $('.range-preset[data-days="1"]').click();
  const key = `[data-record-type="volumeHigh"][data-record-day="${dates.at(-1)}"]`, band = $(key);
  assert.equal(band.dataset.recordPeriod, '9');
  $(`[data-date="${dates.at(-1)}"][data-time="15:00"]`).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.tooltip').textContent, /9日天量（仅验证已加载的连续有效历史）/);
  $('.slot-toggle').click();
  assert.equal($(key), band); assert.equal(band.dataset.recordPeriod, '9');
  assert.equal($(`[data-record-label="volumeHigh"][data-record-label-day="${dates.at(-1)}"]`).textContent, '9');
  assert.deepEqual(ui.errors, []);
});

test('price backgrounds scale from twenty pixels to eighty percent and volume from ten to fifty percent with stable anchors', async t => {
  const recordDates = Array.from({ length: 39 }, (_, i) => new Date(Date.UTC(Number(year), 0, 5 + i)).toISOString().slice(0, 10));
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? jsonResponse({ ...stocks[0],
    bars: recordDates.map((date, i) => [date, '15:00', 100, i ? 100 + i : 150, i ? 50 - i : 1, 100, 1000 - i]),
    meta: { period: 'day' } }) : undefined, null, {
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day', adjustment: 'none', view: 'chart' })
  });
  const { $, window } = ui, day = recordDates.at(-1), band = type => $(`.chart-svg [data-record-type="${type}"][data-record-day="${day}"]`);
  await waitFor(() => band('high') && band('low') && band('volumeLow'));
  $('.range-preset[data-days="1"]').click();
  const grid = [...window.document.querySelectorAll('.chart-svg > line.grid-line')];
  const priceTop = Number(grid[4].getAttribute('y1')), priceBottom = Number(grid[0].getAttribute('y1'));
  const volTop = priceBottom + 42, volBottom = Number($('.chart-svg').getAttribute('viewBox').split(' ')[3]) - 30;
  const range = (type, bound, value) => {
    const input = $(`.record-range[data-record-range-type="${type}"][data-record-range-bound="${bound}"]`);
    input.value = value; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  for (const type of ['high', 'low', 'volumeLow']) {
    const paneTop = type === 'volumeLow' ? volTop : priceTop, paneBottom = type === 'volumeLow' ? volBottom : priceBottom;
    const paneHeight = paneBottom - paneTop, n = Number(band(type).dataset.recordPeriod);
    const minimumHeight = type === 'volumeLow' ? paneHeight * .1 : 20;
    const maximumRatio = type === 'volumeLow' ? .5 : .8;
    const height = () => Number(band(type).getAttribute('height'));
    assert.ok(Math.abs(height() - (minimumHeight + (paneHeight * maximumRatio - minimumHeight) * (n - 3) / 477)) < 1e-10);
    const opacity = band(type).getAttribute('fill-opacity');
    range(type, 'min', n);
    await waitFor(() => Math.abs(height() - minimumHeight) < 1e-10);
    range(type, 'max', n);
    await waitFor(() => Math.abs(height() / paneHeight - maximumRatio) < 1e-10);
    assert.equal(band(type).getAttribute('fill-opacity'), opacity);
    assert.equal(Number(band(type).getAttribute('y')) + (type === 'high' ? height() : 0), type === 'high' ? paneBottom : paneTop);
    assert.equal(band(type).dataset.recordPeriod, String(n));
  }
  $('.scheme-name').value = '周期背景高度'; $('.scheme-save').click();
  $('.indicator-reset').click(); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && Math.abs(Number(band('high').getAttribute('height')) / (priceBottom - priceTop) - .8) < 1e-10);
  assert.equal(Number(band('volumeLow').getAttribute('y')), volTop);
  $('.sub-indicator-button[data-sub-mode="macd"]').click();
  await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'macd');
  assert.equal(Number(band('volumeLow').getAttribute('y')), volTop);
  assert.deepEqual(ui.errors, []);
});

test('today open colors cover every chart period, missing data, hidden first candles and restored preferences', async t => {
  const daily = dates.slice(0, 3).map((date, i) => [date, '15:00', 10 + i * 10, 14 + i * 10, 8 + i * 10, i ? 9 + i * 10 : 11, 100]);
  const fixture = req => {
    if (req.route !== '/api/stocks/000001') return;
    const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
    const long = ['day', 'week', 'month'].includes(period);
    const slots = long ? ['15:00'] : [570, 780].flatMap(start => Array.from({ length: 120 / Number(period) }, (_, i) => {
      const end = start + (i + 1) * Number(period);
      return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
    }));
    const bars = long ? period === 'day' ? daily : [daily[0], [dates[2], '15:00', 50, 55, 8, 29, 1000]]
      : daily.flatMap((row, day) => slots.filter((time, i) => day !== 1 || i !== 0)
        .map(time => [row[0], time, row[2] + (time === slots[0] ? 0 : 2), ...row.slice(3)]));
    return jsonResponse({ ...stocks[0], bars, ...(long ? { dailyBars: daily.slice(0, 2) } : {}), meta: { period } });
  };
  const ui = setup(t, fixture, null), { $, window } = ui;
  await waitFor(() => $('[data-candle-body-index="0"]'));
  for (const input of window.document.querySelectorAll('.record-range')) {
    assert.equal(input.max, '2400');
    if (input.dataset.recordRangeBound === 'max') assert.equal(input.value, '480');
  }
  $('.candle-color-button[data-color-mode="todayOpen"]').click();
  await waitFor(() => $('[data-candle-body-index="0"]').dataset.colorReferenceKind === 'todayOpen');
  assert.match($('.candle-color-rule').textContent, /全部与今日开盘价比较/);
  for (const period of ['30', '5', '15', '60', '120', 'day', 'week', 'month']) {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-period-button[aria-pressed="true"]').dataset.period === period);
    const long = ['day', 'week', 'month'].includes(period);
    for (const hit of window.document.querySelectorAll('[data-bar-index]')) {
      const index = hit.dataset.barIndex, body = $(`[data-candle-body-index="${index}"]`);
      const expected = hit.dataset.date === dates[0] ? '10' : period === 'day' ? hit.dataset.date === dates[1] ? '20' : '30'
        : long ? '50' : hit.dataset.date === dates[1] ? '' : '30';
      assert.equal(body.dataset.colorReferenceValue, expected);
      assert.equal(body.dataset.colorReferenceKind, 'todayOpen');
      assert.equal(body.getAttribute('fill') === '#91a1b8', !expected);
    }
    const reference = $(`[data-today-open-reference-day="${dates[0]}"]`), firstHit = $(`[data-date="${dates[0]}"]`);
    assert.equal(reference.dataset.todayOpenReferenceValue, '10');
    assert.equal(reference.getAttribute('x1'), firstHit.getAttribute('x'));
    const openLabel = ({ week: '本周开盘', month: '本月开盘' })[period] || '今日开盘';
    assert.equal(reference.querySelector('title').textContent, openLabel + ' 10.00');
    if (!long) {
      const secondHit = [...window.document.querySelectorAll(`[data-date="${dates[0]}"]`)][1], index = secondHit.dataset.barIndex;
      const color = $(`[data-volume-bar-index="${index}"]`).getAttribute('fill');
      assert.ok(parseInt(color.slice(1, 3), 16) > parseInt(color.slice(3, 5), 16));
      assert.equal($(`[data-volume-bar-index="${index}"]`).dataset.volumeDirection, 'down');
      const missingHit = $(`[data-date="${dates[1]}"]`);
      assert.equal($(`[data-volume-bar-index="${missingHit.dataset.barIndex}"]`).getAttribute('fill'), '#91a1b8');
      $('.slot-toggle').click();
      assert.equal($(`[data-candle-body-index="${index}"]`).dataset.colorReferenceValue, '10');
      assert.equal(reference.dataset.todayOpenReferenceValue, '10');
      $('.slot-toggle').click();
    }
    firstHit.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
    assert.match($('.tooltip').textContent, new RegExp('配色基准：' + openLabel + ' 10.00'));
    assert.equal($('.candle-color-select').value, 'todayOpen');
  }
  $('.scheme-name').value = '今日开盘配色'; $('.scheme-save').click();
  $('.candle-color-select').value = 'previousClose'; $('.candle-color-select').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('.candle-color-select').value === 'todayOpen');
  const restored = setup(t, fixture, null, savedPreferences(ui));
  await waitFor(() => restored.$('[data-candle-body-index="0"]')?.dataset.colorReferenceKind === 'todayOpen');
  assert.equal(restored.$('.candle-color-select').value, 'todayOpen');
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});
