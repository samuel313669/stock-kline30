const test = require('node:test');
const assert = require('node:assert/strict');
const { fs, path, project, JSDOM, waitFor } = require('./ui-fixture.cjs');

const context = { kind: 'threshold', metric: 'change', thresholds: { greater: -5, less: 5 }, codes: ['000001'],
  period: 'day', adjust: 'none', start: '2026-01-05 15:00', end: '2026-01-05 15:00',
  comparisonMode: 'relative', windows: [1], reference: '000001' };
function valid(version, source = context) {
  return { consumer: 'list-breadth', version, kind: 'threshold', metric: source.metric, thresholds: source.thresholds,
    scopeTotal: source.codes.length, comparisonMode: source.comparisonMode, windows: source.windows, calendar: { source: '上证指数' },
    series: [{ point: source.start, at: source.start, windows: [{ days: 1, baselineDate: '2026-01-02', total: source.codes.length,
      eligible: source.codes.length, missing: 0, flat: 0, counts: { greater: source.codes.length, less: source.codes.length }, rates: { greater: 100, less: 100 } }] }] };
}
function setup(t, request) {
  const dom = new JSDOM('', { runScripts: 'outside-only' }); t.after(() => dom.window.close());
  dom.window.eval(fs.readFileSync(path.join(project, 'list-breadth.js'), 'utf8'));
  const broker = dom.window.KlineListBreadth.create({ request, onChange: () => {} }); t.after(() => broker.stop()); return broker;
}

test('threshold aliases share progress and cancellation; overlap never requires count totals to equal eligible', async t => {
  let creations = 0;
  const broker = setup(t, async route => route.endsWith('/jobs') ? (creations++, { id: 'shared', status: 'complete' }) : valid('shared'));
  broker.sync([{ number: 1, context }, { number: 2, context: { ...context, thresholds: { less: 5, greater: -5 } } }]);
  await waitFor(() => broker.snapshot(1).result);
  assert.equal(creations, 1); assert.equal(broker.snapshot(1).result, broker.snapshot(2).result);
  assert.equal(broker.snapshot(1).result.series[0].windows[0].rates.less, 100);
  const calls = [], running = setup(t, async route => { calls.push(route); return route.endsWith('/jobs')
    ? { id: 'working', status: 'running', phase: '计算列表阈值占比', processed: 1, total: 3 } : { status: 'cancelled' }; });
  running.sync([{ number: 1, context }, { number: 2, context }]);
  await waitFor(() => running.snapshot(1).message.includes('1 / 3只'));
  running.sync([{ number: 2, context }]); assert.equal(calls.length, 1);
  running.sync([]); await waitFor(() => calls.some(route => route.endsWith('/working/cancel')));
});

test('each threshold count/rate and metric/window metadata are validated independently', async t => {
  for (const mutate of [result => { result.metric = 'amplitude'; }, result => { result.thresholds = { greater: -6, less: 5 }; },
    result => { result.series[0].windows[0].counts.greater = 2; }, result => { result.series[0].windows[0].counts.less = -1; },
    result => { result.series[0].windows[0].rates.less = 50; }, result => { result.series[0].windows[0].rates.greater = 100.0000001; },
    result => { result.windows = [3]; }, result => { result.series[0].windows[0].missing = 1; },
    result => { result.series[0].windows[0].baselineDate = null; }]) {
    const broker = setup(t, async route => {
      if (route.endsWith('/jobs')) return { id: 'bad', status: 'complete' };
      const result = valid('bad'); mutate(result); return result;
    });
    broker.sync([{ number: 1, context }]); await waitFor(() => broker.snapshot(1).message.includes('无效'));
    assert.equal(broker.snapshot(1).result, null);
  }
  const empty = setup(t, async route => {
    if (route.endsWith('/jobs')) return { id: 'empty', status: 'complete' };
    const result = valid('empty'), stats = result.series[0].windows[0];
    Object.assign(stats, { baselineDate: null, eligible: 0, missing: 1, counts: { greater: 0, less: 0 }, rates: { greater: null, less: null } });
    return result;
  });
  empty.sync([{ number: 1, context }]); await waitFor(() => empty.snapshot(1).result);
  assert.equal(empty.snapshot(1).result.series[0].windows[0].rates.greater, null);
});

test('late threshold queries cannot replace a changed threshold, metric or list scope', async t => {
  let creations = 0, release;
  let latest = context;
  const broker = setup(t, async (route, options) => {
    if (route.endsWith('/jobs')) return { id: String(++creations), status: 'complete' };
    if (options.body.version === '1') return new Promise(resolve => { release = () => resolve(valid('1')); });
    return valid(String(creations), latest);
  });
  broker.sync([{ number: 1, context }]); await waitFor(() => release);
  latest = { ...context, metric: 'amplitude', thresholds: { greater: 7, less: 8 }, codes: ['000002', '000003'] };
  broker.sync([{ number: 1, context: latest }]); await waitFor(() => broker.snapshot(1).result);
  release(); await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(broker.snapshot(1).result.version, '2'); assert.equal(broker.snapshot(1).result.scopeTotal, 2);
  assert.equal(broker.snapshot(1).result.metric, 'amplitude');
  broker.sync([{ number: 1, context: latest }], true); await waitFor(() => creations === 3 && broker.snapshot(1).result);
  assert.equal(broker.snapshot(1).result.version, '3');
});
