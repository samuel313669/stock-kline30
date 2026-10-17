const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, target, previous, stockList, deferred, quote, waitFor } = require('./quote-table-fixture.cjs');
const rows = ui => [...ui.root.querySelectorAll('[data-quote-key]')].map(row => row.dataset.quoteKey);
const jobs = ui => ui.requests.filter(req => req.route === '/api/quotes/analysis/jobs');
const snapshots = ui => ui.requests.filter(req => req.route === '/api/quotes/query');
const submit = ui => ui.$('[data-quote-filter-form]').dispatchEvent(new ui.window.Event('submit', { bubbles: true, cancelable: true }));
function open(ui, field) { ui.$('[data-quote-filter-add]').click(); ui.change('[data-quote-filter-field]', field); }
function number(ui, field, value, op = 'gte', upper) {
  open(ui, field); ui.change('[data-quote-filter-op]', op);
  ui.$('[data-quote-filter-value]').value = String(value);
  if (upper !== undefined) ui.$('[data-quote-filter-upper]').value = String(upper);
  submit(ui);
}
function states(ui, field, values) {
  open(ui, field);
  for (const input of ui.root.querySelectorAll('[data-quote-filter-choice]')) input.checked = values.includes(input.value);
  submit(ui);
}

test('numeric filters use unrounded signed values including zero, reject missing/nonfinite/stale quotes and update summary samples', async t => {
  const values = [-3, 0, 2.004, 2.006, null, NaN, Infinity, 900];
  const ui = setup(t, { count: values.length, quoteValues: key => ({ changePct: values[Number(key) - 1],
    ...(Number(key) === 8 ? { date: previous, asOf: previous + 'T15:00:00+08:00' } : {}) }) });
  ui.activate(); await ui.settled(); const requests = ui.requests.length;
  number(ui, 'changePct', 2.005, 'gt');
  assert.deepEqual(rows(ui), ['000004']);
  assert.equal(ui.summary('changePct').textContent, '2.01%');
  assert.equal(ui.summary('changePct').dataset.totalCount, '1');
  number(ui, 'changePct', -3, 'between', 0);
  assert.deepEqual(rows(ui), ['000001', '000002']);
  assert.equal(ui.summary('changePct').textContent, '-1.50%');
  assert.equal(ui.summary('changePct', 'median').textContent, '-1.50%');
  number(ui, 'changePct', 0, 'eq'); assert.deepEqual(rows(ui), ['000002']);
  number(ui, 'changePct', 0, 'lt'); assert.deepEqual(rows(ui), ['000001']);
  number(ui, 'changePct', 0, 'lte'); assert.deepEqual(rows(ui), ['000001', '000002']);
  assert.equal(ui.requests.length, requests, 'filter edits must reuse the loaded data');
});

test('bull/bear choices combine with return and integer-day filters across the complete paginated list', async t => {
  const ui = setup(t, { count: 305, quoteValues: key => ({ changePct: Number(key) - 200 }), analysisValues: key => ({
    indicators: { macd: { state: Number(key) % 2 ? 'bull' : 'bear', days: Number(key) % 5 } } }) });
  ui.activate(); await ui.settled(); const requests = ui.requests.length;
  number(ui, 'changePct', 0);
  assert.equal(ui.summary('changePct').dataset.totalCount, '106');
  ui.$('[data-quote-next]').click(); assert.equal(rows(ui).length, 6);
  states(ui, 'i:macd:state', ['多头']);
  number(ui, 'i:macd:days', 3);
  const expected = stockList(305).filter(stock => Number(stock.key) >= 200 && Number(stock.key) % 2 && Number(stock.key) % 5 >= 3).map(stock => stock.key);
  assert.deepEqual(rows(ui), expected);
  assert.equal(ui.summary('changePct').dataset.totalCount, String(expected.length));
  assert.equal(ui.summary('changePct').dataset.validCount, String(expected.length));
  const mean = expected.reduce((sum, key) => sum + Number(key) - 200, 0) / expected.length;
  assert.equal(ui.summary('changePct').textContent, mean.toFixed(2) + '%');
  assert.equal(ui.$('[data-quote-key][aria-selected="true"]').dataset.quoteKey, expected[0]);
  ui.table.step(1); assert.equal(ui.table.getSelected(), expected[1]);
  ui.$('[data-quote-sort="changePct"]').click(); ui.$('[data-quote-sort="changePct"]').click();
  assert.equal(rows(ui)[0], expected.at(-1));
  assert.equal(ui.summary('changePct').textContent, mean.toFixed(2) + '%');
  states(ui, 'i:macd:state', ['多头', '空头']);
  assert.ok(rows(ui).some(key => Number(key) % 2 === 0));
  assert.equal(ui.requests.length, requests);
});

test('invalid range, empty state and noninteger days keep the previous valid filter; empty results clear selection', async t => {
  const ui = setup(t, { count: 2, quoteValues: key => ({ changePct: Number(key) }), analysisValues: () => ({ indicators: { macd: { days: 0, state: 'neutral' } } }) });
  ui.activate(); await ui.settled();
  number(ui, 'changePct', 2); assert.deepEqual(rows(ui), ['000002']);
  number(ui, 'changePct', 3, 'between', 1);
  assert.match(ui.$('[data-quote-filter-error]').textContent, /上限/);
  assert.equal(ui.$('[data-quote-filter-dialog]').open, true);
  assert.deepEqual(rows(ui), ['000002']); ui.$('[data-quote-filter-close]').click();
  number(ui, 'i:macd:days', 1.5);
  assert.match(ui.$('[data-quote-filter-error]').textContent, /非负整数/); ui.$('[data-quote-filter-close]').click();
  states(ui, 'i:macd:state', []);
  assert.match(ui.$('[data-quote-filter-error]').textContent, /至少/); ui.$('[data-quote-filter-close]').click();
  number(ui, 'i:macd:days', 0, 'eq'); assert.deepEqual(rows(ui), ['000002']);
  states(ui, 'i:macd:state', ['多头']);
  assert.deepEqual(rows(ui), []); assert.equal(ui.table.getSelected(), null);
  assert.equal(ui.summary('changePct').textContent, '—');
  assert.equal(ui.summary('changePct').dataset.totalCount, '0');
  ui.$('[data-quote-filter-clear]').click();
  assert.deepEqual(rows(ui), ['000001', '000002']);
  assert.equal(ui.summary('changePct').textContent, '1.50%');
});

test('filters persist across views, hidden columns and page restore, and deselecting an indicator removes its conditions', async t => {
  const options = { count: 3, quoteValues: key => ({ changePct: Number(key) }), analysisValues: key => ({ indicators: { macd: { state: Number(key) === 2 ? 'bear' : 'bull', days: Number(key) } } }) };
  const ui = setup(t, options); ui.activate(); await ui.settled();
  number(ui, 'changePct', 2); states(ui, 'i:macd:state', ['多头']);
  ui.$('[data-quote-visible="i:macd:state"]').click();
  assert.equal(ui.$('[data-quote-column="i:macd:state"]'), null);
  assert.deepEqual(rows(ui), ['000003']);
  const before = ui.requests.length;
  ui.change('[data-quote-view]', 'basic'); await ui.settled();
  assert.deepEqual(rows(ui), ['000003']);
  assert.equal(ui.requests.length, before);
  const restored = setup(t, { ...options, saved: ui.table.capture() }); restored.activate(); await restored.settled();
  assert.deepEqual(rows(restored), ['000003']);
  assert.deepEqual(jobs(restored)[0].body.fields, ['indicators']);
  assert.equal(restored.summary('changePct').dataset.totalCount, '1');
  ui.$('[data-quote-metric="macd"]').click();
  assert.deepEqual(rows(ui), ['000002', '000003']);
  assert.equal(ui.root.querySelectorAll('[data-quote-filter-remove]').length, 1);
});

test('analysis-dependent filters wait for full results and never aggregate partial matches', async t => {
  const last = deferred(); let parts = 0;
  const ui = setup(t, { count: 2, saved: { view: 'basic' }, quoteValues: () => ({ changePct: 2 }), intercept: req => {
    if (!req.route.includes('/results')) return;
    return ++parts === 1 ? { status: 'running', total: 2, completed: 1, date: target,
      rows: [quote('000001', { indicators: { macd: { state: 'bull' } } })] } : last.promise;
  } });
  ui.activate(); await ui.settled(); states(ui, 'i:macd:state', ['多头']);
  await waitFor(() => parts === 2);
  assert.deepEqual(rows(ui), []);
  assert.equal(ui.summary('changePct').textContent, '计算中');
  assert.equal(ui.table.getSelected(), null);
  last.resolve({ status: 'complete', total: 2, completed: 2, date: target, rows: [quote('000002', { indicators: { macd: { state: 'bear' } } })] });
  await ui.settled(); assert.deepEqual(rows(ui), ['000001']);
  assert.equal(ui.summary('changePct').textContent, '2.00%');
  assert.equal(snapshots(ui).length, 1);
});

test('view, column and activation changes reuse full snapshots and only newly requested metrics need analysis', async t => {
  const ui = setup(t, { count: 2, saved: { view: 'basic' }, analysisValues: () => ({ windows: { 3: { changePct: 5 } }, indicators: { macd: { state: 'bull', changePct: 7 }, atr: { values: { ATR: 2 } } } }) });
  ui.activate(); await ui.settled();
  assert.equal(jobs(ui).length, 0);
  ui.change('[data-quote-view]', 'windows'); await ui.settled();
  assert.deepEqual(jobs(ui)[0].body.fields, ['windows']);
  ui.change('[data-quote-view]', 'all'); await ui.settled();
  assert.deepEqual(jobs(ui)[1].body.fields, ['streak', 'indicators']);
  assert.equal(ui.summary('w3:changePct').textContent, '5.00%');
  const before = ui.requests.length;
  ui.$('[data-quote-visible="amplitude"]').click(); ui.$('[data-quote-visible="amplitude"]').click();
  ui.change('[data-quote-view]', 'basic'); ui.change('[data-quote-view]', 'all');
  ui.table.activate(false); ui.table.activate(true); await ui.settled();
  assert.equal(ui.requests.length, before);
  ui.$('[data-quote-metric="atr"]').click(); await ui.settled();
  const atrColumn = [...ui.root.querySelectorAll('[data-quote-visible]')].find(input => input.dataset.quoteVisible.startsWith('i:atr:v:'));
  atrColumn.click(); await ui.settled();
  assert.deepEqual(jobs(ui).at(-1).body.fields, ['indicators']);
  assert.deepEqual(jobs(ui).at(-1).body.metricIds, ['atr']);
  assert.equal(ui.summary('i:macd:changePct').textContent, '7.00%');
  assert.equal(ui.summary('w3:changePct').textContent, '5.00%');
  const after = ui.requests.length;
  ui.$('[data-quote-metric="atr"]').click(); ui.$('[data-quote-metric="atr"]').click(); await ui.settled();
  assert.equal(ui.requests.length, after);
  assert.equal(snapshots(ui).length, 1);
});

test('rapid column changes share an in-flight job and fill newly requested fields without refetching quotes', async t => {
  const first = deferred();
  const ui = setup(t, { count: 1, saved: { view: 'basic' }, intercept: req => req.route.includes('/job-1/results') ? first.promise : undefined });
  ui.activate(); await ui.settled(); ui.change('[data-quote-view]', 'windows');
  await waitFor(() => ui.requests.some(req => req.route.includes('/job-1/results')));
  ui.change('[data-quote-view]', 'all'); ui.change('[data-quote-view]', 'streak'); ui.change('[data-quote-view]', 'all');
  assert.equal(jobs(ui).length, 1);
  first.resolve({ status: 'complete', total: 1, rows: [quote('000001', { windows: { 3: { changePct: 1 } } })] });
  await ui.settled(); assert.equal(jobs(ui).length, 2);
  assert.deepEqual(jobs(ui)[1].body.fields, ['streak', 'indicators']);
  assert.equal(snapshots(ui).length, 1);
});

test('refresh, date, adjustment and scope changes invalidate snapshots while cancelled analysis never becomes cached', async t => {
  const stale = deferred();
  const ui = setup(t, { count: 1, intercept: req => req.route.includes('/job-1/results') ? stale.promise : undefined });
  ui.activate(); await waitFor(() => ui.requests.some(req => req.route.includes('/job-1/results')));
  ui.table.activate(false); ui.table.activate(true); await ui.settled();
  assert.equal(snapshots(ui).length, 1); assert.equal(jobs(ui).length, 2);
  stale.resolve({ status: 'complete', total: 1, rows: [quote('000001', { windows: { 3: { changePct: 999 } } })] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.summary('w3:changePct').textContent, '—');
  ui.table.refresh(); await ui.settled(); assert.equal(snapshots(ui).length, 2);
  ui.change('[data-quote-date]', previous); await ui.settled(); assert.equal(snapshots(ui).length, 3);
  ui.change('[data-quote-adjust]', 'hfq'); await ui.settled(); assert.equal(snapshots(ui).length, 4);
  ui.scope(stockList(2)); await ui.settled(); assert.equal(snapshots(ui).length, 5);
});

test('failed supplemental analysis preserves completed categories and only an explicit refresh retries failed fields', async t => {
  const ui = setup(t, { count: 2, saved: { view: 'windows' }, quoteValues: () => ({ changePct: 1 }),
    analysisValues: () => ({ windows: { 3: { changePct: 5 } }, streak: { changePct: 9 } }),
    intercept: req => req.route.includes('/job-2/results') ? { status: 'failed', total: 2, rows: [], error: '补充分析失败' } : undefined });
  ui.activate(); await ui.settled(); ui.change('[data-quote-view]', 'all'); await ui.settled();
  assert.equal(ui.summary('w3:changePct').textContent, '5.00%');
  assert.equal(ui.summary('changePct').textContent, '1.00%');
  assert.equal(ui.summary('streak:changePct').textContent, '—');
  assert.match(ui.summary('streak:changePct').title, /补充分析失败/);
  const before = ui.requests.length;
  ui.change('[data-quote-view]', 'streak'); ui.change('[data-quote-view]', 'all'); await ui.settled();
  assert.equal(ui.requests.length, before);
  ui.table.refresh(); await ui.settled();
  assert.equal(ui.summary('streak:changePct').textContent, '9.00%');
  assert.equal(snapshots(ui).length, 2);
});
