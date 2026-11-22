const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, dates, times, stocks, year, jsonResponse, allTimeframesFixture } = require('./ui-fixture.cjs');

const keys = ['open', 'close', 'amplitude', 'high', 'low'];
const values = $ => keys.map(key => $(`[data-candle-metric="${key}"]`).textContent);
const ready = $ => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]');
const press = (ui, key, options = {}) => ui.$('.chart-scroll').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
const point = (ui, index, type = 'mousemove') => ui.$(`[data-bar-index="${index}"]`).dispatchEvent(new ui.window.MouseEvent(type, { bubbles: true, clientX: 100, clientY: 100 }));

function checkTopReadings(ui) {
  const { $, window } = ui, metrics = $('.candle-metrics'), top = $('#top-candle-metrics');
  assert.equal(top.hidden, false);
  assert.equal($('[data-top-candle-stock]').textContent, $('.stock-name h2').textContent);
  assert.ok(window.document.title.startsWith($('.stock-name h2').textContent + ' · 涨跌幅 '));
  assert.equal(top.dataset.candleAt, metrics.dataset.candleAt);
  assert.equal($('[data-top-candle-at]').textContent, metrics.dataset.candleAt || '—');
  for (const key of ['close', 'amplitude']) {
    const node = $(`[data-top-candle-metric="${key}"]`), source = $(`[data-candle-metric="${key}"]`);
    assert.equal(node.textContent, source.textContent);
    assert.equal(node.className, source.className);
    assert.ok(window.document.title.includes((key === 'close' ? '涨跌幅 ' : '振幅 ') + source.textContent));
  }
  assert.ok(window.document.title.includes(metrics.dataset.candleAt || '无可见K线'));
  assert.ok(top.title.includes(metrics.title));
}

function metricsFixture(req) {
  if (!/^\/api\/stocks\/\d{6}$/.test(req.route)) return;
  return allTimeframesFixture(req).json().then(payload => {
    const query = new URL(req.url, 'http://localhost').searchParams;
    const scale = ({ none: 1, qfq: .5, hfq: 2 })[query.get('adjust') || 'qfq'];
    const long = ['week', 'month'].includes(payload.meta.period);
    if (long) {
      const end = `${year}-01-02`, start = `${year}-01-01`;
      payload.bars = [[end, '15:00', 102, 105, 98, 99, 100], [dates.at(-1), '15:00', 103, 106, 97, 101, 100]];
      payload.periodStarts = { [end]: start, [dates.at(-1)]: dates[5] };
      payload.previousCloses = { [start]: { date: `${Number(year) - 1}-12-31`, close: 100 },
        [end]: { date: start, close: 110 }, [dates[5]]: { date: dates[4], close: 100 },
        [dates.at(-1)]: { date: dates.at(-2), close: 120 } };
    } else {
      payload.bars = payload.bars.map(row => [row[0], row[1], 102, 105, 98, 99, 100]);
      payload.previousCloses = Object.fromEntries(dates.map((date, i) => [date, { date: i ? dates[i - 1] : `${year}-01-02`, close: 100 }]));
    }
    payload.bars = payload.bars.map(row => [row[0], row[1], ...row.slice(2, 6).map(price => price * scale), row[6]]);
    for (const baseline of Object.values(payload.previousCloses)) baseline.close *= scale;
    return jsonResponse(payload);
  });
}

test('title metrics follow hovering, pinned and keyboard cursors, window changes and visible slots', async t => {
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? jsonResponse({ ...stocks[0],
    bars: dates.flatMap((date, day) => times.map((time, slot) => [date, time, 102 + day, 105 + day, 98 + day, 99 + slot, 100])),
    previousCloses: Object.fromEntries(dates.map((date, i) => [date, { date: dates[i - 1] || `${year}-01-02`, close: 100 }])) }) : undefined);
  const { $, window } = ui;
  await waitFor(() => ready($));
  const metrics = $('.candle-metrics'), latest = $('.latest').textContent;
  assert.equal(metrics.closest('header').className, 'stock-heading');
  assert.equal(metrics.dataset.candleAt, dates.at(-1) + ' 15:00');
  assert.equal($('[data-candle-cursor-date] b').textContent, dates.at(-1) + ' 15:00');
  assert.deepEqual(values($), ['+11.00%', '+6.00%', '7.00%', '+14.00%', '+7.00%']);
  checkTopReadings(ui);
  const reads = ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
  point(ui, 0);
  assert.equal(metrics.dataset.candleAt, dates[0] + ' 10:00');
  assert.equal($('[data-candle-cursor-date] b').textContent, dates[0] + ' 10:00');
  assert.deepEqual(values($), ['+2.00%', '-1.00%', '7.00%', '+5.00%', '-2.00%']);
  assert.deepEqual(keys.map(key => $(`[data-candle-metric="${key}"]`).className), ['up', 'down', 'flat', 'up', 'down']);
  assert.match(metrics.title, new RegExp(dates[0] + ' 10:00'));
  assert.match(metrics.title, /基准收盘价 100/);
  assert.match(metrics.title, new RegExp(`${year}-01-02`));
  assert.equal($('.latest').textContent, latest);
  checkTopReadings(ui);
  point(ui, 0, 'click'); point(ui, 1);
  $('.chart-svg').dispatchEvent(new window.MouseEvent('mouseleave'));
  assert.equal(metrics.dataset.candleIndex, '0');
  press(ui, 'ArrowRight'); assert.equal(metrics.dataset.candleIndex, '1');
  assert.equal(values($)[1], '0.00%');
  checkTopReadings(ui);
  window.document.dispatchEvent(new window.Event('visibilitychange'));
  checkTopReadings(ui);
  $('.tooltip-close').click();
  assert.equal(metrics.dataset.candleAt, dates.at(-1) + ' 15:00');
  checkTopReadings(ui);
  point(ui, 0); $('.chart-svg').dispatchEvent(new window.MouseEvent('mouseleave'));
  assert.equal(metrics.dataset.candleAt, dates.at(-1) + ' 15:00');
  $('.range-preset[data-days="1"]').click();
  await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  press(ui, 'Home', { ctrlKey: true });
  assert.equal(metrics.dataset.candleAt, dates[0] + ' 10:00');
  press(ui, 'ArrowRight'); assert.equal(metrics.dataset.candleAt, dates[0] + ' 10:30');
  press(ui, 'Escape'); assert.equal(metrics.dataset.candleAt, dates[0] + ' 15:00');
  window.document.querySelectorAll('.slot-toggle')[times.indexOf('15:00')].click();
  await waitFor(() => metrics.dataset.candleAt === dates[0] + ' 14:30');
  $('.hide-all').click();
  await waitFor(() => metrics.dataset.candleAt === '');
  assert.equal($('[data-candle-cursor-date] b').textContent, '—');
  assert.deepEqual(values($), keys.map(() => '—'));
  assert.match(metrics.title, /没有可见K线/);
  checkTopReadings(ui);
  $('.show-all').click(); await waitFor(() => metrics.dataset.candleAt === dates[0] + ' 15:00');
  $('.candle-color-button[data-color-mode="todayOpen"]').click();
  await waitFor(() => $('[data-candle-body-index]').dataset.colorReferenceKind === 'todayOpen');
  assert.equal(metrics.dataset.candleBaseline, '100');
  assert.equal(ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length, reads);
  assert.deepEqual(ui.errors, []);
});

test('all periods and adjustments use matching daily or actual period-start baselines, including the year boundary', async t => {
  const ui = setup(t, metricsFixture), { $, window } = ui;
  await waitFor(() => ready($));
  for (const adjustment of ['none', 'qfq', 'hfq']) {
    $('#adjustment').value = adjustment; $('#adjustment').dispatchEvent(new window.Event('change'));
    for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month']) {
      await waitFor(() => ready($));
      $(`.chart-period-button[data-period="${period}"]`).click();
      await waitFor(() => ready($) && $('.chart-period-button[aria-pressed="true"]').dataset.period === period);
      press(ui, 'Home', { ctrlKey: true });
      assert.deepEqual(values($), ['+2.00%', '-1.00%', '7.00%', '+5.00%', '-2.00%'], `${adjustment}/${period}`);
      assert.equal($('.candle-metrics').dataset.candleBaseline, String(({ none: 1, qfq: .5, hfq: 2 })[adjustment] * 100));
      checkTopReadings(ui);
      if (['week', 'month'].includes(period)) assert.match($('.candle-metrics').title, new RegExp(`${Number(year) - 1}-12-31`));
    }
  }
  assert.deepEqual(ui.errors, []);
});

test('missing or invalid baselines stay unknown and tiny rounded changes display neutral zero without a sign', async t => {
  const baselines = [undefined, null, 0, -1, '100', 100, 100];
  const ui = setup(t, req => req.route === '/api/stocks/000001' ? jsonResponse({ ...stocks[0], meta: { period: 'day' },
    bars: baselines.map((baseline, i) => [dates[i], '15:00', i === 5 ? 100.004 : 100, i === 5 ? 100.004 : 100,
      i === 5 ? 99.996 : 100, i === 5 ? 99.996 : 100, 100]),
    previousCloses: Object.fromEntries(baselines.map((close, i) => [dates[i], { date: dates[i - 1] || `${year}-01-02`, close }])) }) : undefined), { $ } = ui;
  await waitFor(() => ready($));
  for (let i = 0; i < 5; i++) {
    point(ui, i);
    assert.deepEqual(values($), keys.map(() => '—'));
    assert.equal($('.candle-metrics').dataset.candleBaseline, '');
    assert.match($('.candle-metrics').title, /基准缺失/);
    checkTopReadings(ui);
  }
  point(ui, 5);
  assert.deepEqual(values($), ['0.00%', '0.00%', '0.01%', '0.00%', '0.00%']);
  assert.ok(keys.every(key => $(`[data-candle-metric="${key}"]`).className === 'flat'));
  checkTopReadings(ui);
  point(ui, 6); assert.deepEqual(values($), keys.map(() => '0.00%'));
  assert.deepEqual(ui.errors, []);
});

test('failed and empty stock loads and stale replies keep title readings attached to the chart actually displayed', async t => {
  let mode = 'error', stale;
  const ui = setup(t, req => req.route === '/api/stocks/000002'
    ? mode === 'error' ? new Response(JSON.stringify({ error: '测试失败' }), { status: 500 })
      : mode === 'empty' ? jsonResponse({ ...stocks[1], bars: [], meta: {} }) : new Promise(resolve => { stale = { req, resolve }; })
    : metricsFixture(req)), { $ } = ui;
  await waitFor(() => ready($));
  const original = $('.stock-view'), expected = values($);
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-load-toast').dataset.state === 'error' && ready($));
  assert.equal($('.stock-view'), original); assert.deepEqual(values($), expected);
  checkTopReadings(ui);
  assert.equal($('.stock-load-toast').hidden, false);
  mode = 'pending'; $('.retry-stock').click(); await waitFor(() => stale);
  $('.stock-nav[data-key="000001"]').click(); await waitFor(() => ready($));
  assert.equal(stale.req.signal.aborted, true);
  stale.resolve(metricsFixture(stale.req));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal($('.stock-view'), original); assert.deepEqual(values($), expected);
  checkTopReadings(ui);
  mode = 'empty'; $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-view').stockData.key === '000002' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal($('.candle-metrics'), null);
  assert.equal($('#top-candle-metrics').hidden, true);
  assert.doesNotMatch(ui.window.document.title, /涨跌幅|振幅/);
  $('.stock-nav[data-key="000001"]').click(); await waitFor(() => ready($));
  assert.equal($('.stock-view'), original); assert.deepEqual(values($), expected);
  checkTopReadings(ui);
  assert.deepEqual(ui.errors, []);
});

test('top readings are shared by chart and trading and cleared outside candle views', async t => {
  const ui = setup(t, metricsFixture), { $ } = ui;
  ui.window.HTMLCanvasElement.prototype.getContext = () => null;
  await waitFor(() => ready($));
  for (const view of ['trading', 'statistics', 'chart', 'quotes', 'chart', 'comparison', 'chart']) {
    $(`[data-view="${view}"]`).click();
    await waitFor(() => ui.window.document.body.dataset.workspaceView === view);
    if (['chart', 'trading'].includes(view)) checkTopReadings(ui);
    else {
      assert.equal($('#top-candle-metrics').hidden, true);
      assert.equal($('#top-candle-metrics').dataset.candleAt, '');
      assert.doesNotMatch(ui.window.document.title, /涨跌幅|振幅/);
    }
  }
  assert.deepEqual(ui.errors, []);
});

function loadingClock(window) {
  const nativeSet = window.setTimeout.bind(window), nativeClear = window.clearTimeout.bind(window), timers = new Map();
  let now = 0, id = -1;
  window.setTimeout = (callback, delay, ...args) => {
    if (delay !== 300) return nativeSet(callback, delay, ...args);
    const timer = id--; timers.set(timer, { at: now + delay, callback: () => callback(...args) }); return timer;
  };
  window.clearTimeout = timer => { if (timer < 0) timers.delete(timer); else nativeClear(timer); };
  return milliseconds => {
    now += milliseconds;
    for (const [timer, task] of timers) if (task.at <= now) { timers.delete(timer); task.callback(); }
  };
}

test('loading appears only after 300ms, fast or cached switches never flash, and errors appear immediately', async t => {
  const loads = [];
  const ui = setup(t, req => req.route === '/api/stocks/000002' ? new Promise(resolve => loads.push({ req, resolve })) : metricsFixture(req)), { $, window } = ui;
  await waitFor(() => ready($));
  const advance = loadingClock(window), toast = $('.stock-load-toast');
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => loads.length === 1);
  assert.equal($('#app').getAttribute('aria-busy'), 'true');
  advance(299); assert.equal(toast.hidden, true);
  advance(1); assert.equal(toast.hidden, false); assert.match(toast.textContent, /正在加载股票乙/);
  loads[0].resolve(new Response(JSON.stringify({ error: '慢请求失败' }), { status: 500 }));
  await waitFor(() => toast.dataset.state === 'error' && ready($));
  assert.equal(toast.hidden, false);
  $('.retry-stock').click(); await waitFor(() => loads.length === 2);
  advance(100); assert.equal(toast.hidden, true);
  loads[1].resolve(new Response(JSON.stringify({ error: '快速失败立即显示' }), { status: 500 }));
  await waitFor(() => toast.dataset.state === 'error' && ready($));
  assert.equal(toast.hidden, false); assert.match(toast.textContent, /快速失败立即显示/);
  advance(300); assert.equal(toast.dataset.state, 'error');
  $('.retry-stock').click(); await waitFor(() => loads.length === 3);
  advance(299); assert.equal(toast.hidden, true);
  loads[2].resolve(metricsFixture(loads[2].req));
  await waitFor(() => ready($) && $('.stock-name h2').textContent === stocks[1].name);
  assert.equal(toast.hidden, true); advance(500); assert.equal(toast.hidden, true);
  $('.stock-nav[data-key="000001"]').click(); await waitFor(() => ready($));
  advance(500); assert.equal(toast.hidden, true);
  assert.equal(loads.length, 3);
  assert.deepEqual(ui.errors, []);
});

test('superseded loading timers and late responses cannot reveal or replace the current cached stock', async t => {
  let stale;
  const ui = setup(t, req => req.route === '/api/stocks/000002' ? new Promise(resolve => { stale = { req, resolve }; }) : metricsFixture(req)), { $, window } = ui;
  await waitFor(() => ready($));
  const advance = loadingClock(window), view = $('.stock-view'), expected = values($);
  $('.stock-nav[data-key="000002"]').click(); await waitFor(() => stale);
  advance(299); assert.equal($('.stock-load-toast').hidden, true);
  $('.stock-nav[data-key="000001"]').click(); await waitFor(() => ready($));
  assert.equal(stale.req.signal.aborted, true);
  advance(500); assert.equal($('.stock-load-toast').hidden, true);
  stale.resolve(metricsFixture(stale.req));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal($('.stock-view'), view); assert.deepEqual(values($), expected);
  assert.equal($('.stock-load-toast').hidden, true);
  assert.deepEqual(ui.errors, []);
});
