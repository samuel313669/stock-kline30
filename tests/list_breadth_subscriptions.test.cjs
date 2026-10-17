const test = require('node:test');
const assert = require('node:assert/strict');
const { fs, path, project, JSDOM, waitFor } = require('./ui-fixture.cjs');

const context = { kind: 'baseline', codes: ['000001'], period: 'day', adjust: 'none', start: '2026-01-05 15:00', end: '2026-01-05 15:00', baselineDate: '2026-01-05' };
const valid = version => ({ consumer: 'list-breadth', version, kind: 'baseline', scopeTotal: 1, baselineDate: '2026-01-05',
  series: [{ point: '2026-01-05 15:00', at: '2026-01-05 15:00', eligible: 1, missing: 0, counts: { up: 1, down: 0, neutral: 0 }, rates: { up: 100, down: 0, neutral: 0 } }] });
function setup(t, request) {
  const dom = new JSDOM('', { runScripts: 'outside-only' }); t.after(() => dom.window.close());
  dom.window.eval(fs.readFileSync(path.join(project, 'list-breadth.js'), 'utf8'));
  const broker = dom.window.KlineListBreadth.create({ request, onChange: () => {} });
  t.after(() => broker.stop()); return broker;
}

test('aliases use one running task and cancellation occurs only after its last subscription leaves', async t => {
  const calls = [];
  const broker = setup(t, async (route, options) => {
    calls.push(route); return route.endsWith('/jobs') ? { id: 'shared', status: 'running' } : { status: 'cancelled' };
  });
  broker.sync([{ number: 1, context }, { number: 2, context }]);
  await waitFor(() => calls.length === 1);
  broker.sync([{ number: 2, context }]);
  assert.equal(calls.length, 1);
  broker.sync([]);
  await waitFor(() => calls.some(route => route.endsWith('/shared/cancel')));
  assert.equal(calls.filter(route => route.endsWith('/cancel')).length, 1);
});

test('object field order cannot split ownership of the same task', async t => {
  let creations = 0;
  const broker = setup(t, async route => route.endsWith('/jobs') ? (creations++, { id: 'shared', status: 'running' }) : { status: 'cancelled' });
  const reordered = Object.fromEntries(Object.entries(context).reverse());
  broker.sync([{ number: 1, context }, { number: 2, context: reordered }]);
  await waitFor(() => creations === 1);
  broker.sync([{ number: 2, context: reordered }]);
  assert.equal(creations, 1);
});

test('late creation is cancelled before a replacement can reuse its ID', async t => {
  let release; const calls = [];
  const broker = setup(t, async route => {
    calls.push(route);
    if (route.endsWith('/jobs') && calls.length === 1) return new Promise(resolve => { release = () => resolve({ id: 'old', status: 'running' }); });
    if (route.endsWith('/jobs')) return { id: 'new', version: 'new', status: 'complete' };
    if (route.endsWith('/query')) return valid('new');
    return { status: 'cancelled' };
  });
  broker.sync([{ number: 1, context }]); await waitFor(() => release);
  broker.sync([]); broker.sync([{ number: 1, context }]);
  assert.equal(calls.length, 1);
  release(); await waitFor(() => broker.snapshot(1).result);
  assert.ok(calls.indexOf('/api/indicator-stats/jobs/old/cancel') < calls.lastIndexOf('/api/indicator-stats/jobs'));
  assert.equal(broker.snapshot(1).result.version, 'new');
  assert.equal(calls.some(route => route.endsWith('/new/cancel')), false);
});

test('a stale query cannot overwrite a new context and malformed count totals show a failure', async t => {
  let release, creations = 0;
  const broker = setup(t, async (route, options) => {
    if (route.endsWith('/jobs')) return { id: String(++creations), version: String(creations), status: 'complete' };
    if (options.body.version === '1') return new Promise(resolve => { release = () => resolve(valid('1')); });
    return { ...valid('2'), baselineDate: '2026-01-06' };
  });
  broker.sync([{ number: 1, context }]); await waitFor(() => release);
  broker.sync([{ number: 1, context: { ...context, baselineDate: '2026-01-06' } }]);
  await waitFor(() => broker.snapshot(1).result);
  release(); await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(broker.snapshot(1).result.version, '2');
  const bad = setup(t, async route => route.endsWith('/jobs') ? { id: 'bad', status: 'complete' } : {
    ...valid('bad'), series: [{ ...valid('bad').series[0], counts: { up: 2, down: 0, neutral: 0 } }] });
  bad.sync([{ number: 1, context }]); await waitFor(() => bad.snapshot(1).message.includes('无效'));
  assert.equal(bad.snapshot(1).result, null);
});

const priceContext = { ...context, kind: 'change', comparisonMode: 'relative', windows: [1, 3], threshold: 5, reference: '000001' };
function priceResult(version, source = priceContext) {
  return { consumer: 'list-breadth', version, kind: source.kind, scopeTotal: 1, comparisonMode: source.comparisonMode,
    windows: source.windows, threshold: source.threshold, calendar: { source: '上证指数' },
    series: [{ point: source.start, at: source.start, windows: source.windows.map(days => ({ days, baselineDate: '2026-01-02',
      total: 1, eligible: 1, missing: 0, matched: 0, below: 1, flat: 0,
      counts: { up: 0, down: 0, neutral: 0 }, rates: { up: 0, down: 0, neutral: 0 } })) }] };
}

test('price subscriptions share a task, reject mismatched windows and retain the latest threshold response', async t => {
  let release, creations = 0;
  const changed = { ...priceContext, threshold: 6 };
  const broker = setup(t, async (route, options) => {
    if (route.endsWith('/jobs')) return { id: String(++creations), status: 'complete' };
    if (options.body.version === '1') return new Promise(resolve => { release = () => resolve(priceResult('1')); });
    return priceResult('2', changed);
  });
  broker.sync([{ number: 1, context: priceContext }, { number: 2, context: priceContext }]);
  await waitFor(() => release); assert.equal(creations, 1);
  broker.sync([{ number: 1, context: changed }]); await waitFor(() => broker.snapshot(1).result);
  release(); await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(broker.snapshot(1).result.threshold, 6);
  for (const mutate of [result => { result.windows = [1]; }, result => { result.series[0].windows[0].below = 0; },
    result => { result.series[0].windows[0].rates.up = 100; }]) {
    const bad = setup(t, async route => {
      if (route.endsWith('/jobs')) return { id: 'bad', status: 'complete' };
      const result = priceResult('bad'); mutate(result); return result;
    });
    bad.sync([{ number: 1, context: priceContext }]); await waitFor(() => bad.snapshot(1).message.includes('无效'));
    assert.equal(bad.snapshot(1).result, null);
  }
});
