const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const modes = Object.keys(indicators.priceLevelColorModes);
const date = i => new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10);
const bar = (c, i, extra = {}) => ({ date: date(i), time: '15:00', o: c, h: c + 1, l: c - 1, c, v: 100, ...extra });
const levels = (lookback = 7, confirmation = 1) => ({ ...indicators.priceLevelDefaults(), lookback, confirmation });
const refs = (bars, mode, priceLevels = levels(), context = {}) => indicators.calculateMain(bars,
  { ...indicators.defaults(), colorMode: mode, priceLevels }, { period: 'day', ...context }).references;
const history = () => [10, 9, 7, 9, 11, 10, 9].map((c, i) => bar(c, i));

test('four independent modes preserve defaults, migrate, validate and name every period', () => {
  assert.deepEqual(modes, ['supportBreakdown', 'bottomBreakdown', 'resistanceBreakout', 'topBreakout']);
  assert.deepEqual(indicators.colorModes.slice(-20, -16), modes);
  assert.equal(indicators.defaults().colorMode, 'previousClose');
  for (const mode of modes) {
    const legacy = { ...indicators.defaults(), colorMode: mode }; delete legacy.priceLevels;
    assert.deepEqual(indicators.normalizeSettings(legacy).priceLevels, indicators.priceLevelDefaults());
    for (const period of ['30', 'day', 'week', 'month', 'cycle']) {
      assert.equal(indicators.colorLabelsForPeriod(period)[mode], indicators.priceLevelColorModes[mode].label);
      assert.match(indicators.colorNamesForPeriod(period)[mode], /上一根.*不随幅度加深/);
    }
  }
});

test('strict close comparisons cover hits, equality, wick-only crossing, gaps and every candle direction', () => {
  for (const mode of modes) {
    const spec = indicators.priceLevelColorModes[mode], down = spec.direction === 'down', value = down ? 6 : 12;
    for (const close of [value - 1, value, value + 1]) for (const opening of [close - .2, close, close + .2]) {
      const rows = [...history(), bar(close, 7, { o: opening, h: Math.max(opening, close) + 3, l: Math.min(opening, close) - 3 })];
      const result = refs(rows, mode);
      assert.equal(result[6].highlighted, false);
      assert.match(result[6].reason, /历史不足7根/);
      assert.equal(result[7].value, value);
      assert.equal(result[7].comparisonValue, close);
      assert.equal(result[7].referenceDate, date(6));
      assert.equal(result[7].referenceTime, '15:00');
      assert.equal(result[7].reason, null);
      assert.equal(result[7].highlighted, down ? close < value : close > value);
      assert.equal(result[7].fixedColor, down ? '#45c791' : '#f16b73');
      // Including the current extreme would prevent the bottom/top modes from ever matching.
      if (mode === 'bottomBreakdown') assert.notEqual(result[7].value, Math.min(...rows.map(b => b.l)));
      if (mode === 'topBreakout') assert.notEqual(result[7].value, Math.max(...rows.map(b => b.h)));
    }
    const close = down ? value - 1 : value + 1;
    const gap = bar(close, 7, { o: close + (down ? .2 : -.2), h: close + .5, l: close - .5 });
    assert.ok(down ? gap.h < history().at(-1).l : gap.l > history().at(-1).h);
    assert.equal(refs([...history(), gap], mode).at(-1).highlighted, true);
  }
});

test('no pivot means no substitute; support and resistance use the nearest confirmed price at the previous close', () => {
  for (const mode of modes) {
    const rows = Array.from({ length: 8 }, (_, i) => bar(10, i)), result = refs(rows, mode).at(-1);
    assert.equal(result.highlighted, false);
    assert.equal(result.value, mode === 'bottomBreakdown' ? 9 : mode === 'topBreakout' ? 11 : null);
    assert.equal(result.reason, mode === 'supportBreakdown' ? '无合格已确认波段低点'
      : mode === 'resistanceBreakout' ? '无合格已确认波段高点' : null);
  }
  const rows = [10, 9, 7, 9, 11, 10, 9, 10, 13, 11, 10, 11, 12, 11, 10, 8].map((c, i) => bar(c, i));
  assert.equal(refs(rows, 'supportBreakdown', levels(15)).at(-1).value, 9);
  assert.equal(refs(rows, 'bottomBreakdown', levels(15)).at(-1).value, 6);
  rows[15] = bar(13, 15);
  assert.equal(refs(rows, 'resistanceBreakout', levels(15)).at(-1).value, 12);
  assert.equal(refs(rows, 'topBreakout', levels(15)).at(-1).value, 14);
});

test('current invalid data, incomplete cycles and past interruptions stay gray until the full reference window recovers', () => {
  const damage = [b => { b.o = null; }, b => { b.c = NaN; }, b => { b.h = b.l - 1; },
    b => { b.l = 0; }, b => { b.cycle = { missingCount: 1 }; }, b => { b.time = '12:00'; }];
  for (const mode of modes) for (const change of damage) {
    const rows = [...history(), ...Array.from({ length: 10 }, (_, i) => bar(10, i + 7))];
    change(rows[7]);
    const result = refs(rows, mode);
    for (let i = 7; i < 15; i++) { assert.equal(result[i].highlighted, false); assert.ok(result[i].reason, mode + '/' + i); }
    assert.doesNotMatch(result[15].reason || '', /无效行情|缺失|不完整/);
  }
  for (const current of [null, undefined]) {
    const result = indicators.priceLevelColorReferences([...history(), current], 'topBreakout', levels(), { period: 'day' }).at(-1);
    assert.equal(result.highlighted, false); assert.match(result.reason, /本根行情无效/);
  }
  const rows = [...history(), ...Array.from({ length: 10 }, (_, i) => bar(10, i + 7))]; rows[7].adjacent = false;
  const result = refs(rows, 'bottomBreakdown');
  assert.match(result[7].reason, /不连续/);
  for (let i = 8; i < 14; i++) assert.ok(result[i].reason);
  assert.equal(result[14].reason, null); // The gap before the first reference bar no longer matters.
});

test('known calendar gaps reach calculate and calculateMain, including the current edge and explicit adjacency', () => {
  const calendar = Array.from({ length: 30 }, (_, i) => date(i));
  const rows = [...history(), bar(5, 8)];
  for (const calculate of [indicators.calculate, indicators.calculateMain]) for (const adjacent of [undefined, true, false]) {
    rows[7].adjacent = adjacent;
    const settings = { ...indicators.defaults(), colorMode: 'bottomBreakdown', priceLevels: levels() };
    const result = calculate(rows, settings, { period: 'day', calendar }).references.at(-1);
    assert.equal(result.value, 6); assert.equal(result.highlighted, false); assert.match(result.reason, /缺失交易日/);
  }
  delete rows[7].adjacent;
  assert.equal(refs(rows, 'bottomBreakdown').at(-1).highlighted, true); // No inferred missing trading day without a calendar.
  const missingInside = [0, 1, 2, 4, 5, 6, 7, 8].map((d, i) => bar(i === 7 ? 5 : history()[i % 7].c, d, { adjacent: true }));
  assert.match(refs(missingInside, 'bottomBreakdown', levels(), { calendar }).at(-1).reason, /缺失交易日/);
});

test('all minute periods detect missing slots, including across lunch and day boundaries; long periods count bars', () => {
  for (const period of ['5', '15', '30', '60', '120', 'day', 'week', 'month', 'cycle']) {
    const n = Number(period), times = n ? [570, 780].flatMap(start => Array.from({ length: 120 / n }, (_, i) => start + (i + 1) * n))
      .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
    const rows = Array.from({ length: Math.max(20, times.length * 3) }, (_, i) => bar(history()[i % 7].c, n ? Math.floor(i / times.length) : i,
      { time: times[i % times.length], ...(period === 'cycle' ? { cycle: { missingCount: 0 } } : {}) }));
    for (const mode of modes) {
      const result = refs(rows, mode, levels(), { times, period });
      assert.equal(result[7].reason, null, period + '/' + mode);
      if (n) for (const missingIndex of [6, times.length + times.length / 2 - 1, times.length * 2 - 1]) {
        const missing = rows.filter((_, i) => i !== missingIndex);
        assert.match(refs(missing, mode, levels(), { times, period })[missingIndex].reason, /缺失.*时段/);
      }
    }
    if (period === 'cycle') {
      rows.forEach(b => { b.date = date(0); }); // Multiple complete segments on one day.
      rows.forEach((b, i) => { b.time = String(i).padStart(2, '0') + ':00'; });
      assert.equal(refs(rows, 'bottomBreakdown', levels(), { period })[7].reason, null);
      rows[7].cycle.missingCount = 1;
      assert.match(refs(rows, 'bottomBreakdown', levels(), { period })[7].reason, /涨跌段不完整/);
    }
  }
});

test('confirmation never uses the current bar or future bars; shared calculator survives parameter changes and display toggles', () => {
  const rows = Array.from({ length: 140 }, (_, i) => bar(10 + Math.sin(i * .7) * 3, i));
  const at = indicators.createPriceLevelCalculator(rows), context = { priceLevelCalculator: at };
  for (const mode of modes) for (const settings of [levels(7, 1), levels(9, 3), levels(120, 3), levels(7, 1)]) {
    const result = refs(rows, mode, settings, context);
    assert.deepEqual(refs(rows, mode, { ...settings, enabled: false, visible: { support: false, resistance: false, bottom: false, top: false } }, context), result);
    for (const count of [7, 8, 12, 40, 121]) assert.deepEqual(refs(rows.slice(0, count), mode, settings), result.slice(0, count));
    for (let i = settings.lookback; i < rows.length; i++) assert.equal(result[i].value, at(i - 1, settings).values[indicators.priceLevelColorModes[mode].level]);
  }
  const lows = [9, 9, 9, 9, 8, 7, 6, 1, 6, 7, 8, .5];
  const delayed = lows.map((l, i) => bar(i === 11 ? 5 : 10, i, { l, h: 20 }));
  const result = refs(delayed, 'supportBreakdown', levels(7, 3));
  assert.equal(result[10].value, null); assert.equal(result[11].value, 1);
});
