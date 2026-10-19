const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, dates, jsonResponse, savedPreferences } = require('./ui-fixture.cjs');

function playbackClock(window) {
  let nextId = 0;
  const timers = new Map();
  window.setInterval = (callback, delay) => {
    const id = ++nextId; timers.set(id, { callback, delay }); return id;
  };
  window.clearInterval = id => timers.delete(id);
  return {
    timers,
    tick() { for (const { callback } of [...timers.values()]) callback(); },
    current() { assert.equal(timers.size, 1); return [...timers.values()][0]; }
  };
}

async function ready(ui) {
  await waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false');
}

test('playback starts at the visible first candle, updates information, pauses and resumes without market requests', async t => {
  const ui = setup(t, allTimeframesFixture, null), { $, window } = ui;
  await ready(ui);
  const clock = playbackClock(window), requests = ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
  $('[data-playback-toggle]').click();
  assert.equal($('[data-cursor-date]').dataset.cursorDate, dates[0]);
  assert.equal($('[data-cursor-date]').dataset.cursorTime, '10:00');
  assert.equal(clock.current().delay, 1000);
  clock.tick();
  assert.equal($('[data-cursor-date]').dataset.cursorTime, '10:30');
  assert.match($('.tooltip-heading').textContent, /10:30/);
  assert.match($('.sub-legend-date').textContent, /10:30/);
  const lateTick = clock.current().callback;
  $('[data-playback-toggle]').click();
  assert.equal(clock.timers.size, 0);
  lateTick();
  assert.equal($('[data-cursor-date]').dataset.cursorTime, '10:30');
  assert.equal($('[data-playback-toggle]').textContent, '继续播放');
  $('[data-playback-toggle]').click(); clock.tick();
  assert.equal($('[data-cursor-date]').dataset.cursorTime, '11:00');
  $('.tooltip-close').click();
  assert.equal(clock.timers.size, 0);
  assert.equal($('[data-cursor-date]').getAttribute('display'), 'none');
  $('[data-playback-toggle]').click();
  assert.equal($('[data-cursor-date]').dataset.cursorTime, '10:00');
  assert.equal(ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length, requests);
  assert.deepEqual(ui.errors, []);
});

test('playback crosses window boundaries while preserving window width and skipping hidden slots', async t => {
  const ui = setup(t, allTimeframesFixture, null), { $, window } = ui;
  await ready(ui);
  const clock = playbackClock(window), card = $('.stock-view');
  $('.hide-all').click();
  [...card.querySelectorAll('.slot-toggle')].find(button => button.textContent.startsWith('15:00')).click();
  card.setDateWindow(0, 2);
  await waitFor(() => card.getDateWindow().startIndex === 0 && $('.visible-count').textContent.startsWith('1 /'));
  $('[data-playback-toggle]').click();
  assert.equal($('[data-cursor-date]').dataset.cursorTime, '15:00');
  clock.tick(); clock.tick();
  assert.equal($('[data-cursor-date]').dataset.cursorDate, dates[2]);
  assert.equal(card.getDateWindow().startIndex, 1);
  assert.equal(card.getDateWindow().count, 2);
  assert.match($('[data-playback-status]').textContent, /3\/10根/);
  for (let i = 0; i < 10; i++) clock.tick();
  assert.equal($('[data-cursor-date]').dataset.cursorDate, dates.at(-1));
  assert.equal(clock.timers.size, 0);
  assert.equal($('[data-playback-toggle]').textContent, '重新播放');
  assert.match($('[data-playback-status]').textContent, /播放完成/);
  assert.equal(card.getDateWindow().startIndex, 8);
  assert.deepEqual(ui.errors, []);
});

test('speed changes replace the timer, remember the preference, and restart from the current window', async t => {
  const ui = setup(t, allTimeframesFixture, null), { $, window } = ui;
  await ready(ui);
  const clock = playbackClock(window);
  $('.stock-view').focusBar(3);
  $('[data-playback-toggle]').click();
  const oldTick = clock.current().callback;
  $('[data-playback-speed]').value = '4';
  $('[data-playback-speed]').dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.equal(clock.current().delay, 250);
  oldTick();
  assert.equal($('[data-cursor-date]').dataset.cursorTime, '11:30');
  clock.tick();
  assert.equal($('[data-cursor-date]').dataset.cursorTime, '13:30');
  assert.equal(window.localStorage.getItem('kline30.playback-speed.v1'), '4');
  $('[data-playback-restart]').click();
  assert.equal($('[data-cursor-date]').dataset.cursorDate, dates[0]);
  assert.equal($('[data-cursor-date]').dataset.cursorTime, '10:00');
  assert.equal(clock.timers.size, 1);
  const reopened = setup(t, allTimeframesFixture, null, savedPreferences(ui));
  await ready(reopened);
  assert.equal(reopened.$('[data-playback-speed]').value, '4');
  assert.equal(reopened.$('[data-playback-toggle]').getAttribute('aria-pressed'), 'false');
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
});

test('stock switches and failed loads stop old timers; cached charts return paused', async t => {
  let rejectNext = false;
  const ui = setup(t, req => rejectNext && req.route === '/api/stocks/000002'
    ? Promise.reject(new Error('测试行情失败')) : allTimeframesFixture(req), null);
  const { $, window } = ui;
  await ready(ui);
  const clock = playbackClock(window);
  $('[data-playback-toggle]').click();
  const lateTick = clock.current().callback;
  rejectNext = true;
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('[data-dismiss-stock-load]') && $('#app').getAttribute('aria-busy') === 'false');
  lateTick();
  assert.equal(clock.timers.size, 0);
  assert.equal($('.stock-view').stockData.key, '000001');
  assert.equal($('[data-playback-toggle]').getAttribute('aria-pressed'), 'false');
  rejectNext = false;
  $('[data-dismiss-stock-load]').click();
  $('.stock-nav[data-key="000002"]').click(); await ready(ui);
  await waitFor(() => $('.stock-view').stockData.key === '000002');
  $('.stock-nav[data-key="000001"]').click();
  await waitFor(() => $('.stock-view').stockData.key === '000001' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal(clock.timers.size, 0);
  assert.equal($('[data-playback-toggle]').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(ui.errors, []);
});

test('manual navigation, hidden tabs, page exit and view changes pause playback', async t => {
  const ui = setup(t, allTimeframesFixture, null), { $, window } = ui;
  await ready(ui);
  const clock = playbackClock(window);
  $('[data-playback-toggle]').click();
  window.document.body.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  assert.equal(clock.timers.size, 0);
  assert.equal($('[data-cursor-date]').dataset.cursorTime, '10:30');
  $('[data-playback-toggle]').click();
  Object.defineProperty(window.document, 'visibilityState', { configurable: true, value: 'hidden' });
  window.document.dispatchEvent(new window.Event('visibilitychange'));
  assert.equal(clock.timers.size, 0);
  Object.defineProperty(window.document, 'visibilityState', { configurable: true, value: 'visible' });
  window.document.dispatchEvent(new window.Event('visibilitychange'));
  assert.equal(clock.timers.size, 0);
  $('[data-playback-toggle]').click(); window.dispatchEvent(new window.Event('pagehide'));
  assert.equal(clock.timers.size, 0);
  $('[data-playback-toggle]').click(); $('[data-view="trading"]').click();
  assert.equal(clock.timers.size, 0);
  assert.equal($('[data-cursor-date]').getAttribute('display'), 'none');
  $('[data-playback-toggle]').click();
  assert.equal($('[data-cursor-date]').dataset.cursorTime, '10:00');
  clock.tick();
  assert.equal($('[data-cursor-date]').dataset.cursorTime, '10:30');
  $('[data-view="statistics"]').click();
  assert.equal(clock.timers.size, 0);
  assert.deepEqual(ui.errors, []);
});

test('period changes and rise/fall segments play the current timeframe without conflating same-day endpoints', async t => {
  const ui = setup(t, allTimeframesFixture, null), { $, window } = ui;
  await ready(ui);
  const clock = playbackClock(window);
  $('[data-playback-toggle]').click();
  $('.chart-period-button[data-period="day"]').click(); await ready(ui);
  await waitFor(() => $('.stock-view').stockData.meta.period === 'day');
  assert.equal(clock.timers.size, 0);
  $('[data-cycle-toggle]').click(); await ready(ui);
  await waitFor(() => $('.stock-view').stockData.meta.period === 'cycle');
  $('[data-playback-toggle]').click();
  assert.equal($('[data-cursor-date]').dataset.cursorDate, dates[0]);
  assert.match($('[data-cycle-reading]').textContent, /1根日线/);
  clock.tick();
  assert.equal($('[data-cursor-date]').dataset.cursorDate, dates.at(-1));
  assert.match($('[data-cycle-reading]').textContent, /9根日线/);
  assert.equal(clock.timers.size, 0);
  assert.match($('[data-playback-status]').textContent, /播放完成/);
  assert.deepEqual(ui.errors, []);
});

test('empty displayed slots and a single candle never start an endless timer or fabricate bars', async t => {
  const ui = setup(t, allTimeframesFixture, null), { $, window } = ui;
  await ready(ui);
  const clock = playbackClock(window);
  $('.hide-all').click();
  await waitFor(() => $('[data-playback-toggle]').disabled);
  $('[data-playback-toggle]').click();
  assert.equal(clock.timers.size, 0);
  assert.match($('[data-playback-status]').textContent, /无可播放K线/);
  const single = setup(t, req => req.route === '/api/stocks/000001'
    ? jsonResponse({ key: '000001', name: '单根行情', code: '000001.SZ', bars: [[dates[0], '10:00', 10, 11, 9, 10, 100]] }) : undefined, null,
  { 'kline30.playback-speed.v1': 'invalid' });
  await ready(single);
  const singleClock = playbackClock(single.window);
  single.$('[data-playback-toggle]').click();
  assert.equal(singleClock.timers.size, 0);
  assert.equal(single.$('[data-playback-speed]').value, '1');
  assert.match(single.$('[data-playback-status]').textContent, /播放完成 · 1\/1根/);
  assert.equal(single.$('[data-cursor-date]').dataset.cursorTime, '10:00');
  assert.deepEqual([...ui.errors, ...single.errors], []);
});
