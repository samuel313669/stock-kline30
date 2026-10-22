const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, indicatorParameters } = require('./ui-fixture.cjs');
const { settingsKey, families, settingsFor, storageFor, fixture } = require('./sub-series-legend-fixture.cjs');

const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const header = (ui, n = 1) => ui.$(`.sub-pane-header[data-sub-pane="${n}"]`);
const pane = (ui, n = 1) => ui.$(`.chart-svg > g[data-sub-pane="${n}"]`);
const buttons = (ui, n = 1) => [...header(ui, n).querySelectorAll('[data-sub-legend-series]')];
const drawn = (ui, n = 1) => [...new Set([...pane(ui, n).querySelectorAll('[data-sub-series], [data-sub-histogram-series]')]
  .map(node => node.dataset.subSeries || node.dataset.subHistogramSeries))].sort();
const axes = (ui, n = 1) => [...pane(ui, n).querySelectorAll('.axis-text, [data-sub-reference]')].map(node => node.outerHTML);
async function hover(ui, button, entering = true) {
  button.dispatchEvent(new ui.window.MouseEvent(entering ? 'pointerover' : 'pointerout', { bubbles: true })); await frame(ui);
}
function pointer(ui, node, type = 'touch') {
  const event = new ui.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'pointerType', { value: type }); node.dispatchEvent(event);
}
async function ready(ui) {
  await waitFor(() => header(ui) && ui.$('#app').getAttribute('aria-busy') === 'false');
  await frame(ui);
}

for (let start = 0; start < families.length; start += 7) {
  const kinds = families.slice(start, start + 7);
  test('actual series, stable readings and drawing isolation: ' + kinds.join(', '), async t => {
    const settings = settingsFor(kinds), mock = fixture();
    const ui = setup(t, mock.fetch, null, storageFor(settings)); await ready(ui);
    if (kinds.some(kind => /^(list|industry)/.test(kind))) await waitFor(() =>
      kinds.every((kind, i) => !/^(list|industry)/.test(kind) || pane(ui, i + 1).querySelector('[data-sub-histogram-series]')));
    ui.$('.range-preset[data-days="5"]').click(); await frame(ui);
    const requests = ui.requests.length, saved = ui.window.localStorage.getItem(settingsKey);
    const calls = { calculateMain: 0, calculateSub: 0, backtest: 0 };
    for (const key of ['calculateMain', 'calculateSub']) {
      const original = ui.window.KlineIndicators[key];
      ui.window.KlineIndicators[key] = (...args) => { calls[key]++; return original(...args); };
    }
    const originalRun = ui.window.KlineTradingEngine.runBacktest;
    ui.window.KlineTradingEngine.runBacktest = (...args) => { calls.backtest++; return originalRun(...args); };
    for (const [i, kind] of kinds.entries()) {
      const number = i + 1, entries = buttons(ui, number), keys = entries.map(button => button.dataset.subLegendSeries);
      const full = drawn(ui, number), originalAxes = axes(ui, number);
      assert.deepEqual(keys.slice().sort(), full, kind + ' legends match drawn bars and lines');
      assert.equal(new Set(keys).size, entries.length);
      assert.ok(entries.length >= 2);
      assert.equal(header(ui, number).querySelectorAll('[data-sub-header-reading]').length, entries.length);
      const detail = ui.$(`.sub-indicator-legend[data-sub-pane="${number}"]`);
      for (const entry of entries) {
        const key = entry.dataset.subLegendSeries;
        assert.equal(header(ui, number).querySelector(`[data-sub-header-reading="${key}"] b`).textContent,
          detail.querySelector(`[data-sub-reading="${key}"] b`).textContent.split('（')[0]);
        await hover(ui, entry);
        assert.deepEqual(drawn(ui, number), [key], kind + ' / ' + key);
        assert.deepEqual(axes(ui, number), originalAxes);
        assert.equal(entry.getAttribute('aria-pressed'), 'true');
        assert.equal(buttons(ui, number).find(button => button.dataset.subLegendSeries === key), entry);
        assert.equal(buttons(ui, number).length, entries.length);
        await hover(ui, entry, false);
        assert.deepEqual(drawn(ui, number), full);
      }
      assert.doesNotMatch(pane(ui, number).innerHTML, /NaN|Infinity/);
    }
    assert.equal(ui.requests.length, requests);
    assert.deepEqual(calls, { calculateMain: 0, calculateSub: 0, backtest: 0 });
    assert.equal(ui.window.localStorage.getItem(settingsKey), saved);
    assert.deepEqual(ui.errors, []);
  });
}

test('industry isolation retains full bar heights and repositions labels; grouped list bars retain their slots and widths', async t => {
  const ui = setup(t, fixture().fetch, null, storageFor(settingsFor(['industryChange', 'industryAmplitude', 'listThreshold', 'changeAmplitude'])));
  await ready(ui); await waitFor(() => ui.$('[data-industry-bar-index]') && ui.$('[data-list-window-index="7"]'));
  ui.$('.range-preset[data-days="5"]').click(); await frame(ui);
  ui.$('.sub-pane-expand').click(); await frame(ui);
  for (const n of [1, 2]) {
    const key = n === 1 ? 'down2' : 'amplitude2';
    const bar = () => pane(ui, n).querySelector(`[data-sub-histogram-series="${key}"]`);
    const before = ['x', 'y', 'width', 'height'].map(name => bar().getAttribute(name));
    const label = () => pane(ui, n).querySelector(`[data-industry-label="${key}"]`);
    const oldY = label().getAttribute('y');
    await hover(ui, buttons(ui, n).find(node => node.dataset.subLegendSeries === key));
    assert.deepEqual(['x', 'y', 'width', 'height'].map(name => bar().getAttribute(name)), before);
    assert.notEqual(label().getAttribute('y'), oldY);
    assert.equal(Number(label().getAttribute('y')), Number(bar().getAttribute('y')) + Number(bar().getAttribute('height')) / 2 + 3);
    assert.ok([...pane(ui, n).querySelectorAll('[data-industry-label]')].every(node => node.dataset.industryLabel === key));
  }
  const list = () => [...pane(ui, 3).querySelectorAll('[data-sub-histogram-series="greater7"]')].map(node => node.outerHTML);
  const original = list(); assert.equal(buttons(ui, 3).length, 16);
  await hover(ui, buttons(ui, 3).find(node => node.dataset.subLegendSeries === 'greater7'));
  assert.deepEqual(list(), original); assert.deepEqual(drawn(ui, 3), ['greater7']);
  const decorations = () => [...pane(ui, 4).querySelectorAll('[data-amplitude-anomaly], [data-sub-signal-index]')].map(node => node.outerHTML);
  const originalDecorations = decorations();
  const amplitude = buttons(ui, 4).find(node => node.dataset.subLegendSeries === 'amplitude');
  await hover(ui, amplitude);
  assert.ok(pane(ui, 4).querySelector('[data-sub-amplitude-index]'));
  assert.equal(pane(ui, 4).querySelector('[data-sub-column-label]'), null);
  await hover(ui, buttons(ui, 4).find(node => node.dataset.subLegendSeries === 'change'));
  assert.equal(pane(ui, 4).querySelector('[data-sub-amplitude-index]'), null);
  assert.equal(pane(ui, 4).querySelector('[data-sub-column-label="amplitude"]'), null);
  assert.deepEqual(decorations(), originalDecorations);
  assert.deepEqual(ui.errors, []);
});

test('touch, keyboard, Escape and redraws preserve independent slots without a stored lock', async t => {
  const ui = setup(t, fixture().fetch, null, storageFor(settingsFor(['macd', 'volume']))); await ready(ui);
  const first = buttons(ui)[0], second = buttons(ui, 2)[1], allFirst = drawn(ui), allSecond = drawn(ui, 2);
  pointer(ui, first); await frame(ui); pointer(ui, second); await frame(ui);
  assert.deepEqual(drawn(ui), [first.dataset.subLegendSeries]); assert.deepEqual(drawn(ui, 2), [second.dataset.subLegendSeries]);
  first.dispatchEvent(Object.assign(new ui.window.MouseEvent('pointerout', { bubbles: true }), { pointerType: 'touch' })); await frame(ui);
  assert.deepEqual(drawn(ui), [first.dataset.subLegendSeries]);
  pointer(ui, ui.$('.stock-heading')); await frame(ui);
  assert.deepEqual(drawn(ui), allFirst); assert.deepEqual(drawn(ui, 2), allSecond);
  first.focus(); second.focus(); await frame(ui);
  assert.deepEqual(drawn(ui), allFirst); assert.deepEqual(drawn(ui, 2), [second.dataset.subLegendSeries]);
  await hover(ui, first);
  for (const selector of ['.sub-pane-expand', '.range-preset[data-days="20"]', '.first-window', '.reset-zoom']) {
    ui.$(selector).click(); await frame(ui);
    assert.ok(drawn(ui).every(key => key === first.dataset.subLegendSeries));
    assert.equal(buttons(ui)[0], first);
  }
  second.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await frame(ui);
  assert.deepEqual(drawn(ui), allFirst); assert.deepEqual(drawn(ui, 2), allSecond);
  assert.equal(ui.window.document.activeElement, second);
  second.blur(); await frame(ui); assert.deepEqual(drawn(ui, 2), allSecond);
  assert.deepEqual(ui.errors, []);
});

test('parameter deduplication and timeframe conversion follow actual sequences; five single-series panes stay unchanged', async t => {
  let settings = settingsFor(['volume', 'rsi', 'wr', 'bias', 'cci', 'atr', 'mfi', 'cmf', 'bodyChange']);
  for (const n of [0, 1, 2, 3]) {
    const group = settings.subPanes[n].subIndicator;
    settings.subPanes[n].dailyParameters[group].periods = n === 3 ? [2, 2, 4] : [2, 2, 4, 4];
  }
  const ui = setup(t, fixture().fetch, null, storageFor(settings)); await ready(ui);
  for (const period of ['day', '30', 'week', 'month']) {
    ui.$(`.chart-period-button[data-period="${period}"]`).click();
    await waitFor(() => ui.$('#app').getAttribute('aria-busy') === 'false' && ui.$('.chart-period-button[aria-pressed="true"]').dataset.period === period);
    for (const n of [1, 2, 3, 4]) {
      const group = settings.subPanes[n - 1].subIndicator;
      const periods = [...new Set(indicatorParameters.resolveParameters(settings.subPanes[n - 1], period)[group].periods)];
      assert.equal(buttons(ui, n).length, periods.length + (n === 1 ? 1 : 0));
      assert.ok(buttons(ui, n).every(node => node.getAttribute('aria-pressed') === 'false'));
    }
    for (const n of [5, 6, 7, 8, 9]) assert.equal(header(ui, n), null);
    await hover(ui, buttons(ui)[0]);
  }
  assert.deepEqual(ui.errors, []);
});

test('async result arrival retains isolation while list scope and relevant settings changes clear it', async t => {
  const mock = fixture({ pendingIndustry: true });
  const ui = setup(t, mock.fetch, null, storageFor(settingsFor(['industryChange', 'listThreshold', 'volume']))); await ready(ui);
  const industry = buttons(ui)[2]; await hover(ui, industry);
  assert.deepEqual(drawn(ui), []);
  mock.release(); await waitFor(() => pane(ui).querySelector('[data-industry-bar-index]'));
  assert.deepEqual(drawn(ui), [industry.dataset.subLegendSeries]); assert.equal(buttons(ui)[2], industry);
  const list = buttons(ui, 2)[0]; await hover(ui, list);
  ui.$('#stock-search').value = '股票甲'; ui.$('#stock-search').dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  await waitFor(() => list.getAttribute('aria-pressed') === 'false');
  assert.equal(industry.getAttribute('aria-pressed'), 'true');
  await hover(ui, list);
  ui.$('.active-sub-pane').value = '2'; ui.$('.active-sub-pane').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  ui.$('.list-threshold-greater').value = '9'; ui.$('[data-list-threshold-apply]').click(); await frame(ui);
  assert.equal(buttons(ui, 2)[0].getAttribute('aria-pressed'), 'false');
  assert.match(buttons(ui, 2)[0].textContent, /涨跌幅 > 9%/);
  assert.equal(industry.getAttribute('aria-pressed'), 'true');
  const volume = buttons(ui, 3)[0]; await hover(ui, volume);
  ui.$('.active-sub-pane').value = '3'; ui.$('.active-sub-pane').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  ui.$('.sub-parameter-editor input').value = '2,4';
  ui.$('.sub-parameter-editor .indicator-apply').click(); await frame(ui);
  assert.equal(buttons(ui, 3)[0].getAttribute('aria-pressed'), 'false');
  assert.equal(industry.getAttribute('aria-pressed'), 'true');
  await hover(ui, buttons(ui, 3)[0]);
  ui.$('[data-toggle-sub-pane="3"]').click(); await frame(ui); assert.equal(header(ui, 3), null);
  ui.$('[data-toggle-sub-pane="3"]').click(); await frame(ui);
  assert.equal(buttons(ui, 3)[0].getAttribute('aria-pressed'), 'false');
  const previousCard = ui.$('.stock-view');
  ui.$('#adjustment').value = 'qfq'; ui.$('#adjustment').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  await waitFor(() => ui.$('.stock-view') !== previousCard && ui.$('#app').getAttribute('aria-busy') === 'false');
  assert.ok(buttons(ui).every(node => node.getAttribute('aria-pressed') === 'false'));
  assert.deepEqual(ui.errors, []);
});

test('zero and missing values, empty filtered lines and absent industry data retain their legends and raw readings', async t => {
  const settings = settingsFor(['volume', 'amount', 'changeAmplitude', 'industryChange']);
  settings.subPanes[2].changeAmplitudeFilter = { change: 9999, amplitude: 9999 };
  const ui = setup(t, fixture({ emptyIndustry: true }).fetch, null, storageFor(settings)); await ready(ui);
  ui.$('[data-bar-index="2"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  assert.equal(header(ui).querySelector('[data-sub-header-reading="volume"] b').textContent, '0股');
  assert.equal(header(ui, 2).querySelector('[data-sub-header-reading="amount"] b').textContent, '0.00元');
  ui.$('[data-bar-index="3"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  assert.equal(header(ui, 2).querySelector('[data-sub-header-reading="amount"] b').textContent, '—');
  await hover(ui, buttons(ui, 3)[0]); assert.deepEqual(drawn(ui, 3), []);
  assert.match(header(ui, 3).querySelector('[data-sub-header-reading="change"]').title, /已过滤/);
  await hover(ui, buttons(ui, 4)[0]); assert.deepEqual(drawn(ui, 4), []); assert.equal(buttons(ui, 4).length, 10);
  assert.doesNotMatch(ui.$('.chart-svg').innerHTML, /NaN|Infinity/); assert.deepEqual(ui.errors, []);
});
