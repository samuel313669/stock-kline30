const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const { findPriceGaps, gapContextReferences, gapContextColors: colors } = indicators;
const slots = ['10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00'];
const bar = (i, low = 9, high = low + 1) => ({ date: `2026-01-${String(5 + Math.floor(i / 8)).padStart(2, '0')}`,
  time: slots[i % 8], o: low + .2, c: high - .2, l: low, h: high });

test('gap color settings keep v4/default mode, migrate old preferences and validate span strictly', () => {
  const defaults = indicators.defaults();
  assert.equal(defaults.version, 4); assert.equal(defaults.colorMode, 'previousClose'); assert.equal(defaults.gapColorSpan, 10);
  const { gapColorSpan, ...old } = defaults;
  assert.equal(indicators.normalizeSettings(old).gapColorSpan, 10);
  for (const span of [1, 10, 2400]) {
    const restored = indicators.normalizeSettings(JSON.parse(JSON.stringify({ ...old, colorMode: 'gapContext', gapColorSpan: span })));
    assert.equal(restored.colorMode, 'gapContext'); assert.equal(restored.gapColorSpan, span);
  }
  for (const value of [null, '', '10', 0, -1, 1.5, 2401, NaN, Infinity, false, [], {}]) {
    assert.throws(() => indicators.normalizeSettings({ ...old, gapColorSpan: value }), /1—2400.*整数/);
  }
  assert.ok(indicators.colorModes.includes('gapContext'));
  for (const period of ['30', 'day', 'week', 'month', 'cycle']) assert.equal(indicators.colorLabelsForPeriod(period).gapContext, '跳空缺口');
});

test('shared gap detection uses strict high/low separation and observed neighboring slots across sessions', () => {
  const bars = [bar(0), bar(1, 11), bar(2, 8), bar(3, 9), bar(4, 8)];
  const gaps = findPriceGaps(bars, slots);
  assert.deepEqual(gaps.map(g => [g.i, g.direction, g.lower, g.upper, g.width]), [[1, 'up', 10, 11, 1], [2, 'down', 9, 11, 2]]);
  assert.equal(gaps[0].pct, 10);
  assert.equal(findPriceGaps([bar(3), bar(4, 11)], slots).length, 1, 'lunch break is adjacent');
  assert.equal(findPriceGaps([bar(7), bar(8, 11)], slots).length, 1, 'next observed trading day is adjacent');
  assert.equal(findPriceGaps([bar(0), bar(2, 11)], slots).length, 0, 'missing minute slot does not create a gap');
  assert.equal(findPriceGaps([bar(6), bar(8, 11)], slots).length, 0, 'missing close does not join days');
  assert.equal(findPriceGaps([{ ...bar(0), time: 'bad' }, bar(0, 11)], slots).length, 0);
  for (const invalid of [null, NaN, Infinity, 0, -1]) {
    assert.equal(findPriceGaps([bar(0), { ...bar(1, 11), l: invalid }], slots).length, 0);
    assert.equal(findPriceGaps([{ ...bar(0), h: invalid }, bar(1, 11)], slots).length, 0);
  }
  assert.equal(findPriceGaps([], slots).length, 0);
  assert.equal(findPriceGaps([bar(0)], slots).length, 0);
});

test('context counts actual bars, starts at one on each side and keeps filled gaps and fixed colors', () => {
  const bars = Array.from({ length: 14 }, (_, i) => bar(i, i >= 6 ? 12 : 9));
  const gaps = findPriceGaps(bars, slots).map(gap => ({ ...gap, rank: 1, status: 'filled', filledAt: bars[7] }));
  const refs = gapContextReferences(bars, gaps, { span: 3 });
  assert.deepEqual(refs.map(r => r.distance), [null, null, null, 3, 2, 1, 1, 2, 3, null, null, null, null, null]);
  assert.deepEqual(refs.slice(3, 9).map(r => r.color), [colors.before, colors.before, colors.before, colors.up, colors.up, colors.up]);
  assert.equal(refs[8].gap.status, 'filled', 'range continues after refill');
  const hidden = bars.map((b, i) => ({ ...b, hidden: i === 5 }));
  assert.deepEqual(gapContextReferences(hidden, gaps, { span: 3 }), refs, 'hidden observed bars still count');
  const down = { ...gaps[0], direction: 'down' };
  assert.ok(gapContextReferences(bars, [down], { span: 2400 }).slice(6).every(r => r.color === colors.down));
  assert.equal(gapContextReferences(bars, gaps, { span: 1 })[4].color, colors.inactive);
  assert.deepEqual(gapContextReferences(bars, gaps, { span: 1 }).slice(5, 7).map(r => r.distance), [1, 1]);
  const missingSlot = [bar(0), bar(1, 11), bar(3, 11), bar(4, 11)];
  const observed = gapContextReferences(missingSlot, findPriceGaps(missingSlot, slots), { span: 2 });
  assert.equal(observed.length, 4); assert.equal(observed[2].distance, 2, 'count observed bars across missing slots without fabricating one');
  assert.equal(observed[3].color, colors.inactive);
});

test('overlaps choose the nearest gap and prefer its after range on equal one-based distances', () => {
  const bars = Array.from({ length: 10 }, (_, i) => bar(i));
  const gaps = [{ i: 2, direction: 'up', rank: 2 }, { i: 7, direction: 'down', rank: 1 }];
  const refs = gapContextReferences(bars, gaps.slice().reverse(), { span: 10 });
  assert.equal(refs[3].gap.i, 2); assert.equal(refs[3].color, colors.up);
  assert.equal(refs[4].distance, 3); assert.equal(refs[4].side, 'after'); assert.equal(refs[4].gap.i, 2);
  assert.equal(refs[5].gap.i, 7); assert.equal(refs[5].side, 'before'); assert.equal(refs[5].color, colors.before);
  assert.equal(refs[7].distance, 1); assert.equal(refs[7].color, colors.down);
  assert.equal(gaps[0].rank, 2, 'ranking remains the list ranking');
});

test('only listed gaps inside the window participate; spans clip to boundaries without invented bars', () => {
  const bars = Array.from({ length: 12 }, (_, i) => bar(i));
  const past = { i: 2, direction: 'down' }, current = { i: 5, direction: 'up' }, future = { i: 9, direction: 'down' };
  const refs = gapContextReferences(bars, [past, current, future], { span: 10, startIndex: 4, endIndex: 7 });
  assert.deepEqual(refs.map(r => r.gap?.i ?? null), [null, null, null, null, 5, 5, 5, 5, null, null, null, null]);
  assert.ok(gapContextReferences(bars, [past, future], { span: 10, startIndex: 4, endIndex: 7 }).every(r => r.color === colors.inactive));
  const first = gapContextReferences(bars.slice(0, 6), [current], { span: 2400 });
  assert.equal(first.length, 6); assert.equal(first.at(-1).distance, 1);
  assert.ok(gapContextReferences(bars, []).every(r => r.color === colors.inactive && r.gap === null));
  assert.deepEqual(gapContextReferences([], []), []);
});
