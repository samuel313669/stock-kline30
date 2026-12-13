const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');

const dates = ['2025-12-30', '2025-12-31', '2026-01-05', '2026-01-05', '2026-01-09', '2026-01-12', '2026-01-13', '2026-01-14'];
const bars = dates.map((date, i) => ({ date, time: i === 3 ? '10:30' : '10:00' }));
const context = { dates: [...new Set(dates)], priorFiveReturns: { '2026-01-05': { returnPct: -2.5, reason: null } } };
const change = (threshold = 0) => {
  const values = [8, -8, 5, 4, -6, 6, null, 0];
  return { id: 'changeAmplitude', rawValues: { change: values }, histogram: values.map(value => Number.isFinite(value) && Math.abs(value) >= threshold ? value : null) };
};
const annotate = (raw, indices, mode = 'both', percent = 100, times = ['10:00', '10:30']) => {
  const filtered = indicators.filterChangeAmplitudeTop(raw, { mode, percent }, indices);
  return indicators.annotateTopSignals(bars, raw, filtered, times, context).signalAnnotations;
};

test('previous signal crosses the visible boundary and directions; observed days skip suspension and same day is zero', () => {
  const raw = change(), snapshot = structuredClone(raw), signals = annotate(raw, [2, 3, 4, 5]);
  assert.equal(signals[0], null);
  assert.equal(signals[2].previousIndex, 1);
  assert.equal(signals[2].gapDays, 1);
  assert.equal(signals[3].previousIndex, 2);
  assert.equal(signals[3].gapDays, 0);
  assert.equal(signals[4].previousIndex, 3);
  assert.equal(signals[4].gapDays, 1);
  assert.equal(signals[5].previousIndex, 4);
  assert.equal(signals[2].priorFiveReturn, -2.5);
  assert.equal(signals[4].priorFiveReturn, null);
  assert.match(signals[4].priorFiveReason, /缺少/);
  assert.deepEqual(raw, snapshot);
});

test('historical matching uses current cutoff, threshold, selected times and direction', () => {
  const signals = annotate(change(), [2, 3, 4, 5], 'both', 10);
  assert.equal(signals[2], null);
  assert.equal(signals[4].previousIndex, 1);
  assert.equal(signals[4].gapDays, 2);
  const threshold = annotate(change(6), [2, 3, 4, 5]);
  assert.equal(threshold[4].previousIndex, 1);
  const hidden = bars.map(bar => ({ ...bar })); hidden[1].time = '15:00';
  const raw = change(), filtered = indicators.filterChangeAmplitudeTop(raw, { mode: 'both', percent: 100 }, [2, 4, 5]);
  const selected = indicators.annotateTopSignals(hidden, raw, filtered, ['10:00'], context).signalAnnotations;
  assert.equal(selected[2].previousIndex, 0);
  assert.equal(selected[2].gapDays, 2);
  assert.equal(annotate(change(), [2, 3, 4, 5], 'up')[2].previousIndex, 0);
});

test('empty Top directions never turn historical samples into signals and off removes annotations', () => {
  const signals = annotate(change(), [4], 'both');
  assert.equal(signals[4].previousIndex, 1, 'historical positive samples have no current positive cutoff');
  assert.deepEqual(annotate(change(), [2, 3, 4], 'off'), []);
  const first = annotate(change(), [0])[0];
  assert.equal(first.gapDays, null);
  assert.match(first.gapReason, /无此前信号/);
});

test('range signals union independent series once per candle, including hidden history and cutoff ties', () => {
  const series = (key, values) => ({ key, values });
  const raw = { id: 'rangeReturn', dailyHistogram: series('dailyReturn', [9, -9, 0, 0, 0, 4, null, 0]),
    histograms: [series('rangeReturn5', [0, 0, 7, 7, -7, 7, null, 0]), series('rangeReturn9', [0, 0, 0, 0, -10, 8, null, 0])] };
  const filtered = indicators.filterRangeReturnTop(raw, { mode: 'both', percent: 50 }, [3, 4, 5]);
  const annotated = indicators.annotateTopSignals(bars, raw, filtered, ['10:00', '10:30'], context);
  assert.equal(annotated.signalAnnotations[3].previousIndex, 2);
  assert.equal(annotated.signalAnnotations[3].gapDays, 0);
  assert.equal(annotated.signalAnnotations[4].previousIndex, 3);
  assert.equal(annotated.signalAnnotations[5].previousIndex, 4);
  assert.equal(annotated.signalAnnotations.filter(Boolean).length, 3);
  assert.deepEqual(raw.histograms[0].values, [0, 0, 7, 7, -7, 7, null, 0]);
});

test('independent amplitude Top annotates retained signals and carries forward daily endpoints', () => {
  const values = [1, 2, 7, 8, 9, 10, 11, 12];
  const raw = { id: 'changeAmplitude', rawValues: { change: values, amplitude: values }, histogram: values,
    lines: [{ values }] };
  const filtered = indicators.filterChangeAmplitudeTop(raw, { mode: 'off', percent: 50 }, [0, 1, 2, 3], {
    change: { enabled: false, percent: 50, rank: 'max', group: 'separate' },
    amplitude: { enabled: true, percent: 50, rank: 'min' }
  });
  const forward = { 1: { days: 1, targetDate: '2025-12-31', returnPct: -3, reason: null } };
  const annotated = indicators.annotateTopSignals(bars, raw, filtered, ['10:00', '10:30'], {
    ...context, forwardReturns: { [dates[0]]: forward }
  });
  assert.deepEqual(annotated.signalAnnotations.flatMap((signal, i) => signal ? [i] : []), [0, 1]);
  assert.deepEqual(annotated.signalAnnotations[0].forwardReturns, forward);
  assert.deepEqual(annotated.signalAnnotations[1].forwardReturns, {});
});
