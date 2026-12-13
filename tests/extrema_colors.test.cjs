const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const modes = ['stageHighNewLow', 'stageLowNewHigh', 'priceVolumeLow', 'priceVolumeHigh'];
const bar = (i, low = false) => {
  const p = low ? 10000 - i * 3 : 100 + i * 3;
  return { date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10), time: '15:00',
    o: p, h: p + 1, l: p - 1, c: p, v: low ? 10000 - i : 100 + i };
};
const refs = (bars, mode, settings = {}, options = {}) => indicators.calculateMain(bars,
  { ...indicators.defaults(), colorMode: mode, ...settings }, { period: 'day', ...options }).references;

test('ordered modes migrate v4 settings and reject invalid shared bases', () => {
  assert.equal(indicators.colorModes.length, 44);
  assert.deepEqual(indicators.colorModes.filter(mode => modes.includes(mode)), modes);
  assert.deepEqual(modes.map(mode => indicators.extremaColorModes[mode].color), ['#45c791', '#f16b73', '#45c791', '#f16b73']);
  for (const [key, expected] of [['extremaColorComparison', 'sameField'], ['priceVolumeColorPrice', 'highLow']]) {
    const legacy = indicators.defaults(); delete legacy[key];
    assert.equal(indicators.normalizeSettings(legacy)[key], expected);
    for (const value of [null, false, '', {}, 'wrong']) assert.throws(() => indicators.normalizeSettings({ ...legacy, [key]: value }), /口径/);
  }
  for (const mode of modes) assert.equal(indicators.normalizeSettings({ ...indicators.defaults(), colorMode: mode }).version, 4);
});

test('all bases match strictly without candle direction, with independent range caps and no future input', () => {
  for (const mode of modes) for (const extremaColorComparison of ['sameField', 'crossField']) for (const priceVolumeColorPrice of ['highLow', 'close']) {
    const low = indicators.extremaColorModes[mode].type === 'low';
    const bars = Array.from({ length: 490 }, (_, i) => bar(i, low));
    const settings = { extremaColorComparison, priceVolumeColorPrice, records: { ...indicators.defaults().records, enabled: false, types: [],
      priceRanges: { low: { min: 3, max: 5 }, high: { min: 3, max: 5 } },
      volumeRanges: { volumeLow: { min: 4, max: 7 }, volumeHigh: { min: 4, max: 7 } } } };
    const result = refs(bars, mode, settings);
    assert.deepEqual(result.map(r => r.highlighted), bars.map((_, i) => i >= (mode.startsWith('priceVolume') ? 4 : 3)));
    assert.equal(result.at(-1).priceRecord.length, 5);
    if (mode.startsWith('priceVolume')) assert.equal(result.at(-1).volumeRecord.length, 7);
    assert.deepEqual(refs(bars.slice(0, 8), mode, settings), result.slice(0, 8));
    assert.equal(refs(bars, mode).at(-1).priceRecord.length, 480);
  }
});

test('same-field differs from whole-candle breakout and high/low differs from close', () => {
  const bars = Array.from({ length: 5 }, (_, i) => ({ ...bar(i), o: 100, c: 100, h: 120 - i, l: 80 + i }));
  for (const mode of ['stageHighNewLow', 'stageLowNewHigh']) {
    assert.equal(refs(bars, mode)[4].highlighted, true);
    assert.equal(refs(bars, mode, { extremaColorComparison: 'crossField' })[4].highlighted, false);
  }
  for (const mode of ['priceVolumeLow', 'priceVolumeHigh']) {
    const low = mode.endsWith('Low'), rows = bars.map((b, i) => ({ ...b, h: 120 + i, l: 80 - i, v: low ? 100 - i : 100 + i }));
    assert.equal(refs(rows, mode)[4].highlighted, true);
    const close = refs(rows, mode, { priceVolumeColorPrice: 'close' })[4];
    assert.equal(close.highlighted, false); assert.equal(close.priceRecord.hit, false); assert.equal(close.volumeRecord.hit, true);
    rows[4].v = rows[3].v;
    assert.equal(refs(rows, mode)[4].priceRecord.hit, true);
    assert.equal(refs(rows, mode)[4].volumeRecord.hit, false);
    assert.equal(refs(rows, mode)[4].highlighted, false);
  }
});

test('equal extrema and volume block, zero volume is valid and missing volume restarts history', () => {
  for (const mode of modes) {
    const low = indicators.extremaColorModes[mode].type === 'low';
    const bars = Array.from({ length: 9 }, (_, i) => bar(i, low));
    bars[3] = { ...bars[2], date: bars[3].date };
    assert.equal(refs(bars, mode)[3].highlighted, false);
    for (const invalid of [null, NaN, -1]) {
      const rows = bars.map(b => ({ ...b })); rows[3].v = invalid;
      const result = refs(rows, mode);
      assert.equal(result[3].priceRecord.length, null);
      assert.equal(result[5].highlighted, false);
      assert.equal(result[7].highlighted, true);
    }
  }
  const bars = Array.from({ length: 6 }, (_, i) => bar(i, true)); bars[4].v = bars[5].v = 0;
  assert.equal(refs(bars, 'priceVolumeLow')[4].highlighted, true);
  assert.equal(refs(bars, 'priceVolumeLow')[5].volumeRecord.length, 0);
  assert.equal(refs(bars, 'stageHighNewLow')[5].highlighted, true);
});

test('cross-field equality blocks and 1—2400 bounds apply independently', () => {
  for (const [mode, field, history] of [['stageHighNewLow', 'h', 'l'], ['stageLowNewHigh', 'l', 'h']]) {
    const low = mode.endsWith('Low'), bars = Array.from({ length: 6 }, (_, i) => bar(i, low));
    bars[4][field] = bars[3][history];
    assert.equal(refs(bars, mode, { extremaColorComparison: 'crossField' })[4].priceRecord.length, 0);
  }
  for (const min of [1, 2400]) {
    const records = indicators.defaults().records;
    records.priceRanges.low = { min, max: 2400 }; records.volumeRanges.volumeLow = { min, max: 2400 };
    const result = refs(Array.from({ length: 2402 }, (_, i) => bar(i, true)), 'priceVolumeLow', { records });
    assert.equal(result[min - 1].highlighted, false); assert.equal(result[min].highlighted, true);
    assert.equal(result.at(-1).priceRecord.length, 2400); assert.equal(result.at(-1).volumeRecord.length, 2400);
  }
});

test('every period uses single-bar volume and interruptions restart both histories', () => {
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month', 'cycle']) {
    const n = Number(period), times = n ? [570, 780].flatMap(start => Array.from({ length: 120 / n }, (_, i) => start + (i + 1) * n))
      .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
    const bars = Array.from({ length: 10 }, (_, i) => ({ ...bar(i, true),
      date: n ? bar(Math.floor(i / times.length)).date : bar(i).date, time: times[i % times.length] }));
    const result = refs(bars, 'priceVolumeLow', {}, { period, times });
    assert.equal(result[3].highlighted, true, period);
    assert.equal(result[4].volumeRecord.length, 4);
    const rows = bars.map(b => ({ ...b })); rows[2].adjacent = false;
    assert.equal(refs(rows, 'priceVolumeLow', {}, { period, times })[4].highlighted, false);
    rows[2].cycle = { missingCount: 1 };
    assert.equal(refs(rows, 'priceVolumeLow', {}, { period, times })[5].highlighted, false);
    if (n) assert.equal(refs(bars.filter((_, i) => i !== 2), 'priceVolumeLow', {}, { period, times })[2].priceRecord.length, 0);
  }
});

test('binary stack agrees with a deterministic brute-force oracle for every field and direction', () => {
  let seed = 137;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % 30;
  const bars = Array.from({ length: 1500 }, (_, i) => { const p = 50 + random(); return { ...bar(i), o: p, c: p, h: p + random(), l: p - random(), v: random() }; });
  bars[200].v = null; bars[500].adjacent = false;
  for (const currentField of ['h', 'l', 'c', 'v']) for (const historyField of ['h', 'l', 'c', 'v']) for (const direction of ['low', 'high']) {
    const result = indicators.extremaRecords(bars, { currentField, historyField, direction, range: { min: 3, max: 17 }, period: 'day', times: ['15:00'] });
    let start = 0;
    bars.forEach((b, i) => {
      if (b.adjacent === false) start = i;
      if (b.v === null) { start = i + 1; assert.equal(result[i].length, null); return; }
      let length = 0;
      for (let j = i - 1; j >= start && length < 17; j--) {
        if (direction === 'low' ? b[currentField] >= bars[j][historyField] : b[currentField] <= bars[j][historyField]) break;
        length++;
      }
      assert.equal(result[i].length, length, `${currentField}/${historyField}/${direction}/${i}`);
    });
  }
});

test('invalid prices and duplicate dates interrupt history, while complete same-day cycles count individual segments', () => {
  for (const mode of modes) for (const damage of [b => { b.o = null; }, b => { b.c = NaN; }, b => { b.h = b.l - 1; }, b => { b.l = 0; }]) {
    const low = indicators.extremaColorModes[mode].type === 'low', bars = Array.from({ length: 9 }, (_, i) => bar(i, low));
    damage(bars[2]); const result = refs(bars, mode);
    assert.equal(result[2].priceRecord.length, null); assert.equal(result[5].highlighted, false); assert.equal(result[6].highlighted, true);
  }
  const bars = Array.from({ length: 8 }, (_, i) => bar(i, true)); bars[2].date = bars[1].date;
  assert.equal(refs(bars, 'priceVolumeLow')[2].priceRecord.length, 0);
  const slots = ['10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00'];
  const cycles = bars.map((b, i) => ({ ...b, date: bars[0].date, time: slots[i], cycle: { missingCount: 0 } }));
  assert.equal(refs(cycles, 'priceVolumeLow', {}, { period: 'cycle' })[3].highlighted, true);
  cycles[2].cycle.missingCount = 1;
  assert.equal(refs(cycles, 'priceVolumeLow', {}, { period: 'cycle' })[5].highlighted, false);
  assert.equal(refs(cycles, 'priceVolumeLow', {}, { period: 'cycle' })[6].highlighted, true);
});
