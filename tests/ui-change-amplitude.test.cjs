const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, allTimeframesFixture, savedPreferences } = require('./ui-fixture.cjs');

function fixture(req) {
  const response = allTimeframesFixture(req);
  if (!response) return;
  return response.json().then(data => {
    const scale = ({ none: 1, qfq: .5, hfq: 2 })[new URL(req.url, 'http://localhost').searchParams.get('adjust') || 'qfq'];
    const prices = [[105, 120, 100, 110], [100, 110, 88, 99], [99, 99, 99, 99], [110, 125, 95, 120]];
    data.bars = data.bars.map((row, i) => [row[0], row[1], ...prices[i % 4].map(price => price * scale), 100]);
    data.previousCloses = Object.fromEntries(data.bars.map(row => [row[0], { date: row[0], close: 100 * scale }]));
    data.periodStarts = Object.fromEntries(data.bars.map(row => [row[0], row[0]]));
    return new Response(JSON.stringify(data));
  });
}
const ready = $ => $('#app').getAttribute('aria-busy') === 'false' && $('[data-bar-index]');
const choose = async $ => {
  $('[data-chart-sub="changeAmplitude"]').click();
  await waitFor(() => $('[data-sub-indicator]')?.dataset.subIndicator === 'changeAmplitude');
};
const rendered = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const threshold = async (ui, key, value) => {
  const input = ui.$(`[data-change-amplitude-threshold="${key}"]`);
  input.value = String(value); input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  await rendered(ui);
};
const cursor = (ui, index, type = 'mousemove') => ui.$(`[data-bar-index="${index}"]`).dispatchEvent(new ui.window.MouseEvent(type, { bubbles: true }));

test('combined indicator renders synchronized controls, directional columns, flat lines and raw cursor values after filtering', async t => {
  const ui = setup(t, fixture, null), { $, window } = ui;
  await waitFor(() => ready($));
  const reads = ui.requests.length;
  await choose($);
  assert.equal($('[data-sub-indicator]').dataset.subIndicator, 'changeAmplitude');
  assert.equal($('.sub-indicator-select').value, 'changeAmplitude');
  assert.equal($('.sub-indicator-button[data-sub-mode="changeAmplitude"]').getAttribute('aria-pressed'), 'true');
  assert.equal($('.change-amplitude-filter').hidden, false);
  assert.equal($('[data-sub-histogram-index="0"]').getAttribute('fill'), 'var(--up)');
  assert.equal($('[data-sub-histogram-index="1"]').getAttribute('fill'), 'var(--down)');
  assert.equal($('[data-sub-histogram-index="2"]').tagName, 'line');
  assert.equal($('[data-sub-amplitude-index="0"]').getAttribute('fill'), '#ffd000');
  cursor(ui, 0, 'click');
  await threshold(ui, 'change', 11);
  assert.equal($('[data-sub-histogram-index="0"]'), null);
  assert.ok($('[data-sub-amplitude-index="0"]'));
  assert.match($('[data-sub-reading="change"]').textContent, /涨跌幅 \+10\.00%（已过滤）/);
  assert.match($('[data-sub-reading="amplitude"]').textContent, /振幅 20\.00%/);
  assert.doesNotMatch($('[data-sub-reading="amplitude"]').textContent, /\+/);
  await threshold(ui, 'amplitude', 21);
  assert.equal($('[data-sub-amplitude-index="0"]'), null);
  assert.match($('[data-sub-reading="amplitude"]').textContent, /振幅 20\.00%（已过滤）/);
  assert.match($('.sub-information-groups').textContent, /振幅.*20\.00%（已过滤）/);
  const path = $('[data-sub-series="amplitude"]').getAttribute('d');
  assert.match(path, /^M/); assert.doesNotMatch(path, /L/, 'isolated hits must not be connected across filtered bars');
  assert.ok($('[data-sub-amplitude-index="3"]'), 'isolated amplitude hits remain visible as points');
  $('.chart-scroll').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  assert.match($('[data-sub-reading="change"]').textContent, /-10\.00%（已过滤）/);
  $('.candle-color-button[data-color-mode="todayOpen"]').click();
  $('.change-amplitude-clear').click(); await rendered(ui);
  assert.equal($('[data-sub-histogram-index="1"]').getAttribute('fill'), 'var(--down)');
  assert.equal($('[data-sub-histogram-index="2"]').tagName, 'line');
  assert.equal(ui.requests.length, reads);
  assert.doesNotMatch($('.chart-svg').innerHTML, /NaN|Infinity/);
  $('[data-chart-sub="volume"]').click();
  assert.equal($('.change-amplitude-filter').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('invalid thresholds preserve the last applied values, clear resets both, and settings survive reload and schemes', async t => {
  const ui = setup(t, fixture, null), { $, window } = ui;
  await waitFor(() => ready($)); await choose($);
  await threshold(ui, 'change', 10); await threshold(ui, 'amplitude', 20);
  assert.ok($('[data-sub-histogram-index="0"]'), 'equality passes the filter');
  assert.ok($('[data-sub-amplitude-index="0"]'));
  for (const value of [-1, '', 'invalid']) {
    await threshold(ui, 'change', value);
    assert.match($('.change-amplitude-status').textContent, /非负有限数/);
    assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).changeAmplitudeFilter, { change: 10, amplitude: 20 });
    assert.ok($('[data-sub-histogram-index="0"]'));
  }
  await threshold(ui, 'change', 10);
  $('.scheme-name').value = '涨跌振幅过滤'; $('.scheme-save').click();
  const reopened = setup(t, fixture, null, savedPreferences(ui));
  await waitFor(() => reopened.$('[data-sub-amplitude-index]'));
  assert.equal(reopened.$('.sub-indicator-select').value, 'changeAmplitude');
  assert.equal(reopened.$('[data-change-amplitude-threshold="change"]').value, '10');
  assert.equal(reopened.$('[data-change-amplitude-threshold="amplitude"]').value, '20');
  $('.change-amplitude-clear').click(); await rendered(ui);
  assert.equal($('[data-change-amplitude-threshold="change"]').value, '0');
  assert.equal($('[data-change-amplitude-threshold="amplitude"]').value, '0');
  $('[data-chart-sub="volume"]').click(); $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复'));
  assert.equal($('.sub-indicator-select').value, 'changeAmplitude');
  assert.equal($('[data-change-amplitude-threshold="change"]').value, '10');
  assert.equal($('[data-change-amplitude-threshold="amplitude"]').value, '20');
  $('.sub-parameter-edit').click();
  await waitFor(() => window.document.activeElement === $('[data-change-amplitude-threshold="change"]'));
  $('.main-indicator-button[data-main-mode="sma"]').click();
  await waitFor(() => $('.indicator-periods'));
  $('.indicator-periods').value = '3,6';
  $('.indicator-periods').dispatchEvent(new window.Event('input', { bubbles: true }));
  $('.change-amplitude-clear').click(); await rendered(ui);
  assert.equal($('.indicator-periods').value, '3,6', 'clearing display filters must preserve unapplied overlay parameters');
  assert.deepEqual(ui.errors, []); assert.deepEqual(reopened.errors, []);
});

test('all eight periods and three adjustments keep period returns, filter settings and offscreen baselines', async t => {
  const ui = setup(t, fixture, null), { $, window } = ui;
  await waitFor(() => ready($)); await choose($);
  await threshold(ui, 'change', 1); await threshold(ui, 'amplitude', 1);
  for (const adjustment of ['none', 'qfq', 'hfq']) {
    $('#adjustment').value = adjustment; $('#adjustment').dispatchEvent(new window.Event('change'));
    await waitFor(() => ready($));
    for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month']) {
      $(`.chart-period-button[data-period="${period}"]`).click();
      await waitFor(() => ready($) && $('.chart-period-button[aria-pressed="true"]').dataset.period === period);
      cursor(ui, 0);
      assert.match($('[data-sub-reading="change"]').textContent, /\+10\.00%/, `${period}/${adjustment}`);
      assert.match($('[data-sub-reading="amplitude"]').textContent, /20\.00%/);
      assert.equal($('[data-change-amplitude-threshold="change"]').value, '1');
      assert.equal($('[data-change-amplitude-threshold="amplitude"]').value, '1');
      assert.doesNotMatch($('.chart-svg').innerHTML, /NaN|Infinity/);
    }
  }
  $('.chart-period-button[data-period="30"]').click(); await waitFor(() => ready($) && $('[data-time="10:30"]'));
  const before = $('[data-sub-change-value][data-sub-histogram-index="1"]').getAttribute('data-sub-change-value');
  $('.slot-toggle').click(); await rendered(ui);
  assert.equal($('[data-sub-change-value][data-sub-histogram-index="1"]').getAttribute('data-sub-change-value'), before);
  $('.range-preset[data-days="1"]').click(); await rendered(ui);
  $('.first-window').click(); await rendered(ui);
  assert.equal($('[data-sub-change-value][data-sub-histogram-index="1"]').getAttribute('data-sub-change-value'), before);
  assert.deepEqual(ui.errors, []);
});

test('fully filtered windows and missing baselines show distinct messages and raw readings remain available', async t => {
  const ui = setup(t, fixture, null), { $ } = ui;
  await waitFor(() => ready($)); await choose($);
  await threshold(ui, 'change', 1000); await threshold(ui, 'amplitude', 1000);
  assert.match($('[data-sub-empty="changeAmplitude"]').textContent, /均未达到阈值/);
  cursor(ui, 0);
  assert.match($('[data-sub-reading="change"]').textContent, /10\.00%（已过滤）/);
  const missing = setup(t, req => {
    const response = fixture(req);
    return response?.then(response => response.json()).then(data => new Response(JSON.stringify({ ...data, previousCloses: {} })));
  }, null);
  await waitFor(() => ready(missing.$));
  missing.$('.chart-period-button[data-period="day"]').click();
  await waitFor(() => ready(missing.$) && missing.$('.chart-period-button[aria-pressed="true"]').dataset.period === 'day');
  await choose(missing.$);
  assert.match(missing.$('[data-sub-empty="changeAmplitude"]').textContent, /前收或行情缺失/);
  cursor(missing, 0);
  assert.match(missing.$('[data-sub-reading="amplitude"]').textContent, /—（前收或行情缺失）/);
  assert.doesNotMatch(missing.$('.chart-svg').innerHTML, /NaN|Infinity/);
  assert.deepEqual(ui.errors, []); assert.deepEqual(missing.errors, []);
});

const topMode = async (ui, mode) => {
  const select = ui.$('.change-amplitude-top-mode');
  select.value = mode; select.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await rendered(ui);
};
const topPercent = async (ui, value) => {
  const input = ui.$('.change-amplitude-top-percent');
  input.value = String(value); input.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  await rendered(ui);
};
const columns = ui => [...ui.window.document.querySelectorAll('[data-sub-change-value]')].map(node => Number(node.dataset.subHistogramIndex));

test('top direction filters keep ties, independent amplitude and raw pinned readings while reusing calculations', async t => {
  const ui = setup(t, fixture, null), { $, window } = ui;
  await waitFor(() => ready($)); await choose($);
  const amplitudeValues = () => [...window.document.querySelectorAll('[data-sub-amplitude-value]')]
    .sort((a, b) => Number(a.dataset.subAmplitudeIndex) - Number(b.dataset.subAmplitudeIndex))
    .map(node => Number(node.dataset.subAmplitudeValue));
  const amplitude = amplitudeValues(), reads = ui.requests.length;
  const calculate = window.KlineIndicators.calculate;
  let calculations = 0;
  window.KlineIndicators.calculate = (...args) => { calculations++; return calculate(...args); };
  cursor(ui, 0, 'click');
  await topMode(ui, 'both');
  assert.equal($('[data-sub-histogram-index="0"]'), null);
  assert.equal($('[data-sub-histogram-index="2"]'), null, 'flat bars are excluded when top is enabled');
  assert.ok($('[data-sub-histogram-index="3"]'));
  assert.ok($('[data-sub-histogram-index="1"]'));
  assert.match($('[data-sub-top-summary]').textContent, /上涨Top 10%：显示 20 \/ 30 根 · 边界 \+21\.21%/);
  assert.match($('[data-sub-top-summary]').textContent, /下跌Top 10%：显示 20 \/ 30 根 · 边界 -10\.00%/);
  assert.match($('[data-sub-reading="change"]').textContent, /\+10\.00%（已过滤）/);
  assert.match($('.sub-information-groups').textContent, /\+10\.00%（已过滤）/);
  assert.deepEqual(amplitudeValues(), amplitude);
  await topMode(ui, 'up');
  assert.ok(columns(ui).length && columns(ui).every(index => Number($(`[data-sub-histogram-index="${index}"]`).dataset.subChangeValue) > 0));
  assert.doesNotMatch($('[data-sub-top-summary]').textContent, /下跌Top/);
  await topMode(ui, 'down');
  assert.ok(columns(ui).every(index => Number($(`[data-sub-histogram-index="${index}"]`).dataset.subChangeValue) < 0));
  await topMode(ui, 'both');
  window.document.querySelectorAll('.slot-toggle')[7].click(); await rendered(ui);
  assert.equal($('[data-sub-histogram-index="7"]'), null, 'hidden slots cannot survive top selection');
  assert.match($('[data-sub-top-summary]').textContent, /上涨Top 10%：显示 10 \/ 20 根/);
  window.document.querySelectorAll('.slot-toggle')[7].click(); await rendered(ui);
  assert.match($('[data-sub-top-summary]').textContent, /上涨Top 10%：显示 20 \/ 30 根/);
  assert.equal(calculations, 0, 'top settings and visible slots reuse cached raw indicators');
  await threshold(ui, 'change', 30);
  assert.equal(columns(ui).length, 0);
  assert.match($('[data-sub-top-empty]').textContent, /无符合Top筛选/);
  assert.match($('[data-sub-top-summary]').textContent, /显示 0 \/ 30 根/);
  assert.deepEqual(amplitudeValues(), amplitude);
  await threshold(ui, 'change', 0);
  await topPercent(ui, 100);
  assert.ok($('[data-sub-histogram-index="0"]'));
  assert.equal($('[data-sub-histogram-index="2"]'), null);
  await topMode(ui, 'off');
  assert.equal($('[data-sub-histogram-index="2"]').tagName, 'line');
  assert.equal($('[data-sub-top-summary]'), null);
  assert.equal($('.change-amplitude-top-percent').value, '100');
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(ui.errors, []);
});

function windowTopFixture(req) {
  const response = allTimeframesFixture(req);
  if (!response) return;
  return response.json().then(data => {
    const returns = [10, -10, 9, -9, 8, -8, 7, -7, 6, -6];
    data.bars = data.bars.map((row, i) => [row[0], row[1], 100, 120, 80, 100 + returns[i % 10], 100]);
    data.previousCloses = Object.fromEntries(data.bars.map(row => [row[0], { date: row[0], close: 100 }]));
    data.periodStarts = Object.fromEntries(data.bars.map(row => [row[0], row[0]]));
    return new Response(JSON.stringify(data));
  });
}

test('top follows zoom and panning without cumulative filtering and persists while stocks and periods change', async t => {
  const ui = setup(t, windowTopFixture, null), { $, window } = ui;
  await waitFor(() => ready($));
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => ready($) && $('.chart-period-button[aria-pressed="true"]').dataset.period === 'day');
  await choose($); await topMode(ui, 'both'); await topPercent(ui, 20);
  assert.deepEqual(columns(ui), [0, 1]);
  $('.range-preset[data-days="5"]').click(); await rendered(ui);
  $('.latest-window').click(); await rendered(ui);
  assert.deepEqual(columns(ui), [5, 6]);
  assert.match($('[data-sub-top-summary]').textContent, /上涨Top 20%：显示 1 \/ 2 根 · 边界 \+7\.00%/);
  $('.first-window').click(); await rendered(ui);
  assert.deepEqual(columns(ui), [0, 1]);
  $('.range-preset[data-days="1"]').click(); await rendered(ui);
  $('.latest-window').click(); await rendered(ui);
  assert.deepEqual(columns(ui), [9], 'one sample still survives a fractional top selection');
  $('.range-preset[data-days="960"]').click(); await rendered(ui);
  assert.deepEqual(columns(ui), [0, 1]);
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month']) {
    $(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => ready($) && $('.chart-period-button[aria-pressed="true"]').dataset.period === period);
    assert.equal($('.change-amplitude-top-mode').value, 'both');
    assert.equal($('.change-amplitude-top-percent').value, '20');
    await waitFor(() => $('[data-sub-top-summary]'), `Top summary did not settle at ${period}`);
    assert.doesNotMatch($('.chart-svg').innerHTML, /NaN|Infinity/);
  }
  $('.stock-nav[data-key="000002"]').click();
  await waitFor(() => ready($) && $('.stock-name h2').textContent === '股票乙');
  assert.equal($('.change-amplitude-top-mode').value, 'both');
  assert.equal($('.change-amplitude-top-percent').value, '20');
  assert.ok($('[data-sub-top-summary]'));
  assert.deepEqual(ui.errors, []);
});

test('invalid top inputs retain effective settings, reload and schemes restore them, and clear restores defaults and drafts', async t => {
  const ui = setup(t, fixture, null), { $, window } = ui;
  await waitFor(() => ready($)); await choose($);
  await topMode(ui, 'up'); await topPercent(ui, .5);
  const before = columns(ui);
  for (const value of [0, -1, 101, '', 'invalid', 'Infinity']) {
    await topPercent(ui, value);
    assert.match($('.change-amplitude-status').textContent, /大于0且不超过100/);
    assert.deepEqual(JSON.parse(window.localStorage.getItem('kline30.chart-indicators.v3')).changeAmplitudeTop, { mode: 'up', percent: .5 });
    assert.deepEqual(columns(ui), before);
  }
  await topPercent(ui, .5);
  $('.scheme-name').value = 'Top上涨'; $('.scheme-save').click();
  const reopened = setup(t, fixture, null, savedPreferences(ui));
  await waitFor(() => reopened.$('[data-sub-top-summary]'));
  assert.equal(reopened.$('.change-amplitude-top-mode').value, 'up');
  assert.equal(reopened.$('.change-amplitude-top-percent').value, '0.5');
  assert.match(reopened.$('[data-sub-top-statistics]').textContent, /上涨 20 根（100\.00%） · 下跌 0 根（0\.00%） · 合计 20 根/);
  assert.deepEqual(columns(reopened), before);
  await topMode(ui, 'off');
  assert.equal($('.change-amplitude-top-percent').value, '0.5');
  $('.scheme-restore').click();
  await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复') && $('[data-sub-top-summary]'));
  assert.equal($('.change-amplitude-top-mode').value, 'up');
  assert.equal($('.change-amplitude-top-percent').value, '0.5');
  $('.main-indicator-button[data-main-mode="sma"]').click(); await rendered(ui);
  $('.indicator-periods').value = '3,6'; $('.indicator-periods').dispatchEvent(new window.Event('input', { bubbles: true }));
  await threshold(ui, 'change', 15); await threshold(ui, 'amplitude', 21);
  $('.change-amplitude-clear').click(); await rendered(ui);
  assert.equal($('.change-amplitude-top-mode').value, 'off');
  assert.equal($('.change-amplitude-top-percent').value, '10');
  assert.equal($('[data-change-amplitude-threshold="change"]').value, '0');
  assert.equal($('[data-change-amplitude-threshold="amplitude"]').value, '0');
  assert.equal($('.indicator-periods').value, '3,6');
  assert.equal($('[data-sub-top-summary]'), null);
  assert.equal($('[data-sub-histogram-index="2"]').tagName, 'line');
  assert.deepEqual(ui.errors, []); assert.deepEqual(reopened.errors, []);
});

test('window statistics use raw period returns, follow the window and slots and remain stable under filters or cursor moves', async t => {
  const ui = setup(t, windowTopFixture, null), { $, window } = ui;
  await waitFor(() => ready($));
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => ready($) && $('.chart-period-button[aria-pressed="true"]').dataset.period === 'day');
  await choose($);
  const summary = () => $('[data-sub-window-summary]').textContent;
  const stats = key => $(`[data-sub-window-summary] [data-sub-direction-statistics="${key}"]`);
  assert.match(summary(), /上涨 5 根（50\.00%） · 下跌 5 根（50\.00%） · 平盘 0 根（0\.00%）/);
  assert.match(summary(), /有效 10 \/ 10 根 · 缺失 0 根/);
  assert.equal(stats('up').textContent, '上涨统计：次数 5 · 最大涨幅 +10.00% · 最小涨幅 +6.00% · 平均涨幅 +8.00% · 中位涨幅 +8.00%');
  assert.equal(stats('down').textContent, '下跌统计：次数 5 · 最大跌幅 -10.00% · 最小跌幅 -6.00% · 平均跌幅 -8.00% · 中位跌幅 -8.00%');
  const original = summary();
  await topMode(ui, 'both'); await topPercent(ui, 20);
  await threshold(ui, 'change', 1000);
  assert.equal(summary(), original);
  cursor(ui, 0, 'click');
  assert.equal(summary(), original, 'cursor readings cannot replace the window statistics');
  $('.range-preset[data-days="5"]').click(); await rendered(ui);
  $('.latest-window').click(); await rendered(ui);
  assert.match(summary(), /上涨 2 根（40\.00%） · 下跌 3 根（60\.00%）/);
  assert.match(summary(), /有效 5 \/ 5 根 · 缺失 0 根/);
  assert.match(stats('up').textContent, /次数 2 · 最大涨幅 \+7\.00% · 最小涨幅 \+6\.00% · 平均涨幅 \+6\.50% · 中位涨幅 \+6\.50%/);
  assert.match(stats('down').textContent, /次数 3 · 最大跌幅 -8\.00% · 最小跌幅 -6\.00% · 平均跌幅 -7\.00% · 中位跌幅 -7\.00%/);
  $('.first-window').click(); await rendered(ui);
  assert.match(summary(), /上涨 3 根（60\.00%） · 下跌 2 根（40\.00%）/);
  assert.match(stats('up').textContent, /平均涨幅 \+9\.00% · 中位涨幅 \+9\.00%/);
  assert.match(stats('down').textContent, /平均跌幅 -9\.50% · 中位跌幅 -9\.50%/);
  $('.range-preset[data-days="960"]').click(); await rendered(ui);
  assert.equal(summary(), original);
  $('.slot-toggle').click(); await rendered(ui);
  assert.match(summary(), /有效 0 \/ 0 根 · 缺失 0 根/);
  assert.match(stats('up').textContent, /次数 0 · 最大涨幅 — · 最小涨幅 — · 平均涨幅 — · 中位涨幅 —/);
  assert.match(stats('down').textContent, /次数 0 · 最大跌幅 — · 最小跌幅 — · 平均跌幅 — · 中位跌幅 —/);
  assert.doesNotMatch(summary(), /NaN|Infinity/);
  $('.slot-toggle').click(); await rendered(ui);
  assert.equal(summary(), original);
  $('[data-chart-sub="volume"]').click(); await rendered(ui);
  assert.equal($('[data-sub-window-summary]'), null);
  assert.deepEqual(ui.errors, []);
});

test('Top statistics show actual filtered direction counts and shares including ties, threshold intersections and window changes', async t => {
  const ui = setup(t, req => {
    const response = allTimeframesFixture(req);
    return response?.json().then(data => {
      const returns = [10, 10, 5, -9, -4, 0, 5, -3, 2, -1];
      data.bars = data.bars.map((row, i) => [row[0], row[1], 100, 120, 80, 100 + returns[i % 10], 100]);
      data.previousCloses = Object.fromEntries(data.bars.map(row => [row[0], { date: row[0], close: 100 }]));
      return new Response(JSON.stringify(data));
    });
  }, null), { $, window } = ui;
  await waitFor(() => ready($));
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => ready($) && $('.chart-period-button[aria-pressed="true"]').dataset.period === 'day');
  await choose($);
  assert.equal($('[data-sub-top-statistics]'), null, 'Top statistics are hidden while Top is off');
  const raw = $('[data-sub-window-summary]').textContent;
  const summary = () => $('[data-sub-top-statistics]').textContent;
  const stats = key => $(`[data-sub-top-statistics] [data-sub-direction-statistics="${key}"]`).textContent;
  await topMode(ui, 'both'); await topPercent(ui, 20);
  assert.match(summary(), /Top 20% 涨跌统计（叠加阈值后）：上涨 2 根（66\.67%） · 下跌 1 根（33\.33%） · 合计 3 根/);
  assert.equal(stats('up'), '上涨统计：次数 2 · 最大涨幅 +10.00% · 最小涨幅 +10.00% · 平均涨幅 +10.00% · 中位涨幅 +10.00%');
  assert.equal(stats('down'), '下跌统计：次数 1 · 最大跌幅 -9.00% · 最小跌幅 -9.00% · 平均跌幅 -9.00% · 中位跌幅 -9.00%');
  assert.deepEqual(columns(ui), [0, 1, 3], 'both boundary ties count as actual retained columns');
  cursor(ui, 5, 'click');
  assert.match(summary(), /合计 3 根/);
  await threshold(ui, 'change', 9.5);
  assert.match(summary(), /上涨 2 根（100\.00%） · 下跌 0 根（0\.00%） · 合计 2 根/);
  assert.match(stats('down'), /次数 0 · 最大跌幅 — · 最小跌幅 — · 平均跌幅 — · 中位跌幅 —/);
  const withoutAmplitude = summary();
  await threshold(ui, 'amplitude', 1000);
  assert.equal(summary(), withoutAmplitude, 'amplitude filtering cannot change return statistics');
  await threshold(ui, 'change', 1000);
  assert.match(summary(), /上涨 0 根（—） · 下跌 0 根（—） · 合计 0 根/);
  assert.equal($('[data-sub-window-summary]').textContent, raw);
  await threshold(ui, 'change', 0);
  await topMode(ui, 'up');
  assert.match(summary(), /上涨 2 根（100\.00%） · 下跌 0 根（0\.00%） · 合计 2 根/);
  await topMode(ui, 'down');
  assert.match(summary(), /上涨 0 根（0\.00%） · 下跌 1 根（100\.00%） · 合计 1 根/);
  await topMode(ui, 'both'); await topPercent(ui, 100);
  assert.match(summary(), /上涨 5 根（55\.56%） · 下跌 4 根（44\.44%） · 合计 9 根/);
  assert.match(stats('up'), /次数 5 · 最大涨幅 \+10\.00% · 最小涨幅 \+2\.00% · 平均涨幅 \+6\.40% · 中位涨幅 \+5\.00%/);
  assert.match(stats('down'), /次数 4 · 最大跌幅 -9\.00% · 最小跌幅 -1\.00% · 平均跌幅 -4\.25% · 中位跌幅 -3\.50%/);
  assert.equal($('[data-sub-histogram-index="5"]'), null, 'flat returns never count in Top statistics');
  await topPercent(ui, .5);
  assert.match(summary(), /Top 0\.5%.*上涨 2 根（66\.67%） · 下跌 1 根（33\.33%） · 合计 3 根/);
  $('.range-preset[data-days="5"]').click(); await rendered(ui);
  $('.latest-window').click(); await rendered(ui);
  assert.match(summary(), /上涨 1 根（50\.00%） · 下跌 1 根（50\.00%） · 合计 2 根/);
  $('.first-window').click(); await rendered(ui);
  assert.match(summary(), /上涨 2 根（66\.67%） · 下跌 1 根（33\.33%） · 合计 3 根/);
  $('.slot-toggle').click(); await rendered(ui);
  assert.match(summary(), /上涨 0 根（—） · 下跌 0 根（—） · 合计 0 根/);
  $('.slot-toggle').click(); await rendered(ui);
  assert.match(summary(), /合计 3 根/);
  $('.change-amplitude-clear').click(); await rendered(ui);
  assert.equal($('[data-sub-top-statistics]'), null);
  assert.ok($('[data-sub-window-summary]'));
  assert.doesNotMatch($('.sub-indicator-legend').textContent, /NaN|Infinity/);
  assert.deepEqual(ui.errors, []);
});

test('window statistics report flat and missing raw values instead of treating them as directional or filtered samples', async t => {
  const ui = setup(t, req => {
    const response = allTimeframesFixture(req);
    return response?.json().then(data => {
      data.bars = data.bars.map((row, i) => [row[0], row[1], 100, 100, 100, 100, 100]);
      data.previousCloses = Object.fromEntries(data.bars.slice(0, 4).map(row => [row[0], { date: row[0], close: 100 }]));
      return new Response(JSON.stringify(data));
    });
  }, null), { $ } = ui;
  await waitFor(() => ready($));
  $('.chart-period-button[data-period="day"]').click();
  await waitFor(() => ready($) && $('.chart-period-button[aria-pressed="true"]').dataset.period === 'day');
  await choose($);
  assert.match($('[data-sub-window-summary]').textContent, /上涨 0 根（0\.00%） · 下跌 0 根（0\.00%） · 平盘 4 根（100\.00%）/);
  assert.match($('[data-sub-window-summary]').textContent, /有效 4 \/ 10 根 · 缺失 6 根/);
  assert.match($('[data-sub-window-summary] [data-sub-direction-statistics="up"]').textContent, /平均涨幅 — · 中位涨幅 —/);
  assert.match($('[data-sub-window-summary] [data-sub-direction-statistics="down"]').textContent, /平均跌幅 — · 中位跌幅 —/);
  $('.range-preset[data-days="1"]').click(); await rendered(ui);
  $('.latest-window').click(); await rendered(ui);
  assert.match($('[data-sub-window-summary]').textContent, /上涨 0 根（—） · 下跌 0 根（—） · 平盘 0 根（—）/);
  assert.match($('[data-sub-window-summary]').textContent, /有效 0 \/ 1 根 · 缺失 1 根/);
  assert.doesNotMatch($('[data-sub-window-summary]').textContent, /NaN|Infinity/);
  assert.deepEqual(ui.errors, []);
});
