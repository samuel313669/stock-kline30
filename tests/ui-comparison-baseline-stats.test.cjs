const test = require('node:test');
const assert = require('node:assert/strict');
const { fs, path, JSDOM, project, setup, waitFor, jsonResponse, allTimeframesFixture, comparisonRecentResult, dates, stocks, year, savedPreferences } = require('./ui-fixture.cjs');

const fields = ['startClose', 'endClose', 'returnPct', 'segmentReturnPct', 'high', 'low', 'amplitude', 'volume', 'amount'];
const horizons = [5, 10, 15, 20];
const groupingKey = 'kline30.comparison-baseline-grouping.v1';
const anchorPreferenceKey = 'kline30.comparison-baseline-anchor.v1';
const shift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
function result(body) {
  const requested = body.days ? [body.days] : horizons;
  return { anchorDate: body.anchorDate, requestedAnchorDate: body.anchorDate, adjust: body.adjust, calendar: '共同测试日历',
    ranges: Object.fromEntries(requested.map(days => [days, {
      before: { days, start: shift(body.anchorDate, -days), end: body.anchorDate },
      after: { days, start: body.anchorDate, end: shift(body.anchorDate, days) }
    }])), segmentRanges: Object.fromEntries(requested.map(days => [days, {
      before: { days: 5, start: shift(body.anchorDate, -days), end: shift(body.anchorDate, -days + 5) },
      after: { days: 5, start: shift(body.anchorDate, days - 5), end: shift(body.anchorDate, days) }
    }])), rows: body.codes.map(key => ({ key, meta: {}, windows: Object.fromEntries(requested.map(days => [days,
      Object.fromEntries(['before', 'after'].map(side => [side, {
        startClose: 10, endClose: 12, returnPct: key === '000002' ? -10 : side === 'before' ? 20 : 25,
        segmentReturnPct: key === '000002' ? -5 : days,
        high: 13, low: 9, amplitude: 40, volume: days * 100, amount: days * 1000,
        expectedDays: days, observedDays: days, reasons: Object.fromEntries(fields.map(field => [field, '']))
      }]))])) })) };
}
function component(t, request = async (_, options) => result(options.body), options = {}) {
  const dom = new JSDOM('<section id="stats"></section>', { runScripts: 'outside-only', url: 'http://127.0.0.1:18788/' });
  const { window } = dom, root = window.document.querySelector('#stats'), requests = [];
  if (options.preference !== undefined) window.localStorage.setItem(groupingKey, options.preference);
  if (options.anchorPreference !== undefined) window.localStorage.setItem(anchorPreferenceKey, options.anchorPreference);
  if (options.storageUnavailable) Object.defineProperty(window, 'localStorage', { get() { throw new window.DOMException('Storage unavailable', 'SecurityError'); } });
  if (options.writeUnavailable) window.Storage.prototype.setItem = () => { throw new Error('Storage full'); };
  window.eval(fs.readFileSync(path.join(project, 'comparison-baseline-stats.js'), 'utf8'));
  const stats = window.createComparisonBaselineStats({ root, escapeHTML: value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]),
    request: async (route, options) => { requests.push({ route, ...options }); return request(route, options); } });
  t.after(() => { stats.dispose(); window.close(); });
  const state = { active: true, stale: false, baselineDate: '2026-02-09', anchorDate: '2026-02-09', error: '',
    reference: '000001', adjust: 'none', scopeLabel: '全部股票', stocks: [
      { key: '000001', code: '000001.SZ', name: '股票甲' }, { key: '000002', code: '000002.SZ', name: '股票乙' }
    ] };
  return { window, root, stats, state, requests, sync: () => stats.sync({ ...state }), settled: () => waitFor(() => root.getAttribute('aria-busy') === 'false') };
}
function group(ui, value) { ui.root.querySelector(`[data-baseline-stats-grouping="${value}"]`).click(); }
function currentGrouping(ui) { return ui.root.querySelector('[data-baseline-stats-grouping][aria-pressed="true"]').dataset.baselineStatsGrouping; }
function anchorMode(ui, value) { ui.root.querySelector(`[data-baseline-stats-anchor="${value}"]`).click(); }
function debounceClock(ui) {
  let now = 0, id = 0;
  const jobs = new Map();
  ui.window.setTimeout = (callback, delay) => { jobs.set(++id, { at: now + delay, callback }); return id; };
  ui.window.clearTimeout = key => jobs.delete(key);
  return { advance(ms) {
    now += ms;
    for (const [key, job] of [...jobs]) if (job.at <= now) { jobs.delete(key); job.callback(); }
  }, get size() { return jobs.size; } };
}

test('cursor dates debounce for 150ms, same-day movement only updates hints, and cached modes return immediately', async t => {
  const ui = component(t), clock = debounceClock(ui);
  ui.sync(); await ui.settled();
  const fixed = cellSnapshot(ui.root);
  ui.state.cursor = { at: '2026-02-10 10:00', pinned: false }; ui.sync();
  assert.equal(ui.requests.length, 1);
  assert.deepEqual(cellSnapshot(ui.root), fixed);
  anchorMode(ui, 'cursor'); await ui.settled();
  assert.equal(ui.requests.length, 2); // Explicit mode changes do not debounce.
  assert.equal(ui.requests[1].body.anchorMode, 'onOrBefore');
  assert.equal(ui.requests[1].body.anchorDate, '2026-02-10');
  const table = ui.root.querySelector('table');
  ui.state.cursor = { at: '2026-02-10 14:30', pinned: true }; ui.sync();
  assert.equal(ui.root.querySelector('table'), table);
  assert.match(ui.root.querySelector('.baseline-stats-anchor-date').textContent, /光标 2026-02-10 14:30 · 已固定 · 实际统计日期 2026-02-10/);
  assert.equal(clock.size, 0);
  ui.state.cursor = { at: '2026-02-11 10:00' }; ui.sync();
  assert.equal(ui.root.querySelector('table'), null);
  assert.equal(ui.root.getAttribute('aria-busy'), 'true');
  clock.advance(100);
  ui.state.cursor = { at: '2026-02-11 11:00' }; ui.sync();
  clock.advance(49); assert.equal(ui.requests.length, 2);
  clock.advance(1); assert.equal(ui.requests.length, 3); await ui.settled();
  ui.state.cursor = { at: '2026-02-12 10:00' }; ui.sync(); clock.advance(100);
  ui.state.cursor = { at: '2026-02-13 10:00' }; ui.sync(); clock.advance(50);
  assert.equal(ui.requests.length, 3);
  clock.advance(100); assert.equal(ui.requests.length, 4); await ui.settled();
  ui.state.cursor = { at: '2026-02-11 15:00' }; ui.sync();
  assert.equal(clock.size, 0); assert.ok(ui.root.querySelector('table')); assert.equal(ui.requests.length, 4);
  ui.state.cursor = null; ui.sync();
  assert.equal(ui.root.querySelector('h4').textContent, '0轴前后统计');
  assert.deepEqual(cellSnapshot(ui.root), fixed);
  assert.equal(ui.requests.length, 4);
  assert.equal(ui.root.querySelector('[data-baseline-stats-anchor="cursor"]').getAttribute('aria-pressed'), 'true');
});

test('cursor resolution is cached separately from exact dates and shows the actual completed date for all metrics', async t => {
  const ui = component(t, async (_, options) => {
    const body = options.body;
    return body.anchorMode === 'onOrBefore'
      ? { ...mixedResult({ ...body, anchorDate: '2026-02-06' }), requestedAnchorDate: body.anchorDate }
      : mixedResult(body);
  });
  ui.state.cursor = { at: ui.state.anchorDate + ' 10:00' };
  ui.state.stocks.push({ key: 'index-sh-000001', name: '上证指数' });
  ui.sync(); await ui.settled(); anchorMode(ui, 'cursor'); await ui.settled();
  assert.equal(ui.requests.length, 2);
  assert.match(ui.root.querySelector('.baseline-stats-anchor-date').textContent, /实际统计日期 2026-02-06/);
  assert.equal(ui.root.querySelector('h4').textContent, '光标前后统计');
  assert.match(ui.root.querySelector('[data-baseline-stats-dimension="segmentReturnPct"]').textContent, /前5日→光标.*光标→后5日/s);
  assert.match(ui.root.querySelector('[data-baseline-stats-dimension="dates"]').textContent, /2026-02-06/);
  assert.match(ui.root.querySelector('[data-baseline-stats-dimension="volume"] td').textContent, /有效 2\/2/);
  for (const selected of [null, '000001', 'index-sh-000001']) {
    if (selected) { ui.stats.select(selected); await ui.settled(); }
    group(ui, 'dimension');
    const snapshot = cellSnapshot(ui.root);
    group(ui, 'tradingDays');
    assert.deepEqual(cellSnapshot(ui.root), snapshot);
    assert.equal(ui.root.querySelectorAll('[data-baseline-stats-metric="segmentReturnPct"] td').length, 8);
    assert.deepEqual([...ui.root.querySelectorAll('thead tr')][0].textContent, '指标光标前光标后');
  }
  const count = ui.requests.length;
  anchorMode(ui, 'fixed'); await ui.settled();
  assert.equal(ui.requests.at(-1).body.anchorMode, 'exact');
  anchorMode(ui, 'cursor'); await ui.settled(); assert.equal(ui.requests.length, count + 1);
});

test('new cursor dates cancel subscriptions immediately and late replies cannot replace the current anchor', async t => {
  const pending = [];
  const ui = component(t, (_, options) => new Promise(resolve => pending.push({ options, resolve }))), clock = debounceClock(ui);
  ui.sync(); pending[0].resolve(result(pending[0].options.body)); await ui.settled();
  ui.state.cursor = { at: '2026-02-10 15:00' }; ui.sync(); anchorMode(ui, 'cursor');
  assert.equal(pending.length, 2);
  ui.state.cursor = { at: '2026-02-11 15:00' }; ui.sync();
  assert.equal(pending[1].options.signal.aborted, true);
  assert.equal(ui.root.querySelector('table'), null);
  pending[1].resolve(result(pending[1].options.body));
  await Promise.resolve(); assert.equal(ui.root.querySelector('table'), null);
  clock.advance(150); assert.equal(pending.length, 3);
  pending[2].resolve(result(pending[2].options.body)); await ui.settled();
  assert.match(ui.root.querySelector('.baseline-stats-anchor-date').textContent, /实际统计日期 2026-02-11/);
  ui.state.cursor = { at: '2026-02-12 15:00' }; ui.sync();
  ui.state.cursor = null; ui.sync();
  assert.equal(clock.size, 0); assert.equal(ui.requests.length, 3);
  assert.equal(ui.root.querySelector('h4').textContent, '0轴前后统计');
  ui.state.cursor = { at: '2026-02-13 15:00' }; ui.sync();
  ui.stats.dispose(); clock.advance(150); assert.equal(ui.requests.length, 3);
});

test('failed cursor statistics keep the cursor basis and reason until the cursor is cleared', async t => {
  const ui = component(t, async (_, options) => {
    if (options.body.anchorMode === 'onOrBefore') throw new Error('光标日期及之前没有可用的共同已收盘交易日。');
    return result(options.body);
  });
  ui.sync(); await ui.settled();
  ui.state.cursor = { at: '2025-01-01 10:00' }; ui.sync(); anchorMode(ui, 'cursor'); await ui.settled();
  assert.equal(ui.root.querySelector('h4').textContent, '光标前后统计');
  assert.match(ui.root.querySelector('[role="status"]').textContent, /没有可用的共同已收盘交易日/);
  assert.match(ui.root.querySelector('.baseline-stats-anchor-date').textContent, /实际统计日期 —/);
  assert.equal(ui.requests.length, 2);
  ui.state.cursor = null; ui.sync();
  assert.equal(ui.root.querySelector('h4').textContent, '0轴前后统计');
  assert.equal(ui.requests.length, 2);
});

for (const mutate of [data => { delete data.requestedAnchorDate; }, data => { data.requestedAnchorDate = '2025-01-01'; },
  data => Object.assign(data, result({ anchorDate: '2026-03-01', adjust: 'none', codes: ['000001', '000002'] }), { requestedAnchorDate: '2026-02-10' })]) {
  test(`cursor validation rejects mismatched or forward-resolved dates: ${mutate}`, async t => {
    const ui = component(t, async (_, options) => { const data = result(options.body); mutate(data); return data; });
    ui.state.cursor = { at: '2026-02-10 15:00' }; ui.sync(); anchorMode(ui, 'cursor'); await ui.settled();
    assert.match(ui.root.textContent, /光标统计响应无效/);
    assert.equal(ui.root.querySelector('h4').textContent, '光标前后统计');
  });
}

test('anchor preference survives refresh, selection, summary, hiding and initialization independently of grouping', async t => {
  const ui = component(t); ui.sync(); await ui.settled();
  anchorMode(ui, 'cursor'); group(ui, 'tradingDays');
  ui.state.cursor = { at: '2026-02-10 15:00' }; ui.sync(); await ui.settled();
  ui.stats.select('000001'); await ui.settled();
  ui.root.querySelector('[data-baseline-stats-summary]').click(); await ui.settled();
  ui.stats.refresh(); ui.sync(); await ui.settled();
  assert.equal(ui.requests.at(-1).body.anchorMode, 'onOrBefore');
  ui.state.baselineDate = ''; ui.sync(); assert.equal(ui.root.hidden, true);
  ui.state.baselineDate = ui.state.anchorDate; ui.sync(); await ui.settled();
  assert.equal(ui.root.querySelector('[data-baseline-stats-anchor="cursor"]').getAttribute('aria-pressed'), 'true');
  assert.equal(currentGrouping(ui), 'tradingDays');
  const restored = component(t, undefined, { anchorPreference: ui.window.localStorage.getItem(anchorPreferenceKey), preference: 'tradingDays' });
  restored.sync(); await restored.settled();
  assert.equal(restored.root.querySelector('h4').textContent, '0轴前后统计');
  assert.match(restored.root.querySelector('.baseline-stats-anchor-date').textContent, /当前无光标，使用0轴/);
  assert.equal(restored.root.querySelector('[data-baseline-stats-anchor="cursor"]').getAttribute('aria-pressed'), 'true');
  assert.equal(currentGrouping(restored), 'tradingDays');
});

for (const options of [{ anchorPreference: 'invalid' }, { storageUnavailable: true }, { writeUnavailable: true }]) {
  test(`anchor preference works safely with ${JSON.stringify(options)}`, async t => {
    const ui = component(t, undefined, options); ui.sync(); await ui.settled();
    assert.equal(ui.root.querySelector('[data-baseline-stats-anchor="fixed"]').getAttribute('aria-pressed'), 'true');
    const button = ui.root.querySelector('[data-baseline-stats-anchor="cursor"]'); button.focus(); button.click();
    assert.equal(ui.window.document.activeElement.dataset.baselineStatsAnchor, 'cursor');
    ui.state.cursor = { at: '2026-02-10 15:00' }; ui.sync(); await ui.settled();
    assert.equal(ui.requests.at(-1).body.anchorMode, 'onOrBefore');
  });
}

test('four tables aggregate all stock pages, show both sides, and switch to a selected stock without reloading', async t => {
  const ui = component(t); ui.state.stocks.push({ key: 'index-sh-000001', name: '上证指数' });
  ui.sync(); await ui.settled();
  group(ui, 'tradingDays');
  assert.equal(ui.root.querySelectorAll('[data-baseline-stats-days]').length, 4);
  assert.match(ui.root.querySelector('.baseline-stats-target').textContent, /列表汇总.*2只/);
  assert.deepEqual(Array.from(ui.requests[0].body.codes), ['000001', '000002']);
  const first = ui.root.querySelector('[data-baseline-stats-days="5"]');
  assert.deepEqual([...first.querySelectorAll('thead th')].map(node => node.textContent), ['指标', '0轴前', '0轴后']);
  assert.match(first.textContent, /\+5.00%/);
  assert.match(first.textContent, /\+7.50%/);
  ui.stats.select('000002'); await ui.settled();
  assert.match(ui.root.querySelector('.baseline-stats-target').textContent, /股票乙/);
  assert.match(ui.root.textContent, /最高价 \/ 元/);
  assert.match(ui.root.textContent, /-10.00%/);
  assert.equal(ui.requests.length, 1);
  ui.root.querySelector('[data-baseline-stats-summary]').click(); await ui.settled();
  assert.match(ui.root.querySelector('.baseline-stats-target').textContent, /列表汇总/);
  assert.equal(ui.requests.length, 1);
  ui.sync(); ui.sync(); assert.equal(ui.requests.length, 1);
});

test('missing metrics use their own sample counts and disclose reasons', async t => {
  const ui = component(t, async (_, options) => {
    const data = result(options.body), value = data.rows[1].windows[5].before;
    value.returnPct = null; value.reasons.returnPct = '缺少基准收盘';
    value.amount = null; value.reasons.amount = '成交额缺失';
    return data;
  });
  ui.sync(); await ui.settled();
  group(ui, 'tradingDays');
  const table = ui.root.querySelector('[data-baseline-stats-days="5"]');
  const row = label => [...table.querySelectorAll('tbody tr')].find(node => node.querySelector('th').textContent === label);
  assert.match(row('平均涨跌幅').querySelector('td').textContent, /\+20.00%有效 1\/2/);
  assert.match(row('总成交量 / 股').querySelector('td').textContent, /1,000有效 2\/2/);
  assert.match(row('总成交额 / 元').querySelector('td').textContent, /5,000有效 1\/2/);
  assert.match(row('平均涨跌幅').querySelector('td').title, /缺少基准/);
  assert.match(table.querySelector('.baseline-stats-issues').textContent, /成交额缺失/);
});

test('viewport transitions retain running baseline work with unchanged dates and objects', async t => {
  let resolve;
  const ui = component(t, (_, options) => new Promise(done => { resolve = () => done(result(options.body)); }));
  ui.sync();
  const signal = ui.requests[0].signal;
  ui.state.stale = true; ui.state.stocks = [...ui.state.stocks]; ui.sync();
  assert.equal(signal.aborted, false);
  assert.equal(ui.requests.length, 1);
  resolve(); await ui.settled();
  assert.equal(ui.root.querySelectorAll('[data-baseline-stats-dimension]').length, 10);
  ui.state.stale = false; ui.sync();
  assert.equal(ui.requests.length, 1);
});

test('batches are bounded to eight objects and two requests, and stale dates cannot replace new results', async t => {
  const pending = [];
  const ui = component(t, (_, options) => new Promise(resolve => pending.push({ options, resolve })));
  ui.state.stocks = Array.from({ length: 19 }, (_, i) => ({ key: String(i + 1).padStart(6, '0'), name: '股票' + i }));
  ui.sync(); assert.equal(pending.length, 2);
  assert.equal(pending[0].options.body.codes.length, 8);
  pending[0].resolve(result(pending[0].options.body));
  await waitFor(() => pending.length === 3);
  assert.equal(pending[2].options.body.codes.length, 3);
  ui.state.anchorDate = ui.state.baselineDate = '2026-02-10'; ui.sync();
  assert.equal(pending[1].options.signal.aborted, true);
  assert.equal(pending[2].options.signal.aborted, true);
  await waitFor(() => pending.length === 5);
  pending[3].resolve(result(pending[3].options.body)); pending[4].resolve(result(pending[4].options.body));
  await waitFor(() => pending.length === 6);
  pending[5].resolve(result(pending[5].options.body)); await ui.settled();
  pending[1].resolve(result(pending[1].options.body)); pending[2].resolve(result(pending[2].options.body));
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.match(ui.root.textContent, /0轴 2026-02-10/);
  assert.doesNotMatch(ui.root.textContent, /0轴 2026-02-09/);
  const count = ui.requests.length;
  ui.sync(); assert.equal(ui.requests.length, count);
  ui.stats.refresh(); ui.sync(); assert.equal(ui.requests.length, count + 2);
  ui.state.baselineDate = ''; ui.sync(); assert.equal(ui.root.hidden, true);
  assert.equal(pending.at(-1).options.signal.aborted, true);
});

test('scope changes return removed selections to summary and index statistics remain separate', async t => {
  const ui = component(t); ui.state.stocks.push({ key: 'index-sh-000001', name: '上证指数', code: '000001.SH' });
  ui.sync(); await ui.settled();
  ui.stats.select('index-sh-000001'); await ui.settled();
  assert.match(ui.root.textContent, /最高价 \/ 点/);
  assert.deepEqual(Array.from(ui.requests.at(-1).body.codes), ['index-sh-000001']);
  ui.state.stocks = ui.state.stocks.slice(0, 1); ui.sync(); await ui.settled();
  assert.match(ui.root.querySelector('.baseline-stats-target').textContent, /列表汇总.*1只/);
  assert.equal(ui.requests.length, 2);
});

test('invalid responses leave empty metrics with an explicit failure message', async t => {
  const ui = component(t, async (_, options) => ({ ...result(options.body), anchorDate: '2025-01-01' }));
  ui.sync(); await ui.settled();
  assert.match(ui.root.querySelector('[role="status"]').textContent, /2项加载失败/);
  assert.match(ui.root.querySelector('td[title]').title, /响应无效/);
});

test('five-day segments show independent equal-weight samples, endpoint labels, dates and colors', async t => {
  const values = {
    '000001': { before: [10, 20, 0, null], after: [-10, 0, 15, 20] },
    '000002': { before: [null, -10, 0, null], after: [10, null, null, 40] }
  };
  const ui = component(t, async (_, options) => {
    const data = result(options.body);
    for (const row of data.rows) for (const [i, days] of horizons.entries()) for (const side of ['before', 'after']) {
      const value = row.windows[days][side];
      value.segmentReturnPct = values[row.key][side][i];
      if (value.segmentReturnPct === null) value.reasons.segmentReturnPct = '缺少分段端点 <待补>';
      value.returnPct = null; value.reasons.returnPct = '缺少0轴收盘';
    }
    return data;
  });
  ui.sync(); await ui.settled();
  const section = ui.root.querySelector('[data-baseline-stats-dimension="segmentReturnPct"]');
  assert.equal(section.previousElementSibling.dataset.baselineStatsDimension, 'returnPct');
  assert.deepEqual([...section.querySelectorAll('tbody th')].map(node => node.textContent), ['1–5日', '6–10日', '11–15日', '16–20日']);
  const expected = [['+10.00%', '有效 1/2', '0.00%', '有效 2/2'], ['+5.00%', '有效 2/2', '0.00%', '有效 1/2'],
    ['0.00%', '有效 2/2', '+15.00%', '有效 1/2'], ['—', '有效 0/2', '+30.00%', '有效 2/2']];
  for (const [i, days] of horizons.entries()) {
    const cells = [...section.querySelectorAll(`[data-baseline-stats-horizon="${days}"] td`)];
    const near = days - 5;
    assert.equal(cells[0].querySelector('span').textContent, expected[i][0]);
    assert.equal(cells[0].querySelector('small:last-child').textContent, expected[i][1]);
    assert.equal(cells[1].querySelector('span').textContent, expected[i][2]);
    assert.equal(cells[1].querySelector('small:last-child').textContent, expected[i][3]);
    assert.equal(cells[0].querySelector('small').textContent, `前${days}日→${near ? '前' + near + '日' : '0轴'}`);
    assert.equal(cells[1].querySelector('small').textContent, `${near ? '后' + near + '日' : '0轴'}→后${days}日`);
    assert.ok(cells[0].title.startsWith(`${shift(ui.state.anchorDate, -days)}→${shift(ui.state.anchorDate, -near)}`));
    assert.ok(cells[1].title.startsWith(`${shift(ui.state.anchorDate, near)}→${shift(ui.state.anchorDate, days)}`));
  }
  assert.match(section.querySelector('.baseline-stats-issues').textContent, /16–20日 · 0轴前：缺少分段端点 <待补>/);
  assert.doesNotMatch(section.textContent, /缺少0轴收盘/);
  assert.equal(section.querySelector('[data-baseline-stats-horizon="15"] td span').className, 'flat');
  const snapshot = cellSnapshot(ui.root), count = ui.requests.length;
  group(ui, 'tradingDays'); assert.deepEqual(cellSnapshot(ui.root), snapshot);
  ui.stats.select('000001'); await ui.settled();
  const first = ui.root.querySelector('[data-baseline-stats-days="5"] [data-baseline-stats-metric="segmentReturnPct"]');
  assert.equal(first.querySelector('th').textContent, '每5日涨跌幅');
  assert.equal(first.querySelector('td:nth-of-type(2) span').className, 'down');
  assert.equal(first.querySelector('td:nth-of-type(2) span').textContent, '-10.00%');
  assert.equal(ui.requests.length, count);
});

for (const corrupt of [
  data => { delete data.segmentRanges; },
  data => { data.segmentRanges[10].before.end = data.anchorDate; },
  data => { data.segmentRanges[10].after.start = data.anchorDate; },
  data => { data.segmentRanges[5].after.days = 10; },
  data => { data.rows[0].windows[5].before.segmentReturnPct = '10'; },
  data => { delete data.rows[0].windows[5].before.segmentReturnPct; },
  data => { delete data.rows[0].windows[5].before.reasons.segmentReturnPct; }
]) {
  test(`invalid segment responses fail explicitly: ${corrupt}`, async t => {
    const ui = component(t, async (_, options) => { const data = result(options.body); corrupt(data); return data; });
    ui.sync(); await ui.settled();
    const section = ui.root.querySelector('[data-baseline-stats-dimension="segmentReturnPct"]');
    assert.match(section.querySelector('td').title, /响应无效/);
    assert.equal(section.querySelector('td span').textContent, '—');
  });
}

test('insufficient calendar endpoints stay missing without shifting segment boundaries', async t => {
  const ui = component(t, async (_, options) => {
    const data = result(options.body);
    for (const days of horizons) {
      if (days > 5) data.ranges[days].after.end = null;
      if (days > 10) data.ranges[days].before.start = null;
      data.segmentRanges[days].before = { days: 5, start: data.ranges[days].before.start,
        end: days === 5 ? data.anchorDate : data.ranges[days - 5].before.start };
      data.segmentRanges[days].after = { days: 5, start: days === 5 ? data.anchorDate : data.ranges[days - 5].after.end,
        end: data.ranges[days].after.end };
      for (const row of data.rows) for (const side of ['before', 'after']) {
        if (!data.segmentRanges[days][side].start || !data.segmentRanges[days][side].end) {
          row.windows[days][side].segmentReturnPct = null;
          row.windows[days][side].reasons.segmentReturnPct = '共同已收盘交易日不足';
        }
      }
    }
    return data;
  });
  ui.sync(); await ui.settled();
  const section = ui.root.querySelector('[data-baseline-stats-dimension="segmentReturnPct"]');
  const cell = (days, side) => section.querySelector(`[data-baseline-stats-horizon="${days}"] td:nth-of-type(${side})`);
  assert.match(cell(10, 2).title, new RegExp(shift(ui.state.anchorDate, 5) + '→—'));
  assert.match(cell(15, 2).title, /—→—/);
  assert.match(cell(15, 1).title, new RegExp('—→' + shift(ui.state.anchorDate, -10)));
  assert.match(cell(20, 1).title, /—→—/);
  assert.match(cell(15, 1).textContent, /—前15日→前10日有效 0\/2/);
  assert.doesNotMatch(ui.root.querySelector('[role="status"]').textContent, /加载失败/);
});

const summaryLabels = ['平均涨跌幅', '每5日平均涨跌幅', '收盘区间', '上涨占比', '下跌占比', '平盘占比', '平均振幅', '总成交量 / 股', '总成交额 / 元', '收益样本'];
const selectedLabels = (unit, volumeUnit) => ['区间涨跌幅', '每5日涨跌幅', '收盘区间', '起始收盘 / ' + unit, '终止收盘 / ' + unit, '最高价 / ' + unit, '最低价 / ' + unit, '区间振幅', '成交量 / ' + volumeUnit, '成交额 / 元', '日线覆盖'];
function cellSnapshot(root) {
  return Object.fromEntries([...root.querySelectorAll('tbody tr')].map(row => [
    row.dataset.baselineStatsMetric + ':' + row.dataset.baselineStatsHorizon,
    [...row.querySelectorAll('td')].map(cell => cell.outerHTML)
  ]));
}
function mixedResult(body) {
  const data = result(body);
  for (const [index, row] of data.rows.entries()) {
    if (row.key.startsWith('index-')) row.meta.volumeUnit = '手';
    for (const days of horizons) for (const [sideIndex, side] of ['before', 'after'].entries()) {
      const value = row.windows[days][side], base = days + sideIndex + index;
      Object.assign(value, { startClose: base, endClose: base + 2, high: base + 3, low: base - 1,
        returnPct: side === 'before' ? -days : days === 10 ? 0 : days, amplitude: days * 2,
        volume: base * 10000, amount: base * 100000000 });
      if (days === 5 && side === 'before') {
        value.amount = null; value.reasons.amount = '成交额缺失 <待补>'; value.observedDays = 4;
      }
      if (days === 10 && side === 'after') { value.returnPct = null; value.reasons.returnPct = '缺少基准收盘'; }
      if (days === 20 && side === 'after') {
        for (const field of fields) { value[field] = null; value.reasons[field] = '未来交易日不足'; }
        value.observedDays = 3;
      }
    }
  }
  return data;
}

for (const selected of [null, '000001', 'index-sh-000001']) {
  test(`both groupings preserve every cell, horizon, metric order and unit for ${selected || 'summary'}`, async t => {
    const ui = component(t, async (_, options) => mixedResult(options.body));
    ui.state.stocks.push({ key: 'index-sh-000001', name: '上证指数' });
    ui.sync(); await ui.settled();
    if (selected) { ui.stats.select(selected); await ui.settled(); }
    const labels = selected ? selectedLabels(selected.startsWith('index-') ? '点' : '元', selected.startsWith('index-') ? '手' : '股') : summaryLabels;
    const groups = [...ui.root.querySelectorAll('[data-baseline-stats-dimension]')];
    assert.equal(currentGrouping(ui), 'dimension');
    assert.equal(groups.length, labels.length);
    assert.deepEqual(groups.map(section => section.querySelector('h5').textContent), labels);
    for (const section of groups) {
      const segment = section.dataset.baselineStatsDimension === 'segmentReturnPct';
      assert.deepEqual([...section.querySelectorAll('thead th')].map(node => node.textContent), [segment ? '分段' : '交易日', '0轴前', '0轴后']);
      assert.deepEqual([...section.querySelectorAll('tbody th')].map(node => node.textContent), horizons.map(days => segment ? `${days - 4}–${days}日` : days + '个交易日'));
    }
    const snapshot = cellSnapshot(ui.root), count = ui.requests.length;
    assert.equal(Object.keys(snapshot).length, labels.length * 4);
    assert.match(snapshot['returnPct:5'][0], /class="down".*-5.00%/);
    assert.match(snapshot['returnPct:5'][1], /class="up".*\+5.00%/);
    assert.match(snapshot['returnPct:10'][1], /class="flat".*—/);
    assert.equal(ui.root.querySelector('[data-baseline-stats-dimension="amount"] td').title, '成交额缺失 <待补>');
    assert.equal(ui.root.querySelector('.baseline-stats-issues 待补'), null);
    assert.match(snapshot['amount:20'][1], /未来交易日不足/);
    if (!selected) {
      assert.match(snapshot['amount:5'][0], /有效 0\/2/);
      assert.match(snapshot['volume:5'][0], /有效 2\/2/);
    }
    const amountIssues = ui.root.querySelector('[data-baseline-stats-dimension="amount"] .baseline-stats-issues');
    assert.deepEqual([...amountIssues.querySelectorAll('p')].map(node => node.textContent), [
      '5个交易日 · 0轴前：成交额缺失 <待补>', '20个交易日 · 0轴后：未来交易日不足'
    ]);
    assert.doesNotMatch(amountIssues.textContent, /缺少基准收盘/);
    assert.match(ui.root.querySelector('[data-baseline-stats-dimension="returnPct"] .baseline-stats-issues').textContent, /10个交易日 · 0轴后：缺少基准收盘/);
    if (!selected) assert.match(ui.root.querySelector('[data-baseline-stats-dimension="upShare"] .baseline-stats-issues').textContent, /缺少基准收盘/);
    group(ui, 'tradingDays');
    const dayGroups = [...ui.root.querySelectorAll('[data-baseline-stats-days]')];
    assert.deepEqual(dayGroups.map(section => Number(section.dataset.baselineStatsDays)), horizons);
    for (const section of dayGroups) {
      assert.deepEqual([...section.querySelectorAll('thead th')].map(node => node.textContent), ['指标', '0轴前', '0轴后']);
      assert.deepEqual([...section.querySelectorAll('tbody th')].map(node => node.textContent), labels);
    }
    assert.match(dayGroups[0].querySelector('.baseline-stats-issues').textContent, /0轴前：成交额缺失 <待补>/);
    assert.doesNotMatch(dayGroups[0].querySelector('.baseline-stats-issues').textContent, /未来交易日不足/);
    assert.deepEqual(cellSnapshot(ui.root), snapshot);
    group(ui, 'dimension');
    assert.deepEqual(cellSnapshot(ui.root), snapshot);
    assert.equal(ui.requests.length, count);
    assert.ok(ui.requests.every(request => !request.signal.aborted));
  });
}

test('grouping switches during loading retain requests and focus, and results follow the current choice', async t => {
  let resolve;
  const ui = component(t, (_, options) => new Promise(done => { resolve = () => done(result(options.body)); }));
  ui.sync();
  assert.equal(ui.root.getAttribute('aria-busy'), 'true');
  const button = ui.root.querySelector('[data-baseline-stats-grouping="tradingDays"]');
  button.focus(); button.click();
  assert.equal(currentGrouping(ui), 'tradingDays');
  assert.equal(ui.window.document.activeElement.dataset.baselineStatsGrouping, 'tradingDays');
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.requests[0].signal.aborted, false);
  resolve(); await ui.settled();
  assert.equal(ui.root.querySelectorAll('[data-baseline-stats-days]').length, 4);
  assert.equal(ui.window.document.activeElement.dataset.baselineStatsGrouping, 'tradingDays');
  const next = ui.root.querySelector('[data-baseline-stats-grouping="dimension"]');
  next.focus(); next.click();
  assert.equal(ui.window.document.activeElement.dataset.baselineStatsGrouping, 'dimension');
  assert.equal(ui.root.querySelectorAll('[data-baseline-stats-dimension]').length, 10);
  assert.equal(ui.requests.length, 1);
  assert.equal(ui.requests[0].signal.aborted, false);
  assert.equal(ui.window.localStorage.getItem(groupingKey), 'dimension');
});

test('grouping survives selection, summary, baseline changes, hiding and refresh without stealing outside focus', async t => {
  const ui = component(t); ui.sync(); await ui.settled();
  group(ui, 'tradingDays');
  const outside = ui.window.document.createElement('button'); ui.root.after(outside); outside.focus();
  ui.stats.select('000001'); await ui.settled();
  assert.equal(currentGrouping(ui), 'tradingDays');
  assert.equal(ui.window.document.activeElement, outside);
  ui.root.querySelector('[data-baseline-stats-summary]').click(); await ui.settled();
  assert.equal(currentGrouping(ui), 'tradingDays');
  ui.state.anchorDate = ui.state.baselineDate = '2026-02-10'; ui.sync(); await ui.settled();
  assert.equal(currentGrouping(ui), 'tradingDays');
  ui.state.baselineDate = ''; ui.sync(); assert.equal(ui.root.hidden, true);
  ui.state.baselineDate = ui.state.anchorDate; ui.sync(); await ui.settled();
  assert.equal(currentGrouping(ui), 'tradingDays');
  ui.stats.refresh(); ui.sync(); await ui.settled();
  assert.equal(currentGrouping(ui), 'tradingDays');
  const restored = component(t, undefined, { preference: ui.window.localStorage.getItem(groupingKey) });
  restored.sync(); await restored.settled();
  assert.equal(currentGrouping(restored), 'tradingDays');
});

for (const preference of [undefined, '', 'invalid', '"tradingDays"', 'dimension', 'tradingDays']) {
  test(`grouping preference ${String(preference)} restores safely`, async t => {
    const ui = component(t, undefined, { preference }); ui.sync(); await ui.settled();
    const expected = preference === 'tradingDays' ? 'tradingDays' : 'dimension';
    assert.equal(currentGrouping(ui), expected);
    const buttons = [...ui.root.querySelectorAll('[data-baseline-stats-grouping]')];
    assert.deepEqual(buttons.map(button => button.textContent), ['按交易日', '按对比维度']);
    assert.ok(buttons.every(button => button.tagName === 'BUTTON' && button.type === 'button' && !button.disabled));
    assert.equal(buttons.filter(button => button.getAttribute('aria-pressed') === 'false').length, 1);
    assert.equal(ui.root.querySelector('.baseline-stats-grouping').getAttribute('role'), 'group');
  });
}

for (const options of [{ storageUnavailable: true }, { writeUnavailable: true }]) {
  test(`grouping works when storage ${options.storageUnavailable ? 'cannot be accessed' : 'cannot be written'}`, async t => {
    const ui = component(t, undefined, options); ui.sync(); await ui.settled();
    assert.equal(currentGrouping(ui), 'dimension');
    group(ui, 'tradingDays');
    assert.equal(currentGrouping(ui), 'tradingDays');
    assert.equal(ui.root.querySelectorAll('[data-baseline-stats-days]').length, 4);
    ui.stats.select('000001'); await ui.settled();
    assert.equal(currentGrouping(ui), 'tradingDays');
    assert.equal(ui.requests.length, 1);
  });
}

function appFixture(req) {
  if (req.route === '/api/stock-comparison/baseline-stats') return jsonResponse(result(req.body));
  if (req.route === '/api/stock-comparison/recent') return jsonResponse(comparisonRecentResult(req.body));
  if (req.route === '/api/stock-comparison/query') {
    const anchor = req.body.baselineAt || req.body.timeline[0], at = req.body.timeline.indexOf(anchor);
    return jsonResponse({ baselineAt: anchor, series: req.body.codes.map(key => ({ key,
      segments: [req.body.timeline.map((_, i) => [i, i - Math.max(0, at)])], count: req.body.timeline.length, missing: 0,
      lastAt: req.body.timeline.at(-1), lastPct: req.body.timeline.length - 1 - Math.max(0, at), meta: {} })), issues: [] });
  }
  return allTimeframesFixture(req);
}
function canvas(window) {
  window.HTMLCanvasElement.prototype.getContext = () => Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
}
async function open(ui) {
  canvas(ui.window);
  await waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false');
  ui.$('[data-view="comparison"]').click();
  await waitFor(() => ui.$('#stock-comparison').dataset.processed === '2');
}

test('dragged height persists, clamps, resets, survives fullscreen and does not reload comparison data', async t => {
  const ui = setup(t, appFixture, null); await open(ui);
  const plot = ui.$('.comparison-plot'), handle = ui.$('.comparison-height-resize');
  plot.getBoundingClientRect = () => ({ width: 1000, height: Number.parseFloat(plot.style.getPropertyValue('--comparison-plot-height')) || 420, top: 0, left: 0 });
  const pointer = (type, y) => handle.dispatchEvent(new ui.window.PointerEvent(type, { clientY: y, button: 0, bubbles: true, cancelable: true, pointerId: 7, isPrimary: true }));
  const before = ui.requests.filter(req => req.route === '/api/stock-comparison/query').length;
  pointer('pointerdown', 100); pointer('pointermove', 280); pointer('pointerup', 280);
  assert.equal(plot.dataset.plotHeight, '600');
  await waitFor(() => JSON.parse(ui.window.localStorage.getItem('kline30.page-preferences.v1')).comparisonPlotHeight === 600);
  assert.equal(ui.requests.filter(req => req.route === '/api/stock-comparison/query').length, before);
  const prefs = savedPreferences(ui);
  const restored = setup(t, appFixture, null, prefs); await open(restored);
  assert.equal(restored.$('.comparison-plot').dataset.plotHeight, '600');
  handle.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true }));
  assert.equal(plot.dataset.plotHeight, '680');
  pointer('pointerdown', 0); pointer('pointermove', -10000); pointer('pointercancel', -10000);
  assert.equal(plot.dataset.plotHeight, '300');
  pointer('pointerdown', 0); pointer('pointermove', 10000); pointer('pointerup', 10000);
  assert.equal(plot.dataset.plotHeight, '1400');
  const panel = ui.$('.comparison-panel');
  Object.defineProperty(ui.window.document, 'fullscreenElement', { configurable: true, value: panel });
  ui.window.document.dispatchEvent(new ui.window.Event('fullscreenchange'));
  pointer('pointerdown', 0); pointer('pointermove', -100);
  handle.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }));
  assert.equal(plot.dataset.plotHeight, '1400');
  Object.defineProperty(ui.window.document, 'fullscreenElement', { configurable: true, value: null });
  ui.window.document.dispatchEvent(new ui.window.Event('fullscreenchange'));
  handle.dispatchEvent(new ui.window.MouseEvent('dblclick', { button: 0, bubbles: true, cancelable: true }));
  assert.equal(plot.dataset.plotHeight, 'auto');
  await waitFor(() => JSON.parse(ui.window.localStorage.getItem('kline30.page-preferences.v1')).comparisonPlotHeight === null);
  assert.equal(ui.window.document.documentElement.classList.contains('resizing-comparison-height'), false);
  assert.deepEqual(ui.errors, []);
});

test('baseline sidebar defaults to summary, follows explicit stock selection and ignores cursor movement', async t => {
  const ui = setup(t, appFixture, null, { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, period: 'day', view: 'chart' }) });
  await open(ui);
  const input = ui.$('[data-comparison-baseline-date]'); input.value = dates[2]; input.dispatchEvent(new ui.window.Event('change'));
  await waitFor(() => ui.$('.comparison-baseline-stats [data-baseline-stats-horizon="20"]'));
  assert.match(ui.$('.baseline-stats-target').textContent, /列表汇总/);
  assert.equal(ui.$('[data-baseline-stats-grouping="dimension"]').getAttribute('aria-pressed'), 'true');
  for (const button of ui.window.document.querySelectorAll('[data-baseline-stats-grouping]')) {
    button.focus();
    for (const key of ['Enter', ' ']) {
      const event = new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      button.dispatchEvent(event); assert.equal(event.defaultPrevented, false);
    }
  }
  const count = ui.requests.filter(req => req.route === '/api/stock-comparison/baseline-stats' && !req.body.days).length;
  ui.$('[data-baseline-stats-grouping="tradingDays"]').click();
  ui.$('.stock-nav[data-key="000002"]').click();
  await waitFor(() => ui.$('.baseline-stats-target').textContent.includes('股票乙'));
  assert.equal(ui.$('[data-baseline-stats-grouping="tradingDays"]').getAttribute('aria-pressed'), 'true');
  ui.$('.comparison-focus').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  assert.equal(ui.requests.filter(req => req.route === '/api/stock-comparison/baseline-stats' && !req.body.days).length, count);
  ui.$('[data-baseline-stats-summary]').click();
  assert.match(ui.$('.baseline-stats-target').textContent, /列表汇总/);
  assert.match(ui.$('[data-comparison-baseline-span]').textContent, /股票乙/);
  assert.match(ui.$('[data-comparison-baseline-span] [data-baseline-offset="-5"]').textContent, /前5日 -10.00%/);
  const panel = ui.$('.comparison-panel'), snapshot = cellSnapshot(ui.$('.comparison-baseline-stats'));
  Object.defineProperty(ui.window.document, 'fullscreenElement', { configurable: true, value: panel });
  ui.window.document.dispatchEvent(new ui.window.Event('fullscreenchange'));
  assert.equal(ui.$('.comparison-information').parentElement, panel);
  assert.equal(ui.$('[data-baseline-stats-grouping="tradingDays"]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(cellSnapshot(ui.$('.comparison-baseline-stats')), snapshot);
  Object.defineProperty(ui.window.document, 'fullscreenElement', { configurable: true, value: null });
  ui.window.document.dispatchEvent(new ui.window.Event('fullscreenchange'));
  assert.equal(ui.$('.comparison-information').parentElement, ui.$('#chart-information'));
  assert.equal(ui.$('[data-baseline-stats-grouping="tradingDays"]').getAttribute('aria-pressed'), 'true');
  assert.equal(ui.requests.filter(req => req.route === '/api/stock-comparison/baseline-stats' && !req.body.days).length, count);
  ui.$('[data-comparison-baseline-clear]').click();
  await waitFor(() => ui.$('.comparison-baseline-stats').hidden);
  assert.deepEqual(ui.errors, []);
});

for (const period of ['30', 'day', 'week', 'month', 'cycle']) {
  test(`${period} cursor statistics follow hover, pinning and keyboard using candle end dates without moving the zero axis`, async t => {
    const ui = setup(t, req => {
      if (/^\/api\/stocks\/\d{6}$/.test(req.route) && ['week', 'month'].includes(period)) {
        const stock = stocks.find(row => row.key === req.route.split('/').at(-1));
        const groups = period === 'week' ? [[0, 4], [5, 9]] : [[0, 9]];
        return jsonResponse({ ...stock, bars: groups.map(([start, end]) => [dates[end], '15:00', 10, 12, 9, 11, 100]),
          periodStarts: Object.fromEntries(groups.map(([start, end]) => [dates[end], dates[start]])), meta: { period } });
      }
      return appFixture(req);
    }, null, { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, period, view: 'chart', adjustment: 'none' }) });
    await open(ui);
    const input = ui.$('[data-comparison-baseline-date]'); input.value = dates[2]; input.dispatchEvent(new ui.window.Event('change'));
    await waitFor(() => ui.$('.comparison-baseline-stats table') && ui.$('#stock-comparison').getAttribute('aria-busy') === 'false'
      && ui.$('#stock-comparison').dataset.drawn === '2');
    const baseline = ui.$('#stock-comparison').dataset.baseline;
    const timeline = ui.$('.stock-view').getComparisonContext().timeline;
    assert.equal(timeline[0].slice(0, 10), period === 'week' ? dates[4] : period === 'month' ? dates[9] : dates[0]);
    const statsRequests = () => ui.requests.filter(req => req.route === '/api/stock-comparison/baseline-stats');
    const statsRoot = ui.$('.comparison-baseline-stats'), chart = ui.$('.comparison-focus');
    const key = key => chart.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    const pointer = type => chart.dispatchEvent(new ui.window.PointerEvent(type, { clientX: 66, clientY: 200, button: 0, bubbles: true }));
    const count = statsRequests().length;
    ui.$('[data-baseline-stats-anchor="cursor"]').click();
    assert.equal(statsRequests().length, count);
    pointer('pointermove');
    await waitFor(() => statsRoot.querySelector('h4').textContent === '光标前后统计' && statsRoot.getAttribute('aria-busy') === 'false');
    assert.equal(statsRequests().at(-1).body.anchorDate, timeline[0].slice(0, 10));
    assert.equal(statsRequests().at(-1).body.anchorMode, 'onOrBefore');
    assert.match(ui.$('[data-comparison-baseline-span]').textContent, /光标前后区间涨跌幅/);
    assert.match(ui.$('[data-comparison-baseline-span]').textContent, new RegExp('实际统计日期 ' + timeline[0].slice(0, 10)));
    pointer('pointerleave');
    await waitFor(() => statsRoot.querySelector('h4').textContent === '0轴前后统计');
    chart.dispatchEvent(new ui.window.MouseEvent('click', { clientX: 66, clientY: 200, button: 0, bubbles: true }));
    await waitFor(() => statsRoot.querySelector('.baseline-stats-anchor-date').textContent.includes('已固定'));
    pointer('pointerleave');
    await new Promise(resolve => setTimeout(resolve, 30));
    assert.equal(statsRoot.querySelector('h4').textContent, '光标前后统计');
    key('End');
    await waitFor(() => statsRoot.getAttribute('aria-busy') === 'false' && statsRoot.querySelector('.baseline-stats-anchor-date').textContent.includes(timeline.at(-1)));
    assert.equal(statsRequests().at(-1).body.anchorDate, timeline.at(-1).slice(0, 10));
    if (period === '30') {
      const count = statsRequests().length, table = statsRoot.querySelector('table');
      key('ArrowLeft');
      await waitFor(() => statsRoot.querySelector('.baseline-stats-anchor-date').textContent.includes(timeline.at(-2)));
      assert.equal(statsRequests().length, count);
      assert.equal(statsRoot.querySelector('table'), table);
    }
    const panel = ui.$('.comparison-panel'), snapshot = cellSnapshot(statsRoot), beforeFullscreen = statsRequests().length;
    Object.defineProperty(ui.window.document, 'fullscreenElement', { configurable: true, value: panel });
    ui.window.document.dispatchEvent(new ui.window.Event('fullscreenchange'));
    assert.equal(ui.$('.comparison-information').parentElement, panel);
    assert.equal(statsRoot.querySelector('[data-baseline-stats-anchor="cursor"]').getAttribute('aria-pressed'), 'true');
    assert.deepEqual(cellSnapshot(statsRoot), snapshot);
    assert.equal(statsRequests().length, beforeFullscreen);
    key('Escape');
    await waitFor(() => statsRoot.querySelector('h4').textContent === '0轴前后统计');
    assert.equal(ui.$('#stock-comparison').dataset.baseline, baseline);
    assert.equal(input.value, dates[2]);
    assert.equal(ui.window.localStorage.getItem(anchorPreferenceKey), 'cursor');
    assert.deepEqual(ui.errors, []);
  });
}
