const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, jsonResponse, dates, savedPreferences } = require('./ui-fixture.cjs');

const storageKey = 'kline30.favorite-groups.v2';
const boards = [
  { id: 'sh:000001', name: '上证指数', code: '000001.SH', exchange: 'sh', category: '主要指数', hasDailyData: true, hasMinuteData: false, searchKeys: ['shangzhengzhishu', 'szzs'] },
  { id: 'sz:399001', name: '深证成指', code: '399001.SZ', exchange: 'sz', category: '主要指数', hasDailyData: true },
  { id: 'sh:880038', name: '创业等权', aliases: ['创业板等权指数'], code: '880038.SH', exchange: 'sh', category: '主要指数', hasDailyData: true },
  { id: 'sh:881001', name: '煤炭', code: '881001.SH', exchange: 'sh', category: '行业', hasDailyData: true, searchKeys: ['meitan', 'mt'] },
  { id: 'index-industry-equal-X1000', name: '煤炭 · 等权', code: null, exchange: null, category: '行业', synthetic: true, calculationMethod: 'equal', industryLevel: '行业', memberTotal: 2 },
  { id: 'index-industry-median-X1000', name: '煤炭 · 中位数', code: null, exchange: null, category: '行业', synthetic: true, calculationMethod: 'median', industryLevel: '行业', memberTotal: 2 }
];
const listTasks = new Map();
function fixture(req) {
  if (req.route === '/api/board-indices') return jsonResponse({ indices: boards, meta: { industryBaselineDate: dates[0], industryCalendar: dates } });
  if (/^\/api\/(board|industry)-indices\/index-/.test(req.route)) {
    const key = req.route.split('/')[3], board = boards.find(row => (row.synthetic ? row.id : 'index-' + row.id.replace(':', '-')) === key);
    const period = new URL(req.url, 'http://local').searchParams.get('period') || 'day';
    const meta = { period, adjustmentKey: 'none', adjustment: '指数点位（不复权）', volumeUnit: '原始量', instrumentType: board.category === '行业' ? 'industry-index' : 'market-index' };
    if (req.route.endsWith('/daily-returns')) return jsonResponse({ key, rows: dates.map(date => ({ date, returnPct: 1 })), meta });
    return jsonResponse({ ...board, key, bars: dates.map((date, i) => [date, '15:00', 100 + i, 102 + i, 99 + i, 101 + i, 1000]), meta });
  }
  if (req.route === '/api/stock-comparison/query') return jsonResponse({ series: req.body.codes.map(key => ({ key,
    segments: [req.body.timeline.map((_, i) => [i, i])], count: req.body.timeline.length, missing: 0, lastPct: 1, meta: {} })), issues: [] });
  if (req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'list-breadth') {
    const id = 'favorite-list-' + listTasks.size; listTasks.set(id, req.body);
    return jsonResponse({ id, version: id, status: 'complete' });
  }
  if (req.route === '/api/indicator-stats/query' && req.body.consumer === 'list-breadth') {
    const body = listTasks.get(req.body.version), total = body.codes.length;
    return jsonResponse({ consumer: 'list-breadth', version: req.body.version, kind: body.kind, period: body.period, scopeTotal: total,
      series: body.timeline.map(at => ({ point: at, at, total, eligible: total, missing: 0, counts: { up: total, down: 0, neutral: 0 }, rates: { up: 100, down: 0, neutral: 0 } })), coverage: { success: total, issues: [] } });
  }
  return allTimeframesFixture(req);
}
const ready = ui => waitFor(() => ui.$('.stock-view') && ui.$('#app').getAttribute('aria-busy') === 'false');
const keys = ui => [...ui.window.document.querySelectorAll('.stock-nav')].map(button => button.dataset.key);
const saved = ui => JSON.parse(ui.window.localStorage.getItem(storageKey));
function change(ui, selector, value, event = 'change') {
  ui.$(selector).value = String(value); ui.$(selector).dispatchEvent(new ui.window.Event(event, { bubbles: true }));
}
function batch(ui, text) { ui.$('[data-favorite-batch-input]').value = text; ui.$('[data-favorite-batch-add]').click(); }

test('default stock view waits for a complete catalogue, then adds mixed aliases and reports bare-code ambiguity without market requests', async t => {
  let release;
  const ui = setup(t, req => req.route === '/api/board-indices' ? new Promise(resolve => { release = resolve; }) : fixture(req), null);
  await ready(ui); ui.$('#manage-favorites').click();
  assert.equal(ui.$('[data-favorite-add-type]').value, 'stocks');
  const isMarketRequest = req => /^\/api\/(?:stocks\/\d{6}|(?:board|industry)-indices\/index-[^/]+)$/.test(req.route);
  const before = ui.requests.filter(isMarketRequest).length;
  batch(ui, '股票甲 创业等权 创业板等权指数 880038.SH index-sh-880038 000001');
  assert.match(ui.$('[data-favorite-batch-result]').textContent, /等待完整指数目录/);
  assert.deepEqual(saved(ui).groups[0].codes, []);
  release(jsonResponse({ indices: boards, meta: {} }));
  await waitFor(() => ui.$('[data-favorite-batch-result]').textContent.includes('新增2项'));
  assert.deepEqual(saved(ui).groups[0].codes, ['000001', 'index-sh-880038']);
  assert.match(ui.$('[data-favorite-batch-result]').textContent, /输入重复3项.*未匹配1项/);
  assert.match(ui.$('[data-favorite-batch-result]').textContent, /000001.*多个对象.*index-sh-000001/);
  change(ui, '[data-favorite-add-type]', 'industryIndices');
  batch(ui, '股票乙 创业等权');
  assert.deepEqual(saved(ui).groups[0].codes, ['000001', 'index-sh-880038', '000002']);
  assert.equal(ui.requests.filter(isMarketRequest).length, before);
  assert.equal(ui.requests.filter(req => req.route === '/api/board-indices').length, 1, 'waiting reuses the in-flight catalogue');
  assert.deepEqual(ui.errors, []);
});

for (const cancel of ['input', 'group', 'close']) {
  test(`pending mixed batches are cancelled on ${cancel} and can be explicitly retried`, async t => {
    let release;
    const ui = setup(t, req => req.route === '/api/board-indices' ? new Promise(resolve => { release = resolve; }) : fixture(req), null);
    await ready(ui); ui.$('#manage-favorites').click();
    batch(ui, '股票甲 创业等权');
    if (cancel === 'input') change(ui, '[data-favorite-batch-input]', '股票乙', 'input');
    if (cancel === 'group') {
      change(ui, '[data-favorite-manager-group]', 8);
      change(ui, '[data-favorite-manager-group]', 0);
    }
    if (cancel === 'close') { ui.$('[data-favorite-close]').click(); ui.$('#manage-favorites').click(); }
    release(jsonResponse({ indices: boards, meta: {} }));
    await waitFor(() => !ui.$('[data-favorite-index-refresh]').disabled);
    await new Promise(resolve => ui.window.requestAnimationFrame(resolve));
    assert.ok(saved(ui).groups.every(group => !group.codes.length));
    assert.equal(ui.$('[data-favorite-batch-result]').textContent, '');
    batch(ui, ui.$('[data-favorite-batch-input]').value);
    assert.deepEqual(saved(ui).groups[0].codes, cancel === 'input' ? ['000002'] : ['000001', 'index-sh-880038']);
    assert.deepEqual(ui.errors, []);
  });
}
async function openMarket(ui) {
  ui.$('#manage-favorites').click(); change(ui, '[data-favorite-add-type]', 'marketIndices');
  await waitFor(() => ui.$('[data-favorite-add-key="index-sh-000001"]'));
}

test('manager adds stocks, market and industry indices, restores mixed favorites and opens raw index charts', async t => {
  const ui = setup(t, fixture, null); await ready(ui);
  change(ui, '#favorite-group', 8); await openMarket(ui); batch(ui, '000001.SZ');
  change(ui, '[data-favorite-add-type]', 'marketIndices');
  await waitFor(() => ui.$('[data-favorite-add-key="index-sh-000001"]'));
  change(ui, '[data-favorite-index-search]', 'szzs', 'input');
  assert.equal(ui.window.document.querySelectorAll('[data-favorite-add-key]').length, 1);
  const before = ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length;
  batch(ui, '000001.SH 上证指数 index-sh-000001');
  assert.match(ui.$('[data-favorite-batch-result]').textContent, /新增1项.*输入重复2项/);
  assert.equal(ui.$('[data-favorite-add-key="index-sh-000001"]').disabled, true);
  change(ui, '[data-favorite-add-type]', 'industryIndices');
  change(ui, '[data-favorite-index-search]', 'mt', 'input');
  ui.$('[data-favorite-add-key="index-sh-881001"]').click();
  assert.equal(ui.requests.filter(req => /^\/api\/stocks\/\d{6}$/.test(req.route)).length, before);
  assert.deepEqual(saved(ui).groups[8].codes, ['000001', 'index-sh-000001', 'index-sh-881001']);
  assert.match(ui.$('[data-favorite-member-count]').textContent, /3项/);
  assert.match(ui.$('[data-favorite-member-list]').textContent, /大盘指数.*行业指数/);
  ui.$('[data-favorite-close]').click(); ui.$('[data-category="favorites"]').click();
  assert.deepEqual(keys(ui), ['000001', 'index-sh-000001', 'index-sh-881001']);
  assert.equal(ui.$('#favorites-count').textContent, '3');
  ui.$('.stock-nav[data-key="index-sh-000001"]').click(); await ready(ui);
  assert.equal(ui.$('.stock-view').stockData.key, 'index-sh-000001');
  assert.equal(ui.$('#adjustment').disabled, true); assert.equal(ui.$('#adjustment').value, 'none');
  assert.equal(ui.$('#favorite-current').disabled, false);
  ui.$('[data-favorite-key="index-sh-000001"]').click();
  assert.deepEqual(keys(ui), ['000001', 'index-sh-881001']);
  ui.$('#favorite-current').click();
  assert.deepEqual(saved(ui).groups[8].codes, ['000001', 'index-sh-881001', 'index-sh-000001']);
  const restored = setup(t, fixture, null, savedPreferences(ui)); await ready(restored);
  assert.deepEqual(keys(restored), ['000001', 'index-sh-881001', 'index-sh-000001']);
  assert.equal(restored.$('#favorite-group').value, '8');
  assert.ok(restored.requests.some(req => req.route === '/api/board-indices'));
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('mixed favorites enter comparison together while chart and market stock statistics exclude indices', async t => {
  const ui = setup(t, fixture, null); await ready(ui); await openMarket(ui);
  ui.$('[data-favorite-add-key="index-sh-000001"]').click();
  change(ui, '[data-favorite-add-type]', 'stocks'); batch(ui, '股票乙');
  ui.$('[data-favorite-close]').click(); ui.$('[data-category="favorites"]').click();
  ui.$('[data-view="statistics"]').click(); change(ui, '#stats-scope', 'list');
  await waitFor(() => ui.requests.some(req => req.route === '/api/market-stats/query' && req.body.codes?.[0] === '000002'));
  assert.deepEqual(ui.requests.filter(req => req.route === '/api/market-stats/query').at(-1).body.codes, ['000002']);
  ui.$('[data-view="chart"]').click(); change(ui, '.sub-indicator-select', 'listMacd');
  const jobs = () => ui.requests.filter(req => req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'list-breadth');
  await waitFor(() => jobs().length);
  assert.deepEqual(jobs().at(-1).body.codes, ['000002']);
  ui.window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => {} });
  ui.$('[data-view="comparison"]').click();
  const compared = () => [...new Set(ui.requests.filter(req => req.route === '/api/stock-comparison/query').flatMap(req => req.body.codes))].sort();
  await waitFor(() => compared().length === 2);
  assert.deepEqual(compared(), ['000002', 'index-sh-000001']);
  assert.deepEqual(ui.errors, []);
});

test('industry equal and median indices can be managed across groups with independent identities', async t => {
  const ui = setup(t, fixture, null); await ready(ui); await openMarket(ui);
  change(ui, '[data-favorite-add-type]', 'industryIndices');
  change(ui, '[data-favorite-industry-type]', 'equal');
  ui.$('[data-favorite-add-key="index-industry-equal-X1000"]').click();
  change(ui, '[data-favorite-industry-type]', 'median'); batch(ui, '煤炭 · 中位数');
  const expected = ['index-industry-equal-X1000', 'index-industry-median-X1000'];
  assert.deepEqual(saved(ui).groups[0].codes, expected);
  ui.$('[data-favorite-select-all]').click(); change(ui, '[data-favorite-target]', 8); ui.$('[data-favorite-move]').click();
  assert.deepEqual(saved(ui).groups[0].codes, []); assert.deepEqual(saved(ui).groups[8].codes, expected);
  ui.$('[data-favorite-undo]').click();
  assert.deepEqual(saved(ui).groups[0].codes, expected); assert.deepEqual(saved(ui).groups[8].codes, []);
  const restored = setup(t, fixture, null, savedPreferences(ui)); await ready(restored);
  restored.$('[data-category="favorites"]').click();
  assert.deepEqual(keys(restored), expected);
  restored.$('[data-market="sz"]').click(); assert.deepEqual(keys(restored), expected);
  assert.deepEqual([...ui.errors, ...restored.errors], []);
});

test('catalogue failure preserves mixed input and saved members and allows retry in stock view', async t => {
  let release, allowIndices = false;
  const seed = { version: 2, active: 0, initialized: true, groups: Array.from({ length: 9 }, (_, i) => ({ name: `自选${i + 1}`, codes: i ? [] : ['index-sh-000001', 'index-sh-999999'] })) };
  const ui = setup(t, req => {
    if (req.route === '/api/board-indices' && !allowIndices) return release
      ? new Response(JSON.stringify({ error: '目录暂不可用' }), { status: 500 })
      : new Promise(resolve => { release = resolve; });
    return fixture(req);
  }, null, { [storageKey]: JSON.stringify(seed) });
  await waitFor(() => release);
  ui.$('#manage-favorites').click(); change(ui, '[data-favorite-add-type]', 'marketIndices');
  assert.match(ui.$('[data-favorite-index-status]').textContent, /正在读取/);
  assert.equal(ui.$('[data-favorite-batch-add]').disabled, true);
  release(new Response(JSON.stringify({ error: '目录暂不可用' }), { status: 500 }));
  await ready(ui);
  assert.match(ui.$('[data-favorite-index-status]').textContent, /读取失败/);
  assert.deepEqual(saved(ui).groups[0].codes, seed.groups[0].codes);
  change(ui, '[data-favorite-add-type]', 'stocks'); batch(ui, '股票甲');
  assert.deepEqual(saved(ui).groups[0].codes, seed.groups[0].codes);
  assert.match(ui.$('[data-favorite-batch-result]').textContent, /刷新指数目录/);
  assert.equal(ui.$('[data-favorite-batch-input]').value, '股票甲');
  allowIndices = true;
  ui.$('[data-favorite-index-refresh]').click();
  await waitFor(() => !ui.$('[data-favorite-index-refresh]').disabled);
  batch(ui, '股票甲 创业等权');
  change(ui, '[data-favorite-add-type]', 'marketIndices');
  await waitFor(() => ui.$('[data-favorite-add-key="index-sh-000001"]'));
  assert.equal(ui.$('[data-favorite-add-key="index-sh-000001"]').disabled, true);
  assert.match(ui.$('[data-favorite-member-list]').textContent, /上证指数.*index-sh-999999.*暂不在当前目录/);
  assert.deepEqual(saved(ui).groups[0].codes, [...seed.groups[0].codes, '000001', 'index-sh-880038']);
  assert.deepEqual(ui.errors, []);
});
