const test = require('node:test');
const assert = require('node:assert/strict');
const filter = require('../frontend/comparison-filter.js');

function settings(metric, operator, threshold, mode = 'amplitude') {
  const config = filter.defaults();
  config.enabled = true; config.start = '2026-01-05'; config.end = '2026-01-14';
  config[metric] = { ...config[metric], enabled: true, operator, min: operator === 'lt' ? null : threshold,
    max: operator === 'gt' ? null : threshold, ...(metric === 'amplitude' ? { mode } : {}) };
  return filter.validate(config, '2026-10-22');
}

test('strict operators use raw values, exclude equality and support negative returns and every amplitude mode', () => {
  for (const [metric, field, threshold] of [['change', 'returnPct', -4], ...Object.keys(filter.modes).map(mode => ['amplitude', mode, 7])]) {
    const gt = settings(metric, 'gt', threshold, field), lt = settings(metric, 'lt', threshold, field);
    for (const config of [gt, lt]) {
      assert.equal(filter.verdict({ [field]: threshold }, config), 'unmatched');
      assert.equal(filter.verdict({ [field]: null }, config), 'unknown');
      assert.equal(filter.verdict({ [field]: NaN }, config), 'unknown');
    }
    assert.equal(filter.verdict({ [field]: threshold + .0000001 }, gt), 'matched');
    assert.equal(filter.verdict({ [field]: threshold - .0000001 }, gt), 'unmatched');
    assert.equal(filter.verdict({ [field]: threshold - .0000001 }, lt), 'matched');
    assert.equal(filter.verdict({ [field]: threshold + .0000001 }, lt), 'unmatched');
    const range = settings(metric, 'range', threshold, field);
    assert.equal(filter.verdict({ [field]: threshold }, range), 'matched');
  }
});

test('legacy ranges migrate in all settings, inactive bounds clear and invalid active thresholds are rejected', () => {
  const legacy = settings('change', 'range', -4);
  delete legacy.change.operator; delete legacy.amplitude.operator;
  const migrated = filter.validate(legacy);
  assert.equal(migrated.change.operator, 'range'); assert.equal(migrated.amplitude.operator, 'range');
  assert.equal(filter.verdict({ returnPct: -4 }, migrated), 'matched');
  assert.equal(Object.hasOwn(legacy.change, 'operator'), false);
  for (const operator of ['gt', 'lt']) {
    const config = settings('change', operator, -4), active = operator === 'gt' ? 'min' : 'max', inactive = active === 'min' ? 'max' : 'min';
    config.change[inactive] = 99;
    assert.equal(filter.validate(config).change[inactive], null);
    for (const value of [null, NaN, Infinity, -Infinity, '5']) {
      config.change[active] = value;
      assert.throws(() => filter.validate(config));
    }
    const amplitude = settings('amplitude', operator, 0);
    amplitude.amplitude[active] = -1;
    assert.throws(() => filter.validate(amplitude));
  }
  const invalid = settings('change', 'gt', 1); invalid.change.operator = '>=';
  assert.throws(() => filter.validate(invalid));
});

test('mixed strict conditions retain OR and distinguish missing metrics from known failures', () => {
  for (const mode of Object.keys(filter.modes)) {
    const config = settings('change', 'gt', -4);
    config.amplitude = settings('amplitude', 'lt', 7, mode).amplitude;
    assert.equal(filter.verdict({ returnPct: -4, [mode]: 7 }, config), 'unmatched');
    assert.equal(filter.verdict({ returnPct: -3.9999, [mode]: null }, config), 'matched');
    assert.equal(filter.verdict({ returnPct: null, [mode]: 6.9999 }, config), 'matched');
    assert.equal(filter.verdict({ returnPct: -4, [mode]: null }, config), 'unknown');
    assert.equal(filter.verdict({ returnPct: null, [mode]: 7 }, config), 'unknown');
    assert.equal(filter.verdict({ returnPct: -5, [mode]: 8 }, config), 'unmatched');
  }
});
