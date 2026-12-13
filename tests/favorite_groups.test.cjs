const test = require('node:test');
const assert = require('node:assert/strict');
const { FavoriteGroupStore, resolveFavoriteInput } = require('../frontend/research-tools.js');

const groupedKey = 'kline30.favorite-groups.v2', legacyKey = 'kline30.favorites.v1';
const catalog = [
  { key: '000001', code: '000001.SZ', name: '平安银行' },
  { key: '600519', code: '600519.SH', name: '贵州茅台' },
  { key: '920001', code: '920001.BJ', name: '*ST 测试' }
];
function memory(values = {}) {
  const data = new Map(Object.entries(values));
  return { data, getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
}

test('legacy favorites migrate to the first of nine groups without changing order or losing codes', () => {
  const storage = memory({ [legacyKey]: JSON.stringify(['600519', '000001', '600519', '999999']) });
  const store = new FavoriteGroupStore(storage);
  assert.equal(store.groups.length, 9);
  assert.equal(store.initialized, true);
  assert.deepEqual([...store.current.members], ['600519', '000001', '999999']);
  assert.ok(store.groups.slice(1).every(group => group.members.size === 0));
  store.persist();
  store.select(8); store.add(['000001']); store.rename('观察名单');
  const restored = new FavoriteGroupStore(storage);
  assert.equal(restored.active, 8);
  assert.equal(restored.current.name, '观察名单');
  assert.deepEqual([...restored.current.members], ['000001']);
  assert.deepEqual([...restored.groups[0].members], ['600519', '000001', '999999']);
  assert.deepEqual(JSON.parse(storage.getItem(legacyKey)), ['600519', '000001', '999999']);
});

test('an explicitly empty legacy or grouped first group never gets reseeded', () => {
  const storage = memory({ [legacyKey]: '[]' });
  const store = new FavoriteGroupStore(storage);
  store.seed(['000001']); assert.equal(store.current.members.size, 0);
  store.persist();
  const restored = new FavoriteGroupStore(storage);
  restored.seed(['000001']); assert.equal(restored.current.members.size, 0);
});

test('selection and additions to other groups retain late Tongdaxin import into group one, including reloads', () => {
  const storage = memory(), store = new FavoriteGroupStore(storage);
  store.select(8); store.rename('后续观察'); store.add(['600519']);
  assert.equal(store.initialized, false);
  const restored = new FavoriteGroupStore(storage);
  restored.seed(['000001', '000001']);
  assert.equal(restored.active, 8);
  assert.equal(restored.initialized, true);
  assert.deepEqual([...restored.groups[0].members], ['000001']);
  assert.deepEqual([...restored.current.members], ['600519']);
  restored.seed(['920001']);
  assert.deepEqual([...restored.groups[0].members], ['000001']);
  store.seed(['000001']);
  assert.equal(store.undo(), true);
  assert.deepEqual([...store.groups[0].members], ['000001']);
  assert.deepEqual([...store.current.members], []);
});

test('corrupt grouped settings recover valid legacy data and invalid first-group seed flags cannot erase members', () => {
  for (const payload of ['broken', '[]', JSON.stringify({ version: 2, active: 9, groups: [] })]) {
    const store = new FavoriteGroupStore(memory({ [groupedKey]: payload, [legacyKey]: '["000001"]' }));
    assert.deepEqual([...store.current.members], ['000001']);
  }
  const original = new FavoriteGroupStore(memory()); original.add(['000001']);
  const payload = original.serialize(); payload.initialized = false;
  const restored = new FavoriteGroupStore(memory({ [groupedKey]: JSON.stringify(payload) }));
  restored.seed(['600519']);
  assert.deepEqual([...restored.current.members], ['000001']);
});

test('adding, copying and moving deduplicate within each target, keep other groups independent and support undo', () => {
  const store = new FavoriteGroupStore(memory());
  assert.deepEqual(store.add(['000001', '600519', '000001', 'invalid']), { added: 2, existing: 0 });
  assert.deepEqual(store.add(['000001', '600519']), { added: 0, existing: 2 });
  assert.deepEqual(store.transfer(['000001', '000001'], 1, false), { count: 1, added: 1, existing: 0 });
  assert.deepEqual([...store.current.members], ['000001', '600519']);
  assert.deepEqual(store.transfer(['000001', '600519'], 1, true), { count: 2, added: 1, existing: 1 });
  assert.equal(store.current.members.size, 0);
  assert.deepEqual([...store.groups[1].members], ['000001', '600519']);
  assert.equal(store.undo(), true);
  assert.deepEqual([...store.current.members], ['000001', '600519']);
  assert.deepEqual([...store.groups[1].members], ['000001']);
  assert.equal(store.undo(), false);
  assert.equal(store.remove(['000001', '000001', 'unknown']), 1);
  assert.deepEqual([...store.current.members], ['600519']);
  assert.deepEqual([...store.groups[1].members], ['000001']);
});

test('invalid targets and empty, overlong or duplicate group names leave saved data intact', () => {
  const store = new FavoriteGroupStore(memory()); store.add(['000001']);
  const before = store.serialize();
  for (const value of [-1, 9, 1.5, '1']) assert.throws(() => store.select(value), /请选择/);
  for (const name of ['', ' ', '长'.repeat(21), '自选2']) assert.throws(() => store.rename(name), /组名|名称/);
  for (const target of [0, -1, 9, '2']) assert.throws(() => store.transfer(['000001'], target, true), /其他自选组/);
  assert.deepEqual(store.serialize(), before);
});

test('unavailable browser storage keeps group management usable for the page', () => {
  const store = new FavoriteGroupStore({ getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } });
  store.select(8); store.rename('临时组'); store.add(['000001']);
  assert.equal(store.available, false);
  assert.equal(store.current.name, '临时组');
  assert.deepEqual([...store.current.members], ['000001']);
});

test('mixed codes, names, exchange prefixes, fullwidth separators and whitespace resolve in order and deduplicate', () => {
  const result = resolveFavoriteInput('０００００１，平安银行;600519.SH 贵州茅台\nsz000001\tBJ:920001｜*ST 测试', catalog);
  assert.deepEqual(result.codes, ['000001', '600519', '920001']);
  assert.equal(result.duplicates, 4);
  assert.deepEqual(result.issues, []);
});

test('complete names containing spaces work both alone and beside other stocks', () => {
  const result = resolveFavoriteInput('平安银行 *ST 测试 贵州茅台\n*ST  测试', catalog);
  assert.deepEqual(result.codes, ['000001', '920001', '600519']);
  assert.equal(result.duplicates, 1);
  assert.deepEqual(result.issues, []);
});

test('partial names, unknown codes and wrong exchanges stay unmatched rather than selecting another instrument', () => {
  const result = resolveFavoriteInput('平安，999999，000001.SH，SH000001.SZ，600519，沪深300，index-sh-881001', catalog);
  assert.deepEqual(result.codes, ['600519']);
  assert.equal(result.issues.length, 6);
  assert.match(result.issues[0].reason, /完整名称/);
  assert.match(result.issues[1].reason, /不在当前目录/);
  assert.match(result.issues[2].reason, /市场不匹配/);
  assert.match(result.issues[3].reason, /市场不匹配/);
});

test('ambiguous names report all candidate codes while an explicit code resolves normally', () => {
  const result = resolveFavoriteInput('平安银行 000001', [...catalog, { key: '600000', code: '600000.SH', name: '平安银行' }]);
  assert.deepEqual(result.codes, ['000001']);
  assert.equal(result.issues.length, 1);
  assert.match(result.issues[0].reason, /多只股票/);
  assert.deepEqual(result.issues[0].candidates, ['000001.SZ', '600000.SH']);
});

test('empty inputs and large duplicate batches do not manufacture stock codes', () => {
  assert.deepEqual(resolveFavoriteInput(' ,;\n\t', catalog), { matches: [], codes: [], duplicates: 0, issues: [] });
  const result = resolveFavoriteInput(Array(1000).fill('000001 平安银行').join('\n'), catalog);
  assert.deepEqual(result.codes, ['000001']);
  assert.equal(result.duplicates, 1999);
  assert.deepEqual(result.issues, []);
});

const indexCatalog = [
  { key: 'index-sh-000001', code: '000001.SH', name: '上证指数' },
  { key: 'index-sh-881001', code: '881001.SH', name: '煤炭' },
  { key: 'index-industry-equal-X1000', code: '行业 · 3只', name: '煤炭 · 等权', synthetic: true }
];

test('market index aliases deduplicate across names, markets and identities alongside stocks', () => {
  const index = { key: 'index-sh-880038', name: '创业等权', code: '880038.SH', aliases: ['创业板等权指数', '创业板 等权 指数'] };
  const result = resolveFavoriteInput('平安银行 创业等权 创业板等权指数 880038.SH index-sh-880038 创业板 等权 指数', [...catalog, index]);
  assert.deepEqual(result.codes, ['000001', 'index-sh-880038']);
  assert.equal(result.duplicates, 4);
  assert.deepEqual(result.issues, []);
  const ambiguous = resolveFavoriteInput('创业等权', [...catalog, index, { ...catalog[0], name: index.name }]);
  assert.deepEqual(ambiguous.codes, []);
  assert.match(ambiguous.issues[0].reason, /带市场的代码或对象标识/);
  assert.deepEqual(ambiguous.issues[0].candidates, ['880038.SH', '000001.SZ']);
});

test('mixed stock and index groups persist, transfer and undo without polluting legacy stock settings', () => {
  const storage = memory(), store = new FavoriteGroupStore(storage);
  const keys = ['000001', ...indexCatalog.map(stock => stock.key)];
  assert.deepEqual(store.add([...keys, 'index-sh-000001', 'index-sh-123', 'index-industry-equal-invalid']), { added: 4, existing: 0 });
  assert.deepEqual(JSON.parse(storage.getItem(legacyKey)), ['000001']);
  const restored = new FavoriteGroupStore(storage);
  assert.deepEqual([...restored.current.members], keys);
  restored.transfer(keys.slice(1), 8, true);
  assert.deepEqual([...restored.current.members], ['000001']);
  assert.deepEqual([...restored.groups[8].members], keys.slice(1));
  assert.equal(restored.undo(), true);
  assert.deepEqual([...restored.current.members], keys);
  assert.equal(restored.groups[8].members.size, 0);
  restored.remove(['index-sh-000001']);
  assert.deepEqual([...new FavoriteGroupStore(storage).current.members], keys.filter(key => key !== 'index-sh-000001'));
});

test('index input resolves names, markets and identities while colliding bare codes remain ambiguous', () => {
  const result = resolveFavoriteInput('000001,000001.SH,SZ000001,上证指数,index-sh-881001,煤炭,index-industry-equal-X1000,煤炭 · 等权,881001.SZ', [...catalog, ...indexCatalog]);
  assert.deepEqual(result.codes, ['index-sh-000001', '000001', 'index-sh-881001', 'index-industry-equal-X1000']);
  assert.equal(result.duplicates, 3);
  assert.equal(result.issues.length, 2);
  assert.match(result.issues[0].reason, /代码对应多个对象/);
  assert.deepEqual(result.issues[0].candidates, ['000001', 'index-sh-000001']);
  assert.match(result.issues[1].reason, /市场不匹配/);
  assert.deepEqual(resolveFavoriteInput('000001,上证指数', indexCatalog).codes, ['index-sh-000001']);
});
