const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, year } = require('./ui-fixture.cjs');
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const wheelTimes = new WeakMap();
const wheel = async (ui, deltaY, options = {}) => {
  const event = new ui.window.WheelEvent('wheel', { deltaY, clientX: 600, bubbles: true, cancelable: true, ...options });
  // Rendering under parallel test load must not turn one gesture into separate timed gestures.
  const timeStamp = (wheelTimes.get(ui) || 0) + 16;
  wheelTimes.set(ui, timeStamp); Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  ui.$('.chart-scroll').dispatchEvent(event);
  await frame(ui);
  return event.defaultPrevented;
};
const start = ui => Number(ui.$('.date-slider').value);
const ready = ui => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false';

test('Shift wheel moves both ways at one observed date on minute, day, week and month charts without zoom or requests', async t => {
  for (const period of ['30', 'day', 'week', 'month']) {
    const ui = setup(t, allTimeframesFixture, null, {
      'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', adjustment: 'none', period })
    });
    await waitFor(() => ready(ui));
    ui.$('.range-preset[data-days="1"]').click(); await frame(ui);
    const reads = ui.requests.length, last = start(ui);
    const count = ui.$('.stock-view').getDateWindow().count;
    assert.equal(count, 1);
    assert.equal(await wheel(ui, -40, { shiftKey: true }), true);
    assert.equal(start(ui), last - 1);
    assert.equal(await wheel(ui, 0, { shiftKey: true, deltaX: -40 }), true, 'browser horizontal Shift deltas work too');
    assert.equal(start(ui), last - 2);
    await wheel(ui, 3, { shiftKey: true, deltaMode: 1 });
    assert.equal(start(ui), last - 1);
    await wheel(ui, 40, { shiftKey: true });
    assert.equal(start(ui), last);
    await wheel(ui, 4000, { shiftKey: true });
    assert.equal(start(ui), last, 'stop at newest loaded date');
    await wheel(ui, -4000, { shiftKey: true });
    assert.equal(start(ui), 0, 'stop at earliest loaded date');
    assert.equal(ui.$('.stock-view').getDateWindow().count, count);
    assert.equal(ui.requests.length, reads);
    assert.match(ui.$('.chart-help').textContent, /Shift\+滚轮横移/);
    assert.deepEqual(ui.errors, []);
  }
});

test('Shift wheel accumulates small deltas separately from native horizontal scrolling and Ctrl zoom', async t => {
  const ui = setup(t, allTimeframesFixture, null);
  await waitFor(() => ready(ui));
  ui.$('.range-preset[data-days="5"]').click(); await frame(ui);
  const original = start(ui), count = ui.$('.stock-view').getDateWindow().count;
  assert.equal(await wheel(ui, -120), false);
  assert.equal(start(ui), original);
  for (let i = 0; i < 3; i++) await wheel(ui, -10, { shiftKey: true });
  assert.equal(start(ui), original);
  await wheel(ui, -10, { shiftKey: true });
  assert.equal(start(ui), original - 1);
  await wheel(ui, 0, { deltaX: -30 });
  assert.equal(start(ui), original - 1);
  await wheel(ui, -20, { shiftKey: true });
  assert.equal(start(ui), original - 1, 'native pan residue does not become a Shift step');
  await wheel(ui, -20, { shiftKey: true });
  assert.equal(start(ui), original - 2);
  assert.equal(ui.$('.stock-view').getDateWindow().count, count);
  assert.equal(await wheel(ui, 60, { ctrlKey: true, shiftKey: true }), true);
  assert.ok(ui.$('.stock-view').getDateWindow().count > count, 'Ctrl retains zoom priority');
  assert.deepEqual(ui.errors, []);
});
