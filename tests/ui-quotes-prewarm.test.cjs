const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, target, previous, deferred, quote, stockList, waitFor } = require('./quote-table-fixture.cjs');

const older = '2026-10-14';
const jobs = ui => ui.requests.filter(req => req.route === '/api/quotes/analysis/jobs');
const warmJobs = ui => jobs(ui).filter(req => req.body.background);
const normalJobs = ui => jobs(ui).filter(req => !req.body.background);

function controlled(t, options = {}) {
  const ui = setup(t, { count: 2, saved: { view: 'windows', date: previous },
    quoteValues: (_key, body) => ({ date: body.date, asOf: body.date + 'T15:00:00+08:00', changePct: 2 }),
    analysisValues: (_key, body) => ({ date: body.date, asOf: body.date + 'T15:00:00+08:00', windows: { 3: { changePct: 3 } }, streak: { direction: '连涨', days: 2 } }),
    ...options, intercept: req => req.route === '/api/quotes/calendar'
      ? { dates: [older, previous, target], asOf: '2026-10-17T16:00:00+08:00' } : options.intercept?.(req) });
  let visible = true, next = -1;
  const idle = new Map(), nativeSet = ui.window.setTimeout.bind(ui.window), nativeClear = ui.window.clearTimeout.bind(ui.window);
  Object.defineProperty(ui.window.document, 'visibilityState', { configurable: true, get: () => visible ? 'visible' : 'hidden' });
  ui.window.setTimeout = (callback, delay, ...args) => {
    if (delay < 1000) return nativeSet(callback, delay, ...args);
    const id = next--; idle.set(id, () => callback(...args)); return id;
  };
  ui.window.clearTimeout = id => { if (!idle.delete(id)) nativeClear(id); };
  return { ...ui, idleCount: () => idle.size,
    runIdle() { const callbacks = [...idle.values()]; idle.clear(); for (const callback of callbacks) callback(); },
    visibility(value) { visible = value; ui.window.document.dispatchEvent(new ui.window.Event('visibilitychange')); }
  };
}

test('prewarm waits for the complete foreground snapshot and prepares both neighboring trading days without changing rows', async t => {
  const prices = deferred();
  const ui = controlled(t, { intercept: req => req.route === '/api/quotes/query' ? prices.promise : undefined });
  ui.activate(); await waitFor(() => ui.summary('w3:changePct')?.textContent === '3.00%');
  assert.equal(ui.idleCount(), 0);
  prices.resolve({ rows: stockList(2).map(stock => quote(stock.key, { date: previous, asOf: previous + 'T15:00:00+08:00', changePct: 2 })) });
  await ui.settled(); assert.equal(ui.idleCount(), 1);
  ui.runIdle(); await waitFor(() => warmJobs(ui).length === 2);
  assert.deepEqual(warmJobs(ui).map(req => req.body.date), [older, target]);
  for (const request of warmJobs(ui)) {
    assert.deepEqual(request.body.fields, ['windows']);
    assert.deepEqual(request.body.metricIds, []);
    assert.equal(request.body.adjust, 'qfq');
    assert.deepEqual(request.body.codes, [{ key: '000001' }, { key: '000002' }]);
    assert.equal(request.body.asOf, '2026-10-17T16:00:00+08:00');
  }
  assert.equal(normalJobs(ui).length, 1);
  assert.equal(ui.requests.filter(req => req.route.includes('/results?')).length, 1);
  assert.equal(ui.summary('w3:changePct').textContent, '3.00%');
  assert.equal(ui.table.getQuote('000001').analysisDate, previous);
  assert.equal(ui.root.getAttribute('aria-busy'), 'false');
});

test('late prewarm creation is cancelled after a date change', async t => {
  const creation = deferred();
  const ui = controlled(t, { intercept: req => req.body?.background ? creation.promise : undefined });
  ui.activate(); await ui.settled(); ui.runIdle(); await waitFor(() => warmJobs(ui).length === 1);
  ui.change('[data-quote-date]', target); await ui.settled();
  creation.resolve({ id: 'late-warm' });
  await waitFor(() => ui.requests.some(req => req.route.endsWith('/late-warm/cancel')));
  assert.equal(ui.requests.filter(req => req.route.endsWith('/late-warm/cancel')).length, 1);
  assert.equal(ui.table.getQuote('000001').analysisDate, target);
  assert.equal(ui.requests.some(req => req.route === '/api/quotes/analysis/jobs/late-warm'), false);
});

test('foreground changes and leaving or hiding the page abort running prewarm and reject late status', async t => {
  for (const action of ['date', 'refresh', 'adjust', 'scope', 'hide', 'leave']) {
    await t.test(action, async t => {
      const status = deferred();
      const ui = controlled(t, { intercept: req => req.route === '/api/quotes/analysis/jobs/job-2' ? status.promise : undefined });
      ui.activate(); await ui.settled(); ui.runIdle();
      await waitFor(() => ui.requests.some(req => req.route === '/api/quotes/analysis/jobs/job-2'));
      const pending = ui.requests.find(req => req.route === '/api/quotes/analysis/jobs/job-2');
      if (action === 'date') ui.change('[data-quote-date]', target);
      if (action === 'refresh') ui.$('[data-quote-refresh]').click();
      if (action === 'adjust') ui.change('[data-quote-adjust]', 'hfq');
      if (action === 'scope') ui.scope(stockList(3));
      if (action === 'hide') ui.visibility(false);
      if (action === 'leave') ui.table.activate(false);
      await waitFor(() => ui.requests.some(req => req.route.endsWith('/job-2/cancel')));
      assert.equal(pending.signal.aborted, true);
      assert.equal(ui.requests.filter(req => req.route.endsWith('/job-2/cancel')).length, 1);
      status.resolve({ status: 'complete', date: older, rows: [quote('000001', { windows: { 3: { changePct: 999 } } })] });
      if (!['hide', 'leave'].includes(action)) await ui.settled();
      assert.equal(ui.table.getQuote('000001')['w3:changePct'], 3);
    });
  }
});

test('changing required fields replaces prewarm with the new analysis demand', async t => {
  const oldStatus = deferred();
  const ui = controlled(t, { intercept: req => req.route === '/api/quotes/analysis/jobs/job-2' ? oldStatus.promise : undefined });
  ui.activate(); await ui.settled(); ui.runIdle();
  await waitFor(() => ui.requests.some(req => req.route === '/api/quotes/analysis/jobs/job-2'));
  ui.change('[data-quote-view]', 'streak'); await ui.settled();
  assert.equal(ui.requests.some(req => req.route.endsWith('/job-2/cancel')), true);
  oldStatus.resolve({ status: 'complete' });
  ui.runIdle(); await waitFor(() => warmJobs(ui).length === 3);
  assert.ok(warmJobs(ui).slice(1).every(req => JSON.stringify(req.body.fields) === '["streak"]'));
  assert.equal(ui.$('[data-field="streak:days"]').textContent, '2');
  assert.equal(ui.table.getQuote('000001')['w3:changePct'], 3);
});

test('hidden pages do not start prewarm and speculative failures never become foreground errors', async t => {
  const ui = controlled(t, { intercept: req => { if (req.body?.background) throw new Error('前台任务繁忙'); } });
  ui.visibility(false); ui.activate(); await ui.settled();
  assert.equal(ui.idleCount(), 0);
  ui.visibility(true); assert.equal(ui.idleCount(), 1);
  ui.runIdle(); await waitFor(() => warmJobs(ui).length === 1);
  assert.equal(ui.root.getAttribute('aria-busy'), 'false');
  assert.equal(ui.summary('w3:changePct').textContent, '3.00%');
  assert.equal(ui.root.textContent.includes('前台任务繁忙'), false);
  ui.table.select('000002'); assert.equal(ui.idleCount(), 0);
});

test('an older backend that ignores background priority is cancelled instead of doing speculative foreground work', async t => {
  const ui = controlled(t, { intercept: req => req.body?.background ? { id: 'old-backend' } : undefined });
  ui.activate(); await ui.settled(); ui.runIdle();
  await waitFor(() => ui.requests.some(req => req.route.endsWith('/old-backend/cancel')));
  assert.equal(warmJobs(ui).length, 1);
  assert.equal(ui.summary('w3:changePct').textContent, '3.00%');
});
