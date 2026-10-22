const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, stocks, dates, year, indicators, allTimeframesFixture, savedPreferences, tradingStorage, tradingEngine, tradingFixture } = require('./ui-fixture.cjs');

const openings = [11, 9, 11, 9, 10, 11, 11, 11];
const closes = [12, 8, 10, 12, 12, 11, 12, 12];
function fixture(req) {
  if (req.route !== '/api/stocks/000001') return allTimeframesFixture(req);
  const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
  if (['week', 'month', 'cycle'].includes(period)) return allTimeframesFixture(req);
  const slots = period === 'day' ? ['15:00'] : [570, 780].flatMap(start => Array.from({ length: 120 / Number(period) }, (_, i) => {
    const end = start + (i + 1) * Number(period); return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
  }));
  const bars = dates.slice(0, 8).flatMap((date, day) => slots.filter((_, i) => period === 'day' || day !== 6 || i !== 0).map((time, index) => {
    const first = time === slots[0], opening = first ? openings[day] : 10;
    const close = period === 'day' || first ? closes[day] : day === 0 ? 10 : day === 1 ? 12 : closes[day];
    const flat = day === 0 && !first;
    return [date, time, flat ? 10 : opening, flat ? 10 : 14, flat ? 10 : 7, close, 100, 1000];
  }));
  return jsonResponse({ ...stocks[0], meta: { period }, bars,
    previousCloses: Object.fromEntries(dates.slice(0, 8).map((date, i) => [date, { date: dates[i - 1] || `${Number(year) - 1}-12-31`,
      close: i === 7 ? null : 10, high: 14, low: 7, open: 10 }])) });
}
async function color(ui, mode = 'highOpenUp') {
  await combination(ui, [indicators.openingTrendModes[mode]]);
}
async function combination(ui, trends) {
  const select = ui.$('.candle-color-select');
  if (select.value !== 'openingTrend') { select.value = 'openingTrend'; select.dispatchEvent(new ui.window.Event('change', { bubbles: true })); }
  for (const trend of indicators.openingTrendOrder) {
    const button = ui.$(`button[data-opening-trend="${trend}"]`);
    if ((button.getAttribute('aria-pressed') === 'true') !== trends.includes(trend)) button.click();
  }
  await new Promise(resolve => ui.window.requestAnimationFrame(resolve));
  await waitFor(() => ui.$('[data-candle-body-index]')?.dataset.colorReferenceKind === 'openingTrend');
}
const visibleLegend = ui => [...ui.$('.opening-trend-legend').children].filter(item => !item.hidden).map(item => item.textContent);
const selectedTrends = ui => JSON.parse(ui.window.localStorage.getItem('kline30.chart-indicators.v3')).openingTrends;
function press(ui, node, key, shiftKey = false) {
  node.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), shiftKey, bubbles: true, cancelable: true }));
}
const rgb = color => [1, 3, 5].map(offset => parseInt(color.slice(offset, offset + 2), 16));

test('opening trend classifies each minute close, shares colors with wicks and turnover, and keeps missing openings gray', async t => {
  const ui = setup(t, fixture, null), { $, window } = ui;
  await waitFor(() => $('[data-candle-body-index]')); await color(ui);
  for (const period of ['30', '5', '15', '60', '120', 'day']) {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.stock-view').stockData.meta.period === period);
    const firstTime = $('.stock-view').stockData.bars[0].time;
    for (const hit of window.document.querySelectorAll('[data-bar-index]')) {
      const index = hit.dataset.barIndex, day = dates.indexOf(hit.dataset.date), first = hit.dataset.time === firstTime;
      const body = $(`[data-candle-body-index="${index}"]`), fill = body.getAttribute('fill');
      const expected = day === 7 || day === 6 && period !== 'day' ? 'missing' : day === 4 || day === 5 ? 'neutral'
        : day === 0 ? period === 'day' || first ? 'highUp' : 'highDown'
          : day === 1 ? period === 'day' || first ? 'lowDown' : 'lowUp' : day === 2 ? 'highDown' : day === 3 ? 'lowUp' : 'highUp';
      assert.equal(body.dataset.openingTrend, expected, period + ' ' + hit.dataset.date + ' ' + hit.dataset.time);
      assert.equal($(`[data-candle-wick-index="${index}"]`).getAttribute('stroke'), fill);
      const volume = $(`[data-volume-bar-index="${index}"]`);
      assert.equal(volume.getAttribute('fill') === 'none' ? volume.getAttribute('stroke') : volume.getAttribute('fill'), fill);
      assert.equal(body.dataset.openingTrendHighlighted, String(expected === 'highUp'));
      if (expected !== 'highUp') assert.equal(fill, '#91a1b8');
      else {
        const [r, g, b] = rgb(fill);
        assert.ok(expected === 'highUp' ? r > g && r > b : expected === 'lowDown' ? g > r && g > b
          : expected === 'highDown' ? r > g && g > b : b > g && g > r, `${expected} uses its legend color`);
      }
    }
    assert.ok(!$('.opening-trend-legend').hidden);
    assert.deepEqual([...$('.opening-trend-legend').children].filter(item => !item.hidden).map(item => item.textContent), ['高开高走']);
    const first = $(`[data-bar-index][data-date="${dates[0]}"]`);
    first.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
    assert.match($('.tooltip').textContent, /开盘较前收 \+10\.00%.*收盘较开盘 \+9\.09%.*高开高走/);
    if (period !== 'day') {
      $('.slot-toggle').click();
      assert.equal($('[data-candle-body-index="1"]').dataset.openingTrend, 'highDown', 'hiding the first bar preserves its opening');
      $('.slot-toggle').click();
      $(`[data-bar-index][data-date="${dates[6]}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
      assert.match($('.tooltip').textContent, /今日开盘缺失.*开盘走势缺失（灰色）/);
    }
    $('[data-chart-sub="amount"]').click(); await waitFor(() => $('[data-amount-bar-index]'));
    for (const amount of window.document.querySelectorAll('[data-amount-bar-index]')) {
      const fill = $(`[data-candle-body-index="${amount.dataset.amountBarIndex}"]`).getAttribute('fill');
      assert.equal(amount.getAttribute('fill') === 'none' ? amount.getAttribute('stroke') : amount.getAttribute('fill'), fill);
    }
    $('[data-chart-sub="volume"]').click();
  }
  assert.deepEqual(ui.errors, []);
});

test('all 16 combinations share category colors and depth with wicks and turnover, synchronize legends and keep empty mode gray', async t => {
  const ui = setup(t, fixture, null, { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day' }) }), { $, window } = ui;
  await waitFor(() => $('[data-candle-body-index]'));
  const requests = ui.requests.length;
  assert.equal($('.candle-color-select').options.length, indicators.colorModes.length);
  assert.equal($('.opening-trend-heading').textContent, '开盘走势 · 可多选');
  for (let mask = 0; mask < 16; mask++) {
    const trends = indicators.openingTrendOrder.filter((_, i) => mask & (1 << i));
    await combination(ui, trends);
    for (const body of window.document.querySelectorAll('[data-candle-body-index]')) {
      const fill = body.getAttribute('fill'), expected = body.dataset.openingTrend, matched = trends.includes(expected);
      assert.equal(body.dataset.openingTrendHighlighted, String(matched));
      assert.equal($(`[data-candle-wick-index="${body.dataset.candleBodyIndex}"]`).getAttribute('stroke'), fill);
      const volume = $(`[data-volume-bar-index="${body.dataset.candleBodyIndex}"]`);
      assert.equal(volume.getAttribute('fill') === 'none' ? volume.getAttribute('stroke') : volume.getAttribute('fill'), fill);
      if (!matched) assert.equal(fill, '#91a1b8');
      else {
        const [r, g, b] = rgb(fill);
        assert.ok(expected === 'highUp' ? r > g && r > b : expected === 'lowDown' ? g > r && g > b
          : expected === 'highDown' ? r > g && g > b : b > g && g > r);
      }
    }
    assert.deepEqual(visibleLegend(ui), trends.map(trend => indicators.openingTrendNames[trend]));
    for (const item of $('.opening-trend-legend').children) {
      assert.match(item.querySelector('i').style.background, /linear-gradient/);
      assert.match(item.title, /20%及以上最深/);
    }
    assert.match($('.flat-dot').parentElement.textContent, trends.length ? /未选中.*灰色/ : /全部灰色/);
    assert.equal($('.candle-color-select').value, 'openingTrend');
    assert.deepEqual(selectedTrends(ui), trends);
    for (const trend of indicators.openingTrendOrder) assert.equal($(`button[data-opening-trend="${trend}"]`).getAttribute('aria-pressed'), String(trends.includes(trend)));
  }
  assert.equal(ui.requests.length, requests);
  $('.chart-period-button[data-period="30"]').click();
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.stock-view').stockData.meta.period === '30');
  await color(ui, 'highOpenDown');
  const flat = $('[data-bar-index="1"]'), flatBody = $('[data-candle-body-index="1"]');
  assert.equal(flatBody.dataset.openingTrend, 'highDown');
  assert.notEqual(flatBody.getAttribute('fill'), '#91a1b8', 'a minute doji at prior close still follows the selected daily opening trend');
  flat.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
  assert.match($('.tooltip').textContent, /高开低走/);
  await color(ui, 'highOpenUp'); flat.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
  assert.match($('.tooltip').textContent, /高开低走（未选中，灰色）/);
  assert.deepEqual(ui.errors, []);
});

test('trend keys move only focus, Enter and Space toggle, and normal colors preserve the remembered combination', async t => {
  const ui = setup(t, fixture, null), { $, window } = ui;
  await waitFor(() => $('[data-candle-body-index]')); await combination(ui, ['highUp', 'lowDown']);
  const key = key => press(ui, window.document.activeElement, key);
  $('button[data-opening-trend="highUp"]').focus(); key('ArrowRight');
  assert.equal(window.document.activeElement, $('button[data-opening-trend="lowDown"]'));
  key('End'); assert.equal(window.document.activeElement, $('button[data-opening-trend="lowUp"]'));
  key('Home'); assert.equal(window.document.activeElement, $('button[data-opening-trend="highUp"]'));
  key('ArrowLeft'); assert.equal(window.document.activeElement, $('button[data-opening-trend="lowUp"]'));
  key('ArrowDown'); key('ArrowUp');
  assert.deepEqual(selectedTrends(ui), ['highUp', 'lowDown']);
  key('Enter'); assert.deepEqual(selectedTrends(ui), ['highUp', 'lowDown', 'lowUp']);
  assert.equal(window.document.activeElement, $('button[data-opening-trend="lowUp"]'));
  key(' '); assert.deepEqual(selectedTrends(ui), ['highUp', 'lowDown']);
  $('[data-color-mode="previousClose"]').click();
  assert.deepEqual(selectedTrends(ui), ['highUp', 'lowDown']);
  assert.ok([...window.document.querySelectorAll('button[data-opening-trend]')].every(button => button.getAttribute('aria-pressed') === 'false'));
  $('button[data-opening-trend="highUp"]').click();
  assert.deepEqual(selectedTrends(ui), ['highUp', 'lowDown'], 'clicking a remembered choice from normal mode selects rather than removes it');
  $('button[data-opening-trend="highUp"]').click(); $('button[data-opening-trend="lowDown"]').click();
  await combination(ui, []); assert.equal($('.candle-color-select').value, 'openingTrend');
  $('[data-color-mode="previousClose"]').focus(); key('ArrowRight');
  assert.equal($('.candle-color-select').value, 'previousLow');
  key('End'); assert.equal($('.candle-color-select').value, indicators.colorModes.at(-1));
  key('Home'); assert.equal($('.candle-color-select').value, 'previousClose');
  $('button[data-opening-trend="highDown"]').click();
  await combination(ui, ['highDown']); assert.deepEqual(visibleLegend(ui), ['高开低走']);
  assert.deepEqual(ui.errors, []);
});

test('C and Shift+C cycle all configured modes and restore remembered choices without requests or losing cursor and window', async t => {
  const ui = setup(t, fixture, null), { $, window } = ui;
  await waitFor(() => $('[data-candle-body-index]')); await combination(ui, ['highDown', 'lowUp']);
  $('.stock-view').setDateWindow(0, 3);
  $('.chart-scroll').focus(); press(ui, $('.chart-scroll'), 'ArrowRight');
  const cursor = $('[data-cursor-date]').dataset.cursorDate + ' ' + $('[data-cursor-date]').dataset.cursorTime;
  const dateWindow = $('.stock-view').getDateWindow(), requests = ui.requests.length;
  const count = indicators.colorModes.length;
  let expectedIndex = indicators.colorModes.indexOf($('.candle-color-select').value);
  for (const step of [1, -1]) {
    for (let i = 0; i < count; i++) {
      press(ui, $('.chart-scroll'), step > 0 ? 'c' : 'C', step < 0);
      expectedIndex = (expectedIndex + step + count) % count;
      assert.equal($('.candle-color-select').value, indicators.colorModes[expectedIndex]);
    }
  }
  await combination(ui, ['highDown', 'lowUp']);
  assert.equal($('[data-cursor-date]').dataset.cursorDate + ' ' + $('[data-cursor-date]').dataset.cursorTime, cursor);
  assert.deepEqual($('.stock-view').getDateWindow(), dateWindow);
  assert.equal(ui.requests.length, requests); assert.deepEqual(ui.errors, []);
});

test('opening trend survives styles, zoom, log scale, schemes and browser restoration, and C switches back to normal colors', async t => {
  const ui = setup(t, fixture, null), { $, window } = ui;
  await waitFor(() => $('[data-candle-body-index]')); await combination(ui, ['highUp', 'highDown']);
  const first = $('[data-candle-body-index="0"]'), original = first.getAttribute('fill'), reads = ui.requests.length;
  $('[data-candle-style="hollow"]').click(); await waitFor(() => first.getAttribute('fill') === 'none');
  assert.equal(first.getAttribute('stroke'), original);
  $('[data-price-scale]').value = 'log'; $('[data-price-scale]').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('.chart-svg').dataset.priceScale === 'log');
  assert.equal(first.getAttribute('stroke'), original);
  $('.stock-view').setDateWindow(0, 3); await waitFor(() => $('.zoom-size').textContent.startsWith('3 /'));
  assert.equal(first.getAttribute('stroke'), original); assert.equal(ui.requests.length, reads);
  $('.scheme-name').value = '开盘走势高亮'; $('.scheme-save').click();
  const record = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  assert.equal(record.settings.chart.indicators.colorMode, 'openingTrend');
  assert.deepEqual(record.settings.chart.indicators.openingTrends, ['highUp', 'highDown']);
  const restored = setup(t, fixture, null, savedPreferences(ui));
  await waitFor(() => restored.$('[data-candle-body-index]')?.dataset.colorReferenceKind === 'openingTrend');
  assert.equal(restored.$('.candle-color-select').value, 'openingTrend');
  assert.deepEqual(visibleLegend(restored), ['高开高走', '高开低走']);
  await color(ui, 'lowOpenUp');
  $('.chart-scroll').focus(); $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'c', altKey: true, bubbles: true, cancelable: true }));
  await waitFor(() => first.dataset.colorReferenceKind === 'gapContext');
  assert.equal($('.gap-color-legend').hidden, false);
  $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'c', altKey: true, bubbles: true, cancelable: true }));
  await waitFor(() => first.dataset.colorReferenceKind === 'stageHighNewLow');
  assert.equal($('.opening-trend-legend').hidden, true); assert.equal($('.extrema-color-legend').hidden, false);
  $('.scheme-restore').click(); await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('[data-candle-body-index="0"]').dataset.colorReferenceKind === 'openingTrend');
  assert.deepEqual(selectedTrends(ui), ['highUp', 'highDown']);
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('weekly, monthly and cycle charts show opening trend with their own period names', async t => {
  const ui = setup(t, allTimeframesFixture, null), { $, window } = ui;
  await waitFor(() => $('[data-candle-body-index]')); await combination(ui, indicators.openingTrendOrder);
  for (const [period, name] of [['week', '本周'], ['month', '本月']]) {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.stock-view').stockData.meta.period === period);
    assert.equal($('[data-candle-body-index="1"]').dataset.openingTrend, 'highUp');
    assert.ok($('.candle-color-rule').textContent.includes(name + '开盘'));
    $('[data-bar-index="1"]').dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
    assert.ok($('.tooltip').textContent.includes(name + '开盘'));
  }
  $('[data-cycle-toggle]').click();
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.stock-view').stockData.meta.period === 'cycle');
  assert.ok($('.candle-color-rule').textContent.includes('本段开盘'));
  assert.ok($('[data-candle-body-index="1"]').dataset.openingTrend);
  assert.deepEqual(ui.errors, []);
});

test('empty selections restore from browser and scheme storage, normal mode remembers choices, and reset returns defaults', async t => {
  const ui = setup(t, fixture, null), { $, window } = ui;
  await waitFor(() => $('[data-candle-body-index]')); await combination(ui, []);
  $('.scheme-name').value = '全部灰色'; $('.scheme-save').click();
  const record = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  assert.equal(record.settings.chart.indicators.colorMode, 'openingTrend');
  assert.deepEqual(record.settings.chart.indicators.openingTrends, []);
  const restored = setup(t, fixture, null, savedPreferences(ui));
  await waitFor(() => restored.$('[data-candle-body-index]')?.dataset.colorReferenceKind === 'openingTrend');
  assert.match(restored.$('.flat-dot').parentElement.textContent, /全部灰色/);
  assert.deepEqual(visibleLegend(restored), []);
  await combination(ui, ['lowDown', 'lowUp']);
  $('.scheme-restore').click(); await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复'));
  await waitFor(() => $('[data-candle-body-index]').getAttribute('fill') === '#91a1b8');
  assert.deepEqual(selectedTrends(ui), []);
  await combination(ui, ['lowDown', 'lowUp']); $('[data-color-mode="previousHigh"]').click();
  const normal = setup(t, fixture, null, savedPreferences(ui));
  await waitFor(() => normal.$('[data-candle-body-index]')?.dataset.colorReferenceKind === 'previousHigh');
  normal.$('button[data-opening-trend="highUp"]').click();
  assert.deepEqual(selectedTrends(normal), ['highUp', 'lowDown', 'lowUp']);
  $('.indicator-reset').click();
  assert.equal($('.candle-color-select').value, 'previousClose');
  assert.deepEqual(selectedTrends(ui), []);
  assert.deepEqual([...ui.errors, ...restored.errors, ...normal.errors], []);
});

test('all four legacy single choices restore in browsers and research schemes as canonical combinations', async t => {
  for (const [mode, trend] of Object.entries(indicators.openingTrendModes)) {
    const legacy = indicators.defaults(); delete legacy.openingTrends; legacy.colorMode = mode;
    const ui = setup(t, fixture, null, { 'kline30.chart-indicators.v3': JSON.stringify(legacy) }), { $, window } = ui;
    await waitFor(() => $('[data-candle-body-index]')?.dataset.colorReferenceKind === 'openingTrend');
    assert.equal($('.candle-color-select').value, 'openingTrend');
    assert.deepEqual(visibleLegend(ui), [indicators.openingTrendNames[trend]]);
    assert.deepEqual(selectedTrends(ui), [trend]);
    assert.equal(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).colorMode, 'openingTrend');
    $('.scheme-name').value = '旧版'; $('.scheme-save').click();
    const schemes = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'));
    assert.equal(schemes[0].settings.chart.indicators.colorMode, 'openingTrend');
    assert.deepEqual(schemes[0].settings.chart.indicators.openingTrends, [trend]);
    schemes[0].settings.chart.indicators = legacy;
    const restore = setup(t, fixture, null, { 'kline30.research-schemes.v1': JSON.stringify(schemes) });
    await waitFor(() => restore.$('[data-candle-body-index]'));
    restore.$('.scheme-list').value = schemes[0].id;
    restore.$('.scheme-list').dispatchEvent(new restore.window.Event('change', { bubbles: true }));
    restore.$('.scheme-restore').click(); await waitFor(() => restore.$('.scheme-status').textContent.includes('方案已恢复'));
    await waitFor(() => restore.$('[data-candle-body-index]').dataset.colorReferenceKind === 'openingTrend');
    assert.deepEqual(selectedTrends(restore), [trend]);
    assert.deepEqual([...ui.errors, ...restore.errors], []);
  }
});

test('multi-selection recolors strategy charts and every candle style without new requests or backtests', async t => {
  const strategy = tradingEngine.template(); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  const strategyFixture = req => {
    const response = tradingFixture(req);
    if (!response) return;
    return response.json().then(data => {
      data.bars = data.bars.map((row, i) => {
        const o = data.previousCloses[row[0]].close * (i % 2 ? 1.01 : .99);
        return [row[0], row[1], o, Math.max(o, row[3]), Math.min(o, row[4]), ...row.slice(5)];
      });
      return jsonResponse(data);
    });
  };
  const ui = setup(t, strategyFixture, null, tradingStorage(strategy)), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => $('[data-candle-body-index]') && !$('.trading-run').disabled);
  $('.trading-run').click();
  const worker = workers[0], result = tradingEngine.runBacktest(worker.data.input);
  worker.onmessage({ data: { id: worker.data.id, result } });
  await waitFor(() => $('[data-trading-return]'));
  const requests = ui.requests.length, before = $('.trading-status').textContent;
  const dateWindow = $('.stock-view').getDateWindow(), savedStrategy = window.localStorage.getItem('kline30.trading-system.v1');
  const markers = [...window.document.querySelectorAll('[data-trading-marker]')].map(node => node.outerHTML);
  await combination(ui, indicators.openingTrendOrder);
  for (const style of ['solid', 'upHollow', 'hollow']) {
    $(`[data-candle-style="${style}"]`).click();
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    for (const body of window.document.querySelectorAll('[data-candle-body-index]')) {
      const fill = body.getAttribute('fill') === 'none' ? body.getAttribute('stroke') : body.getAttribute('fill');
      assert.equal($(`[data-candle-wick-index="${body.dataset.candleBodyIndex}"]`).getAttribute('stroke'), fill);
      assert.equal(fill === '#91a1b8', !indicators.openingTrendOrder.includes(body.dataset.openingTrend));
    }
  }
  $('.chart-background-enabled').checked = false;
  $('.chart-background-enabled').dispatchEvent(new window.Event('change', { bubbles: true }));
  await combination(ui, ['highUp', 'lowUp']);
  assert.deepEqual(visibleLegend(ui), ['高开高走', '低开高走']);
  assert.equal(ui.requests.length, requests); assert.equal($('.trading-status').textContent, before);
  assert.equal(workers.length, 1); assert.equal(window.localStorage.getItem('kline30.trading-system.v1'), savedStrategy);
  assert.deepEqual($('.stock-view').getDateWindow(), dateWindow);
  assert.deepEqual([...window.document.querySelectorAll('[data-trading-marker]')].map(node => node.outerHTML), markers);
  assert.deepEqual(ui.errors, []);
});
