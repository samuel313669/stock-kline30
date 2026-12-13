const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');

const modes = ['stageLowBull', 'stageHighBull', 'stageHighBear', 'stageLowBear'];
const slots = ['10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00'];
const bar = i => ({ date: new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10), time: '15:00',
  o: 950, c: i % 2 ? 940 : 960, h: 1000 + i, l: 900 - i, v: 100 });
function refs(bars, mode, options = {}, records = indicators.defaults().records) {
  return indicators.calculateMain(bars, { ...indicators.defaults(), colorMode: mode, records }, { period: 'day', ...options }).references;
}

test('stage modes have the agreed order, v4 storage and independent strict high/low plus body conditions', () => {
  assert.deepEqual(indicators.colorModes.slice(9, 17), [...modes, 'aboveMa', 'regression', 'openingTrend', 'gapContext']);
  for (const mode of modes) {
    const bars = Array.from({ length: 8 }, (_, i) => bar(i));
    const bullish = mode.endsWith('Bull'), type = mode.includes('High') ? 'high' : 'low';
    const result = refs(bars, mode);
    assert.deepEqual(result.map(ref => ref.highlighted), bars.map((b, i) => i >= 3 && (bullish ? b.c > b.o : b.c < b.o)));
    assert.deepEqual(result.map(ref => ref.stageLength), bars.map((_, i) => i));
    assert.equal(indicators.normalizeSettings({ ...indicators.defaults(), colorMode: mode }).version, 4);
    for (const period of ['30', 'day', 'week', 'month', 'cycle']) assert.equal(indicators.colorLabelsForPeriod(period)[mode], indicators.stageColorModes[mode].label);
    bars[4].c = bars[4].o;
    assert.equal(refs(bars, mode)[4].highlighted, false, 'flat candle never matches');
    const hit = bullish ? 6 : 7, field = type === 'high' ? 'h' : 'l';
    bars[hit][field] = bars[hit - 1][field];
    assert.equal(refs(bars, mode)[hit].highlighted, false, 'equal extreme is not a breakout');
  }
});

test('stage ranges set lower bounds and cap actual length independently of background switches and types', () => {
  const bars = Array.from({ length: 490 }, (_, i) => bar(i));
  for (const mode of modes) {
    const type = indicators.stageColorModes[mode].type;
    const records = { ...indicators.defaults().records, enabled: false, types: [],
      priceRanges: { high: { min: 5, max: 9 }, low: { min: 3, max: 480 } } };
    const result = refs(bars, mode, {}, records);
    assert.equal(result[2].highlighted, false);
    assert.equal(result.at(-1).stageLength, records.priceRanges[type].max);
    assert.equal(result.at(-1).stageLimited, false);
    assert.equal(result[4].highlighted, type === 'low' && mode.endsWith('Bull'));
    assert.deepEqual(refs(bars.slice(0, 8), mode, {}, records), result.slice(0, 8), 'future bars cannot alter earlier matches');
    const defaults = refs(bars, mode);
    assert.equal(defaults.at(-1).stageLength, 480);
  }
});

test('invalid OHLC, volume, duplicates and explicit gaps restart the full stage history', () => {
  for (const damage of [b => { b.o = null; }, b => { b.c = NaN; }, b => { b.v = -1; }, b => { b.l = b.h + 1; }]) {
    const bars = Array.from({ length: 10 }, (_, i) => bar(i)); damage(bars[2]);
    const result = refs(bars, 'stageHighBull');
    assert.equal(result[2].stageLength, null);
    assert.equal(result[4].highlighted, false);
    assert.equal(result[6].highlighted, true);
    assert.equal(result[6].stageLength, 3);
  }
  for (const period of ['day', 'week', 'month', 'cycle']) {
    const bars = Array.from({ length: 10 }, (_, i) => bar(i)); bars[3].adjacent = false;
    assert.equal(refs(bars, 'stageHighBull', { period })[4].highlighted, false);
    assert.equal(refs(bars, 'stageHighBull', { period })[6].highlighted, true);
  }
  const bars = Array.from({ length: 10 }, (_, i) => bar(i)); bars[3].date = bars[2].date;
  assert.equal(refs(bars, 'stageHighBear')[3].highlighted, false);
});

test('all minute timeframes, day, week, month and same-day irregular cycles count current-period bars', () => {
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month', 'cycle']) {
    const minutes = Number(period);
    const times = minutes ? [570, 780].flatMap(start => Array.from({ length: 120 / minutes }, (_, i) => start + (i + 1) * minutes))
      .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
    const bars = Array.from({ length: 10 }, (_, i) => ({ ...bar(i),
      date: minutes ? bar(Math.floor(i / times.length)).date : bar(i).date, time: times[i % times.length] }));
    if (period === 'cycle') bars.forEach((b, i) => { b.date = bar(0).date; b.time = slots[i % slots.length]; if (i >= 8) b.date = bar(1).date; });
    for (const mode of modes) {
      const result = refs(bars, mode, { period, times });
      assert.equal(result[6].highlighted, mode.endsWith('Bull'), period + ' ' + mode);
      assert.equal(result[7].highlighted, mode.endsWith('Bear'), period + ' ' + mode);
      assert.equal(result[7].stageLength, 7);
    }
    if (minutes) {
      const missing = bars.filter((_, i) => i !== 2);
      assert.equal(refs(missing, 'stageHighBear', { period, times })[2].highlighted, false);
    }
  }
  const cycles = Array.from({ length: 8 }, (_, i) => ({ ...bar(i), date: bar(0).date, time: slots[i], cycle: { missingCount: i === 2 ? 1 : 0 } }));
  assert.equal(refs(cycles, 'stageHighBull', { period: 'cycle' })[4].highlighted, false);
  assert.equal(refs(cycles, 'stageHighBull', { period: 'cycle' })[6].highlighted, true);
});
