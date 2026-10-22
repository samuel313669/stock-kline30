const test = require('node:test');
const assert = require('node:assert/strict');
const fixtures = require('./search-pinyin-fixtures.json');
const { setup, waitFor, stocks, jsonResponse, allTimeframesFixture } = require('./ui-fixture.cjs');

const catalog = stocks.map((stock, i) => ({ ...stock, name: i ? '长安汽车' : '长鑫科技',
  searchKeys: i ? ['changanqiche', 'caqc'] : ['zhangxinkeji', 'zxkj'],
  searchPinyin: i ? [[['chang', 'zhang'], ['an'], ['qi'], ['che', 'ju']]] : fixtures[0].sources }));
const board = { id: 'sh:881001', name: '重庆银行', category: '行业', code: '881001.SH', exchange: 'sh', hasDailyData: true,
  searchKeys: ['chongqingyinhang', 'cqyh', 'hy'], searchPinyin: [...fixtures[1].sources, [['hang', 'xing', 'heng'], ['ye']]] };
const group = { id: 'industry:a', name: '长鑫科技', section: '行业', codes: ['000001'], searchPinyin: fixtures[0].sources };
function fixture(req) {
  if (req.route === '/api/stocks') return jsonResponse({ stocks: catalog, meta: {} });
  if (req.route === '/api/groups') return jsonResponse({ groups: { industry: [group], concept: [], board: [], style: [] }, watchlist: [], meta: {} });
  if (req.route === '/api/board-indices') return jsonResponse({ indices: [board, board], meta: {} });
  if (/^\/api\/stocks\/\d{6}$/.test(req.route)) return allTimeframesFixture(req).json().then(data => jsonResponse({ ...data, ...catalog.find(stock => stock.key === data.key) }));
  return allTimeframesFixture(req);
}
const ready = ui => waitFor(() => ui.$('.chart-svg') && ui.$('#app').getAttribute('aria-busy') === 'false' && !ui.$('#stock-group').disabled);
const change = (ui, selector, value, event = 'input') => {
  ui.$(selector).value = value; ui.$(selector).dispatchEvent(new ui.window.Event(event, { bubbles: true }));
};
const keys = ui => [...ui.window.document.querySelectorAll('.stock-nav')].map(node => node.dataset.key);
const globalKeys = ui => [...ui.window.document.querySelectorAll('.global-stock-result')].map(node => node.dataset.key);
const press = (ui, key) => ui.$('#global-stock-search-input').dispatchEvent(new ui.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

test('polyphonic global search keeps unique results, keyboard selection, Enter and Escape filter restoration', async t => {
  const ui = setup(t, fixture, null); await ready(ui); ui.$('#toggle-global-search').click();
  ui.$('[data-category="industry"]').click();
  change(ui, '#stock-group', group.id, 'change'); ui.$('[data-market="sz"]').click();
  for (const query of ['cxkj', 'zxkj', 'changxinkeji', 'zhangxinkeji', 'ＣＸＫＪ', 'chang xin’ke-ji']) {
    change(ui, '#global-stock-search-input', query); assert.deepEqual(keys(ui), ['000001']);
  }
  change(ui, '#global-stock-search-input', 'zqyx'); await waitFor(() => globalKeys(ui).includes('index-sh-881001'));
  assert.deepEqual(globalKeys(ui), ['index-sh-881001']);
  change(ui, '#global-stock-search-input', 'caqc'); press(ui, 'Enter');
  await waitFor(() => ui.$('.stock-view').stockData.key === '000002');
  assert.equal(ui.$('#global-stock-search-input').value, '');
  assert.equal(ui.$('#global-stock-search-input').value, ''); assert.deepEqual(keys(ui), ['000001']);
  assert.equal(ui.$('.stock-view').stockData.key, '000002');
  assert.equal(ui.$('#stock-group').value, group.id); assert.equal(ui.$('[data-market="sz"]').getAttribute('aria-pressed'), 'true');
  ui.$('#toggle-global-search').click(); change(ui, '#global-stock-search-input', 'c'); change(ui, '#global-stock-search-input', 'cx'); change(ui, '#global-stock-search-input', 'cxkj');
  press(ui, 'Enter');
  await waitFor(() => ui.$('.stock-view').stockData.key === '000001');
  ui.$('#toggle-global-search').click(); press(ui, 'Escape'); assert.equal(ui.$('#global-stock-search-input').value, ''); assert.deepEqual(keys(ui), ['000001']);
  change(ui, '#group-search', 'cxkj'); assert.equal(ui.$('#stock-group').options.length, 2);
  assert.doesNotMatch(ui.$('#stock-group').options[0].textContent, /没有匹配/);
  change(ui, '#group-search', 'no-match'); assert.match(ui.$('#stock-group').options[0].textContent, /没有匹配/);
  assert.equal(ui.$('#stock-group').value, group.id);
  change(ui, '#group-search', 'zxkj'); assert.doesNotMatch(ui.$('#stock-group').options[0].textContent, /没有匹配/);
  assert.deepEqual(ui.errors, []);
});

test('comparison, favorite-index and both reference-index pickers share polyphonic matches', async t => {
  const ui = setup(t, fixture, null); await ready(ui);
  ui.window.HTMLCanvasElement.prototype.getContext = () => new Proxy({}, { get: () => () => {} });
  ui.$('[data-view="comparison"]').click(); ui.$('[data-comparison-add]').click();
  change(ui, '#comparison-add-type', 'stocks', 'change');
  change(ui, '#comparison-add-search', 'cxkj'); assert.ok(ui.$('[data-comparison-add-key="000001"]'));
  change(ui, '#comparison-add-search', 'zxkj'); assert.equal(ui.window.document.querySelectorAll('[data-comparison-add-key]').length, 1);
  change(ui, '#comparison-add-type', 'industryIndices', 'change'); change(ui, '#comparison-add-search', 'zqyx');
  await waitFor(() => ui.$('[data-comparison-add-key="index-sh-881001"]'));
  ui.$('#comparison-add-close').click(); ui.$('[data-view="chart"]').click();
  ui.$('#manage-favorites').click(); change(ui, '[data-favorite-add-type]', 'industryIndices', 'change');
  change(ui, '[data-favorite-index-search]', 'zhongqingyinxing');
  await waitFor(() => ui.$('[data-favorite-add-key="index-sh-881001"]'));
  ui.$('[data-favorite-close]').click();
  await waitFor(() => ui.$('.marker-index-search'));
  change(ui, '.marker-index-search', 'zqyx');
  await waitFor(() => ui.$('.marker-index-list').textContent.includes('重庆银行'));
  const requests = ui.requests.filter(req => req.route === '/api/board-indices/markers').length;
  change(ui, '.marker-index-search', 'zhongqingyinxing');
  assert.match(ui.$('.marker-index-list').textContent, /重庆银行/);
  assert.equal(ui.requests.filter(req => req.route === '/api/board-indices/markers').length, requests);
  ui.$('[data-view="statistics"]').click();
  ui.$('#stats-segment-mode').checked = true; ui.$('#stats-segment-mode').dispatchEvent(new ui.window.Event('change'));
  change(ui, '#stats-board-search', 'zqyx');
  await waitFor(() => ui.$('#stats-board').textContent.includes('重庆银行'));
  const segments = ui.requests.filter(req => req.route === '/api/board-indices/segments').length;
  change(ui, '#stats-board-search', 'zhongqingyinxing'); assert.match(ui.$('#stats-board').textContent, /重庆银行/);
  change(ui, '#stats-board-search', 'xy'); assert.match(ui.$('#stats-board').textContent, /重庆银行/);
  assert.equal(ui.requests.filter(req => req.route === '/api/board-indices/segments').length, segments);
  assert.deepEqual(ui.errors, []);
});
