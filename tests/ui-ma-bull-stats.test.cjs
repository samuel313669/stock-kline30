const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, jsonResponse, dates, stocks } = require('./ui-fixture.cjs');

function makeMaBullFixture(overrides = {}) {
  const groupsPayload = {
    groups: {
      board: [
        { id: 'board:sz-main', name: '深市主板', section: '上市板块', codes: ['000001', '000002'], count: 2, searchKeys: ['shenshizhuban', 'sszb'] }
      ],
      industry: [
        { id: 'industry:X0101', name: '银行', section: '行业', codes: ['000001'], count: 1, searchKeys: ['yinhang', 'yh'] }
      ],
      concept: [
        { id: 'concept:block_gn.dat:人工智能', name: '人工智能', section: '概念', codes: ['000001', '000002'], count: 2, searchKeys: ['rengongzhineng', 'rgzn'] },
        { id: 'concept:block_gn.dat:低空经济', name: '低空经济', section: '概念', codes: ['000002'], count: 1, searchKeys: ['dikongjingji', 'dkjj'] }
      ],
      style: []
    },
    watchlist: [],
    meta: { warnings: {} }
  };
  let jobCounter = 0;
  const jobs = new Map();

  const timelineFor = (mult = 1) => dates.map((date, idx) => ({
    date,
    scopeTotal: 2 * mult,
    eligible: 2 * mult,
    unavailable: 0,
    bullCount: idx % 2 === 0 ? 2 * mult : 1 * mult,
    bullRate: idx % 2 === 0 ? 100 : 50,
    pullbackEligible: 2 * mult,
    bullPullbackEligible: 2 * mult,
    pullbackCount: idx >= 7 ? 1 * mult : 0,
    pullbackRate: idx >= 7 ? 50 : 0,
    bullPullbackCount: idx >= 7 ? 1 * mult : 0,
    bullPullbackRate: idx >= 7 ? 50 : 0,
    activePullbackCount: idx >= 7 ? 1 * mult : 0,
    activePullbackRate: idx >= 7 ? 50 : 0
  }));

  const intercept = req => {
    if (req.route === '/api/groups') return jsonResponse(groupsPayload);
    if (req.route === '/api/ma-bull-stats/jobs') {
      const id = 'mbs-' + (++jobCounter);
      const params = {
        period: req.body.period || 'day',
        adjust: req.body.adjust || 'qfq',
        maType: req.body.maType || 'sma',
        maPeriods: req.body.maPeriods || [5, 10, 20, 60],
        pullbacks: req.body.pullbacks || [],
        pullbackLogic: req.body.pullbackLogic || 'any',
        pullbackRequireBull: req.body.pullbackRequireBull !== false,
        scopeType: req.body.scopeType || 'all',
        groupId: req.body.groupId || null
      };
      const isFullUniverse = params.scopeType === 'all' || !params.groupId;
      jobs.set(id, { id, params, isFullUniverse });
      return jsonResponse({ id, status: 'running', phase: '正在扫描', total: 2, processed: 0, isFullUniverse });
    }
    if (/^\/api\/ma-bull-stats\/jobs\/[^/]+$/.test(req.route)) {
      const id = req.route.split('/').pop();
      const job = jobs.get(id) || { id, isFullUniverse: true };
      return jsonResponse({
        id,
        version: id,
        status: 'complete',
        phase: '统计完成',
        total: 2,
        processed: 2,
        excluded: 0,
        isFullUniverse: job.isFullUniverse,
        startDate: dates[0],
        endDate: dates.at(-1),
        tradingPeriods: dates.length
      });
    }
    if (/^\/api\/ma-bull-stats\/jobs\/[^/]+\/cancel$/.test(req.route)) {
      return jsonResponse({ status: 'cancelled' });
    }
    if (req.route === '/api/ma-bull-stats/query') {
      if (overrides.onQuery) {
        const custom = overrides.onQuery(req);
        if (custom) return custom;
      }
      const job = jobs.get(req.body.version);
      const p = job.params;
      const date = req.body.date || dates.at(-1);
      const tl = timelineFor(1);
      const curIdx = Math.max(0, tl.findIndex(r => r.date === date));
      const cur = tl[curIdx];
      const cat = req.body.breakdownCategory || 'board';
      const rawList = groupsPayload.groups[cat] || [];
      const breakdown = rawList.map((g, i) => ({
        id: g.id,
        name: g.name,
        category: cat,
        section: g.section,
        totalMembers: g.codes.length,
        eligible: g.codes.length,
        bullCount: Math.max(1, g.codes.length - i),
        bullRate: Math.max(1, g.codes.length - i) / g.codes.length * 100,
        bullDelta: i === 0 ? 1 : -1,
        pullbackCount: i === 0 ? 1 : 0,
        pullbackRate: i === 0 ? 50 : 0,
        bullPullbackCount: i === 0 ? 1 : 0,
        bullPullbackRate: i === 0 ? 50 : 0,
        bullPullbackDelta: i === 0 ? 1 : 0,
        activePullbackCount: i === 0 ? 1 : 0,
        activePullbackRate: i === 0 ? 50 : 0
      }));
      const compareSeries = (req.body.compareGroupIds || []).map(cid => {
        const all = Object.values(groupsPayload.groups).flat();
        const grp = all.find(g => g.id === cid) || { id: cid, name: cid, category: 'concept', section: '概念', codes: ['000001'] };
        return { id: grp.id, name: grp.name, category: grp.category || 'concept', section: grp.section, totalMembers: grp.codes.length, timeline: timelineFor(1) };
      });
      const scopeLabel = req.body.groupId
        ? `${req.body.scopeType} · ${Object.values(groupsPayload.groups).flat().find(g => g.id === req.body.groupId)?.name || req.body.groupId}`
        : '全部';
      return jsonResponse({
        version: job.id,
        algorithmVersion: 1,
        meta: {
          params: p,
          periodLabel: p.period === 'week' ? '周线' : p.period === 'month' ? '月线' : '日线',
          adjustLabel: p.adjust === 'none' ? '不复权' : p.adjust === 'hfq' ? '后复权' : '前复权',
          maTypeLabel: p.maType === 'ema' ? 'EMA' : 'MA',
          pullbackEnabled: p.pullbacks.length > 0,
          isFullUniverse: job.isFullUniverse,
          startDate: dates[0],
          endDate: dates.at(-1),
          tradingPeriods: dates.length,
          scanned: 2,
          excluded: 0,
          errors: 0,
          groupWarnings: {},
          groupCounts: { board: 1, industry: 1, concept: 2, style: 0 }
        },
        scopeType: req.body.scopeType || 'all',
        groupId: req.body.groupId || null,
        scopeLabel,
        scopeTotal: 2,
        date: cur.date,
        defaultDate: dates.at(-1),
        snapshot: {
          ...cur,
          bullDelta: 1,
          bullRateDelta: 50,
          activePullbackDelta: 1,
          pullbackDelta: 1,
          bullPullbackDelta: 1,
          avgBullCount: 1.5,
          maxBullCount: 2,
          maxBullDate: dates[0],
          minBullCount: 1,
          minBullDate: dates[1],
          avgPullbackCount: 0.3,
          maxPullbackCount: 1,
          maxPullbackDate: dates.at(-1)
        },
        timeline: tl,
        compareSeries,
        breakdownCategory: cat,
        breakdown
      });
    }
    if (req.route === '/api/ma-bull-stats/stocks') {
      const bucket = req.body.bucket || 'bull';
      const rows = stocks
        .filter(s => !req.body.search || s.name.includes(req.body.search) || s.key.includes(req.body.search))
        .slice(0, bucket === 'bull_pullback' ? 1 : 2)
        .map(s => ({
          key: s.key,
          code: s.code,
          name: s.name,
          exchange: s.exchange,
          close: 12.34,
          changePct: 2.15,
          bull: true,
          pullback: s.key === '000001',
          bullPullback: s.key === '000001',
          bullSpreadPct: 4.5,
          pullbackGapPct: 0.42,
          matchedPullbacks: s.key === '000001' ? ['回踩MA10站上'] : [],
          maValues: { '5': 12.2, '10': 11.9, '20': 11.5, '60': 10.8 },
          reason: bucket === 'unavailable' ? '复权因子缺失（不回退不复权）' : ''
        }));
      return jsonResponse({
        version: req.body.version,
        date: req.body.date,
        scopeType: req.body.scopeType || 'all',
        groupId: req.body.groupId || null,
        scopeLabel: req.body.groupId ? '概念 · 人工智能' : '全部',
        bucket,
        counts: { bull: 2, bull_pullback: 1, pullback: 1, unavailable: 0 },
        maTypeLabel: 'MA',
        maPeriods: [5, 10, 20, 60],
        periodsNeeded: [5, 10, 20, 60],
        total: rows.length,
        page: 1,
        pageSize: 60,
        rows
      });
    }
    if (req.route === '/api/ma-bull-stats/export') {
      return new Response('\ufeff日期,多头均线数量\r\n2026-01-14,2', { headers: { 'Content-Type': 'text/csv' } });
    }
  };
  return intercept;
}

test('多头均线与回踩 tab supports arbitrary MA combinations, pullback rules, scope slicing, breakdown & timeline interaction', async t => {
  const ui = setup(t, makeMaBullFixture(), undefined, {}, { freshView: true });
  const { $, window, requests, downloads } = ui;
  const doc = window.document;

  await waitFor(() => doc.body.dataset.workspaceView === 'statistics');

  // Switch to the 4th tab: 多头均线与回踩
  const tab = $('[data-statistics-tab="ma-bull"]');
  assert.ok(tab);
  tab.click();
  assert.equal($('#ma-bull-statistics').hidden, false);
  assert.equal($('#market-statistics').hidden, true);
  assert.equal($('#indicator-statistics').hidden, true);

  // Wait for initial auto-scan + query + stocks to settle
  await waitFor(() => !$('[data-mbs-results]').hidden && doc.querySelectorAll('[data-mbs-kpis] .mbs-kpi-card').length === 4);
  assert.ok($('[data-mbs-chart] [data-mbs-line="bull"]'));
  assert.match($('[data-mbs-readout]').textContent, /多头均线/);

  // 1. Add custom arbitrary MA periods (8, 21, 55) & switch MA type to EMA
  const maInput = $('[data-mbs-ma-input]');
  maInput.value = '8, 21, 55';
  $('[data-mbs-ma-add]').click();
  const chips = [...doc.querySelectorAll('.mbs-ma-chip b')].map(n => n.textContent);
  assert.deepEqual(chips, ['MA5', 'MA8', 'MA10', 'MA20', 'MA21', 'MA55', 'MA60']);

  // Click preset 5/10/20
  $('[data-mbs-ma-preset="5,10,20"]').click();
  assert.deepEqual([...doc.querySelectorAll('.mbs-ma-chip b')].map(n => n.textContent), ['MA5', 'MA10', 'MA20']);

  // 2. Add a mixed pullback combination via preset & custom add button
  $('[data-mbs-pb-preset="combo-ma5-price20"]').click();
  assert.equal(doc.querySelectorAll('.mbs-pb-row').length, 2);
  $('[data-mbs-pb-add="price_to_ma"]').click();
  assert.equal(doc.querySelectorAll('.mbs-pb-row').length, 3);
  $('[data-mbs-pb-logic]').value = 'all';
  $('[data-mbs-pb-logic]').dispatchEvent(new window.Event('change', { bubbles: true }));

  // Re-run scan with custom MA + pullback combo
  $('[data-mbs-run]').click();
  await waitFor(() => requests.filter(r => r.route === '/api/ma-bull-stats/jobs').length === 2);
  const lastJobReq = requests.filter(r => r.route === '/api/ma-bull-stats/jobs').at(-1);
  assert.deepEqual(lastJobReq.body.maPeriods, [5, 10, 20]);
  assert.equal(lastJobReq.body.pullbacks.length, 3);
  assert.equal(lastJobReq.body.pullbackLogic, 'all');
  await waitFor(() => requests.filter(r => r.route === '/api/ma-bull-stats/query').length >= 2);

  // 3. Switch scope to 概念 -> instant slice without starting a 3rd scan job!
  const jobCountBefore = requests.filter(r => r.route === '/api/ma-bull-stats/jobs').length;
  $('[data-mbs-scope-btn="concept"]').click();
  assert.equal($('[data-mbs-group-picker]').hidden, false);
  await waitFor(() => $('[data-mbs-breakdown-body]').textContent.includes('人工智能'));
  assert.equal(requests.filter(r => r.route === '/api/ma-bull-stats/jobs').length, jobCountBefore);

  // Check multi-group comparison checkbox on 人工智能
  const cmpCheck = $('[data-mbs-cmp-toggle="concept:block_gn.dat:人工智能"]');
  assert.ok(cmpCheck);
  cmpCheck.checked = true;
  cmpCheck.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => !$('[data-mbs-compare-bar]').hidden && $('[data-mbs-chart] [data-mbs-compare-line]'));

  // Toggle count vs rate display mode
  $('[data-mbs-display-mode="rate"]').click();
  assert.equal($('[data-mbs-display-mode="rate"]').getAttribute('aria-pressed'), 'true');
  assert.match($('[data-mbs-chart]').innerHTML, /%/);

  // Step timeline date backwards via ◀ button
  const dateBefore = $('[data-mbs-selected-date]').value;
  $('[data-mbs-date-step="-1"]').click();
  await waitFor(() => $('[data-mbs-selected-date]').value !== dateBefore);

  // Focus specific concept timeline via 「看时间轴」 button
  $('[data-mbs-focus-group="concept:block_gn.dat:人工智能"]').click();
  await waitFor(() => $('[data-mbs-scope-badge]').textContent.includes('人工智能'));
  assert.equal($('[data-mbs-reset-scope]').hidden, false);

  // Drill into stocks bucket & export CSV
  $('[data-mbs-bucket="bull_pullback"]').click();
  await waitFor(() => $('[data-mbs-stocks-body]').textContent.includes('回踩MA10站上'));
  $('[data-mbs-export="timeline"]').click();
  await waitFor(() => downloads.some(d => d.includes('kline30-ma-bull-timeline')));

  // Send matched stocks to comparison & add to basket
  $('[data-mbs-add-basket]').click();
  assert.equal($('#workbench-basket-count').textContent, '1');
  assert.deepEqual(ui.errors, []);
});

test('多头均线与回踩 ignores stale query responses when user rapidly switches dates', async t => {
  let resolveSlow;
  let queryCount = 0;
  const base = makeMaBullFixture({
    onQuery(req) {
      queryCount++;
      if (queryCount === 2) {
        return new Promise(resolve => { resolveSlow = () => resolve(base({ ...req, _bypass: true })); });
      }
      return null;
    }
  });
  const ui = setup(t, req => {
    if (req._bypass) return base(req);
    return base(req);
  }, undefined, {}, { freshView: true });
  const { $, window } = ui;
  await waitFor(() => window.document.body.dataset.workspaceView === 'statistics');
  $('[data-statistics-tab="ma-bull"]').click();
  await waitFor(() => !$('[data-mbs-results]').hidden);

  // Trigger query #2 (slow, steps -1 to dates[8]) then immediately query #3 (fast, steps -1 again to dates[7])
  $('[data-mbs-date-step="-1"]').click();
  $('[data-mbs-selected-date]').value = dates[6];
  $('[data-mbs-selected-date]').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('[data-mbs-selected-date]').value === dates[6] && $('[data-mbs-readout]').textContent.includes(dates[6]));

  // Now resolve the stale slow query (#2) — UI must stay pinned to dates[6]
  if (resolveSlow) resolveSlow();
  await new Promise(r => setTimeout(r, 40));
  assert.equal($('[data-mbs-selected-date]').value, dates[6]);
  assert.match($('[data-mbs-readout]').textContent, new RegExp(dates[6]));
  assert.deepEqual(ui.errors, []);
});
