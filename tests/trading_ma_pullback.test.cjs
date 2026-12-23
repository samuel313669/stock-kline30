const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const parameters = require('../frontend/indicator-parameters.js');
const indicators = require('../frontend/chart-indicators.js');
const engine = require('../frontend/trading-engine.js');
const { waitFor } = require('./ui-fixture.cjs');

const barsFor = prices => prices.map((c, i) => ({
  i,
  date: new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10),
  time: '15:00',
  o: c,
  h: c + 0.2,
  l: c - 0.2,
  c,
  v: 1000 + i,
  previousClose: i ? prices[i - 1] : c
}));

function pullbackSeriesPrices() {
  const closes = Array.from({ length: 70 }, (_, i) => 10 + i * 0.12);
  closes.push(17.10, 16.65);
  for (let j = 0; j < 13; j++) closes.push(17.20 + j * 0.15);
  closes.push(18.00, 17.15, 17.50, 17.80, 18.10);
  return closes;
}

test('indicator-parameters validates maPullback ordering and resolves across timeframes', () => {
  const defaults = parameters.defaults();
  assert.deepEqual(defaults.maPullback, { fast: 5, mid: 10, trend: 60, slopeDays: 1, nearPct: 1, belowPct: 0 });
  assert.throws(() => parameters.normalizeGroup('maPullback', { fast: 10, mid: 10, trend: 60, slopeDays: 1, nearPct: 1, belowPct: 0 }, 250), /快线周期＜回踩线周期＜趋势线周期/);
  assert.throws(() => parameters.normalizeGroup('maPullback', { fast: 5, mid: 60, trend: 60, slopeDays: 1, nearPct: 1, belowPct: 0 }, 250), /快线周期＜回踩线周期＜趋势线周期/);

  const weekly = parameters.resolveParameters({ dailyParameters: defaults, periodOverrides: {} }, 'week');
  assert.ok(weekly.maPullback.fast < weekly.maPullback.mid && weekly.maPullback.mid < weekly.maPullback.trend);
});

test('ma60UpMa5Pullback10 template registers, triggers causally and computes signalWindowStats', () => {
  assert.equal(engine.templateNames.ma60UpMa5Pullback10, 'MA60向上·5日回踩10日');
  assert.ok(engine.templateGroups['均线与趋势'].includes('ma60UpMa5Pullback10'));
  assert.ok(engine.templateDescriptions.ma60UpMa5Pullback10.includes('60日均线向上'));

  const strategy = engine.template('ma60UpMa5Pullback10');

  const prices = pullbackSeriesPrices();
  const bars = barsFor(prices);
  const res = engine.runBacktest({ bars, strategy, period: 'day' });
  const buys = res.signals.filter(s => s.type === 'buy');
  assert.ok(buys.length >= 1, 'should generate at least one buy signal');
  assert.equal(buys[0].index, 70);

  // Prefix invariance check
  const prefix = engine.runBacktest({ bars: bars.slice(0, 71), strategy, period: 'day' });
  assert.equal(prefix.signals.filter(s => s.type === 'buy')[0].index, 70);

  // Falling MA60 must not trigger
  const falling = barsFor(Array.from({ length: 90 }, (_, i) => 30 - i * 0.1));
  const resDown = engine.runBacktest({ bars: falling, strategy, period: 'day' });
  assert.equal(resDown.signals.filter(s => s.type === 'buy').length, 0);

  // Verify signalWindowStats math for buy signal at index 70
  const stats = res.signalWindowStats;
  assert.equal(stats.totalSignals, buys.length);
  const firstRow = stats.rows[0];
  assert.equal(firstRow.recent10.status, 'valid');
  const expectedR10 = (prices[70] / prices[60] - 1) * 100;
  assert.ok(Math.abs(firstRow.recent10.returnPct - expectedR10) < 1e-8);
  for (let k = 1; k <= 10; k++) {
    const fw = firstRow.forward[String(k)];
    assert.equal(fw.status, 'valid');
    assert.ok(Math.abs(fw.returnPct - (prices[70 + k] / prices[70] - 1) * 100) < 1e-8);
  }
  assert.ok(stats.summary.forward['1'].valid >= 1);
  assert.ok(Number.isFinite(stats.summary.recent10.mean));
});

test('createStrategySignals scans, displays timeline + T+1..T+10 stats, validates drafts and cancels cleanly', async t => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const { window } = dom;
  const root = window.document.getElementById('root');
  window.eval(fs.readFileSync(path.join(__dirname, '../frontend/strategy-signals.js'), 'utf8'));

  const makeHorizon = val => ({ valid: val === null ? 0 : 1, pending: val === null ? 1 : 0, missing: 0, up: val > 0 ? 1 : 0, down: val < 0 ? 1 : 0, flat: val === 0 ? 1 : 0, upRate: val === null ? null : val > 0 ? 100 : 0, mean: val, median: val, min: val, max: val });
  const makeSummary = (r10, f1, f10) => ({
    totalEvents: 1,
    uniqueStocks: 1,
    tradingDays: 2,
    activeDays: 2,
    recent10: makeHorizon(r10),
    forward: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1), makeHorizon(i === 0 ? f1 : i === 9 ? f10 : 1.5)]))
  });

  const timeline = [
    { date: '2026-12-01', count: 3, eligible: 100, ratePct: 3.0, recent10: makeHorizon(2.5), forward: makeSummary(2.5, 1.2, 4.5).forward },
    { date: '2026-12-02', count: 5, eligible: 100, ratePct: 5.0, recent10: makeHorizon(-1.5), forward: makeSummary(-1.5, -0.8, 3.2).forward }
  ];

  const requests = [];
  let jobCounter = 0;
  let holdJob = null;
  const opened = [];

  const panel = window.createStrategySignals({
    root,
    getAdjustment: () => 'qfq',
    openStock: key => opened.push(key),
    request: async (route, options = {}) => {
      requests.push({ route, ...options });
      if (route === '/api/strategy-signals/jobs') {
        const id = 'sig-' + (++jobCounter);
        if (holdJob) return await holdJob.promise;
        return { id, status: 'running', total: 100, processed: 0, hits: 0 };
      }
      if (route.endsWith('/cancel')) return { status: 'cancelled' };
      if (route.includes('/events')) {
        const u = new URL(route, 'http://localhost');
        const date = u.searchParams.get('date');
        const isDay1 = date === '2026-12-01';
        return {
          date,
          total: isDay1 ? 3 : 5,
          offset: 0,
          limit: 100,
          summary: {
            totalEvents: isDay1 ? 3 : 5,
            recent10: makeHorizon(isDay1 ? 2.5 : -1.5),
            forward: makeSummary(isDay1 ? 2.5 : -1.5, isDay1 ? 1.2 : -0.8, isDay1 ? 4.5 : 3.2).forward
          },
          rows: [{
            date: date === 'all' ? '2026-12-02' : date,
            key: isDay1 ? '600000' : '000001',
            code: isDay1 ? '600000.SH' : '000001.SZ',
            name: isDay1 ? '浦发银行' : '平安银行',
            close: 10.5,
            maFast: 10.45,
            maMid: 10.4,
            maTrend: 9.8,
            gapPct: 0.48,
            recent10: { status: 'valid', returnPct: isDay1 ? 2.5 : -1.5, startDate: '2026-11-17', endDate: date },
            forward: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [String(i + 1),
              i >= 8 && !isDay1 ? { days: i + 1, status: 'pending', returnPct: null } : { days: i + 1, status: 'valid', returnPct: isDay1 ? 1.2 : -0.8, targetDate: '2026-12-10' }]))
          }]
        };
      }
      return {
        id: 'sig-1',
        status: 'complete',
        algorithmVersion: 1,
        meta: { strategy: 'ma60_up_ma5_pullback_ma10', params: { fast: 5, mid: 10, trend: 60, nearPct: 1, belowPct: 0 }, startDate: '2026-12-01', endDate: '2026-12-02', scanned: 100, excluded: 2 },
        overall: makeSummary(0.5, 0.2, 3.85),
        timeline,
        defaultDate: '2026-12-02'
      };
    }
  });

  const $ = sel => root.querySelector(sel);

  // Invalid draft preserves inputs and shows inline error without firing request
  $('[data-sig-fast]').value = '15';
  $('[data-sig-mid]').value = '10';
  $('[data-sig-form]').dispatchEvent(new window.Event('submit', { cancelable: true }));
  assert.equal($('[data-sig-error]').hidden, false);
  assert.match($('[data-sig-error]').textContent, /快线＜回踩线＜趋势线/);
  assert.equal($('[data-sig-fast]').value, '15');
  assert.equal(requests.length, 0);

  // Restore valid fast and run scan
  $('[data-sig-fast]').value = '5';
  $('[data-sig-form]').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await waitFor(() => !$('[data-sig-results]').hidden && $('[data-sig-events-body]').textContent.includes('平安银行'));

  assert.equal($('[data-sig-error]').hidden, true);
  assert.equal(root.querySelectorAll('.sig-bar-group').length, 2);
  assert.equal(root.querySelectorAll('[data-sig-horizon-body] tr').length, 11);
  assert.match($('[data-sig-horizon-body]').textContent, /近10日/);
  assert.match($('[data-sig-horizon-body]').textContent, /T\+10/);
  assert.match($('[data-sig-events-body]').textContent, /未到期/);

  // Click first bar (2026-12-01) and switch to selected day summary
  root.querySelector('[data-sig-date="2026-12-01"]').dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
  await waitFor(() => $('[data-sig-events-body]').textContent.includes('浦发银行'));
  $('[data-sig-stats-mode="selected"]').click();
  assert.match($('[data-sig-horizon-note]').textContent, /2026-12-01/);
  assert.match($('[data-sig-horizon-body]').textContent, /\+2\.50%/);

  // Click stock link
  $('[data-sig-open-stock="600000"]').click();
  assert.deepEqual(opened, ['600000']);

  // Stale / cancel guard: start new scan while pending, cancel it, resolve late promise -> previous completed results stay intact
  let resolveLate;
  holdJob = { promise: new Promise(resolve => { resolveLate = resolve; }) };
  $('[data-sig-form]').dispatchEvent(new window.Event('submit', { cancelable: true }));
  await waitFor(() => !$('[data-sig-cancel]').disabled);
  $('[data-sig-cancel]').click();
  resolveLate({ id: 'sig-2', status: 'running', total: 100, processed: 0, hits: 0 });
  await new Promise(r => setTimeout(r, 20));
  assert.match($('[data-sig-status]').textContent, /取消/);
  assert.match($('[data-sig-events-body]').textContent, /浦发银行/);

  panel.deactivate();
});
