const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const engine = require('../frontend/trading-engine.js');
const parameters = require('../frontend/indicator-parameters.js');
const { referenceDataFor } = require('./trading-fixture.cjs');
const bars = Array.from({ length: 180 }, (_, i) => {
  const c = 20 + Math.sin(i / 4) * 3 + i * .01, o = i ? 20 + Math.sin((i - 1) / 4) * 3 + (i - 1) * .01 : 20;
  return { date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10), time: '15:00', o, h: Math.max(o, c) + .5, l: Math.min(o, c) - .5, c, v: 1000 + i * 10 };
});
const input = (options = {}) => ({ bars, referenceData: referenceDataFor(bars), strategy: engine.template('macd'), period: 'day', options: { depth: 'quick', minimumTrades: 1, riskMode: 'current', ...options } });

test('search compares templates and saved rules with common capital, position, costs and risk without mutating preferences', () => {
  const base = engine.template('macd'), saved = engine.template('ema');
  base.capital = 150000; base.position = 17; base.costs.fee = .1; base.risk.stopLoss = 5;
  saved.position = 100; saved.parameters.dailyParameters.ma.periods = [3, 8];
  const original = JSON.stringify({ base, saved });
  const quick = engine.searchCandidates(base, [saved], { depth: 'quick' });
  const tuned = engine.searchCandidates(base, [saved], { depth: 'tune' });
  assert.ok(quick.length >= 24); assert.ok(tuned.length > quick.length);
  assert.equal(quick[0].source, '当前策略');
  assert.ok(quick.some(row => row.source === '已保存'));
  for (const row of tuned) {
    assert.equal(row.strategy.capital, 150000); assert.equal(row.strategy.position, 17);
    assert.deepEqual(row.strategy.costs, base.costs); assert.equal(row.strategy.risk.stopLoss, 5);
    assert.ok(engine.usedKeys(row.strategy).every(key => engine.catalog(row.strategy).some(output => output.key === key)));
  }
  assert.equal(JSON.stringify({ base, saved }), original);
  const weekly = engine.searchCandidates(base, [], { depth: 'tune' }, 'week');
  assert.ok(weekly.length <= tuned.length);
});

test('current-period overrides are tuned independently and invalid merged periods cannot change operand identities', () => {
  const strategy = engine.template('ma');
  strategy.parameters.periodOverrides['30'] = { ma: { periods: [24, 64] } };
  const candidates = engine.searchCandidates(strategy, [], { depth: 'tune' }, '30');
  assert.deepEqual(candidates[1].strategy.parameters.periodOverrides['30'].ma.periods, [18, 48]);
  assert.deepEqual(candidates[1].strategy.parameters.dailyParameters.ma.periods, [20, 60]);
  assert.deepEqual(parameters.resolveParameters(candidates[1].strategy.parameters, '30').ma.periods, [18, 48]);
  const tiny = engine.template('tripleMa'); tiny.parameters.dailyParameters.ma.periods = [1, 2, 3];
  const rows = engine.searchCandidates(tiny, [], { depth: 'tune' });
  assert.ok(!rows.some(row => row.source === '当前策略' && row.variant === '周期×0.75'));
});

test('balanced tuning varies each used period independently and keeps unrelated timeframes and period identities', () => {
  const strategy = engine.template('ma');
  const original = JSON.stringify(strategy);
  const rows = engine.searchCandidates(strategy).filter(row => row.source === '当前策略');
  assert.deepEqual(rows.map(row => row.strategy.parameters.dailyParameters.ma.periods.join('/')).sort(),
    ['20/60', '15/45', '25/75', '15/60', '25/60', '20/45', '20/75'].sort());
  assert.equal(JSON.stringify(strategy), original);
  strategy.parameters.periodOverrides['30'] = { ma: { periods: [24, 64] } };
  strategy.parameters.periodOverrides.week = { ma: { periods: [3, 8] } };
  const local = engine.searchCandidates(strategy, [], { depth: 'tune' }, '30').filter(row => row.source === '当前策略');
  assert.ok(local.some(row => row.strategy.parameters.periodOverrides['30'].ma.periods.join('/') === '18/64'));
  assert.ok(local.some(row => row.strategy.parameters.periodOverrides['30'].ma.periods.join('/') === '24/48'));
  for (const row of local) {
    assert.deepEqual(row.strategy.parameters.dailyParameters, strategy.parameters.dailyParameters);
    assert.deepEqual(row.strategy.parameters.periodOverrides.week, strategy.parameters.periodOverrides.week);
  }
  const compact = engine.template('ma'); compact.parameters.dailyParameters.ma.periods = [1, 2, 3];
  compact.entry.conditions[0].left = 'sma:1'; compact.entry.conditions[0].right = { series: 'price:c' };
  compact.exit.conditions = [];
  const selected = engine.searchCandidates(compact).filter(row => row.source === '当前策略');
  assert.ok(!selected.some(row => row.variant === '周期×0.75'));
  assert.ok(selected.every(row => row.strategy.parameters.dailyParameters.ma.periods.length === 3));
});

test('individual tuning skips unused smoothing fields and unused regression or array operands', () => {
  const strategy = engine.template('macd');
  strategy.entry.conditions[0].right = { value: 0 }; strategy.exit.conditions[0].right = { value: 0 };
  const macd = engine.searchCandidates(strategy).filter(row => row.source === '当前策略');
  assert.ok(macd.some(row => row.variant.includes('快周期')));
  assert.ok(macd.some(row => row.variant.includes('慢周期')));
  assert.ok(!macd.some(row => row.variant.includes('信号周期')));
  const regression = engine.template('regression');
  regression.entry.conditions = [{ left: 'regression:1', operator: 'gt', right: { series: 'price:c' } }]; regression.exit.conditions = [];
  const rows = engine.searchCandidates(regression).filter(row => row.source === '当前策略');
  assert.ok(rows.some(row => row.variant.includes('回归周期2')));
  assert.ok(!rows.some(row => row.variant.includes('回归周期1')));
});

test('search reuses identical training indicators and keeps the validation cache and later runs separate', () => {
  const calls = [], original = require('../frontend/chart-indicators.js');
  const wrapped = { ...original, sma(values, n) { calls.push({ length: values.length, n, first: values[0] }); return original.sma(values, n); } };
  const context = vm.createContext({ module: { exports: {} }, require: name => name === './chart-indicators.js' ? wrapped : parameters });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../frontend/trading-engine.js'), 'utf8'), context);
  const settings = { ...input({ minimumTrades: 1000 }), strategy: engine.template('ma') };
  const result = context.module.exports.runSearch(settings);
  const occurrences = length => calls.filter(row => row.length === length && row.n === 20 && row.first === bars[0].c).length;
  assert.equal(occurrences(126), 1); assert.equal(occurrences(180), 1);
  assert.equal(result.rows.length, 0);
  context.module.exports.runSearch(settings);
  assert.equal(occurrences(126), 2); assert.equal(occurrences(180), 2);
});

test('ranking uses only training summaries, returns separate validation and replays the exact selected-range baseline', () => {
  const settings = input(), snapshot = JSON.stringify(settings), result = engine.runSearch(settings);
  assert.equal(JSON.stringify(settings), snapshot); assert.equal(result.training.bars, 126); assert.equal(result.validation.bars, 54);
  assert.equal(result.training.end, bars[125].date); assert.equal(result.validation.start, bars[126].date);
  assert.ok(result.eligible > 0); assert.ok(result.rows.length <= 20);
  for (const [i, row] of result.rows.entries()) {
    assert.ok(row.train.closedTrades >= 1);
    assert.equal(row.score, row.train.totalReturn - row.train.maxDrawdown);
    if (i) assert.ok(result.rows[i - 1].score >= row.score);
    const training = engine.runBacktest({ ...settings, bars: bars.slice(0, 126), strategy: row.strategy, start: result.training.start, end: result.training.end });
    const validation = engine.runBacktest({ ...settings, strategy: row.strategy, start: result.validation.start, end: result.validation.end });
    assert.deepEqual(row.train, training.summary); assert.deepEqual(row.validation, validation.summary);
    for (const [summary, first, last] of [[row.train, bars[0], bars[125]], [row.validation, bars[126], bars.at(-1)]]) {
      const expected = (last.c / (first.o * (1 + row.strategy.costs.slippage / 100) * (1 + row.strategy.costs.fee / 100)) - 1) * 100;
      assert.ok(Math.abs(summary.benchmarkReturn - expected) < 1e-8);
      assert.equal(summary.excessReturn, summary.totalReturn - summary.benchmarkReturn);
    }
    assert.ok(validation.trades.every(trade => trade.buyIndex >= 126));
  }
});

test('changing held-out prices cannot change training scores, eligibility or strategy ordering', () => {
  const before = engine.runSearch(input());
  const changed = bars.map((bar, i) => i < 126 ? bar : { ...bar, o: bar.o * 2, h: bar.h * 2, l: bar.l * 2, c: bar.c * 2, v: bar.v * 3 });
  const after = engine.runSearch({ ...input(), bars: changed });
  assert.deepEqual(after.rows.map(row => [row.id, row.score, row.train]), before.rows.map(row => [row.id, row.score, row.train]));
  assert.equal(after.eligible, before.eligible); assert.deepEqual(after.excluded, before.excluded);
  assert.notDeepEqual(after.baseline.validation, before.baseline.validation);
});

test('balanced summaries exactly replay detailed training and validation including volume exits and pending signals', () => {
  const strategy = engine.template('macd');
  strategy.risk.stopLoss = 5; strategy.risk.takeProfit = 8; strategy.risk.volumePeriod = 3; strategy.risk.volumeRecordPeriod = 5;
  strategy.risk.takeEvents.types = ['volumeHigh']; strategy.risk.stopEvents.types = ['volumeBear'];
  const settings = { bars, strategy, period: 'day', start: bars[20].date, end: bars[159].date, options: { depth: 'tune', minimumTrades: 1 } };
  const snapshot = JSON.stringify(settings), result = engine.runSearch(settings);
  assert.ok(result.tested > 75); assert.ok(result.rows.length > 0);
  for (const row of [...result.rows, result.baseline]) {
    const train = engine.runBacktest({ ...settings, bars: bars.filter(bar => bar.date <= result.training.end), strategy: row.strategy, start: result.training.start, end: result.training.end });
    const validation = engine.runBacktest({ ...settings, strategy: row.strategy, start: result.validation.start, end: result.validation.end });
    assert.deepEqual(row.train, train.summary); assert.deepEqual(row.validation, validation.summary);
  }
  assert.equal(JSON.stringify(settings), snapshot);
  const modified = bars.map(bar => bar.date < result.validation.start ? bar : { ...bar, o: bar.o * 2, c: bar.c * 2, h: bar.h * 2, l: bar.l * 2 });
  const changed = engine.runSearch({ ...settings, bars: modified });
  assert.deepEqual(changed.rows.map(row => [row.id, row.score, row.train]), result.rows.map(row => [row.id, row.score, row.train]));
});

test('prepared intraday crossings preserve missing-slot boundaries and summary results for tuned candidates', () => {
  const slots = ['10:00', '10:30', '11:00', '11:30', '13:30', '14:00', '14:30', '15:00'];
  const intraday = bars.slice(0, 100).flatMap((bar, day) => slots.map((time, slot) => {
    const c = bar.c + Math.sin((day * 8 + slot) / 9) * .5;
    return { ...bar, time, o: c, c, h: c + .2, l: c - .2 };
  })).filter((bar, i) => i !== 10 * 8 + 2);
  const settings = { ...input({ depth: 'tune' }), bars: intraday, period: '30' }, result = engine.runSearch(settings);
  assert.ok(result.rows.length > 0);
  for (const row of [...result.rows, result.baseline]) {
    const train = engine.runBacktest({ ...settings, bars: intraday.filter(bar => bar.date <= result.training.end), strategy: row.strategy, start: result.training.start, end: result.training.end });
    const validation = engine.runBacktest({ ...settings, strategy: row.strategy, start: result.validation.start, end: result.validation.end });
    assert.deepEqual(row.train, train.summary); assert.deepEqual(row.validation, validation.summary);
  }
});

test('sorting objectives and filters exclude unqualified strategies without changing the minimum trade rule', () => {
  for (const objective of ['return', 'drawdown']) {
    const result = engine.runSearch(input({ objective, maximumDrawdown: 10 }));
    for (const row of result.rows) {
      assert.ok(row.train.maxDrawdown <= 10); assert.ok(row.train.closedTrades >= 1);
      assert.equal(row.score, objective === 'return' ? row.train.totalReturn : -row.train.maxDrawdown);
    }
    assert.ok(result.rows.every((row, i) => !i || result.rows[i - 1].score >= row.score));
  }
  const empty = engine.runSearch(input({ minimumTrades: 1000 }));
  assert.equal(empty.rows.length, 0); assert.equal(empty.eligible, 0); assert.equal(empty.excluded.trades, empty.tested);
  assert.ok(empty.baseline.validation);
  assert.throws(() => engine.normalizeSearch({ minimumTrades: 0 }), /最少平仓/);
  assert.throws(() => engine.normalizeSearch({ validationPercent: 0 }), /验证行情/);
  assert.throws(() => engine.normalizeSearch({ maximumDrawdown: 0 }), /回撤上限/);
  assert.throws(() => engine.runSearch({ ...input(), bars: bars.slice(0, 9) }), /至少需要10/);
  assert.throws(() => engine.runSearch({ ...input(), start: '2026-02-30' }), /日期/);
  assert.throws(() => engine.runSearch({ ...input(), bars: [...bars].reverse() }), /顺序/);
});

test('rejected parameters account for every tested combination and preserve all filter failures and lower ranks', () => {
  const settings = input({ depth: 'tune' }), snapshot = JSON.stringify(settings), result = engine.runSearch(settings);
  assert.equal(result.rows.length + result.rejected.length, result.tested);
  assert.equal(new Set([...result.rows, ...result.rejected].map(row => row.id)).size, result.tested);
  assert.ok(result.rejected.some(row => row.rejectionReasons.includes('ranking')));
  for (const row of result.rejected) {
    assert.ok(row.strategy); assert.ok(row.parameterSummary);
    if (row.rejectionReasons.includes('ranking')) { assert.ok(row.rank > 20); assert.ok(row.train.closedTrades >= 1); }
    if (row.rejectionReasons.includes('trades')) assert.ok(row.train.closedTrades < result.options.minimumTrades);
  }
  const filtered = engine.runSearch(input({ minimumTrades: 1000, maximumDrawdown: .001 }));
  assert.equal(filtered.rejected.length, filtered.tested); assert.equal(filtered.rows.length, 0);
  assert.ok(filtered.rejected.some(row => row.rejectionReasons.includes('trades') && row.rejectionReasons.includes('drawdown')));
  assert.equal(JSON.stringify(settings), snapshot);
});

test('stop and profit effects replay the disabled controls with unchanged rules, costs and holding limit', () => {
  const strategy = engine.template('ma'); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  strategy.risk.stopLoss = 2; strategy.risk.takeProfit = 3; strategy.risk.maxBars = 9;
  strategy.risk.volumePeriod = 3; strategy.risk.volumeRecordPeriod = 5;
  strategy.risk.takeEvents.types = ['volumeHigh']; strategy.risk.stopEvents.types = ['volumeBear'];
  const snapshot = JSON.stringify(strategy), controlled = engine.runBacktest({ bars, strategy, period: 'day' });
  const disabled = engine.withoutExitControls(strategy), baseline = engine.runBacktest({ bars, strategy: disabled, period: 'day' }), effect = controlled.riskEffect;
  assert.equal(disabled.risk.maxBars, 9); assert.deepEqual(disabled.entry, strategy.entry); assert.deepEqual(disabled.exit, strategy.exit);
  assert.deepEqual(disabled.costs, strategy.costs); assert.equal(disabled.position, strategy.position);
  assert.deepEqual(effect.before, baseline.summary); assert.deepEqual(effect.after, controlled.summary);
  assert.equal(effect.change.totalReturn, controlled.summary.totalReturn - baseline.summary.totalReturn);
  assert.equal(effect.change.maxDrawdown, controlled.summary.maxDrawdown - baseline.summary.maxDrawdown);
  assert.equal(effect.change.profit, controlled.summary.equity - baseline.summary.equity);
  assert.equal(effect.exits.stopLoss, controlled.trades.filter(row => row.status === 'closed' && row.reason.includes('止损')).length);
  assert.equal(effect.exits.takeProfit, controlled.trades.filter(row => row.status === 'closed' && row.reason.includes('止盈')).length);
  assert.ok(effect.exits.stopLoss + effect.exits.takeProfit > 0);
  assert.equal(baseline.riskEffect.enabled, false); assert.deepEqual(baseline.riskEffect.before, baseline.summary);
  assert.equal(JSON.stringify(strategy), snapshot);
});

test('risk effects retain independent training and validation and do not leak held-out prices', () => {
  const strategy = engine.template('ma'); strategy.parameters.dailyParameters.ma.periods = [3, 8]; strategy.risk.stopLoss = 3; strategy.risk.takeProfit = 5;
  const settings = { ...input(), strategy }, result = engine.runSearch(settings), row = result.rows[0];
  for (const [stage, scope] of [['train', result.training], ['validation', result.validation]]) {
    const data = stage === 'train' ? bars.filter(bar => bar.date <= scope.end) : bars;
    const before = engine.runBacktest({ bars: data, strategy: engine.withoutExitControls(row.strategy), period: 'day', start: scope.start, end: scope.end });
    assert.deepEqual(row.riskEffect[stage].before, before.summary);
    assert.deepEqual(row.riskEffect[stage].after, row[stage]);
  }
  const altered = bars.map((bar, i) => i < 126 ? bar : { ...bar, o: bar.o * 2, h: bar.h * 3, l: bar.l, c: bar.c * (i % 2 ? 2.5 : 1.5) });
  const changed = engine.runSearch({ ...settings, bars: altered });
  assert.deepEqual(changed.rows.map(row => [row.id, row.score, row.riskEffect.train]), result.rows.map(row => [row.id, row.score, row.riskEffect.train]));
  assert.notDeepEqual(changed.rows[0].riskEffect.validation, row.riskEffect.validation);
});

test('risk effect counts only executed exits and leaves undefined win-rate changes blank', () => {
  const strategy = engine.template(); strategy.entry.conditions = [{ left: 'price:c', operator: 'gt', right: { value: 0 } }]; strategy.exit.conditions = [];
  const open = engine.runBacktest({ bars, strategy, period: 'day' });
  assert.equal(open.riskEffect.enabled, false); assert.equal(open.riskEffect.change.winRate, null);
  assert.deepEqual(open.exitCounts, { stopLoss: 0, takeProfit: 0 });
  strategy.risk.takeProfit = 1;
  const pending = engine.runBacktest({ bars: bars.slice(0, 2), strategy, period: 'day' });
  assert.equal(pending.trades[0].status, 'open'); assert.ok(pending.signals.some(row => row.type === 'sell' && row.status === 'pending'));
  assert.equal(pending.riskEffect.exits.takeProfit, 0); assert.equal(pending.riskEffect.change.winRate, null);
});

test('risk range grids enumerate decimal steps exactly, support one exit side and reject invalid or excessive ranges', () => {
  const options = { riskMode: 'range', stopLossRange: { min: .1, max: .3, step: .1 }, takeProfitRange: { min: 1, max: 2, step: .4 } };
  const grid = engine.riskGrid(options);
  assert.equal(grid.length, 9);
  assert.deepEqual([...new Set(grid.map(row => row.stopLoss))], [.1, .2, .3]);
  assert.deepEqual([...new Set(grid.map(row => row.takeProfit))], [1, 1.4, 1.8]);
  assert.deepEqual(engine.riskGrid({ ...options, stopLossRange: { enabled: false }, takeProfitRange: { min: 5, max: 5, step: 2 } }), [{ stopLoss: null, takeProfit: 5 }]);
  for (const range of [{ min: 0 }, { min: 5, max: 2 }, { step: 0 }, { max: null }, { step: .001 }, { max: 100 }]) {
    assert.throws(() => engine.riskGrid({ ...options, stopLossRange: range }), /止损范围/);
  }
  assert.throws(() => engine.riskGrid({ ...options, stopLossRange: { enabled: false }, takeProfitRange: { enabled: false } }), /至少启用/);
  assert.throws(() => engine.riskGrid({ ...options, stopLossRange: { min: 1, max: 99, step: .01 } }), /400/);
  const normalized = engine.normalizeSearch(options); normalized.stopLossRange.min = 9;
  assert.equal(options.stopLossRange.min, .1); assert.equal(engine.searchDefaults().stopLossRange.min, 2);
  assert.equal(engine.normalizeSearch({}).riskMode, 'range');
});

test('risk searches rank no-exit and ranged-exit groups independently and replay each tested parameter exactly', () => {
  const strategy = engine.template('ma'); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  strategy.risk.stopLoss = 7; strategy.risk.takeProfit = 15; strategy.risk.maxBars = 9;
  const settings = { ...input({ riskMode: 'range', stopLossRange: { min: 2, max: 4, step: 2 }, takeProfitRange: { min: 3, max: 9, step: 3 } }), strategy };
  const snapshot = JSON.stringify(settings), result = engine.runSearch(settings), all = [...result.rows, ...result.rejected];
  assert.equal(result.riskCombinations, 6); assert.equal(result.tested, result.parameterCombinations * 7);
  assert.equal(all.length, result.tested); assert.equal(new Set(all.map(row => row.id)).size, all.length);
  assert.equal(result.groups.length, 2);
  for (const group of result.groups) {
    const tested = all.filter(row => row.riskGroup === group.key), eligible = tested.filter(row => !row.rejectionReasons || row.rejectionReasons.includes('ranking'));
    assert.equal(group.tested, tested.length); assert.equal(group.eligible, eligible.length);
    const selected = result.rows.filter(row => row.riskGroup === group.key), best = selected.find(row => row.id === group.bestId);
    assert.equal(selected.length, Math.min(20, eligible.length)); assert.equal(best.rank, 1);
    assert.equal(best.score, Math.max(...eligible.map(row => row.score)));
    for (const row of tested) {
      const replay = engine.runBacktest({ bars: bars.slice(0, 126), referenceData: settings.referenceData, strategy: row.strategy, period: 'day' });
      assert.deepEqual(row.train, replay.summary); assert.equal(row.strategy.risk.maxBars, 9);
      if (group.key === 'without') {
        assert.equal(row.strategy.risk.stopLoss, null); assert.equal(row.strategy.risk.takeProfit, null);
        assert.deepEqual(row.strategy.risk.stopEvents.types, []); assert.deepEqual(row.strategy.risk.takeEvents.types, []);
      } else { assert.ok([2, 4].includes(row.strategy.risk.stopLoss)); assert.ok([3, 6, 9].includes(row.strategy.risk.takeProfit)); }
    }
    for (const row of selected) {
      const replay = engine.runBacktest({ bars, strategy: row.strategy, period: 'day', start: result.validation.start });
      assert.deepEqual(row.validation, replay.summary); assert.deepEqual(row.riskEffect.validation, replay.riskEffect);
    }
  }
  assert.equal(result.baseline.strategy.risk.stopLoss, 7); assert.equal(result.baseline.strategy.risk.takeProfit, 15);
  assert.equal(JSON.stringify(settings), snapshot);
});

test('held-out prices cannot select exit thresholds and a disabled range side removes its volume conditions', () => {
  const strategy = engine.template('ma'); strategy.parameters.dailyParameters.ma.periods = [3, 8];
  strategy.risk.stopEvents.types = ['volumeBear']; strategy.risk.takeEvents.types = ['volumeHigh'];
  const settings = { ...input({ riskMode: 'range', stopLossRange: { enabled: false }, takeProfitRange: { min: 3, max: 9, step: 3 } }), strategy };
  const original = engine.runSearch(settings);
  const altered = bars.map((bar, i) => i < 126 ? bar : { ...bar, o: bar.o * 2, h: bar.h * 3, l: bar.l, c: bar.c * (i % 2 ? 2.5 : 1.5) });
  const changed = engine.runSearch({ ...settings, bars: altered });
  assert.deepEqual(changed.groups, original.groups);
  assert.deepEqual(changed.rows.map(row => [row.id, row.score, row.rank, row.riskEffect.train]), original.rows.map(row => [row.id, row.score, row.rank, row.riskEffect.train]));
  assert.deepEqual(changed.rejected.map(row => [row.id, row.score, row.rejectionReasons]), original.rejected.map(row => [row.id, row.score, row.rejectionReasons]));
  const controlled = [...original.rows, ...original.rejected].find(row => row.riskGroup === 'range');
  assert.equal(controlled.strategy.risk.stopLoss, null); assert.deepEqual(controlled.strategy.risk.stopEvents.types, []);
  assert.deepEqual(controlled.strategy.risk.takeEvents.types, ['volumeHigh']);
  assert.notDeepEqual(changed.baseline.validation, original.baseline.validation);
});

test('intraday training and validation split between observed dates and retain only the requested range', () => {
  const intraday = bars.slice(0, 25).flatMap(bar => ['10:00', '10:30'].map(time => ({ ...bar, time })));
  const result = engine.runSearch({ ...input(), bars: intraday, period: '30', start: bars[5].date, end: bars[24].date });
  assert.equal(result.training.start, bars[5].date); assert.equal(result.training.end, bars[18].date);
  assert.equal(result.validation.start, bars[19].date); assert.equal(result.validation.end, bars[24].date);
  assert.equal(result.training.bars, 28); assert.equal(result.validation.bars, 12);
});

test('worker search reports progress and returns the same ranking as the shared synchronous engine', () => {
  const messages = [], context = vm.createContext({ postMessage: message => messages.push(message) });
  context.self = context;
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'frontend', file), 'utf8'), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../frontend/trading-worker.js'), 'utf8'), context);
  context.onmessage({ data: { id: 12, mode: 'search', input: input() } });
  assert.equal(messages.at(-1).id, 12); assert.ok(messages.some(row => row.progress?.stage === '训练'));
  assert.ok(messages.some(row => row.progress?.stage === '验证'));
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1).optimization)), engine.runSearch(input()));
});

test('batch execution evaluates every original strategy over the full selected range and never hides idle strategies', () => {
  const settings = input({ minimumTrades: 1000, maximumDrawdown: .001 }), result = engine.runBatch(settings);
  assert.equal(result.kind, 'batch'); assert.equal(result.tested, Object.keys(engine.templateNames).length + 1); assert.equal(result.rows.length, Object.keys(engine.templateNames).length + 1);
  assert.equal(result.rows.filter(row => row.source === '模板').length, Object.keys(engine.templateNames).length);
  assert.equal(new Set(result.rows.map(row => row.name)).size, Object.keys(engine.templateNames).length);
  for (const row of result.rows) {
    const replay = engine.runBacktest({ ...settings, strategy: row.strategy });
    assert.deepEqual(row.full, replay.summary);
    assert.deepEqual(row.result, replay);
    assert.equal(row.result.curve.length, replay.curve.length);
    assert.equal(row.score, row.full.totalReturn - row.full.maxDrawdown);
  }
  const noMovement = bars.map(bar => ({ ...bar, o: 20, h: 20, l: 20, c: 20, v: 1000 }));
  const flat = engine.runBatch({ ...settings, bars: noMovement });
  assert.equal(flat.rows.length, Object.keys(engine.templateNames).length + 1); assert.ok(flat.rows.some(row => row.full.closedTrades === 0 && row.full.winRate === null));
  const messages = [], context = vm.createContext({ postMessage: message => messages.push(message) }); context.self = context;
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'frontend', file), 'utf8'), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../frontend/trading-worker.js'), 'utf8'), context);
  context.onmessage({ data: { id: 14, mode: 'batch', input: settings } });
  assert.ok(messages.some(row => row.progress?.stage === '批量回测'));
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1).optimization)), result);
});

test('direction batch pairs every original with swapped rules using the same range, settings and worker calculations', () => {
  const settings = { ...input(), includeReverse: true }, snapshot = JSON.stringify(settings), result = engine.runBatch(settings);
  assert.equal(result.includeReverse, true); assert.equal(result.tested, (Object.keys(engine.templateNames).length + 1) * 2); assert.deepEqual(result.directionSkipped, []);
  assert.equal(new Set(result.rows.map(row => row.id)).size, (Object.keys(engine.templateNames).length + 1) * 2);
  for (const reverse of result.rows.filter(row => row.direction === 'reverse')) {
    const original = result.rows.find(row => row.id === reverse.pairId);
    assert.equal(original.direction, 'original'); assert.match(reverse.name, / · 反向$/);
    assert.deepEqual(reverse.strategy.entry, original.strategy.exit); assert.deepEqual(reverse.strategy.exit, original.strategy.entry);
    for (const key of ['parameters', 'capital', 'position', 'costs', 'risk']) assert.deepEqual(reverse.strategy[key], original.strategy[key]);
    assert.equal(reverse.result.start, original.result.start); assert.equal(reverse.result.end, original.result.end);
    assert.deepEqual(reverse.result, engine.runBacktest({ ...settings, strategy: reverse.strategy }));
  }
  assert.equal(JSON.stringify(settings), snapshot);
  const messages = [], context = vm.createContext({ postMessage: message => messages.push(message) }); context.self = context;
  context.importScripts = (...files) => files.forEach(file => vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'frontend', file), 'utf8'), context));
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../frontend/trading-worker.js'), 'utf8'), context);
  context.onmessage({ data: { id: 15, mode: 'batch', input: settings } });
  assert.ok(messages.some(row => row.progress?.stage === '正反向测试'));
  assert.deepEqual(JSON.parse(JSON.stringify(messages.at(-1).optimization)), result);
});

test('direction batch keeps original no-exit strategies, explains missing reverse rules and bounds annotated names', () => {
  const settings = input(), saved = engine.template('ema'); settings.strategy.exit.conditions = []; saved.exit.conditions = [];
  saved.name = '长'.repeat(50);
  const result = engine.runBatch({ ...settings, saved: [saved], includeReverse: true });
  assert.equal(result.tested, (Object.keys(engine.templateNames).length + 1) * 2); assert.equal(result.directionSkipped.length, 2);
  assert.ok(result.directionSkipped.every(row => row.reason.includes('没有卖出条件')));
  for (const row of result.directionSkipped) assert.ok(result.rows.some(candidate => candidate.id === row.id && candidate.direction === 'original'));
  saved.exit = engine.template('ema').exit;
  const complete = engine.runBatch({ ...settings, saved: [saved], includeReverse: true });
  assert.equal(complete.tested, (Object.keys(engine.templateNames).length + 1) * 2 + 1); assert.ok(complete.rows.every(row => row.strategy.name.length <= 50));
  assert.throws(() => engine.runBatch({ ...settings, includeReverse: 'true' }), /方向测试选项无效/);
});

test('direction results keep each original before its reverse and rank pairs by the better score for every objective', () => {
  const saved = engine.template('ma'); saved.name = '同参数保存策略';
  const idle = engine.template('ema'); idle.exit.conditions = []; idle.name = '无卖出条件';
  for (const objective of Object.keys(engine.searchObjectives)) {
    const result = engine.runBatch({ ...input(), objective, saved: [saved, idle], includeReverse: true });
    const pairs = new Map(); let previous = Infinity;
    for (const [i, row] of result.rows.entries()) {
      if (row.direction === 'reverse') {
        assert.equal(result.rows[i - 1]?.direction, 'original'); assert.equal(result.rows[i - 1]?.pairId, row.pairId);
      }
      if (!pairs.has(row.pairId)) pairs.set(row.pairId, []);
      pairs.get(row.pairId).push(row);
    }
    for (const pair of pairs.values()) {
      const score = Math.max(...pair.map(row => row.score));
      assert.ok(score <= previous); previous = score;
      assert.equal(pair[0].direction, 'original');
      assert.equal(pair.length, pair[0].strategy.exit.conditions.length ? 2 : 1);
    }
    assert.equal(pairs.size, Object.keys(engine.templateNames).length + 3); assert.equal(result.tested, (Object.keys(engine.templateNames).length + 3) * 2 - 1);
  }
});
