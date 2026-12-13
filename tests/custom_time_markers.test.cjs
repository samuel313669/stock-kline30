const test = require('node:test');
const assert = require('node:assert/strict');
const custom = require('../frontend/custom-time-markers.js');
const marker = (at, extra = {}) => ({ id: 'test-1', at, label: '观察', color: '#bb9af7', key: null, visible: true, ...extra });
const bars = ['10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00'].map(time => ({ date: '2026-01-05', time }));
const project = (at, data = bars, options) => custom.project([marker(at)], data, options)[0];

test('manual marker settings validate dates, IDs, scopes and colors and own their data', () => {
  const original = { ...custom.defaults(), markers: [marker('2026-01-05 10:15')] };
  const normalized = custom.normalize(original);
  original.markers[0].label = 'changed';
  assert.equal(normalized.markers[0].label, '观察');
  assert.deepEqual(custom.normalize(JSON.parse(JSON.stringify(normalized))), normalized);
  for (const at of ['2026-02-29 10:00', '2026-02-31 10:00', '2026-13-01 10:00', '2026-01-05 24:00', '2026-01-05 10:60', '2026-01-05T10:00', '2026-01-05', null]) {
    assert.equal(custom.validAt(at), false);
    assert.throws(() => custom.normalize({ ...original, markers: [marker(at)] }), /有效日期时间/);
  }
  assert.equal(custom.validAt('2024-02-29 09:30'), true);
  for (const patch of [{ key: '<script>' }, { key: undefined }, { color: 'red' }, { color: '#fff;display:none' }, { label: '字'.repeat(101) }, { visible: 1 }, { id: '"bad' }]) {
    assert.throws(() => custom.normalize({ ...original, markers: [marker('2026-01-05 10:00', patch)] }), /自定义时间标记/);
  }
  assert.throws(() => custom.normalize({ ...original, markers: [marker('2026-01-05 10:00'), marker('2026-01-06 10:00')] }), /编号不得重复/);
});

test('minute annotations map to the containing loaded candle with exact close boundaries and no lunch or missing-candle substitution', () => {
  for (const [time, index] of [['09:30', 0], ['09:31', 0], ['10:00', 0], ['10:01', 1], ['11:30', 3], ['13:00', 4], ['15:00', 7]]) {
    const result = project('2026-01-05 ' + time);
    assert.equal(result.index, index, time);
    assert.equal(result.targetAt, '2026-01-05 ' + bars[index].time);
    assert.equal(result.at, '2026-01-05 ' + time, 'original wall-clock time remains available');
  }
  for (const at of ['2026-01-05 09:29', '2026-01-05 12:00', '2026-01-05 15:01', '2026-01-06 10:00']) assert.equal(project(at).index, null);
  assert.equal(project('2026-01-05 10:00', bars.slice(1)).index, null);
  assert.equal(project('2026-01-05 10:15', bars.slice(2)).index, null);
  assert.equal(project('2026-01-05 10:15', []).index, null);
  for (const period of ['5', '15', '60', '120']) {
    const end = 570 + Number(period), time = `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
    assert.equal(project('2026-01-05 09:31', [{ date: '2026-01-05', time }], { period }).index, 0);
  }
});

test('daily, weekly, monthly and cycle annotations project inside their real period without moving to the next available period', () => {
  assert.equal(project('2026-01-05 10:15', [{ date: '2026-01-05', time: '15:00' }], { period: 'day' }).index, 0);
  assert.equal(project('2026-01-04 10:15', [{ date: '2026-01-05', time: '15:00' }], { period: 'day' }).index, null);
  assert.equal(project('2026-01-06 10:15', [{ date: '2026-01-09', time: '15:00' }], { period: 'week' }).index, 0);
  assert.equal(project('2026-01-04 10:15', [{ date: '2026-01-09', time: '15:00' }], { period: 'week' }).index, null);
  assert.equal(project('2026-01-06 10:15', [{ date: '2026-01-30', time: '15:00' }], { period: 'month' }).index, 0);
  const data = [{ date: '2026-01-05', time: '11:00', cycle: { labelStart: '2026-01-05 10:00', end: '2026-01-05 11:00' } },
    { date: '2026-01-06', time: '15:00', cycle: { labelStart: '2026-01-05 11:30', end: '2026-01-06 15:00' } }];
  assert.equal(project('2026-01-05 10:15', data, { period: 'cycle' }).index, 0);
  assert.equal(project('2026-01-05 11:00', data, { period: 'cycle' }).index, 0);
  assert.equal(project('2026-01-05 11:15', data, { period: 'cycle' }).index, null);
  assert.equal(project('2026-01-05 11:45', data, { period: 'cycle' }).index, 1);
});
