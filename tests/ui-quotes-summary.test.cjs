const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, target, previous, stockList, deferred, quote, waitFor } = require('./quote-table-fixture.cjs');

test('summaries use independent finite samples, signed/zero values, odd/even medians and unrounded inputs', async t => {
  const ui = setup(t, { saved: { metricIds: ['macd', 'changeAmplitude'] }, quoteValues: key => ({ changePct: [-3, -1, 0, 4, NaN, null, Infinity][Number(key) - 1],
    amplitude: [null, 2, 4, 6, Infinity, undefined, null][Number(key) - 1] }),
  analysisValues: key => ({ windows: { 3: { changePct: [-4, 0, 10][Number(key) - 1] } },
    indicators: { macd: { changePct: [0.0049, 0.0049, 0.0149][Number(key) - 1],
      events: { golden: { changePct: Number(key) <= 2 ? Number(key) * -2 : null, amplitude: Number(key) === 1 ? 3 : null } } },
      changeAmplitude: { values: { '柱值': [-2, 0, 5][Number(key) - 1], '振幅': [2, 4, 6][Number(key) - 1] } } } }) });
  ui.activate(); await ui.settled();
  assert.equal(ui.summary('changePct').textContent, '0.00%');
  assert.equal(ui.summary('changePct', 'median').textContent, '-0.50%');
  assert.match(ui.summary('changePct').title, /有效样本 4／名单总数 7/);
  assert.equal(ui.$('[data-quote-count="up"]').textContent, '1');
  assert.equal(ui.$('[data-quote-count="up"]').className, 'up');
  assert.equal(ui.$('[data-quote-count="down"]').textContent, '2');
  assert.equal(ui.$('[data-quote-count="down"]').className, 'down');
  assert.equal(ui.$('[data-quote-count="flat"]').textContent, '1');
  assert.equal(ui.$('[data-quote-count="flat"]').className, '');
  assert.match(ui.$('[data-quote-count="up"]').title, /有效样本 4／名单总数 7/);
  assert.equal(ui.summary('amplitude').textContent, '4.00%');
  assert.equal(ui.summary('amplitude', 'median').textContent, '4.00%');
  assert.equal(ui.summary('amplitude').dataset.validCount, '3');
  assert.equal(ui.summary('w3:changePct').textContent, '2.00%');
  assert.equal(ui.summary('w3:changePct', 'median').textContent, '0.00%');
  assert.equal(ui.summary('i:macd:changePct').textContent, '0.01%');
  assert.equal(ui.summary('i:macd:e:golden:changePct', 'median').textContent, '-3.00%');
  assert.equal(ui.summary('i:macd:e:golden:amplitude').textContent, '3.00%');
  assert.equal(ui.summary('i:changeAmplitude:v:柱值').textContent, '1.00%');
  assert.equal(ui.summary('i:changeAmplitude:v:振幅').textContent, '4.00%');
  assert.equal(ui.summary('i:changeAmplitude:v:振幅').className, '');
  assert.equal(ui.summary('w7:amplitude').textContent, '—');
  assert.match(ui.summary('w7:amplitude').title, /有效样本 0／名单总数 7/);
  assert.equal(ui.summary('latest').textContent, '');
  assert.equal(ui.summary('i:macd:v:DIF').textContent, '');
  assert.equal(ui.$('[data-quote-column="changePct"]').nextElementSibling.dataset.quoteColumn, 'bodyChangePct');
});

test('old-date quotes and analysis are excluded independently; latest labels show actual intraday time and provisional state', async t => {
  const ui = setup(t, { count: 3, quoteValues: key => ({ changePct: Number(key) === 1 ? 2 : 900,
    date: Number(key) === 1 ? target : previous, asOf: (Number(key) === 1 ? target : previous) + 'T10:00:00+08:00', provisional: true }),
  analysisValues: key => ({ asOf: (Number(key) === 2 ? target : previous) + 'T10:05:00+08:00', provisional: true,
    windows: { 3: { changePct: Number(key) === 2 ? -4 : 900 } } }) });
  ui.activate(); await ui.settled();
  assert.equal(ui.summary('changePct').textContent, '2.00%');
  assert.equal(ui.$('[data-quote-count="up"]').textContent, '1');
  assert.equal(ui.$('[data-quote-count="down"]').textContent, '0');
  assert.equal(ui.$('[data-quote-count="flat"]').textContent, '0');
  assert.equal(ui.summary('w3:changePct').textContent, '-4.00%');
  assert.equal(ui.summary('w3:changePct').dataset.validCount, '1');
  assert.match(ui.$('[data-quote-date-label]').textContent, /2026-10-16 10:00～10:05 暂态/);
  assert.equal(ui.$('[data-field="asOf"]').textContent, '10:00 暂态');
  assert.equal(ui.$('[data-quote-date-short]').textContent, ui.$('[data-quote-date-label]').textContent);
  assert.match(ui.summary('changePct').title, /统一截至 2026-10-17T16:00:00/);
});

test('complete-list summaries wait for all batches, span every page and survive sorting, paging and selection', async t => {
  const last = deferred(); let calls = 0;
  const ui = setup(t, { count: 301, saved: { view: 'basic' }, intercept: req => {
    if (req.route === '/api/quotes/query' && ++calls === 2) return last.promise;
  }, quoteValues: key => ({ changePct: Number(key) - 151 }) });
  ui.activate(); await waitFor(() => calls === 2);
  assert.equal(ui.summary('changePct').textContent, '计算中');
  assert.equal(ui.$('[data-quote-count="up"]').textContent, '计算中');
  assert.equal(ui.$('[data-quote-sort="changePct"]').disabled, true);
  last.resolve({ rows: [quote('000301', { changePct: 150 })] }); await ui.settled();
  assert.equal(ui.summary('changePct').textContent, '0.00%');
  assert.equal(ui.summary('changePct', 'median').textContent, '0.00%');
  assert.equal(ui.summary('changePct').dataset.validCount, '301');
  assert.equal(ui.$('[data-quote-count="up"]').textContent, '150');
  assert.equal(ui.$('[data-quote-count="down"]').textContent, '150');
  assert.equal(ui.$('[data-quote-count="flat"]').textContent, '1');
  const before = ui.requests.length;
  ui.$('[data-quote-next]').click(); ui.$('[data-quote-next]').click();
  assert.equal(ui.root.querySelectorAll('[data-quote-key]').length, 100);
  ui.$('[data-quote-sort="changePct"]').click(); ui.$('[data-quote-sort="changePct"]').click();
  ui.table.step(1);
  assert.equal(ui.summary('changePct').textContent, '0.00%');
  assert.equal(ui.$('[data-quote-count="up"]').textContent, '150');
  assert.equal(ui.requests.length, before);
  assert.equal(ui.root.querySelectorAll('[data-quote-summary] [data-quote-key], [data-quote-summary] [draggable], [data-quote-summary] button').length, 0);
});

test('latest basic view follows intraday quotes newer than the daily calendar without admitting older quotes', async t => {
  const ui = setup(t, { count: 2, saved: { view: 'basic' }, intercept: req => req.route === '/api/quotes/calendar'
    ? { dates: [previous], asOf: target + 'T10:30:00+08:00' } : undefined,
  quoteValues: key => ({ changePct: key === '000001' ? 3 : 900, date: key === '000001' ? target : previous,
    asOf: (key === '000001' ? target + 'T10:25:00' : previous + 'T15:00:00') + '+08:00', provisional: key === '000001' }) });
  ui.activate(); await ui.settled();
  assert.equal(ui.summary('changePct').textContent, '3.00%');
  assert.match(ui.$('[data-quote-date-label]').textContent, /2026-10-16 10:25 暂态/);
  assert.equal(ui.requests.filter(req => req.route === '/api/quotes/analysis/jobs').length, 0);
});

test('basic summaries finish before analysis; partial or failed analysis never produces a partial-list summary', async t => {
  const result = deferred();
  const ui = setup(t, { count: 2, quoteValues: () => ({ changePct: 1 }), intercept: req => req.route.includes('/results') ? result.promise : undefined });
  ui.activate(); await waitFor(() => ui.requests.some(req => req.route.includes('/results')));
  assert.equal(ui.summary('changePct').textContent, '1.00%');
  assert.equal(ui.summary('w3:changePct').textContent, '计算中');
  result.resolve({ status: 'failed', total: 2, rows: [quote('000001', { windows: { 3: { changePct: 99 } } })], error: '读取失败' });
  await ui.settled();
  assert.equal(ui.summary('w3:changePct').textContent, '—');
  assert.match(ui.summary('w3:changePct').title, /有效样本 0／名单总数 2.*分析失败：读取失败/);
});

test('analysis summaries stay pending after partial results and use the complete category on completion', async t => {
  const last = deferred(); let parts = 0;
  const ui = setup(t, { count: 2, intercept: req => {
    if (!req.route.includes('/results')) return;
    return ++parts === 1 ? { status: 'running', total: 2, completed: 1, date: target,
      rows: [quote('000001', { windows: { 3: { changePct: 2 } } })] } : last.promise;
  } });
  ui.activate(); await waitFor(() => parts === 2);
  assert.equal(ui.summary('w3:changePct').textContent, '计算中');
  last.resolve({ status: 'complete', total: 2, completed: 2, date: target,
    rows: [quote('000002', { windows: { 3: { changePct: 4 } } })] });
  await ui.settled();
  assert.equal(ui.summary('w3:changePct').textContent, '3.00%');
  assert.equal(ui.summary('w3:changePct', 'median').textContent, '3.00%');
  assert.equal(ui.summary('w3:changePct').dataset.validCount, '2');
});

test('date changes keep the current rows until the new date arrives; scope and adjustment changes clear summaries', async t => {
  const late = deferred(); let pending = false;
  const ui = setup(t, { count: 2, saved: { view: 'basic' }, quoteValues: (key, body) => ({ changePct: body.date === 'latest' ? 2 : 3,
    date: body.date === 'latest' ? target : body.date, asOf: (body.date === 'latest' ? target : body.date) + 'T15:00:00+08:00' }),
  intercept: req => req.route === '/api/quotes/query' && pending ? late.promise : undefined });
  ui.activate(); await ui.settled();
  assert.equal(ui.summary('changePct').textContent, '2.00%');
  assert.equal(ui.$('[data-quote-count="up"]').textContent, '2');
  pending = true; ui.change('[data-quote-date]', previous);
  assert.equal(ui.summary('changePct').textContent, '2.00%');
  assert.equal(ui.$('[data-quote-count="up"]').textContent, '2');
  assert.equal(ui.$('[data-field="changePct"]').textContent, '2.00%');
  assert.match(ui.$('[data-quote-status]').textContent, /正在切换日期/);
  await waitFor(() => ui.requests.filter(req => req.route === '/api/quotes/query').length === 2);
  const old = ui.requests.at(-1);
  pending = false; ui.scope(stockList(1));
  assert.equal(ui.summary('changePct').textContent, '计算中');
  await ui.settled();
  assert.equal(old.signal.aborted, true);
  late.resolve({ rows: [quote('000001', { changePct: 999, date: previous })] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.summary('changePct').textContent, '3.00%');
  assert.equal(ui.summary('changePct').dataset.totalCount, '1');
  assert.equal(ui.$('[data-quote-count="up"]').textContent, '1');
  assert.equal(ui.$('[data-quote-count="down"]').textContent, '0');
  assert.equal(ui.$('[data-quote-count="flat"]').textContent, '0');
  ui.change('[data-quote-adjust]', 'hfq');
  assert.equal(ui.summary('changePct').textContent, '计算中');
  await ui.settled(); assert.equal(ui.summary('changePct').textContent, '3.00%');
});

test('late analysis cannot replace summaries for the new date', async t => {
  const late = deferred();
  const ui = setup(t, { count: 1, analysisValues: (key, body) => ({ date: body.date, asOf: body.date + 'T15:00:00+08:00', windows: { 3: { changePct: -7 } } }),
    intercept: req => req.route.includes('/job-1/results') ? late.promise : undefined });
  ui.activate(); await waitFor(() => ui.requests.some(req => req.route.includes('/job-1/results')));
  ui.change('[data-quote-date]', previous);
  assert.equal(ui.summary('w3:changePct').textContent, '计算中');
  await ui.settled(); assert.equal(ui.summary('w3:changePct').textContent, '-7.00%');
  late.resolve({ status: 'complete', total: 1, date: target, rows: [quote('000001', { windows: { 3: { changePct: 999 } } })] });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.summary('w3:changePct').textContent, '-7.00%');
});

test('summary cells follow column drag, visibility, view preferences and restored custom columns', async t => {
  const ui = setup(t, { count: 1, quoteValues: () => ({ changePct: 2, amplitude: 5 }) });
  ui.activate(); await ui.settled();
  const source = ui.$('[data-quote-column="amplitude"]'), destination = ui.$('[data-quote-column="changePct"]');
  source.dispatchEvent(new ui.window.Event('dragstart', { bubbles: true }));
  destination.dispatchEvent(new ui.window.Event('drop', { bubbles: true, cancelable: true }));
  const order = [...ui.root.querySelectorAll('[data-quote-column]')].map(node => node.dataset.quoteColumn);
  for (const row of ui.root.querySelectorAll('[data-quote-summary]')) assert.deepEqual([...row.children].map(node => node.dataset.quoteSummaryField), order);
  assert.equal(ui.summary('amplitude').textContent, '5.00%');
  ui.$('[data-quote-visible="amplitude"]').click(); await ui.settled();
  assert.equal(ui.summary('amplitude'), null);
  ui.change('[data-quote-view]', 'basic'); await ui.settled();
  assert.equal(ui.summary('amplitude').textContent, '5.00%');
  ui.change('[data-quote-view]', 'all'); await ui.settled();
  assert.equal(ui.summary('amplitude'), null);
  const restored = setup(t, { count: 1, saved: ui.table.capture(), quoteValues: () => ({ changePct: 2, amplitude: 5 }) });
  restored.activate(); await restored.settled();
  assert.equal(restored.summary('amplitude'), null);
  assert.equal(restored.summary('changePct').textContent, '2.00%');
  const custom = setup(t, { count: 0, saved: { view: 'custom', views: { custom: { shown: ['changePct'], order: ['name', 'code', 'order', 'changePct'] } } } });
  custom.activate(); await custom.settled();
  assert.equal(custom.summary('amplitude'), null);
  assert.equal(custom.summary('changePct').textContent, '—');
  assert.match(custom.summary('changePct').title, /有效样本 0／名单总数 0/);
  assert.equal(custom.$('[data-quote-count="up"]').textContent, '0');
  assert.equal(custom.$('[data-quote-count="down"]').textContent, '0');
  assert.equal(custom.$('[data-quote-count="flat"]').textContent, '0');
});

test('window view lists today and the previous session before the longer windows', async t => {
  const ui = setup(t, { count: 1 });
  ui.activate(); await ui.settled();
  assert.equal(ui.$('[data-field="asOf"]').textContent, '15:00');
  assert.match(ui.$('[data-field="asOf"]').title, /2026-10-16 15:00:00 收盘/);
  assert.equal(ui.$('[data-quote-status]').textContent, '当前筛选名单 · 1 项 · 分析完成');
  assert.match(ui.$('[data-quote-status]').title, /当前筛选名单 · 已加载 1 \/ 1 项 · 分析 1 \/ 1 完成/);
  ui.change('[data-quote-view]', 'windows'); await ui.settled();
  const labels = [...ui.root.querySelectorAll('[data-quote-sort]')].map(node => node.textContent);
  const titles = Object.fromEntries([...ui.root.querySelectorAll('[data-quote-sort]')].map(node => [node.textContent, node.title]));
  const today = labels.indexOf('今日涨跌幅'), previous = labels.indexOf('昨日涨跌幅'), three = labels.indexOf('3日涨跌幅');
  assert.ok(today >= 0 && previous > today && three > previous);
  assert.ok(labels.indexOf('今日最高') > today && labels.indexOf('今日最高') < previous);
  assert.equal(titles['今日最高'], '今日最高涨跌幅');
  assert.ok(labels.indexOf('今日最低') > labels.indexOf('今日最高'));
  assert.equal(titles['今日最低'], '今日最低涨跌幅');
  assert.ok(labels.indexOf('今日开盘') > labels.indexOf('今日最低') && labels.indexOf('今日开盘') < previous);
  assert.equal(titles['今日开盘'], '今日开盘涨跌幅');
  assert.ok(labels.includes('今日振幅') && labels.includes('昨日振幅'));
  assert.equal(ui.$('[data-quote-header-order]').hidden, false);
  assert.equal(ui.$('[data-quote-header-layout="group"]').textContent, '按日期');
  assert.equal(ui.$('[data-quote-header-layout="group"]').getAttribute('aria-pressed'), 'true');
});

test('window headers switch between date order, open-high-low-close groups and a remembered custom order', async t => {
  const ui = setup(t, { count: 1 });
  ui.activate(); await ui.settled();
  assert.equal(ui.$('[data-quote-header-order]').hidden, false);
  assert.equal(ui.$('[data-quote-header-layout="group"]').textContent, '按分组');
  ui.change('[data-quote-view]', 'windows'); await ui.settled();
  const labels = () => [...ui.root.querySelectorAll('[data-quote-sort]')].map(node => node.textContent);
  const at = name => labels().indexOf(name);
  ui.$('[data-quote-header-layout="field"]').click();
  assert.equal(ui.$('[data-quote-header-layout="field"]').textContent, '开高低收');
  assert.equal(ui.$('[data-quote-header-layout="field"]').getAttribute('aria-pressed'), 'true');
  assert.ok(at('今日开盘') < at('昨日开盘') && at('昨日开盘') < at('3日开盘') && at('37日开盘') < at('今日最高'));
  assert.ok(at('今日最高') < at('今日最低') && at('今日最低') < at('今日涨跌幅') && at('今日涨跌幅') < at('今日振幅'));
  assert.ok(at('37日最低') < at('今日涨跌幅') && at('37日涨跌幅') < at('今日振幅'));
  const move = new ui.window.KeyboardEvent('keydown', { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true });
  ui.$('[data-quote-sort="wprev:openPct"]').dispatchEvent(move);
  assert.equal(move.defaultPrevented, true);
  assert.equal(ui.$('[data-quote-header-layout="custom"]').getAttribute('aria-pressed'), 'true');
  assert.ok(at('昨日开盘') < at('今日开盘'));
  ui.$('[data-quote-header-layout="group"]').click();
  assert.ok(at('今日涨跌幅') < at('今日最高') && at('今日最高') < at('今日最低') && at('今日最低') < at('今日开盘') && at('今日开盘') < at('昨日涨跌幅'));
  ui.$('[data-quote-header-layout="custom"]').click();
  assert.ok(at('昨日开盘') < at('今日开盘'));
  const saved = ui.table.capture();
  assert.equal(saved.views.windows.headerLayout, 'custom');
  const restored = setup(t, { count: 1, saved });
  restored.activate(); await restored.settled();
  const restoredLabels = [...restored.root.querySelectorAll('[data-quote-sort]')].map(node => node.textContent);
  assert.ok(restoredLabels.indexOf('昨日开盘') < restoredLabels.indexOf('今日开盘'));
  assert.equal(restored.$('[data-quote-header-layout="custom"]').getAttribute('aria-pressed'), 'true');
  restored.$('[data-quote-reset-columns]').click();
  const resetLabels = [...restored.root.querySelectorAll('[data-quote-sort]')].map(node => node.textContent);
  assert.ok(resetLabels.indexOf('今日涨跌幅') < resetLabels.indexOf('今日开盘'));
  assert.equal(restored.$('[data-quote-header-layout="group"]').getAttribute('aria-pressed'), 'true');
  const legacy = setup(t, { count: 1, saved: { view: 'windows', views: { windows: { headerLayout: 'ohlc' } } } });
  legacy.activate(); await legacy.settled();
  const legacyLabels = [...legacy.root.querySelectorAll('[data-quote-sort]')].map(node => node.textContent);
  assert.ok(legacyLabels.indexOf('今日开盘') < legacyLabels.indexOf('今日最高'));
  assert.equal(legacy.$('[data-quote-header-layout="field"]').getAttribute('aria-pressed'), 'true');
});

test('basic, streak, indicator and all views rearrange headers by field and remember each choice', async t => {
  const ui = setup(t, { count: 1, saved: { metricIds: ['macd', 'kdj'] } });
  ui.activate(); await ui.settled();
  const labels = () => [...ui.root.querySelectorAll('[data-quote-sort]')].map(node => node.textContent);
  const at = name => labels().indexOf(name);
  ui.change('[data-quote-view]', 'basic'); await ui.settled();
  assert.equal(ui.$('[data-quote-header-layout="group"]').textContent, '默认');
  assert.ok(at('最新价') < at('涨跌幅') && at('涨跌幅') < at('今开'));
  ui.$('[data-quote-header-layout="field"]').click();
  assert.equal(ui.$('[data-quote-header-layout="field"]').textContent, '开高低收');
  assert.ok(at('今开') < at('最高') && at('最高') < at('最低') && at('最低') < at('最新价') && at('最新价') < at('涨跌幅'));
  ui.change('[data-quote-view]', 'streak'); await ui.settled();
  assert.equal(ui.$('[data-quote-header-layout="group"]').textContent, '按日期');
  assert.ok(at('连涨跌·方向') < at('连涨跌·天数') && at('连涨跌·天数') < at('昨日·方向'));
  ui.$('[data-quote-header-layout="field"]').click();
  assert.equal(ui.$('[data-quote-header-layout="field"]').textContent, '按字段');
  assert.ok(at('连涨跌·方向') + 1 === at('昨日·方向') && at('昨日·方向') < at('连涨跌·天数'));
  ui.change('[data-quote-view]', 'indicators'); await ui.settled();
  assert.equal(ui.$('[data-quote-header-layout="group"]').textContent, '按指标');
  const atKey = key => [...ui.root.querySelectorAll('[data-quote-sort]')].map(node => node.dataset.quoteSort).indexOf(key);
  assert.ok(atKey('i:macd:state') < atKey('i:macd:days') && atKey('i:macd:days') < atKey('i:kdj:state'));
  ui.$('[data-quote-header-layout="field"]').click();
  assert.ok(atKey('i:macd:state') < atKey('i:kdj:state') && atKey('i:kdj:state') < atKey('i:macd:days'));
  ui.change('[data-quote-view]', 'all'); await ui.settled();
  assert.equal(ui.$('[data-quote-header-layout="group"]').textContent, '按分组');
  assert.ok(at('今日涨跌幅') < at('今日开盘') && at('连涨跌·方向') < at('连涨跌·天数') && at('连涨跌·天数') < at('昨日·方向'));
  ui.$('[data-quote-header-layout="field"]').click();
  assert.equal(ui.$('[data-quote-header-layout="field"]').textContent, '按字段');
  assert.ok(at('今日开盘') < at('今日涨跌幅') && at('连涨跌·方向') + 1 === at('昨日·方向'));
  assert.ok(at('今开') < at('最高') && at('最低') < at('最新价'));
  const saved = ui.table.capture();
  assert.equal(saved.views.all.headerLayout, 'field');
  assert.equal(saved.views.basic.headerLayout, 'field');
  assert.equal(saved.views.streak.headerLayout, 'field');
  assert.equal(saved.views.indicators.headerLayout, 'field');
  const restored = setup(t, { count: 1, saved });
  restored.activate(); await restored.settled();
  const restoredAt = name => [...restored.root.querySelectorAll('[data-quote-sort]')].map(node => node.textContent).indexOf(name);
  assert.ok(restoredAt('今日开盘') < restoredAt('今日涨跌幅') && restoredAt('连涨跌·方向') < restoredAt('连涨跌·天数'));
  restored.change('[data-quote-view]', 'basic'); await restored.settled();
  const basicAt = name => [...restored.root.querySelectorAll('[data-quote-sort]')].map(node => node.textContent).indexOf(name);
  assert.ok(basicAt('今开') < basicAt('最高') && basicAt('最低') < basicAt('最新价'));
});
