const test = require('node:test');
const assert = require('node:assert/strict');
const { createChartCosts, bucket, normalizePayload } = require('../frontend/chart-costs.js');

const context = { key: '600900', year: '2026', mode: 'qfq', anchorDate: '2026-01-06', source: 'tushare', lookback: 120 };
const row = { date: '2026-01-05', cost5: 8, cost50: 10, cost95: 12, average: 11 };
const payload = (ctx = context) => ({ key: ctx.key, rows: [row], meta: { adjust: ctx.mode, anchorDate: ctx.anchorDate,
  sourceMode: ctx.source, estimated: ctx.source === 'local', lookback: ctx.lookback,
  fetchedAt: '2026-01-06T16:00:00+08:00', dataEnd: row.date } });

test('chip requests are cancelled and ignored after stock or adjustment changes', async () => {
  const pending = [];
  const costs = createChartCosts({ clock: () => new Date('2026-01-06T16:00:00+08:00'),
    request(path, options) { return new Promise(resolve => pending.push({ path, ...options, resolve })); } });
  const first = costs.setContext(context);
  const secondContext = { ...context, key: '000001', mode: 'none' };
  const second = costs.setContext(secondContext);
  assert.equal(pending[0].signal.aborted, true);
  pending[1].resolve(payload(secondContext)); await second;
  const settled = costs.getSnapshot();
  pending[0].resolve(payload()); await first;
  assert.equal(costs.getSnapshot(), settled);
  assert.equal(settled.key, '000001');
  const third = costs.setContext({ ...context, mode: 'hfq' });
  await costs.setContext(null);
  assert.equal(pending[2].signal.aborted, true);
  pending[2].resolve(payload({ ...context, mode: 'hfq' })); await third;
  assert.equal(costs.getSnapshot().status, 'idle');
  assert.deepEqual(costs.getSnapshot().rows, []);
});

test('cache shares timeframe visits but splits anchors and expires at Beijing 19:00', async () => {
  let time = new Date('2026-01-06T16:00:00+08:00');
  const calls = [];
  const costs = createChartCosts({ clock: () => time, request: async path => {
    calls.push(path);
    const query = new URL(path, 'http://localhost').searchParams;
    return { ...payload({ ...context, anchorDate: query.get('anchorDate') }),
      meta: { ...payload().meta, anchorDate: query.get('anchorDate'), fetchedAt: time.toISOString() } };
  } });
  await costs.setContext(context); await costs.setContext(context);
  await costs.setContext(null); await costs.setContext(context);
  assert.equal(calls.length, 1);
  await costs.setContext({ ...context, anchorDate: '2026-01-05' });
  assert.equal(calls.length, 2);
  await costs.setContext(context);
  assert.equal(calls.length, 2);
  time = new Date('2026-01-06T19:00:00+08:00');
  await costs.setContext(context); await costs.setContext(context);
  assert.equal(calls.length, 3);
  await costs.setContext(context, true);
  assert.match(calls.at(-1), /refresh=1/);
  assert.equal(calls.length, 4);
  assert.notEqual(bucket('2026-01-06T18:59:59+08:00'), bucket('2026-01-06T19:00:00+08:00'));
});

test('permission failures remain explicit and a manual retry recovers', async () => {
  let fail = true;
  const costs = createChartCosts({ clock: () => new Date('2026-01-06T16:00:00+08:00'), request: async () => {
    if (fail) throw new Error('没有筹码接口权限');
    return payload();
  } });
  await costs.setContext(context);
  assert.equal(costs.getSnapshot().status, 'error');
  assert.match(costs.getSnapshot().error, /权限/);
  fail = false; await costs.setContext(context, true);
  assert.equal(costs.getSnapshot().status, 'ready');
});

test('invalid response identity, price, future dates and dates are rejected', () => {
  for (const data of [{ ...payload(), key: '000001' }, { ...payload(), meta: { ...payload().meta, adjust: 'none' } },
    { ...payload(), rows: [{ ...row, date: '2026-02-30' }] }, { ...payload(), rows: [{ ...row, date: '2026-01-07' }] },
    { ...payload(), rows: [{ ...row, cost50: 99 }] }, { ...payload(), rows: [{ ...row, average: -1 }] },
    { ...payload(), rows: [row, row] }, { ...payload(), meta: { ...payload().meta, fetchedAt: undefined } }]) {
    assert.throws(() => normalizePayload(data, context), /筹码/);
  }
  assert.equal(normalizePayload({ ...payload(), rows: [{ ...row, average: null }] }, context).rows[0].average, null);
});

test('changing estimation window or source cancels and ignores obsolete responses', async () => {
  const pending = [];
  const costs = createChartCosts({ clock: () => new Date('2026-01-06T16:00:00+08:00'),
    request(path, options) { return new Promise(resolve => pending.push({ path, ...options, resolve })); } });
  const local = { ...context, source: 'local' };
  const first = costs.setContext(local);
  const second = costs.setContext({ ...local, lookback: 20 });
  assert.equal(pending[0].signal.aborted, true);
  assert.match(pending[1].path, /source=local&lookback=20/);
  const remote = costs.setContext(context);
  assert.equal(pending[1].signal.aborted, true);
  pending[2].resolve(payload()); await remote;
  const settled = costs.getSnapshot();
  pending[1].resolve(payload({ ...local, lookback: 20 })); await second;
  pending[0].resolve(payload(local)); await first;
  assert.equal(costs.getSnapshot(), settled);
  assert.equal(settled.meta.sourceMode, 'tushare');
  assert.throws(() => normalizePayload(payload(local), { ...local, lookback: 20 }), /估算窗口/);
  assert.throws(() => normalizePayload(payload(), local), /来源/);
});
