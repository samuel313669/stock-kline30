const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient } = require('../frontend/request-client.js');
const { SchemeStore } = require('../frontend/research-tools.js');

test('task cancellation can keep its small POST alive while leaving the page', async () => {
  const calls = [];
  const client = createClient({ fetchImpl: async (path, options) => {
    calls.push({ path, options }); return { ok: true, json: async () => ({ status: 'cancelled' }) };
  } });
  await client.request('/jobs/id/cancel', { method: 'POST', body: {}, keepalive: true });
  assert.equal(calls[0].options.keepalive, true);
  await client.request('/jobs/next');
  assert.equal(calls[1].options.keepalive, undefined);
});

test('identical requests share transport while callers cancel independently', async () => {
  let complete, calls = 0, transportSignal;
  const client = createClient({ fetchImpl: async (path, options) => {
    calls++; transportSignal = options.signal;
    await new Promise(resolve => { complete = resolve; });
    return { ok: true, json: async () => ({ value: 42 }) };
  } });
  const firstController = new AbortController();
  const first = client.request('/query', { method: 'POST', body: { b: 2, a: 1 }, signal: firstController.signal });
  const second = client.request('/query', { method: 'POST', body: { a: 1, b: 2 } });
  firstController.abort();
  await assert.rejects(first, error => error.cancelled);
  assert.equal(transportSignal.aborted, false);
  complete(); assert.deepEqual(await second, { value: 42 });
  assert.equal(calls, 1);
});

test('a cancelled queued request never starts and a timeout is distinct', async () => {
  let complete, calls = [];
  const client = createClient({ concurrency: 1, fetchImpl: async path => {
    calls.push(path);
    if (path === '/first') await new Promise(resolve => { complete = resolve; });
    return { ok: true, json: async () => ({}) };
  } });
  const first = client.request('/first');
  const controller = new AbortController();
  const queued = client.request('/old', { signal: controller.signal });
  controller.abort(); await assert.rejects(queued, error => error.cancelled);
  complete(); await first;
  const next = await client.request('/new');
  assert.deepEqual(next, {}); assert.deepEqual(calls, ['/first', '/new']);
  const timeoutClient = createClient({ timeout: 10, fetchImpl: (_, options) => new Promise((resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(Object.assign(new Error(), { name: 'AbortError' })));
  }) });
  await assert.rejects(timeoutClient.request('/slow'), error => error.timeout && !error.cancelled);
});

test('schemes survive storage round trips and retain session state on quota failure', () => {
  const values = new Map(), storage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  const store = new SchemeStore(storage);
  const original = { filters: { category: 'favorites' }, chart: { selectedTimes: [] } };
  const saved = store.save({ name: '研究一', year: 2026, settings: original });
  original.chart.selectedTimes.push('10:00');
  assert.deepEqual(new SchemeStore(storage).get(saved.id).settings.chart.selectedTimes, []);
  store.save({ id: saved.id, name: '研究二', year: 2026, settings: { value: 2 } });
  assert.equal(store.records.length, 1);
  store.storage.setItem = () => { throw new Error('quota'); };
  store.save({ name: '会话方案', year: 2026, settings: {} });
  assert.equal(store.available, false); assert.equal(store.records.length, 2);
  store.remove(saved.id); assert.equal(store.records.length, 1);
});
