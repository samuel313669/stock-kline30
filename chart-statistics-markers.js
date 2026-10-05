/* Market breadth snapshots attached to the matching stock candles. */
"use strict";
window.createChartStatisticsMarkers = ({ root, request, getScope, getContext, onChange, escapeHTML: esc }) => {
  const core = window.KlineIndicatorStats, names = window.KlineIndicatorParameters.periodNames;
  const storageKey = "kline30.chart-statistics-markers.v1";
  let settings = { enabled: false, scope: "all", lookback: 20, metric: "sma" };
  let version = 0, signature = "", controller = null, timer = null, poll = null, points = new Map(), loadedPeriod = null;
  let activeJob = null, pendingStart = Promise.resolve(), pendingCancel = Promise.resolve();
  function validate(value) {
    if (!value || typeof value.enabled !== "boolean" || !["all", "list"].includes(value.scope)
      || !core.lookbackChoices.includes(value.lookback) || typeof value.metric !== "string"
      || !/^[a-zA-Z]+(?::\d+)?$/.test(value.metric)) throw new Error("统计信息标记设置无效。");
  }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved) { validate(saved); settings = { ...settings, ...saved }; }
  } catch { }
  root.innerHTML = `<div class="section-heading"><h3>统计信息标记</h3><label class="marker-toggle"><input type="checkbox" data-stat-marker-enabled> 显示标记</label></div>
    <div class="stats-marker-controls"><label>统计范围<select data-stat-marker-scope><option value="all">全市场</option><option value="list">当前列表范围</option></select></label>
      <label>新高新低窗口<select data-stat-marker-lookback>${core.lookbackChoices.map(n => `<option value="${n}">${n}根</option>`).join("")}</select></label>
      <label>多空判断指标<select data-stat-marker-metric></select></label><button type="button" class="btn" data-stat-marker-refresh>刷新统计标记</button></div>
    <p class="section-note">紫色标记与K线逐根对应，悬停或键盘定位查看新高、新低、多头、空头数量。周期、复权和指标参数跟随当前图表；样式共用“三角 / 竖线”。缺行情或指标历史不足时显示有效样本数。</p>
    <p class="section-note" data-stat-marker-context></p><p class="section-note" data-stat-marker-status role="status" aria-live="polite"></p>`;
  const el = name => root.querySelector(`[data-stat-marker-${name}]`);
  const status = value => { el("status").textContent = value; };
  const save = () => { try { localStorage.setItem(storageKey, JSON.stringify(settings)); } catch { } };
  function controls() {
    const context = getContext(), description = core.catalog(context.settings, context.period, [settings.lookback]);
    const metrics = description.metrics.filter(row => row.states.includes("bull") && row.states.includes("bear"));
    if (!metrics.some(row => row.id === settings.metric)) settings.metric = metrics.find(row => row.id.startsWith(settings.metric.split(":")[0] + ":"))?.id || metrics[0].id;
    el("enabled").checked = settings.enabled; el("scope").value = settings.scope; el("lookback").value = settings.lookback;
    el("metric").innerHTML = metrics.map(row => `<option value="${esc(row.id)}">${esc(row.name)}</option>`).join(""); el("metric").value = settings.metric;
    el("refresh").disabled = !settings.enabled;
    el("context").textContent = `${names[context.period]} · ${context.adjustment === "none" ? "不复权" : context.adjustment === "qfq" ? "前复权" : "后复权"} · ${settings.scope === "all" ? "全市场" : getScope().label}`;
  }
  function cancelJob(id) {
    pendingCancel = pendingCancel.then(() => request(`/api/indicator-stats/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", body: {} })).catch(() => {});
    return pendingCancel;
  }
  function clear() {
    if (activeJob && ["queued", "running"].includes(activeJob.status)) cancelJob(activeJob.id);
    activeJob = null;
    version++; controller?.abort(); clearTimeout(timer); clearTimeout(poll);
    controller = timer = poll = null;
    points = new Map(); loadedPeriod = null; onChange();
  }
  function config() {
    const context = getContext();
    return { period: context.period, adjust: context.adjustment, codes: settings.scope === "all" ? null : [...getScope().codes].sort(),
      parameters: { dailyParameters: context.settings.dailyParameters, periodOverrides: context.settings.periodOverrides }, lookbacks: [settings.lookback] };
  }
  function contextChanged(refresh = false) {
    controls(); save();
    const next = JSON.stringify({ ...config(), metric: settings.metric });
    if (!settings.enabled) { if (signature || points.size || activeJob || controller || timer !== null) clear(); signature = ""; status("统计信息标记已关闭，启用后计算。"); return; }
    if (next === signature && !refresh) return;
    signature = next; clear();
    status("正在准备统计信息标记…");
    const generation = version, body = config();
    timer = setTimeout(() => start(body, generation, refresh), 200);
  }
  function failed(error, generation) {
    if (generation === version && !error.cancelled && error.name !== "AbortError") status((error.message || String(error)) + "，可刷新统计标记重试。");
  }
  async function start(body, generation, refresh) {
    if (generation !== version) return;
    controller = new AbortController();
    const previousStart = pendingStart;
    let finishStart, created;
    pendingStart = new Promise(resolve => { finishStart = resolve; });
    try {
      await previousStart;
      await pendingCancel;
      if (generation !== version) return;
      // Keep the creation response so a superseded task can be cancelled by ID.
      created = await request("/api/indicator-stats/jobs", { method: "POST", body: { ...body, refresh, consumer: "chart-markers" } });
      if (generation !== version) { await cancelJob(created.id); return; }
      activeJob = created;
    } catch (error) { failed(error, generation); }
    finally { finishStart(); }
    if (created && generation === version) {
      try { await observe(created, generation, body.period); }
      catch (error) { failed(error, generation); }
    }
  }
  async function observe(job, generation, period) {
    if (generation !== version) return;
    activeJob = job;
    if (job.status === "failed" || job.status === "cancelled") throw new Error(job.error || "统计计算已取消");
    if (job.status !== "complete") {
      status(`${job.phase || "正在计算"} · ${job.processed || 0} / ${job.total || 0}只股票 · 复用${job.cached || 0}只缓存`);
      poll = setTimeout(async () => {
        try { await observe(await request("/api/indicator-stats/jobs/" + encodeURIComponent(job.id), { signal: controller.signal }), generation, period); }
        catch (error) { failed(error, generation); }
      }, 1000);
      return;
    }
    status("正在读取新高新低与多空数量…");
    const metric = settings.metric, lookback = settings.lookback;
    const results = await Promise.all(["record:" + lookback, metric].map(id => request("/api/indicator-stats/query", { method: "POST",
      signal: controller.signal, body: { version: job.version || job.id, metric: id, days: 0 } })));
    if (generation !== version) return;
    const [records, breadth] = results, breadthPoints = new Map(breadth.series.map(row => [row.at, row]));
    const scopeLabel = settings.scope === "all" ? "全市场" : getScope().label;
    points = new Map(records.series.filter(row => breadthPoints.has(row.at)).map(row => [row.at,
      { at: row.at, records: row, breadth: breadthPoints.get(row.at), scopeLabel, lookback }]));
    loadedPeriod = period;
    status(`${names[period]} · ${records.coverage.total}只股票 · ${points.size}个统计时间点${records.coverage.issues?.length ? " · " + records.coverage.issues.length + "只行情缺失或异常" : ""}。${records.periodNotice || ""}`);
    onChange();
  }
  function snapshot(date, time, period) {
    return settings.enabled && loadedPeriod === period ? points.get(date + " " + time) : null;
  }
  function lines(point) {
    const count = (row, key) => row.denominators[key] ? Number(row.counts[key]).toLocaleString("zh-CN") + "只" : "—（无有效样本）";
    return [`统计信息 · ${point.scopeLabel} · ${point.at}`,
      `${point.lookback}根新高 ${count(point.records, "high")} · 新低 ${count(point.records, "low")}`,
      `${point.breadth.name} · 多头 ${count(point.breadth, "bull")} · 空头 ${count(point.breadth, "bear")}`,
      `有效样本：新高新低 ${point.records.eligible}/${point.records.scopeTotal} · 多空 ${point.breadth.eligible}/${point.breadth.scopeTotal}（不计缺失与历史不足）`];
  }
  root.addEventListener("change", event => {
    if (event.target === el("enabled")) settings.enabled = event.target.checked;
    else if (event.target === el("scope")) settings.scope = event.target.value;
    else if (event.target === el("lookback")) settings.lookback = Number(event.target.value);
    else if (event.target === el("metric")) settings.metric = event.target.value;
    else return;
    contextChanged(); onChange();
  });
  el("refresh").addEventListener("click", () => contextChanged(true));
  controls(); status("统计信息标记已关闭，启用后计算。");
  return { contextChanged, snapshot, lines, getSettings: () => ({ ...settings }), validateSettings: validate,
    setEnabled(enabled) { settings.enabled = enabled; contextChanged(); onChange(); },
    restoreSettings(value) { validate(value); settings = { enabled: value.enabled, scope: value.scope, lookback: value.lookback, metric: value.metric }; signature = ""; contextChanged(); } };
};
