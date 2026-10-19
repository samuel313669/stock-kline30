const test = require('node:test');
const assert = require('node:assert/strict');
const { fs, path, JSDOM, project, waitFor } = require('./ui-fixture.cjs');
const { baselineResult, horizons, fields, shift } = require('./baseline-stats-fixture.cjs');

const percent = value => Number.isFinite(value) ? (value > 0 ? '+' : '') + value.toFixed(2) + '%' : '—';
function sandbox(t, respond = async body => baselineResult(body)) {
  const { window } = new JSDOM('<main></main>', { runScripts: 'outside-only', url: 'http://localhost/' });
  window.eval(fs.readFileSync(path.join(project, 'comparison-baseline-stats.js'), 'utf8'));
  const requests = [], widgets = [];
  const store = window.createBaselineStatisticsStore({ request: async (_, options) => {
    requests.push(options); return respond(options.body, options);
  } });
  t.after(() => { widgets.forEach(widget => widget.stats.dispose()); window.close(); });
  function widget() {
    const root = window.document.createElement('section'), topRoot = window.document.createElement('header');
    window.document.querySelector('main').append(root, topRoot);
    const stats = window.createComparisonBaselineStats({ root, topRoot, store, escapeHTML: value => String(value) });
    const stocks = [{ key: '000001', code: '000001.SZ', name: '股票甲' }, { key: 'index-sh-000001', code: '000001.SH', name: '上证指数' }];
    const state = { stocks, currentStock: stocks[0], active: true, baselineDate: '2026-02-09', anchorDate: '2026-02-09',
      reference: '000001', adjust: 'none', syntheticBaseline: '2026-01-05' };
    const ui = { root, topRoot, stats, state, sync: () => stats.sync({ ...state }),
      settled: () => waitFor(() => root.getAttribute('aria-busy') === 'false' && topRoot.getAttribute('aria-busy') === 'false') };
    widgets.push(ui); return ui;
  }
  return { window, requests, store, widget };
}
async function finish(pending) {
  for (let round = 0; round < 12; round++) {
    const ready = pending.filter(item => !item.resolved && !item.options.signal.aborted);
    if (!ready.length) return;
    for (const item of ready) { item.resolved = true; item.resolve(baselineResult(item.body)); }
    await new Promise(resolve => setImmediate(resolve));
  }
  throw new Error('Statistics requests did not drain');
}
function assertReadings(ui, row) {
  assert.equal(ui.topRoot.querySelectorAll('[data-baseline-offset]').length, 13);
  for (const days of horizons) for (const side of ['before', 'after']) {
    const offset = side === 'before' ? -days : days, expected = percent(row.windows[days][side].returnPct);
    const top = ui.topRoot.querySelector(`[data-baseline-offset="${offset}"]`);
    assert.equal(top.textContent, `${side === 'before' ? '前' : '后'}${days}日 ${expected}`);
    const info = ui.root.querySelector(`[data-baseline-stats-metric="returnPct"][data-baseline-stats-horizon="${days}"] td:${side === 'before' ? 'first' : 'last'}-of-type span`);
    assert.equal(info.textContent, expected);
  }
}

for (const [start, base, end] of [[10, 12, 15], [15, 12, 10], [12, 12, 12]]) {
  test(`top and information use identical endpoint returns for ${start}→${base}→${end}, stocks and indices`, async t => {
    const responses = [];
    const box = sandbox(t, async body => {
      const result = baselineResult(body);
      for (const row of result.rows) for (const days of Object.keys(row.windows)) for (const side of ['before', 'after']) {
        Object.assign(row.windows[days][side], { startClose: side === 'before' ? start : base, endClose: side === 'before' ? base : end,
          returnPct: ((side === 'before' ? base / start : end / base) - 1) * 100 });
      }
      responses.push(result); return result;
    });
    const ui = box.widget();
    for (const stock of ui.state.stocks) {
      ui.state.currentStock = stock; ui.stats.select(stock.key); ui.sync(); await ui.settled();
      const row = responses.flatMap(result => result.rows).find(row => row.key === stock.key);
      assertReadings(ui, row);
      assert.equal(ui.topRoot.querySelector('[data-baseline-offset="0"]').textContent, '0日 0.00%');
      const count = box.requests.length;
      ui.root.querySelector('[data-baseline-stats-summary]').click(); await ui.settled();
      assert.match(ui.root.querySelector('.baseline-stats-target').textContent, /列表汇总/);
      assert.match(ui.topRoot.textContent, new RegExp(stock.name));
      assert.equal(box.requests.length, count);
    }
  });
}

test('missing interval endpoints or factors preserve reasons; zero needs evidence of a valid anchor', async t => {
  let validAnchor = false;
  const box = sandbox(t, async body => {
    const result = baselineResult(body);
    if (result.ranges[20]) { result.ranges[20].before.start = null; result.segmentRanges[20].before.start = null; }
    for (const row of result.rows) for (const days of Object.keys(row.windows)) for (const side of ['before', 'after']) {
      const value = row.windows[days][side];
      for (const field of fields) { value[field] = null; value.reasons[field] = field === 'returnPct' ? Number(days) === 20 ? '历史交易日不足。' : '端点缺少复权因子。' : '缺少基准收盘或因子。'; }
      if (validAnchor) value[side === 'before' ? 'endClose' : 'startClose'] = 12;
    }
    return result;
  });
  const ui = box.widget(); ui.stats.select('000001'); ui.sync(); await ui.settled();
  for (const point of ui.topRoot.querySelectorAll('[data-baseline-offset]')) assert.match(point.textContent, /—$/);
  assert.match(ui.topRoot.querySelector('[data-baseline-offset="-20"]').title, /—→2026-02-09 · 历史交易日不足/);
  assert.match(ui.topRoot.querySelector('[data-baseline-offset="5"]').title, /端点缺少复权因子/);
  assert.match(ui.topRoot.querySelector('[data-baseline-offset="0"]').title, /缺少基准收盘或因子/);
  validAnchor = true; ui.stats.refresh(); ui.sync(); await ui.settled();
  assert.equal(ui.topRoot.querySelector('[data-baseline-offset="0"]').textContent, '0日 0.00%');
  assert.equal(ui.topRoot.querySelector('[data-baseline-offset="20"]').textContent, '后20日 —');
});

test('subscribers reuse in-flight objects, keep work for remaining readers and reject replies after the last reader leaves', async t => {
  const pending = [];
  const box = sandbox(t, (body, options) => new Promise(resolve => pending.push({ body, options, resolve })));
  const first = box.widget(), second = box.widget();
  first.sync(); second.sync();
  assert.equal(pending.length, 2);
  first.stats.select('000001');
  assert.equal(pending.length, 2);
  assert.equal(pending[0].options.signal.aborted, false);
  first.stats.stop(); assert.equal(pending[0].options.signal.aborted, false);
  second.stats.stop(); assert.equal(pending[0].options.signal.aborted, true);
  const canceledCount = pending.length;
  for (const item of pending) { item.resolved = true; item.resolve(baselineResult(item.body)); }
  await new Promise(resolve => setImmediate(resolve));
  first.sync(); assert.equal(pending.length, canceledCount + 2);
  await finish(pending); await first.settled();
  const count = pending.length;
  second.sync(); await second.settled(); assert.equal(pending.length, count);
});

test('top adds both 30/40-day intervals and colors returns continuously by absolute magnitude', async t => {
  const box = sandbox(t, async body => {
    const result = baselineResult(body);
    for (const row of result.rows) for (const days of Object.keys(row.windows)) {
      const value = ({ 5: 1, 10: 5, 15: 20, 20: 40, 30: 80, 40: 0 })[days];
      row.windows[days].before.returnPct = value;
      row.windows[days].after.returnPct = -value;
      if (Number(days) === 40) {
        row.windows[days].before.returnPct = null;
        row.windows[days].before.reasons.returnPct = '缺少端点复权因子。';
      }
    }
    return result;
  });
  const ui = box.widget(); ui.stats.select('000001'); ui.sync(); await ui.settled();
  const point = offset => ui.topRoot.querySelector(`[data-baseline-offset="${offset}"]`);
  assert.deepEqual(Array.from(ui.topRoot.querySelectorAll('[data-baseline-offset]'), node => Number(node.dataset.baselineOffset)), [-40, -30, -20, -15, -10, -5, 0, 5, 10, 15, 20, 30, 40]);
  assert.equal(point(-30).textContent, '前30日 +80.00%');
  assert.equal(point(30).textContent, '后30日 -80.00%');
  assert.equal(point(-40).textContent, '前40日 —');
  assert.equal(point(40).textContent, '后40日 0.00%');
  assert.match(point(-40).title, /缺少端点复权因子/);
  assert.ok(point(-30).title.startsWith(shift(ui.state.anchorDate, -30) + '→' + ui.state.anchorDate));
  assert.ok(point(40).title.startsWith(ui.state.anchorDate + '→' + shift(ui.state.anchorDate, 40)));
  const lightness = offset => point(offset).style.color.match(/\d+/g).map(Number).reduce((sum, channel) => sum + channel);
  for (const sign of [-1, 1]) {
    assert.ok(lightness(5 * sign) > lightness(10 * sign));
    assert.ok(lightness(10 * sign) > lightness(15 * sign));
    assert.ok(lightness(15 * sign) > lightness(20 * sign));
    assert.equal(point(20 * sign).style.color, point(30 * sign).style.color);
  }
  assert.equal(point(-40).style.color, 'var(--muted)');
  assert.equal(point(40).style.color, 'var(--muted)');
  assert.deepEqual(box.requests.map(request => request.body.days || 'default'), ['default', 30, 40]);
  ui.state.cursor = { at: ui.state.anchorDate + ' 10:00' };
  ui.sync(); ui.root.querySelector('[data-baseline-stats-anchor="cursor"]').click(); await ui.settled();
  const count = box.requests.length;
  ui.state.cursor = { at: ui.state.anchorDate + ' 14:30', pinned: true }; ui.sync();
  assert.equal(box.requests.length, count);
  ui.state.cursor = null; ui.sync(); await ui.settled();
  assert.equal(box.requests.length, count);
});

test('invalid extra horizons keep their own missing reasons and never replace valid default statistics', async t => {
  const box = sandbox(t, async body => {
    const data = baselineResult(body);
    if (body.days === 30) data.anchorDate = '2025-01-01';
    if (body.days === 40) data.calendar = '已变化的日历';
    return data;
  });
  const ui = box.widget(); ui.stats.select('000001'); ui.sync(); await ui.settled();
  assert.equal(ui.topRoot.querySelector('[data-baseline-offset="-5"]').textContent, '前5日 +20.00%');
  assert.equal(ui.topRoot.querySelector('[data-baseline-offset="20"]').textContent, '后20日 +25.00%');
  assert.equal(ui.topRoot.querySelector('[data-baseline-offset="30"]').textContent, '后30日 —');
  assert.match(ui.topRoot.querySelector('[data-baseline-offset="30"]').title, /统计响应无效/);
  assert.equal(ui.topRoot.querySelector('[data-baseline-offset="40"]').textContent, '后40日 —');
  assert.match(ui.topRoot.querySelector('[data-baseline-offset="40"]').title, /共同交易日历已变化/);
  assert.doesNotMatch(ui.root.querySelector('.baseline-stats-status').textContent, /加载失败/);
  assert.equal(ui.root.querySelector('[data-baseline-stats-metric="returnPct"] td span').textContent, '+20.00%');
});

test('refresh clears every reader immediately and parameter changes never display earlier values', async t => {
  const pending = [];
  const box = sandbox(t, (body, options) => new Promise(resolve => pending.push({ body, options, resolve })));
  const first = box.widget(), second = box.widget(); first.sync(); second.sync();
  await finish(pending); await first.settled(); await second.settled();
  const start = pending.length; box.store.refresh();
  for (const ui of [first, second]) {
    assert.match(ui.topRoot.textContent, /实际统计日期 —/);
    assert.equal(ui.topRoot.querySelector('[data-baseline-offset="0"]').textContent, '0日 —');
  }
  assert.equal(pending[start].body.refresh, true);
  await finish(pending); await first.settled();
  for (const field of ['anchorDate', 'reference', 'adjust', 'syntheticBaseline']) {
    first.state[field] = { anchorDate: '2026-02-10', reference: 'index-sh-000001', adjust: 'qfq', syntheticBaseline: '2026-01-06' }[field];
    first.sync();
    assert.equal(first.topRoot.querySelector('[data-baseline-offset="-5"]').textContent, '前5日 —');
    await finish(pending); await first.settled();
  }
});

test('parameter cache evicts the least recently used group after four and retains shared batches of eight with two concurrent', async t => {
  const pending = [];
  const box = sandbox(t, (body, options) => new Promise(resolve => pending.push({ body, options, resolve })));
  const params = { reference: '000001', anchorDate: '2026-02-09', anchorMode: 'exact', adjust: 'none' };
  const codes = Array.from({ length: 19 }, (_, i) => String(i).padStart(6, '0'));
  let snapshot;
  let release = box.store.subscribe(params, codes, value => { snapshot = value; });
  assert.equal(pending.length, 2); assert.equal(pending[0].body.codes.length, 8);
  pending[0].resolve(baselineResult(pending[0].body)); await waitFor(() => pending.length === 3);
  assert.equal(pending[2].body.codes.length, 3);
  pending[1].resolve(baselineResult(pending[1].body)); pending[2].resolve(baselineResult(pending[2].body));
  await waitFor(() => !snapshot.loading); release();
  for (const anchorDate of ['2026-02-10', '2026-02-11', '2026-02-12', '2026-02-13']) {
    release = box.store.subscribe({ ...params, anchorDate }, ['000000'], value => { snapshot = value; });
    pending.at(-1).resolve(baselineResult(pending.at(-1).body)); await waitFor(() => !snapshot.loading); release();
  }
  assert.equal(box.store.has(params, ['000000']), false);
  assert.equal(box.store.has({ ...params, anchorDate: '2026-02-10' }, ['000000']), true);
});

test('refresh survives a page reload cancellation and is consumed by the replacement request', async t => {
  const pending = [];
  const box = sandbox(t, (body, options) => new Promise(resolve => pending.push({ body, options, resolve })));
  const ui = box.widget(); ui.sync();
  await finish(pending); await ui.settled();
  const start = pending.length;
  box.store.refresh(); ui.stats.stop();
  assert.equal(pending[start].options.signal.aborted, true);
  ui.sync(); assert.equal(pending[start + 2].body.refresh, true);
  await finish(pending); await ui.settled();
  const next = pending.length;
  ui.state.anchorDate = '2026-02-10'; ui.sync();
  assert.equal(pending[next].body.refresh, false);
  await finish(pending); await ui.settled();
});

test('baseline preference broadcasts across pages, uses each page cursor and does not resume stopped readers', async t => {
  const box = sandbox(t), first = box.widget(), second = box.widget();
  first.state.cursor = { at: '2026-02-10 15:00' }; second.state.cursor = { at: '2026-02-11 15:00' };
  first.sync(); second.sync(); await first.settled(); await second.settled();
  first.root.querySelector('[data-baseline-stats-anchor="cursor"]').click(); await first.settled(); await second.settled();
  assert.match(first.topRoot.textContent, /光标前后区间涨跌幅 · 实际统计日期 2026-02-10/);
  assert.match(second.topRoot.textContent, /光标前后区间涨跌幅 · 实际统计日期 2026-02-11/);
  first.stats.stop(); const count = box.requests.length;
  second.root.querySelector('[data-baseline-stats-anchor="fixed"]').click(); await second.settled();
  assert.equal(box.requests.length, count);
  assert.equal(first.topRoot.querySelector('[data-baseline-offset="0"]').textContent, '0日 —');
  second.state.cursor = null; second.sync();
  assert.match(second.topRoot.textContent, /0轴前后区间涨跌幅/);
});
