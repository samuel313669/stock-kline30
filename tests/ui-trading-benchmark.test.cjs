const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, tradingFixture, tradingStorage, tradingEngine } = require('./ui-fixture.cjs');
const metricsFor = (window, selector) => Object.fromEntries([...window.document.querySelectorAll(`${selector} > div, ${selector} .trading-window-metrics > div`)]
  .map(node => [node.querySelector('span').textContent, node.querySelector('strong').textContent]));
const readBlob = (window, blob) => new Promise((resolve, reject) => {
  const reader = new window.FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(reader.error); reader.readAsText(blob);
});

test('benchmark and excess metrics follow the viewed snapshot, with own-cost comparison rows and CSV values', async t => {
  const ui = setup(t, tradingFixture, undefined, tradingStorage()), { $, window } = ui, blobs = [];
  window.URL.createObjectURL = blob => { blobs.push(blob); return 'blob:benchmark-test'; };
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  const original = metricsFor(window, '.trading-chart-metrics');
  assert.deepEqual([...$('.trading-window-metrics').querySelectorAll('span')].map(node => node.textContent), ['窗口收益', '窗口基准']);
  assert.equal($('[data-trading-window-return]').parentElement, $('[data-trading-window-benchmark]').parentElement);
  assert.match(original['持有基准'], /^[-+]?\d[\d,]*\.\d{2}%$/);
  assert.match(original['超额收益'], /^[-+]?\d[\d,]*\.\d{2}百分点$/);
  $('[data-trading-detail="summary"]').click();
  const summary = metricsFor(window, '.trading-metrics');
  assert.equal(summary['持有基准'], original['持有基准'].replace(/^\+/, ''));
  assert.equal(summary['超额收益'], original['超额收益'].replace(/^\+/, ''));
  $('.trading-export').click();
  const singleCsv = await readBlob(window, blobs.at(-1));
  const match = singleCsv.match(/"总收益%","([^"]+)","持有基准收益%","([^"]+)","超额收益（百分点）","([^"]+)"/);
  assert.ok(match); assert.equal(Number(match[3]), Number(match[1]) - Number(match[2]));
  $('.trading-add-comparison').click();
  assert.equal($('[data-comparison-benchmark-toggle]').getAttribute('aria-pressed'), 'true');
  assert.ok($('[data-comparison-benchmark-curve]')); assert.match($('[data-comparison-benchmark-toggle]').textContent, /首项成本/);
  $('[data-comparison-benchmark-toggle]').click(); assert.equal($('[data-comparison-benchmark-curve]'), null);
  $('.trading-fee').value = '1'; $('.trading-fee').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.trading-run').click(); await waitFor(() => $('.trading-status').textContent.startsWith('回测完成'));
  const changed = metricsFor(window, '.trading-chart-metrics');
  assert.notEqual(changed['持有基准'], original['持有基准']);
  $('.trading-add-comparison').click();
  assert.equal($('[data-comparison-benchmark-curve]'), null);
  const rows = [...window.document.querySelectorAll('.trading-comparison-table tbody tr')];
  assert.equal(rows.length, 2);
  for (const [i, metrics] of [original, changed].entries()) {
    assert.equal(rows[i].cells[2].textContent, metrics['持有基准'].replace(/^\+/, ''));
    assert.equal(rows[i].cells[3].textContent + '百分点', metrics['超额收益'].replace(/^\+/, ''));
  }
  $('.trading-comparison-export').click();
  const comparisonCsv = await readBlob(window, blobs.at(-1));
  assert.match(comparisonCsv, /"策略","收益%","持有基准收益%","超额收益（百分点）"/);
  assert.match(comparisonCsv, /持有基准累计收益%（首项成本）/);
  const exportedRows = comparisonCsv.split('\r\n').filter(line => line.startsWith('"均线交叉 · 使用最优止盈止损",'));
  assert.equal(exportedRows.length, 2);
  for (const line of exportedRows) {
    const values = line.split(',').slice(1, 4).map(value => Number(value.replaceAll('"', '')));
    assert.equal(values[2], values[0] - values[1]);
  }
  $('[data-comparison-view]').click();
  assert.deepEqual(metricsFor(window, '.trading-chart-metrics'), original);
  assert.equal($('.trading-fee').value, '1');
  $('[data-comparison-benchmark-toggle]').click(); assert.ok($('[data-comparison-benchmark-curve]'));
  assert.deepEqual(ui.errors, []);
});

test('window metrics and curve re-anchor with shared zoom, panning and cursors while global results remain unchanged', async t => {
  const storage = tradingStorage(), prefs = JSON.parse(storage['kline30.page-preferences.v1']); prefs.windows = { day: 20 };
  storage['kline30.page-preferences.v1'] = JSON.stringify(prefs);
  const ui = setup(t, tradingFixture, undefined, storage), { $, window } = ui, workers = [], blobs = [];
  window.URL.createObjectURL = blob => { blobs.push(blob); return 'blob:window-test'; };
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-run').click(); await waitFor(() => workers[0]?.data);
  const input = workers[0].data.input, result = tradingEngine.runBacktest(input), snapshot = JSON.stringify(result);
  workers[0].onmessage({ data: { id: workers[0].data.id, result } });
  $('.trading-add-comparison').click();
  const reads = ui.requests.length, globalMetrics = metricsFor(window, '.trading-chart-metrics');
  const signed = value => (value > 0 ? '+' : '') + value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + '%';
  const check = async () => {
    const range = $('.stock-view').getDateWindow(), benchmark = tradingEngine.windowBenchmark(result, input.bars, range), performance = tradingEngine.windowPerformance(result, range);
    await waitFor(() => $('[data-trading-window-benchmark] strong').textContent === signed(benchmark.returnPct)
      && $('.trading-comparison-curve').dataset.windowStart === range.labelStart);
    const metrics = metricsFor(window, '.trading-chart-metrics');
    assert.equal(metrics['窗口收益'], signed(performance.returnPct));
    for (const key of ['总收益', '持有基准', '超额收益']) assert.equal(metrics[key], globalMetrics[key]);
    assert.equal($('[data-comparison-window-benchmark-value]').textContent, signed(benchmark.returnPct).replace(/^\+/, ''));
    assert.match($('.trading-chart-range').textContent, new RegExp('窗口基准 ' + benchmark.start));
    assert.equal(($('[data-comparison-window-benchmark-curve]').getAttribute('d').match(/L/g) || []).length, benchmark.count);
    return benchmark;
  };
  const last = await check(), lastPath = $('[data-comparison-window-benchmark-curve]').getAttribute('d');
  $('.first-window').click(); await waitFor(() => $('.stock-view').getDateWindow().startIndex === 0);
  const first = await check(); assert.notEqual(first.returnPct, last.returnPct);
  assert.notEqual($('[data-comparison-window-benchmark-curve]').getAttribute('d'), lastPath);
  $('[data-comparison-zoom="in"]').click(); await waitFor(() => $('.stock-view').getDateWindow().count === 13); await check();
  $('.date-slider').value = 17; $('.date-slider').dispatchEvent(new window.Event('input', { bubbles: true }));
  await waitFor(() => $('.stock-view').getDateWindow().startIndex === 17); const moved = await check();
  const svg = $('.trading-comparison-curve'), originalPath = $('[data-comparison-window-benchmark-curve]').getAttribute('d');
  svg.dispatchEvent(new window.MouseEvent('pointermove', { clientX: 66 + (1200 - 78) / moved.count, clientY: 100, bubbles: true }));
  const firstReturn = (input.bars[moved.firstIndex].c / moved.costBasis - 1) * 100;
  assert.equal($('[data-comparison-window-benchmark-value]').textContent, signed(firstReturn).replace(/^\+/, ''));
  assert.equal($('[data-comparison-window-benchmark-curve]').getAttribute('d'), originalPath);
  svg.dispatchEvent(new window.MouseEvent('pointerleave', { bubbles: true }));
  $('[data-comparison-window-benchmark-toggle]').click(); assert.equal($('[data-comparison-window-benchmark-curve]'), null);
  assert.ok($('[data-comparison-benchmark-curve]'));
  $('[data-comparison-window-benchmark-toggle]').click(); assert.ok($('[data-comparison-window-benchmark-curve]'));
  $('.trading-export').click(); const singleCsv = await readBlob(window, blobs.at(-1));
  assert.ok(singleCsv.includes('"窗口基准收益%","' + moved.returnPct + '"'));
  const movedPerformance = tradingEngine.windowPerformance(result, $('.stock-view').getDateWindow());
  assert.ok(singleCsv.includes('"窗口收益%","' + movedPerformance.returnPct + '"'));
  $('.trading-comparison-export').click(); const compareCsv = await readBlob(window, blobs.at(-1));
  assert.match(compareCsv, /窗口基准累计收益%（首项成本）/);
  assert.match(compareCsv, /"窗口收益%","窗口基准收益%"/);
  assert.ok(compareCsv.includes('"窗口基准开始","' + moved.start + ' ' + moved.startTime + '"'));
  assert.equal(workers.length, 1); assert.equal(ui.requests.length, reads); assert.equal(JSON.stringify(result), snapshot);
  assert.deepEqual(ui.errors, []);
});

test('window baselines are absent outside the replay and use only partial overlap at its boundary', async t => {
  const storage = tradingStorage(), prefs = JSON.parse(storage['kline30.page-preferences.v1']); prefs.windows = { day: 20 };
  storage['kline30.page-preferences.v1'] = JSON.stringify(prefs);
  const ui = setup(t, tradingFixture, undefined, storage), { $, window } = ui, workers = [];
  window.Worker = class { constructor() { workers.push(this); } postMessage(data) { this.data = data; } terminate() {} };
  await waitFor(() => !$('.trading-run').disabled);
  $('.trading-start').value = '2026-02-01'; $('.trading-start').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.trading-end').value = '2026-02-28'; $('.trading-end').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.trading-run').click(); await waitFor(() => workers[0]?.data);
  const input = workers[0].data.input, result = tradingEngine.runBacktest(input);
  workers[0].onmessage({ data: { id: workers[0].data.id, result } }); $('.trading-add-comparison').click();
  assert.equal($('[data-trading-window-benchmark] strong').textContent, '—');
  assert.equal($('[data-trading-window-return] strong').textContent, '—');
  assert.equal($('[data-comparison-window-benchmark-curve]'), null); assert.equal($('[data-comparison-window-benchmark-value]').textContent, '—');
  $('.date-slider').value = 20; $('.date-slider').dispatchEvent(new window.Event('input', { bubbles: true }));
  const expected = tradingEngine.windowBenchmark(result, input.bars, { start: input.bars[20].date, end: input.bars[39].date });
  await waitFor(() => $('[data-comparison-window-benchmark-curve]'));
  assert.equal(($('[data-comparison-window-benchmark-curve]').getAttribute('d').match(/L/g) || []).length, expected.count);
  assert.equal(expected.start, '2026-02-01'); assert.match($('.trading-chart-range').textContent, /窗口基准 2026-02-01/);
  assert.notEqual($('[data-trading-window-return] strong').textContent, '—');
  assert.deepEqual(ui.errors, []);
});
