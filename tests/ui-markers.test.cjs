const test = require('node:test');
const assert = require('node:assert/strict');
const {
  fs, path, JSDOM, indicators, indicatorParameters,
  currentBarDefaults, allTimeframesFixture, project, times, year,
  dates, stocks, summary, coverage, overallSummary,
  dailySummary, indices, waitFor, setup, markerBoards,
  jsonResponse, tradingEngine, tradingFixture, tradingStorage, rangeReturnFixture,
  chipResponse, markerPayload, referenceFixture, setMarkerThresholds, savedPreferences
} = require('./ui-fixture.cjs');

test('marker sources include main markets, concepts and styles with searchable category selection', async t => {
  const ui = setup(t, referenceFixture), { $, window } = ui;
  await waitFor(() => $('.marker-status').textContent.includes('个触发日'));
  assert.equal(window.document.querySelectorAll('.marker-main-indices [data-marker-board]').length, 5);
  assert.deepEqual([...window.document.querySelectorAll('.marker-main-indices [data-marker-index-symbol]')].map(node => node.textContent), ['上', '深', '创', '科', '北']);
  for (const id of ['sh:000001', 'sz:399001', 'bj:899050']) {
    const input = $(`.marker-main-indices [data-marker-board="${id}"]`);
    input.checked = true; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  }
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 4);
  const reads = ui.requests.filter(req => req.route === '/api/board-indices/markers').length;
  $('.marker-index-category').value = '概念'; $('.marker-index-category').dispatchEvent(new window.Event('change'));
  $('.marker-index-search').value = 'CSGN'; $('.marker-index-search').dispatchEvent(new window.Event('input'));
  assert.equal(window.document.querySelectorAll('.marker-index-list label').length, 1);
  assert.match($('.marker-index-list').textContent, /测试概念/);
  assert.equal(ui.requests.filter(req => req.route === '/api/board-indices/markers').length, reads);
  $('.marker-index-all').click();
  await waitFor(() => $('.marker-status').textContent.includes('个触发日'));
  const saved = () => JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  assert.ok(saved().boardIds.includes('sh:880501'));
  $('.marker-index-search').value = ''; $('.marker-index-search').dispatchEvent(new window.Event('input'));
  $('.marker-index-category').value = '行业'; $('.marker-index-category').dispatchEvent(new window.Event('change'));
  assert.equal(window.document.querySelectorAll('.marker-index-list label').length, 2);
  $('.marker-index-all').click();
  assert.ok(saved().boardIds.includes('sh:881001')); assert.ok(saved().boardIds.includes('sh:880301'));
  $('.marker-index-category').value = '风格'; $('.marker-index-category').dispatchEvent(new window.Event('change'));
  assert.match($('.marker-index-list').textContent, /测试风格.*缺日线/);
  $('.marker-index-all').click(); assert.ok(saved().boardIds.includes('sh:880801'));
  $('.marker-index-clear').click();
  assert.ok(!saved().boardIds.includes('sh:880801')); assert.ok(saved().boardIds.includes('sh:880501'));
  $('.marker-index-clear-all').click();
  await waitFor(() => $('.marker-status').textContent === '请选择至少一个参考指数。'
    && window.document.querySelectorAll('[data-reference-marker-date]').length === 0);
  assert.deepEqual(saved().boardIds, []);
  assert.equal(window.document.querySelectorAll('[data-reference-marker-date]').length, 0);
  assert.deepEqual(ui.errors, []);
});

test('fresh independent thresholds default to five percent up/down and seven percent amplitude', async t => {
  const ui = setup(t, referenceFixture, null), { $, window } = ui;
  await waitFor(() => $('.marker-status').textContent.includes('个触发日'));
  for (const group of window.document.querySelectorAll('.marker-independent-conditions')) {
    assert.equal(group.querySelector('[data-marker-value="up"]').value, '5');
    assert.equal(group.querySelector('[data-marker-value="down"]').value, '5');
    assert.equal(group.querySelector('[data-marker-value="amplitude"]').value, '7');
    assert.ok([...group.querySelectorAll('[data-marker-trigger]')].every(input => input.checked));
  }
  const body = ui.requests.filter(req => req.route === '/api/board-indices/markers').at(-1).body;
  assert.deepEqual(body.thresholds, { up: 5, down: 5, amplitude: 7 });
  for (const category of ['行业', '概念', '风格']) assert.deepEqual(body.categoryThresholds[category], body.thresholds);
  assert.deepEqual(ui.errors, []);
});

test('individual indices and sector categories use independent thresholds and persist in preferences and schemes', async t => {
  const preferences = { enabled: true, sourceMode: 'manual', boardIds: ['sz:399006', 'sh:000680', 'sh:881001', 'sh:880501', 'sh:880801'], thresholds: {
    up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: false, value: 5 }
  } };
  const ui = setup(t, referenceFixture, preferences), { $, window } = ui;
  await waitFor(() => $('.marker-status').textContent.includes('个触发日'));
  const edit = (attribute, id, key, value) => {
    const input = $(`[${attribute}="${id}"] [data-marker-value="${key}"]`);
    input.value = String(value); input.dispatchEvent(new window.Event('input', { bubbles: true }));
  };
  const body = () => ui.requests.filter(req => req.route === '/api/board-indices/markers').at(-1).body;
  const datesShown = () => [...window.document.querySelectorAll('[data-reference-marker-date]')].map(node => node.dataset.referenceMarkerDate);
  const calls = ui.requests.filter(req => req.route === '/api/board-indices/markers').length;
  edit('data-marker-threshold-board', 'sz:399006', 'up', 6);
  edit('data-marker-threshold-board', 'sh:000680', 'down', 7);
  edit('data-marker-threshold-category', '行业', 'up', 9);
  edit('data-marker-threshold-category', '概念', 'up', 3);
  edit('data-marker-threshold-category', '风格', 'amplitude', 9);
  await waitFor(() => $('.marker-status').textContent.includes('按指数 / 分类独立阈值') && body().categoryThresholds['行业'].up === 9);
  assert.equal(ui.requests.filter(req => req.route === '/api/board-indices/markers').length, calls + 1);
  assert.deepEqual(body().boardThresholds['sz:399006'], { up: 6, down: 5, amplitude: null });
  assert.deepEqual(body().boardThresholds['sh:000680'], { up: 5, down: 7, amplitude: null });
  assert.deepEqual(body().categoryThresholds['概念'], { up: 3, down: 5, amplitude: null });
  assert.equal(body().categoryThresholds['风格'].amplitude, null);
  assert.equal(body().thresholds.up, 5); assert.equal(body().thresholds.down, 5);
  await waitFor(() => datesShown().length === 2);
  assert.deepEqual(datesShown(), [dates[4], dates[5]]);
  assert.match($(`[data-reference-marker-date="${dates[4]}"] title`).textContent, /阈值：上涨 > 3%/);
  const styleTrigger = $('[data-marker-threshold-category="风格"] [data-marker-trigger="amplitude"]');
  styleTrigger.checked = true; styleTrigger.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => body().categoryThresholds['风格'].amplitude === 9);
  const saved = savedPreferences(ui), reopened = setup(t, referenceFixture, null, saved);
  await waitFor(() => reopened.$('.marker-status').textContent.includes('个触发日'));
  assert.equal(reopened.$('[data-marker-threshold-board="sz:399006"] [data-marker-value="up"]').value, '6');
  assert.equal(reopened.$('[data-marker-threshold-category="行业"] [data-marker-value="up"]').value, '9');
  assert.equal(reopened.$('[data-marker-threshold-category="概念"] [data-marker-value="up"]').value, '3');
  assert.equal(reopened.$('[data-marker-threshold-category="风格"] [data-marker-value="amplitude"]').value, '9');
  $('.scheme-name').value = '独立参考阈值'; $('.scheme-save').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已保存'));
  edit('data-marker-threshold-board', 'sz:399006', 'up', 2);
  edit('data-marker-threshold-category', '行业', 'up', 2);
  await waitFor(() => body().boardThresholds['sz:399006'].up === 2);
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复'));
  assert.equal($('[data-marker-threshold-board="sz:399006"] [data-marker-value="up"]').value, '6');
  assert.equal($('[data-marker-threshold-category="行业"] [data-marker-value="up"]').value, '9');
  $('.marker-reset-thresholds').click();
  await waitFor(() => $('.marker-status').textContent.includes('振幅 > 7%'));
  assert.deepEqual(body().boardThresholds, {});
  for (const category of ['行业', '概念', '风格']) assert.deepEqual(body().categoryThresholds[category], { up: 5, down: 5, amplitude: 7 });
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
});

test('invalid individual thresholds clear old markers without saving invalid values and late results stay discarded', async t => {
  const fixture = referenceFixture; let release, block = false;
  const ui = setup(t, req => {
    const response = fixture(req);
    if (req.route === '/api/board-indices/markers' && block) { block = false; return new Promise(resolve => { release = () => resolve(response); }); }
    return response;
  }), { $, window } = ui;
  await waitFor(() => $('.marker-status').textContent.includes('个触发日'));
  const input = $('[data-marker-threshold-board="sz:399006"] [data-marker-value="up"]');
  const edit = value => { input.value = value; input.dispatchEvent(new window.Event('input', { bubbles: true })); };
  block = true; edit('4'); await waitFor(() => release);
  edit('8'); await waitFor(() => $('.marker-status').textContent.includes('个触发日') && !documentDate(dates[2]));
  release(); await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(documentDate(dates[2]), null);
  edit(''); assert.match($('.marker-status').textContent, /非负有限的上涨/);
  await waitFor(() => !ui.$('[data-reference-marker-date]'));
  const saved = JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  assert.equal(saved.boardThresholds['sz:399006'].up.value, 8);
  assert.equal(saved.thresholds.up.value, 5);
  edit('6'); await waitFor(() => $('.marker-status').textContent.includes('个触发日'));
  assert.deepEqual(ui.errors, []);
  function documentDate(date) { return $(`[data-reference-marker-date="${date}"] title`)?.textContent.includes('创业板指') ? $(`[data-reference-marker-date="${date}"]`) : null; }
});

test('exchange filters include major indices in search and bulk selection while excluding industry baskets', async t => {
  const ui = setup(t, referenceFixture), { $, window } = ui;
  await waitFor(() => $('.marker-status').textContent.includes('个触发日'));
  const selectCategory = category => {
    $('.marker-index-category').value = category;
    $('.marker-index-category').dispatchEvent(new window.Event('change'));
  };
  const ids = () => [...window.document.querySelectorAll('.marker-index-list [data-marker-board]')].map(input => input.dataset.markerBoard);
  selectCategory('沪市指数');
  assert.deepEqual(ids(), ['sh:000680', 'sh:000001', 'sh:000300']);
  $('.marker-index-clear-all').click(); $('.marker-index-all').click();
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).boardIds, ids());
  $('.marker-index-search').value = '沪深300'; $('.marker-index-search').dispatchEvent(new window.Event('input'));
  assert.deepEqual(ids(), ['sh:000300']);
  $('.marker-index-search').value = ''; $('.marker-index-search').dispatchEvent(new window.Event('input'));
  selectCategory('深市指数'); assert.deepEqual(ids(), ['sz:399006', 'sz:399001']);
  selectCategory('北证指数'); assert.deepEqual(ids(), ['bj:899050']);
  $('.marker-index-clear-all').click(); $('.marker-index-all').click();
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).boardIds, ['bj:899050']);
  $('.marker-index-clear').click();
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).boardIds, []);
  assert.deepEqual(ui.errors, []);
});

test('switching from manual to default sources persists stock mode even when index IDs stay identical', async t => {
  const preferences = { enabled: true, sourceMode: 'manual', boardIds: ['sh:000001'], thresholds: {
    up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: false, value: 5 }
  } };
  const ui = setup(t, req => {
    if (req.route === '/api/stocks') return Promise.resolve(jsonResponse({ stocks: [stocks[0], { ...stocks[1], exchange: 'sh' }], meta: {} }));
    return referenceFixture(req);
  }, preferences);
  const { $, window } = ui;
  await waitFor(() => $('.stock-name h2')?.textContent === '股票甲' && $('.marker-status').textContent.includes('个触发日'));
  const reads = ui.requests.filter(req => req.route === '/api/board-indices/markers').length;
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  const saved = JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  assert.equal(saved.sourceMode, 'stock');
  assert.deepEqual(saved.boardIds, ['sh:000001']);
  assert.equal(ui.requests.filter(req => req.route === '/api/board-indices/markers').length, reads);
  const reopened = setup(t, referenceFixture, saved);
  await waitFor(() => reopened.$('.marker-source-summary').textContent.includes('默认来源：深证成指'));
  assert.deepEqual(JSON.parse(reopened.window.localStorage.getItem('kline30.chart-reference-markers.v1')).boardIds, ['sz:399001']);
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
});

test('amplitude-only markers update intervals, explain flat triggers, reject invalid inputs and restore schemes', async t => {
  const ui = setup(t, referenceFixture), { $, window } = ui;
  await waitFor(() => $('.marker-status').textContent.includes('个触发日') && $('.chart-svg'));
  const trigger = (key, checked) => {
    $('.marker-trigger-' + key).checked = checked;
    $('.marker-trigger-' + key).dispatchEvent(new window.Event('change'));
  };
  const input = $('.marker-main-indices [data-marker-board="sh:000001"]');
  input.checked = true; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  trigger('up', false); trigger('down', false);
  assert.match($('.marker-status').textContent, /至少启用一个/);
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 0);
  assert.equal(window.document.querySelectorAll('[data-reference-marker-date]').length, 0);
  trigger('amplitude', true);
  await waitFor(() => $('.marker-status').textContent.includes('振幅 > 5%') && window.document.querySelectorAll('[data-reference-marker-date]').length === 3);
  assert.deepEqual(ui.requests.filter(req => req.route === '/api/board-indices/markers').at(-1).body.thresholds,
    { up: null, down: null, amplitude: 5 });
  assert.match($(`[data-reference-marker-date="${dates[1]}"]`).textContent, /上证指数 0.00% · 振幅 10.00%（振幅触发）/);
  assert.equal($(`[data-reference-marker-date="${dates[1]}"]`).getAttribute('stroke'), '#8258b5');
  assert.match($(`[data-reference-marker-date="${dates[1]}"]`).textContent, /线色依据：上证指数 仅振幅达标 · 振幅 10.00%/);
  assert.notEqual($(`[data-reference-marker-date="${dates[5]}"]`).getAttribute('stroke'), '#8258b5');
  assert.match($(`[data-reference-marker-date="${dates[1]}"]`).textContent, /当日平盘（紫色）/);
  $(`[data-date="${dates[1]}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.match($('.reference-marker-tip').textContent, /振幅 10.00%（振幅触发）/);
  await waitFor(() => $('[data-comparison-metric="count"]'));
  $('.scheme-name').value = '振幅竖线'; $('.scheme-save').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已保存'));
  const amplitude = $('.marker-threshold-amplitude');
  amplitude.value = ''; amplitude.dispatchEvent(new window.Event('input'));
  assert.match($('.marker-status').textContent, /非负有限的振幅/);
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 0);
  assert.equal(window.document.querySelectorAll('[data-reference-marker-date]').length, 0);
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).thresholds.amplitude.value, 5);
  amplitude.value = '10'; amplitude.dispatchEvent(new window.Event('input'));
  await waitFor(() => $('.marker-status').textContent.includes('共 0 个触发日'));
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && window.document.querySelectorAll('[data-reference-marker-date]').length === 3);
  assert.equal(amplitude.value, '5');
  assert.equal($('.marker-trigger-up').checked, false);
  assert.equal($('.marker-trigger-down').checked, false);
  assert.equal($('.marker-trigger-amplitude').checked, true);
  assert.equal($('.marker-main-indices [data-marker-board="sh:000001"]').checked, true);
  assert.deepEqual(ui.errors, []);
});

test('amplitude-only colors use the largest amplitude and yield to price triggers on merged days', async t => {
  const events = [
    { date: dates[2], sources: [
      { boardId: 'sz:399006', name: '创业板指', change: 9, amplitude: 18, reasons: ['amplitude'] },
      { boardId: 'sh:000680', name: '科创综指', change: -6, amplitude: 8, reasons: ['down', 'amplitude'] }
    ] },
    { date: dates[3], sources: [
      { boardId: 'sz:399006', name: '创业板指', change: 8, amplitude: 6, reasons: ['amplitude'] },
      { boardId: 'sh:000680', name: '科创综指', change: -4, amplitude: 12, reasons: ['amplitude'] }
    ] },
    { date: dates[4], sources: [
      { boardId: 'sz:399006', name: '创业板指', change: 1, amplitude: 5, reasons: ['amplitude'] }
    ] },
    { date: dates[5], sources: [
      { boardId: 'sz:399006', name: '创业板指', change: 12, amplitude: 20, reasons: ['up', 'amplitude'] }
    ] },
    { date: dates[6], sources: [
      { boardId: 'sz:399006', name: '创业板指', change: -1, amplitude: 5, reasons: ['amplitude'] }
    ] },
    { date: dates[7], sources: [
      { boardId: 'sz:399006', name: '创业板指', change: 1, amplitude: 10, reasons: ['amplitude'] }
    ] }
  ];
  const ui = setup(t, req => {
    if (req.route !== '/api/board-indices/markers') return referenceFixture(req);
    const markers = events.map(marker => ({ ...marker, sources: marker.sources
      .filter(source => req.body.boardIds.includes(source.boardId))
      .map(source => ({ ...source, reasons: source.reasons.filter(reason => req.body.thresholds[reason] !== null) }))
      .filter(source => source.reasons.length) })).filter(marker => marker.sources.length);
    return Promise.resolve(jsonResponse({ markers, boards: [], issues: [] }));
  }, { enabled: true, boardIds: ['sz:399006', 'sh:000680'], thresholds: {
    up: { enabled: true, value: 10 }, down: { enabled: true, value: 5 }, amplitude: { enabled: true, value: 4 }
  } });
  const { $, window } = ui;
  const line = day => $(`[data-reference-marker-date="${day}"]`);
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 6);
  assert.equal(line(dates[2]).getAttribute('stroke'), '#32ac73');
  assert.match(line(dates[2]).textContent, /线色依据：科创综指 -6.00%/);
  assert.equal(line(dates[3]).getAttribute('stroke'), '#3261ac');
  assert.match(line(dates[3]).textContent, /线色依据：科创综指 仅振幅达标 · 振幅 12.00%/);
  for (const day of [dates[2], dates[3]]) {
    const root = $(`[data-reference-root-date="${day}"]`);
    assert.equal(root.textContent, '科');
    assert.equal(root.dataset.referenceRootBoard, 'sh:000680');
    assert.equal(root.getAttribute('fill'), line(day).getAttribute('stroke'));
  }
  assert.equal(line(dates[4]).getAttribute('stroke'), '#efa43b');
  assert.equal(line(dates[6]).getAttribute('stroke'), '#548de0');
  assert.equal(line(dates[7]).getAttribute('stroke'), '#c78020');
  assert.match(line(dates[4]).textContent, /当日上涨（橙色）/);
  assert.match(line(dates[3]).textContent, /当日下跌（蓝色）/);
  assert.equal(line(dates[5]).getAttribute('stroke'), '#b5253b');
  $(`[data-date="${dates[2]}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  const coloredSources = $('.reference-marker-tip').querySelectorAll('span');
  assert.equal(coloredSources[0].getAttribute('style'), 'color:#a06215');
  assert.equal(coloredSources[1].getAttribute('style'), 'color:#32ac73');
  const retained = line(dates[2]);
  $('.marker-trigger-amplitude').checked = false;
  $('.marker-trigger-amplitude').dispatchEvent(new window.Event('change'));
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 2);
  assert.equal(line(dates[3]), null);
  assert.equal(line(dates[4]), null);
  assert.equal(line(dates[2]), retained);
  assert.equal(retained.getAttribute('stroke'), '#32ac73');
  assert.equal(line(dates[5]).getAttribute('stroke'), '#b5253b');
  assert.deepEqual(ui.errors, []);
});

test('legacy marker preferences migrate without changing thresholds or selected sources', async t => {
  const ui = setup(t, referenceFixture, { enabled: true, threshold: 6, boardIds: ['sh:881001'] });
  await waitFor(() => ui.$('.marker-status').textContent.includes('个触发日') && ui.$('[data-reference-marker-date]'));
  assert.equal(ui.$('.marker-threshold-up').value, '6');
  assert.equal(ui.$('.marker-threshold-down').value, '6');
  assert.equal(ui.$('.marker-trigger-amplitude').checked, false);
  assert.deepEqual([...ui.window.document.querySelectorAll('[data-reference-marker-date]')].map(line => line.dataset.referenceMarkerDate), [dates[7]]);
  const saved = JSON.parse(ui.window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  assert.deepEqual(saved.boardIds, ['sh:881001']);
  assert.deepEqual(saved.thresholds, { up: { enabled: true, value: 6 }, down: { enabled: true, value: 6 }, amplitude: { enabled: false, value: 5 } });
  assert.deepEqual(ui.errors, []);
});

test('stock switches default to the closest industry and market index while retaining thresholds and explicit schemes', async t => {
  const catalogStocks = [stocks[0], { ...stocks[1], exchange: 'sh', code: '000002.SH' },
    { key: '000003', code: '000003.BJ', exchange: 'bj', name: '股票丙' }];
  const industryBoards = [...markerBoards,
    { id: 'sh:881002', name: '煤炭开采', code: '881002.SH', category: '行业', hasDailyData: true }];
  const ui = setup(t, req => {
    if (req.route === '/api/stocks') return Promise.resolve(jsonResponse({ stocks: catalogStocks, meta: {} }));
    if (req.route === '/api/groups') return Promise.resolve(jsonResponse({ groups: {
      industry: [
        { id: 'industry:X10', name: '煤炭', codes: ['000001', '000002'], section: '行业大类' },
        { id: 'industry:X1001', name: '煤炭开采', codes: ['000001'], section: '行业' },
        { id: 'industry:X100101', name: '本地缺失细分行业', codes: ['000001'], section: '细分行业' }
      ], concept: [], board: [], style: [] }, watchlist: [], meta: {} }));
    if (req.route === '/api/board-indices') return Promise.resolve(jsonResponse({ indices: industryBoards, meta: {} }));
    if (req.route === '/api/stocks/000003') return Promise.resolve(jsonResponse({ ...catalogStocks[2],
      bars: dates.flatMap(date => times.map(time => [date, time, 10, 11, 9, 10.5, 100])), meta: {} }));
    return referenceFixture(req);
  }, null);
  const { $, window } = ui;
  const saved = () => JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  await waitFor(() => saved()?.boardIds.includes('sh:881002') && $('.chart-svg'));
  assert.deepEqual(saved().boardIds, ['sh:881002', 'sz:399001']);
  assert.match($('.marker-source-summary').textContent, /股票甲 · 默认来源：.*煤炭开采/);
  assert.equal($('#layout-controls-home').hidden, true);
  assert.equal($('#toggle-left-sidebar').closest('header').className, 'stock-heading');
  assert.equal($('.stock-view').firstElementChild.className, 'stock-heading');
  assert.equal($('#chart-reference-markers').closest('aside').className, 'workspace-tools');
  assert.equal($('.page-header'), null);
  setMarkerThresholds(ui, 6);
  await waitFor(() => $('.marker-status').textContent.includes('上涨 > 6%'));
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => saved().boardIds.includes('sh:000001') && $('.stock-name h2')?.textContent === '股票乙');
  assert.deepEqual(saved().boardIds, ['sh:881001', 'sh:000001']);
  assert.equal($('.marker-threshold-up').value, '6');
  assert.equal($('.marker-threshold-down').value, '6');
  const input = $('.marker-main-indices [data-marker-board="sz:399006"]');
  input.checked = true; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  assert.match($('.marker-source-summary').textContent, /当前来源/);
  const customIds = saved().boardIds;
  $('.scheme-name').value = '手动竖线来源'; $('.scheme-save').click();
  $('.stock-nav[data-key="000003"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票丙' && saved().boardIds.includes('bj:899050'));
  assert.deepEqual(saved().boardIds, ['bj:899050']);
  assert.match($('.marker-source-summary').textContent, /未匹配到行业指数/);
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('.stock-name h2')?.textContent === '股票乙');
  assert.deepEqual(saved().boardIds, customIds);
  assert.match($('.marker-source-summary').textContent, /股票乙 · 当前来源/);
  $('[data-view="statistics"]').click();
  assert.equal($('#app').hidden, true);
  assert.equal($('#chart-reference-markers').hidden, true);
  assert.equal($('.workspace-tools').hidden, false);
  $('[data-view="chart"]').click();
  assert.equal($('#app').hidden, false);
  assert.deepEqual(saved().boardIds, customIds);
  assert.deepEqual(ui.errors, []);
});

test('late industry data replaces market-only defaults and cancels stale marker results', async t => {
  let resolveGroups, resolveOld, oldRequest;
  const ui = setup(t, req => {
    if (req.route === '/api/groups') return new Promise(resolve => { resolveGroups = resolve; });
    if (req.route === '/api/board-indices/markers' && req.body.boardIds.join(',') === 'sz:399001') {
      oldRequest = req; return new Promise(resolve => { resolveOld = resolve; });
    }
    return referenceFixture(req);
  }, null);
  const { $, window } = ui;
  await waitFor(() => oldRequest && resolveGroups && $('.chart-svg'));
  resolveGroups(jsonResponse({ groups: { industry: [{ id: 'industry:X10', name: '煤炭', codes: ['000001'], section: '行业大类' }],
    concept: [], board: [], style: [] }, watchlist: [], meta: {} }));
  await waitFor(() => $('.marker-source-summary').textContent.includes('煤炭') && $('.marker-status').textContent.includes('个触发日'));
  assert.equal(oldRequest.signal.aborted, true);
  resolveOld(jsonResponse(markerPayload(oldRequest.body)));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).boardIds, ['sh:881001', 'sz:399001']);
  assert.deepEqual([...window.document.querySelectorAll('[data-reference-marker-date]')].map(line => line.dataset.referenceMarkerDate), [dates[3], dates[7]]);
  const input = $('.marker-main-indices [data-marker-board="sz:399006"]');
  input.checked = true; input.dispatchEvent(new window.Event('change', { bubbles: true }));
  const custom = JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).boardIds;
  const firstGroupRequest = resolveGroups;
  $('#reload-groups').click();
  await waitFor(() => resolveGroups !== firstGroupRequest);
  resolveGroups(jsonResponse({ groups: { industry: [], concept: [], board: [], style: [] }, watchlist: [], meta: {} }));
  await waitFor(() => !$('#reload-groups').disabled);
  assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1')).boardIds, custom);
  assert.match($('.marker-source-summary').textContent, /当前来源/);
  assert.deepEqual(ui.errors, []);
});

test('main chart switches independently filter industry and index sources, keep the window and cursor and restore preferences and schemes', async t => {
  const settings = { enabled: true, sourceMode: 'manual', boardIds: ['sz:399006', 'sh:881001'], thresholds: {
    up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: false, value: 5 }
  } };
  const fixture = req => {
    if (req.route === '/api/board-indices') return jsonResponse({ indices: markerBoards.map(board => board.id === 'sh:881001' ? { ...board, category: '行业细分' } : board), meta: {} });
    if (req.route === '/api/board-indices/markers') return jsonResponse({ markers: [
      { date: dates[2], sources: [{ boardId: 'sz:399006', name: '创业板指', change: 6, amplitude: 8, reasons: ['up'] }, { boardId: 'sh:881001', name: '煤炭', change: -9, amplitude: 10, reasons: ['down'] }] },
      { date: dates[5], sources: [{ boardId: 'sz:399006', name: '创业板指', change: -6, amplitude: 9, reasons: ['down'] }] },
      { date: dates[7], sources: [{ boardId: 'sh:881001', name: '煤炭', change: 8, amplitude: 10, reasons: ['up'] }] }
    ], boards: [], issues: [] });
    return referenceFixture(req);
  };
  const ui = setup(t, fixture, settings), { $, window } = ui;
  const lines = () => [...window.document.querySelectorAll('[data-reference-marker-date]')];
  await waitFor(() => $('.chart-svg') && $('.marker-status').textContent.includes('个触发日'));
  $(`.range-preset[data-days="${dates.length}"]`).click();
  await waitFor(() => lines().length === 4 && $(`[data-date="${dates[2]}"]`));
  $(`[data-date="${dates[2]}"]`).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  const before = $('.stock-view').getDateWindow(), cursor = $('.chart-date-cursor').dataset.cursorTime;
  const source = JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  const industry = () => $(`[data-reference-marker-date="${dates[2]}"][data-reference-marker-type="industry"]`);
  const reads = ui.requests.length, industryColor = industry().getAttribute('stroke');
  const toggle = group => $(`[data-chart-references="${group}"]`);
  const saved = () => JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  toggle('industries').click();
  await waitFor(() => lines().length === 2);
  assert.deepEqual(lines().map(line => line.dataset.referenceMarkerDate), [dates[2], dates[5]]);
  assert.equal(lines()[0].getAttribute('stroke'), '#d74456');
  assert.doesNotMatch(lines()[0].textContent, /煤炭/); assert.doesNotMatch($('.tooltip').textContent, /煤炭/);
  assert.equal($('.marker-enabled').indeterminate, true);
  assert.deepEqual(saved(), { ...source, visibility: { indices: true, industries: false } });
  assert.deepEqual($('.stock-view').getDateWindow(), before); assert.equal($('.chart-date-cursor').dataset.cursorTime, cursor);
  toggle('indices').click(); await waitFor(() => lines().length === 0);
  assert.equal($('.marker-enabled').checked, false); assert.equal(saved().enabled, false);
  toggle('indices').click(); await waitFor(() => lines().length === 2);
  toggle('industries').click(); await waitFor(() => lines().length === 4);
  assert.equal(industry().getAttribute('stroke'), industryColor);
  assert.deepEqual(saved(), source); assert.equal(ui.requests.length, reads);
  toggle('indices').click(); await waitFor(() => lines().length === 2);
  assert.deepEqual(lines().map(line => line.dataset.referenceMarkerDate), [dates[2], dates[7]]);
  assert.doesNotMatch(lines()[0].textContent, /创业板指/);
  $('.scheme-name').value = '行业竖线'; $('.scheme-save').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已保存'));
  toggle('indices').click(); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && toggle('indices').getAttribute('aria-pressed') === 'false');
  assert.equal(toggle('industries').getAttribute('aria-pressed'), 'true');
  const restored = setup(t, fixture, null, savedPreferences(ui));
  await waitFor(() => restored.window.document.querySelectorAll('[data-reference-marker-date]').length === 2);
  assert.equal(restored.$('[data-chart-references="indices"]').getAttribute('aria-pressed'), 'false');
  assert.equal(restored.$('[data-chart-references="industries"]').getAttribute('aria-pressed'), 'true');
  assert.equal(restored.$('.marker-enabled').indeterminate, true);
  restored.$('.marker-enabled').checked = false; restored.$('.marker-enabled').dispatchEvent(new restored.window.Event('change'));
  await waitFor(() => restored.window.document.querySelectorAll('[data-reference-marker-date]').length === 0);
  for (const group of ['indices', 'industries']) assert.equal(restored.$(`[data-chart-references="${group}"]`).getAttribute('aria-pressed'), 'false');
  const hidden = setup(t, fixture, null, savedPreferences(restored));
  await waitFor(() => hidden.$('.chart-svg') && hidden.$('#app').getAttribute('aria-busy') === 'false');
  assert.equal(hidden.requests.filter(req => req.route === '/api/board-indices/markers').length, 0);
  for (const group of ['indices', 'industries']) assert.equal(hidden.$(`[data-chart-references="${group}"]`).getAttribute('aria-pressed'), 'false');
  hidden.$('.marker-enabled').checked = true; hidden.$('.marker-enabled').dispatchEvent(new hidden.window.Event('change'));
  await waitFor(() => hidden.window.document.querySelectorAll('[data-reference-marker-date]').length === 4);
  assert.deepEqual([...ui.errors, ...restored.errors, ...hidden.errors], []);
});

test('industry marks use signed daily returns for edge position and logarithmic height while amplitude only affects color', async t => {
  const changes = [1, -1, 5, -5, 10, -10, 15, -15, 0, null];
  const settings = { enabled: true, sourceMode: 'manual', boardIds: ['sh:881001', 'sz:399006'], thresholds: {
    up: { enabled: false, value: 0 }, down: { enabled: false, value: 0 }, amplitude: { enabled: true, value: 5 }
  } };
  const ui = setup(t, req => req.route === '/api/board-indices/markers' ? jsonResponse({ markers: changes.map((change, i) => ({ date: dates[i], sources: [
    { boardId: 'sh:881001', name: '煤炭', change, amplitude: 20, reasons: ['amplitude'] },
    { boardId: 'sz:399006', name: '创业板指', change: 12, amplitude: 15, reasons: ['up'] }
  ] })), boards: [], issues: [] }) : referenceFixture(req), settings);
  const { $, window } = ui, line = (day, type = 'industry') => $(`[data-reference-marker-date="${day}"][data-reference-marker-type="${type}"]`);
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 18);
  const bounds = () => {
    const grid = [...window.document.querySelectorAll('.chart-svg > line.grid-line')];
    return { top: Number(grid[4].getAttribute('y1')), bottom: Number(grid[0].getAttribute('y1')) };
  };
  const verify = () => {
    const { top, bottom } = bounds();
    changes.slice(0, 8).forEach((change, i) => {
      const node = line(dates[i]), height = (bottom - top) * .5 * Math.log1p(Math.min(Math.abs(change), 10)) / Math.log1p(10);
      assert.equal(node.dataset.referenceMarkerType, 'industry');
      assert.ok(Math.abs(Number(node.getAttribute('y1')) - (change > 0 ? bottom - height : top)) < 1e-8);
      assert.ok(Math.abs(Number(node.getAttribute('y2')) - (change > 0 ? bottom : top + height)) < 1e-8);
    });
  };
  verify(); assert.equal(line(dates[8]), null); assert.equal(line(dates[9]), null);
  assert.ok(line(dates[8], 'index')); assert.ok(line(dates[9], 'index'));
  assert.match($('.marker-status').textContent, /共 10 个触发日/);
  assert.match($('.reference-source-key').title, /10%.*50%/);
  $(`[data-date="${dates[8]}"]`).dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  assert.match($('.reference-marker-tip').textContent, /煤炭.*平盘/);
  const reads = ui.requests.length;
  $('.marker-style').value = 'triangle'; $('.marker-style').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => line(dates[0])?.tagName.toLowerCase() === 'path');
  const { top, bottom } = bounds();
  assert.match(line(dates[0]).getAttribute('d'), new RegExp(`^M[^,]+,${bottom - 12}L`));
  assert.match(line(dates[1]).getAttribute('d'), new RegExp(`^M[^,]+,${top + 12}L`));
  assert.equal(line(dates[8]).getAttribute('fill'), '#603d89');
  $('.marker-style').value = 'line'; $('.marker-style').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => line(dates[0])?.tagName.toLowerCase() === 'line');
  verify(); assert.equal(line(dates[8]), null);
  window.innerWidth = 390; window.dispatchEvent(new window.Event('resize')); verify();
  const retainedIndex = line(dates[0], 'index');
  $('[data-chart-references="industries"]').click();
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 10);
  assert.equal(line(dates[0], 'index'), retainedIndex);
  assert.equal(line(dates[0]), null);
  assert.equal(Number(retainedIndex.getAttribute('y1')), 24);
  assert.equal(Number(retainedIndex.getAttribute('y2')), Number($('.chart-svg').getAttribute('viewBox').split(' ')[3]) - 30);
  assert.equal(ui.requests.length, reads); assert.deepEqual(ui.errors, []);
});

test('marker responses honor separate visibility changes during an active request and cached results stay hidden', async t => {
  let resolveMarkers, markerRequest;
  const ui = setup(t, req => {
    if (req.route === '/api/board-indices/markers') {
      markerRequest = req;
      return new Promise(resolve => { resolveMarkers = resolve; });
    }
    return referenceFixture(req);
  }, { enabled: true, boardIds: ['sz:399006', 'sh:881001'], thresholds: {
    up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: false, value: 5 }
  } }), { $, window } = ui;
  await waitFor(() => $('.chart-svg') && resolveMarkers);
  $(`.range-preset[data-days="${dates.length}"]`).click();
  const toggle = group => $(`[data-chart-references="${group}"]`);
  toggle('industries').click(); toggle('indices').click(); toggle('indices').click();
  assert.equal(markerRequest.signal.aborted, false);
  const payload = markerPayload(markerRequest.body);
  payload.markers.find(marker => marker.date === dates[2]).sources.push(...payload.markers.find(marker => marker.date === dates[7]).sources);
  resolveMarkers(jsonResponse(payload));
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 2);
  assert.equal(toggle('industries').getAttribute('aria-pressed'), 'false');
  assert.equal($(`[data-reference-marker-date="${dates[7]}"]`), null);
  const retainedIndex = $(`[data-reference-marker-date="${dates[2]}"]`);
  toggle('industries').click(); await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 4);
  const overlapIndustry = $(`[data-reference-marker-date="${dates[2]}"][data-reference-marker-type="industry"]`);
  assert.equal($(`[data-reference-marker-date="${dates[2]}"][data-reference-marker-type="index"]`), retainedIndex);
  assert.equal(overlapIndustry.parentElement.dataset.referenceMarkerLayer, 'industry');
  assert.ok(retainedIndex.compareDocumentPosition(overlapIndustry) & window.Node.DOCUMENT_POSITION_FOLLOWING);
  const lateIndustry = $(`[data-reference-marker-date="${dates[7]}"]`), firstCandle = $('[data-candle-body-index="0"]');
  assert.equal(lateIndustry.compareDocumentPosition(firstCandle) & window.Node.DOCUMENT_POSITION_FOLLOWING, window.Node.DOCUMENT_POSITION_FOLLOWING);
  toggle('indices').click(); toggle('industries').click();
  await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 0);
  assert.match($('.marker-status').textContent, /竖线已关闭/);
  toggle('industries').click(); await waitFor(() => window.document.querySelectorAll('[data-reference-marker-date]').length === 2);
  assert.equal(ui.requests.filter(req => req.route === '/api/board-indices/markers').length, 1);
  assert.deepEqual(ui.errors, []);
});

test('main chart marker visibility keeps automatic stock sources when toggled and switching stocks', async t => {
  const settings = { enabled: true, sourceMode: 'stock', boardIds: ['sz:399001'], thresholds: {
    up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: false, value: 5 }
  } };
  const ui = setup(t, referenceFixture, settings), { $, window } = ui;
  await waitFor(() => $('.chart-svg') && $('.marker-status').textContent.includes('个触发日'));
  const saved = () => JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  const before = saved();
  $('[data-chart-references]').click(); assert.deepEqual(saved(), { ...before, visibility: { indices: false, industries: true } });
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙');
  assert.equal($('[data-chart-references]').getAttribute('aria-pressed'), 'false');
  assert.equal(saved().sourceMode, 'stock');
  $('[data-chart-references]').click();
  await waitFor(() => $('.marker-status').textContent.includes('个触发日'));
  assert.deepEqual(saved(), before); assert.deepEqual(ui.errors, []);
});

test('reference markers merge sources and follow stock zoom, visibility and industry settings', async t => {
  const ui = setup(t, referenceFixture), { $, window } = ui;
  const lines = () => [...window.document.querySelectorAll('[data-reference-marker-date]')];
  await waitFor(() => lines().length === 2 && !$('.daily-content').hidden);
  assert.deepEqual(lines().map(line => line.dataset.referenceMarkerDate), [dates[2], dates[5]]);
  for (const line of lines()) {
    const hit = $(`[data-date="${line.dataset.referenceMarkerDate}"]`);
    assert.ok(Math.abs(Number(line.getAttribute('x1')) - Number(hit.getAttribute('x')) - Number(hit.getAttribute('width')) / 2) < 1e-8);
    assert.equal(line.getAttribute('x1'), line.getAttribute('x2'));
    assert.equal(Number(line.getAttribute('y2')), Number($('.chart-svg').getAttribute('viewBox').split(' ')[3]) - 30);
  }
  assert.match(lines()[0].textContent, /创业板指 \+6.00%.*科创综指 -7.00%/);
  assert.equal(lines()[0].getAttribute('stroke'), '#2ea36c');
  assert.equal(lines()[1].getAttribute('stroke'), '#32ac73');
  assert.match(lines()[0].textContent, /线色依据：科创综指 -7.00%/);
  $(`[data-date="${dates[2]}"]`).dispatchEvent(new window.MouseEvent('mousemove', { bubbles: true, clientX: 100, clientY: 100 }));
  assert.match($('.reference-marker-tip').textContent, /创业板指.*科创综指/);
  const coloredSources = $('.reference-marker-tip').querySelectorAll('span');
  assert.equal(coloredSources[0].getAttribute('style'), 'color:#d74456');
  assert.equal(coloredSources[1].getAttribute('style'), 'color:#2ea36c');
  $('.hide-all').click(); await waitFor(() => $('.chart-svg [data-bar-index]').getAttribute('display') === 'none');
  assert.equal(lines().length, 2);
  $('.show-all').click(); $('.range-preset[data-days="5"]').click();
  await waitFor(() => lines().length === 1 && lines()[0].dataset.referenceMarkerDate === dates[5]);
  $('.first-window').click();
  await waitFor(() => lines().length === 1 && lines()[0].dataset.referenceMarkerDate === dates[2]);
  assert.equal(lines()[0].getAttribute('stroke'), '#2ea36c');
  const reads = ui.requests.filter(req => req.route === '/api/board-indices/markers').length;
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => $('.stock-name h2')?.textContent === '股票乙' && $('.marker-status').textContent.includes('共 0 个触发日') && lines().length === 0);
  assert.equal(lines().length, 0);
  assert.ok(ui.requests.filter(req => req.route === '/api/board-indices/markers').length > reads);
  assert.deepEqual(ui.requests.filter(req => req.route === '/api/board-indices/markers').at(-1).body.boardIds, ['sz:399001']);
  $('.marker-index-search').value = 'MT'; $('.marker-index-search').dispatchEvent(new window.Event('input'));
  assert.equal(window.document.querySelectorAll('.marker-index-list label').length, 1);
  $('[data-marker-board="sh:881001"]').checked = true;
  $('[data-marker-board="sh:881001"]').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => lines().some(line => line.dataset.referenceMarkerDate === dates[7]));
  setMarkerThresholds(ui, 6);
  await waitFor(() => $('.marker-status').textContent.includes('上涨 > 6% / 下跌 > 6%') && lines().length === 1);
  assert.equal(lines()[0].dataset.referenceMarkerDate, dates[7]);
  const saved = JSON.parse(window.localStorage.getItem('kline30.chart-reference-markers.v1'));
  assert.equal(saved.thresholds.up.value, 6); assert.ok(saved.boardIds.includes('sh:881001'));
  $('.marker-enabled').checked = false; $('.marker-enabled').dispatchEvent(new window.Event('change'));
  await waitFor(() => lines().length === 0 && $('.daily-marker-comparison').hidden);
  assert.deepEqual(ui.errors, []);
});

test('merged marker color breaks magnitude ties by index ID and updates reused lines when sources change', async t => {
  let reverse = false;
  const ui = setup(t, req => {
    if (req.route !== '/api/board-indices/markers') return referenceFixture(req);
    const sources = [
      { boardId: 'sz:399006', name: '创业板指', change: 6, amplitude: 8 },
      { boardId: 'sh:000680', name: '科创综指', change: -6, amplitude: 8 }
    ].filter(source => req.body.boardIds.includes(source.boardId));
    return Promise.resolve(jsonResponse({ markers: sources.length ? [{ date: dates[2], sources: reverse ? sources.reverse() : sources }] : [], boards: [], issues: [] }));
  });
  const { $, window } = ui;
  const line = () => $(`[data-reference-marker-date="${dates[2]}"]`);
  await waitFor(() => line());
  assert.equal(line().getAttribute('stroke'), '#32ac73');
  assert.match(line().textContent, /线色依据：科创综指 -6.00%/);
  const root = () => $(`[data-reference-root-date="${dates[2]}"]`);
  const label = () => $(`[data-reference-label-date="${dates[2]}"]`);
  assert.equal(root().textContent, '科'); assert.equal(root().getAttribute('fill'), line().getAttribute('stroke'));
  assert.equal(label().textContent, '科');
  assert.equal(label().getAttribute('fill'), line().getAttribute('stroke'));
  assert.ok(Number(label().getAttribute('y')) < 50);
  assert.equal(root().getAttribute('x'), line().getAttribute('x1'));
  reverse = true;
  $('.marker-refresh').click();
  await waitFor(() => line()?.textContent.includes('科创综指 -6.00% · 振幅 8.00%；创业板指 +6.00%'));
  assert.equal(line().getAttribute('stroke'), '#32ac73');
  const sameLine = line();
  const source = $('.marker-main-indices [data-marker-board="sh:000680"]');
  source.checked = false; source.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => line()?.getAttribute('stroke') === '#d74456');
  assert.equal(line(), sameLine);
  assert.match(line().textContent, /线色依据：创业板指 \+6.00%/);
  assert.equal(root().textContent, '创'); assert.equal(root().dataset.referenceRootBoard, 'sz:399006');
  assert.equal(label().textContent, '创'); assert.equal(label().dataset.referenceIndexLabel, 'sz:399006');
  assert.equal(root().getAttribute('fill'), line().getAttribute('stroke'));
  $('[data-chart-references="indices"]').click();
  await waitFor(() => root() === null);
  assert.equal(label(), null);
  assert.equal($('.reference-index-symbols').hidden, true);
  $('[data-chart-references="indices"]').click(); await waitFor(() => root());
  $('.reference-marker-style[data-marker-kind="index"]').value = 'triangle';
  $('.reference-marker-style[data-marker-kind="index"]').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => line()?.tagName.toLowerCase() === 'path');
  assert.equal(root(), null); assert.equal($('.reference-index-symbols').hidden, true);
  assert.equal(label().textContent, '创');
  assert.doesNotMatch(line().textContent, /科创综指/);
  assert.deepEqual(ui.errors, []);
});

test('named market indices follow the strongest price or amplitude source through daily and aggregated roots', async t => {
  const sources = [
    { boardId: 'sh:000300', name: '沪深300', change: 8, amplitude: 10, reasons: ['up', 'amplitude'] },
    { boardId: 'sz:399006', name: '创业板指', change: 9, amplitude: 20, reasons: ['amplitude'] },
    { boardId: 'sh:000680', name: '科创综指', change: -7, amplitude: 12, reasons: ['down'] }
  ];
  const ui = setup(t, req => {
    if (req.route === '/api/board-indices/markers') return jsonResponse({ markers: [
      { date: dates[2], sources },
      { date: dates[3], sources: [
        { ...sources[0], change: -1, amplitude: 22, reasons: ['amplitude'] },
        { ...sources[1], change: 8, amplitude: 12 }
      ] }
    ], boards: [], issues: [] });
    if (req.route === '/api/stocks/000001') {
      const period = new URL(req.url, 'http://localhost').searchParams.get('period');
      if (['week', 'month'].includes(period)) return jsonResponse({ ...stocks[0],
        bars: [[dates.at(-1), '15:00', 10, 11, 9, 10.5, 100]],
        periodStarts: { [dates.at(-1)]: dates[0] }, meta: { period } });
    }
    return referenceFixture(req);
  }, { enabled: true, boardIds: sources.map(source => source.boardId), thresholds: {
    up: { enabled: true, value: 5 }, down: { enabled: true, value: 5 }, amplitude: { enabled: true, value: 7 }
  } });
  const { $, window } = ui;
  const verify = (day, basis) => {
    const root = $(`[data-reference-root-date="${day}"]`), line = $(`[data-reference-marker-date="${day}"]`);
    assert.equal(root.textContent, '沪深300');
    assert.equal(root.dataset.referenceRootBoard, 'sh:000300');
    assert.match(root.getAttribute('aria-label'), /沪深300 sh:000300/);
    assert.equal(root.getAttribute('fill'), line.getAttribute('stroke'));
    assert.match(line.textContent, basis);
  };
  await waitFor(() => $('[data-reference-root-date]'));
  verify(dates[2], /线色依据：沪深300 \+8.00%/);
  verify(dates[3], /线色依据：沪深300 仅振幅达标 · 振幅 22.00%/);
  for (const period of ['week', 'month']) {
    $('#fallback-chart-period').value = period; $('#fallback-chart-period').dispatchEvent(new window.Event('change'));
    await waitFor(() => $('.stock-view')?.stockData?.meta.period === period && $('#app').getAttribute('aria-busy') === 'false'
      && $(`[data-reference-root-date="${dates.at(-1)}"]`) && $('.marker-status').textContent.includes('个触发日'));
    verify(dates.at(-1), /线色依据：沪深300（01-07） \+8.00%/);
    assert.equal(window.document.querySelectorAll('[data-reference-root-date]').length, 1);
  }
  assert.deepEqual(ui.errors, []);
});

test('daily distribution compares complete marker intervals with valid-day denominators and B minus A differences', async t => {
  const ui = setup(t, referenceFixture), { $, window } = ui;
  await waitFor(() => $('[data-comparison-metric="count"]'));
  const cells = metric => [...$(`[data-comparison-metric="${metric}"]`).querySelectorAll('td')].map(cell => cell.textContent);
  assert.deepEqual(cells('count'), ['2', '4', '+2']);
  assert.deepEqual(cells('up'), ['1', '2', '+1']);
  assert.deepEqual(cells('flat'), ['0', '1', '+1']);
  assert.deepEqual(cells('average'), ['+1.00%', '+0.25%', '-0.75 个百分点']);
  assert.match($('.daily-comparison-note').textContent, /排除无有效日收益 A 1 日 \/ B 0 日/);
  const bin = $('[data-comparison-bin="up:2"]');
  assert.equal(bin.querySelector('.daily-comparison-bar-a').style.width, '50%');
  assert.equal(bin.querySelector('.daily-comparison-bar-b').style.width, '0%');
  assert.match(bin.querySelector('.daily-comparison-delta').textContent, /-50.00/);
  $('.range-preset[data-days="1"]').click(); await waitFor(() => $('.zoom-size').textContent === '1 / 10 天');
  await waitFor(() => $('.marker-status').textContent.includes('共 0 个触发日') && $('.daily-marker-comparison').hidden);
  $('.reset-zoom').click();
  await waitFor(() => $('.zoom-size').textContent === '10 / 10 天' && $('[data-comparison-metric="count"]')
    && $('.marker-status').textContent.includes('共 2 个触发日') && !$('.daily-marker-comparison').hidden
    && !$('.daily-comparison-results').hidden && cells('count').join() === '2,4,+2');
  $('.hide-all').click(); await waitFor(() => $('.chart-svg [data-bar-index]').getAttribute('display') === 'none');
  assert.deepEqual(cells('average'), ['+1.00%', '+0.25%', '-0.75 个百分点']);
  $('.daily-comparison-swap').click();
  assert.deepEqual(cells('count'), ['4', '2', '-2']);
  assert.deepEqual(cells('average'), ['+0.25%', '+1.00%', '+0.75 个百分点']);
  const select = $('.daily-comparison-a'); select.value = select.options[0].value; select.dispatchEvent(new window.Event('change'));
  assert.deepEqual(cells('count'), ['3', '2', '-1']);
  assert.deepEqual(cells('average'), ['-0.50%', '+1.00%', '+1.50 个百分点']);
  $('.scheme-name').value = '竖线区间对比'; $('.scheme-save').click();
  await waitFor(() => $('.scheme-status').textContent.includes('已保存'));
  setMarkerThresholds(ui, 6);
  await waitFor(() => $('.marker-status').textContent.includes('上涨 > 6% / 下跌 > 6%'));
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('[data-comparison-metric="count"]'));
  assert.equal($('.marker-threshold-up').value, '5');
  assert.deepEqual(cells('count'), ['3', '2', '-1']);
  assert.deepEqual(cells('average'), ['-0.50%', '+1.00%', '+1.50 个百分点']);
  assert.deepEqual(ui.errors, []);
});

test('changing marker thresholds cancels old results and does not restore stale lines', async t => {
  let oldRequest, resolveOld;
  const ui = setup(t, req => {
    if (req.route === '/api/board-indices/markers' && req.body.thresholds?.up === 5 && req.body.thresholds?.down === 5) {
      oldRequest = req; return new Promise(resolve => { resolveOld = resolve; });
    }
    return referenceFixture(req);
  });
  const { $, window } = ui;
  await waitFor(() => oldRequest && $('.chart-svg [data-bar-index]'));
  setMarkerThresholds(ui, 6);
  await waitFor(() => $('.marker-status').textContent.includes('上涨 > 6% / 下跌 > 6%'));
  assert.equal(oldRequest.signal.aborted, true);
  resolveOld(jsonResponse(markerPayload(oldRequest.body)));
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual([...window.document.querySelectorAll('[data-reference-marker-date]')].map(line => line.dataset.referenceMarkerDate), [dates[2]]);
  assert.match($('[data-reference-marker-date]').textContent, /科创综指/);
  assert.doesNotMatch($('[data-reference-marker-date]').textContent, /创业板指/);
  assert.deepEqual(ui.errors, []);
});
