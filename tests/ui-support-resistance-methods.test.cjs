const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, waitFor, savedPreferences, indicators } = require('./ui-fixture.cjs');
const { fixture } = require('./price-level-color-fixture.cjs');
const config = () => ({ ...indicators.defaults(), colorMode: 'supportBreakdown',
  priceLevels: { ...indicators.priceLevelDefaults(), lookback: 7, confirmation: 1 } });
const storage = settings => ({ 'kline30.chart-indicators.v3': JSON.stringify(settings),
  'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) });
const stored = ui => JSON.parse(ui.window.localStorage.getItem('kline30.chart-indicators.v3')).priceLevels;
const frame = ui => new Promise(resolve => ui.window.requestAnimationFrame(resolve));
const ready = ui => waitFor(() => ui.$('[data-candle-body-index="7"]') && ui.$('#app').getAttribute('aria-busy') === 'false');
function draft(ui, key, value) {
  const input = ui.$(`[data-price-level-param="${key}"]`);
  input.value = String(value); input.dispatchEvent(new ui.window.Event(input.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
}
async function apply(ui) { ui.$('.price-level-settings button[type="submit"]').click(); await frame(ui); }

test('algorithm drafts apply together, invalidate line/color caches and persist through refresh and schemes', async t => {
  const ui = setup(t, fixture, null, storage(config())); await ready(ui);
  const { $ } = ui, requests = ui.requests.length;
  const initialReadings = $('.price-level-information').textContent;
  draft(ui, 'method', 'volumeSwing');
  assert.equal(stored(ui).method, 'swing');
  assert.equal($('.price-level-information').textContent, initialReadings);
  assert.equal($('[data-price-level-param="volumeMultiplier"]').disabled, false);
  $('[data-price-level-visible="top"]').click(); await frame(ui);
  assert.equal($('[data-price-level-param="method"]').value, 'volumeSwing');
  assert.equal(stored(ui).method, 'swing');
  draft(ui, 'volumeMultiplier', 0); await apply(ui);
  assert.equal(stored(ui).method, 'swing'); assert.match($('.price-level-status').textContent, /放量倍数.*保留/);
  draft(ui, 'volumeMultiplier', 1.5);
  let calculations = 0; const original = ui.window.KlineIndicators.calculateMain;
  ui.window.KlineIndicators.calculateMain = (...args) => { calculations++; return original(...args); };
  for (const method of ['volumeSwing', 'volumeProfile', 'pivot', 'swing']) {
    draft(ui, 'method', method);
    if (method === 'volumeProfile') draft(ui, 'profileBins', 8);
    const before = calculations; await apply(ui);
    assert.equal(calculations, before + 1);
    assert.equal(stored(ui).method, method);
    assert.equal($('.price-level-information').dataset.priceLevelMethod, method);
    assert.match($('[data-price-level-as-of]').textContent, new RegExp(indicators.priceLevelMethods[method].replace(/[（）]/g, '.')));
    const stock = $('.stock-view').stockData, index = Number($('.price-level-information').dataset.priceLevelIndex);
    const expected = indicators.createPriceLevelCalculator(stock.bars, { period: 'day', calendar: stock.calendar })(index, stored(ui));
    for (const [key, value] of Object.entries(expected.values)) assert.equal($(`[data-price-level-reading="${key}"] b`).textContent, value === null ? '—' : value.toFixed(2));
    const references = indicators.priceLevelColorReferences(stock.bars, 'supportBreakdown', stored(ui), { period: 'day', calendar: stock.calendar });
    for (const node of ui.window.document.querySelectorAll('[data-candle-body-index]')) {
      const ref = references[Number(node.dataset.candleBodyIndex)];
      assert.equal(node.dataset.colorReferenceValue, String(ref.value ?? ''));
      assert.equal(node.dataset.priceLevelHighlighted, String(ref.highlighted));
    }
    if (method === 'volumeSwing') {
      draft(ui, 'volumeMultiplier', 1); await apply(ui);
      assert.equal(calculations, before + 2);
      assert.notEqual($('[data-price-level-reading="support"] b').textContent, '—');
    }
    const afterApply = calculations;
    $('[data-price-level-visible="support"]').click(); await frame(ui);
    assert.equal(calculations, afterApply);
  }
  draft(ui, 'method', 'volumeProfile'); draft(ui, 'profileBins', 3); await apply(ui);
  assert.equal(stored(ui).method, 'swing'); assert.match($('.price-level-status').textContent, /箱数.*保留/);
  draft(ui, 'profileBins', 12);
  $('[data-price-level-param="profileBins"]').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); await frame(ui);
  assert.equal(stored(ui).method, 'volumeProfile'); assert.equal(stored(ui).profileBins, 12);
  $('[data-price-level-param="profileBins"]').dispatchEvent(new ui.window.Event('change', { bubbles: true }));
  assert.match($('.price-level-status').textContent, /已应用/);
  const beforeBins = calculations;
  draft(ui, 'profileBins', 8); await apply(ui);
  assert.equal(calculations, beforeBins + 1);
  draft(ui, 'profileBins', 12); await apply(ui);
  assert.equal(calculations, beforeBins + 2);
  assert.equal($('[data-price-level-param="confirmation"]').disabled, true);
  assert.equal(ui.requests.length, requests);
  $('.scheme-name').value = '成交量支撑阻力'; $('.scheme-save').click();
  const reopened = setup(t, fixture, null, savedPreferences(ui)); await ready(reopened);
  assert.equal(reopened.$('[data-price-level-param="method"]').value, 'volumeProfile');
  assert.equal(reopened.$('[data-price-level-param="profileBins"]').value, '12');
  $('.indicator-reset').click(); await frame(ui);
  assert.equal(stored(ui).method, 'swing');
  $('.scheme-restore').click(); await waitFor(() => $('.scheme-status').textContent.includes('方案已恢复')); await frame(ui);
  assert.equal(stored(ui).method, 'volumeProfile'); assert.equal(stored(ui).profileBins, 12);
  assert.deepEqual([...ui.errors, ...reopened.errors], []);
});

test('missing volume explains unavailable support/resistance while keeping extrema and migrating legacy settings', async t => {
  const legacy = config();
  for (const key of ['method', 'volumeMultiplier', 'profileBins']) delete legacy.priceLevels[key];
  const ui = setup(t, req => {
    const response = fixture(req); if (!response) return;
    return response.json().then(data => { data.meta.synthetic = true; data.bars.forEach(bar => { bar[6] = null; }); return new Response(JSON.stringify(data)); });
  }, null, storage(legacy));
  await ready(ui);
  assert.equal(stored(ui).method, 'swing');
  draft(ui, 'method', 'volumeProfile'); await apply(ui);
  for (const key of ['support', 'resistance']) {
    assert.equal(ui.$(`[data-price-level-reading="${key}"] b`).textContent, '—');
    assert.match(ui.$(`[data-price-level-reading="${key}"]`).textContent, /成交量缺失或无效/);
  }
  assert.notEqual(ui.$('[data-price-level-reading="bottom"] b').textContent, '—');
  ui.$('.stock-view').focusBar(12);
  assert.match(ui.$('.price-level-color-legend').textContent, /成交量分布.*成交量缺失或无效/);
  draft(ui, 'method', 'pivot'); await apply(ui);
  assert.doesNotMatch(ui.$('[data-price-level-reading="support"]').textContent, /成交量缺失/);
  assert.deepEqual(ui.errors, []);
});
