const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, target, previous, deferred, quote, waitFor } = require('./quote-table-fixture.cjs');

test('analysis starts while quotes are pending; late quotes preserve analysis values, missing reasons and timestamps', async t => {
  const pending = deferred();
  const ui = setup(t, { count: 2, intercept: req => req.route === '/api/quotes/query' ? pending.promise : undefined,
    analysisValues: () => ({ asOf: target + 'T10:05:00+08:00', provisional: true,
      windows: { 3: { changePct: 4 } }, missing: { 'window:7': '缺少必要因子' } }) });
  ui.activate();
  await waitFor(() => ui.summary('w3:changePct')?.textContent === '4.00%');
  assert.equal(ui.root.getAttribute('aria-busy'), 'true');
  assert.equal(ui.summary('changePct').textContent, '计算中');
  assert.equal(ui.$('[data-quote-sort="changePct"]').disabled, true);
  const requests = ui.requests.filter(req => req.body?.asOf);
  assert.equal(new Set(requests.map(req => req.body.asOf)).size, 1);
  pending.resolve({ rows: ['000001', '000002'].map(key => quote(key, { latest: 10, changePct: 2,
    missing: { 'w7:changePct': '不属于基础报价的字段' } })) });
  await ui.settled();
  assert.equal(ui.summary('changePct').textContent, '2.00%');
  assert.equal(ui.summary('w3:changePct').textContent, '4.00%');
  assert.match(ui.$('[data-field="w7:changePct"]').title, /缺少必要因子/);
  assert.match(ui.$('[data-field="analysisAsOf"]').textContent, /10:05:00/);
  assert.equal(ui.$('[data-field="provisional"]').textContent, '暂态／未收盘');
});

test('late failed or incomplete quotes preserve a completed analysis and its summaries', async t => {
  for (const failure of ['failed', 'missing']) {
    await t.test(failure, async t => {
      const pending = deferred();
      const ui = setup(t, { count: 1, intercept: req => req.route === '/api/quotes/query'
        ? pending.promise.then(() => { if (failure === 'failed') throw new Error('报价文件读取失败'); return { rows: [] }; }) : undefined,
      analysisValues: () => ({ windows: { 3: { changePct: -3 } } }) });
      ui.activate(); await waitFor(() => ui.summary('w3:changePct')?.textContent === '-3.00%');
      pending.resolve(); await ui.settled();
      assert.equal(ui.summary('w3:changePct').textContent, '-3.00%');
      assert.equal(ui.summary('changePct').textContent, '—');
      assert.equal(ui.$('[data-field="w3:changePct"]').textContent, '-3.00%');
      assert.match(ui.$('[data-field="latest"]').title, /报价/);
    });
  }
});

test('analysis errors arriving before quotes remain visible after the quotes finish', async t => {
  const pending = deferred();
  const ui = setup(t, { count: 1, intercept: req => {
    if (req.route === '/api/quotes/query') return pending.promise;
    if (req.route.includes('/results?')) throw new Error('计算进程异常');
  } });
  ui.activate(); await waitFor(() => ui.requests.some(req => req.route.endsWith('/cancel')));
  pending.resolve({ rows: [quote('000001', { latest: 12, changePct: 2 })] }); await ui.settled();
  assert.equal(ui.$('[data-field="latest"]').textContent, '12.00');
  assert.match(ui.$('[data-field="w3:changePct"]').title, /计算进程异常/);
  assert.equal(ui.summary('changePct').textContent, '2.00%');
  assert.equal(ui.summary('w3:changePct').textContent, '—');
});

test('fields revealed after analysis completes while quotes are pending are still analysed', async t => {
  const pending = deferred();
  const ui = setup(t, { count: 1, saved: { view: 'windows' },
    intercept: req => req.route === '/api/quotes/query' ? pending.promise : undefined,
    analysisValues: () => ({ windows: { 3: { changePct: 4 } }, streak: { direction: '连涨', days: 2 }, streakPrev: { direction: '连跌', days: 3, flatContinuation: false } }) });
  ui.activate(); await waitFor(() => ui.summary('w3:changePct')?.textContent === '4.00%');
  ui.change('[data-quote-view]', 'streak');
  pending.resolve({ rows: [quote('000001', { latest: 10 })] });
  await waitFor(() => ui.requests.filter(req => req.route === '/api/quotes/analysis/jobs').length === 2);
  await ui.settled();
  assert.equal(ui.$('[data-field="streak:direction"]').textContent, '连涨');
  assert.equal(ui.$('[data-field="streak:days"]').textContent, '2');
  assert.equal(ui.$('[data-field="streak:prev:direction"]').textContent, '连跌');
  assert.equal(ui.$('[data-field="streak:prev:days"]').textContent, '3');
  assert.equal(ui.$('[data-field="streak:prev:flatContinuation"]').textContent, '否');
  assert.equal(ui.requests.filter(req => req.route === '/api/quotes/query').length, 1);
});

test('rapid date changes abort both parallel requests and ignore both late responses', async t => {
  const quotes = deferred(), analysis = deferred();
  const ui = setup(t, { count: 1, intercept: req => {
    if (req.route === '/api/quotes/query' && req.body.date === 'latest') return quotes.promise;
    if (req.route.includes('/job-1/results?')) return analysis.promise;
  }, quoteValues: (_key, body) => ({ date: body.date, asOf: body.date + 'T15:00:00+08:00', changePct: 2 }),
  analysisValues: (_key, body) => ({ date: body.date, asOf: body.date + 'T15:00:00+08:00', windows: { 3: { changePct: 3 } } }) });
  ui.activate(); await waitFor(() => ui.requests.some(req => req.route.includes('/job-1/results?')));
  const old = ui.requests.filter(req => req.route === '/api/quotes/query' || req.route.includes('/job-1/results?'));
  ui.change('[data-quote-date]', previous); await ui.settled();
  assert.ok(old.every(req => req.signal.aborted));
  assert.equal(ui.requests.filter(req => req.route.endsWith('/job-1/cancel')).length, 1);
  quotes.resolve({ rows: [quote('000001', { changePct: 999 })] });
  analysis.resolve({ status: 'complete', total: 1, date: target, rows: [quote('000001', { windows: { 3: { changePct: 999 } } })] });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(ui.summary('changePct').textContent, '2.00%');
  assert.equal(ui.summary('w3:changePct').textContent, '3.00%');
  assert.match(ui.$('[data-quote-date-label]').textContent, /2026-10-15/);
});

test('analysis reads 1000 rows per page and preserves complete-list summaries and ordering', async t => {
  const ui = setup(t, { count: 2001, saved: { view: 'windows' },
    analysisValues: key => ({ windows: { 3: { changePct: Number(key) } } }) });
  ui.activate(); await ui.settled();
  const pages = ui.requests.filter(req => req.route.includes('/results?'));
  assert.deepEqual(pages.map(req => Number(new URL(req.route, 'http://localhost').searchParams.get('offset'))), [0, 1000, 2000]);
  assert.ok(pages.every(req => new URL(req.route, 'http://localhost').searchParams.get('limit') === '1000'));
  assert.equal(ui.summary('w3:changePct').textContent, '1001.00%');
  assert.equal(ui.root.querySelectorAll('[data-quote-key]').length, 100);
  assert.equal(ui.$('[data-quote-sort="w3:changePct"]').disabled, false);
  ui.$('[data-quote-sort="w3:changePct"]').click();
  assert.equal(ui.$('[data-quote-key]').dataset.quoteKey, '000001');
  ui.$('[data-quote-sort="w3:changePct"]').click();
  assert.equal(ui.$('[data-quote-key]').dataset.quoteKey, '002001');
  assert.equal(ui.requests.filter(req => req.route === '/api/quotes/query').length, 7);
});
