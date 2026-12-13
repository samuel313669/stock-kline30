const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');
const parameters = require('../frontend/indicator-parameters.js');
const modes = ['bullishEngulfing', 'bearishEngulfing', 'stageShock'];
const bar = (i, patch = {}) => ({ date: new Date(Date.UTC(2026, 0, 1 + i)).toISOString().slice(0, 10),
  time: '15:00', o: 100, c: 101, h: 102, l: 99, previousClose: 100, previousPeriodClose: 100, ...patch });
const refs = (bars, mode, patch = {}, options = {}) => indicators.calculateMain(bars,
  { ...indicators.defaults(), colorMode: mode, ...patch }, { period: 'day', ...options }).references;
const shock = (bars, patch = {}, options = {}) => refs(bars, 'stageShock',
  { stageShockColor: { lookback: 1, threshold: 20, followBars: 3, ...patch } }, options);
const wide = i => bar(i, { h: 110, l: 90 });

test('engulfing requires opposite nonflat bodies and strict coverage on at least one endpoint in either basis', () => {
  for (const mode of modes.slice(0, 2)) for (const comparison of ['body', 'range']) {
    const bullish = mode === 'bullishEngulfing';
    const prior = bar(0, { o: bullish ? 110 : 100, c: bullish ? 100 : 110, h: 115, l: 95 });
    for (const [low, high, hit] of [[99, 111, true], [100, 111, true], [99, 110, true], [100, 110, false],
      [101, 111, false], [99, 109, false]]) {
      const current = bar(1, comparison === 'body'
        ? { o: bullish ? low : high, c: bullish ? high : low, h: 116, l: 94 }
        : { o: bullish ? 100 : 110, c: bullish ? 110 : 100, h: high + 5, l: low - 5 });
      const result = refs([prior, current], mode, { engulfingComparison: comparison });
      assert.equal(result[0].highlighted, false);
      assert.equal(result[1].highlighted, hit, mode + '/' + comparison + '/' + low + '/' + high);
      assert.equal(result[1].color, hit ? bullish ? '#f16b73' : '#45c791' : '#91a1b8');
    }
    for (const [o1, c1, o2, c2] of [[110, 100, 111, 99], [100, 110, 99, 111], [100, 100, 99, 111], [110, 100, 100, 100]]) {
      const rows = [bar(0, { o: o1, c: c1, h: 115, l: 95 }), bar(1, { o: o2, c: c2, h: 116, l: 94 })];
      const expected = bullish ? c1 < o1 && c2 > o2 : c1 > o1 && c2 < o2;
      assert.equal(refs(rows, mode, { engulfingComparison: comparison })[1].highlighted, expected);
    }
  }
  const bodyOnly = [bar(0, { o: 110, c: 100, h: 120, l: 90 }), bar(1, { o: 99, c: 111, h: 115, l: 95 })];
  assert.equal(refs(bodyOnly, modes[0])[1].highlighted, true);
  assert.equal(refs(bodyOnly, modes[0], { engulfingComparison: 'range' })[1].highlighted, false);
});

test('shock threshold is inclusive, starts on the next bar, includes M and expires on M+1', () => {
  const rows = [wide(0), bar(1), bar(2, { o: 101, c: 100 }), bar(3, { o: 100, c: 100 }), bar(4)];
  for (const [threshold, hit] of [[20, true], [19.99999, true], [20.00001, false]]) {
    const result = shock(rows, { threshold });
    assert.equal(result[0].triggered, hit); assert.equal(result[0].observing, false);
    assert.deepEqual(result.map(r => r.observing), [false, hit, hit, hit, false]);
    assert.deepEqual(result.map(r => r.color), ['#91a1b8', hit ? '#f16b73' : '#91a1b8', hit ? '#45c791' : '#91a1b8', '#91a1b8', '#91a1b8']);
    assert.equal(result[3].distance, hit ? 3 : null);
  }
  assert.deepEqual(shock(rows, { followBars: 1 }).map(r => r.observing), [false, true, false, false, false]);
});

test('every trigger extends and merges observations; details always use the nearest earlier trigger', () => {
  const rows = Array.from({ length: 9 }, (_, i) => [0, 1, 3].includes(i) ? wide(i) : bar(i));
  const result = shock(rows);
  assert.deepEqual(result.map(r => r.observing), [false, true, true, true, true, true, true, false, false]);
  assert.deepEqual(result.map(r => r.trigger?.index ?? null), [null, 0, 1, 1, 3, 3, 3, null, null]);
  assert.equal(result[1].triggered, true); assert.equal(result[1].highlighted, true);
  assert.equal(result[6].distance, 3); assert.equal(result[4].trigger.amplitudePct, 20);
});

test('N includes the current bar and uses the interval first preceding close', () => {
  const rows = [bar(0, { previousClose: 50, h: 105 }), bar(1, { l: 90 }), bar(2, { h: 110 }), bar(3), bar(4)];
  const result = shock(rows, { lookback: 3, threshold: 40 });
  assert.equal(result[1].amplitudePct, null); assert.equal(result[2].amplitudePct, 40);
  assert.equal(result[2].baseline, 50); assert.equal(result[2].triggered, true);
  assert.equal(result[2].observing, false); assert.equal(result[3].observing, true);
  assert.equal(result[3].trigger.start, rows[0].date + ' 15:00');
  assert.equal(result[3].amplitudePct, 20);
});

test('invalid OHLC, gaps and incomplete cycles reset history and clear observations, with recovery', () => {
  for (const patch of [{ o: null }, { c: NaN }, { l: 0 }, { h: 100 }, { adjacent: false },
    { cycle: { missingCount: 1 } }, { cycle: { actualStart: 'b', start: 'a' } }, { cycle: { actualEnd: 'b', end: 'a' } }]) {
    const rows = [wide(0), bar(1, patch), bar(2), wide(3), bar(4)];
    const result = shock(rows);
    assert.equal(result[1].observing, false); assert.equal(result[2].observing, false);
    assert.equal(result[4].observing, true);
    const pair = [bar(0, { o: 110, c: 100, h: 115, l: 95 }), bar(1, { o: 99, c: 111, h: 116, l: 94, ...patch })];
    assert.equal(refs(pair, modes[0])[1].highlighted, false);
  }
  const rows = Array.from({ length: 6 }, (_, i) => wide(i)); rows[2].o = null;
  const result = shock(rows, { lookback: 2 });
  assert.equal(result[3].amplitudePct, null); assert.equal(result[4].triggered, true);
  assert.equal(result[4].observing, false); assert.equal(result[5].observing, true);
  for (const missing of [null, 0, -1, Infinity]) {
    const result = shock([wide(0), wide(1), bar(2)].map((b, i) => ({ ...b, previousClose: i ? 100 : missing })));
    assert.equal(result[0].triggered, false); assert.match(result[0].reason, /前收/);
    assert.equal(result[1].triggered, true); assert.equal(result[2].observing, true);
  }
  // A missing trigger baseline alone does not cancel a prior observation.
  assert.equal(shock([wide(0), bar(1, { previousClose: null })])[1].observing, true);
});

test('calendar gaps interrupt day/week/month patterns and missing minute slots clear pending follow bars', () => {
  for (const [period, calendar] of [['day', ['2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08']],
    ['week', ['2026-01-02', '2026-01-09', '2026-01-16', '2026-01-23']],
    ['month', ['2026-01-30', '2026-02-27', '2026-03-31', '2026-04-30']]]) {
    const rows = calendar.map((date, i) => wide(i)).map((b, i) => ({ ...b, date: calendar[i] }));
    const result = shock(rows.filter((_, i) => i !== 1), {}, { period, calendar });
    assert.equal(result[1].observing, false);
    if (period !== 'day') assert.equal(result[1].triggered, false);
    rows[0] = { ...rows[0], o: 110, c: 100 }; rows[2] = { ...rows[2], o: 99, c: 111, h: 112 };
    assert.equal(refs(rows.filter((_, i) => i !== 1), modes[0], {}, { period, calendar })[1].highlighted, false);
  }
  const times = ['10:00', '10:30', '11:00', '11:30'];
  const rows = times.map((time, i) => ({ ...wide(0), time }));
  const result = shock(rows.filter((_, i) => i !== 1), { threshold: 19 }, { period: '30', times });
  assert.equal(result[1].triggered, false); assert.equal(result[1].observing, false);
  assert.equal(result[2].triggered, true); assert.equal(result[2].observing, false);
});

test('all periods use full causal price history and ignore volume, sources and subchart filters', () => {
  for (const period of Object.keys(parameters.periodNames)) {
    const n = Number(period), times = n ? [570, 780].flatMap(start => Array.from({ length: 120 / n }, (_, i) => start + (i + 1) * n))
      .map(end => String(Math.floor(end / 60)).padStart(2, '0') + ':' + String(end % 60).padStart(2, '0')) : ['15:00'];
    const rows = Array.from({ length: 60 }, (_, i) => bar(n ? Math.floor(i / times.length) : i, {
      time: times[i % times.length], o: i % 2 ? 100 - i : 110 + i, c: i % 2 ? 110 + i : 100 - i, h: 180, l: 1 }));
    for (const mode of modes) {
      const settings = { stageShockColor: { lookback: 2, threshold: 20, followBars: 3 } }, options = { period, times };
      const result = refs(rows, mode, settings, options);
      assert.ok(result.some(r => r.highlighted), period + '/' + mode);
      assert.deepEqual(refs(rows.slice(0, 20), mode, settings, options), result.slice(0, 20));
      assert.deepEqual(refs(rows.map(b => ({ ...b, v: null, amount: null })), mode, { ...settings,
        colorStyle: 'whole', priceSources: { default: 'low', overrides: {} },
        changeAmplitudeFilter: { change: 10000, amplitude: 10000 } }, options), result);
      const single = shock(rows, {}, options);
      assert.equal(single[1].baseline, n ? rows[0].c : 100);
      if (n) assert.equal(single[times.length].baseline, 100);
    }
  }
});

test('maximum N/M and rolling expiry match an independent direct oracle', () => {
  const rows = Array.from({ length: 12003 }, (_, i) => bar(i)); rows[0].h = 130;
  const maximum = shock(rows, { lookback: 12000, followBars: 12000 });
  assert.equal(maximum[11998].triggered, false); assert.equal(maximum[11999].triggered, true);
  assert.equal(maximum[12000].amplitudePct, 3); assert.equal(maximum[12002].observing, true);
  const long = shock(Array.from({ length: 12002 }, (_, i) => i ? bar(i) : wide(i)), { followBars: 12000 });
  assert.equal(long[12000].observing, true); assert.equal(long[12001].observing, false);
  const sample = Array.from({ length: 500 }, (_, i) => bar(i, { h: 103 + i % 23, l: 99 - i % 7, previousClose: 95 + i % 11 }));
  sample[57].adjacent = false; sample[101].h = null;
  const result = shock(sample, { lookback: 7, threshold: 25, followBars: 9 });
  let start = 0, last = null;
  sample.forEach((b, i) => {
    if (b.adjacent === false || b.h === null) { start = b.h === null ? i + 1 : i; last = null; }
    assert.equal(result[i].trigger?.index ?? null, last !== null && i - last <= 9 ? last : null);
    const window = sample.slice(i - 6, i + 1);
    const amplitude = i - start >= 6 ? (Math.max(...window.map(b => b.h)) - Math.min(...window.map(b => b.l))) / window[0].previousClose * 100 : null;
    assert.equal(result[i].amplitudePct, amplitude);
    if (amplitude !== null && amplitude >= 25) last = i;
  });
});

test('registration appends modes; v4 defaults, legacy migration and validation remain strict', () => {
  assert.deepEqual(indicators.colorModes.slice(-16, -13), modes);
  const old = indicators.defaults(); delete old.stageShockColor; delete old.engulfingComparison;
  const normalized = indicators.normalizeSettings(old);
  assert.equal(normalized.version, 4); assert.equal(normalized.colorMode, 'previousClose');
  assert.equal(normalized.engulfingComparison, 'body'); assert.deepEqual(normalized.stageShockColor, { lookback: 20, threshold: 20, followBars: 10 });
  for (const value of [null, [], false, { lookback: 0 }, { lookback: 1.5 }, { lookback: 12001 }, { threshold: 0 },
    { threshold: NaN }, { threshold: Infinity }, { threshold: -1 }, { followBars: 0 }, { followBars: 12001 }, { followBars: 1.5 }]) {
    assert.throws(() => indicators.normalizeSettings({ ...old, stageShockColor: value }), /阶段剧振/);
  }
  for (const value of [null, [], 'whole', 1]) assert.throws(() => indicators.normalizeSettings({ ...old, engulfingComparison: value }), /包覆口径/);
  assert.equal(indicators.normalizeStageShockColor({ threshold: 1e-8 }).threshold, 1e-8);
  const changed = indicators.defaults(); changed.stageShockColor.lookback = 5;
  assert.equal(indicators.defaults().stageShockColor.lookback, 20);
});
