const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, stocks, year, jsonResponse, allTimeframesFixture } = require('./ui-fixture.cjs');

function press(ui, key, options = {}, target = ui.$('#stock-search')) {
  const event = new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

test('search arrows switch filtered stocks while preserving focus, query and chart zoom', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  const search = $('#stock-search');
  search.value = 'gp'; search.dispatchEvent(new window.Event('input')); search.focus();
  const zoom = $('.zoom-size').textContent;
  const reads = () => ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
  const initialReads = reads();
  assert.equal(press(ui, 'ArrowUp'), true);
  assert.equal(reads(), initialReads);
  for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true },
    { isComposing: true }, { keyCode: 229 }, { key: 'Process', code: 'ArrowDown' }]) {
    assert.equal(press(ui, 'ArrowDown', options), false);
  }
  assert.equal(press(ui, 'ArrowDown', {}, $('#group-search')), false);
  $('#shortcuts-enabled').checked = false;
  assert.equal(press(ui, 'ArrowDown'), false); $('#shortcuts-enabled').checked = true;
  $('#show-shortcuts').click();
  assert.equal(press(ui, 'ArrowDown'), false); $('#close-shortcuts').click(); search.focus();
  assert.equal(reads(), initialReads);
  assert.equal(press(ui, 'ArrowDown'), true);
  assert.equal(press(ui, 'ArrowDown', { repeat: true }), true);
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙' && $('#app').getAttribute('aria-busy') === 'false');
  assert.equal(window.document.activeElement, search);
  assert.equal(search.value, 'gp'); assert.equal($('.zoom-size').textContent, zoom);
  assert.equal(reads(), initialReads + 1);
  assert.equal(press(ui, 'ArrowDown'), true); assert.equal(reads(), initialReads + 1);
  assert.equal(press(ui, 'ArrowUp'), true);
  await waitFor(() => $('.stock-name h2')?.textContent === '股票甲');
  search.value = 'gpy'; search.dispatchEvent(new window.Event('input'));
  press(ui, 'ArrowDown'); await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  press(ui, 'ArrowUp'); assert.equal($('.stock-name h2').textContent, '股票乙');
  search.value = 'no-match'; search.dispatchEvent(new window.Event('input'));
  const filteredReads = reads();
  for (const key of ['ArrowUp', 'ArrowDown']) assert.equal(press(ui, key), true);
  assert.equal(reads(), filteredReads); assert.equal(window.document.activeElement, search);
  assert.equal(search.value, 'no-match'); assert.deepEqual(ui.errors, []);
});

test('search arrows cross stock pages in both directions', async t => {
  const catalog = Array.from({ length: 62 }, (_, index) => {
    const key = String(index + 1).padStart(6, '0');
    return { ...stocks[0], key, code: key + '.SZ', name: '股票' + key };
  });
  const ui = setup(t, req => {
    if (req.route === '/api/stocks') return jsonResponse({ stocks: catalog, meta: {} });
    if (/^\/api\/stocks\/\d{6}$/.test(req.route)) return jsonResponse({
      ...catalog.find(stock => stock.key === req.route.split('/')[3]), bars: [], meta: {}
    });
  }, null, { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000060', period: '30', adjustment: 'qfq', view: 'chart' }) });
  const { $, window } = ui;
  await waitFor(() => $('.stock-view')?.stockData.key === '000060' && $('#app').getAttribute('aria-busy') === 'false');
  const search = $('#stock-search');
  search.value = 'gp'; search.dispatchEvent(new window.Event('input')); search.focus();
  assert.equal(press(ui, 'ArrowDown'), true);
  await waitFor(() => $('.stock-view')?.stockData.key === '000061');
  assert.equal($('#nav-page').textContent, '2 / 2');
  assert.equal($('.stock-nav[aria-current="true"]').dataset.key, '000061');
  assert.equal(press(ui, 'ArrowUp'), true);
  await waitFor(() => $('.stock-view')?.stockData.key === '000060');
  assert.equal($('#nav-page').textContent, '1 / 2');
  assert.equal($('.stock-nav[aria-current="true"]').dataset.key, '000060');
  assert.equal(window.document.activeElement, search); assert.equal(search.value, 'gp');
  assert.deepEqual(ui.errors, []);
});

test('search arrows keep the mobile drawer open in chart and trading views, while Enter still closes it', async t => {
  const ui = setup(t), { $, window } = ui;
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  for (const view of ['chart', 'trading']) {
    $(`[data-view="${view}"]`).click();
    press(ui, '/', {}, $('.chart-scroll'));
    const search = $('#stock-search');
    search.value = 'gp'; search.dispatchEvent(new window.Event('input'));
    for (const [key, name] of [['ArrowDown', '股票乙'], ['ArrowUp', '股票甲']]) {
      assert.equal(press(ui, key), true);
      await waitFor(() => $('.stock-name h2')?.textContent === name && $('#app').getAttribute('aria-busy') === 'false');
      assert.equal($('#stock-navigation').hidden, false);
      assert.equal($('#stock-navigation').getAttribute('aria-modal'), 'true');
      assert.equal(window.document.activeElement, search); assert.equal(search.value, 'gp');
      assert.equal(window.document.body.dataset.workspaceView, view);
    }
    press(ui, 'Enter');
    assert.equal($('#stock-navigation').hidden, true);
  }
  assert.deepEqual(ui.errors, []);
});

test('search arrows cancel a pending stock selection without losing search focus', async t => {
  let pending;
  const ui = setup(t, req => req.route === '/api/stocks/000002'
    ? new Promise(resolve => { pending = { req, resolve }; }) : undefined), { $, window } = ui;
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  const search = $('#stock-search'); search.focus();
  press(ui, 'ArrowDown'); await waitFor(() => pending);
  press(ui, 'ArrowUp');
  assert.equal(pending.req.signal.aborted, true);
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false');
  pending.resolve(allTimeframesFixture(pending.req));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal($('.stock-name h2').textContent, '股票甲');
  assert.equal(window.document.activeElement, search); assert.deepEqual(ui.errors, []);
});
