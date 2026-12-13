/* One task per distinct visible list pane configuration; aliases share ownership. */
"use strict";
window.KlineListBreadth = (() => {
  let lifecycle = Promise.resolve();
  const enqueue = action => {
    const pending = lifecycle.then(action);
    lifecycle = pending.catch(() => {});
    return pending;
  };
  const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object"
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
  return { create({ request, onChange }) {
    const entries = new Map(), bindings = new Map(), messages = new Map(), completed = new Map();
    const cancel = id => request(`/api/indicator-stats/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", body: {} }).catch(() => {});
    const live = entry => !entry.disposed && entries.get(entry.key) === entry;
    function publish(entry, state) { if (live(entry)) { entry.state = state; onChange(); } }
    function dispose(entry) {
      entry.disposed = true; entry.controller.abort(); clearTimeout(entry.timer);
      if (entry.job && ["queued", "running"].includes(entry.job.status)) enqueue(() => cancel(entry.job.id));
    }
    function validate(result, context) {
      const thresholdStats = context.kind === "threshold", priceStats = ["change", "amplitude", "threshold"].includes(context.kind);
      if (result?.consumer !== "list-breadth" || result.kind !== context.kind || !Number.isInteger(result.scopeTotal)
        || result.scopeTotal !== context.codes.length || !Array.isArray(result.series)
        || (context.kind === "baseline" || priceStats && context.comparisonMode === "fixed") && result.baselineDate !== context.baselineDate) throw new Error("列表统计结果格式无效。");
      const windows = context.comparisonMode === "fixed" ? [null] : context.windows;
      if (thresholdStats && (result.metric !== context.metric
        || ["greater", "less"].some(key => !Number.isFinite(result.thresholds?.[key]) || result.thresholds[key] !== context.thresholds[key]))) throw new Error("列表阈值占比参数无效。");
      if (priceStats && (result.comparisonMode !== context.comparisonMode || !thresholdStats && result.threshold !== context.threshold
        || typeof result.calendar?.source !== "string" || JSON.stringify(result.windows) !== JSON.stringify(context.comparisonMode === "fixed" ? [] : windows))) throw new Error("列表统计参数或日历无效。");
      const points = new Set();
      for (const row of result.series) {
        if (priceStats) {
          if (typeof row.point !== "string" || typeof row.at !== "string" || points.has(row.point)
            || !Array.isArray(row.windows) || row.windows.length !== windows.length) throw new Error("列表统计时间轴或窗口无效。");
          const directions = thresholdStats ? ["greater", "less"] : context.kind === "change" ? ["up", "down", "neutral"] : ["amplitude"];
          row.windows.forEach((stats, i) => {
            if (stats.days !== windows[i] || stats.total !== result.scopeTotal
              || [stats.eligible, stats.missing, stats.flat, ...(thresholdStats ? [] : [stats.matched, stats.below]), ...directions.map(key => stats.counts?.[key])].some(n => !Number.isInteger(n) || n < 0)
              || stats.eligible > result.scopeTotal || stats.missing !== result.scopeTotal - stats.eligible || stats.flat > stats.eligible
              || (thresholdStats ? directions.some(key => stats.counts[key] > stats.eligible)
                : stats.matched + stats.below !== stats.eligible || directions.reduce((sum, key) => sum + stats.counts[key], 0) !== stats.matched)
              || (stats.baselineDate !== null && (typeof stats.baselineDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(stats.baselineDate)))
              || context.comparisonMode === "fixed" && stats.baselineDate !== context.baselineDate
              || stats.baselineDate === null && stats.eligible !== 0
              || directions.some(key => stats.eligible ? !Number.isFinite(stats.rates?.[key])
                || thresholdStats && (stats.rates[key] < 0 || stats.rates[key] > 100)
                || Math.abs(stats.rates[key] - stats.counts[key] / stats.eligible * 100) > 1e-6 : stats.rates?.[key] !== null)) throw new Error("列表统计数量或占比无效。");
          });
          points.add(row.point);
          continue;
        }
        const counts = ["up", "down", "neutral"].map(key => row.counts?.[key]);
        if (typeof row.point !== "string" || points.has(row.point) || !Number.isInteger(row.eligible)
          || row.eligible < 0 || row.eligible > result.scopeTotal || row.missing !== result.scopeTotal - row.eligible
          || counts.some(count => !Number.isInteger(count) || count < 0) || counts.reduce((a, b) => a + b, 0) !== row.eligible
          || ["up", "down", "neutral"].some(key => row.eligible ? !Number.isFinite(row.rates?.[key])
            || Math.abs(row.rates[key] - row.counts[key] / row.eligible * 100) > 1e-6 : row.rates?.[key] !== null)) throw new Error("列表统计数量或占比无效。");
        points.add(row.point);
      }
      return { ...result, points: new Map(result.series.map(row => [row.point, row])) };
    }
    async function observe(entry, job) {
      if (!live(entry)) return;
      entry.job = job;
      if (["failed", "cancelled"].includes(job.status)) throw new Error(job.error || "列表统计已取消");
      if (job.status !== "complete") {
        publish(entry, { result: null, message: `${job.phase || "正在统计列表"} · ${job.processed || 0} / ${job.total || 0}只` });
        entry.timer = setTimeout(() => request(`/api/indicator-stats/jobs/${encodeURIComponent(job.id)}`, { signal: entry.controller.signal })
          .then(next => observe(entry, next)).catch(error => fail(entry, error)), 1000);
        return;
      }
      const version = job.version || job.id, cached = !entry.refresh && completed.get(entry.key);
      const result = cached?.version === version ? cached : validate(await request("/api/indicator-stats/query",
        { method: "POST", signal: entry.controller.signal, body: { consumer: "list-breadth", version } }), entry.context);
      if (!live(entry)) return;
      completed.delete(entry.key); completed.set(entry.key, result);
      while (completed.size > 16) completed.delete(completed.keys().next().value);
      publish(entry, { result, message: ["change", "amplitude", "threshold"].includes(result.kind)
        ? `${result.comparisonMode === "fixed" ? "固定基准回看，包含未来基准/区间 · 基准 " + result.baselineDate : "相对日期 · " + result.windows.join("、") + "交易日"} · ${result.kind === "threshold" ? `${result.metric === "change" ? "涨跌幅" : "振幅"} > ${result.thresholds.greater}% / < ${result.thresholds.less}% · 两条件独立，允许重叠` : `阈值 ≥ ${result.threshold}%`} · 日历：${result.calendar.source}${result.calendar.fallback ? "（主图日线）" : ""}${result.calendar.reason ? " · " + result.calendar.reason : ""}`
        : result.kind === "baseline" ? `基准 ${result.baselineDate} 日线收盘 · 固定基准日期回看统计`
        : `DIF＞DEA 多头 · DIF＜DEA 空头 · MACD ${result.parameters.fast}/${result.parameters.slow}/${result.parameters.signal}` });
    }
    function fail(entry, error) {
      if (live(entry) && error.name !== "AbortError" && !error.cancelled) publish(entry, { result: null, message: error.message || String(error) });
    }
    return {
      snapshot(number) { return entries.get(bindings.get(number))?.state || { result: null, message: messages.get(number) || "等待列表统计" }; },
      sync(panes, refresh = false) {
        const wanted = new Map(); bindings.clear(); messages.clear();
        for (const { number, context, message } of panes) {
          if (!context) { messages.set(number, message || "等待列表统计"); continue; }
          const key = JSON.stringify(canonical(context)); bindings.set(number, key); wanted.set(key, context);
        }
        for (const [key, entry] of entries) if (refresh || !wanted.has(key)) { entries.delete(key); dispose(entry); }
        for (const [key, context] of wanted) {
          if (entries.has(key)) continue;
          const entry = { key, context, refresh, controller: new AbortController(), job: null, disposed: false,
            state: { result: null, message: "正在准备当前列表统计…" } };
          entries.set(key, entry);
          enqueue(async () => {
            if (!live(entry)) return;
            const job = await request("/api/indicator-stats/jobs", { method: "POST", body: { ...context, consumer: "list-breadth", refresh } });
            if (!live(entry)) { if (["queued", "running"].includes(job.status)) await cancel(job.id); return; }
            observe(entry, job).catch(error => fail(entry, error));
          }).catch(error => fail(entry, error));
        }
        onChange();
      },
      stop() { for (const entry of entries.values()) dispose(entry); entries.clear(); bindings.clear(); messages.clear(); }
    };
  } };
})();
