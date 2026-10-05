const referenceDataFor = bars => ({ version: 1, signature: 'reference-fixture',
  stockDaily: { name: '测试股票', signature: 'stock-fixture', bars },
  references: { market: { id: 'sz:399001', name: '深证成指', signature: 'market-fixture', bars }, industry: { id: 'sh:881001', name: '测试行业', signature: 'industry-fixture', bars } },
  calendar: bars.map(row => row.date || row[0]) });
module.exports = { referenceDataFor };
