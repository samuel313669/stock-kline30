const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../frontend/industry-breadth.js'), 'utf8');
const context = { stock: '000001', period: 'day', adjust: 'none', start: '2026-01-05 15:00', end: '2026-01-06 15:00' };
const complete = id => ({ id, version: id, status: 'complete' });
const result = name => ({ industry: { name }, memberTotal: 1, series: [] });
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
async function flush() { for (let i = 0; i < 20; i++) await Promise.resolve(); }
function client(request) {
  const window = {}, timers = new Map();
  let nextTimer = 0;
  vm.runInNewContext(source, { window, AbortController,
    setTimeout: fn => { timers.set(++nextTimer, fn); return nextTimer; },
    clearTimeout: id => timers.delete(id) });
  return { subscription: window.KlineIndustryBreadth.create({ request, onChange() {} }), timers };
}

test('late creation is cancelled before a new subscription can reuse its task ID', async () => {
  const old = deferred(), cancelled = deferred(), calls = [];
  let creates = 0;
  const { subscription } = client((route, options) => {
    calls.push(route);
    if (route.endsWith('/jobs')) return ++creates === 1 ? old.promise : Promise.resolve(complete('shared'));
    if (route.endsWith('/cancel')) return cancelled.promise;
    assert.equal(options.body.version, 'shared');
    return Promise.resolve(result('当前行业'));
  });
  subscription.sync(context);
  await flush();
  subscription.stop();
  subscription.sync(context);
  await flush();
  assert.equal(creates, 1);
  old.resolve({ id: 'shared', status: 'running' });
  await flush();
  assert.equal(creates, 1, 'creation must also wait for cancellation to finish');
  cancelled.resolve({ status: 'cancelled' });
  await flush();
  assert.equal(subscription.snapshot().result.industry.name, '当前行业');
  assert.deepEqual(calls, ['/api/indicator-stats/jobs', '/api/indicator-stats/jobs/shared/cancel',
    '/api/indicator-stats/jobs', '/api/indicator-stats/query']);
});

test('rapid stock switches skip obsolete queued creates; creation failure does not poison the queue', async () => {
  const old = deferred(), stocks = [];
  const { subscription } = client((route, options) => {
    if (route.endsWith('/jobs')) {
      stocks.push(options.body.stock);
      return stocks.length === 1 ? old.promise : Promise.resolve(complete('latest'));
    }
    return Promise.resolve(result('最新行业'));
  });
  subscription.sync(context);
  await flush();
  subscription.sync({ ...context, stock: '000002' });
  subscription.sync({ ...context, stock: '000003' });
  old.reject(new Error('旧创建失败'));
  await flush();
  assert.deepEqual(stocks, ['000001', '000003']);
  assert.equal(subscription.snapshot().result.industry.name, '最新行业');
});

test('known running task cancellation completes before re-creation, even when cancellation fails', async () => {
  const cancelled = deferred(), calls = [];
  let creates = 0;
  const { subscription, timers } = client(route => {
    calls.push(route);
    if (route.endsWith('/jobs')) return Promise.resolve(++creates === 1 ? { id: 'running', status: 'running' } : complete('next'));
    if (route.endsWith('/cancel')) return cancelled.promise;
    return Promise.resolve(result('已恢复'));
  });
  subscription.sync(context);
  await flush();
  assert.equal(timers.size, 1);
  subscription.sync(context, '', true);
  await flush();
  assert.equal(timers.size, 0);
  assert.equal(creates, 1);
  cancelled.reject(new Error('取消请求失败'));
  await flush();
  assert.equal(subscription.snapshot().result.industry.name, '已恢复');
  assert.deepEqual(calls, ['/api/indicator-stats/jobs', '/api/indicator-stats/jobs/running/cancel',
    '/api/indicator-stats/jobs', '/api/indicator-stats/query']);
});

test('late polling and query responses cannot replace a new stock result', async () => {
  for (const phase of ['poll', 'query']) {
    const late = deferred();
    let creates = 0;
    const { subscription, timers } = client((route, options) => {
      if (route.endsWith('/jobs')) return Promise.resolve(++creates === 1 && phase === 'poll'
        ? { id: 'old', status: 'running' } : complete(creates === 1 ? 'old' : 'new'));
      if (route.endsWith('/cancel')) return Promise.resolve({ status: 'cancelled' });
      if (route.endsWith('/old') || options.body?.version === 'old') return late.promise;
      return Promise.resolve(result('新股票'));
    });
    subscription.sync(context);
    await flush();
    if (phase === 'poll') [...timers.values()][0]();
    subscription.sync({ ...context, stock: '000002' });
    await flush();
    assert.equal(subscription.snapshot().result.industry.name, '新股票', phase);
    late.resolve(phase === 'poll' ? complete('old') : result('旧股票'));
    await flush();
    assert.equal(subscription.snapshot().result.industry.name, '新股票', phase);
  }
});
