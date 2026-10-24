const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, allTimeframesFixture, comparisonRecentResult, dates, year } = require('./ui-fixture.cjs');

const values = {
  '000001': { recent3: 3, recent6: -2, recent10: 8, recent20: 12, days6to10: -4, days11to20: 6 },
  '000002': { recent3: -1, recent6: 4, recent10: 5, recent20: 18, days6to10: 9, days11to20: null }
};
function rangeResult(body) {
  const data = comparisonRecentResult(body);
  data.rows.forEach(row => {
    for (const [name, value] of Object.entries(values[row.key])) row.ranges[name] = { returnPct: value, reason: value === null ? '缺少区间基准收盘行情' : '' };
    if (Object.hasOwn(values[row.key], 'recent' + body.days)) row.returnPct = values[row.key]['recent' + body.days];
  });
  return data;
}
function fixture(req) {
  if (req.route === '/api/stock-comparison/recent') return jsonResponse(rangeResult(req.body));
  if (req.route === '/api/stock-comparison/query') return jsonResponse({ series: req.body.codes.map(key => ({ key,
    segments: [req.body.timeline.map((_, i) => [i, i === 0 ? 0 : key === '000001' ? i : -i])],
    count: req.body.timeline.length, missing: 0, lastAt: req.body.timeline.at(-1), lastPct: key === '000001' ? 4 : -4, meta: {} })), issues: [] });
  return allTimeframesFixture(req);
}
function create(t, intercept, extraStorage = {}) {
  const storage = { 'kline30.page-preferences.v1': JSON.stringify({ version: 1, year, stock: '000001', period: 'day',
    windows: { day: 5 }, view: 'chart' }), ...extraStorage };
  const ui = setup(t, req => intercept?.(req) || fixture(req), null, storage);
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  ui.window.HTMLCanvasElement.prototype.getContext = () => drawing;
  return ui;
}
async function open(ui) {
  await waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false');
  ui.$('[data-view="comparison"]').click();
  await waitFor(() => ui.$('#stock-comparison').dataset.drawn === '2' && ui.$('[data-comparison-return="recent10"]').textContent !== '—');
}
const reads = (ui, route = '/api/stock-comparison/recent') => ui.requests.filter(req => req.route === route);

test('six fixed columns sort the full navigation scope and reuse one batch of range data', async t => {
  const ui = create(t); await open(ui);
  const order = ['days6to10', 'days11to20', 'recent3', 'recent6', 'recent10', 'recent20'];
  assert.deepEqual([...ui.window.document.querySelectorAll('[data-sort-range]')].map(button => button.dataset.sortRange), order);
  assert.deepEqual([...ui.window.document.querySelectorAll('[data-comparison-sort-column]')].slice(0, 6).map(button => button.dataset.comparisonSortColumn), order);
  assert.deepEqual([...ui.$('[data-comparison-row="000001"]').querySelectorAll('[data-comparison-return]')].slice(0, 6).map(cell => cell.dataset.comparisonReturn), order);
  const cell = (key, name) => ui.$(`[data-comparison-row="${key}"] [data-comparison-return="${name}"]`);
  assert.equal(cell('000001', 'recent3').textContent, '+3.00%');
  assert.equal(cell('000001', 'recent6').textContent, '-2.00%');
  assert.equal(ui.$('[data-comparison-row="000001"]').children.length, 17);
  assert.equal(ui.$('[data-comparison-row="000001"] [data-comparison-market-cap]').textContent, '—');
  assert.equal(cell('000001', 'recent10').textContent, '+8.00%');
  assert.equal(cell('000001', 'recent20').textContent, '+12.00%');
  assert.equal(cell('000001', 'days6to10').textContent, '-4.00%');
  assert.equal(cell('000002', 'days11to20').textContent, '—');
  assert.match(cell('000002', 'days11to20').title, /缺少区间基准/);
  assert.match(cell('000001', 'recent10').title, /收盘 →.*测试日历/);
  const before = reads(ui).length, overview = reads(ui, '/api/stock-comparison/query').filter(req => req.body.maxPoints === 800).length;
  for (const [name, first] of [['recent3', '000001'], ['recent6', '000002'], ['recent10', '000001'], ['recent20', '000002'], ['days6to10', '000002'], ['days11to20', '000001']]) {
    ui.$(`[data-comparison-sort-column="${name}"]`).click();
    assert.equal(ui.$('.stock-nav').dataset.key, first);
    assert.equal(ui.$(`[data-sort-column="${name}"]`).getAttribute('aria-sort'), 'descending');
    assert.equal(ui.$(`[data-sort-range="${name}"]`).getAttribute('aria-pressed'), 'true');
    if (name === 'recent3' || name === 'recent6') {
      ui.$(`[data-comparison-sort-column="${name}"]`).click();
      assert.equal(ui.$('.stock-nav').dataset.key, first === '000001' ? '000002' : '000001');
      assert.equal(ui.$(`[data-sort-column="${name}"]`).getAttribute('aria-sort'), 'ascending');
    }
  }
  ui.$('[data-comparison-sort-column="days11to20"]').click();
  assert.equal(ui.$('.stock-nav').dataset.key, '000001'); // Missing values sort last in either direction.
  assert.equal(reads(ui).length, before);
  assert.equal(reads(ui, '/api/stock-comparison/query').filter(req => req.body.maxPoints === 800).length, overview);
  assert.equal(reads(ui)[0].body.endDate, ui.$('.stock-view').getDateWindow().end);
  assert.equal(reads(ui)[0].body.includeRanges, true);
  assert.deepEqual(ui.errors, []);
});

test('every cell and row keyboard activation highlight the stock without replacing the anchor or window', async t => {
  const ui = create(t); await open(ui);
  const anchor = ui.$('.stock-view'), windowBefore = anchor.getDateWindow(), before = reads(ui).length;
  for (let column = 0; column < 16; column++) {
    const key = column % 2 ? '000001' : '000002';
    ui.$(`[data-comparison-row="${key}"]`).children[column].click();
    await waitFor(() => ui.$('[data-comparison-info-title]').textContent.includes(key));
    assert.equal(ui.$('.comparison-selected').dataset.comparisonRow, key);
    assert.equal(ui.$(`.stock-nav[data-key="${key}"]`).getAttribute('aria-current'), 'true');
    assert.equal(ui.$('.stock-view'), anchor);
    assert.deepEqual(anchor.getDateWindow(), windowBefore);
  }
  const row = ui.$('[data-comparison-row="000001"]'); row.focus();
  row.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
  assert.equal(ui.window.document.activeElement.dataset.comparisonRow, '000001');
  assert.equal(ui.$('.comparison-selected').dataset.comparisonRow, '000001');
  assert.equal(reads(ui).length, before);
  assert.deepEqual(ui.errors, []);
});

test('new window ranges clear old readings and ignore late responses after another window change', async t => {
  const held = [];
  const ui = create(t, req => req.route === '/api/stock-comparison/recent'
    ? new Promise(resolve => held.push({ req, resolve })) : null);
  await waitFor(() => ui.$('.chart-svg')); ui.$('[data-view="comparison"]').click();
  await waitFor(() => held.length === 1);
  held[0].resolve(jsonResponse(rangeResult(held[0].req.body))); await waitFor(() => ui.$('[data-comparison-return="recent10"]').textContent === '+8.00%');
  ui.$('[data-comparison-earliest]').click(); await waitFor(() => held.length === 2);
  await waitFor(() => ui.$('[data-comparison-return="recent10"]').textContent === '—');
  assert.equal(held[1].req.body.endDate, dates[4]);
  // A third, uncached cutoff supersedes the unfinished historical request.
  const slider = ui.$('[data-comparison-slider]'); slider.value = '1'; slider.dispatchEvent(new ui.window.Event('input'));
  await waitFor(() => held.length === 3);
  assert.equal(held[1].req.signal.aborted, true);
  const fresh = rangeResult(held[2].req.body); fresh.rows.forEach(row => {
    row.ranges.recent3.returnPct = 33; row.ranges.recent6.returnPct = 66; row.ranges.recent10.returnPct = 77;
  });
  held[2].resolve(jsonResponse(fresh)); await waitFor(() => ui.$('[data-comparison-return="recent10"]').textContent === '+77.00%');
  const late = rangeResult(held[1].req.body); late.rows.forEach(row => {
    row.ranges.recent3.returnPct = 999; row.ranges.recent6.returnPct = 999; row.ranges.recent10.returnPct = 999;
  });
  held[1].resolve(jsonResponse(late)); await new Promise(resolve => ui.window.requestAnimationFrame(resolve));
  assert.equal(ui.$('[data-comparison-return="recent10"]').textContent, '+77.00%');
  assert.equal(ui.$('[data-comparison-return="recent3"]').textContent, '+33.00%');
  assert.equal(ui.$('[data-comparison-return="recent6"]').textContent, '+66.00%');
  assert.match(ui.$('[data-comparison-recent-range]').textContent, new RegExp(held[2].req.body.endDate));
  assert.deepEqual(ui.errors, []);
});

test('range sort restores from browser settings and reference refresh invalidates completed range caches', async t => {
  const ui = create(t, null, { 'kline30.stock-comparison-sort.v1': JSON.stringify({ mode: 'range', range: 'recent6', order: 'asc', days: 20 }) });
  await open(ui);
  assert.equal(ui.$('.stock-nav').dataset.key, '000001');
  assert.equal(ui.$('[data-sort-column="recent6"]').getAttribute('aria-sort'), 'ascending');
  const before = reads(ui).length;
  ui.$('[data-comparison-refresh]').click();
  await waitFor(() => reads(ui).length > before && reads(ui).at(-1).body.refresh === true);
  assert.equal(ui.$('[data-sort-range="recent6"]').getAttribute('aria-pressed'), 'true');
  assert.deepEqual(ui.errors, []);
});

test('custom recent three and six days select the matching fixed header and shortcut', async t => {
  const ui = create(t); await open(ui);
  for (const days of [3, 6]) {
    const input = ui.$('#comparison-sort-days'); input.value = String(days);
    input.dispatchEvent(new ui.window.Event('change'));
    await waitFor(() => reads(ui).at(-1).body.days === days
      && ui.$('.stock-nav').dataset.key === (days === 3 ? '000001' : '000002'));
    assert.equal(ui.$(`[data-sort-column="recent${days}"]`).getAttribute('aria-sort'), 'descending');
    assert.equal(ui.$(`[data-sort-range="recent${days}"]`).getAttribute('aria-pressed'), 'true');
    assert.equal(reads(ui).at(-1).body.endDate, ui.$('.stock-view').getDateWindow().end);
  }
  assert.deepEqual(ui.errors, []);
});

function cursorKey(ui, key, target = ui.$('.comparison-focus'), options = {}) {
  const event = new ui.window.KeyboardEvent('keydown', { key, code: key === '/' ? 'Slash' : key,
    bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event); return event.defaultPrevented;
}
function cursorResult(body, sampled = false) {
  return { series: body.codes.map(key => {
    const values = key === '000001' ? [0, 10, -5, 15, 4] : [0, -2, null, 3, -4];
    const segments = []; let current = [], last = null, count = 0;
    body.timeline.forEach((at, i) => {
      const value = values[i];
      if (value === null) { if (current.length) segments.push(current); current = []; return; }
      count++; last = { at, value };
      if (!sampled || i !== 2) current.push([i, value]);
    });
    if (current.length) segments.push(current);
    return { key, segments, count, missing: body.timeline.length - count, sampled,
      lastAt: last.at, lastPct: last.value, meta: {} };
  }), issues: [] };
}

test('comparison stock-list button and slash preserve list search while letters open independent global search', async t => {
  for (const width of [1440, 390]) {
    const ui = create(t); await open(ui);
    const { $, window } = ui, anchor = $('.stock-view'), before = anchor.getDateWindow();
    if (width === 390) { window.innerWidth = width; window.dispatchEvent(new window.Event('resize')); }
    else $('#toggle-left-sidebar').click();
    assert.equal($('#stock-navigation').hidden, true);
    const controls = $('.layout-controls');
    assert.equal(controls.closest('header').parentElement.id, 'stock-comparison');
    $('[data-comparison-list]').click();
    assert.equal($('#stock-navigation').hidden, false); assert.equal(window.document.activeElement, $('#stock-search'));
    $('#stock-search').value = 'gp'; $('#stock-search').dispatchEvent(new window.Event('input'));
    assert.equal(cursorKey(ui, '/', $('#stock-search')), false);
    $('#toggle-left-sidebar').click();
    assert.equal(cursorKey(ui, '/'), true); assert.equal(window.document.activeElement, $('#stock-search'));
    assert.equal($('#stock-navigation').hidden, false); assert.equal($('#stock-search').value, 'gp');
    assert.equal($('#global-stock-search').hidden, true);
    $('#toggle-left-sidebar').click();
    assert.equal(cursorKey(ui, 'g'), true); assert.equal(window.document.activeElement, $('#global-stock-search-input'));
    assert.equal($('#stock-navigation').hidden, true);
    $('#global-search-close').click();
    $('[data-comparison-list]').click(); assert.equal($('#stock-search').value, 'gp');
    assert.equal($('#stock-search').selectionEnd, 2);
    $('#shortcuts-enabled').checked = false;
    assert.equal(cursorKey(ui, '/'), false); assert.equal($('#global-stock-search').hidden, true);
    assert.equal($('.stock-view'), anchor); assert.deepEqual(anchor.getDateWindow(), before);
    assert.deepEqual(ui.errors, []);
  }
});

test('coverage returns, dates, counts and sorting follow the cursor without filling missing observations', async t => {
  const ui = create(t, req => {
    if (req.route === '/api/stock-comparison/query') return jsonResponse(cursorResult(req.body));
    if (req.route === '/api/stock-comparison/recent') {
      const data = rangeResult(req.body), multiplier = dates.indexOf(req.body.endDate) + 1;
      data.rows.forEach(row => Object.values(row.ranges).forEach(value => { if (value.returnPct !== null) value.returnPct *= multiplier; }));
      return jsonResponse(data);
    }
  });
  await open(ui);
  const { $ } = ui, timeline = $('.stock-view').getComparisonContext().timeline;
  const cell = (key, name) => $(`[data-comparison-row="${key}"] [data-comparison-return="${name}"]`);
  const overviewReads = reads(ui, '/api/stock-comparison/query').filter(req => req.body.maxPoints === 800).length;
  cursorKey(ui, 'Home'); cursorKey(ui, 'ArrowRight'); cursorKey(ui, 'ArrowRight');
  await waitFor(() => cell('000001', 'window').textContent === '-5.00%' && reads(ui).at(-1).body.endDate === timeline[2].slice(0, 10));
  assert.equal(cell('000002', 'window').textContent, '—'); assert.match(cell('000002', 'window').title, /光标时点缺少行情/);
  assert.equal($('[data-comparison-row="000001"] [data-comparison-detail-coverage]').textContent, '3 / 3');
  assert.equal($('[data-comparison-row="000002"] [data-comparison-detail-coverage]').textContent, '2 / 3');
  assert.equal($('[data-comparison-row="000002"] [data-comparison-detail-at]').textContent, timeline[1]);
  assert.match($('[data-comparison-recent-range]').textContent, /截止光标日期/);
  assert.equal($('.stock-nav').dataset.key, '000001'); // Missing current observations sort last.
  await waitFor(() => cell('000001', 'recent3').textContent === '+' + (3 * (dates.indexOf(timeline[2].slice(0, 10)) + 1)).toFixed(2) + '%');
  const rangeReads = reads(ui).length;
  $('[data-comparison-row="000002"]').children[2].click();
  await waitFor(() => $('[data-comparison-info-title]').textContent.includes('000002'));
  assert.match($('[data-comparison-info-at]').textContent, new RegExp(timeline[2]));
  assert.equal(cell('000001', 'window').textContent, '-5.00%');
  assert.equal(reads(ui).length, rangeReads);
  cursorKey(ui, 'ArrowLeft'); await waitFor(() => cell('000001', 'window').textContent === '+10.00%' && reads(ui).length > rangeReads);
  await waitFor(() => cell('000001', 'recent3').textContent !== '—');
  const cachedReads = reads(ui).length;
  cursorKey(ui, 'ArrowRight'); await waitFor(() => cell('000001', 'window').textContent === '-5.00%' && cell('000001', 'recent3').textContent !== '—');
  assert.equal(reads(ui).length, cachedReads);
  cursorKey(ui, 'Escape'); await waitFor(() => cell('000001', 'window').textContent === '+4.00%' && cell('000001', 'recent3').textContent !== '—');
  assert.equal($('[data-comparison-row="000002"] [data-comparison-detail-coverage]').textContent, '4 / 5');
  assert.match($('[data-comparison-recent-range]').textContent, /截止窗口末日/);
  assert.equal(reads(ui).length, cachedReads);
  assert.equal(reads(ui, '/api/stock-comparison/query').filter(req => req.body.maxPoints === 800).length, overviewReads);
  assert.deepEqual(ui.errors, []);
});

test('sampled curves fetch exact cursor snapshots, cancel superseded requests and reuse completed snapshots', async t => {
  const held = [];
  const ui = create(t, req => {
    if (req.route !== '/api/stock-comparison/query') return;
    if (req.body.maxPoints === 8) return new Promise(resolve => held.push({ req, resolve }));
    return jsonResponse(cursorResult(req.body, req.body.maxPoints === 800));
  });
  await open(ui);
  const { $ } = ui, cell = key => $(`[data-comparison-row="${key}"] [data-comparison-return="window"]`);
  cursorKey(ui, 'Home'); cursorKey(ui, 'ArrowRight'); cursorKey(ui, 'ArrowRight');
  await waitFor(() => held.length === 1);
  assert.equal(held[0].req.body.timeline.length, 3);
  assert.equal(cell('000001').textContent, '—'); // An omitted sample is never interpolated into a quote.
  cursorKey(ui, 'ArrowLeft'); await waitFor(() => held.length === 2);
  assert.equal(held[0].req.signal.aborted, true);
  assert.equal(held[1].req.body.timeline.length, 2);
  held[1].resolve(jsonResponse(cursorResult(held[1].req.body)));
  await waitFor(() => cell('000001').textContent === '+10.00%' && cell('000002').textContent === '-2.00%');
  const late = cursorResult(held[0].req.body); late.series[0].lastPct = 999;
  held[0].resolve(jsonResponse(late));
  await new Promise(resolve => ui.window.requestAnimationFrame(resolve));
  assert.equal(cell('000001').textContent, '+10.00%');
  cursorKey(ui, 'ArrowRight'); await waitFor(() => held.length === 3);
  held[2].resolve(jsonResponse(cursorResult(held[2].req.body)));
  await waitFor(() => cell('000001').textContent === '-5.00%' && cell('000002').textContent === '—');
  assert.equal($('[data-comparison-row="000002"] [data-comparison-detail-coverage]').textContent, '2 / 3');
  cursorKey(ui, 'ArrowLeft'); await waitFor(() => cell('000001').textContent === '+10.00%');
  assert.equal(held.length, 3);
  cursorKey(ui, 'Escape'); await waitFor(() => cell('000001').textContent === '+4.00%');
  assert.deepEqual(ui.errors, []);
});

test('reference refresh invalidates sampled cursor snapshots even when the timeline stays unchanged', async t => {
  let revision = 1;
  const ui = create(t, req => {
    if (req.route !== '/api/stock-comparison/query') return;
    const data = cursorResult(req.body, req.body.maxPoints === 800);
    if (req.body.maxPoints === 8) {
      const row = data.series[0]; row.lastPct = revision * 10;
      row.segments.at(-1).at(-1)[1] = row.lastPct;
    }
    return jsonResponse(data);
  });
  await open(ui);
  const cell = () => ui.$('[data-comparison-row="000001"] [data-comparison-return="window"]').textContent;
  cursorKey(ui, 'Home'); cursorKey(ui, 'ArrowRight'); await waitFor(() => cell() === '+10.00%');
  const before = reads(ui, '/api/stock-comparison/query').filter(req => req.body.maxPoints === 8).length;
  revision = 2;
  ui.$('[data-comparison-refresh]').click();
  await waitFor(() => reads(ui, '/api/stock-comparison/query').some(req => req.body.refresh && req.body.maxPoints === 800)
    && ui.$('#stock-comparison').getAttribute('aria-busy') === 'false');
  cursorKey(ui, 'Home'); cursorKey(ui, 'ArrowRight'); await waitFor(() => cell() === '+20.00%');
  assert.ok(reads(ui, '/api/stock-comparison/query').filter(req => req.body.maxPoints === 8).length > before);
  cursorKey(ui, 'Escape'); await waitFor(() => cell() === '+4.00%');
  assert.deepEqual(ui.errors, []);
});

test('five forward columns follow window return, leave unavailable prices empty and sort the same scope', async t => {
  const ui = create(t); await open(ui);
  const { $ } = ui, headers = [...$('#stock-comparison thead tr').children].map(cell => cell.dataset.sortColumn);
  assert.deepEqual(headers.slice(7, 13), ['window', 'future1', 'future3', 'future5', 'future10', 'future20']);
  const before = reads(ui).length;
  assert.equal(reads(ui)[0].body.includeFuture, true);
  for (const name of ['future1', 'future3', 'future5', 'future10', 'future20']) {
    assert.equal($(`[data-comparison-row="000001"] [data-comparison-return="${name}"]`).textContent, '+2.00%');
    const missing = $(`[data-comparison-row="000002"] [data-comparison-return="${name}"]`);
    assert.equal(missing.textContent, ''); assert.match(missing.title, /后续行情缺失/);
    $(`[data-comparison-sort-column="${name}"]`).click();
    assert.equal($('.stock-nav').dataset.key, '000001');
    assert.equal($(`[data-sort-column="${name}"]`).getAttribute('aria-sort'), 'descending');
    $(`[data-comparison-sort-column="${name}"]`).click();
    assert.equal($('.stock-nav').dataset.key, '000001');
  }
  assert.equal(reads(ui).length, before);
  assert.deepEqual(ui.errors, []);
});

test('forward readings clear during cursor changes and use the completed cutoff cache when returning', async t => {
  const held = [];
  const ui = create(t, req => req.route === '/api/stock-comparison/recent'
    ? new Promise(resolve => held.push({ req, resolve })) : undefined);
  await waitFor(() => ui.$('.chart-svg')); ui.$('[data-view="comparison"]').click();
  await waitFor(() => held.length === 1);
  const initial = rangeResult(held[0].req.body); held[0].resolve(jsonResponse(initial));
  await waitFor(() => ui.$('[data-comparison-return="future1"]').textContent === '+2.00%');
  cursorKey(ui, 'Home'); cursorKey(ui, 'ArrowRight');
  await waitFor(() => held.length === 2);
  await waitFor(() => ui.$('[data-comparison-row="000001"] [data-comparison-return="future1"]').textContent === '');
  const fresh = rangeResult(held[1].req.body); fresh.rows[0].forwardRanges.future1.returnPct = 7;
  fresh.rows[0].forwardRanges.future20 = { returnPct: null, reason: '基准之后第20个交易日暂无已收盘行情' };
  held[1].resolve(jsonResponse(fresh));
  await waitFor(() => ui.$('[data-comparison-row="000001"] [data-comparison-return="future1"]').textContent === '+7.00%');
  assert.equal(ui.$('[data-comparison-row="000001"] [data-comparison-return="future20"]').textContent, '');
  cursorKey(ui, 'Escape'); await waitFor(() => ui.$('[data-comparison-row="000001"] [data-comparison-return="future1"]').textContent === '+2.00%');
  assert.equal(held.length, 2);
  assert.deepEqual(ui.errors, []);
});
