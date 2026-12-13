const test = require('node:test');
const assert = require('node:assert/strict');
const indicators = require('../frontend/chart-indicators.js');

test('old preferences add independent threshold defaults without enabling panes', () => {
  const legacy = indicators.defaults();
  delete legacy.listThresholdStats;
  for (const pane of legacy.subPanes) delete pane.listThresholdStats;
  const restored = indicators.normalizeSettings(legacy);
  assert.deepEqual(restored.subPanes.map(pane => pane.visible), legacy.subPanes.map(pane => pane.visible));
  assert.deepEqual(restored.listThresholdStats, { metric: 'change', comparisonMode: 'relative', windows: [1, 3, 6, 10, 20],
    change: { greater: 5, less: -5 }, amplitude: { greater: 7, less: 7 } });
  restored.subPanes[0].listThresholdStats.change.greater = 9;
  restored.subPanes[0].listThresholdStats.windows.push(30);
  assert.equal(restored.subPanes[1].listThresholdStats.change.greater, 5);
  assert.equal(restored.subPanes[1].listThresholdStats.windows.length, 5);
});

test('threshold configuration survives all nine panes, active mirrors and JSON restoration', () => {
  let settings = indicators.defaults();
  for (let n = 1; n <= 9; n++) settings = indicators.updateSubPane(settings, n, { subIndicator: 'listThreshold', visible: true,
    listThresholdStats: { metric: n % 2 ? 'change' : 'amplitude', comparisonMode: n === 9 ? 'fixed' : 'relative', windows: [20, n],
      change: { greater: n, less: -n }, amplitude: { greater: n * 2, less: n * 3 } }, listBaselineDate: '2026-01-05' });
  settings = indicators.activateSubPane(settings, 9);
  const restored = indicators.activateSubPane(indicators.normalizeSettings(JSON.parse(JSON.stringify(settings))), 9);
  assert.equal(restored.listThresholdStats.change.less, -9);
  assert.deepEqual(restored.subPanes[3].listThresholdStats.windows, [4, 20]);
  assert.equal(restored.subPanes[3].listThresholdStats.amplitude.less, 12);
  assert.deepEqual(indicators.calculateSub([], restored.subPanes[8], { period: 'day' }).bounds, [-100, 100]);
});

test('threshold normalization validates finite signed changes, nonnegative amplitudes and window bounds', () => {
  assert.deepEqual(indicators.normalizeListThresholdStats({ change: { greater: -500.5 } }).change, { greater: -500.5, less: -5 });
  assert.equal(indicators.normalizeListThresholdStats({ amplitude: { greater: 500 } }).amplitude.greater, 500);
  for (const patch of [null, { metric: 'bad' }, { comparisonMode: 'bad' }, { windows: [] }, { windows: [1, 1] },
    { windows: [3841] }, { windows: Array.from({ length: 9 }, (_, i) => i + 1) }, { windows: [1.5] },
    { change: { greater: NaN } }, { change: { less: Infinity } }, { change: { greater: '5' } },
    { amplitude: { greater: -1 } }, { amplitude: { less: -1 } }, { amplitude: [] }]) {
    assert.throws(() => indicators.normalizeListThresholdStats(patch), /列表|阈值|振幅/);
  }
});
