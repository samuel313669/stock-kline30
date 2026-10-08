/* Market breadth snapshots attached to the matching stock candles. */
"use strict";
window.createChartStatisticsMarkers = ({ root, request, getScope, getContext, onChange, onStatus, onMarkerStyle = () => {}, escapeHTML: esc }) => {
  const core = window.KlineIndicatorStats, names = window.KlineIndicatorParameters.periodNames;
  const storageKey = "kline30.chart-statistics-markers.v1";
  const palettes = { high: ["#ffd5df", "#be3455"], low: ["#b9f2e5", "#198574"],
    bull: ["#ffe2b6", "#bb6e16"], bear: ["#c9ddff", "#3567b5"] };
  const neutralColor = "#91a1b8";
  const defaultTrigger = (enabled = true) => ({ enabled, up: { enabled: true, value: 70 }, down: { enabled: true, value: 70 } });
  const triggerScopes = ["all", "industry", "list"], triggerLabels = { all: "全市场", industry: "行业", list: "当前列表" };
  const markerGroups = { records: { label: "新高新低", kind: "statisticsRecords" }, breadth: { label: "多头空头", kind: "statisticsBreadth" } };
  const cloneTrigger = trigger => ({ enabled: trigger.enabled,
    up: { enabled: trigger.up.enabled, value: trigger.up.value }, down: { enabled: trigger.down.enabled, value: trigger.down.value } });
  let settings = { enabled: false, scope: "all", lookback: 20, metric: "sma", groups: { records: true, breadth: true },
    triggersByScope: Object.fromEntries(triggerScopes.map(scope => [scope, defaultTrigger()])) };
  let triggerScope = "all";
  let version = 0, signature = "", controller = null, timer = null, poll = null, points = new Map(), loadedPeriod = null;
  let dailyPoints = new Map(), triggerPoints = new Map(), invalidTrigger = "";
  let dailyAvailable = false, completionText = "";
  let cacheReused = false;
  const completedResults = new Map();
  let activeJob = null, pendingStart = Promise.resolve(), pendingCancel = Promise.resolve();
  let currentStatus = { text: "", busy: false };
  function validateTrigger(trigger) {
    if (typeof trigger?.enabled !== "boolean" || ["up", "down"].some(key =>
      typeof trigger[key]?.enabled !== "boolean" || !Number.isFinite(trigger[key]?.value)
      || trigger[key].value < 0 || trigger[key].value > 100)) throw new Error("统计标记涨跌占比阈值须为0到100之间的有限数值。");
  }
  function validate(value) {
    if (!value || typeof value.enabled !== "boolean" || !["all", "list"].includes(value.scope)
      || !core.lookbackChoices.includes(value.lookback) || typeof value.metric !== "string"
      || !/^[a-zA-Z]+(?::\d+)?$/.test(value.metric)) throw new Error("统计信息标记设置无效。");
    if (value.trigger !== undefined) validateTrigger(value.trigger);
    if (value.triggersByScope !== undefined) for (const scope of triggerScopes) validateTrigger(value.triggersByScope?.[scope]);
    if (value.groups !== undefined && (!value.groups || typeof value.groups !== "object" || Array.isArray(value.groups)
      || Object.keys(markerGroups).some(group => typeof value.groups[group] !== "boolean")
      || Object.keys(value.groups).some(group => !Object.hasOwn(markerGroups, group)))) throw new Error("统计标记分组显示设置无效。");
  }
  function normalize(value) {
    validate(value);
    const trigger = value.trigger || defaultTrigger(false);
    return { enabled: value.enabled, scope: value.scope, lookback: value.lookback, metric: value.metric,
      groups: value.groups ? { records: value.groups.records, breadth: value.groups.breadth } : { records: true, breadth: true },
      triggersByScope: Object.fromEntries(triggerScopes.map(scope => [scope, cloneTrigger(value.triggersByScope?.[scope] || trigger)])) };
  }
  function currentTriggerScope() {
    return settings.scope === "all" ? "all" : getScope().category === "industry" ? "industry" : "list";
  }
  const activeTrigger = () => settings.triggersByScope[triggerScope];
  const scopeLabel = () => settings.scope === "all" ? "全市场" : getScope().label;
  function getSettings() {
    return { ...normalize(settings), trigger: cloneTrigger(activeTrigger()) };
  }
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved) settings = normalize(saved);
  } catch { }
  root.innerHTML = `<div class="section-heading"><h3>统计信息标记</h3><label class="marker-toggle"><input type="checkbox" data-stat-marker-enabled> 显示标记</label></div>
    <div class="stats-marker-controls"><label>统计范围<select data-stat-marker-scope><option value="all">全市场</option><option value="list">当前列表范围</option></select></label>
      ${Object.entries(markerGroups).map(([group, config]) => `<fieldset class="statistics-marker-group" data-stat-marker-config="${group}"><legend>${config.label}</legend>
        <label class="statistics-marker-group-toggle"><input type="checkbox" data-stat-marker-group="${group}"> 显示${config.label}标记</label>
        ${group === "records" ? `<label>新高新低窗口<select data-stat-marker-lookback>${core.lookbackChoices.map(n => `<option value="${n}">${n}根</option>`).join("")}</select></label>`
          : '<label>多空判断指标<select data-stat-marker-metric></select></label>'}
        <label>标记样式<select data-stat-marker-style="${group}" aria-label="${config.label}标记样式">${window.KlineIndicators.markerStyleOptions()}</select></label></fieldset>`).join("")}
      <button type="button" class="btn" data-stat-marker-refresh>刷新统计标记</button></div>
    <fieldset class="statistics-marker-conditions"><legend data-stat-marker-trigger-scope>全市场标记触发条件</legend><label><input type="checkbox" data-stat-marker-filter> 仅标记涨跌占比超过阈值的日期</label>
      ${["up", "down"].map(key => `<div><label><input type="checkbox" data-stat-marker-trigger="${key}"> ${key === "up" ? "上涨" : "下跌"}股票占比超过</label><input type="number" data-stat-marker-threshold="${key}" min="0" max="100" step="any" required aria-label="${key === "up" ? "上涨" : "下跌"}股票占比阈值"><span>%</span></div>`).join("")}
      <p class="section-note" data-stat-marker-filter-note role="status"></p></fieldset>
    <p class="section-note">全市场、行业和其他列表分别保存涨跌占比阈值及启用状态。选择“当前列表范围”并在左侧选择行业后，自动使用行业阈值；各行业共用这套设置。</p>
    <p class="section-note">占比按统计范围内已收盘日线较前一条有效收盘的涨跌方向计算，分母为当日有效涨跌样本，平盘独列。严格超过任一启用阈值才标记；分钟图每天只标一次，周/月合并所属周期内的触发日期。关闭筛选可显示全部统计日期。主图数量随悬停或点击K线切换。</p>
    <p class="section-note">新高新低与多头空头分别设置显示和七种标记样式，可同时使用不同样式。左侧按新高数−新低数使用粉红 / 青绿，右侧按多头数−空头数使用橙色 / 蓝色。差值绝对值占各组有效样本的比例越大，颜色越深。正差贴主图底部、负差贴顶部；竖线与短柱高度按各组占比差对数计算，10个百分点及以上封顶主图50%，不进入副图。三角、圆点、菱形、方块和箭头随K线槽宽收缩；差值为零在顶部保留2px灰线，无有效样本不画该组。</p>
    <p class="section-note" data-stat-marker-context></p><p class="section-note" data-stat-marker-status role="status" aria-live="polite"></p>`;
  const el = name => root.querySelector(`[data-stat-marker-${name}]`);
  const syncMarkerStyle = () => {
    for (const [group, config] of Object.entries(markerGroups)) root.querySelector(`[data-stat-marker-style="${group}"]`).value = window.KlineIndicators.markerStyleFor(getContext().settings, config.kind);
  };
  syncMarkerStyle();
  for (const [group, config] of Object.entries(markerGroups)) root.querySelector(`[data-stat-marker-style="${group}"]`).addEventListener("change", event => onMarkerStyle(event.target.value, config.kind));
  const status = (text, busy = false) => { currentStatus = { text, busy }; el("status").textContent = text; onStatus?.(); };
  const save = () => { try { localStorage.setItem(storageKey, JSON.stringify(getSettings())); } catch { } };
  function triggerControls() {
    const trigger = activeTrigger();
    el("filter").checked = trigger.enabled;
    for (const key of ["up", "down"]) {
      root.querySelector(`[data-stat-marker-trigger="${key}"]`).checked = trigger[key].enabled;
      root.querySelector(`[data-stat-marker-threshold="${key}"]`).value = trigger[key].value;
    }
    triggerNote();
  }
  function triggerNote() {
    const trigger = activeTrigger();
    el("filter-note").textContent = invalidTrigger || (trigger.enabled
      ? (loadedPeriod && !dailyAvailable ? "服务尚未提供每日涨跌占比，请重启服务后刷新统计标记。"
        : ["up", "down"].some(key => trigger[key].enabled) ? "严格超过阈值才触发；无有效样本的日期不标记。" : "请至少启用上涨或下跌条件；当前不显示标记。")
      : "当前显示全部统计日期。");
  }
  function completedStatus() {
    if (loadedPeriod) status(completionText + (cacheReused ? " · 已复用统计缓存" : "") + (activeTrigger().enabled ? " · " + [...triggerPoints.values()].reduce((n, rows) => n + rows.length, 0) + "个触发日期" : ""));
  }
  function rebuildTriggers() {
    triggerPoints = new Map();
    if (!loadedPeriod || invalidTrigger) return;
    const trigger = activeTrigger();
    for (const row of dailyPoints.values()) {
      if (!row.eligible) continue;
      const reasons = ["up", "down"].filter(key => trigger[key].enabled && Number.isFinite(row[key + "Rate"]) && row[key + "Rate"] > trigger[key].value);
      if (!reasons.length) continue;
      const key = ["week", "month"].includes(loadedPeriod) ? pointKey(row.at, loadedPeriod) : row.date;
      if (!triggerPoints.has(key)) triggerPoints.set(key, []);
      triggerPoints.get(key).push({ ...row, reasons });
    }
  }
  function pointKey(at, period) {
    if (period === "month") return at.slice(0, 7);
    if (period === "week") {
      const day = new Date(at.slice(0, 10) + "T00:00:00Z");
      day.setUTCDate(day.getUTCDate() - (day.getUTCDay() + 6) % 7);
      return day.toISOString().slice(0, 10);
    }
    return at;
  }
  function controls() {
    const context = getContext(), description = core.catalog(context.settings, context.period, [settings.lookback]);
    const metrics = description.metrics.filter(row => row.states.includes("bull") && row.states.includes("bear"));
    if (!metrics.some(row => row.id === settings.metric)) settings.metric = metrics.find(row => row.id.startsWith(settings.metric.split(":")[0] + ":"))?.id || metrics[0].id;
    el("enabled").checked = settings.enabled; el("scope").value = settings.scope; el("lookback").value = settings.lookback;
    for (const group of Object.keys(markerGroups)) root.querySelector(`[data-stat-marker-group="${group}"]`).checked = settings.groups[group];
    el("metric").innerHTML = metrics.map(row => `<option value="${esc(row.id)}">${esc(row.name)}</option>`).join(""); el("metric").value = settings.metric;
    el("refresh").disabled = !settings.enabled;
    el("context").textContent = `${names[context.period]} · ${context.adjustment === "none" ? "不复权" : context.adjustment === "qfq" ? "前复权" : "后复权"} · ${scopeLabel()}`;
    el("trigger-scope").textContent = triggerLabels[triggerScope] + "标记触发条件";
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
    points = new Map(); dailyPoints = new Map(); triggerPoints = new Map(); loadedPeriod = null; dailyAvailable = false; completionText = ""; cacheReused = false; onChange();
  }
  function config() {
    const context = getContext();
    return { period: context.period, adjust: context.adjustment, codes: settings.scope === "all" ? null : [...getScope().codes].sort(),
      parameters: { dailyParameters: context.settings.dailyParameters, periodOverrides: context.settings.periodOverrides },
      lookbacks: [settings.lookback], metricIds: ["record:" + settings.lookback, settings.metric] };
  }
  function contextChanged(refresh = false) {
    const nextTriggerScope = currentTriggerScope(), triggerChanged = nextTriggerScope !== triggerScope;
    triggerScope = nextTriggerScope;
    controls();
    if (triggerChanged) { invalidTrigger = ""; triggerControls(); }
    save();
    const next = JSON.stringify({ ...config(), metric: settings.metric });
    if (!settings.enabled) { if (signature || points.size || activeJob || controller || timer !== null) clear(); signature = ""; status("统计信息标记已关闭，启用后计算。"); return; }
    if (next === signature && !refresh) {
      const label = scopeLabel(), labelChanged = [...points.values()].some(point => point.scopeLabel !== label);
      if (labelChanged) points = new Map([...points].map(([key, point]) => [key, { ...point, scopeLabel: label }]));
      if (triggerChanged || labelChanged) { rebuildTriggers(); completedStatus(); triggerNote(); onChange(); }
      return;
    }
    signature = next; clear();
    status("正在准备统计信息标记…", true);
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
      try { await observe(created, generation, body.period, refresh); }
      catch (error) { failed(error, generation); }
    }
  }
  async function observe(job, generation, period, refresh) {
    if (generation !== version) return;
    activeJob = job;
    if (job.status === "failed" || job.status === "cancelled") throw new Error(job.error || "统计计算已取消");
    if (job.status !== "complete") {
      status(`${job.phase || "正在计算"} · ${job.processed || 0} / ${job.total || 0}只股票 · 复用${job.cached || 0}只缓存`, true);
      poll = setTimeout(async () => {
        try { await observe(await request("/api/indicator-stats/jobs/" + encodeURIComponent(job.id), { signal: controller.signal }), generation, period, refresh); }
        catch (error) { failed(error, generation); }
      }, 1000);
      return;
    }
    const cached = completedResults.get(signature);
    if (!refresh && cached?.version === (job.version || job.id) && (!activeTrigger().enabled || cached.dailyAvailable)) {
      ({ points, dailyPoints, dailyAvailable, completionText } = cached);
      points = new Map([...points].map(([key, point]) => [key, { ...point, scopeLabel: scopeLabel() }]));
      loadedPeriod = period; cacheReused = true;
      completedResults.delete(signature); completedResults.set(signature, cached);
      rebuildTriggers(); completedStatus(); triggerNote(); onChange();
      return;
    }
    status("正在读取新高新低与多空数量…", true);
    const metric = settings.metric, lookback = settings.lookback;
    const result = await request("/api/indicator-stats/query", { method: "POST", signal: controller.signal,
      body: { version: job.version || job.id, metric: "record:" + lookback, metricIds: ["record:" + lookback, metric], dailyBreadth: true, days: 0 } });
    if (generation !== version) return;
    const records = result.series.filter(row => row.id === "record:" + lookback);
    let breadth = result.series.filter(row => row.id === metric);
    // Older running services can ignore the optional batch selector. Do not
    // report success with zero markers when only the primary series is returned.
    if (records.length && !breadth.length) {
      const single = await request("/api/indicator-stats/query", { method: "POST", signal: controller.signal,
        body: { version: job.version || job.id, metric, days: 0 } });
      if (generation !== version) return;
      breadth = single.series.filter(row => row.id === metric);
    }
    if (result.coverage.total && (!records.length || !breadth.length)) throw new Error("统计结果缺少新高新低或多空数量");
    const breadthPoints = new Map(breadth.map(row => [pointKey(row.at, period), row]));
    const label = scopeLabel();
    points = new Map(records.filter(row => breadthPoints.has(pointKey(row.at, period))).map(row => [pointKey(row.at, period),
      { at: row.at, records: row, breadth: breadthPoints.get(pointKey(row.at, period)), scopeLabel: label, lookback }]));
    if (result.coverage.total && !points.size) throw new Error("新高新低与多空统计时间点不一致");
    dailyAvailable = Array.isArray(result.dailyBreadth);
    if (activeTrigger().enabled && !dailyAvailable) throw new Error("服务尚未提供每日涨跌占比，请重启服务后刷新统计标记");
    dailyPoints = new Map((result.dailyBreadth || []).map(row => [row.date, row]));
    loadedPeriod = period;
    cacheReused = Boolean(job.cacheHit);
    rebuildTriggers();
    completionText = `${names[period]} · ${result.coverage.total}只股票 · ${points.size}个统计时间点${result.coverage.issues?.length ? " · " + result.coverage.issues.length + "只行情缺失或异常" : ""}。${result.periodNotice || ""}`;
    completedResults.delete(signature);
    completedResults.set(signature, { version: job.version || job.id, points, dailyPoints, dailyAvailable, completionText });
    while (completedResults.size > 8) completedResults.delete(completedResults.keys().next().value);
    completedStatus(); triggerNote();
    onChange();
  }
  function snapshot(date, time, period) {
    const point = settings.enabled && loadedPeriod === period ? points.get(pointKey(date + " " + time, period)) : null;
    return point ? { ...point, daily: dailyPoints.get(point.at.slice(0, 10)), triggers: triggerPoints.get(["week", "month"].includes(period) ? pointKey(point.at, period) : date) || [] } : null;
  }
  function markerPoint(date, time, period) {
    const point = snapshot(date, time, period);
    return point && (!activeTrigger().enabled || !invalidTrigger && point.triggers.length) ? point : null;
  }
  function countText(row, key) {
    const count = row.counts?.[key], denominator = row.denominators?.[key];
    return Number.isFinite(denominator) && denominator > 0 && Number.isFinite(count) && count >= 0 && count <= denominator
      ? count.toLocaleString("zh-CN") + "只" : "—（无有效样本）";
  }
  function markerStyles(point) {
    return [["records", "新高−新低", "high", "low"], ["breadth", "多头−空头", "bull", "bear"]].map(([group, label, positive, negative]) => {
      const row = point[group], eligible = row.eligible;
      const valid = Number.isFinite(eligible) && eligible > 0 && [positive, negative].every(key =>
        Number.isFinite(row.denominators?.[key]) && row.denominators[key] > 0
        && Number.isFinite(row.counts?.[key]) && row.counts[key] >= 0 && row.counts[key] <= eligible);
      if (!valid) return { group, label, difference: null, rate: null, state: null, color: neutralColor };
      const difference = row.counts[positive] - row.counts[negative], rate = difference / eligible * 100;
      const state = difference > 0 ? positive : difference < 0 ? negative : "neutral";
      let color = neutralColor;
      if (difference) {
        const [light, dark] = palettes[state], depth = Math.min(1, Math.abs(rate) / 100);
        color = "#" + [1, 3, 5].map(offset => {
          const start = parseInt(light.slice(offset, offset + 2), 16), end = parseInt(dark.slice(offset, offset + 2), 16);
          return Math.round(start + (end - start) * depth).toString(16).padStart(2, "0");
        }).join("");
      }
      return { group, label, difference, rate, state, color };
    });
  }
  function differenceText(style) {
    if (style.difference === null) return style.label + "：—（无有效样本）";
    const sign = style.difference > 0 ? "+" : "";
    return `${style.label}：${sign}${style.difference.toLocaleString("zh-CN")}只 · 占比差 ${sign}${style.rate.toFixed(2)}个百分点`;
  }
  function getLegend() {
    return Object.entries(palettes).map(([state, [light, dark]]) => ({ state, label: core.labels[state], light, dark }));
  }
  function triggerText(point) {
    const trigger = activeTrigger();
    const row = point.daily;
    const rates = row ? `日涨跌截至 ${row.at} · 有效 ${row.eligible}/${row.scopeTotal} · 上涨 ${row.upRate === null ? "—" : row.upRate.toFixed(2) + "%"} · 下跌 ${row.downRate === null ? "—" : row.downRate.toFixed(2) + "%"}` : "该统计日期没有有效日涨跌样本";
    return rates + (trigger.enabled ? " · " + (invalidTrigger || (point.triggers.length ? "触发：" + point.triggers.map(row => row.date + " " + row.reasons.map(key => (key === "up" ? "上涨" : "下跌") + "占比 > " + trigger[key].value + "%").join("、")).join("；") : "未超过启用的涨跌占比阈值")) : "");
  }
  function lines(point) {
    const count = countText;
    const trigger = activeTrigger();
    const daily = point.daily;
    const dailyLine = daily ? [`日涨跌（截至 ${daily.at}）：上涨 ${daily.up}只 (${daily.upRate === null ? "—" : daily.upRate.toFixed(2) + "%"}) · 下跌 ${daily.down}只 (${daily.downRate === null ? "—" : daily.downRate.toFixed(2) + "%"}) · 平盘 ${daily.flat}只 · 有效 ${daily.eligible}/${daily.scopeTotal}`] : [];
    const triggerLines = trigger.enabled ? point.triggers.map(row => `${row.date} 触发：` + row.reasons.map(key => `${key === "up" ? "上涨" : "下跌"}占比 ${row[key + "Rate"].toFixed(2)}% > ${trigger[key].value}%`).join("；")) : [];
    return [`统计信息 · ${point.scopeLabel} · ${point.at}`,
      `${point.lookback}根新高 ${count(point.records, "high")} · 新低 ${count(point.records, "low")}`,
      `${point.breadth.name} · 多头 ${count(point.breadth, "bull")} · 空头 ${count(point.breadth, "bear")}`,
      ...markerStyles(point).map(differenceText),
      `有效样本：新高新低 ${point.records.eligible}/${point.records.scopeTotal} · 多空 ${point.breadth.eligible}/${point.breadth.scopeTotal}（不计缺失与历史不足）`, ...dailyLine, ...triggerLines];
  }
  root.addEventListener("change", event => {
    if (event.target.matches("[data-stat-marker-group]")) {
      settings.groups[event.target.dataset.statMarkerGroup] = event.target.checked;
      save(); onChange(); return;
    }
    const trigger = event.target.dataset.statMarkerTrigger;
    if (event.target === el("filter") || trigger) {
      if (trigger) activeTrigger()[trigger].enabled = event.target.checked;
      else activeTrigger().enabled = event.target.checked;
      triggerNote(); save(); rebuildTriggers(); completedStatus(); onChange();
      return;
    }
    if (event.target === el("enabled")) settings.enabled = event.target.checked;
    else if (event.target === el("scope")) settings.scope = event.target.value;
    else if (event.target === el("lookback")) settings.lookback = Number(event.target.value);
    else if (event.target === el("metric")) settings.metric = event.target.value;
    else return;
    contextChanged(); onChange();
  });
  root.addEventListener("input", event => {
    const key = event.target.dataset.statMarkerThreshold; if (!key) return;
    const value = event.target.valueAsNumber;
    invalidTrigger = [...root.querySelectorAll("[data-stat-marker-threshold]")].some(input => !input.checkValidity() || !Number.isFinite(input.valueAsNumber)) ? "请填写0到100之间的有效涨跌占比阈值。" : "";
    if (event.target.checkValidity() && Number.isFinite(value)) { activeTrigger()[key].value = value; save(); }
    triggerNote(); rebuildTriggers(); completedStatus(); onChange();
  });
  el("refresh").addEventListener("click", () => contextChanged(true));
  triggerScope = currentTriggerScope(); controls(); triggerControls(); status("统计信息标记已关闭，启用后计算。");
  return { contextChanged, syncMarkerStyle, snapshot, markerPoint, markerStyles, countText, differenceText, getLegend, lines, triggerText, getSettings, getStatus: () => ({ ...currentStatus }), validateSettings: validate,
    setEnabled(enabled) { settings.enabled = enabled; contextChanged(); onChange(); },
    restoreSettings(value) { settings = normalize(value); triggerScope = currentTriggerScope(); invalidTrigger = ""; triggerControls(); contextChanged(); rebuildTriggers(); completedStatus(); onChange(); } };
};
