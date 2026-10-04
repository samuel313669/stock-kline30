/* Chip requests are independent of chart loading and discarded on context changes. */
(() => {
  "use strict";
  const bucket = timestamp => {
    const date = new Date(new Date(timestamp).getTime() + 8 * 3600000);
    return date.toISOString().slice(0, 10) + (date.getUTCHours() >= 19 ? ":evening" : ":day");
  };
  function normalizePayload(value, context) {
    if (value?.key !== context.key || value.meta?.adjust !== context.mode || value.meta?.anchorDate !== context.anchorDate
      || !Array.isArray(value.rows) || !Number.isFinite(Date.parse(value.meta.fetchedAt))) throw new Error("筹码数据与当前股票或复权口径不一致。");
    if (value.meta.sourceMode !== context.source || (context.source === "local" && (value.meta.estimated !== true || value.meta.lookback !== context.lookback))) throw new Error("筹码数据来源或估算窗口与当前设置不一致。");
    const seen = new Set();
    const rows = value.rows.map(row => {
      if (!row || typeof row.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(row.date)
        || !Number.isFinite(Date.parse(row.date)) || new Date(row.date).toISOString().slice(0, 10) !== row.date
        || row.date > context.anchorDate || seen.has(row.date)) throw new Error("筹码日期无效或重复。");
      seen.add(row.date);
      for (const key of ["cost5", "cost50", "cost95", "average"]) {
        if (row[key] !== null && (!Number.isFinite(row[key]) || row[key] <= 0)) throw new Error("筹码成本数据无效。");
      }
      const quantiles = [row.cost5, row.cost50, row.cost95].filter(Number.isFinite);
      if (quantiles.some((value, i) => i && value < quantiles[i - 1])) throw new Error("筹码分位成本顺序无效。");
      return { ...row };
    }).sort((a, b) => a.date.localeCompare(b.date));
    return { rows, meta: { ...value.meta } };
  }
  function createChartCosts({ request, onChange = () => {}, clock = () => new Date() }) {
    const cache = new Map();
    let version = 0, controller = null, context = null;
    let state = { revision: 0, status: "idle", rows: [], meta: null, error: "" };
    const emit = value => { state = { revision: state.revision + 1, key: context?.key, ...value }; onChange(state); };
    async function setContext(next, refresh = false) {
      if (next) next = { source: "local", lookback: 120, ...next };
      const identity = next ? [next.key, next.year, next.mode, next.anchorDate, next.source, next.source === "local" ? next.lookback : ""].join(":") : null;
      if (!refresh && identity === context?.identity && context?.bucket === bucket(clock())) return;
      const current = ++version;
      controller?.abort(); controller = null;
      context = next ? { ...next, identity, bucket: bucket(clock()) } : null;
      if (!context) { emit({ status: "idle", rows: [], meta: null, error: "" }); return; }
      const cached = cache.get(identity);
      if (!refresh && cached && bucket(cached.meta.fetchedAt) === context.bucket) {
        cache.delete(identity); cache.set(identity, cached);
        emit({ ...cached, status: "ready", error: "" }); return;
      }
      const requestContext = context;
      controller = new AbortController();
      emit({ status: "loading", rows: [], meta: null, error: "" });
      try {
        const query = new URLSearchParams({ year: next.year, adjust: next.mode, anchorDate: next.anchorDate, source: next.source, lookback: next.lookback });
        if (refresh) query.set("refresh", "1");
        const value = normalizePayload(await request(`/api/stocks/${next.key}/chip-costs?${query}`, { signal: controller.signal }), requestContext);
        if (current !== version) return;
        if (!value.meta.warning) {
          cache.delete(identity); cache.set(identity, value);
          while (cache.size > 8) cache.delete(cache.keys().next().value);
        }
        emit({ ...value, status: "ready", error: "" });
      } catch (error) {
        if (current !== version || error.cancelled || error.name === "AbortError") return;
        emit({ status: "error", rows: [], meta: null, error: error.message });
      }
    }
    return { setContext, getSnapshot: () => state };
  }
  const api = { createChartCosts, normalizePayload, bucket };
  if (typeof window !== "undefined") window.createChartCosts = createChartCosts;
  if (typeof module !== "undefined") module.exports = api;
})();
