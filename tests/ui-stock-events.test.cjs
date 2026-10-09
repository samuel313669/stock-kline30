const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, referenceFixture, dates, year, stocks } = require('./ui-fixture.cjs');
const storage = { 'kline30.stock-event-markers.v1': JSON.stringify({ enabled: true, up: true, down: true }) };
const event = (id, key = '000001', changes = {}) => ({ id, key, annDate: dates[0], publishedAt: dates[0] + ' 18:00:00',
  precision: 'time', title: '签订重大合同 ' + id, autoDirection: 'bullish', direction: 'bullish', major: true,
  reason: '重大合同', url: 'https://example.com/notice.pdf', hidden: false, corrected: false, note: '', ...changes });
const job = (key, events, changes = {}) => ({ id: 'job-' + key, key, status: 'complete', events, processed: 1, total: 1,
  coverageComplete: true, lastUpdated: `${year}-01-14T16:00:00+08:00`, ...changes });
function canvas(window) {
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  window.HTMLCanvasElement.prototype.getContext = () => drawing;
}

test('late polling preserves saved corrections for multiple events and newer reads accept service updates', async t => {
  let records = [event('one'), event('two')], release;
  const ui = setup(t, req => {
    if (req.route === '/api/stock-events/jobs') return jsonResponse(job(req.body.key, records, req.body.refresh ? {} : { status: 'running', processed: 0, coverageComplete: false }));
    if (req.route === '/api/stock-events/jobs/job-000001') {
      const stale = records.map(row => ({ ...row, title: '轮询补充的公告标题 ' + row.id }));
      return new Promise(resolve => { release = () => resolve(jsonResponse(job('000001', stale))); });
    }
    if (req.route.endsWith('/override')) {
      const id = req.route.split('/')[3], original = records.find(row => row.id === id);
      const corrected = { ...original, ...req.body, overrideDirection: req.body.direction, corrected: true };
      records = records.map(row => row.id === id ? corrected : row); return jsonResponse(corrected);
    }
    return referenceFixture(req);
  }, null, storage);
  const { $, window } = ui;
  await waitFor(() => release);
  for (const id of ['one', 'two']) {
    $('[data-stock-event-edit="' + id + '"]').click();
    $('select[data-stock-event-direction]').value = 'bearish'; $('[data-stock-event-hidden]').checked = id === 'one';
    $('[data-stock-event-note]').value = '已核对 ' + id;
    $('[data-stock-event-editor]').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(() => $('[data-stock-event-save-status]').textContent.includes('已保存'));
  }
  const reads = ui.requests.length; release();
  await waitFor(() => $('[data-stock-event-row="one"]').textContent.includes('轮询补充的公告标题'));
  for (const id of ['one', 'two']) {
    const row = $('[data-stock-event-row="' + id + '"]');
    assert.match(row.textContent, /重大利空.*人工修正/s); assert.ok(row.textContent.includes('已核对 ' + id));
    assert.equal(row.textContent.includes('已隐藏'), id === 'one');
  }
  await waitFor(() => $('[data-stock-event-direction="bearish"]'));
  assert.doesNotMatch($('[data-stock-event-direction="bearish"] title').textContent, /one/);
  assert.equal(ui.requests.length, reads, 'Acknowledgements merge without restarting requests');
  assert.match($('[data-stock-event-save-status]').textContent, /已保存/);
  records = records.map(row => row.id === 'one' ? { ...row, direction: 'bullish', overrideDirection: 'bullish', hidden: false, note: '服务端更新' } : row);
  $('[data-stock-event-refresh]').click();
  await waitFor(() => $('[data-stock-event-row="one"]').textContent.includes('服务端更新'));
  assert.match($('[data-stock-event-row="one"]').textContent, /重大利好/);
  assert.doesNotMatch($('[data-stock-event-row="one"]').textContent, /已隐藏|已核对 one/);
  assert.deepEqual(ui.errors, []);
});

test('late polling cannot undo an acknowledged reset to automatic event judgment', async t => {
  let record = event('reset', '000001', { direction: 'bearish', overrideDirection: 'bearish', hidden: true, note: '旧备注', corrected: true }), release;
  const ui = setup(t, req => {
    if (req.route === '/api/stock-events/jobs') return jsonResponse(job(req.body.key, [record], { status: 'running', processed: 0 }));
    if (req.route === '/api/stock-events/jobs/job-000001') {
      const stale = { ...record }; return new Promise(resolve => { release = () => resolve(jsonResponse(job('000001', [stale]))); });
    }
    if (req.route.endsWith('/override')) {
      assert.deepEqual(req.body, { reset: true });
      record = { ...record, direction: record.autoDirection, overrideDirection: null, hidden: false, note: '', corrected: false };
      return jsonResponse(record);
    }
    return referenceFixture(req);
  }, null, storage);
  const { $ } = ui; await waitFor(() => release);
  $('[data-stock-event-edit="reset"]').click(); $('[data-stock-event-reset]').click();
  await waitFor(() => $('[data-stock-event-save-status]').textContent.includes('已恢复')); release();
  await waitFor(() => ! $('[data-stock-event-refresh]').disabled);
  assert.match($('[data-stock-event-row="reset"]').textContent, /重大利好.*自动识别/s);
  assert.doesNotMatch($('[data-stock-event-row="reset"]').textContent, /人工修正|已隐藏|旧备注/);
  await waitFor(() => $('[data-stock-event-id="reset"]'));
  assert.equal($('select[data-stock-event-direction]').value, ''); assert.equal($('[data-stock-event-hidden]').checked, false);
  assert.deepEqual(ui.errors, []);
});

for (const initialStatus of ['queued', 'running']) test(`poll failures after ${initialStatus} retain records and allow a successful manual retry`, async t => {
  const records = [event('cached')];
  const ui = setup(t, req => {
    if (req.route === '/api/stock-events/jobs') return jsonResponse(job(req.body.key, records, req.body.refresh ? {} : { status: initialStatus, processed: 0, coverageComplete: false }));
    if (req.route === '/api/stock-events/jobs/job-000001') return Promise.reject(new Error('网络中断'));
    return referenceFixture(req);
  }, null, storage);
  const { $ } = ui;
  await waitFor(() => $('[data-stock-event-status]').textContent.includes('网络中断'));
  assert.equal($('[data-stock-event-refresh]').disabled, false); assert.equal($('.stock-event-settings').getAttribute('aria-busy'), 'false');
  assert.match($('[data-stock-event-status]').textContent, /上次成功.*范围未补齐/);
  assert.ok($('[data-stock-event-row="cached"]')); assert.ok($('[data-stock-event-id="cached"]'));
  $('[data-stock-event-refresh]').click();
  await waitFor(() => ui.requests.some(req => req.route === '/api/stock-events/jobs' && req.body.refresh));
  await waitFor(() => $('[data-stock-event-status]').textContent.includes('1条公告'));
  assert.doesNotMatch($('[data-stock-event-status]').textContent, /网络中断|范围未补齐/);
  assert.equal($('[data-stock-event-refresh]').disabled, false); assert.deepEqual(ui.errors, []);
});

test('price charts combine events and preserve corrections, filters, independent styles and scheme preferences', async t => {
  let records = [event('one'), event('two'), event('bad', '000001', { direction: 'bearish', autoDirection: 'bearish', title: '收到立案告知书' }), event('unknown', '000001', { direction: null, autoDirection: null, title: '<img src=x onerror=alert(1)>业绩预告', url: 'javascript:alert(1)' })];
  const ui = setup(t, req => {
    if (req.route === '/api/stock-events/jobs') return jsonResponse(job(req.body.key, req.body.key === '000001' ? records : []));
    if (req.route.endsWith('/override')) {
      const id = req.route.split('/')[3], original = records.find(row => row.id === id);
      const corrected = req.body.reset ? { ...original, direction: original.autoDirection, hidden: false, note: '', corrected: false }
        : { ...original, ...req.body, corrected: true };
      records = records.map(row => row.id === id ? corrected : row);
      return jsonResponse(corrected);
    }
    return referenceFixture(req);
  }, null, storage);
  const { $, window } = ui;
  await waitFor(() => window.document.querySelectorAll('[data-stock-event-id]').length === 2);
  assert.equal($('[data-stock-event-direction="bullish"]').dataset.stockEventAt, dates[1] + ' 10:00');
  assert.match($('[data-stock-event-direction="bullish"] title').textContent, /one.*two/);
  assert.equal($('.stock-event-list img'), null);
  assert.equal($('[data-stock-event-row="unknown"] a'), null);
  const before = ui.requests.length;
  $('[data-stock-event-style]').value = 'diamond'; $('[data-stock-event-style]').dispatchEvent(new window.Event('change'));
  await waitFor(() => $('[data-stock-event-direction="bullish"] [data-event-style="diamond"]'));
  assert.equal(ui.requests.length, before, 'Style changes reuse prices and announcements');
  $('[data-stock-event-up]').click();
  await waitFor(() => !$('[data-stock-event-direction="bullish"]'));
  $('[data-stock-event-up]').click();
  $('[data-stock-event-edit="one"]').click();
  $('[data-stock-event-hidden]').checked = true; $('[data-stock-event-note]').value = '已核对原文';
  $('[data-stock-event-editor]').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  await waitFor(() => $('[data-stock-event-save-status]').textContent.includes('已保存'));
  assert.match($('[data-stock-event-direction="bullish"] title').textContent, /two/);
  assert.doesNotMatch($('[data-stock-event-direction="bullish"] title').textContent, /one/);
  $('[data-stock-event-reset]').click();
  await waitFor(() => $('[data-stock-event-save-status]').textContent.includes('已恢复'));
  await waitFor(() => $('[data-stock-event-direction="bullish"] title').textContent.includes('one'));
  assert.match($('[data-stock-event-direction="bullish"] title').textContent, /one.*two/);
  $('[data-stock-event-filter]').value = 'unknown'; $('[data-stock-event-filter]').dispatchEvent(new window.Event('change'));
  assert.equal(window.document.querySelectorAll('[data-stock-event-row]').length, 1);
  $('.scheme-name').value = '事件方案'; $('.scheme-save').click();
  const saved = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0];
  assert.deepEqual(saved.settings.stockEventMarkers, { enabled: true, up: true, down: true });
  assert.equal(saved.settings.chart.indicators.markerStyles.stockEvent, 'diamond');
  assert.deepEqual(ui.errors, []);
});

test('stock changes abort earlier announcement requests and stale completions cannot cross stocks', async t => {
  let release, held;
  const ui = setup(t, req => {
    if (req.route === '/api/stock-events/jobs') {
      if (req.body.key === '000001') { held = req; return new Promise(resolve => { release = resolve; }); }
      return jsonResponse(job(req.body.key, [event('second', req.body.key)]));
    }
    return referenceFixture(req);
  }, null, storage);
  const { $, window } = ui;
  await waitFor(() => release);
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('[data-stock-event-stock]').textContent.includes('000002') && $('[data-stock-event-id="second"]'));
  assert.equal(held.signal.aborted, true);
  release(jsonResponse(job('000001', [event('stale')])));
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal($('[data-stock-event-id="stale"]'), null);
  assert.equal($('[data-stock-event-row="stale"]'), null);
  assert.deepEqual(ui.errors, []);
});

test('background polling supplies cached records and failures retain them with explicit coverage status', async t => {
  let refresh = false;
  const records = [event('cached')];
  const ui = setup(t, req => {
    if (req.route === '/api/stock-events/jobs') return jsonResponse(job(req.body.key, records, refresh ? { status: 'error', error: '公告独立权限不足', coverageComplete: false }
      : { status: 'running', processed: 0, coverageComplete: false }));
    if (req.route === '/api/stock-events/jobs/job-000001') return jsonResponse(job('000001', records));
    return referenceFixture(req);
  }, null, storage);
  const { $, window } = ui;
  await waitFor(() => $('[data-stock-event-id="cached"]'));
  await waitFor(() => ui.requests.some(req => req.route.endsWith('/job-000001')));
  await waitFor(() => ! $('[data-stock-event-refresh]').disabled);
  refresh = true; $('[data-stock-event-refresh]').click();
  await waitFor(() => $('[data-stock-event-status]').textContent.includes('权限不足'));
  assert.match($('[data-stock-event-status]').textContent, /范围未补齐.*|上次成功/);
  assert.ok($('[data-stock-event-id="cached"]'));
  $('[data-chart-stock-events]').click();
  await waitFor(() => !$('[data-stock-event-id]'));
  assert.match($('[data-stock-event-list]').textContent, /cached/);
  assert.deepEqual(ui.errors, []);
});

test('returning from the browser page cache resumes event updates and preserves local display preferences', async t => {
  let revision = 1;
  const ui = setup(t, req => req.route === '/api/stock-events/jobs' ? jsonResponse(job(req.body.key, [event('cached-' + revision)])) : referenceFixture(req), null, storage);
  const { $, window } = ui;
  await waitFor(() => $('[data-stock-event-id="cached-1"]'));
  window.dispatchEvent(new window.PageTransitionEvent('pagehide', { persisted: true }));
  revision = 2;
  window.dispatchEvent(new window.PageTransitionEvent('pageshow', { persisted: true }));
  await waitFor(() => $('[data-stock-event-id="cached-2"]'));
  assert.equal($('[data-stock-event-id="cached-1"]'), null);
  assert.equal($('[data-stock-event-enabled]').checked, true);
  assert.deepEqual(ui.errors, []);
});

test('weekly comparison events belong to the highlighted stock and honor shared timestamps and offscreen history', async t => {
  const day = value => `${year}-01-${String(value).padStart(2, '0')}`;
  const makeBars = days => days.map(date => [date, '15:00', 10, 12, 9, 11, 100]);
  const selected = [event('old', '000002', { annDate: day(7), publishedAt: day(7) + ' 10:00:00' }),
    event('current', '000002', { annDate: day(15), publishedAt: day(15) + ' 14:00:00' }),
    event('future', '000002', { annDate: day(15), publishedAt: day(15) + ' 18:00:00' })];
  const ui = setup(t, req => {
    if (/^\/api\/stocks\/\d{6}$/.test(req.route)) {
      const key = req.route.split('/')[3];
      return jsonResponse({ ...stocks.find(row => row.key === key), bars: makeBars(key === '000001' ? [day(8), day(15)] : [day(9), day(16)]),
        dailyBars: makeBars([day(5), day(7), day(8), day(9), day(12), day(15), day(16)]), periodStarts: { [day(8)]: day(5), [day(15)]: day(12) }, meta: { period: 'week' } });
    }
    if (req.route === '/api/stock-comparison/query') return jsonResponse({ series: req.body.codes.map(key => ({ key,
      segments: [req.body.timeline.map((_, i) => [i, i])], count: req.body.timeline.length, missing: 0,
      lastAt: req.body.timeline.at(-1), lastPct: req.body.timeline.length - 1, meta: {} })), issues: [] });
    if (req.route === '/api/stock-events/jobs') return jsonResponse(job(req.body.key, req.body.key === '000002' ? selected : []));
    return referenceFixture(req);
  }, null, { ...storage, 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'week', adjustment: 'none', view: 'chart' }) });
  const { $, window } = ui; canvas(window);
  await waitFor(() => $('.chart-svg'));
  $('[data-view="comparison"]').click();
  await waitFor(() => $('#stock-comparison').dataset.participating === '2');
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => window.document.querySelectorAll('[data-comparison-marker-kind="stockEvent"]').length === 2);
  assert.match($('.comparison-markers').textContent, /股票乙 000002/);
  assert.doesNotMatch($('.comparison-markers').textContent, /future/);
  assert.match($('[data-stock-event-row="future"]').textContent, /待后续行情/);
  $('[data-comparison-days="1"]').click();
  await waitFor(() => window.document.querySelectorAll('[data-comparison-marker-kind="stockEvent"]').length === 1);
  assert.match($('.comparison-markers').textContent, /current/);
  assert.doesNotMatch($('.comparison-markers').textContent, /old|future/);
  const reads = ui.requests.length;
  $('[data-comparison-marker-toggle="stockEvents"]').click();
  await waitFor(() => !$('[data-comparison-marker-kind="stockEvent"]'));
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(ui.errors, []);
});
