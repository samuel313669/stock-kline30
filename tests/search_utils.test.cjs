const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeSearch, matchesPinyin, matchesSearch } = require('../frontend/search-utils.js');
const fixtures = require('./search-pinyin-fixtures.json');

function expanded(sources) {
  return sources.flatMap(source => source.reduce((rows, readings) => rows.flatMap(row => readings.map(reading => [...row, reading])), [[]])
    .flatMap(row => [row.join(''), row.map(reading => reading[0]).join('')]));
}

test('dynamic full-pinyin and initial matches agree with all enumerated combinations', () => {
  for (const fixture of fixtures) {
    const values = expanded(fixture.sources), queries = new Set(fixture.no);
    for (const value of values) for (let start = 0; start < value.length; start++) {
      for (let end = start + 1; end <= value.length; end++) queries.add(value.slice(start, end));
    }
    for (const query of queries) assert.equal(matchesPinyin(fixture.sources, query), values.some(value => value.includes(query)), fixture.name + '/' + query);
    for (const query of fixture.yes) assert.equal(matchesPinyin(fixture.sources, query), true, fixture.name + '/' + query);
    for (const query of fixture.no) assert.equal(matchesPinyin(fixture.sources, query), false, fixture.name + '/' + query);
  }
});

test('long names retain every alternative, with queries longer than 32 bits and no splicing', () => {
  const sources = [Array.from({ length: 128 }, () => ['chang', 'zhang'])];
  for (const query of ['chang'.repeat(128), 'zhangchang'.repeat(64), 'cz'.repeat(64)]) assert.equal(matchesPinyin(sources, query), true);
  assert.equal(matchesPinyin(sources, 'chang'.repeat(127) + 'zz'), false);
  assert.equal(matchesPinyin([[['chang', 'zhang']]], 'changzhang'), false);
  const readings = [[Array.from({ length: 40 }, (_, i) => 'a' + i)]];
  assert.equal(matchesPinyin(readings, 'a39'), true);
  assert.equal(matchesPinyin(readings, 'a0a39'), false);
});

test('search preserves legacy names, aliases, codes, phrase keys and normalized Latin digits', () => {
  const item = { name: '长鑫科技', code: '688001.SH', aliases: ['原名'], searchKeys: ['zhangxinkeji', 'zxkj'], searchPinyin: fixtures[0].sources };
  for (const query of ['长鑫', '688001.SH', '原名', 'cxkj', 'ＺＸＫＪ', "chang xin’ke-ji"]) assert.equal(matchesSearch(item, normalizeSearch(query)), true, query);
  const oldItem = { ...item }; delete oldItem.searchPinyin;
  assert.equal(matchesSearch(oldItem, 'zxkj'), true);
  assert.equal(matchesSearch(oldItem, 'cxkj'), false);
  assert.equal(matchesSearch({ name: '军工ETF', searchKeys: ['jgetf', 'jungongetf'] }, normalizeSearch('ＪＧＥＴＦ')), true);
  assert.equal(matchesSearch({ name: '科创50', searchKeys: ['kc50'] }, normalizeSearch('ＫＣ５０')), true);
  assert.equal(matchesSearch({ name: '重庆银行', searchKeys: ['chongqingyinhang', 'cqyh'] }, 'chongqingyinhang'), true);
  assert.equal(matchesSearch({ name: '*ＳＴ长安', searchPinyin: fixtures[3].sources }, 'stca'), true);
  assert.equal(matchesSearch({ name: '无代码', code: null }, 'null'), false);
  assert.equal(matchesSearch(item, ''), true);
});
