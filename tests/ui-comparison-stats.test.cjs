const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, jsonResponse, dates, savedPreferences } = require('./ui-fixture.cjs');
const { comparisonStatsResult } = require('./comparison-stats-fixture.cjs');

function fixture() {
  const jobs = new Map();
  return req => {
    if (req.route === '/api/stock-comparison/filter-metrics') return jsonResponse({ start: req.body.start, end: req.body.end,
      period: req.body.period, adjust: req.body.adjust, calendar: '测试日历', rows: req.body.codes.map(key => ({ key,
        returnPct: key === '000002' ? 10 : -4, amplitude: 12, maxAmplitude: 4, avgAmplitude: 3,
        reasons: { returnPct: '', amplitude: '', maxAmplitude: '', avgAmplitude: '' }, coverage: {} })) });
    if (req.route === '/api/stock-comparison/query') {
      return jsonResponse({ baselineAt: req.body.baselineAt || req.body.timeline[0], series: req.body.codes.map(key => ({
        key, segments: [req.body.timeline.map((_, i) => [i, i / 10])], count: req.body.timeline.length, missing: 0,
        lastAt: req.body.timeline.at(-1), lastPct: (req.body.timeline.length - 1) / 10, meta: {}
      })), issues: [] });
    }
    if (req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'comparison-stats') {
      const id = 'comparison-' + jobs.size; jobs.set(id, req.body);
      return jsonResponse({ id, version: id, status: 'complete' });
    }
    if (req.route === '/api/indicator-stats/query' && req.body.consumer === 'comparison-stats') {
      return jsonResponse(comparisonStatsResult(jobs.get(req.body.version), req.body.version));
    }
    return allTimeframesFixture(req);
  };
}
function canvasStub(window) {
  const drawing = Object.fromEntries(['setTransform', 'clearRect', 'drawImage', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'arc', 'fillText', 'setLineDash', 'save', 'restore', 'rect', 'clip', 'translate', 'scale'].map(name => [name, () => {}]));
  window.HTMLCanvasElement.prototype.getContext = () => drawing;
}

test('statistics waits for the comparison curve load so cold factors are ready first', async t => {
  const fallback = fixture();
  let releaseMain;
  const ui = setup(t, req => {
    if (req.route === '/api/stock-comparison/query' && !releaseMain) {
      return new Promise(resolve => { releaseMain = () => resolve(fallback(req)); });
    }
    return fallback(req);
  });
  const { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  const before = ui.requests.length;
  $('[data-view="comparison"]').click();
  try {
    await waitFor(() => releaseMain);
    await new Promise(resolve => setTimeout(resolve, 20));
    const pending = ui.requests.slice(before);
    assert.equal(pending.filter(req => req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'comparison-stats').length, 0);
    releaseMain();
    await waitFor(() => $('[data-cstats-reading]').textContent.includes('有效 2'));
    const completed = ui.requests.slice(before);
    const mainIndex = completed.findIndex(req => req.route === '/api/stock-comparison/query');
    const statsIndex = completed.findIndex(req => req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'comparison-stats');
    assert.ok(mainIndex >= 0 && statsIndex > mainIndex);
    assert.deepEqual(ui.errors, []);
  } finally {
    releaseMain?.();
  }
});

test('change alert edits avoid statistics jobs and persist through preferences, reload and research schemes', async t => {
  const ui = setup(t, fixture()), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click(); await waitFor(() => !$('[data-cstats-reading]').hidden);
  const statsRequests = () => ui.requests.filter(req => req.route.startsWith('/api/indicator-stats/')).length;
  const before = statsRequests(), input = $('[data-cstats-change-points]');
  input.focus(); input.value = '12.5'; input.dispatchEvent(new window.Event('change'));
  assert.equal(window.document.activeElement, input);
  $('[data-cstats-change-alert]').click();
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1') || '{}').comparisonStats?.changeAlert?.points === 12.5);
  assert.equal(statsRequests(), before);
  $('.scheme-name').value = '环比提醒'; $('.scheme-save').click();
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1') || '[]').length === 1);
  const saved = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0].settings.comparisonStats.changeAlert;
  assert.deepEqual(saved, { enabled: false, points: 12.5 });
  const reloaded = setup(t, fixture(), null, savedPreferences(ui)); canvasStub(reloaded.window);
  await waitFor(() => reloaded.$('[data-cstats-reading]')?.hidden === false);
  assert.equal(reloaded.$('[data-cstats-change-alert]').checked, false);
  assert.equal(reloaded.$('[data-cstats-change-points]').value, '12.5');
  assert.equal(reloaded.$('[data-cstats-change-points]').disabled, true);
  const beforeEditing = statsRequests();
  $('[data-cstats-change-alert]').click(); input.value = '3'; input.dispatchEvent(new window.Event('change'));
  assert.equal(statsRequests(), beforeEditing);
  $('.scheme-restore').click(); await waitFor(() => $('.scheme-status').textContent.includes('已恢复'));
  assert.equal($('[data-cstats-change-alert]').checked, false);
  assert.equal(input.value, '12.5');
  assert.deepEqual(ui.errors, []); assert.deepEqual(reloaded.errors, []);
});

test('independent 10-day and 20-day window colors persist through page reloads and research schemes without new statistics jobs', async t => {
  const ui = setup(t, fixture()), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click();
  await waitFor(() => !$('[data-cstats-reading]').hidden);
  $('[data-cstats-view="changeThreshold"]').click();
  $('[data-cstats-mode]').value = 'relative'; $('[data-cstats-mode]').dispatchEvent(new window.Event('change'));
  $('[data-cstats-form]').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await waitFor(() => $('[data-cstats-table]').textContent.includes('20日'));
  const statsRequests = () => ui.requests.filter(req => req.route.startsWith('/api/indicator-stats/')).length;
  const before = statsRequests();
  for (const [n, color] of Object.entries({ 10: '#ffbb22', 20: '#8899ff' })) {
    const input = $(`[data-cstats-window-color="${n}"]`); input.value = color; input.dispatchEvent(new window.Event('input', { bubbles: true }));
  }
  $('[data-cstats-form]').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1') || '{}').comparisonStats?.windowColors['10'] === '#ffbb22');
  $('[data-cstats-threshold-layout="overlay"]').click();
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1') || '{}').comparisonStats?.changeThresholdLayout === 'overlay');
  $('[data-cstats-delta-style]').value = 'gain-dashed'; $('[data-cstats-delta-style]').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1') || '{}').comparisonStats?.changeThresholdDeltaStyle === 'gain-dashed');
  assert.equal(statsRequests(), before);
  $('.scheme-name').value = '窗口颜色'; $('.scheme-save').click();
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1') || '[]').length === 1);
  const colors = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0].settings.comparisonStats.windowColors;
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0].settings.comparisonStats.changeThresholdLayout, 'overlay');
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0].settings.comparisonStats.changeThresholdDeltaStyle, 'gain-dashed');
  assert.equal(colors['10'], '#ffbb22'); assert.equal(colors['20'], '#8899ff');
  const reloaded = setup(t, fixture(), null, savedPreferences(ui)); canvasStub(reloaded.window);
  await waitFor(() => reloaded.$('[data-cstats-reading]')?.hidden === false);
  assert.equal(reloaded.$('[data-cstats-window-color="10"]').value, colors['10']);
  assert.equal(reloaded.$('[data-cstats-window-color="20"]').value, colors['20']);
  assert.equal(reloaded.$('[data-cstats-threshold-layout="overlay"]').getAttribute('aria-pressed'), 'true');
  assert.equal(reloaded.$('[data-cstats-delta-style]').value, 'gain-dashed');
  const input = $('[data-cstats-window-color="10"]'); input.value = '#123456'; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  $('[data-cstats-form]').dispatchEvent(new window.Event('submit', { cancelable: true }));
  $('[data-cstats-threshold-layout="grouped"]').click();
  $('[data-cstats-delta-style]').value = 'gain-solid'; $('[data-cstats-delta-style]').dispatchEvent(new window.Event('change', { bubbles: true }));
  $('.scheme-restore').click(); await waitFor(() => $('.scheme-status').textContent.includes('已恢复'));
  assert.equal($('[data-cstats-threshold-layout="overlay"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('[data-cstats-delta-style]').value, 'gain-dashed');
  assert.equal($('[data-cstats-window-color="10"]').value, colors['10']);
  assert.equal($('[data-cstats-window-color="20"]').value, colors['20']);
  assert.deepEqual(ui.errors, []); assert.deepEqual(reloaded.errors, []);
});

test('hidden tooltips reopen information on entry, reload and scheme restore, retain quotes and never reopen on cursor or refresh', async t => {
  const ui = setup(t, fixture(), null, { 'kline30.layout.v1': JSON.stringify({ left: true, right: false }) });
  const { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click();
  await waitFor(() => !$('[data-cstats-reading]').hidden);
  $('[data-cstats-mode]').value = 'relative'; $('[data-cstats-mode]').dispatchEvent(new window.Event('change'));
  $('[data-cstats-custom]').value = '39'; $('[data-cstats-change-bins]').value = 'invalid draft';
  const checkbox = $('[data-cstats-show-tooltip]'); checkbox.focus(); checkbox.click();
  await waitFor(() => !$('#chart-tools').hidden && !$('#chart-information').hidden);
  assert.equal(window.document.activeElement, checkbox);
  assert.equal($('[data-cstats-mode]').value, 'relative');
  assert.equal($('[data-cstats-custom]').value, '39');
  assert.equal($('[data-cstats-change-bins]').value, 'invalid draft');
  assert.ok($('.comparison-information > .comparison-stats-side'));
  assert.ok($('[data-comparison-info-ohlc]')); // The original quote information remains below it.
  $('#toggle-right-sidebar').click();
  const canvas = $('.comparison-stats-canvas'); canvas.focus();
  const before = ui.requests.filter(req => req.route.includes('/indicator-stats/')).length;
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  await waitFor(() => $('[data-cstats-side-at]').textContent.includes('已固定'));
  assert.equal($('#chart-tools').hidden, true);
  assert.equal(ui.requests.filter(req => req.route.includes('/indicator-stats/')).length, before);
  assert.equal(window.document.activeElement, canvas);
  $('[data-comparison-refresh]').click();
  await waitFor(() => $('#stock-comparison').getAttribute('aria-busy') === 'false' && !$('[data-cstats-reading]').hidden);
  assert.equal($('#chart-tools').hidden, true);
  $('[data-cstats-open-readout]').click(); await waitFor(() => !$('#chart-tools').hidden);
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1') || '{}').comparisonStats?.showTooltip === false);
  const storage = savedPreferences(ui); storage['kline30.layout.v1'] = JSON.stringify({ left: true, right: false });
  const reloaded = setup(t, fixture(), null, storage); canvasStub(reloaded.window);
  await waitFor(() => reloaded.$('[data-cstats-show-tooltip]')?.checked === false && !reloaded.$('#chart-tools').hidden && !reloaded.$('#chart-information').hidden);
  $('.scheme-name').value = '关闭悬浮读数'; $('.scheme-save').click();
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1') || '[]').length === 1);
  checkbox.click(); $('#toggle-right-sidebar').click();
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复') && !$('#chart-tools').hidden && !$('#chart-information').hidden);
  assert.equal(checkbox.checked, false);
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0].settings.comparisonStats.showTooltip, false);
  $('#toggle-right-sidebar').click(); $('[data-view="chart"]').click(); $('[data-view="comparison"]').click();
  await waitFor(() => !$('#chart-tools').hidden && !$('#chart-information').hidden);
  assert.deepEqual(ui.errors, []); assert.deepEqual(reloaded.errors, []);
});

test('mobile readouts use the existing drawer without stealing focus and fullscreen keeps its existing information mount', async t => {
  const ui = setup(t, fixture()), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize'));
  $('[data-view="comparison"]').click(); await waitFor(() => !$('[data-cstats-reading]').hidden);
  const checkbox = $('[data-cstats-show-tooltip]'); checkbox.focus(); checkbox.click();
  await waitFor(() => !$('#chart-tools').hidden && $('#chart-tools').getAttribute('role') === 'dialog');
  assert.equal(window.document.activeElement, checkbox);
  $('[data-close-sidebar="right"]').click();
  $('.comparison-stats-canvas').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  await waitFor(() => $('[data-cstats-side-at]').textContent.includes('已固定'));
  assert.equal($('#chart-tools').hidden, true);
  const doc = window.document, panel = $('.comparison-panel');
  Object.defineProperty(doc, 'fullscreenElement', { configurable: true, value: panel });
  doc.dispatchEvent(new window.Event('fullscreenchange'));
  assert.equal($('.comparison-information').parentElement, panel);
  checkbox.click(); checkbox.focus(); checkbox.click();
  await new Promise(resolve => queueMicrotask(resolve));
  assert.equal(doc.fullscreenElement, panel);
  assert.equal($('.comparison-information').parentElement, panel);
  assert.equal($('#chart-tools').hidden, true);
  assert.equal(window.document.activeElement, checkbox);
  Object.defineProperty(doc, 'fullscreenElement', { configurable: true, value: null });
  doc.dispatchEvent(new window.Event('fullscreenchange'));
  assert.equal($('.comparison-information').parentElement, $('#chart-information'));
  assert.deepEqual(ui.errors, []);
});

test('comparison pane shares cursor and keyboard without selecting objects, preserves preferences and research schemes', async t => {
  const ui = setup(t, fixture()), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click();
  await waitFor(() => $('[data-cstats-reading]').textContent.includes('有效 2'));
  const selection = $('[data-comparison-code]').textContent;
  const canvas = $('.comparison-stats-canvas');
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  await waitFor(() => $('[data-cstats-reading]').textContent.includes('已固定'));
  await waitFor(() => $('[data-comparison-cursor]').textContent.includes('10:30'));
  assert.equal($('[data-comparison-code]').textContent, selection);
  canvas.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  assert.equal($('[data-cstats-reading]').textContent.includes('已固定'), false);
  $('[data-cstats-view="changeBins"]').click();
  const requestCount = ui.requests.length;
  $('[data-cstats-series="0"]').click();
  assert.equal(ui.requests.length, requestCount);
  assert.equal($('[data-comparison-code]').textContent, selection);
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1') || '{}').comparisonStats?.hiddenSeries.changeBins.includes('0'));
  $('.scheme-name').value = '统计副图方案'; $('.scheme-save').click();
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1')).length === 1);
  const scheme = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0].settings.comparisonStats;
  assert.equal(scheme.view, 'changeBins'); assert.deepEqual(scheme.hiddenSeries.changeBins, ['0']);
  $('[data-cstats-show-all]').click();
  assert.equal($('[data-cstats-series="0"]').getAttribute('aria-pressed'), 'true');
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复'));
  assert.equal($('[data-cstats-series="0"]').getAttribute('aria-pressed'), 'false');
  await waitFor(() => !$('.comparison-statistics').inert && !$('[data-cstats-reading]').hidden);
  $('[data-comparison-stats-toggle]').click();
  assert.equal($('.comparison-statistics').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('statistics request uses all visible scope objects and hidden time slots stay in computation timeline', async t => {
  const ui = setup(t, fixture()), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('.slot-toggle').click();
  $('[data-view="comparison"]').click();
  await waitFor(() => $('[data-cstats-reading]').textContent.includes('有效 2'));
  const starts = () => ui.requests.filter(req => req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'comparison-stats');
  assert.ok(starts()[0].body.timeline.some(at => at.endsWith('10:00')));
  assert.ok(ui.requests.find(req => req.route === '/api/stock-comparison/query').body.timeline.every(at => !at.endsWith('10:00')));
  $('[data-comparison-filter]').click();
  $('[data-filter-start]').value = dates[0]; $('[data-filter-end]').value = dates[3];
  $('[data-filter-change-enabled]').checked = true; $('[data-filter-change-min]').value = '0';
  $('[data-filter-change-operator]').value = 'gt'; $('[data-filter-change-operator]').dispatchEvent(new window.Event('change'));
  $('[data-filter-change-max]').value = ''; $('[data-filter-amplitude-enabled]').checked = false;
  $('[data-filter-apply]').click();
  await waitFor(() => starts().at(-1).body.codes.length === 1, 'filtered scope: ' + $('[data-filter-error]').textContent);
  assert.deepEqual(starts().at(-1).body.codes, ['000002']);
  $('[data-filter-close]').click();
  $('[data-view="chart"]').click();
  await waitFor(() => $('#app').getAttribute('aria-busy') === 'false' && !$('#app').hidden);
  await new Promise(resolve => setTimeout(resolve, 50));
  assert.deepEqual(ui.errors, []);
});

test('transition parameters and four hidden choices persist in preferences and restored schemes with shared cursor', async t => {
  const ui = setup(t, fixture()), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('[data-view="comparison"]').click();
  await waitFor(() => $('[data-cstats-reading]').textContent.includes('有效 2'));
  $('[data-cstats-view="transitionProbability"]').click();
  await waitFor(() => $('[data-cstats-transition-cursor]').textContent.includes('光标读数'));
  $('[data-cstats-parameters]').click();
  $('[data-cstats-before-days]').value = '7'; $('[data-cstats-after-windows]').value = '10,1,5,1';
  $('[data-cstats-form]').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await waitFor(() => $('[data-cstats-status]').textContent.includes('前7日'));
  const params = ui.requests.filter(req => req.route === '/api/indicator-stats/jobs' && req.body.analysis === 'transition').at(-1).body;
  assert.deepEqual(params.afterWindows, [1, 5, 10]);
  assert.ok(params.timeline.includes(params.baselineAt));
  $('[data-cstats-series="upDown"]').click(); $('[data-cstats-series="downUp"]').click();
  const before = ui.requests.length;
  $('[data-cstats-reading-window="10"]').click();
  assert.equal(ui.requests.length, before);
  $('.comparison-stats-canvas').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  await waitFor(() => $('[data-cstats-transition-cursor]').textContent.includes('已固定'));
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1') || '{}').comparisonStats?.hiddenSeries.transitionProbability.length === 2);
  $('.scheme-name').value = '0轴条件概率'; $('.scheme-save').click();
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1')).length === 1);
  const saved = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0].settings.comparisonStats;
  assert.equal(saved.view, 'transitionProbability');
  assert.deepEqual(saved.transition, { beforeDays: 7, afterWindows: [1, 5, 10] });
  assert.deepEqual(saved.hiddenSeries.transitionProbability, ['upDown', 'downUp']);
  $('[data-cstats-show-all]').click(); $('[data-cstats-view="direction"]').click();
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已恢复'));
  assert.equal($('[data-cstats-view="transitionProbability"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('[data-cstats-mode]').disabled, true);
  assert.equal($('[data-cstats-series="upDown"]').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(ui.errors, []);
});

test('records persist independent windows, colors and two legend levels through preferences and research schemes', async t => {
  const ui = setup(t, fixture()), { $, window } = ui; canvasStub(window);
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('.slot-toggle').click(); $('[data-view="comparison"]').click();
  await waitFor(() => $('[data-cstats-reading]').textContent.includes('有效 2'));
  $('[data-cstats-view="records"]').click();
  await waitFor(() => $('[data-cstats-status]').textContent.includes('此前5、20、60根'));
  $('[data-cstats-custom]').value = '7'; $('[data-cstats-add]').click();
  $('[data-cstats-form]').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await waitFor(() => $('[data-cstats-status]').textContent.includes('此前5、7、20、60根'));
  const params = ui.requests.filter(req => req.route === '/api/indicator-stats/jobs' && req.body.analysis === 'records').at(-1).body;
  assert.deepEqual(params.windows, [5, 7, 20, 60]); assert.ok(params.timeline.some(at => at.endsWith('10:00')));
  const before = ui.requests.length;
  $('[data-cstats-window-series="5"]').click(); $('[data-cstats-series="low"]').click();
  $('[data-cstats-reading-window="7"]').click();
  assert.equal(ui.requests.length, before);
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.page-preferences.v1')).comparisonStats?.hiddenWindows.records.includes('5'));
  $('.scheme-name').value = '新高新低窗口'; $('.scheme-save').click();
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1')).length === 1);
  const saved = JSON.parse(window.localStorage.getItem('kline30.research-schemes.v1'))[0].settings.comparisonStats;
  assert.deepEqual(saved.records.windows, [5, 7, 20, 60]);
  assert.deepEqual(saved.hiddenWindows.records, ['5']); assert.deepEqual(saved.hiddenSeries.records, ['low']);
  assert.ok(saved.windowColors['7']); assert.deepEqual(saved.windows, [1, 3, 5, 10, 20]);
  $('[data-cstats-show-all]').click(); $('[data-cstats-view="direction"]').click();
  $('.scheme-restore').click(); await waitFor(() => $('.scheme-status').textContent.includes('已恢复'));
  assert.equal($('[data-cstats-view="records"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('[data-cstats-window-series="5"]').getAttribute('aria-pressed'), 'false');
  assert.equal($('[data-cstats-series="low"]').getAttribute('aria-pressed'), 'false');
  assert.deepEqual(ui.errors, []);
});
