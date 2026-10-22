const { indicators, year, dates, jsonResponse, rangeReturnFixture } = require('./ui-fixture.cjs');

const settingsKey = 'kline30.chart-indicators.v3';
const families = ['volume', 'amount', 'macd', 'kdj', 'rsi', 'wr', 'obv', 'bias', 'dmi',
  'roc', 'mtm', 'trix', 'psy', 'changeAmplitude', 'industryChange', 'industryAmplitude',
  'listBaseline', 'listMacd', 'listChange', 'listAmplitude', 'listThreshold'];
function settingsFor(kinds) {
  let settings = indicators.defaults();
  settings.subPanes.forEach(pane => { pane.visible = false; });
  kinds.forEach((kind, i) => {
    settings = indicators.updateSubPane(settings, i + 1, { subIndicator: kind, visible: true,
      listBaselineDate: dates[0], listPriceStats: { ...indicators.listPriceStatsDefaults(), windows: [1, 2, 3, 4, 5, 6, 7, 8] },
      listThresholdStats: { windows: [1, 2, 3, 4, 5, 6, 7, 8] } });
  });
  settings.records.enabled = false;
  return indicators.activateSubPane(settings, 1);
}
function storageFor(settings) {
  return { [settingsKey]: JSON.stringify(settings), 'kline30.page-preferences.v1': JSON.stringify({
    version: 1, year, stock: '000001', period: 'day', adjustment: 'none', view: 'chart' }) };
}
function fixture({ pendingIndustry = false, emptyIndustry = false } = {}) {
  const tasks = new Map();
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  function fetch(req) {
    if (req.route === '/api/groups') return jsonResponse({ groups: { industry: [
      { id: 'industry:X1234', name: '测试行业', section: '行业', codes: ['000001', '000002'] }
    ], concept: [], board: [], style: [] }, meta: {} });
    if (req.route === '/api/indicator-stats/jobs') {
      const id = 'legend-' + tasks.size; tasks.set(id, req.body);
      return jsonResponse({ id, version: id, status: 'complete' });
    }
    if (req.route === '/api/indicator-stats/query') {
      const body = tasks.get(req.body.version);
      if (body?.consumer === 'industry-breadth') {
        const result = () => jsonResponse({ industry: { id: 'industry:X1234', name: '测试行业' }, memberTotal: 100,
          series: emptyIndustry ? [] : Array.from({ length: 45 }, (_, i) => {
            const date = new Date(Date.UTC(Number(year), 0, 5 + i)).toISOString().slice(0, 10);
            const values = [90, 70, 50, 30, 10];
            const stats = amplitude => ({ eligible: 100, missing: 0, total: 100,
              rates: amplitude ? { amplitude: values } : { up: values, down: values },
              counts: amplitude ? { amplitude: values } : { up: values, down: values } });
            return { point: date + ' 15:00', at: date + ' 15:00', change: stats(false), amplitude: stats(true) };
          }) });
        return pendingIndustry ? pending.then(result) : result();
      }
      if (body?.consumer === 'list-breadth') return jsonResponse({ consumer: 'list-breadth', version: req.body.version,
        kind: body.kind, scopeTotal: body.codes.length, comparisonMode: body.comparisonMode, windows: body.windows || [],
        metric: body.metric, thresholds: body.thresholds, threshold: body.threshold, parameters: { fast: 12, slow: 26, signal: 9 },
        baselineDate: body.baselineDate, calendar: { source: '测试日历' }, coverage: { success: body.codes.length, issues: [] },
        series: body.timeline.map((at, index) => {
          const total = body.codes.length, eligible = index ? total : 0, up = index % 3 === 0 ? 0 : Math.min(1, eligible);
          const counts = { up, down: Math.max(0, eligible - up - (index % 3 === 0 ? 1 : 0)), neutral: index && index % 3 === 0 ? 1 : 0 };
          return { point: at, at, total, eligible, missing: total - eligible, counts,
            rates: Object.fromEntries(Object.entries(counts).map(([key, n]) => [key, eligible ? n / eligible * 100 : null])),
            windows: (body.windows || [null]).map(days => {
              const eligible = days === null || index >= days ? total : 0, one = Math.min(1, eligible);
              const counts = body.kind === 'threshold' ? { greater: one, less: one }
                : body.kind === 'change' ? { up: one, down: eligible - one, neutral: 0 } : { amplitude: eligible };
              return { days, baselineDate: days === null ? body.baselineDate : eligible ? dates[0] : null, total, eligible,
                missing: total - eligible, flat: 0, matched: eligible, below: 0, counts,
                rates: Object.fromEntries(Object.entries(counts).map(([key, n]) => [key, eligible ? n / eligible * 100 : null])) };
            }) };
        }) });
    }
    if (req.route.endsWith('/cancel')) return jsonResponse({ status: 'cancelled' });
    if (/^\/api\/stocks\/\d{6}$/.test(req.route)) return rangeReturnFixture(req).json().then(data => {
      data.bars = data.bars.map((row, i) => [...row.slice(0, 6), i === 2 ? 0 : row[6], i === 3 ? null : i === 2 ? 0 : 100000 + i * 100]);
      return jsonResponse(data);
    });
    return rangeReturnFixture(req);
  }
  return { fetch, release };
}
module.exports = { settingsKey, families, settingsFor, storageFor, fixture };
