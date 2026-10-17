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

for (const [period, adjustment, label] of [['15', 'qfq', 'timeframe'], ['30', 'none', 'adjustment'], ['15', 'none', 'both settings']]) {
  test(`retrying failed ${label} requests the captured settings instead of the cached retained view`, async t => {
    const loads = [];
    let delay = false;
    const ui = setup(t, req => /^\/api\/stocks\/\d{6}$/.test(req.route) && delay
      ? new Promise(resolve => loads.push({ req, resolve })) : allTimeframesFixture(req)), { $, window } = ui;
    await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
    const retained = $('.stock-view');
    delay = true;
    if (period !== '30') $(`.chart-period-button[data-period="${period}"]`).click();
    if (adjustment !== 'qfq') {
      $('#adjustment').value = adjustment;
      $('#adjustment').dispatchEvent(new window.Event('change'));
    }
    const failedCount = Number(period !== '30') + Number(adjustment !== 'qfq');
    await waitFor(() => loads.length === failedCount);
    if (failedCount === 2) assert.equal(loads[0].req.signal.aborted, true);
    const failed = () => new Response(JSON.stringify({ error: '测试行情暂时不可用' }), { status: 500 });
    const checkRequest = load => {
      const query = new URL(load.req.url, 'http://localhost').searchParams;
      assert.equal(query.get('period'), period); assert.equal(query.get('adjust'), adjustment);
    };
    checkRequest(loads.at(-1));
    loads.at(-1).resolve(failed());
    await waitFor(() => $('.stock-load-toast').dataset.state === 'error' && $('#app').getAttribute('aria-busy') === 'false');
    assert.equal($('.stock-view'), retained);
    assert.equal($('#fallback-chart-period').value, '30'); assert.equal($('#adjustment').value, 'qfq');
    $('.stock-load-toast .retry-stock').click();
    await waitFor(() => loads.length === failedCount + 1, 'retry reused the cached view instead of requesting the failed settings');
    checkRequest(loads.at(-1));
    assert.equal(new URL(loads.at(-1).req.url, 'http://localhost').searchParams.get('refresh'), '1');
    loads.at(-1).resolve(failed());
    await waitFor(() => $('.stock-load-toast').dataset.state === 'error' && $('#app').getAttribute('aria-busy') === 'false');
    assert.equal($('.stock-view'), retained);
    $('.stock-load-toast .retry-stock').click();
    await waitFor(() => loads.length === failedCount + 2);
    assert.equal(new URL(loads.at(-1).req.url, 'http://localhost').searchParams.get('refresh'), '1');
    checkRequest(loads.at(-1)); loads.at(-1).resolve(allTimeframesFixture(loads.at(-1).req));
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.stock-view') !== retained);
    assert.equal($('.stock-load-toast').hidden, true);
    assert.equal($('.chart-period-button[aria-pressed="true"]').dataset.period, period);
    assert.equal($('#adjustment').value, adjustment);
    assert.equal(window.document.querySelectorAll('.slot-toggle').length, 240 / Number(period));
    const preferences = JSON.parse(savedPreferences(ui)['kline30.page-preferences.v1']);
    assert.equal(preferences.period, period); assert.equal(preferences.adjustment, adjustment);
    if (failedCount === 2) {
      const completed = $('.stock-view');
      loads[0].resolve(allTimeframesFixture(loads[0].req));
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal($('.stock-view'), completed); assert.equal($('#adjustment').value, adjustment);
    }
    assert.deepEqual(ui.errors, []);
  });
}

test('initial factor failure can be retried immediately and refresh keeps sending the existing refresh parameter', async t => {
  let available = false;
  const reason = '复权因子补齐失败：接口暂时不可用。自动补齐冷却5分钟，点击“刷新行情”或“重试”可立即重试。';
  const ui = setup(t, req => /^\/api\/stocks\/\d{6}$/.test(req.route)
    ? available ? allTimeframesFixture(req) : new Response(JSON.stringify({ error: reason }), { status: 422 })
    : undefined), { $ } = ui;
  await waitFor(() => $('#app .retry-stock') && $('#app').getAttribute('aria-busy') === 'false');
  assert.ok($('#app [role="alert"]').textContent.includes(reason));
  const requests = () => ui.requests.filter(req => req.route === '/api/stocks/000001');
  assert.equal(requests().length, 1);
  assert.equal(new URL(requests()[0].url, 'http://localhost').searchParams.has('refresh'), false);
  available = true;
  $('#app .retry-stock').click();
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal(new URL(requests().at(-1).url, 'http://localhost').searchParams.get('refresh'), '1');
  assert.equal($('.retry-stock'), null);
  $('#refresh-stock').click();
  await waitFor(() => requests().length === 3 && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal(new URL(requests().at(-1).url, 'http://localhost').searchParams.get('refresh'), '1');
  assert.deepEqual(ui.errors, []);
});

test('chart retains candle nodes, gaps and statistics when visibility changes', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]') && !$('.daily-content').hidden);
  const hit = $('.chart-svg [data-bar-index]'), gapRows = $('.gap-rows').textContent;
  const dailyMetrics = $('.daily-metrics').textContent;
  const baselineLine = $('.chart-svg [data-previous-close-day]');
  function checkDailyLines(expectedDays) {
    const lines = [...window.document.querySelectorAll('.chart-svg [data-previous-close-day]')];
    assert.equal(lines.length, expectedDays);
    for (const line of lines) {
      const day = line.dataset.previousCloseDay;
      const hits = [...window.document.querySelectorAll(`.chart-svg [data-date="${day}"]`)];
      assert.equal(Number(line.getAttribute('x1')), Number(hits[0].getAttribute('x')));
      assert.ok(Math.abs(Number(line.getAttribute('x2')) - Number(hits.at(-1).getAttribute('x')) - Number(hits.at(-1).getAttribute('width'))) < 1e-8);
      const paint = $(`[data-candle-wick-index="${hits[0].dataset.barIndex}"]`).getAttribute('stroke');
      const gradient = window.document.getElementById(paint.slice(5, -1));
      const boundary = Number(gradient.getAttribute('y1')) + Number(gradient.querySelector('[data-return-pct="0"]').getAttribute('offset'))
        * (Number(gradient.getAttribute('y2')) - Number(gradient.getAttribute('y1')));
      assert.ok(Math.abs(Number(line.getAttribute('y1')) - boundary) < 1e-8);
      assert.equal(line.getAttribute('y1'), line.getAttribute('y2'));
    }
  }
  checkDailyLines(10);
  $('.slot-toggle').click();
  await waitFor(() => hit.getAttribute('display') === 'none');
  assert.equal($('.chart-svg [data-bar-index]'), hit);
  assert.equal($('.gap-rows').textContent, gapRows);
  assert.equal($('.daily-metrics').textContent, dailyMetrics);
  assert.equal($('.chart-svg [data-previous-close-day]'), baselineLine);
  checkDailyLines(10);
  $('.slot-toggle').click(); await waitFor(() => hit.getAttribute('display') === 'inline');
  hit.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.match($('.tooltip').textContent, /10:00/);
  const cursor = $('.chart-date-cursor'), cursorLine = $('.chart-date-cursor-line');
  assert.equal(cursor.getAttribute('display'), 'inline');
  assert.equal(cursor.dataset.cursorDate, dates[0]);
  assert.equal($('.chart-date-cursor-label').textContent, dates[0] + ' 10:00');
  assert.equal(Number(cursorLine.getAttribute('x1')), Number(hit.getAttribute('x')) + Number(hit.getAttribute('width')) / 2);
  $('.chart-svg').dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true,
    clientX: Number(hit.getAttribute('x')) + Number(hit.getAttribute('width')) / 2, clientY: 100 }));
  assert.equal(cursor.getAttribute('display'), 'inline');
  assert.equal(cursor.dataset.cursorDate, dates[0]);
  const svgWidth = Number($('.chart-svg').getAttribute('viewBox').split(' ')[2]);
  const lastHit = $(`[data-date="${dates.at(-1)}"][data-time="15:00"]`);
  lastHit.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 1190, clientY: 100 }));
  assert.equal($('.chart-date-cursor-label').textContent, dates.at(-1) + ' 15:00');
  assert.ok(Number($('.chart-date-cursor-background').getAttribute('x')) + Number($('.chart-date-cursor-background').getAttribute('width')) <= svgWidth - 18);
  $('.chart-svg').dispatchEvent(new window.MouseEvent('mouseleave'));
  assert.equal(cursor.getAttribute('display'), 'none');
  hit.dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  $('.hide-all').click(); await waitFor(() => hit.getAttribute('display') === 'none');
  assert.equal(cursor.getAttribute('display'), 'none');
  assert.equal($('.tooltip').style.display, 'none');
  assert.match($('.chart-svg').textContent, /所有K线已隐藏/);
  checkDailyLines(10);
  $('.show-all').click(); $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.chart-svg').querySelectorAll('[data-bar-index]').length === 40);
  assert.equal($('.chart-svg [data-date="' + dates.at(-1) + '"]').getAttribute('display'), 'inline');
  checkDailyLines(5);
  assert.deepEqual(ui.errors, []);
});

test('keyboard candle cursor follows the mouse, skips hidden slots, scrolls dates and preserves input shortcuts', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  const press = (key, options = {}, target = window.document) => {
    const event = new window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event;
  };
  const label = () => $('.chart-date-cursor-label').textContent;
  const hover = (date, time) => $(`[data-date="${date}"][data-time="${time}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  hover(dates[0], '10:00');
  $('[data-bar-index="0"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.equal($('[data-bar-index="0"]').getAttribute('display'), 'inline');
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(press('ArrowRight').defaultPrevented, true);
  assert.equal(label(), dates[0] + ' 10:30');
  assert.match($('.tooltip').textContent, /10:30/);
  window.document.querySelectorAll('.slot-toggle')[1].click();
  await waitFor(() => $('[data-bar-index="1"]').getAttribute('display') === 'none');
  hover(dates[0], '10:00'); press('ArrowRight');
  assert.equal(label(), dates[0] + ' 11:00');
  assert.equal(press('ArrowRight', {}, $('#stock-search')).defaultPrevented, false);
  assert.equal(label(), dates[0] + ' 11:00');
  press('ArrowRight', { altKey: true }); press('ArrowRight', { isComposing: true });
  assert.equal(label(), dates[0] + ' 11:00');
  $('#shortcuts-enabled').checked = false; press('ArrowRight');
  assert.equal(label(), dates[0] + ' 11:00'); $('#shortcuts-enabled').checked = true;
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  hover(dates.at(-1), '10:00'); press('ArrowLeft');
  assert.equal(label(), dates.at(-2) + ' 15:00');
  assert.match($('.window-range').textContent, new RegExp(dates.at(-2)));
  press('ArrowRight'); assert.equal(label(), dates.at(-1) + ' 10:00');
  press('ArrowRight', { repeat: true }); assert.equal(label(), dates.at(-1) + ' 11:00');
  $('.candle-color-button[data-color-mode="firstHigh"]').click();
  await waitFor(() => $('.tooltip').textContent.includes('配色基准：首根最高'));
  assert.equal(label(), dates.at(-1) + ' 11:00');
  $('.chart-svg').dispatchEvent(new window.MouseEvent('mouseleave'));
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'inline');
  press('Escape'); assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  assert.equal($('.tooltip').style.display, 'none');
  press('ArrowLeft', { shiftKey: true });
  await waitFor(() => $('.window-range').textContent.includes(dates.at(-2)));
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  press('ArrowRight', { shiftKey: true });
  await waitFor(() => $('.window-range').textContent.includes(dates.at(-1)));
  hover(dates.at(-1), '15:00'); press('ArrowRight');
  assert.equal(label(), dates.at(-1) + ' 15:00');
  $('.tooltip-close').click();
  assert.equal($('.tooltip').style.display, 'none');
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  press('ArrowRight'); assert.equal($('.chart-date-cursor').getAttribute('display'), 'inline');
  $('.hide-all').click(); await waitFor(() => $('[data-bar-index="79"]').getAttribute('display') === 'none');
  press('ArrowLeft'); assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('Ctrl and Command arrows move ten visible candles, scroll the window, repeat and clamp at history boundaries', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  const press = (key, options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true, ...options });
    $('.chart-scroll').dispatchEvent(event); return event.defaultPrevented;
  };
  const label = () => $('.chart-date-cursor-label').textContent;
  const pin = index => $(`[data-bar-index="${index}"]`).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const expected = index => dates[Math.floor(index / 8)] + ' ' + times[index % 8];
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  pin(72); $('.tooltip').scrollTop = 80;
  assert.equal(press('ArrowLeft'), true);
  assert.equal(label(), expected(62));
  assert.match($('.window-range').textContent, new RegExp(dates[7]));
  assert.equal($('.zoom-size').textContent, '1 / 10 天');
  assert.equal($('.tooltip').scrollTop, 0);
  assert.equal(press('ArrowRight', { ctrlKey: false, metaKey: true }), true);
  assert.equal(label(), expected(72));
  $('.range-preset[data-days="10"]').click();
  await waitFor(() => $('.zoom-size').textContent === '10 / 10 天');
  window.document.querySelectorAll('.slot-toggle')[1].click();
  await waitFor(() => $('[data-bar-index="1"]').getAttribute('display') === 'none');
  const visible = Array.from({ length: 80 }, (_, i) => i).filter(i => i % 8 !== 1);
  pin(0);
  press('ArrowRight'); assert.equal(label(), expected(visible[10]));
  press('ArrowRight', { repeat: true }); assert.equal(label(), expected(visible[20]));
  press('ArrowLeft'); assert.equal(label(), expected(visible[10]));
  press('ArrowLeft'); assert.equal(label(), expected(0));
  press('ArrowLeft'); assert.equal(label(), expected(0));
  pin(78); press('ArrowRight'); assert.equal(label(), expected(79));
  press('ArrowRight', { repeat: true }); assert.equal(label(), expected(79));
  $('.hide-all').click(); press('ArrowLeft');
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.match($('.chart-help').textContent, /快移10根/);
  assert.match($('.chart-scroll').getAttribute('aria-keyshortcuts'), /Control\+ArrowLeft.*Meta\+ArrowRight/);
  assert.deepEqual(ui.errors, []);
});

test('fast candle navigation uses observed bars and preserves editors, other modifiers, disabled keys, dialogs and loading', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? jsonResponse({ ...stocks[0],
    bars: [[dates[0], '10:00', 10, 11, 9, 10.5, 100], [dates[0], '11:00', 11, 12, 10, 11.5, 100],
      [dates[1], '13:30', 12, 13, 11, 12.5, 100], [dates[1], '15:00', 13, 14, 12, 13.5, 100]], meta: {} }) : undefined);
  const { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  const press = (key = 'ArrowRight', target = $('.chart-scroll'), options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const label = () => $('.chart-date-cursor-label').textContent;
  assert.equal(press(), true); assert.equal(label(), dates[1] + ' 15:00');
  assert.equal(press('Process', $('.chart-scroll'), { code: 'ArrowLeft', keyCode: 229, isComposing: true }), true);
  assert.equal(label(), dates[0] + ' 10:00');
  $('.main-indicator-button[data-main-mode="sma"]').click();
  const text = window.document.createElement('div'); text.setAttribute('contenteditable', 'true'); $('#app').append(text);
  for (const target of [$('#stock-search'), $('.main-indicator-select'), $('.indicator-periods'), $('.date-slider'), $('.analysis-tab'), text]) {
    assert.equal(press('ArrowRight', target), false);
    assert.equal(label(), dates[0] + ' 10:00');
  }
  for (const options of [{ altKey: true }, { shiftKey: true, altKey: true }, { metaKey: true }]) assert.equal(press('ArrowRight', $('.chart-scroll'), options), false);
  assert.equal(press('ArrowUp'), false);
  $('#shortcuts-enabled').checked = false; assert.equal(press(), false); $('#shortcuts-enabled').checked = true;
  $('#show-shortcuts').click(); assert.equal(press(), false); $('#close-shortcuts').click();
  $('#app').setAttribute('aria-busy', 'true'); assert.equal(press(), false); $('#app').setAttribute('aria-busy', 'false');
  assert.equal(label(), dates[0] + ' 10:00');
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  $('#toggle-right-sidebar').click(); assert.equal(press(), false); $('#sidebar-backdrop').click();
  $('[data-view="statistics"]').click(); assert.equal(press('ArrowRight', window.document), false);
  assert.deepEqual(ui.errors, []);
});

test('extended cursor shortcuts move fifty visible candles and locate loaded history edges without changing zoom', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  const press = (key, options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key, ctrlKey: true, bubbles: true, cancelable: true, ...options });
    $('.chart-scroll').dispatchEvent(event); return event.defaultPrevented;
  };
  const index = () => Number($(`[data-date="${$('.chart-date-cursor').dataset.cursorDate}"][data-time="${$('.chart-date-cursor').dataset.cursorTime}"]`).dataset.barIndex);
  const pin = i => $(`[data-bar-index="${i}"]`).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  pin(72); $('.tooltip').scrollTop = 60;
  assert.equal(press('ArrowLeft', { shiftKey: true }), true); assert.equal(index(), 22);
  assert.match($('.window-range').textContent, new RegExp(dates[2]));
  assert.equal($('.tooltip').scrollTop, 0);
  press('ArrowRight', { ctrlKey: false, metaKey: true, shiftKey: true }); assert.equal(index(), 72);
  press('ArrowRight', { shiftKey: true, repeat: true }); assert.equal(index(), 79);
  press('End'); assert.equal(index(), 79);
  press('Home'); assert.equal(index(), 0);
  assert.equal($('.zoom-size').textContent, '1 / 10 天');
  window.document.querySelectorAll('.slot-toggle')[0].click();
  window.document.querySelectorAll('.slot-toggle')[7].click();
  press('Home'); assert.equal(index(), 1);
  const visible = Array.from({ length: 80 }, (_, i) => i).filter(i => i % 8 !== 0 && i % 8 !== 7);
  press('ArrowRight', { shiftKey: true }); assert.equal(index(), visible[50]);
  press('End', { ctrlKey: false, metaKey: true }); assert.equal(index(), 78);
  press('Home', { ctrlKey: false, metaKey: true }); assert.equal(index(), 1);
  press('End', { ctrlKey: false });
  await waitFor(() => $('.window-range').textContent.includes(dates.at(-1)));
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  press('Home', { ctrlKey: false });
  await waitFor(() => $('.window-range').textContent.includes(dates[0]));
  press('Home'); assert.equal(index(), 1);
  $('.hide-all').click(); press('End');
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.match($('#shortcut-help').textContent, /快速移动50根/);
  assert.match($('.chart-scroll').getAttribute('aria-keyshortcuts'), /Control\+Home/);
  assert.deepEqual(ui.errors, []);
});

test('date cursor shortcuts compare matching observed slots, skip missing dates and preserve pinned scroll behavior', async t => {
  const rows = [[dates[0], '10:00'], [dates[0], '11:00'], [dates[1], '10:00'],
    [dates[3], '10:00'], [dates[3], '11:00'], [dates[6], '10:00'], [dates[6], '11:00']];
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? jsonResponse({ ...stocks[0],
    bars: rows.map(([date, time]) => [date, time, 10, 11, 9, 10.5, 100]), meta: {} }) : undefined);
  const { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  const press = (key, options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true, ...options });
    $('.chart-scroll').dispatchEvent(event); return event.defaultPrevented;
  };
  const label = () => $('.chart-date-cursor-label').textContent;
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  window.document.querySelectorAll('.slot-toggle')[0].click();
  assert.equal(press(']'), true); assert.equal(label(), dates[0] + ' 11:00');
  $('.tooltip').scrollTop = 90;
  press(']'); assert.equal(label(), dates[3] + ' 11:00');
  assert.equal($('.tooltip').scrollTop, 0);
  press(']', { repeat: true }); assert.equal(label(), dates[6] + ' 11:00');
  $('.tooltip').scrollTop = 90;
  press(']'); assert.equal(label(), dates[6] + ' 11:00'); assert.equal($('.tooltip').scrollTop, 90);
  press('Process', { code: 'BracketLeft', keyCode: 229, isComposing: true });
  assert.equal(label(), dates[3] + ' 11:00'); assert.equal($('.tooltip').scrollTop, 0);
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 4 天');
  press('['); assert.equal(label(), dates[6] + ' 11:00');
  press('['); assert.equal(label(), dates[3] + ' 11:00');
  press('['); assert.equal(label(), dates[0] + ' 11:00');
  press('['); assert.equal(label(), dates[0] + ' 11:00');
  press(']'); assert.equal(label(), dates[3] + ' 11:00');
  assert.match($('.window-range').textContent, new RegExp(dates[3]));
  assert.equal($('.zoom-size').textContent, '1 / 4 天');
  press('End'); await waitFor(() => $('.window-range').textContent.includes(dates[6]));
  press('['); assert.equal(label(), dates[6] + ' 11:00');
  press('['); assert.equal(label(), dates[3] + ' 11:00');
  $('.hide-all').click(); press(']'); assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('date cursor shortcuts use the current candle period for minute, daily, weekly and monthly charts', async t => {
  const ui = setup(t, allTimeframesFixture), { $, window } = ui;
  const press = (key, options = {}) => $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true, ...options }));
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month']) {
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-period-button[aria-pressed="true"]')?.dataset.period === period);
    press('Home', { ctrlKey: true });
    const time = $('.chart-date-cursor').dataset.cursorTime;
    assert.equal($('.chart-date-cursor').dataset.cursorDate, dates[0]);
    press(']'); assert.equal($('.chart-date-cursor').dataset.cursorDate, dates[1]);
    assert.equal($('.chart-date-cursor').dataset.cursorTime, time);
    press('['); assert.equal($('.chart-date-cursor').dataset.cursorDate, dates[0]);
    press('End', { ctrlKey: true }); assert.equal($('.chart-date-cursor').dataset.cursorDate, dates.at(-1));
    press(']'); assert.equal($('.chart-date-cursor').dataset.cursorDate, dates.at(-1));
  }
  assert.deepEqual(ui.errors, []);
});

test('indicator and analysis shortcuts open hidden settings, retain drafts, switch common subcharts and wrap analysis panels', async t => {
  const ui = setup(t, undefined, undefined, currentBarDefaults()), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  const press = (key, target = $('.chart-scroll'), options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const settings = () => JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  $('.main-indicator-button[data-main-mode="sma"]').click();
  const before = settings();
  press('o'); assert.equal($('#chart-tools').hidden, true);
  assert.equal(press('i'), true); assert.equal($('#chart-tools').hidden, false);
  assert.equal($('.indicator-advanced').open, true);
  assert.equal(window.document.activeElement, $('.indicator-periods'));
  $('.indicator-periods').value = '4,8,16'; $('.indicator-periods').dispatchEvent(new window.Event('input', { bubbles: true }));
  press('Escape', $('.indicator-periods'));
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  press('i'); assert.equal($('.indicator-periods').value, '4,8,16');
  assert.deepEqual(settings(), before);
  press('Escape', $('.indicator-periods'));
  press('u'); await waitFor(() => $('[data-sub-indicator="rangeReturn"]'));
  assert.deepEqual(settings().overlays, before.overlays);
  assert.deepEqual(settings().periodOverrides, before.periodOverrides);
  press('u', $('.chart-scroll'), { shiftKey: true }); await waitFor(() => $('[data-sub-indicator="volume"]'));
  press('u', $('.chart-scroll'), { repeat: true }); assert.equal(settings().subIndicator, 'volume');
  const active = () => $('.analysis-tab[aria-selected="true"]').dataset.analysis;
  const panel = () => $('.analysis-panel:not([hidden])').dataset.analysis;
  press('p'); assert.equal(active(), 'gaps'); assert.equal(panel(), 'gaps');
  press('p'); assert.equal(active(), 'slots'); assert.equal(panel(), 'slots');
  press('p'); assert.equal(active(), 'daily'); assert.equal(panel(), 'daily');
  press('p', $('.chart-scroll'), { shiftKey: true }); assert.equal(active(), 'slots');
  press('p', $('.chart-scroll'), { repeat: true }); assert.equal(active(), 'slots');
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  press('i'); assert.equal($('#chart-tools').getAttribute('aria-modal'), 'true');
  assert.equal(window.document.activeElement, $('.indicator-periods')); assert.equal($('.indicator-periods').value, '4,8,16');
  press('Escape', $('.indicator-periods')); assert.equal($('#chart-tools').hidden, true);
  assert.deepEqual(settings().periodOverrides, before.periodOverrides);
  $('.main-indicator-button[data-main-mode="none"]').click();
  press('i'); assert.equal(window.document.activeElement, $('.main-indicator-select'));
  press('Escape', $('.main-indicator-select'));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(ui.errors, []);
});

test('new shortcuts preserve text selection and native controls and pause in dialogs, loading and disabled keyboard mode', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]'));
  $('.main-indicator-button[data-main-mode="sma"]').click();
  const press = (key, options = {}, target = $('.chart-scroll')) => {
    const event = new window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const combinations = [['ArrowRight', { ctrlKey: true, shiftKey: true }], ['Home', { ctrlKey: true }], ['End', { metaKey: true }]];
  for (const target of [$('#stock-search'), $('.main-indicator-select'), $('.indicator-periods'), $('.date-slider'), $('.analysis-tab')]) {
    for (const [key, options] of combinations) assert.equal(press(key, options, target), false);
  }
  for (const target of [$('#stock-search'), $('.indicator-periods'), $('.sub-indicator-select')]) {
    for (const key of ['i', 'u', 'p', '[', ']']) assert.equal(press(key, {}, target), false);
  }
  const commands = [...combinations, ...['i', 'u', 'p', '[', ']'].map(key => [key, {}])];
  const paused = () => { for (const [key, options] of commands) assert.equal(press(key, options), false); };
  $('#shortcuts-enabled').checked = false; paused(); $('#shortcuts-enabled').checked = true;
  $('#show-shortcuts').click(); paused(); $('#close-shortcuts').click();
  $('#app').setAttribute('aria-busy', 'true'); paused(); $('#app').setAttribute('aria-busy', 'false');
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  $('#toggle-right-sidebar').click(); paused(); $('#sidebar-backdrop').click();
  assert.equal(press('Home', { ctrlKey: true, shiftKey: true }), false);
  assert.equal(press('p', { ctrlKey: true }), false);
  assert.equal(press('e', { altKey: true }), false);
  assert.equal($('.indicator-advanced').open, false);
  assert.equal($('.sub-indicator-select').value, 'volume');
  assert.equal($('.analysis-tab[aria-selected="true"]').dataset.analysis, 'daily');
  assert.deepEqual(ui.errors, []);
});

test('pinned candle cursor ignores hover and remains interactive until closed or explicitly relocated', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  const cursor = $('.chart-date-cursor'), tip = $('.tooltip');
  const hit = index => $(`[data-bar-index="${index}"]`);
  const move = (index, x) => hit(index).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: 100 }));
  move(0, 100);
  hit(0).dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 100, clientY: 100 }));
  const pinnedText = tip.innerHTML;
  tip.scrollTop = 90;
  move(0, 101); move(1, 114);
  $('.chart-svg').dispatchEvent(new window.MouseEvent('mouseleave'));
  assert.equal(cursor.getAttribute('display'), 'inline');
  assert.equal(cursor.dataset.cursorTime, '10:00');
  assert.equal(tip.dataset.pinned, 'true');
  assert.equal(tip.innerHTML, pinnedText);
  assert.equal(tip.scrollTop, 90);
  assert.ok($('.tooltip-close'));
  hit(1).dispatchEvent(new window.MouseEvent('click', { bubbles: true, clientX: 114, clientY: 100 }));
  assert.equal(cursor.dataset.cursorTime, '10:30');
  assert.equal(tip.scrollTop, 0);
  $('.tooltip-close').click();
  assert.equal(cursor.getAttribute('display'), 'none');
  move(0, 100);
  assert.equal(cursor.dataset.cursorTime, '10:00');
  assert.equal(tip.dataset.pinned, 'false');
  assert.equal($('.tooltip-close'), null);
  $('.chart-svg').dispatchEvent(new window.MouseEvent('mouseleave'));
  assert.equal(tip.style.display, 'none');
  assert.deepEqual(ui.errors, []);
});

test('keyboard cursor resets tooltip scroll for another candle within the current window', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('[data-bar-index]'));
  const press = key => $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true }));
  const tip = $('.tooltip');
  $('[data-bar-index="0"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const range = $('.window-range').textContent;
  tip.scrollTop = 120; press('ArrowRight');
  assert.equal($('.chart-date-cursor').dataset.cursorTime, '10:30');
  assert.equal(tip.scrollTop, 0);
  assert.equal($('.window-range').textContent, range);
  tip.scrollTop = 90; press('ArrowLeft');
  assert.equal($('.chart-date-cursor').dataset.cursorTime, '10:00');
  assert.equal(tip.scrollTop, 0);
  tip.scrollTop = 90; press('ArrowLeft');
  assert.equal(tip.scrollTop, 90, 'the same candle at the history boundary keeps its scroll position');
  assert.deepEqual(ui.errors, []);
});

test('keyboard cursor uses only observed candles and starts fresh on another stock', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? Promise.resolve(jsonResponse({ ...stocks[0],
    bars: [[dates[0], '10:00', 10, 11, 9, 10.5, 100], [dates[0], '11:00', 11, 12, 10, 11.5, 100],
      [dates[1], '13:30', 12, 13, 11, 12.5, 100], [dates[1], '15:00', 13, 14, 12, 13.5, 100]], meta: {} })) : undefined);
  const { $, window } = ui;
  const press = key => window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }));
  const label = () => $('.chart-date-cursor-label').textContent;
  await waitFor(() => $('[data-bar-index]'));
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 2 天');
  press('ArrowRight'); assert.equal(label(), dates[1] + ' 13:30');
  press('ArrowLeft'); assert.equal(label(), dates[0] + ' 11:00');
  press('ArrowLeft'); press('ArrowLeft'); assert.equal(label(), dates[0] + ' 10:00');
  press('ArrowRight'); press('ArrowRight'); press('ArrowRight');
  assert.equal(label(), dates[1] + ' 15:00');
  press('ArrowRight'); assert.equal(label(), dates[1] + ' 15:00');
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal($('.chart-date-cursor').getAttribute('display'), 'none');
  press('ArrowLeft'); assert.equal(label(), dates.at(-1) + ' 15:00');
  assert.deepEqual(ui.errors, []);
});

test('analysis tabs preserve data and the candle cursor while keyboard navigation stays within the tabs', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg') && $('.daily-metrics').textContent);
  const candle = $('[data-bar-index="8"]');
  candle.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const cursorTime = $('.chart-date-cursor').dataset.cursorTime, reads = ui.requests.length;
  const daily = $('.daily-metrics').textContent, gaps = $('.gap-rows').textContent;
  const key = value => window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, altKey: /^[a-z]$/i.test(value), bubbles: true, cancelable: true }));
  $('.analysis-tab[data-analysis="daily"]').focus();
  key('ArrowRight');
  assert.equal(window.document.activeElement.dataset.analysis, 'gaps');
  assert.equal($('.gap-panel').hidden, false);
  assert.equal($('.daily-return-panel').hidden, true);
  assert.equal($('.chart-date-cursor').dataset.cursorTime, cursorTime);
  key('ArrowDown');
  assert.equal($('.stock-name h2').textContent, '股票甲');
  key('End');
  assert.equal($('.analysis-tab[aria-selected="true"]').dataset.analysis, 'slots');
  assert.equal($('.analysis-panel[data-analysis="slots"]').hidden, false);
  key('Home');
  assert.equal($('.daily-return-panel').hidden, false);
  assert.equal($('.daily-metrics').textContent, daily);
  assert.equal($('.gap-rows').textContent, gaps);
  assert.equal($('[data-bar-index="8"]'), candle);
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(ui.errors, []);
});

test('header layout controls recover hidden sidebars and stay available across cached stocks and views', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const controls = $('.layout-controls');
  $('#toggle-left-sidebar').click(); $('#toggle-right-sidebar').click();
  assert.equal($('#stock-navigation').hidden, true);
  assert.equal($('#chart-tools').hidden, true);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.layout.v1')), { left: false, right: false });
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  assert.equal(controls.closest('header').className, 'stock-heading');
  $('.stock-nav[data-key="000001"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票甲');
  assert.equal($('.layout-controls'), controls);
  $('[data-view="statistics"]').click();
  assert.equal($('#layout-controls-home').hidden, false);
  assert.equal(controls.parentElement.id, 'layout-controls-home');
  $('#toggle-right-sidebar').click();
  assert.equal($('#chart-tools').hidden, false);
  $('[data-view="chart"]').click();
  assert.equal($('#layout-controls-home').hidden, true);
  $('#toggle-left-sidebar').click();
  assert.equal($('#stock-navigation').hidden, false);
  assert.equal(window.document.querySelectorAll('#toggle-left-sidebar').length, 1);
  assert.deepEqual(ui.errors, []);
});

test('slash toggles the desktop stock list from the chart and search without changing filters, dates or cursor', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  const press = (target, options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key: '/', code: 'Slash', bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  $('#stock-search').value = 'gpj'; $('#stock-search').dispatchEvent(new window.Event('input'));
  $('[data-bar-index="2"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const cursor = $('.chart-date-cursor').dataset.cursorTime, datesBefore = $('.stock-view').getDateWindow();
  const reads = ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
  assert.equal(press($('.chart-scroll')), true);
  assert.equal($('#stock-navigation').hidden, true); assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.layout.v1')).left, false);
  assert.equal(press($('.chart-scroll')), true);
  assert.equal($('#stock-navigation').hidden, false); assert.equal(window.document.activeElement, $('#stock-search'));
  assert.equal($('#stock-search').selectionStart, 0); assert.equal($('#stock-search').selectionEnd, 3);
  assert.equal(press($('#stock-search'), { repeat: true }), true); assert.equal($('#stock-navigation').hidden, false);
  assert.equal(press($('#stock-search'), { key: 'Process', keyCode: 229, isComposing: true }), false);
  assert.equal($('#stock-navigation').hidden, false);
  assert.equal(press($('#stock-search')), true);
  assert.equal($('#stock-navigation').hidden, true); assert.equal($('#stock-search').value, 'gpj');
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal($('.chart-date-cursor').dataset.cursorTime, cursor); assert.deepEqual($('.stock-view').getDateWindow(), datesBefore);
  for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }]) assert.equal(press($('.chart-scroll'), options), false);
  $('#shortcuts-enabled').checked = false; assert.equal(press($('.chart-scroll')), false);
  $('#shortcuts-enabled').checked = true; $('#show-shortcuts').click(); assert.equal(press($('.chart-scroll')), false); $('#close-shortcuts').click();
  assert.equal(press($('.scheme-name')), false);
  assert.equal(press($('.chart-scroll'), { key: 'Process', keyCode: 229, isComposing: true }), true);
  assert.equal($('#stock-navigation').hidden, false);
  $('[data-view="trading"]').click();
  assert.equal(press($('.chart-scroll')), true); assert.equal($('#stock-navigation').hidden, true);
  $('[data-view="statistics"]').click();
  assert.equal(press(window.document.body), true); assert.equal(window.document.activeElement, $('#stats-search'));
  assert.equal($('#stock-navigation').hidden, true); assert.equal(press($('#stats-search')), false);
  assert.equal(ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length, reads);
  assert.deepEqual(ui.errors, []);
});

test('slash opens and closes the mobile stock drawer from search, keeps desktop visibility and recovers after a load failure', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000002' ? Promise.resolve(new Response(JSON.stringify({ error: '读取失败' }), { status: 500 })) : undefined), { $, window } = ui;
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  const saved = window.localStorage.getItem('kline30.layout.v1');
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  const press = target => {
    const event = new window.KeyboardEvent('keydown', { key: '/', bubbles: true, cancelable: true }); target.dispatchEvent(event); return event.defaultPrevented;
  };
  assert.equal(press($('.chart-scroll')), true);
  assert.equal($('#stock-navigation').getAttribute('aria-modal'), 'true'); assert.equal(window.document.activeElement, $('#stock-search'));
  $('#stock-search').value = 'gpy'; $('#stock-search').dispatchEvent(new window.Event('input'));
  assert.equal(press($('#stock-search')), true);
  assert.equal($('#stock-navigation').hidden, true); assert.equal($('.workspace-content').inert, false);
  assert.equal(window.document.activeElement, $('.chart-scroll')); assert.equal($('#stock-search').value, 'gpy');
  assert.equal(window.localStorage.getItem('kline30.layout.v1'), saved);
  $('#toggle-right-sidebar').click();
  assert.equal(press($('[data-close-sidebar="right"]')), true);
  assert.equal($('#chart-tools').hidden, true); assert.equal($('#stock-navigation').hidden, false);
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => $('.retry-stock'));
  assert.equal(press($('#toggle-left-sidebar')), true); assert.equal(window.document.activeElement, $('#stock-search'));
  assert.equal(press($('#stock-search')), true); assert.equal(window.document.activeElement, $('.chart-scroll'));
  window.innerWidth = 1440; window.dispatchEvent(new window.Event('resize'));
  assert.equal($('#stock-navigation').hidden, false); assert.deepEqual(ui.errors, []);
});

test('narrow sidebars open on demand, respect modal keyboard focus and retain desktop preferences', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  $('#toggle-left-sidebar').click();
  const desktop = window.localStorage.getItem('kline30.layout.v1');
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  assert.equal($('#stock-navigation').hidden, true);
  assert.equal($('#chart-tools').hidden, true);
  $('#toggle-right-sidebar').click();
  assert.equal($('#chart-tools').getAttribute('aria-modal'), 'true');
  assert.equal($('.workspace-content').inert, true);
  assert.equal(window.document.activeElement.dataset.closeSidebar, 'right');
  const key = value => window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: value, altKey: /^[a-z]$/i.test(value), bubbles: true, cancelable: true }));
  key('ArrowDown');
  assert.equal($('.stock-name h2').textContent, '股票甲');
  $('#shortcuts-enabled').checked = false;
  key('Escape');
  assert.equal($('#chart-tools').hidden, true);
  assert.equal($('.workspace-content').inert, false);
  assert.equal(window.document.activeElement.id, 'toggle-right-sidebar');
  $('#shortcuts-enabled').checked = true;
  key('/');
  assert.equal($('#stock-navigation').hidden, false);
  assert.equal(window.document.activeElement.id, 'stock-search');
  $('#stock-search').value = 'gpy'; $('#stock-search').dispatchEvent(new window.Event('input'));
  key('Enter');
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  assert.equal($('#stock-navigation').hidden, true);
  assert.equal(window.localStorage.getItem('kline30.layout.v1'), desktop);
  window.innerWidth = 1440; window.dispatchEvent(new window.Event('resize'));
  assert.equal($('#stock-navigation').hidden, true);
  assert.equal($('#chart-tools').hidden, false);
  assert.deepEqual(ui.errors, []);
});

test('volume record backgrounds stay inside the subchart through indicator changes and resizing', async t => {
  const ui = setup(t, req => {
    if (req.route !== '/api/stocks/000001') return;
    return Promise.resolve(jsonResponse({ ...stocks[0], bars: dates.flatMap((date, day) => times.map(time =>
      [date, time, 10 + day, 11 + day, 9 + day, 10.5 + day, day === 9 ? 10 : 100 + day * 10])), meta: {} }));
  }), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-record-type="volumeHigh"]') && $('.chart-svg [data-record-type="volumeLow"]'));
  function checkBounds() {
    const subTop = Number($('[data-sub-indicator]').getAttribute('y')) + 9;
    const bottom = Number($('.chart-svg').getAttribute('viewBox').split(' ')[3]) - 30;
    for (const band of window.document.querySelectorAll('.chart-svg [data-record-day]')) {
      const top = Number(band.getAttribute('y')), end = top + Number(band.getAttribute('height'));
      if (band.dataset.recordType.startsWith('volume')) {
        assert.equal(band.dataset.recordPanel, 'sub');
        assert.ok(top >= subTop && end <= bottom, `volume band outside subchart: ${top}–${end}`);
        assert.equal(top, subTop, 'volume high and low backgrounds begin at the top of the subchart');
      } else {
        assert.equal(band.dataset.recordPanel, 'price');
        assert.ok(end < subTop);
      }
    }
  }
  checkBounds();
  const band = $('[data-record-type="volumeLow"]');
  $('.sub-indicator-button[data-sub-mode="macd"]').click();
  await waitFor(() => $('[data-sub-indicator]').dataset.subIndicator === 'macd');
  assert.equal($('[data-record-type="volumeLow"]'), band); checkBounds();
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  await waitFor(() => $('.chart-svg').getAttribute('viewBox').endsWith(' 560'));
  checkBounds();
  assert.deepEqual(ui.errors, []);
});

test('first-high and first-low candle colors use the same baseline in body, wick, volume, and tooltip', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]'));
  const volumeColor = index => $(`[data-volume-bar-index="${index}"]`).getAttribute('stroke');
  const previousColor = volumeColor(1);
  const body = $('[data-candle-body-index="1"]');
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'previousClose');
  const priceRequests = () => ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  const reads = priceRequests();
  $('.candle-color-button[data-color-mode="firstHigh"]').click();
  await waitFor(() => body.dataset.colorReferenceKind === 'firstHigh');
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'firstHigh');
  assert.match($('.candle-color-rule').textContent, /其余比首根最高价/);
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).colorMode, 'firstHigh');
  assert.equal($('[data-candle-body-index="0"]').dataset.colorReferenceValue, '10');
  assert.equal(body.dataset.colorReferenceValue, '10.1');
  const paintId = body.getAttribute('fill').slice(5, -1);
  assert.equal($(`[id="${paintId}"]`).dataset.colorReferenceValue, '10.1');
  assert.equal($('[data-candle-wick-index="1"]').getAttribute('stroke'), body.getAttribute('fill'));
  assert.notEqual(volumeColor(1), previousColor);
  let rgb = [1, 3, 5].map(offset => parseInt(volumeColor(1).slice(offset, offset + 2), 16));
  assert.ok(rgb[1] > rgb[0]);
  $('[data-bar-index="1"]').dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.match($('.tooltip').textContent, /配色基准：首根最高 10.10/);
  $('.slot-toggle').click(); await waitFor(() => $('[data-bar-index="0"]').getAttribute('display') === 'none');
  assert.equal(body.dataset.colorReferenceValue, '10.1'); // A hidden first candle is still the reference.
  $('.candle-color-button[data-color-mode="firstLow"]').click();
  await waitFor(() => body.dataset.colorReferenceKind === 'firstLow');
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'firstLow');
  assert.match($('.candle-color-rule').textContent, /其余比首根最低价/);
  assert.equal(body.dataset.colorReferenceValue, '9.95');
  rgb = [1, 3, 5].map(offset => parseInt(volumeColor(1).slice(offset, offset + 2), 16));
  assert.ok(rgb[0] > rgb[1]);
  assert.equal($('[data-candle-body-index="0"]').dataset.colorReferenceKind, 'previousClose');
  $('.candle-color-button[data-color-mode="previousClose"]').click();
  await waitFor(() => body.dataset.colorReferenceKind === 'previousClose');
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'previousClose');
  assert.equal(priceRequests(), reads);
  assert.deepEqual(ui.errors, []);
});

test('previous daily high, low and open modes drive gradients, volume colors, reference lines and persisted tooltip labels', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg [data-bar-index]'));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  for (const [mode, value, label] of [['previousLow', 9.8, '昨日最低'], ['previousHigh', 10.2, '昨日最高'], ['previousOpen', 10.1, '昨日开盘']]) {
    $(`.candle-color-button[data-color-mode="${mode}"]`).click();
    await waitFor(() => $('[data-candle-body-index="0"]').dataset.colorReferenceKind === mode);
    assert.equal($(`[data-color-reference-kind="${mode}"]`).getAttribute('data-color-reference-value'), String(value));
    assert.equal($(`[data-previous-price-reference-day="${dates[0]}"]`).getAttribute('data-previous-price-reference-value'), String(value));
    assert.equal(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).colorMode, mode);
    $('[data-bar-index="0"]').dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true }));
    assert.match($('.tooltip').textContent, new RegExp(label + ' ' + value.toFixed(2)));
    const color = $('[data-volume-bar-index="0"]').getAttribute('stroke');
    assert.notEqual(color, 'var(--muted)');
    assert.equal($('[data-candle-body-index="1"]').dataset.colorReferenceKind, mode);
  }
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('period switching isolates cached views and slot choices, restores schemes and recovers from unavailable data', async t => {
  const periodTimes = period => {
    if (['day', 'week', 'month'].includes(period)) return ['15:00'];
    const rows = [];
    for (const start of [570, 780]) for (let end = start + Number(period); end <= start + 120; end += Number(period)) rows.push(`${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`);
    return rows;
  };
  let rejectMonth = false;
  const ui = setup(t, req => {
    if (req.route !== '/api/stocks/000001') return;
    const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
    if (period === 'month' && rejectMonth) return Promise.resolve(new Response(JSON.stringify({ error: '日线正在更新' }), { status: 422, headers: { 'Content-Type': 'application/json' } }));
    return Promise.resolve(jsonResponse({ ...stocks[0], bars: dates.flatMap(date => periodTimes(period).map(time => [date, time, 10, 11, 9, 10.5, 100])),
      meta: { period, adjustment: '前复权' }, previousCloses: Object.fromEntries(dates.map(date => [date, { close: 10, date: `${year}-01-02` }])) }));
  }), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const change = period => { const button = $(`.chart-period-button[data-period="${period}"]`); if (button) button.click(); else { const select = $('#fallback-chart-period'); select.value = period; select.dispatchEvent(new window.Event('change')); } };
  const reads = () => ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  $('.slot-toggle').click(); await waitFor(() => $('.slot-toggle').getAttribute('aria-pressed') === 'false');
  const initialCandle = $('[data-bar-index="0"]');
  for (const [period, count] of [['5', 48], ['15', 16], ['60', 4], ['120', 2], ['day', 1], ['week', 1], ['month', 1]]) {
    change(period);
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-period-button[aria-pressed="true"]')?.dataset.period === period);
    assert.equal(window.document.querySelectorAll('.slot-toggle').length, count);
    assert.equal($('[data-candle-body-index]').dataset.colorReferenceKind, 'previousClose');
    assert.equal($('.slot-toggle').getAttribute('aria-pressed'), 'true');
    window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key: '*', code: 'Digit8', shiftKey: true, bubbles: true, cancelable: true }));
  }
  const count = reads(); change('30');
  await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === '30');
  assert.equal(reads(), count);
  assert.equal($('[data-bar-index="0"]'), initialCandle);
  assert.equal($('.slot-toggle').getAttribute('aria-pressed'), 'false');
  change('week'); await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === 'week');
  $('.scheme-name').value = '周线研究'; $('.scheme-save').click();
  const saved = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  assert.equal(saved.settings.chart.period, 'week');
  assert.deepEqual(saved.settings.chart.selectedTimes, ['15:00']);
  change('30'); await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === '30');
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复') && $('.chart-period-button[aria-pressed="true"]')?.dataset.period === 'week');
  rejectMonth = true; change('month');
  await waitFor(() => $('.retry-stock'));
  assert.equal($('#layout-controls-home').hidden, true);
  assert.equal($('#fallback-chart-period').value, 'week');
  assert.equal($('.chart-period-button[aria-pressed="true"]').dataset.period, 'week');
  assert.equal($('.stock-load-toast').dataset.state, 'error');
  change('30');
  await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === '30');
  assert.deepEqual(ui.errors, []);
});

test('reassigned navigation keys separate cursor, zoom, stocks, timeframes and shifted slots', async t => {
  const recordDates = Array.from({ length: 32 }, (_, i) => new Date(Date.UTC(Number(year), 0, 5 + i)).toISOString().slice(0, 10));
  const ui = setup(t, req => {
    if (req.route !== '/api/stocks/000001') return;
    const period = new URL(req.url, 'http://localhost').searchParams.get('period') || '30';
    const slots = [];
    if (['day', 'week', 'month'].includes(period)) slots.push('15:00');
    else for (const start of [570, 780]) for (let end = start + Number(period); end <= start + 120; end += Number(period)) {
      slots.push(`${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`);
    }
    return jsonResponse({ ...stocks[0], bars: recordDates.flatMap(date => slots.map(time => [date, time, 10, 11, 9, 10.5, 100])), meta: { period } });
  }), { $, window } = ui;
  const press = (key, options = {}) => window.document.dispatchEvent(new window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true, ...options }));
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-svg'));
  press('ArrowRight'); assert.equal($('.chart-date-cursor').textContent, recordDates[0] + ' 10:00');
  press('ArrowRight'); assert.equal($('.chart-date-cursor').textContent, recordDates[0] + ' 10:30');
  press('ArrowUp'); await waitFor(() => $('.zoom-size').textContent === '21 / 32 天');
  press('ArrowDown'); await waitFor(() => $('.zoom-size').textContent === '32 / 32 天');
  assert.equal($('.stock-name h2').textContent, '股票甲');
  $('.range-preset[data-days="5"]').click(); await waitFor(() => $('.zoom-size').textContent === '5 / 32 天');
  press('Home'); await waitFor(() => $('.window-range').textContent.includes(recordDates[0]));
  press('PageDown', { shiftKey: true }); await waitFor(() => $('.window-range').textContent.includes(recordDates[10]));
  assert.equal($('.stock-name h2').textContent, '股票甲');
  press('PageDown'); await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  const reads = ui.requests.length;
  press('PageDown', { repeat: true }); assert.equal(ui.requests.length, reads);
  press('PageUp'); await waitFor(() => $('.stock-name h2')?.textContent === '股票甲');
  press('!', { code: 'Digit1', shiftKey: true }); await waitFor(() => $('.slot-toggle').getAttribute('aria-pressed') === 'false');
  assert.equal($('.chart-period-button[aria-pressed="true"]').dataset.period, '30');
  for (const [key, period, count] of [['1', '5', 48], ['2', '15', 16], ['3', '30', 8], ['4', '60', 4], ['5', '120', 2], ['6', 'day', 1], ['7', 'week', 1], ['8', 'month', 1]]) {
    press(key, { code: 'Digit' + key });
    await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-period-button[aria-pressed="true"]')?.dataset.period === period);
    assert.equal(window.document.querySelectorAll('.slot-toggle').length, count);
  }
  press('3'); await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === '30');
  assert.equal($('.slot-toggle').getAttribute('aria-pressed'), 'false');
  press('t'); assert.equal($('.slot-filter').open, true);
  assert.ok(window.document.activeElement.matches('.slot-toggle[aria-pressed="true"]'));
  assert.deepEqual(ui.errors, []);
});

test('daily indicator parameters, isolated timeframe drafts and overrides survive schemes and refresh', async t => {
  const ui = setup(t, allTimeframesFixture), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const change = (selector, value, type = 'change') => { $(selector).value = value; $(selector).dispatchEvent(new window.Event(type, { bubbles: true })); };
  const current = () => JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  const switchPeriod = async period => {
     $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === period && $('#app').getAttribute('aria-busy') === 'false');
  };
  assert.equal($('.sub-parameter-editor .parameter-empty').hidden, true);
  assert.ok($('[data-parameter-group="volume"]'));
  $('.main-indicator-button[data-main-mode="sma"]').click();
  $('.sub-indicator-button[data-sub-mode="macd"]').click();
  $('.parameter-edit').click();
  assert.equal($('.indicator-advanced').open, true);
  assert.equal(window.document.activeElement, $('.indicator-periods'));
  assert.equal($('.indicator-periods').value, '40,80,160,480');
  assert.match($('.parameter-source').textContent, /自动/);
  assert.match($('.sub-indicator-select option[value="macd"]').textContent, /96.*208.*72/);
  assert.match($('.sub-indicator-description').textContent, /96.*208.*72/);
  const reads = ui.requests.length;
  change('.indicator-periods', '7,11', 'input');
  change('[data-parameter-group="macd"][data-parameter-field="slow"]', '10', 'input');
  const before = JSON.stringify(current());
  $('.sub-parameter-editor .indicator-apply').click(); assert.match($('.indicator-status').textContent, /慢周期/);
  assert.equal(JSON.stringify(current()), before);
  change('[data-parameter-group="macd"][data-parameter-field="slow"]', '208', 'input');
  $('.indicator-apply').click();
  await waitFor(() => $('[data-main-indicator="sma7"]'));
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(current().periodOverrides['30'].ma.periods, [7, 11]);
  assert.equal(current().dailyParameters.ma.periods[2], 20);
  assert.match($('.parameter-source').textContent, /自定义/);
  $('[data-bar-index="79"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.tooltip').textContent, /MA7/);
  assert.match($('.sub-information-groups').textContent, /MACD.*96.*208.*72/);
  for (const [period, value] of [['5', '240,480,960,2880'], ['15', '80,160,320,960'], ['120', '10,20,40,120'], ['week', '1,2,4,12'], ['month', '1,1,1,3'], ['day', '5,10,20,60']]) {
    await switchPeriod(period);
    assert.equal($('.indicator-periods').value, value);
    assert.equal($('.parameter-reset').hidden, period === 'day');
  }
  await switchPeriod('60'); assert.equal($('.indicator-periods').value, '20,40,80,240');
  change('.indicator-periods', '9,17', 'input');
  $('[data-parameter-target="daily"]').click(); assert.equal($('.indicator-periods').value, '5,10,20,60');
  change('.indicator-periods', '10,30', 'input');
  $('[data-parameter-target="current"]').click(); assert.equal($('.indicator-periods').value, '9,17');
  await switchPeriod('30'); assert.equal($('.indicator-periods').value, '7,11');
  await switchPeriod('60'); assert.equal($('.indicator-periods').value, '9,17');
  $('.indicator-apply').click();
  assert.deepEqual(current().periodOverrides['60'].ma.periods, [9, 17]);
  $('.scheme-name').value = '多周期指标'; $('.scheme-save').click();
  const saved = current();
  $('.parameter-reset').click();
  assert.equal(current().periodOverrides['60'], undefined);
  assert.ok(current().periodOverrides['30']);
  assert.equal($('.indicator-periods').value, '20,40,80,240');
  change('.sub-indicator-select', 'rsi');
  const beforeMainBaseline = current().subPanes;
  $('[data-parameter-target="daily"]').click(); assert.equal($('.indicator-periods').value, '10,30');
  assert.match($('.indicator-timeframe-note').textContent, /清除本编辑区/);
  assert.equal($('.indicator-apply').textContent, '应用日线基准并重算全部周期');
  $('.indicator-apply').click();
  assert.deepEqual(current().dailyParameters.ma.periods, [10, 30]);
  assert.deepEqual(current().periodOverrides, {});
  assert.deepEqual(current().subPanes, beforeMainBaseline); // Applying the main baseline leaves every pane unchanged.
  $('[data-parameter-target="current"]').click(); assert.equal($('.indicator-periods').value, '40,120');
  await switchPeriod('30'); assert.equal($('.indicator-periods').value, '80,240');
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复') && $('.chart-period-button[aria-pressed="true"]')?.dataset.period === '60');
  assert.deepEqual(current().dailyParameters, saved.dailyParameters);
  assert.deepEqual(current().periodOverrides, saved.periodOverrides);
  assert.equal($('.indicator-periods').value, '9,17');
  change('.indicator-periods', '999', 'input');
  const reloaded = setup(t, allTimeframesFixture, null, savedPreferences(ui));
  await waitFor(() => reloaded.$('.chart-svg'));
  assert.equal(reloaded.$('.chart-period-button[aria-pressed="true"]').dataset.period, '60');
  assert.equal(reloaded.$('.indicator-periods').value, '9,17');
  assert.deepEqual(JSON.parse(reloaded.window.localStorage.getItem('kline30.chart-indicators.v3')).periodOverrides, saved.periodOverrides);
  assert.deepEqual(ui.errors, []); assert.deepEqual(reloaded.errors, []);
});

test('legacy indicator preferences migrate to a daily baseline and a corrupt new version falls back safely', async t => {
  const legacy = { overlays: ['sma', 'regression', 'vwma'], periods: [20], regressionPeriod: 30, regressionPeriod2: 60, vwmaPeriods: [10], subIndicator: 'rsi', colorMode: 'previousHigh' };
  const storage = { 'kline30.chart-indicators.v1': JSON.stringify(legacy), 'kline30.chart-indicators.v3': '{broken' };
  const ui = setup(t, allTimeframesFixture, null, storage), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  assert.equal($('.indicator-periods').value, '160');
  assert.equal($('.indicator-regression-period').value, '240');
  assert.equal($('.indicator-vwma-periods').value, '80');
  const migrated = JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  assert.equal(migrated.version, 4);
  assert.deepEqual(migrated.dailyParameters.ma.periods, [20]);
  assert.deepEqual(migrated.periodOverrides, {});
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v1'), JSON.stringify(legacy));
  assert.equal($('.candle-color-button[aria-pressed="true"]').dataset.colorMode, 'previousHigh');
  assert.deepEqual(ui.errors, []);
});

test('long minute lookbacks show warm-up notices and accept values beyond the old limit', async t => {
  const ui = setup(t, allTimeframesFixture), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  $('.main-indicator-select').value = 'regression'; $('.main-indicator-select').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.sub-indicator-select').value = 'trix'; $('.sub-indicator-select').dispatchEvent(new window.Event('change', { bubbles: true }));
  $(`.chart-period-button[data-period="${'5'}"]`).click();
  await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === '5' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal($('.indicator-regression-period').value, '960');
  assert.equal($('.indicator-regression-period-2').value, '2880');
  assert.match($('.indicator-legend').textContent, /历史样本不足/);
  assert.ok($('[data-sub-empty="trix"]'));
  $('.indicator-regression-period').value = '300'; $('.indicator-regression-period-2').value = '12000';
  const input = $('[data-parameter-group="trix"][data-parameter-field="period"]');
  input.value = '5'; $('[data-parameter-group="trix"][data-parameter-field="signal"]').value = '3';
  input.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  assert.equal($('[data-main-indicator="regression"]').getAttribute('d'), '');
  $('.main-parameter-editor .indicator-apply').click();
  await waitFor(() => $('[data-main-indicator="regression"]')?.getAttribute('d').startsWith('M'));
  const saved = JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  assert.deepEqual(saved.periodOverrides['5'].regression, { period: 300, period2: 12000 });
  assert.match($('.indicator-legend').textContent, /回归300/);
  assert.match($('.sub-indicator-description').textContent, /5.*3/);
  assert.deepEqual(ui.errors, []);
});

test('checkboxes keep chart shortcuts active and native sliders and text editing retain their own keys', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const press = (target, key) => {
    const event = new window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const checkbox = $('.record-enabled');
  checkbox.click(); checkbox.focus();
  assert.equal(press(checkbox, 'ArrowRight'), true);
  assert.equal($('.tooltip').dataset.pinned, 'true');
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  checkbox.focus();
  assert.equal(press(checkbox, ' '), false);
  assert.equal(press(checkbox, 'm'), true);
  assert.equal($('.main-indicator-select').value, 'sma');
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.zoom-size').textContent === '5 / 10 天');
  const slider = $('.date-slider'); slider.focus();
  for (const key of ['ArrowRight', 'ArrowUp', 'Home', 'End', 'PageDown']) assert.equal(press(slider, key), false);
  assert.equal(press(slider, 'n'), true);
  assert.equal($('.sub-indicator-select').value, 'amount');
  assert.equal(window.document.activeElement, slider);
  assert.equal(press(slider, 'Escape'), true);
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  const richText = window.document.createElement('div'); richText.setAttribute('contenteditable', 'true');
  const child = window.document.createElement('span'); richText.append(child); window.document.body.append(richText);
  const before = $('.main-indicator-select').value;
  assert.equal(press(child, 'm'), false); assert.equal($('.main-indicator-select').value, before);
  assert.equal(press($('#stock-search'), 'm'), false);
  assert.deepEqual(ui.errors, []);
});

test('mouse analysis tabs and date slider release return to chart shortcuts while keyboard navigation stays native', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const press = key => {
    const event = new window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true });
    window.document.activeElement.dispatchEvent(event); return event.defaultPrevented;
  };
  const tab = $('.analysis-tab[data-analysis="gaps"]');
  tab.focus(); tab.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }));
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(press('ArrowUp'), true);
  await waitFor(() => $('.zoom-size').textContent === '7 / 10 天');
  assert.equal(press('ArrowRight'), true);
  assert.equal($('.tooltip').dataset.pinned, 'true');
  assert.equal(press('ArrowRight', $('.chart-scroll'), { keyCode: 0, isComposing: false }), true);
  assert.equal($('.analysis-tab[aria-selected="true"]').dataset.analysis, 'gaps');
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.zoom-size').textContent === '5 / 10 天');
  const slider = $('.date-slider'); slider.focus();
  assert.equal(press('ArrowRight'), false);
  assert.equal(window.document.activeElement, slider);
  slider.dispatchEvent(new window.MouseEvent('pointerup', { bubbles: true, button: 0 }));
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(press('ArrowUp'), true);
  await waitFor(() => $('.zoom-size').textContent === '3 / 10 天');
  tab.focus(); press('ArrowRight');
  assert.equal(window.document.activeElement.dataset.analysis, 'slots');
  assert.equal(press('Escape'), true);
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(press('ArrowLeft'), true);
  assert.equal($('.analysis-tab[aria-selected="true"]').dataset.analysis, 'slots');
  assert.deepEqual(ui.errors, []);
});

test('index dropdown pointer changes and Enter confirmation restore chart keys without stealing newer focus or input keys', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const press = (target, key, type = 'keydown') => {
    const event = new window.KeyboardEvent(type, { key, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const category = $('.marker-index-category'); $('.marker-index-picker').open = true;
  category.focus(); category.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
  category.value = '沪市指数'; category.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(press($('.chart-scroll'), 'n'), true);
  assert.equal($('.sub-indicator-select').value, 'amount');
  category.focus();
  assert.equal(press(category, 'ArrowDown'), false);
  category.value = '深市指数'; category.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.activeElement, category);
  press(category, 'Enter', 'keyup');
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(press($('.chart-scroll'), 'm'), true);
  assert.equal($('.main-indicator-select').value, 'sma');
  category.focus(); category.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
  $('#stock-search').focus();
  category.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.activeElement, $('#stock-search'));
  const input = $('.indicator-periods'); input.focus(); input.value = '3,7';
  press(input, 'Enter', 'keyup'); assert.equal(window.document.activeElement, input);
  category.focus(); $('#shortcuts-enabled').checked = false;
  press(category, 'Enter', 'keyup'); assert.equal(window.document.activeElement, category);
  $('#shortcuts-enabled').checked = true;
  assert.deepEqual(ui.errors, []);
});

test('Escape exits keyboard indicator and period groups before candle navigation', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const press = key => {
    const event = new window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true });
    window.document.activeElement.dispatchEvent(event); return event.defaultPrevented;
  };
  for (const selector of ['.main-indicator-button[data-main-mode="sma"]', '.sub-indicator-button[data-sub-mode="rangeReturn"]',
    '.candle-color-button[data-color-mode="previousLow"]', '.chart-period-button[data-period="30"]']) {
    $(selector).focus(); $(selector).click();
    assert.equal(press('Escape'), true);
    assert.equal(window.document.activeElement, $('.chart-scroll'));
    assert.equal(press('ArrowRight'), true);
    assert.equal($('.tooltip').dataset.pinned, 'true');
    assert.equal($('.chart-period-button[aria-pressed="true"]').dataset.period, '30');
  }
  assert.deepEqual(ui.errors, []);
});

test('mouse indicator and period choices return to chart keys while keyboard choices keep group focus', async t => {
  const ui = setup(t, allTimeframesFixture), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const mouse = selector => { const button = $(selector); button.focus(); button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 })); };
  const press = key => window.document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true }));
  mouse('.main-indicator-button[data-main-mode="sma"]');
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  press('ArrowUp'); await waitFor(() => $('.zoom-size').textContent === '7 / 10 天');
  assert.equal($('.main-indicator-select').value, 'sma');
  mouse('.chart-period-button[data-period="day"]');
  await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === 'day' && window.document.activeElement === $('.chart-scroll'));
  press('ArrowRight');
  assert.equal($('.tooltip').dataset.pinned, 'true');
  assert.equal($('.chart-period-button[aria-pressed="true"]').dataset.period, 'day');
  $('.chart-period-button[data-period="day"]').focus(); press('ArrowRight');
  await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === 'week' && window.document.activeElement === $('.chart-period-button[data-period="week"]'));
  $('.main-indicator-button[data-main-mode="gmma"]').focus(); press('ArrowRight');
  assert.equal(window.document.activeElement.dataset.mainMode, 'regression');
  assert.equal($('.main-indicator-select').value, 'regression');
  assert.deepEqual(ui.errors, []);
});

test('pointer select choices return to the chart and Escape exits keyboard editing without applying drafts', async t => {
  const ui = setup(t, allTimeframesFixture), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const press = (target, key) => {
    const event = new window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const select = $('.main-indicator-select'); select.focus();
  select.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
  select.value = 'sma'; select.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  select.focus();
  assert.equal(press(select, 'ArrowDown'), false);
  select.value = 'ema'; select.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(window.document.activeElement, select);
  assert.equal(press(select, 'm'), false);
  assert.equal(press(select, 'Escape'), true);
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  $('.parameter-edit').click();
  const input = $('.indicator-periods'), saved = window.localStorage.getItem('kline30.chart-indicators.v3');
  input.value = '7,13'; input.dispatchEvent(new window.Event('input', { bubbles: true })); input.focus();
  assert.equal(press(input, 'ArrowRight'), false);
  assert.equal(press(input, 'Escape'), true);
  assert.equal(input.value, '7,13');
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), saved);
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  const adjustment = $('#adjustment'); adjustment.focus();
  adjustment.dispatchEvent(new window.MouseEvent('pointerdown', { bubbles: true }));
  adjustment.value = 'none'; adjustment.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && window.document.activeElement === $('.chart-scroll'));
  assert.deepEqual(ui.errors, []);
});

test('finishing a pointer period request preserves any newer editing focus', async t => {
  let release;
  const ui = setup(t, req => {
    if (req.route === '/api/stocks/000001' && new URL(req.url, 'http://localhost').searchParams.get('period') === 'day')
      return new Promise(resolve => { release = () => resolve(allTimeframesFixture(req)); });
    return allTimeframesFixture(req);
  }), { $, window } = ui;
  await waitFor(() => $('.chart-svg'));
  const button = $('.chart-period-button[data-period="day"]'); button.focus();
  button.dispatchEvent(new window.MouseEvent('click', { bubbles: true, detail: 1 }));
  await waitFor(() => release);
  $('#stock-search').focus(); $('#stock-search').value = '保留输入';
  release();
  await waitFor(() => $('.chart-period-button[aria-pressed="true"]')?.dataset.period === 'day' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal(window.document.activeElement, $('#stock-search'));
  assert.equal($('#stock-search').value, '保留输入');
  assert.deepEqual(ui.errors, []);
});

test('indicator and layout hotkeys cycle both ways and respect editing, dialogs, repeats and mobile focus', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-svg'));
  const press = (key, options = {}, target = window.document) => {
    const event = new window.KeyboardEvent('keydown', { key, altKey: /^[a-z]$/i.test(key), bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const settings = () => JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3'));
  const reads = ui.requests.filter(req => req.route === '/api/stocks/000001').length;
  press('m'); assert.equal($('.main-indicator-select').value, 'sma');
  press('m', { repeat: true }); assert.equal($('.main-indicator-select').value, 'sma');
  press('M', { shiftKey: true }); assert.equal($('.main-indicator-select').value, 'none');
  press('n'); assert.equal($('.sub-indicator-select').value, 'amount');
  press('N', { shiftKey: true }); assert.equal($('.sub-indicator-select').value, 'volume');
  press('c'); assert.equal(settings().colorMode, 'previousLow');
  press('C', { shiftKey: true }); assert.equal(settings().colorMode, 'previousClose');
  press('b'); assert.equal($('.record-enabled').checked, false);
  press('b'); assert.equal($('.record-enabled').checked, true);
  press('w'); assert.equal($('#favorite-current').getAttribute('aria-pressed'), 'true');
  press('w'); assert.equal($('#favorite-current').getAttribute('aria-pressed'), 'false');
  const saved = window.localStorage.getItem('kline30.chart-indicators.v3');
  for (const target of [$('#stock-search'), $('.main-indicator-select'), $('.indicator-periods'), $('.date-pan')]) {
    if (!target) continue;
    for (const key of ['m', 'c', '1', 'PageDown', 'o']) assert.equal(press(key, {}, target), false);
    if (target !== $('#stock-search')) assert.equal(press('ArrowUp', {}, target), false);
  }
  for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: false, ctrlKey: true }, { isComposing: true }, { keyCode: 229 }]) assert.equal(press('m', options), false);
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), saved);
  press('F1'); assert.equal($('#shortcut-help').open, true);
  press('m'); press('o'); assert.equal($('.main-indicator-select').value, 'none'); assert.equal($('#chart-tools').hidden, false);
  $('#close-shortcuts').click();
  press('q'); press('o'); assert.equal($('#stock-navigation').hidden, true); assert.equal($('#chart-tools').hidden, true);
  press('o', { repeat: true }); assert.equal($('#chart-tools').hidden, true);
  press('q'); press('o'); assert.equal($('#stock-navigation').hidden, false); assert.equal($('#chart-tools').hidden, false);
  $('#shortcuts-enabled').checked = false; press('b'); assert.equal($('.record-enabled').checked, true);
  $('#shortcuts-enabled').checked = true;
  press('v'); assert.equal($('#app').hidden, true);
  press('m'); assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), saved);
  press('v'); assert.equal($('#app').hidden, false);
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  press('o'); assert.equal($('#chart-tools').getAttribute('aria-modal'), 'true');
  assert.equal(window.document.activeElement.dataset.closeSidebar, 'right');
  press('o', {}, window.document.activeElement); assert.equal($('#chart-tools').hidden, true);
  assert.equal(window.document.activeElement.id, 'toggle-right-sidebar');
  assert.equal(ui.requests.filter(req => req.route === '/api/stocks/000001').length, reads);
  assert.deepEqual(ui.errors, []);
});

test('physical navigation works through IME while letters focus native search without changing indicators', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('.chart-svg'));
  $('.main-indicator-button[data-main-mode="sma"]').click();
  const press = (code, target = $('.chart-scroll'), options = {}) => {
    const event = new window.KeyboardEvent('keydown', { key: 'Process', code, keyCode: 229, isComposing: true, bubbles: true, cancelable: true, ...options });
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const before = window.localStorage.getItem('kline30.chart-indicators.v3');
  assert.equal(press('KeyM'), false);
  assert.equal(window.document.activeElement, $('#stock-search'));
  assert.equal($('#stock-search').value, '');
  assert.equal(press('ArrowRight'), true);
  assert.equal($('.tooltip').dataset.pinned, 'true');
  assert.equal(press('KeyC', $('.record-enabled')), false);
  assert.equal(window.localStorage.getItem('kline30.chart-indicators.v3'), before);
  for (const target of [$('#stock-search'), $('.main-indicator-select'), $('.indicator-periods')]) {
    assert.equal(press('KeyM', target), false);
    assert.equal(press('ArrowRight', target), false);
  }
  assert.equal(press('KeyM', $('.chart-scroll'), { ctrlKey: true }), false);
  $('#shortcuts-enabled').checked = false;
  assert.equal(press('KeyM'), false);
  assert.deepEqual(ui.errors, []);
});

test('keyboard control starts enabled despite old disabled preferences, can pause for the session and retains drafts when resumed', async t => {
  const ui = setup(t, undefined, null, { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, shortcutsEnabled: false }) }), { $, window } = ui;
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && $('#resume-chart-shortcuts').textContent === '键盘控制：已开启');
  assert.equal($('#shortcuts-enabled').checked, true);
  assert.equal($('#resume-chart-shortcuts').textContent, '键盘控制：已开启');
  $('#shortcuts-enabled').checked = false;
  $('#shortcuts-enabled').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('#resume-chart-shortcuts').textContent.includes('未启用'));
  $('#resume-chart-shortcuts').click();
  assert.equal($('#shortcuts-enabled').checked, true);
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  $('.main-indicator-button[data-main-mode="sma"]').click();
  $('.parameter-edit').click();
  const input = $('.indicator-periods'); input.value = '7,13'; input.focus();
  await waitFor(() => $('#resume-chart-shortcuts').textContent.includes('继续'));
  $('#resume-chart-shortcuts').click();
  assert.equal(window.document.activeElement, $('.chart-scroll'));
  assert.equal(input.value, '7,13');
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).dailyParameters.ma.periods, [5, 10, 20, 60]);
  $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  assert.equal($('.tooltip').dataset.pinned, 'true');
  $('#shortcuts-enabled').checked = false;
  $('#shortcuts-enabled').dispatchEvent(new window.Event('change', { bubbles: true }));
  const persisted = savedPreferences(ui);
  assert.equal(Object.hasOwn(JSON.parse(persisted['kline30.page-preferences.v1']), 'shortcutsEnabled'), false);
  const reloaded = setup(t, undefined, null, persisted), q = reloaded.$;
  await waitFor(() => q('#app').getAttribute('aria-busy') === 'false' && q('#resume-chart-shortcuts').textContent === '键盘控制：已开启');
  assert.equal(q('#shortcuts-enabled').checked, true);
  q('.chart-scroll').dispatchEvent(new reloaded.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  assert.equal(q('.tooltip').dataset.pinned, 'true');
  assert.deepEqual(ui.errors, []); assert.deepEqual(reloaded.errors, []);
});

test('missing 10:00 candles remain gray and short indicator history shows an explicit empty state', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? Promise.resolve(jsonResponse({ ...stocks[0],
    bars: [[dates[0], '10:30', 10, 11, 9, 10.5, 100], [dates[0], '11:00', 10.5, 12, 10, 11, 100]],
    previousCloses: { [dates[0]]: { date: `${year}-01-02`, close: 10 } }, meta: {} })) : undefined);
  const { $, window } = ui;
  await waitFor(() => $('[data-candle-body-index="0"]'));
  for (const mode of ['firstHigh', 'firstLow']) {
    $(`.candle-color-button[data-color-mode="${mode}"]`).click();
    await waitFor(() => $('[data-candle-body-index="0"]').dataset.colorReferenceKind === mode);
    assert.equal($('[data-candle-body-index="0"]').getAttribute('fill'), '#91a1b8');
    assert.equal($('[data-volume-bar-index="0"]').getAttribute('stroke'), '#91a1b8');
    assert.equal($('[data-first-bar-reference-day]'), null);
    $('[data-bar-index="0"]').dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
    assert.match($('.tooltip').textContent, /配色基准：首根.*缺失（灰色）/);
  }
  $('.sub-indicator-button[data-sub-mode="macd"]').click();
  await waitFor(() => $('[data-sub-empty="macd"]'));
  assert.match($('[data-sub-empty]').textContent, /样本不足/);
  assert.equal(window.document.querySelectorAll('[data-sub-histogram-index]').length, 0);
  assert.deepEqual(ui.errors, []);
});

test('scheme restore reads fresh catalog and prices and uses current favorites', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.stock-view') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-favorite-key="000001"]').click(); $('[data-category="favorites"]').click();
  $('.slot-toggle').click(); await waitFor(() => $('.slot-toggle').getAttribute('aria-pressed') === 'false');
  $('.range-preset[data-days="5"]').click();
  await waitFor(() => $('.zoom-size').textContent === '5 / 10 天');
  $('.scheme-name').value = '自选研究'; $('.scheme-save').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已保存'));
  $('[data-category="all"]').click(); $('[data-favorite-key="000002"]').click(); $('.show-all').click();
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  const oldReads = ui.requests.filter(r => r.route === '/api/stocks/000001').length;
  const oldCatalogReads = ui.requests.filter(r => r.route === '/api/stocks').length;
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('.stock-view'));
  assert.equal($('[data-category="favorites"]').getAttribute('aria-pressed'), 'true');
  assert.equal(window.document.querySelectorAll('.stock-nav').length, 2);
  assert.equal($('.slot-toggle').getAttribute('aria-pressed'), 'false');
  assert.equal($('.zoom-size').textContent, '5 / 10 天');
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙' && $('.zoom-size').textContent === '5 / 10 天');
  assert.equal(ui.requests.filter(r => r.route === '/api/stocks/000001').length, oldReads + 1);
  assert.equal(ui.requests.filter(r => r.route === '/api/stocks').length, oldCatalogReads + 1);
  assert.match($('#data-status').textContent, /通达信|已加载/);
  const saved = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  saved.year = String(Number(year) - 1);
  window.localStorage.setItem('kline30.research-schemes.v1', JSON.stringify([saved]));
  // A fresh store refuses an old year before applying any settings.
  const root = window.document.createElement('div'); window.document.body.appendChild(root);
  let applied = false;
  window.createResearchTools({ root, year, capture: () => ({}), validate: async () => {}, restore: async () => { applied = true; } });
  const list = root.querySelector('.scheme-list'); list.value = saved.id; list.dispatchEvent(new window.Event('change'));
  root.querySelector('.scheme-restore').click();
  await waitFor(() => root.querySelector('.scheme-status').textContent.includes('当前仅支持'));
  assert.equal(applied, false);
  assert.deepEqual(ui.errors, []);
});

test('rankings, comparison exports and index favorites use applied settings', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.stock-view'));
  $('[data-view="statistics"]').click();
  await waitFor(() => !$('#stats-results').hidden && !$('#stats-ranking-panel .export-button').disabled);
  $('#stats-ranking-panel .export-button').click();
  await waitFor(() => ui.downloads.length === 1);
  const first = ui.requests.find(r => r.route === '/api/exports/csv');
  assert.equal(first.body.type, 'market-ranking'); assert.equal(first.body.query.version, 'v1');
  $('#stats-ranking-mode').value = 'period'; $('#stats-ranking-mode').dispatchEvent(new window.Event('change'));
  await waitFor(() => $('#stats-ranking-title').textContent.includes('整段表现') && !$('#stats-ranking-panel .export-button').disabled);
  $('#stats-ranking-panel .export-button').click(); await waitFor(() => ui.downloads.length === 2);
  const second = ui.requests.filter(r => r.route === '/api/exports/csv')[1];
  assert.equal(second.body.type, 'period-ranking'); assert.equal(second.body.query.periodVersion, 'p1');
  $('#compare-run').click(); await waitFor(() => !$('#compare-output').hidden);
  $('.comparison-actions .export-button').click(); await waitFor(() => ui.downloads.length === 3);
  assert.equal(ui.requests.filter(r => r.route === '/api/exports/csv')[2].body.type, 'comparison');
  $('#stats-segment-mode').checked = true; $('#stats-segment-mode').dispatchEvent(new window.Event('change'));
  await waitFor(() => $('[data-favorite-board]'));
  const segmentReads = ui.requests.filter(r => r.route === '/api/market-stats/segments').length;
  $('[data-favorite-board]').click();
  assert.equal($('.board-favorites [data-favorite-board]').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.requests.filter(r => r.route === '/api/market-stats/segments').length, segmentReads);
  assert.equal($('.search-validation').value, 'holdout70');
  assert.deepEqual(ui.errors, []);
});
