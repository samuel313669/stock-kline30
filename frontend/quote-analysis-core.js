/* Local quote consumer of the chart formulas and established state rules. */
(() => {
  "use strict";
  const core = typeof module !== "undefined" ? require("./indicator-stats-core.js") : globalThis.KlineIndicatorStats;
  const chart = typeof module !== "undefined" ? require("./chart-indicators.js") : globalThis.KlineIndicators;
  const params = typeof module !== "undefined" ? require("./indicator-parameters.js") : globalThis.KlineIndicatorParameters;
  const windows = [1, 3, 7, 13, 23, 37];
  const catalogs = new Map();
  const forMetric = (raw, kind) => ({ ...raw, ...(raw.quoteParameters?.[kind] || {}) });
  function chartValues(id, bars, settings, chipRows = [], initial = {}) {
    const values = { ...initial }, kind = id.split(":")[0], end = bars.length - 1;
    if (Object.hasOwn(chart.subNames, kind)) {
      const sub = chart.calculateSub(bars, { ...settings, subIndicator: kind }, { period: "day", times: ["15:00"] });
      for (const line of sub.lines) values[line.label] = line.values[end] ?? null;
      if (sub.histogram) values["柱值"] = sub.rawValues?.change?.[end] ?? sub.histogram[end] ?? null;
      if (sub.rawValues?.amplitude) values["振幅"] = sub.rawValues.amplitude[end] ?? null;
      if (kind === "volume") values["成交量"] = bars[end]?.v ?? null;
      if (kind === "amount") values["成交额"] = bars[end]?.amount ?? null;
    } else if (Object.hasOwn(chart.overlayNames, kind)) {
      const data = chart.calculate(bars, { ...settings, overlays: [kind] }, { period: "day", times: ["15:00"], includeSub: false, chipRows });
      for (const line of data.overlays) values[line.label] = line.values[end] ?? null;
    }
    return values;
  }
  function catalog(parameters = {}) {
    const identity = JSON.stringify(parameters);
    if (catalogs.has(identity)) return catalogs.get(identity);
    const description = core.catalog(parameters, "day", core.lookbackChoices);
    const metricCatalogs = new Map();
    for (const kind of Object.keys(parameters.quoteParameters || {})) metricCatalogs.set(kind, core.catalog(forMetric(parameters, kind), "day", core.lookbackChoices));
    const metrics = description.metrics.filter(metric => !metricCatalogs.has(metric.id.split(":")[0])).map(metric => ({ ...metric, stateApplicable: true }));
    for (const [kind, described] of metricCatalogs) metrics.push(...described.metrics.filter(metric => metric.id.split(":")[0] === kind).map(metric => ({ ...metric, stateApplicable: true })));
    for (const id of ["atr", "volume", "amount", "changeAmplitude", "chipCost"]) {
      metrics.push({ id, name: chart.subNames[id] || chart.overlayNames[id], group: "数值指标", states: [],
        stateApplicable: false, rule: "不适用：没有既定多空规则。" + (id === "chipCost" ? "仅读取已有本地筹码结果。" : ""),
        priceSource: params.priceSummary(parameters, id) });
    }
    const settings = chart.normalizeSettings({ ...chart.defaults(), ...parameters });
    const schema = core.calculate({ bars: [], parameters: settings, period: "day", lookbacks: core.lookbackChoices });
    for (const metric of metrics) {
      const specific = chart.normalizeSettings({ ...settings, ...forMetric(parameters, metric.id.split(":")[0]) });
      const values = metricCatalogs.has(metric.id.split(":")[0]) ? core.calculate({ bars: [], parameters: specific, period: "day", lookbacks: core.lookbackChoices, metricIds: [metric.id] }).values[metric.id] : schema.values[metric.id];
      metric.valueFields = Object.keys(chartValues(metric.id, [], specific, [], values));
      metric.stateFields = metric.stateApplicable ? ["state", "days", "start", "end", "changePct", "amplitude"] : [];
    }
    const result = { ...description, metrics, windows, version: 1 };
    catalogs.set(identity, result);
    if (catalogs.size > 16) catalogs.delete(catalogs.keys().next().value);
    return result;
  }
  const closeValid = bar => !!bar && Number.isFinite(bar.c) && bar.c > 0;
  function range(bars, start, end, includeBody = false) {
    const baseline = bars[start - 1]?.c, slice = bars.slice(start, end + 1);
    if (start < 0 || !slice.length) return null;
    const baselineValid = Number.isFinite(baseline) && baseline > 0;
    const bodyChangePct = includeBody ? chart.bodyChanges(slice, slice.length).at(-1) ?? null : null;
    const changePct = baselineValid && slice.every(closeValid) ? (bars[end].c / baseline - 1) * 100 : null;
    const pricePct = price => baselineValid && Number.isFinite(price) && price > 0 ? (price / baseline - 1) * 100 : null;
    const openPct = pricePct(slice[0].o);
    const highPct = slice.every(bar => Number.isFinite(bar.h) && bar.h > 0) ? pricePct(Math.max(...slice.map(bar => bar.h))) : null;
    const lowPct = slice.every(bar => Number.isFinite(bar.l) && bar.l > 0) ? pricePct(Math.min(...slice.map(bar => bar.l))) : null;
    const amplitude = baselineValid && slice.every(bar => Number.isFinite(bar.h) && Number.isFinite(bar.l) && bar.l > 0 && bar.h >= bar.l)
      ? (Math.max(...slice.map(bar => bar.h)) - Math.min(...slice.map(bar => bar.l))) / baseline * 100 : null;
    if ([changePct, bodyChangePct, openPct, highPct, lowPct, amplitude].every(value => value === null)) return null;
    return { start: bars[start].date, end: bars[end].date, changePct, ...(includeBody ? { bodyChangePct } : {}), openPct, highPct, lowPct, amplitude };
  }
  function streak(bars, end = bars.length - 1) {
    if (end < 0) return null;
    let direction = 0, days = 0, start = end;
    for (let i = end; i > 0; i--) {
      if (!closeValid(bars[i]) || !closeValid(bars[i - 1])) break;
      const delta = bars[i].c - bars[i - 1].c;
      const sign = Math.abs(delta) <= 1e-10 * Math.max(1, bars[i].c, bars[i - 1].c) ? 0 : Math.sign(delta);
      if (sign && direction && sign !== direction) break;
      if (sign) { direction = sign; days++; start = i; }
    }
    if (!direction) return null;
    return { direction: direction > 0 ? "连涨" : "连跌", days, ...range(bars, start, end),
      flatContinuation: end > 0 && Math.abs(bars[end].c - bars[end - 1].c) <= 1e-10 * Math.max(1, bars[end].c) };
  }
  function calculate({ bars = [], parameters = {}, metricIds = ["macd"], fields = ["windows", "streak", "indicators"], chipRows = [] }) {
    const description = catalog(parameters), end = bars.length - 1, missing = {}, result = { missing };
    const noteWindow = (key, value, label) => {
      if (!value) missing["window:" + key] = label + "行情不足或必要开收盘价／因子缺失；不向更早日期补齐。";
      else {
        for (const field of ["changePct", "amplitude"]) if (value[field] === null) missing[`window:${key}:${field}`] = "窗口所需的前收、收盘／高低价或必要因子缺失。";
        if (value.bodyChangePct === null) missing[`window:${key}:bodyChangePct`] = "窗口首根开盘价、末根收盘价或必要因子缺失／无效。";
        if (value.openPct === null) missing[`window:${key}:openPct`] = "窗口首根开盘价、前收或必要因子缺失。";
        if (value.highPct === null) missing[`window:${key}:highPct`] = "窗口最高价、前收或必要因子缺失。";
        if (value.lowPct === null) missing[`window:${key}:lowPct`] = "窗口最低价、前收或必要因子缺失。";
      }
    };
    if (fields.includes("windows")) {
      result.windows = {};
      for (const n of windows) {
        result.windows[n] = end >= n - 1 ? range(bars, end - n + 1, end, true) : null;
        noteWindow(n, result.windows[n], "窗口或首日");
      }
      result.windows.prev = end >= 1 ? range(bars, end - 1, end - 1, true) : null;
      noteWindow("prev", result.windows.prev, "前一交易日或其");
    }
    if (fields.includes("streak")) {
      const current = streak(bars, end), previous = end >= 1 ? streak(bars, end - 1) : null;
      result.streak = current;
      result.streakPrev = previous;
      if (!current) missing.streak = "缺少连续有效行情／因子，或缺口之后尚无涨跌方向。";
      else if (current.amplitude === null) missing["streak:amplitude"] = "连续段高低价缺失，无法计算振幅。";
      if (!previous) missing["streak:prev"] = "昨日缺少连续有效行情／因子，或缺口之后尚无涨跌方向。";
      else if (previous.amplitude === null) missing["streak:prev:amplitude"] = "昨日连续段高低价缺失，无法计算振幅。";
    }
    if (fields.includes("indicators")) {
      const settings = chart.normalizeSettings({ ...chart.defaults(), ...parameters });
      const computed = core.calculate({ bars, parameters: settings, period: "day", lookbacks: core.lookbackChoices, metricIds });
      result.indicators = {};
      for (const metric of description.metrics.filter(item => metricIds.includes(item.id))) {
        const id = metric.id, kind = id.split(":")[0], specific = chart.normalizeSettings({ ...settings, ...forMetric(parameters, kind) });
        const data = parameters.quoteParameters?.[kind] ? core.calculate({ bars, parameters: specific, period: "day", lookbacks: core.lookbackChoices, metricIds: [id] }) : computed;
        const codes = data.states[id], values = chartValues(id, bars, specific, chipRows, data.values[id]);
        const current = codes?.[end] || 0, b = core.bits;
        const stateOf = code => !(code & b.ready) ? null : code & b.bull ? "bull" : code & b.bear ? "bear" : code & b.neutral ? "neutral" : null;
        const state = stateOf(current), row = { values, state, days: null, start: null, end: null, changePct: null, amplitude: null, events: {},
          stateApplicable: metric.stateApplicable, reason: metric.stateApplicable ? null : metric.rule };
        if (state) {
          let start = end;
          while (start > 0 && bars[start].adjacent !== false && stateOf(codes[start - 1]) === state) start--;
          Object.assign(row, range(bars, start, end) || { start: bars[start].date, end: bars[end].date });
          row.days = end - start + 1;
          if (row.changePct === null) row.rangeReason = "状态首日前收／必要因子缺失。";
        }
        for (const event of metric.states.filter(item => !["bull", "bear", "neutral"].includes(item))) {
          const readiness = ["golden", "dead"].includes(event) ? b.crossReady : b.ready;
          const ready = !!(current & readiness), active = ready ? !!(current & b[event]) : null;
          let start = end;
          if (active) while (start > 0 && bars[start].adjacent !== false && codes[start - 1] & b[event]) start--;
          row.events[event] = { active, days: active ? end - start + 1 : ready ? 0 : null, start: null, end: null, changePct: null, amplitude: null,
            reason: active ? range(bars, start, end) ? null : "事件首日前收／区间行情缺失。" : ready ? "当日未发生该事件，无当前事件区间。" : "事件所需前置行情／暖机样本缺失。",
            ...(active ? range(bars, start, end) || { start: bars[start].date, end: bars[end].date } : {}) };
        }
        if (metric.stateApplicable && !current || !Object.values(values).some(Number.isFinite)) {
          row.reason = id === "chipCost" ? "没有匹配日期、复权和参数的已有本地筹码结果。" : "目标日行情／因子缺失，或有效历史不足以完成指标暖机。";
          missing["indicator:" + id] = row.reason;
        }
        result.indicators[id] = row;
      }
    }
    return result;
  }
  const api = { catalog, calculate, windows, range, streak, compareBodyChange: chart.compareBodyChange, bodyChangeComparison: chart.bodyChangeComparison };
  globalThis.KlineQuoteAnalysis = api;
  if (typeof module !== "undefined") module.exports = api;
})();
