const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');

test('segments partition signed raw boundaries without rounding and use all valid samples as denominator', () => {
  const values = Object.freeze([0, -0, 2.999999, 3, 5, 7, 10, 11, -2.999999, -3, -5, -7, -10, -12, null, NaN]);
  const stats = indicators.summarizeChangeAmplitude(values, values.map((_, i) => i), true);
  assert.equal(stats.count, 14); assert.equal(stats.missing, 2); assert.equal(stats.flat.count, 2);
  for (const direction of ['up', 'down']) {
    assert.deepEqual(stats.segments[direction].map(row => row.count), [1, 1, 1, 1, 2]);
    assert.ok(Math.abs(stats.segments[direction][0].rate - 100 / 14) < 1e-10);
  }
  assert.equal(stats.segments.up[4].median, 10.5);
  assert.equal(stats.segments.down[4].minimum, -10);
  assert.equal(stats.segments.down[4].maximum, -12);
  assert.equal(stats.segments.down[4].median, -11);
  assert.equal(stats.segments.up[0].maximum, 2.999999);
});

test('empty segments distinguish zero percent from missing and Top segments match retained ties and thresholded columns', () => {
  const stats = indicators.summarizeChangeAmplitude([0], [0], true);
  assert.equal(stats.segments.up[0].rate, 0); assert.equal(stats.segments.up[0].median, null);
  assert.equal(indicators.summarizeChangeAmplitude([null], [0], true).segments.down[4].rate, null);
  const sub = { rawValues: { change: [10, 10, 5, -10, -7, 0, null] }, histogram: [10, 10, null, -10, null, 0, null] };
  const top = indicators.filterChangeAmplitudeTop(sub, { mode: 'both', percent: 10 }, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(top.topStatistics.count, 3);
  assert.equal(top.topStatistics.segments.up[4].count, 2);
  assert.equal(top.topStatistics.segments.down[4].count, 1);
  assert.ok(Math.abs(top.topStatistics.segments.up[4].rate - 200 / 3) < 1e-10);
  assert.equal(indicators.filterChangeAmplitudeTop(sub, { mode: 'off', percent: 10 }, []).topStatistics, null);
});

test('standard industry resolution prefers industry level and deterministically falls back to deepest classification', () => {
  const groups = [{ id: 'industry:X123456', name: '细分', section: '细分行业', codes: ['000001'] },
    { id: 'industry:X1234', name: '标准', section: '行业', codes: ['000001'] },
    { id: 'industry:X1', name: '大类', section: '行业大类', codes: ['000001'] }];
  assert.equal(indicators.resolveIndustry(groups, '000001').name, '标准');
  assert.equal(indicators.resolveIndustry(groups.filter(row => row.section !== '行业'), '000001').name, '细分');
  assert.equal(indicators.resolveIndustry(groups, '000002'), null);
});

test('reference Top independently ranks each source and reason and keeps boundary ties and original candidates', () => {
  const markers = [10, 10, 5, -20, -4, 0].map((change, i) => ({ date: '2026-01-0' + (i + 1), sources: [
    { boardId: 'a', change, amplitude: i + 1, reasons: [...(change > 0 ? ['up'] : change < 0 ? ['down'] : []), 'amplitude'] },
    { boardId: 'b', change: i === 5 ? 50 : 1, amplitude: 0, reasons: ['up'] }
  ] }));
  const before = structuredClone(markers), result = indicators.rankReferenceMarkers(markers, 10);
  assert.deepEqual(markers, before);
  assert.equal(result.filter(row => row.sources.some(source => source.boardId === 'a' && source.reasons.includes('up'))).length, 2);
  assert.deepEqual(result.find(row => row.date === '2026-01-04').sources[0].reasons, ['down']);
  assert.deepEqual(result.find(row => row.date === '2026-01-06').sources[0].reasons, ['amplitude']);
  assert.equal(result.find(row => row.date === '2026-01-06').sources[1].top.rankings.up.total, 6);
  assert.deepEqual(indicators.rankReferenceMarkers([], 10), []);
  for (const percent of [0, -1, 101, NaN]) assert.throws(() => indicators.rankReferenceMarkers(markers, percent), /Top/);
});
