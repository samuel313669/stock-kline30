const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, indicators, indicatorParameters, allTimeframesFixture, savedPreferences,
  tradingFixture, tradingStorage } = require('./ui-fixture.cjs');
const key = 'kline30.chart-indicators.v3';
const settingsOf = ui => JSON.parse(ui.window.localStorage.getItem(key));
const panes = ui => [...ui.window.document.querySelectorAll('.chart-svg > g[data-sub-pane]')].map(node => Number(node.dataset.subPane));
const press = (ui, value, options = {}, target = ui.$('.chart-scroll')) => {
  const event = new ui.window.KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options });
  target.dispatchEvent(event); return event.defaultPrevented;
};
const toggle = (ui, number) => ui.$(`.stock-view [data-toggle-sub-pane="${number}"]`).click();
const edit = (ui, number) => {
  const select = ui.$('.active-sub-pane'); select.value = String(number);
  select.dispatchEvent(new ui.window.Event('change', { bubbles: true }));
};
const input = (ui, field, value) => {
  const node = ui.$(`.sub-parameter-editor [data-parameter-field="${field}"]`);
  node.value = value; node.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
};

test('fresh chart shows only amount; nine toggles preserve numbering, geometry, cursor, cache and requests', async t => {
  const ui = setup(t, allTimeframesFixture, null, {}, { freshChart: true });
  await waitFor(() => ui.$('[data-sub-indicator]') && ui.$('#app').getAttribute('aria-busy') === 'false');
  assert.deepEqual(panes(ui), [1]);
  assert.equal(ui.$('[data-sub-indicator]').dataset.subIndicator, 'amount');
  const mainHeight = ui.$('.chart-svg').dataset.priceHeight;
  const singleHeight = Number(ui.$('.chart-svg').getAttribute('viewBox').split(' ')[3]);
  const reads = ui.requests.length, calculations = { main: 0, sub: 0 };
  for (const name of ['calculateMain', 'calculateSub']) {
    const calculate = ui.window.KlineIndicators[name];
    ui.window.KlineIndicators[name] = (...args) => { calculations[name === 'calculateMain' ? 'main' : 'sub']++; return calculate(...args); };
  }
  ui.$('[data-bar-index="30"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  for (let number = 2; number <= 9; number++) toggle(ui, number);
  await waitFor(() => panes(ui).length === 9);
  assert.deepEqual(panes(ui), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(ui.$('.chart-svg').dataset.priceHeight, mainHeight);
  assert.equal(Number(ui.$('.chart-svg').getAttribute('viewBox').split(' ')[3]), singleHeight + 8 * (42 + Number(ui.$('.chart-svg').dataset.subHeight)));
  const compactSub = Number(ui.$('.chart-svg').dataset.subHeight);
  ui.$('.sub-pane-expand').click();
  await waitFor(() => ui.$('.sub-pane-expand').getAttribute('aria-expanded') === 'true');
  assert.ok(Number(ui.$('.chart-svg').dataset.subHeight) >= Math.max(240, compactSub * 2));
  assert.equal(ui.$('.chart-svg').dataset.priceHeight, mainHeight);
  assert.equal(ui.$('.sub-pane-expand').textContent, '收起副图');
  ui.$('.sub-pane-expand').click();
  await waitFor(() => ui.$('.chart-svg').dataset.subHeight === String(compactSub));
  assert.equal(settingsOf(ui).activeSubPane, 1);
  assert.ok([...ui.window.document.querySelectorAll('.sub-indicator-legend')].every(node => node.dataset.readingIndex === '30'));
  assert.match(ui.$('.sub-information-groups').textContent, /副图 1.*副图 2.*副图 9/s);
  const warmed = calculations.sub;
  for (let number = 1; number <= 9; number++) toggle(ui, number);
  await waitFor(() => panes(ui).length === 0);
  assert.equal(ui.$('.chart-svg').dataset.priceHeight, mainHeight);
  assert.equal(ui.$('.sub-indicator-legend'), null);
  assert.ok(ui.$('[data-candle-body-index="30"]'));
  toggle(ui, 5); toggle(ui, 9);
  await waitFor(() => panes(ui).length === 2);
  assert.deepEqual(panes(ui), [5, 9]);
  assert.equal(calculations.sub, warmed);
  assert.equal(calculations.main, 0);
  assert.equal(ui.requests.length, reads);
  assert.deepEqual(ui.errors, []);
});

test('Alt numbers toggle once without changing editor and pause during editing, IME, loading, dialogs or disabled shortcuts', async t => {
  const ui = setup(t, allTimeframesFixture, null, {}, { freshChart: true });
  await waitFor(() => ui.$('[data-sub-indicator]'));
  edit(ui, 5);
  assert.equal(press(ui, '9', { altKey: true }), true);
  await waitFor(() => panes(ui).includes(9));
  assert.equal(settingsOf(ui).activeSubPane, 5);
  assert.equal(press(ui, '9', { altKey: true, repeat: true }), true);
  assert.equal(settingsOf(ui).subPanes[8].visible, true);
  for (const options of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { shiftKey: true }, { metaKey: true }])
    assert.equal(press(ui, '9', { altKey: true, ...options }), false);
  for (const target of [ui.$('#stock-search'), ui.$('.active-sub-pane'), ui.$('.sub-parameter-editor input')])
    assert.equal(press(ui, '9', { altKey: true }, target), false);
  ui.$('#app').setAttribute('aria-busy', 'true'); assert.equal(press(ui, '9', { altKey: true }), false);
  ui.$('#app').setAttribute('aria-busy', 'false');
  ui.$('#shortcut-help').showModal(); assert.equal(press(ui, '9', { altKey: true }), false); ui.$('#shortcut-help').close();
  ui.$('#shortcuts-enabled').checked = false; assert.equal(press(ui, '9', { altKey: true }), false);
  ui.$('#shortcuts-enabled').checked = true;
  assert.equal(press(ui, '1'), true);
  await waitFor(() => ui.$('.chart-period-button[aria-pressed="true"]').dataset.period === '5' && ui.$('#app').getAttribute('aria-busy') === 'false');
  assert.equal(settingsOf(ui).activeSubPane, 5);
  assert.deepEqual(ui.errors, []);
});

test('Alt S opens the active sub-pane editor, preserves drafts and applies parameters only to that pane', async t => {
  const ui = setup(t, allTimeframesFixture, null, {}, { freshChart: true });
  await waitFor(() => ui.$('[data-sub-indicator]') && ui.$('#app').getAttribute('aria-busy') === 'false');
  ui.$('.main-indicator-button[data-main-mode="sma"]').click();
  edit(ui, 5);
  ui.$('.main-parameter-editor [data-parameter-target="daily"]').click();
  const before = settingsOf(ui), requests = ui.requests.length, viewport = ui.$('.stock-view').getDateWindow();
  const fast = () => ui.$('.sub-parameter-editor [data-parameter-field="fast"]');
  assert.equal(press(ui, 'o', { altKey: true }), true);
  assert.equal(ui.$('#chart-tools').hidden, true);
  assert.equal(press(ui, 's', { altKey: true, repeat: true }), true);
  assert.equal(ui.$('#chart-tools').hidden, true);
  assert.equal(press(ui, 's', { altKey: true, code: 'KeyS' }), true);
  assert.equal(ui.$('#chart-tools').hidden, false);
  assert.equal(ui.$('#tool-tab-sub-indicators').getAttribute('aria-selected'), 'true');
  assert.equal(ui.$('#primary-tools').hidden, true);
  assert.equal(ui.$('#sub-indicator-tools').hidden, false);
  assert.equal(ui.$('.indicator-advanced').open, false);
  assert.equal(ui.window.document.activeElement, fast());
  assert.equal(ui.$('.main-parameter-editor [data-parameter-target="daily"]').getAttribute('aria-pressed'), 'true');
  assert.equal(settingsOf(ui).activeSubPane, 5);
  assert.equal(settingsOf(ui).subPanes[4].visible, false);
  assert.match(ui.$('.sub-parameter-heading').textContent, /副图 5/);
  input(ui, 'fast', '8'); input(ui, 'slow', '20'); input(ui, 'signal', '5');
  ui.$('#tool-tab-primary').click();
  assert.equal(ui.$('#sub-indicator-tools').hidden, true);
  ui.$('#tool-tab-sub-indicators').click();
  assert.equal(fast().value, '8');
  assert.equal(press(ui, 'Escape', {}, fast()), true);
  assert.equal(ui.window.document.activeElement, ui.$('.chart-scroll'));
  assert.equal(press(ui, 'S', { altKey: true }), true);
  assert.equal(fast().value, '8');
  assert.deepEqual(settingsOf(ui), before);
  assert.equal(press(ui, 'Enter', {}, fast()), true);
  assert.deepEqual(settingsOf(ui).subPanes[4].periodOverrides['30'].macd, { fast: 8, slow: 20, signal: 5 });
  assert.deepEqual(settingsOf(ui).subPanes[0], before.subPanes[0]);
  assert.deepEqual(settingsOf(ui).periodOverrides, before.periodOverrides);
  assert.deepEqual(ui.$('.stock-view').getDateWindow(), viewport);
  assert.equal(ui.requests.length, requests);
  assert.match(ui.$('#shortcut-help').textContent, /Alt\+S编辑当前副图/);
  assert.equal(ui.$('.sub-parameter-edit').getAttribute('aria-keyshortcuts'), 'Alt+S');
  press(ui, 'Escape');
  ui.window.innerWidth = 390; ui.window.dispatchEvent(new ui.window.Event('resize'));
  assert.equal(press(ui, 's', { altKey: true }), true);
  assert.equal(ui.$('#chart-tools').getAttribute('aria-modal'), 'true');
  assert.equal(ui.window.document.activeElement, fast());
  assert.equal(press(ui, 'Escape', {}, fast()), true);
  assert.equal(ui.$('#chart-tools').hidden, true);
  assert.deepEqual(ui.errors, []);
});

test('Alt S respects typing, IME, modifiers, dialogs, loading, disabled shortcuts and non-chart views', async t => {
  const ui = setup(t, allTimeframesFixture, null, {}, { freshChart: true });
  await waitFor(() => ui.$('[data-sub-indicator]') && ui.$('#app').getAttribute('aria-busy') === 'false');
  edit(ui, 5);
  const rich = ui.window.document.createElement('div'); rich.setAttribute('contenteditable', 'true'); ui.$('#app').append(rich);
  for (const target of [ui.$('#stock-search'), ui.$('.active-sub-pane'), ui.$('.sub-parameter-editor input'), rich])
    assert.equal(press(ui, 's', { altKey: true }, target), false);
  for (const options of [{ isComposing: true }, { keyCode: 229 }, { ctrlKey: true }, { shiftKey: true }, { metaKey: true }])
    assert.equal(press(ui, 's', { altKey: true, ...options }), false);
  assert.equal(press(ui, 'Process', { altKey: true, code: 'KeyS', keyCode: 229 }), false);
  ui.$('#app').setAttribute('aria-busy', 'true'); assert.equal(press(ui, 's', { altKey: true }), false);
  ui.$('#app').setAttribute('aria-busy', 'false');
  ui.$('#shortcut-help').showModal(); assert.equal(press(ui, 's', { altKey: true }), false); ui.$('#shortcut-help').close();
  ui.$('#shortcuts-enabled').checked = false; assert.equal(press(ui, 's', { altKey: true }), false);
  ui.$('#shortcuts-enabled').checked = true;
  for (const view of ['statistics', 'comparison']) {
    ui.$(`[data-view="${view}"]`).click();
    assert.equal(press(ui, 's', { altKey: true }), false);
  }
  assert.equal(ui.$('.indicator-advanced').open, false);
  assert.equal(settingsOf(ui).activeSubPane, 5);
  assert.deepEqual(ui.errors, []);
});

test('duplicate MACD panes keep independent applied parameters and drafts; daily edits clear only one pane overrides', async t => {
  let config = indicators.defaults();
  config = indicators.updateSubPane(config, 5, { visible: true });
  config = indicators.updateSubPane(config, 6, { subIndicator: 'macd', visible: true });
  const ui = setup(t, allTimeframesFixture, null, { [key]: JSON.stringify(config) });
  await waitFor(() => panes(ui).length === 3);
  ui.$('[data-edit-sub-pane="5"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  assert.equal(settingsOf(ui).activeSubPane, 5);
  input(ui, 'fast', '8'); input(ui, 'slow', '20'); input(ui, 'signal', '5');
  edit(ui, 6); assert.equal(ui.$('.sub-parameter-editor [data-parameter-field="fast"]').value, '96');
  input(ui, 'fast', '3'); input(ui, 'slow', '9'); input(ui, 'signal', '2');
  ui.$('.sub-parameter-editor .indicator-apply').click();
  assert.deepEqual(settingsOf(ui).subPanes[5].periodOverrides['30'].macd, { fast: 3, slow: 9, signal: 2 });
  assert.deepEqual(settingsOf(ui).subPanes[4].periodOverrides, {});
  edit(ui, 5); assert.equal(ui.$('.sub-parameter-editor [data-parameter-field="fast"]').value, '8');
  ui.$('.sub-parameter-editor .indicator-apply').click();
  await waitFor(() => ui.$('[data-sub-pane="5"] [data-sub-series="dif"]')?.getAttribute('d'));
  assert.notEqual(ui.$('[data-sub-pane="5"] [data-sub-series="dif"]').getAttribute('d'), ui.$('[data-sub-pane="6"] [data-sub-series="dif"]').getAttribute('d'));
  const subCalculations = ui.window.KlineIndicators.calculateSub;
  let calls = 0; ui.window.KlineIndicators.calculateSub = (...args) => { calls++; return subCalculations(...args); };
  ui.$('.sub-parameter-editor [data-parameter-target="daily"]').click();
  input(ui, 'fast', '5'); input(ui, 'slow', '15'); input(ui, 'signal', '4');
  ui.$('.sub-parameter-editor .indicator-apply').click();
  await waitFor(() => calls === 1);
  assert.deepEqual(settingsOf(ui).subPanes[4].periodOverrides, {});
  assert.deepEqual(settingsOf(ui).subPanes[5].periodOverrides['30'].macd, { fast: 3, slow: 9, signal: 2 });
  assert.deepEqual(settingsOf(ui).dailyParameters.macd, { fast: 12, slow: 26, signal: 9 });
  toggle(ui, 5); await waitFor(() => !panes(ui).includes(5));
  ui.$('[data-chart-sub="macd"]').click(); await waitFor(() => panes(ui).includes(5));
  assert.deepEqual(settingsOf(ui).subPanes[4].dailyParameters.macd, { fast: 5, slow: 15, signal: 4 });
  ui.$('.scheme-name').value = '九副图'; ui.$('.scheme-save').click();
  const snapshot = settingsOf(ui); toggle(ui, 6); edit(ui, 2); ui.$('.scheme-restore').click();
  await waitFor(() => settingsOf(ui).activeSubPane === 5 && panes(ui).includes(6));
  assert.deepEqual(settingsOf(ui).subPanes, snapshot.subPanes);
  const refreshed = setup(t, allTimeframesFixture, null, savedPreferences(ui));
  await waitFor(() => panes(refreshed).length === 3);
  assert.deepEqual(settingsOf(refreshed).subPanes, snapshot.subPanes);
  assert.deepEqual(ui.errors, []); assert.deepEqual(refreshed.errors, []);
});

test('strategy chart sub-pane toggles do not run another backtest or fetch prices', async t => {
  const ui = setup(t, tradingFixture, null, tradingStorage(), { initialStrategyRun: true });
  await waitFor(() => ui.$('.trading-equity path') && ui.$('#app').getAttribute('aria-busy') === 'false');
  const engine = ui.window.KlineTradingEngine, run = engine.runBacktest;
  let runs = 0; engine.runBacktest = (...args) => { runs++; return run(...args); };
  const requests = ui.requests.length, result = ui.$('.trading-equity').innerHTML;
  press(ui, '5', { altKey: true });
  await waitFor(() => panes(ui).includes(5));
  toggle(ui, 5); await waitFor(() => !panes(ui).includes(5));
  edit(ui, 5);
  assert.equal(press(ui, 's', { altKey: true }), true);
  assert.equal(ui.window.document.activeElement, ui.$('.sub-parameter-editor [data-parameter-field="fast"]'));
  assert.equal(ui.$('#tool-tab-sub-indicators').getAttribute('aria-selected'), 'true');
  assert.equal(ui.window.document.activeElement.closest('#trading-settings'), null);
  assert.equal(runs, 0); assert.equal(ui.requests.length, requests);
  assert.equal(ui.$('.trading-equity').innerHTML, result);
  assert.deepEqual(ui.errors, []);
});

test('two filtered panes have separate axes and references, aligned dates, shared cursor and isolated main application', async t => {
  let config = indicators.defaults();
  config = indicators.updateSubPane(config, 2, { visible: true, changeAmplitudeFilter: { change: 100000, amplitude: 100000 },
    subDisplay: { references: false, states: false } });
  config = indicators.updateSubPane(config, 3, { subIndicator: 'changeAmplitude', visible: true });
  config = indicators.updateSubPane(config, 5, { subIndicator: 'rangeReturn', visible: true });
  config = indicators.updateSubPane(config, 6, { subIndicator: 'rangeReturn', visible: true });
  config = indicators.updateSubPane(config, 7, { subIndicator: 'amount', visible: true });
  const ui = setup(t, allTimeframesFixture, null, { [key]: JSON.stringify(config) });
  await waitFor(() => panes(ui).length === 6);
  assert.ok(ui.$('[data-sub-pane="2"] [data-sub-empty]'));
  assert.equal(ui.$('[data-sub-pane="2"] [data-sub-reference]'), null);
  assert.ok(ui.$('[data-sub-pane="3"] [data-sub-reference="0"]'));
  assert.ok(ui.$('[data-sub-pane="3"] [data-sub-histogram-index="79"]'));
  assert.ok(ui.$('[data-sub-pane="7"] [data-sub-empty="amount"]'));
  const zeroA = Number(ui.$('[data-sub-pane="3"] [data-sub-reference="0"]').getAttribute('y1'));
  const zeroB = Number(ui.$('[data-sub-pane="5"] [data-sub-reference="0"]').getAttribute('y1'));
  assert.notEqual(zeroA, zeroB);
  const candle = ui.$('[data-candle-body-index="79"]');
  const change = ui.$('[data-sub-pane="3"] [data-sub-histogram-index="79"]');
  assert.equal(candle.getAttribute('x'), change.getAttribute('x'));
  const ids = [...ui.window.document.querySelectorAll('clipPath')].map(node => node.id);
  assert.equal(new Set(ids).size, ids.length);
  ui.$('[data-bar-index="79"]').dispatchEvent(new ui.window.MouseEvent('click', { bubbles: true }));
  assert.ok([...ui.window.document.querySelectorAll('.sub-legend-date')].every(node => node.textContent === ui.$('.sub-legend-date').textContent));
  assert.match(ui.$('.sub-indicator-legend[data-sub-pane="2"]').textContent, /已过滤/);
  ui.$('.main-indicator-button[data-main-mode="sma"]').click();
  const before = settingsOf(ui).subPanes;
  const main = ui.$('.main-parameter-editor .indicator-periods'); main.value = '3,6';
  main.dispatchEvent(new ui.window.Event('input', { bubbles: true }));
  ui.$('.main-parameter-editor .indicator-apply').click();
  assert.deepEqual(settingsOf(ui).subPanes, before);
  assert.deepEqual(settingsOf(ui).periodOverrides['30'].ma.periods, [3, 6]);
  assert.deepEqual(ui.errors, []);
});

test('refresh and research scheme preserve all-hidden charts and active hidden pane', async t => {
  const config = indicators.activateSubPane(indicators.defaults(), 8);
  config.subPanes.forEach(pane => { pane.visible = false; });
  const ui = setup(t, allTimeframesFixture, null, { [key]: JSON.stringify(config) });
  await waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false');
  assert.deepEqual(panes(ui), []);
  ui.$('.scheme-name').value = '全部隐藏'; ui.$('.scheme-save').click();
  toggle(ui, 2); edit(ui, 2); ui.$('.scheme-restore').click();
  await waitFor(() => panes(ui).length === 0 && settingsOf(ui).activeSubPane === 8);
  const restored = setup(t, allTimeframesFixture, null, savedPreferences(ui));
  await waitFor(() => restored.$('.chart-svg') && restored.$('#app').getAttribute('aria-busy') === 'false');
  assert.deepEqual(panes(restored), []);
  assert.equal(restored.$('.active-sub-pane').value, '8');
  assert.deepEqual(ui.errors, []); assert.deepEqual(restored.errors, []);
});

test('dragging the main pane sets its height, leaves sub panes in place, and restores the automatic height', async t => {
  const ui = setup(t, allTimeframesFixture, null, {}, { freshChart: true });
  await waitFor(() => ui.$('[data-sub-indicator]') && ui.$('#app').getAttribute('aria-busy') === 'false');
  const svg = () => ui.$('.chart-svg');
  const start = Number(svg().dataset.priceHeight);
  const sub = svg().dataset.subHeight;
  const box = Number(svg().getAttribute('viewBox').split(' ')[3]);
  const titleY = Number(ui.$('[data-sub-indicator]').getAttribute('y'));
  const zoom = ui.$('.zoom-size').textContent;
  const handle = ui.$('.main-pane-resize');
  assert.equal(svg().dataset.mainPaneHeight, 'auto');
  assert.equal(handle.getAttribute('aria-valuetext'), '自动，' + start + '像素');
  const boxHeight = () => Number(svg().getAttribute('viewBox').split(' ')[3]);
  svg().getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 1000, bottom: boxHeight(), width: 1000, height: boxHeight() });
  const pointer = (type, y) => handle.dispatchEvent(new ui.window.PointerEvent(type, {
    clientX: 240, clientY: y, button: 0, bubbles: true, cancelable: true, pointerId: 3, isPrimary: true
  }));
  pointer('pointerdown', 300);
  pointer('pointermove', 420);
  pointer('pointerup', 420);
  await waitFor(() => Number(svg().dataset.priceHeight) === start + 120);
  assert.equal(svg().dataset.subHeight, sub);
  assert.equal(svg().dataset.mainPaneHeight, String(start + 120));
  assert.equal(Number(svg().getAttribute('viewBox').split(' ')[3]), box + 120);
  assert.equal(Number(ui.$('[data-sub-indicator]').getAttribute('y')), titleY + 120);
  assert.equal(ui.$('.zoom-size').textContent, zoom);
  await waitFor(() => JSON.parse(ui.window.localStorage.getItem('kline30.page-preferences.v1')).mainPaneHeight === start + 120);
  handle.dispatchEvent(new ui.window.MouseEvent('dblclick', { bubbles: true, cancelable: true, button: 0 }));
  await waitFor(() => svg().dataset.mainPaneHeight === 'auto' && Number(svg().dataset.priceHeight) === start);
  assert.equal(Number(svg().getAttribute('viewBox').split(' ')[3]), box);
  assert.equal(Number(ui.$('[data-sub-indicator]').getAttribute('y')), titleY);
  await waitFor(() => JSON.parse(ui.window.localStorage.getItem('kline30.page-preferences.v1')).mainPaneHeight === null);
  const up = new ui.window.KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true });
  handle.dispatchEvent(up);
  assert.equal(up.defaultPrevented, true);
  await waitFor(() => Number(svg().dataset.priceHeight) === start - 20);
  let leaked = false;
  const markLeak = () => { leaked = true; };
  ui.window.addEventListener('keydown', markLeak);
  for (const key of ['ArrowLeft', 'ArrowRight', 'PageDown', ' ', 'Backspace']) {
    const event = new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ctrlKey: key === 'ArrowLeft' });
    handle.dispatchEvent(event);
    assert.equal(event.defaultPrevented, true, key);
  }
  ui.window.removeEventListener('keydown', markLeak);
  assert.equal(leaked, false);
  assert.equal(Number(svg().dataset.priceHeight), start - 20);
  assert.equal(ui.$('.zoom-size').textContent, zoom);
  assert.equal(ui.$('.zoom-size').textContent, zoom);
  const shift = new ui.window.KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true });
  handle.dispatchEvent(shift);
  await waitFor(() => Number(svg().dataset.priceHeight) === start - 20 + 80);
  handle.dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await waitFor(() => svg().dataset.mainPaneHeight === 'auto');
  pointer('pointerdown', 0);
  pointer('pointermove', -8000);
  pointer('pointerup', -8000);
  await waitFor(() => Number(svg().dataset.priceHeight) === 160);
  pointer('pointerdown', 0);
  pointer('pointermove', 8000);
  pointer('pointerup', 8000);
  await waitFor(() => Number(svg().dataset.priceHeight) === 1400);
  assert.equal(svg().dataset.subHeight, sub);
  const stored = savedPreferences(ui);
  const prefs = JSON.parse(stored['kline30.page-preferences.v1']);
  prefs.mainPaneHeight = 500;
  stored['kline30.page-preferences.v1'] = JSON.stringify(prefs);
  const restored = setup(t, allTimeframesFixture, null, stored, { freshChart: true });
  await waitFor(() => Number(restored.$('.chart-svg')?.dataset.priceHeight) === 500);
  assert.equal(restored.$('.chart-svg').dataset.mainPaneHeight, '500');
  prefs.mainPaneHeight = 10;
  stored['kline30.page-preferences.v1'] = JSON.stringify(prefs);
  const ignored = setup(t, allTimeframesFixture, null, stored, { freshChart: true });
  await waitFor(() => ignored.$('.chart-svg') && ignored.$('#app').getAttribute('aria-busy') === 'false');
  assert.equal(ignored.$('.chart-svg').dataset.mainPaneHeight, 'auto');
  assert.deepEqual(ui.errors, []);
  assert.deepEqual(restored.errors, []);
  assert.deepEqual(ignored.errors, []);
});
