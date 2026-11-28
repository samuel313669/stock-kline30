const test = require('node:test');
const assert = require('node:assert/strict');
const {
  bankResonanceEmpty, bankResonanceGroups, jsonResponse, setup, waitFor, dates, indices, savedPreferences
} = require('./ui-fixture.cjs');

function generatedSummary(includeOil = false) {
  const groups = bankResonanceGroups();
  groups['bank-resonance'] = {
    ...groups['bank-resonance'], count: 1, codes: ['000002'],
    members: [{ key: '000002', name: '股票乙', code: '000002.SZ', commonDays: 240, denominator: 240,
      samePct: 82.5, oppositePct: 17.5, forcedBank: false, reason: null }]
  };
  groups['bank-remainder'] = {
    ...groups['bank-remainder'], count: 1, codes: ['000001'],
    members: [{ key: '000001', name: '股票甲', code: '000001.SZ', commonDays: 240, denominator: 240,
      samePct: 55, oppositePct: 45, forcedBank: false, reason: '同向与反向占比均未超过60%' }]
  };
  const oilGrouping = includeOil ? {
    status: 'ready', parentGroupId: 'bank-remainder',
    reference: { id: 'industry:X11', name: '石油 · 等权', memberTotal: 39 },
    groups: {
      'oil-resonance': { id: 'oil-resonance', name: '石油共振60+', count: 0, codes: [], members: [] },
      'oil-opposite': { id: 'oil-opposite', name: '石油反向60+', count: 1, codes: ['000001'],
        members: [{ ...groups['bank-remainder'].members[0], samePct: 26, oppositePct: 74, reason: null }] },
      'oil-remainder': { id: 'oil-remainder', name: '石油剩余', count: 0, codes: [], members: [] }
    }
  } : null;
  return {
    generated: true, status: 'ready', algorithmVersion: 1, version: 'bank-snapshot-1', refreshThresholdPct: 60,
    computedAt: '2026-11-24T19:10:00+08:00', asOf: dates.at(-1),
    window: { days: 240, start: '2025-11-25', baseline: '2025-11-24', end: dates.at(-1), thresholdPct: 60 },
    bankReference: { id: 'industry:X50', name: '银行 · 等权', memberTotal: 42, baselineClose: 1000 },
    groups, oilGrouping,
    indices: [
      ['resonance', '银行共振60+ · 等权', 1, true],
      ['opposite', '银行反向60+ · 等权', 0, false],
      ['remainder', '银行其余 · 等权', 1, true]
    ].map(([id, name, count, drawable]) => ({
      id: `index-custom-equal-bank-${id}`, key: `index-custom-equal-bank-${id}`, name,
      code: null, exchange: null, category: '自定义', synthetic: true, custom: true, generated: true,
      calculationMethod: 'equal', industryLevel: '自定义共振', memberTotal: count,
      hasDailyData: drawable, hasMinuteData: false, snapshotAt: '2026-11-24T19:10:00+08:00',
      snapshotAsOf: dates.at(-1), group: `bank-${id === 'resonance' ? 'resonance' : id}`
    })),
    diagnostics: { universe: 2, excludedSt: 0, excludedBj: 0, eligible240: 2, insufficient: 0,
      bankMembers: 42, nonBankResonant: 1, nonBankOpposite: 0, remainder: 1,
      factorDates: 241, factorBackfilled: 0, calendarSource: '上证指数日线' },
    job: null
  };
}

function customIndexRows(generated) {
  const summary = generated ? generatedSummary() : bankResonanceEmpty();
  return summary.indices.map(row => ({ ...row, generated }));
}

function bankFixture(state) {
  return req => {
    if (req.route === '/api/bank-resonance') return jsonResponse(state.generated ? generatedSummary(state.oil) : bankResonanceEmpty());
    if (req.route === '/api/board-indices') {
      return jsonResponse({ indices: [...indices, ...customIndexRows(state.generated)],
        meta: { industryBaselineDate: `${dates.at(-1).slice(0, 4)}-01-05`, industryCalendar: dates,
          industryCalendarSource: '上证指数日线' } });
    }
    if (req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'bank-resonance') {
      state.started += 1;
      return jsonResponse({ id: 'bank-job', status: 'running', phase: '计算个股与银行共振',
        processed: 1, total: 2 });
    }
    if (req.route === '/api/indicator-stats/jobs/bank-job') {
      state.polls += 1;
      if (state.polls === 1) {
        return jsonResponse({ id: 'bank-job', status: 'running', phase: '合成银行共振60+', processed: 2, total: 2 });
      }
      state.generated = true;
      return jsonResponse({ id: 'bank-job', status: 'complete', phase: '银行共振刷新完成',
        processed: 2, total: 2, version: 'bank-snapshot-1' });
    }
    if (req.route === '/api/industry-indices/index-custom-equal-bank-resonance' ||
        req.route === '/api/industry-indices/index-custom-equal-bank-remainder') {
      const key = req.route.split('/')[3];
      return jsonResponse({
        id: key, key, name: key.includes('resonance') ? '银行共振60+ · 等权' : '银行其余 · 等权',
        code: null, category: '自定义', synthetic: true,
        bars: dates.map((date, i) => [date, '15:00', 1000 + i, 1002 + i, 998 + i, 1001 + i, 100, 1000]),
        coverage: dates.map(date => ({ date, eligible: 1, missing: 0, total: 1, reasons: {} })),
        meta: { period: 'day', source: '银行共振快照 · 成分股前复权归一化价格合成',
          synthetic: true, custom: true, instrumentType: 'custom-index', adjustmentKey: 'none',
          adjustment: '成分股前复权归一化价格', volumeUnit: '股', amountUnit: '元',
          calculationMethod: 'equal', memberTotal: 1, industryLevel: '自定义共振',
          baselineDate: '2025-11-24', snapshotAsOf: dates.at(-1),
          notice: '历史使用本次银行共振快照成员；缺失行情或复权因子不补值。' }
      });
    }
  };
}

test('resonance groups stay independent from favorites and refresh manually', async t => {
  const state = { generated: false, started: 0, polls: 0 };
  const favorite = {
    version: 2, active: 0, initialized: true,
    groups: Array.from({ length: 9 }, (_, i) => i ? { name: `自选${i + 1}`, codes: [] } : { name: '原自选', codes: ['000001'] })
  };
  const ui = setup(t, bankFixture(state), null, {
    'kline30.favorites.v1': '["000001"]',
    'kline30.favorite-groups.v2': JSON.stringify(favorite)
  });
  const { window, $ } = ui;
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  const beforeRefresh = ui.requests.length;
  $('#stock-resonance-tab').click();
  await waitFor(() => $('#stock-resonance-panel').hidden === false && state.generated === false
    && $('#resonance-status').textContent.includes('尚未生成') && $('#resonance-note').textContent.includes('60%'));
  assert.equal($('#stock-resonance-panel').hidden, false);
  assert.equal($('#stock-other-panel').hidden, true);
  assert.equal($('#favorite-group').selectedOptions[0].textContent.includes('原自选'), true);
  assert.deepEqual([...$('#resonance-group').options].map(option => option.textContent),
    ['银行共振60+', '银行反向60+', '银行其余']);
  assert.equal($('#resonance-count').textContent, '—');
  assert.equal(ui.requests.slice(beforeRefresh).some(req => req.route === '/api/indicator-stats/jobs'), false);
  $('#refresh-bank-resonance').click();
  await waitFor(() => state.started === 1 && state.polls >= 2 && $('#resonance-status').textContent.includes('快照'));
  assert.equal($('#resonance-count').textContent, '1');
  assert.equal($('#stock-list .stock-nav').dataset.key, '000002');
  assert.match($('#resonance-progress').textContent, /银行共振|完成/);
  assert.equal(JSON.parse(window.localStorage.getItem('kline30.favorite-groups.v2')).groups[0].name, '原自选');
  $('#resonance-group').value = 'bank-remainder';
  $('#resonance-group').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('#resonance-count').textContent === '1' && $('#stock-list .stock-nav')?.dataset.key === '000001');
  const restored = setup(t, bankFixture(state), null, savedPreferences(ui));
  await waitFor(() => restored.$('#app').getAttribute('aria-busy') === 'false' && restored.$('#resonance-status').textContent.includes('快照'));
  assert.equal(restored.$('#stock-resonance-tab').getAttribute('aria-selected'), 'true');
  assert.equal(restored.$('#resonance-group').value, 'bank-remainder');
  assert.equal(restored.$('#stock-list .stock-nav').dataset.key, '000001');
  assert.deepEqual(ui.errors, []);
});

test('oil groups appear under bank remainder and preserve the selected subgroup', async t => {
  const state = { generated: true, oil: true, started: 0, polls: 0 };
  const ui = setup(t, bankFixture(state));
  const { window, $ } = ui;
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('#stock-resonance-tab').click();
  await waitFor(() => $('#resonance-group optgroup'));
  const select = $('#resonance-group');
  assert.equal($('#resonance-group optgroup').label, '银行其余 · 石油分组');
  assert.deepEqual([...select.options].slice(-3).map(option => option.textContent),
    ['石油共振60+（0）', '石油反向60+（1）', '石油剩余（0）']);
  select.value = 'oil-opposite';
  select.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('#stock-list .stock-nav')?.dataset.key === '000001');
  assert.match($('#stock-list .nav-change').textContent, /74\.00%/);
  assert.match($('#resonance-note').textContent, /石油基准.*范围：银行其余/);
  assert.equal(state.started, 0);
  const restored = setup(t, bankFixture(state), null, savedPreferences(ui));
  await waitFor(() => restored.$('#resonance-group').value === 'oil-opposite');
  assert.equal(restored.$('#stock-list .stock-nav').dataset.key, '000001');
  assert.deepEqual(ui.errors, []);
});

test('empty opposite group and custom index catalog remain usable', async t => {
  const state = { generated: true, started: 0, polls: 0 };
  const ui = setup(t, bankFixture(state), null, { 'kline30.favorites.v1': '["000001"]' });
  const { window, $ } = ui;
  await waitFor(() => $('.chart-svg') && $('#app').getAttribute('aria-busy') === 'false');
  $('#stock-resonance-tab').click();
  await waitFor(() => $('#resonance-status').textContent.includes('快照'));
  $('#resonance-group').value = 'bank-opposite';
  $('#resonance-group').dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => $('#resonance-count').textContent === '0');
  assert.match($('#resonance-status').textContent, /银行反向60\+ 当前无成分股/);
  assert.equal($('#stock-list .stock-nav'), null);
  assert.match($('#resonance-note').textContent, /严格大于60%/);
  $('[data-category="customIndices"]').click();
  await waitFor(() => !$('#stock-other-panel').hidden && $('[data-category="customIndices"]').getAttribute('aria-pressed') === 'true');
  await waitFor(() => $('#stock-list').querySelectorAll('.stock-nav').length === 3);
  assert.deepEqual([...$('#stock-list').querySelectorAll('.stock-nav')].map(button => button.dataset.key), [
    'index-custom-equal-bank-resonance', 'index-custom-equal-bank-opposite', 'index-custom-equal-bank-remainder'
  ]);
  assert.equal($('#comparison-add-type option[value="customIndices"]').textContent, '自定义指数');
  $('#toggle-global-search').click();
  $('#global-stock-search-input').value = '银行共振60';
  $('#global-stock-search-input').dispatchEvent(new window.Event('input', { bubbles: true }));
  await waitFor(() => window.document.querySelector('.global-stock-result')?.dataset.key === 'index-custom-equal-bank-resonance');
  $('#global-search-close').click();
  $('#manage-favorites').click();
  await waitFor(() => $('#favorite-manager-dialog').open);
  const addType = window.document.querySelector('[data-favorite-add-type]');
  addType.value = 'customIndices'; addType.dispatchEvent(new window.Event('change', { bubbles: true }));
  await waitFor(() => [...window.document.querySelectorAll('[data-favorite-index-list] [data-favorite-add-key]')]
    .some(button => button.dataset.favoriteAddKey === 'index-custom-equal-bank-resonance'));
  window.document.querySelector('[data-favorite-add-key="index-custom-equal-bank-resonance"]').click();
  await waitFor(() => JSON.parse(window.localStorage.getItem('kline30.favorite-groups.v2')).groups[0].codes
    .includes('index-custom-equal-bank-resonance'));
  $('#favorite-manager-dialog').querySelector('[data-favorite-close]').click();
  $('.stock-nav[data-key="index-custom-equal-bank-resonance"]').click();
  await waitFor(() => {
    const view = $('.stock-view');
    return view?.stockData?.key === 'index-custom-equal-bank-resonance'
      && view.stockData.bars.length === dates.length;
  });
  assert.match($('.stock-view').querySelector('.stock-name h2').textContent, /银行共振60\+/);
  assert.deepEqual(ui.errors, []);
});
