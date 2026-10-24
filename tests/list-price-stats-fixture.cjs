const { indicators, jsonResponse, allTimeframesFixture } = require('./ui-fixture.cjs');

function storage(alias = false) {
  let settings = indicators.defaults();
  settings = indicators.updateSubPane(settings, 3, { subIndicator: 'listChange', visible: true });
  settings = indicators.updateSubPane(settings, 4, { subIndicator: 'listAmplitude', visible: true });
  if (alias) settings = indicators.updateSubPane(settings, 6, { subIndicator: 'listChange', visible: true });
  settings.subPanes[0].visible = false;
  return { 'kline30.chart-indicators.v3': JSON.stringify(settings),
    'kline30.page-preferences.v1': JSON.stringify({ version: 1, stock: '000001', period: 'day', adjustment: 'none' }) };
}
function data(body, version) {
  return { consumer: 'list-breadth', version, kind: body.kind, period: body.period, scopeTotal: body.codes.length,
    comparisonMode: body.comparisonMode, windows: body.windows || [], threshold: body.threshold, baselineDate: body.baselineDate,
    calendar: { source: '上证指数', fallback: false }, coverage: { success: body.codes.length, issues: [] },
    series: body.timeline.map((at, index) => ({ point: at, at,
      windows: (body.windows || [null]).map(days => {
        const eligible = days === null || index >= days ? body.codes.length : 0;
        const up = body.kind === 'change' && eligible ? 1 : 0, down = body.kind === 'change' ? eligible - up : 0;
        const matched = body.threshold > 5 ? 0 : eligible;
        const counts = body.kind === 'change' ? { up: matched ? up : 0, down: matched ? down : 0, neutral: 0 } : { amplitude: matched };
        return { days, baselineDate: days === null ? body.baselineDate : index >= days ? body.timeline[index - days].slice(0, 10) : null,
          total: body.codes.length, eligible, missing: body.codes.length - eligible, matched, below: eligible - matched, flat: 0, counts,
          rates: Object.fromEntries(Object.entries(counts).map(([key, n]) => [key, eligible ? n / eligible * 100 : null])) };
      }) })) };
}
function fixture() {
  const tasks = new Map();
  return req => {
    if (req.route === '/api/indicator-stats/jobs' && req.body.consumer === 'list-breadth') {
      const id = 'price-' + tasks.size; tasks.set(id, req.body); return jsonResponse({ id, version: id, status: 'complete' });
    }
    if (req.route === '/api/indicator-stats/query' && req.body.consumer === 'list-breadth') return jsonResponse(data(tasks.get(req.body.version), req.body.version));
    if (req.route.endsWith('/cancel')) return jsonResponse({ status: 'cancelled' });
    return allTimeframesFixture(req);
  };
}

module.exports = { storage, data, fixture };
