/* Full-data comparison distributions; the main chart owns time and cursor state. */
"use strict";
window.ComparisonStats = (() => {
  const views = { direction: "涨跌方向", changeThreshold: "涨跌阈值", changeBins: "涨跌分档", amplitudeThreshold: "振幅阈值", amplitudeBins: "振幅分档", transitionProbability: "0轴前后概率", records: "新高新低" };
  const windowPalette = ["#69a7ff", "#e4ae57", "#b997ed", "#55cbb2", "#e77eaa", "#8ac66c", "#65c5e7", "#e48b64"];
  function assignColors(colors, values) {
    const used = new Set(Object.values(colors));
    for (const n of values) if (!colors[n]) {
      let i = 0, color;
      do { color = windowPalette[i] || "#" + ((0x6589bd + i * 0x319ac7) & 0xffffff).toString(16).padStart(6, "0"); i++; } while (used.has(color));
      colors[n] = color; used.add(color);
    }
    return colors;
  }
  const emptyHidden = () => Object.fromEntries(Object.keys(views).map(view => [view, []]));
  let instanceCounter = 0;
  const defaults = () => ({ enabled: true, showTooltip: true, view: "direction", comparisonMode: "fixed", windows: [1, 3, 5, 10, 20],
    changeAlert: { enabled: true, points: 5 },
    changeThresholdLayout: "grouped",
    changeThresholdDeltaStyle: "gain-solid",
    change: { thresholds: { greater: 5, less: -5 }, bins: [-10, -5, -3, 0, 3, 5, 10] },
    amplitude: { thresholds: { greater: 7, less: 7 }, bins: [3, 5, 7, 10, 15] }, amplitudeAlgorithm: "span",
    transition: { beforeDays: 5, afterWindows: [1, 3, 5, 10, 20] }, records: { windows: [5, 20, 60] },
    windowColors: assignColors({}, [1, 3, 5, 10, 20, 60, "fixed"]), hiddenWindows: emptyHidden(), hiddenSeries: emptyHidden() });
  const copy = value => JSON.parse(JSON.stringify(value));
  function validate(value) {
    if (!value || typeof value.enabled !== "boolean" || value.showTooltip !== undefined && typeof value.showTooltip !== "boolean" || !Object.hasOwn(views, value.view)
      || !["fixed", "relative"].includes(value.comparisonMode) || !["span", "max", "mean"].includes(value.amplitudeAlgorithm)) throw new Error("统计副图设置无效。");
    if (value.changeThresholdLayout !== undefined && !["grouped", "overlay"].includes(value.changeThresholdLayout)) throw new Error("涨跌阈值柱形模式无效。");
    if (value.changeThresholdDeltaStyle !== undefined && !["gain-solid", "gain-dashed"].includes(value.changeThresholdDeltaStyle)) throw new Error("涨跌阈值环比效果无效。");
    const changeAlert = value.changeAlert === undefined ? defaults().changeAlert : value.changeAlert;
    if (!changeAlert || typeof changeAlert.enabled !== "boolean" || !Number.isFinite(changeAlert.points)
      || changeAlert.points < .01 || changeAlert.points > 100) throw new Error("大幅变化提醒须为0.01—100个百分点。");
    if (!Array.isArray(value.windows) || value.windows.length < 1 || value.windows.length > 8
      || new Set(value.windows).size !== value.windows.length || value.windows.some(n => !Number.isInteger(n) || n < 1 || n > 3840)) throw new Error("请选择1—8个不同的1—3840交易日窗口。");
    for (const metric of ["change", "amplitude"]) {
      const item = value[metric];
      if (!item || ![item.thresholds?.greater, item.thresholds?.less].every(n => typeof n === "number" && Number.isFinite(n))
        || metric === "amplitude" && Object.values(item.thresholds).some(n => n < 0)) throw new Error("阈值须为有限数，振幅阈值须非负。");
      if (!Array.isArray(item.bins) || item.bins.length < 1 || item.bins.length > 15
        || item.bins.some((n, i) => typeof n !== "number" || !Number.isFinite(n) || i && n <= item.bins[i - 1])
        || metric === "amplitude" && item.bins[0] <= 0) throw new Error("分档须有1—15个有限、严格递增边界，振幅边界须大于零。");
    }
    const hidden = value.hiddenSeries ?? {};
    if (!hidden || typeof hidden !== "object" || Array.isArray(hidden)) throw new Error("统计副图图例设置无效。");
    const next = copy(value); next.showTooltip = value.showTooltip ?? true; next.hiddenSeries = emptyHidden();
    next.changeAlert = { enabled: changeAlert.enabled, points: changeAlert.points };
    next.changeThresholdLayout = value.changeThresholdLayout ?? "grouped";
    next.changeThresholdDeltaStyle = value.changeThresholdDeltaStyle ?? "gain-solid";
    delete next.changeThresholdColors;
    const transition = value.transition ?? defaults().transition;
    if (!transition || !Number.isInteger(transition.beforeDays) || transition.beforeDays < 1 || transition.beforeDays > 3840
      || !Array.isArray(transition.afterWindows) || !transition.afterWindows.length
      || transition.afterWindows.some(n => !Number.isInteger(n) || n < 1 || n > 3840)
      || new Set(transition.afterWindows).size > 8) throw new Error("前N日须为1—3840整数，后M日须为1—8个1—3840整数窗口。");
    next.transition = { beforeDays: transition.beforeDays, afterWindows: [...new Set(transition.afterWindows)].sort((a, b) => a - b) };
    const records = value.records ?? defaults().records;
    if (!records || !Array.isArray(records.windows) || !records.windows.length || new Set(records.windows).size > 8
      || records.windows.some(n => !Number.isInteger(n) || n < 1 || n > 3840)) throw new Error("新高新低须选择1—8个1—3840根K线窗口。");
    next.records = { windows: [...new Set(records.windows)].sort((a, b) => a - b) };
    const colors = value.windowColors ?? {};
    if (!colors || Array.isArray(colors) || typeof colors !== "object" || Object.entries(colors).some(([key, color]) =>
      key !== "fixed" && !/^[1-9]\d{0,3}$/.test(key) || typeof color !== "string" || !/^#[0-9a-f]{6}$/i.test(color))) throw new Error("窗口颜色设置无效。");
    next.windowColors = assignColors({ ...colors }, [...next.windows, ...next.transition.afterWindows, ...next.records.windows, "fixed"]);
    next.hiddenWindows = emptyHidden();
    if (value.hiddenWindows != null && (typeof value.hiddenWindows !== "object" || Array.isArray(value.hiddenWindows))) throw new Error("窗口图例设置无效。");
    for (const view of Object.keys(views)) {
      const keys = view.endsWith("Bins") ? Array.from({ length: value[metricOf(view)].bins.length + 1 }, (_, i) => String(i))
        : view === "records" ? ["high", "low"] : view === "transitionProbability" ? ["upUp", "upDown", "downUp", "downDown"] : view === "direction" ? ["up", "down", "flat"] : ["greater", "less"];
      const selected = hidden[view] ?? [];
      if (!Array.isArray(selected) || selected.some(key => !keys.includes(key))) throw new Error("统计副图图例设置无效。");
      next.hiddenSeries[view] = [...new Set(selected)];
      const windows = value.hiddenWindows?.[view] ?? [];
      if (!Array.isArray(windows) || windows.some(key => key !== "fixed" && (typeof key !== "string" || !/^[1-9]\d*$/.test(key) || Number(key) > 3840))) throw new Error("窗口图例设置无效。");
      next.hiddenWindows[view] = [...new Set(windows)];
    }
    next.windows.sort((a, b) => a - b); return next;
  }
  const metricOf = view => view.startsWith("amplitude") ? "amplitude" : "change";
  const binPalettes = {
    negative: ["#27866e", "#43a58a", "#72bea8", "#a6d7c8"],
    positive: ["#e4b8b1", "#d8978d", "#c86f69", "#b94d57"],
    amplitude: ["#315e73", "#427d91", "#5a9baa", "#7cb6bf", "#a2cfd3", "#c5e5e5"]
  };
  function colorAt(colors, index, count) {
    const position = count === 1 ? (colors.length - 1) / 2 : index / (count - 1) * (colors.length - 1);
    const low = Math.floor(position), high = Math.ceil(position), fraction = position - low;
    if (!fraction) return colors[low];
    return "#" + [1, 3, 5].map(start => Math.round(parseInt(colors[low].slice(start, start + 2), 16) * (1 - fraction)
      + parseInt(colors[high].slice(start, start + 2), 16) * fraction).toString(16).padStart(2, "0")).join("");
  }
  function binColors(metric, bins) {
    if (metric === "amplitude") return Array.from({ length: bins.length + 1 }, (_, i) => colorAt(binPalettes.amplitude, i, bins.length + 1));
    const lower = [-Infinity, ...bins], upper = [...bins, Infinity];
    const negative = upper.filter(value => value <= 0).length, positive = lower.filter(value => value >= 0).length;
    return lower.map((value, i) => upper[i] <= 0 ? colorAt(binPalettes.negative, i, negative)
      : value >= 0 ? colorAt(binPalettes.positive, i - (lower.length - positive), positive) : "#9daeb7");
  }
  const pct = value => Number.isFinite(value) ? value.toFixed(2) + "%" : "—";
  const signed = (value, digits = 2) => (value > 0 ? "+" : value < 0 ? "−" : "")
    + (value !== 0 && Math.abs(value) < 10 ** -digits ? "<" + (10 ** -digits).toFixed(digits) : Math.abs(value).toFixed(digits));
  function periodChange(current, previous, previousAt) {
    // Compare shares in percentage points; a missing adjacent observation is a gap.
    const reason = !previousAt ? "无上一时点" : !(current?.eligible > 0) || !Number.isFinite(current.value)
      ? "本期无有效数据" : !(previous?.eligible > 0) || !Number.isFinite(previous.value) ? "上期无有效数据" : "";
    return { previousAt, reason, points: reason ? null : current.value - previous.value,
      count: reason ? null : current.count - previous.count, eligible: reason ? null : current.eligible - previous.eligible };
  }
  function indexResult(data) {
    return { ...data, byAt: new Map(data.series.map(point => [point.at, point])),
      previousByAt: new Map(data.series.map((point, i) => [point.at, data.series[i - 1] || null])) };
  }
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const binLabels = (metric, bins) => bins.map((n, i) => i || metric === "amplitude" ? `[${i ? bins[i - 1] : 0}, ${n})%` : `< ${n}%`).concat(`≥ ${bins.at(-1)}%`);
  function timeGeometry(width, length) {
    const left = 66, right = width - 16, span = right - left - 2;
    // Reserve complete end slots and one pixel for the outer strokes.
    const x = index => left + 1 + span * (index + .5) / Math.max(1, length);
    const fractionAt = px => !length || !Number.isFinite(px) || px < left || px > right ? null : Math.max(0, Math.min(1, (px - left - 1) / span));
    const indexAt = px => { const fraction = fractionAt(px); return fraction === null ? null : Math.min(length - 1, Math.floor(fraction * length)); };
    return { width, left, right, x, fractionAt, indexAt };
  }

  function createLoadingIndicator(plot, label) {
    const indicator = plot.ownerDocument.createElement("div");
    indicator.className = "comparison-loading"; indicator.hidden = true;
    indicator.setAttribute("role", "status"); indicator.setAttribute("aria-live", "polite");
    indicator.innerHTML = '<div class="comparison-loading-card"><span class="comparison-loading-spinner" aria-hidden="true"></span><strong data-loading-title></strong><span data-loading-detail></span><progress max="1"></progress></div>';
    const title = indicator.querySelector("[data-loading-title]"), detail = indicator.querySelector("[data-loading-detail]"), progress = indicator.querySelector("progress");
    progress.setAttribute("aria-label", label + "载入进度"); plot.append(indicator);
    return (active, state = {}) => {
      indicator.hidden = !active;
      plot.setAttribute("aria-busy", String(active));
      title.textContent = state.title || "正在载入数据…";
      const known = Number.isInteger(state.processed) && Number.isInteger(state.total) && state.total > 0 && state.processed >= 0 && state.processed <= state.total;
      detail.textContent = known ? `${state.detail ? state.detail + " · " : ""}已处理 ${state.processed.toLocaleString("zh-CN")} / ${state.total.toLocaleString("zh-CN")} 项` : state.detail || "请稍候，完成后自动更新图表";
      progress.max = known ? state.total : 1;
      if (known) progress.value = state.processed; else progress.removeAttribute("value");
    };
  }

  function create({ root, toggle, request, initial, onChange, onCursor, onKey, onWheel, onPointer, onPan, readoutRoot, onOpenInformation,
    isPriceRefreshPending = () => false }) {
    let config;
    try { config = validate(initial || defaults()); } catch { config = defaults(); }
    let source = {}, result = null, signature = "", controller = null, job = null, timer = null, generation = 0;
    let retryCount = 0, retrySignature = "";
    let loading = false;
    let message = "等待参考行情…", cursor = null, cursorY = null, pinned = false, geometry = null, drag = null, suppressClick = false;
    let readingWindow = null, legendKey = "", windowLegendKey = "", readingWindowsKey = "";
    let cursorReadoutKey = [];
    let countConflictByAt = new Map();
    let statisticalBackgroundByAt = new Map();
    const isTransition = () => config.view === "transitionProbability";
    const isRecords = () => config.view === "records";
    const isBins = () => config.view.endsWith("Bins");
    const isThreshold = () => config.view.endsWith("Threshold");
    const isThresholdOverlay = () => config.view === "changeThreshold" && config.changeThresholdLayout === "overlay";
    const colorOf = key => config.windowColors[key];
    const activeWindows = () => isTransition() ? config.transition.afterWindows : isRecords() ? config.records.windows : config.comparisonMode === "fixed" ? ["fixed"] : config.windows;
    const windowHidden = key => config.hiddenWindows[config.view].includes(String(key));
    root.className = "comparison-statistics";
    root.innerHTML = `<div class="comparison-stats-toolbar comparison-stats-heading"><h4>统计副图</h4><label class="comparison-stats-tooltip-toggle"><input type="checkbox" data-cstats-show-tooltip>悬浮读数</label><button type="button" class="btn comparison-stats-open-readout" data-cstats-open-readout hidden>查看右侧读数</button><span class="comparison-stats-scope" data-cstats-scope>全部分页</span><span class="section-note" data-cstats-context></span><span class="section-note comparison-stats-range" data-cstats-range></span></div>
      <div class="comparison-stats-plot-heading"><h5 data-cstats-plot-title></h5><div class="comparison-stats-plot-actions" data-cstats-plot-actions hidden><div class="comparison-stats-layout-controls" data-cstats-layout-controls role="group" aria-label="涨跌阈值柱形模式" hidden><button type="button" class="btn" data-cstats-threshold-layout="grouped" aria-pressed="false">周期并排</button><button type="button" class="btn" data-cstats-threshold-layout="overlay" aria-pressed="false">周期叠放</button></div><label class="comparison-stats-delta-controls">环比效果<select data-cstats-delta-style aria-label="涨跌阈值环比效果"><option value="gain-solid">增实减虚</option><option value="gain-dashed">增虚减实</option></select></label></div></div>
      <div class="comparison-stats-empty" data-cstats-empty role="status" aria-live="polite" hidden>当前列表为空，暂无可统计对象。</div>
      <div class="comparison-stats-current" data-cstats-current hidden></div>
      <div class="comparison-stats-plot"><svg class="comparison-stats-backgrounds" aria-hidden="true"></svg><canvas class="comparison-stats-base" aria-hidden="true"></canvas><canvas class="comparison-stats-canvas" tabindex="0" role="img" aria-label="对比对象统计副图，红色背景为可见最高值，绿色背景为可见最低值，金色背景为短长周期命中数环比冲突；移动光标查看数值，点击固定，左右键移动，Esc取消固定"></canvas><div class="comparison-stats-tooltip" data-cstats-tooltip aria-hidden="true" hidden></div><span class="comparison-stats-cursor-date" data-cstats-cursor-date aria-hidden="true" hidden></span></div>
      <div class="comparison-stats-height-resize" data-cstats-height-resize role="separator" tabindex="0" aria-orientation="horizontal" aria-label="统计副图高度" title="上下拖拽调整统计副图高度，双击或按 Esc 恢复默认"><span>拖拽调整副图高度</span></div>
      <p class="comparison-stats-count-conflict" data-cstats-count-conflict role="status" aria-live="polite" hidden></p>
      <p class="comparison-stats-change-alert" data-cstats-change-alert-summary role="status" aria-live="polite" hidden></p>
      <div class="comparison-stats-legend"><div class="comparison-stats-legend-group" data-cstats-window-group><span class="comparison-stats-legend-label">窗口</span><div data-cstats-window-legend class="comparison-stats-legend-items" role="group" aria-label="窗口显隐"></div></div><div class="comparison-stats-legend-group comparison-stats-type-group"><span class="comparison-stats-legend-label" data-cstats-type-label>类型</span><div data-cstats-legend class="comparison-stats-legend-items" role="group" aria-label="类型显隐"></div></div><div class="comparison-stats-legend-actions"><span class="section-note">移动光标查看数值 · 点击图例切换显隐 · <i class="comparison-stats-extrema-key is-high" aria-hidden="true"></i>红背景＝最高 · <i class="comparison-stats-extrema-key is-low" aria-hidden="true"></i>绿背景＝最低 · <i class="comparison-stats-conflict-key" aria-hidden="true"></i>金背景＝短/长周期命中数环比反向</span><button type="button" class="btn" data-cstats-show-all>全部显示</button></div></div>
      <div class="comparison-stats-tabs" role="group" aria-label="统计副图视图">${Object.entries(views).map(([key, label]) => `<button type="button" class="btn" data-cstats-view="${key}" aria-pressed="false">${label}</button>`).join("")}</div>
      <div class="comparison-stats-change-settings" role="group" aria-label="环比数据变化提醒"><label><input type="checkbox" data-cstats-change-alert>大幅变化提醒</label><label>绝对变化 ≥ <input type="number" min="0.01" max="100" step="any" data-cstats-change-points aria-label="大幅变化提醒阈值（百分点）"> 个百分点</label><span class="section-note">环比＝较上一时间点的变化</span><span data-cstats-change-error role="alert"></span></div>
      <section class="comparison-stats-parameters"><div class="comparison-stats-parameters-heading"><button type="button" class="comparison-stats-edit" data-cstats-parameters aria-expanded="true">参数配置<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="m4 10 4-4 4 4" fill="none" stroke="currentColor" stroke-width="1.5"/></svg></button><span class="section-note" data-cstats-parameter-note></span></div>
      <form class="comparison-stats-form" data-cstats-form novalidate><div class="comparison-stats-form-fields"><label class="comparison-stats-mode">统计基准 <select data-cstats-mode aria-label="统计副图基准"><option value="fixed">跟随主图0轴</option><option value="relative">近N个交易日</option></select></label><fieldset class="comparison-stats-window-fields" data-cstats-window-fields><legend class="sr-only" data-cstats-window-title>比较窗口</legend><span class="comparison-stats-field-label" aria-hidden="true">比较窗口</span><div class="comparison-stats-windows" data-cstats-windows></div><div class="comparison-stats-custom"><label><span data-cstats-window-unit>自定义交易日</span> <input data-cstats-custom type="number" inputmode="numeric" min="1" max="3840" step="1" placeholder="1—3840" aria-label="统计自定义交易日"></label><button type="button" class="btn" data-cstats-add>添加</button></div><details class="comparison-stats-presets"><summary>常用窗口</summary><div>${[1, 3, 5, 10, 20].map(n => `<button type="button" class="btn" data-cstats-window="${n}">${n}日</button>`).join("")}</div></details><small class="section-note comparison-stats-window-help" data-cstats-window-help></small></fieldset>
      <label class="comparison-stats-fixed-color" data-cstats-fixed-color-field>主图0轴颜色<input type="color" aria-label="主图0轴窗口颜色" data-cstats-fixed-color></label>
      ${[["change", "涨跌幅"], ["amplitude", "振幅"]].map(([key, label]) => `<fieldset data-cstats-metric="${key}"><legend>${label}</legend><label data-cstats-threshold-field><span>大于</span><input type="number" step="any" ${key === "amplitude" ? 'min="0"' : ""} aria-label="${label}大于（%）" data-cstats-${key}-greater required><span>%</span></label><label data-cstats-threshold-field><span>小于</span><input type="number" step="any" ${key === "amplitude" ? 'min="0"' : ""} aria-label="${label}小于（%）" data-cstats-${key}-less required><span>%</span></label><label class="comparison-stats-bins" data-cstats-bin-field>分档边界（%）<input type="text" aria-label="${label}分档边界（%），逗号分隔" data-cstats-${key}-bins required></label><small class="section-note comparison-stats-metric-help" data-cstats-metric-help></small></fieldset>`).join("")}
      <label data-cstats-algorithm-field>振幅算法 <select data-cstats-algorithm><option value="span">整段振幅</option><option value="max">单根最大振幅</option><option value="mean">单根平均振幅</option></select></label>
      <fieldset data-cstats-transition-fields hidden><legend>0轴前后交易日窗口</legend><label>前N日 <input type="number" min="1" max="3840" step="1" data-cstats-before-days required></label><label class="comparison-stats-bins">后M日（最多8个，逗号分隔）<input type="text" data-cstats-after-windows required></label></fieldset>
      <div class="comparison-stats-applied" data-cstats-applied aria-label="参与计算的窗口" hidden></div></div><div class="comparison-stats-form-actions"><button type="submit" class="btn primary">应用参数</button><span data-cstats-error role="alert"></span></div></form></section>
      <div data-cstats-transition-cursor class="comparison-stats-reading comparison-transition-cursor" aria-live="polite" hidden></div>
      <div data-cstats-reading class="comparison-stats-reading" hidden><div class="comparison-stats-reading-heading" data-cstats-reading-at aria-live="polite"></div><div class="comparison-stats-reading-picker" data-cstats-reading-windows role="group" aria-label="查看窗口读数"></div><div class="comparison-stats-reading-detail" data-cstats-reading-detail></div><div class="comparison-stats-reading-footer"><span data-cstats-reading-summary></span><button type="button" class="btn comparison-stats-all-readings" data-cstats-all-readings aria-expanded="false">全部窗口读数</button></div><div class="comparison-stats-table-scroll" tabindex="0" role="region" aria-label="全部窗口统计读数"><table data-cstats-table></table></div><p class="section-note comparison-stats-reading-note" data-cstats-reading-note></p></div>
      <p class="section-note comparison-stats-status" data-cstats-status role="status"></p>
      <details class="comparison-stats-method"><summary>统计口径与缺失说明 <span data-cstats-method-summary></span></summary><p class="section-note" data-cstats-method-text></p><p class="section-note" data-cstats-order></p><div data-cstats-reasons></div></details>`;
    const el = name => root.querySelector(`[data-cstats-${name}]`), canvas = root.querySelector(".comparison-stats-canvas"),
      baseCanvas = root.querySelector(".comparison-stats-base"), backgroundSvg = root.querySelector(".comparison-stats-backgrounds");
    const loadingIndicator = createLoadingIndicator(canvas.parentElement, "统计副图");
    const statsPlot = canvas.parentElement, statsHeightHandle = el("height-resize");
    const minStatsHeight = 160, maxStatsHeight = 720, statsHeightKey = "kline30.comparison-stats-height.v1";
    let statsHeight = null, statsHeightDrag = null;
    try {
      const saved = Number(window.localStorage.getItem(statsHeightKey));
      if (Number.isInteger(saved) && saved >= minStatsHeight && saved <= maxStatsHeight) statsHeight = saved;
    } catch { }
    if (readoutRoot) {
      readoutRoot.className = "comparison-stats-side";
      readoutRoot.innerHTML = `<h3>统计副图 · 光标读数</h3><p class="comparison-stats-side-view" data-cstats-side-view></p><p class="comparison-stats-side-at" data-cstats-side-at></p><p class="section-note" role="status" data-cstats-side-status></p><p class="comparison-stats-change-alert" data-cstats-side-change-alert hidden></p><label class="comparison-stats-side-picker" data-cstats-side-picker>查看窗口<select data-cstats-side-window></select></label><div data-cstats-side-cursor></div><div class="comparison-stats-side-detail" data-cstats-side-detail></div><p class="section-note" data-cstats-side-summary></p><p class="section-note" data-cstats-side-note></p>`;
    }
    const side = name => readoutRoot?.querySelector(`[data-cstats-side-${name}]`);
    function tooltipControls() {
      el("show-tooltip").checked = config.showTooltip;
      el("open-readout").hidden = config.showTooltip || !onOpenInformation;
    }
    el("form").id = `comparison-stats-parameters-${++instanceCounter}`;
    el("parameters").setAttribute("aria-controls", el("form").id);
    const customFields = el("custom").closest(".comparison-stats-custom"), addWindow = document.createElement("button");
    customFields.id = `comparison-stats-custom-${instanceCounter}`;
    addWindow.type = "button"; addWindow.className = "btn comparison-stats-add-window"; addWindow.dataset.cstatsCustomToggle = "";
    addWindow.textContent = "添加窗口"; addWindow.setAttribute("aria-controls", customFields.id);
    el("windows").after(addWindow);
    let customExpanded = false;
    function customWindowControls() {
      const compact = isBins() || isThreshold();
      addWindow.hidden = !compact; addWindow.setAttribute("aria-expanded", String(customExpanded));
      customFields.hidden = compact && !customExpanded;
      el("window-help").hidden = compact && !customExpanded;
      root.querySelector(".comparison-stats-presets").hidden = compact && !customExpanded;
    }
    addWindow.addEventListener("click", () => {
      if (source.stale) return;
      customExpanded = !customExpanded; customWindowControls();
      if (customExpanded) el("custom").focus({ preventScroll: true });
    });
    let draftWindows = [...config.windows], draftColors = { ...config.windowColors };
    function windows() {
      assignColors(draftColors, draftWindows);
      el("windows").innerHTML = draftWindows.map(n => `<span class="comparison-stats-window-setting"><label><span class="sr-only">${n}${isRecords() ? "根" : "日"}窗口颜色</span><input type="color" value="${draftColors[n]}" data-cstats-window-color="${n}" aria-label="${n}${isRecords() ? "根" : "日"}窗口颜色"></label><button type="button" class="btn" style="border-color:${draftColors[n]};color:${draftColors[n]}" data-cstats-remove="${n}" aria-label="移除${n}${isRecords() ? "根" : "日"}窗口">${n}${isRecords() ? "根" : "日"} ×</button></span>`).join("");
      root.querySelectorAll("[data-cstats-window]").forEach(button => { const n = button.dataset.cstatsWindow; button.textContent = n + (isRecords() ? "根" : "日"); button.style.borderColor = draftColors[n] || ""; });
      root.querySelectorAll("[data-cstats-window]").forEach(button => button.setAttribute("aria-pressed", String(draftWindows.includes(Number(button.dataset.cstatsWindow)))));
    }
    function parameters() {
      draftWindows = [...(isRecords() ? config.records.windows : config.windows)]; draftColors = { ...config.windowColors }; windows();
      el("mode").value = isTransition() ? "fixed" : config.comparisonMode;
      for (const metric of ["change", "amplitude"]) {
        for (const side of ["greater", "less"]) el(`${metric}-${side}`).value = config[metric].thresholds[side];
        el(`${metric}-bins`).value = config[metric].bins.join(", ");
      }
      el("fixed-color").value = draftColors.fixed;
      el("algorithm").value = config.amplitudeAlgorithm;
      el("before-days").value = config.transition.beforeDays;
      el("after-windows").value = config.transition.afterWindows.join(", ");
      el("error").textContent = "";
    }
    function controls() {
      tooltipControls();
      el("change-alert").checked = config.changeAlert.enabled;
      el("change-points").value = config.changeAlert.points;
      el("change-points").disabled = !config.changeAlert.enabled;
      el("change-error").textContent = "";
      toggle.setAttribute("aria-pressed", String(config.enabled));
      root.hidden = !config.enabled;
      root.querySelectorAll("[data-cstats-view]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.cstatsView === config.view)));
      el("mode").closest("label").hidden = isRecords();
      el("mode").disabled = isTransition() || isRecords();
      el("layout-controls").hidden = config.view !== "changeThreshold";
      el("plot-actions").hidden = config.view !== "changeThreshold";
      el("delta-style").value = config.changeThresholdDeltaStyle;
      root.querySelectorAll("[data-cstats-threshold-layout]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.cstatsThresholdLayout === config.changeThresholdLayout)));
      const thresholdLayoutNote = isThresholdOverlay()
        ? "各周期同中心、等宽叠放，按各自真实占比绘制，上涨在0轴上方、下跌在下方；完全重合时可用窗口图例逐个查看。"
        : "同一比较窗口的上涨、下跌共用一个柱位，分别位于0轴上方和下方，不同窗口并排。";
      const thresholdDeltaNote = config.changeThresholdDeltaStyle === "gain-dashed"
        ? "环比增长的差额使用窗口色空心虚线框，减少的差额在当期柱端之外使用窗口色实心块及实线边框。"
        : "仅环比新增的差额填充实心；较上一时间点减少的差额在当期柱端之外以窗口色空心虚线表示。";
      el("method-text").textContent = isTransition()
        ? "前期收益＝0轴收盘÷前N交易日收盘−1，后期收益＝目标收盘÷0轴收盘−1；按原始精度判断正负零。N/M按共同交易日历偏移，固定端点用15:00收盘，分钟0轴保留实际时间。概率＝同时满足前期条件和后期方向的数量÷该前期组内后期价格有效数量；后平盘计入有效分母，前平盘单独计数。未到期不使用部分数据，零有效显示—。曲线仅绘制0轴之后，红线表示后涨、绿线表示后跌，实线表示前涨、虚线表示前跌。统计全部分页、手动加入及指数并去重；隐藏仅影响绘图。"
        : isRecords() ? "新高：当前最高价严格大于此前N根当前周期K线的最高价；新低：当前最低价严格小于此前N根的最低价。不含当前根，相等不算突破，同一对象可同时命中。N按分钟、周月聚合柱或参考涨跌段计算，使用完整历史，包含隐藏时段。各项占比＝命中数÷该窗口有效对象数；两项独立，不要求合计100%。股票使用当前复权，指数使用原始点位；行情、价格或因子缺失单独计数，零有效显示—并断线。窗口同色，新高实线、新低虚线；隐藏不改变纵轴尺度。"
        : "占比＝命中数÷该时点有效对象数；缺失单独计数。每个比较窗口可单独设置颜色，涨跌阈值的柱体边框、环比差额、窗口图例及读数使用该窗口颜色，向上表示大于，向下表示小于。" + (config.view === "changeThreshold" ? thresholdLayoutNote + "默认柱体为空心实线，0轴至当期柱端整块铺浅半透明底色，上涨（大于）淡红、下跌（小于）淡绿。" + thresholdDeltaNote + "同窗口、同阈值分别比较，首点或上一点缺失时仅画带浅底色的当期空心实线柱。" : "") + "方向和振幅阈值柱使用窗口色，读数红涨绿跌，平盘为同色线。分档保留档位颜色，以彩色外框区分窗口。分档左闭右开，包含尾档；阈值严格比较，两条件独立、允许重叠。隐藏图例仅影响绘图，原始命中数量、占比和分母不变；分档按原占比从0重新堆叠，不重新归一化。统计全部分页及手动加入的对象和指数，按标识去重。";
      root.classList.toggle("is-transition", isTransition());
      const setField = (element, off) => {
        element.hidden = off;
        element.querySelectorAll("input, select, button").forEach(input => input.disabled = off);
      };
      setField(el("window-fields"), isTransition() || !isRecords() && el("mode").value === "fixed");
      setField(el("fixed-color-field"), isTransition() || isRecords() || el("mode").value !== "fixed");
      el("window-title").textContent = isRecords() ? "比较窗口（当前周期K线）" : "比较窗口（交易日）";
      el("window-unit").textContent = isRecords() ? "自定义根数" : "自定义交易日";
      el("custom").setAttribute("aria-label", isRecords() ? "统计自定义K线根数" : "统计自定义交易日");
      el("window-help").textContent = `点击窗口旁色块修改颜色，应用参数后生效；1—3840${isRecords() ? "根当前周期K线" : "个交易日"}，最多8个窗口`;
      el("parameter-note").textContent = isRecords() ? "当前周期K线" : isTransition() ? "前后交易日窗口" : "当前视图参数";
      el("method-summary").textContent = isRecords() ? "当前周期K线 · 不含当前根 · 严格突破" : "完整行情 · 缺失单独计数";
      root.querySelectorAll("[data-cstats-metric]").forEach(element => {
        const off = isRecords() || isTransition() || config.view === "direction" || element.dataset.cstatsMetric !== metricOf(config.view);
        setField(element, off);
        element.querySelector("legend").classList.toggle("sr-only", isBins());
        element.querySelectorAll("[data-cstats-threshold-field], [data-cstats-bin-field]").forEach(field => setField(field, off || field.hasAttribute("data-cstats-bin-field") !== config.view.endsWith("Bins")));
        element.querySelector("[data-cstats-metric-help]").textContent = isBins()
          ? `逗号分隔 · 左闭右开 · ${element.dataset.cstatsMetric === "amplitude" ? "从0起，含尾档" : "包含两侧尾档"}` : "严格大于／小于 · 两项独立统计";
      });
      setField(el("algorithm-field"), !config.view.startsWith("amplitude"));
      setField(el("transition-fields"), !isTransition());
      el("applied").hidden = !isTransition();
      el("applied").innerHTML = isTransition() ? [`<span>前${config.transition.beforeDays}日</span>`, ...config.transition.afterWindows.map(n => `<span style="border-color:${colorOf(n)};color:${colorOf(n)}">后${n}日</span>`)].join("") : "";
      customWindowControls();
    }
    function stop(clear = true) {
      ++generation; clearTimeout(timer); timer = null; controller?.abort(); controller = null;
      loading = false; countConflictByAt = new Map(); statisticalBackgroundByAt = new Map();
      backgroundSvg.replaceChildren();
      const conflict = el("count-conflict");
      if (conflict) { conflict.hidden = true; conflict.textContent = ""; }
      const previous = job; job = null; signature = "";
      if (previous && ["queued", "running"].includes(previous.status)) cancel(previous.id);
      if (clear) { result = null; render(); }
    }
    function cancel(id) { return request(`/api/indicator-stats/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST", body: {}, keepalive: true }).catch(() => {}); }
    function body() {
      if (!source.active || source.stale || !source.context?.timeline?.length) return null;
      const context = source.context, timeline = context.statisticsTimeline || context.timeline, metric = metricOf(config.view);
      const codes = [...new Set(source.stocks.map(stock => stock.key))].sort();
      if (!codes.length) return null;
      const common = { consumer: "comparison-stats", codes, reference: context.stockKey,
        timeline, period: context.period, adjust: context.adjust, baselineDate: context.baselineDate, cycleContext: context.cycleContext };
      if (isRecords()) return { ...common, analysis: "records", windows: [...config.records.windows] };
      if (isTransition()) return { ...common, analysis: "transition", baselineAt: source.baselineAt || context.timeline[0], ...copy(config.transition) };
      return { ...common,
        comparisonMode: config.comparisonMode, ...(config.comparisonMode === "fixed" ? { baselineAt: source.baselineAt || context.timeline[0] } : { windows: config.windows }),
        metric, ...copy(config[metric]), amplitudeAlgorithm: config.amplitudeAlgorithm };
    }
    function validResult(data, params) {
      if (params.analysis === "transition") return validTransitionResult(data, params);
      if (params.analysis === "records") return validRecordsResult(data, params);
      if (data?.algorithmVersion !== 3) throw new Error("统计算法版本无效。");
      if (data?.metric !== params.metric || data.period !== params.period || data.adjust !== params.adjust
        || data.scopeTotal !== params.codes.length || data.comparisonMode !== params.comparisonMode
        || data.amplitudeAlgorithm !== params.amplitudeAlgorithm || JSON.stringify(data.windows) !== JSON.stringify(params.windows || [])
        || data.thresholds?.greater !== params.thresholds.greater || data.thresholds?.less !== params.thresholds.less
        || JSON.stringify(data.bins) !== JSON.stringify(params.bins) || !Array.isArray(data.series) || data.series.length !== params.timeline.length) throw new Error("统计副图结果与当前请求不一致。");
      data.series.forEach((point, i) => {
        if (point.at !== params.timeline[i] || point.windows?.length !== (params.windows?.length || 1)) throw new Error("统计副图时间轴或窗口无效。");
        point.windows.forEach((row, w) => {
          if (row.window !== (params.windows?.[w] ?? null) || params.baselineAt && row.baselineAt !== params.baselineAt
            || !Number.isInteger(row.eligible) || row.eligible < 0 || row.eligible > data.scopeTotal || row.missing !== data.scopeTotal - row.eligible
            || row.baselineAt !== null && (typeof row.baselineAt !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(row.baselineAt)
              || params.comparisonMode === "relative" && row.baselineAt >= point.at)
            || ["direction", "thresholds", "bins"].some(field => {
              const counts = Object.values(row[field] || {}), rates = Object.values(row.rates?.[field] || {});
              return counts.length !== (field === "direction" ? 3 : field === "thresholds" ? 2 : params.bins.length + 1)
                || rates.length !== counts.length || counts.some((n, k) => !Number.isInteger(n) || n < 0 || n > row.eligible
                  || (row.eligible ? !Number.isFinite(rates[k]) || Math.abs(rates[k] - n / row.eligible * 100) > 1e-6 : rates[k] !== null))
                || field !== "thresholds" && counts.reduce((a, b) => a + b, 0) !== row.eligible;
            }) || row.flat !== row.direction.flat) throw new Error("统计副图数量或占比无效。");
        });
      });
      return indexResult(data);
    }
    function validRecordsResult(data, params) {
      const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object"
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value ?? null;
      const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
      const count = n => Number.isInteger(n) && n >= 0 && n <= params.codes.length;
      if (!data || data.analysis !== "records" || data.algorithmVersion !== 3 || data.period !== params.period || data.adjust !== params.adjust
        || data.reference !== params.reference || !same(data.codes, params.codes) || !same(data.baselineDate, params.baselineDate)
        || !same(data.cycleContext, params.cycleContext) || data.scopeTotal !== params.codes.length || !same(data.windows, params.windows)
        || !Array.isArray(data.series) || data.series.length !== params.timeline.length) throw new Error("新高新低结果与当前请求不一致。");
      data.series.forEach((point, i) => {
        if (!point || point.at !== params.timeline[i] || !Array.isArray(point.windows) || point.windows.length !== params.windows.length) throw new Error("新高新低时间轴或窗口无效。");
        point.windows.forEach((row, w) => {
          if (!row || row.window !== params.windows[w] || !count(row.eligible) || !count(row.missing) || row.eligible + row.missing !== data.scopeTotal
            || Object.keys(row.counts || {}).sort().join(",") !== "high,low" || Object.keys(row.rates || {}).sort().join(",") !== "high,low"
            || ["high", "low"].some(key => !count(row.counts[key]) || row.counts[key] > row.eligible
              || (row.eligible ? !Number.isFinite(row.rates[key]) || Math.abs(row.rates[key] - row.counts[key] / row.eligible * 100) > 1e-6 : row.rates[key] !== null))
            || !row.reasons || Array.isArray(row.reasons) || typeof row.reasons !== "object"
            || Object.entries(row.reasons).some(([key, n]) => !key.trim() || !count(n) || !n)
            || Object.values(row.reasons).reduce((a, b) => a + b, 0) !== row.missing) throw new Error("新高新低数量、占比或缺失原因无效。");
        });
      });
      return indexResult(data);
    }
    function validTransitionResult(data, params) {
      const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object"
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value ?? null;
      const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
      const stamp = at => {
        if (typeof at !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(at)) return false;
        const date = new Date(at.replace(" ", "T") + ":00Z");
        return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 16).replace("T", " ") === at;
      };
      const count = n => Number.isInteger(n) && n >= 0 && n <= params.codes.length;
      const reasonCounts = (reasons, missing) => reasons && !Array.isArray(reasons) && typeof reasons === "object"
        && Object.entries(reasons).every(([key, n]) => key.trim() && count(n) && n > 0)
        && Object.values(reasons).reduce((a, b) => a + b, 0) === missing;
      if (!data || data.analysis !== "transition" || data.algorithmVersion !== 3 || data.period !== params.period || data.adjust !== params.adjust
        || data.reference !== params.reference || !same(data.codes, params.codes) || !same(data.baselineDate, params.baselineDate)
        || !same(data.cycleContext, params.cycleContext) || data.scopeTotal !== params.codes.length || data.baselineAt !== params.baselineAt
        || data.beforeDays !== params.beforeDays || !same(data.afterWindows, params.afterWindows)
        || data.beforeAt !== null && (!stamp(data.beforeAt) || !data.beforeAt.endsWith("15:00") || data.beforeAt >= params.baselineAt)
        || !Array.isArray(data.series) || data.series.length !== params.timeline.length
        || !Array.isArray(data.horizons) || data.horizons.length !== params.afterWindows.length) throw new Error("0轴前后概率结果与当前请求不一致。");
      const before = data.beforeGroups;
      if (!before || ![before.up, before.down, before.flat, before.missing].every(count)
        || before.up + before.down + before.flat + before.missing !== data.scopeTotal
        || !reasonCounts(before.reasons, before.missing) || data.beforeAt === null && before.missing !== data.scopeTotal) throw new Error("0轴前后概率前期分组无效。");
      const check = groups => {
        if (!groups || Object.keys(groups).sort().join(",") !== "down,up") throw new Error("0轴前后概率条件组无效。");
        for (const side of ["up", "down"]) {
          const row = groups[side];
          if (!row || row.cohortTotal !== before[side] || !count(row.eligible) || !count(row.missing)
            || row.eligible + row.missing !== row.cohortTotal || !reasonCounts(row.reasons, row.missing)
            || Object.keys(row.counts || {}).sort().join(",") !== "down,flat,up" || Object.keys(row.rates || {}).sort().join(",") !== "down,flat,up"
            || ["up", "down", "flat"].some(key => !count(row.counts[key]) || row.counts[key] > row.eligible
              || (row.eligible ? !Number.isFinite(row.rates[key]) || Math.abs(row.rates[key] - row.counts[key] / row.eligible * 100) > 1e-6 : row.rates[key] !== null))
            || Object.values(row.counts).reduce((a, b) => a + b, 0) !== row.eligible) throw new Error("0轴前后概率数量或占比无效。");
        }
      };
      data.series.forEach((point, i) => {
        if (!point || point.at !== params.timeline[i] || point.at <= params.baselineAt && point.groups !== null) throw new Error("0轴前后概率时间轴无效。");
        if (point.at > params.baselineAt) check(point.groups);
      });
      let previousAt = params.baselineAt, unavailable = false;
      data.horizons.forEach((row, i) => {
        if (!row || row.days !== params.afterWindows[i] || row.at !== null && (!stamp(row.at) || !row.at.endsWith("15:00") || row.at <= previousAt || unavailable)) throw new Error("0轴前后概率固定窗口无效。");
        check(row.groups);
        if (row.at === null) {
          unavailable = true;
          if (["up", "down"].some(side => row.groups[side].eligible !== 0)) throw new Error("未到期窗口不能返回部分价格。");
        } else previousAt = row.at;
      });
      return indexResult(data);
    }
    async function observe(next, token, params) {
      if (token !== generation) { if (["queued", "running"].includes(next.status)) cancel(next.id); return; }
      job = next;
      if (["failed", "cancelled"].includes(job.status)) throw new Error(job.error || "统计已取消。");
      if (job.status !== "complete") {
        message = `${job.phase || "正在计算"} · ${job.processed || 0}/${job.total || 0}项`; render();
        timer = setTimeout(() => request(`/api/indicator-stats/jobs/${encodeURIComponent(job.id)}`, { signal: controller.signal })
          .then(status => observe(status, token, params)).catch(error => failure(error, token)), 800);
        return;
      }
      message = "统计计算完成，正在载入结果…"; render();
      const data = await request("/api/indicator-stats/query", { method: "POST", signal: controller.signal, body: { consumer: "comparison-stats", version: job.version || job.id } });
      if (token !== generation) return;
      result = validResult(data, params); loading = false; retryCount = 0; message = params.analysis === "records"
        ? `${params.codes.length}个去重对象 · 此前${params.windows.join("、")}根当前周期K线 · 完整历史计算`
        : params.analysis === "transition"
        ? `${params.codes.length}个去重对象 · 跟随主图实际0轴 ${params.baselineAt} · 前${params.beforeDays}日 → 后${params.afterWindows.join("、")}日 · 0轴及之前留空`
        : `${params.codes.length}个去重对象 · ${config.comparisonMode === "fixed" ? "跟随主图实际0轴" : "共同交易日历 · " + config.windows.join("、") + "日"} · ${params.metric === "amplitude" ? ({ span: "整段", max: "单根最大", mean: "单根平均" })[config.amplitudeAlgorithm] + "振幅 · " : ""}完整行情计算`;
      render();
    }
    function transientDependencyError(value) {
      const message = String(value || "");
      return ["期间更新", "依赖已变化", "版本已过期", "尚未完成或已失效", "缓存已过期"]
        .some(fragment => message.includes(fragment));
    }
    function failure(error, token) {
      if (token !== generation || error?.name === "AbortError" || error?.cancelled) return;
      loading = false; result = null; job = null;
      const detail = error?.message || String(error);
      if (transientDependencyError(detail) && retryCount < 2) {
        const waiting = "正在等待对比行情和复权因子更新，完成后自动重试统计…";
        const retry = () => {
          timer = null;
          if (token !== generation || !source.active || source.stale || !config.enabled) return;
          // Keep the current signature until ready so other syncs cannot bypass the wait.
          if (isPriceRefreshPending()) {
            if (message !== waiting) { message = waiting; render(); }
            timer = setTimeout(retry, 1000);
            return;
          }
          retryCount += 1; signature = "";
          sync(source);
        };
        loading = true;
        message = isPriceRefreshPending() ? waiting : `统计依赖在计算期间更新，正在自动重试（${retryCount + 1}/2）…`;
        render();
        timer = setTimeout(retry, retryCount === 0 ? 1000 : 2000);
        return;
      }
      message = "统计副图：" + detail; render();
    }
    function sync(next = source, refresh = false) {
      const entering = next.active && !source.active;
      source = next; controls();
      if (entering && config.enabled && !config.showTooltip) onOpenInformation?.();
      root.inert = Boolean(source.stale);
      if (!config.enabled || !source.active) { stop(); return; }
      const params = body();
      if (!params) {
        message = source.stale ? "名单或行情更新中，暂停统计…"
          : !(source.stocks || []).length ? "当前列表为空，暂无可统计对象。"
          : "等待参考行情…";
        stop(); return;
      }
      const key = JSON.stringify(params);
      if (refresh || key !== retrySignature) { retryCount = 0; retrySignature = key; }
      if (!refresh && key === signature) { render(); return; }
      stop(false); signature = key; result = null; loading = true; message = "正在准备对比统计…"; render();
      const token = generation; controller = new AbortController();
      // Creation is not aborted: a late job must be observed and explicitly cancelled.
      request("/api/indicator-stats/jobs", { method: "POST", body: { ...params, refresh } })
        .then(status => observe(status, token, params)).catch(error => failure(error, token));
    }
    function groups() {
      if (isTransition()) return [
        { label: "前涨→后涨", key: "upUp", before: "up", after: "up", color: "#ef6573", dashed: false },
        { label: "前涨→后跌", key: "upDown", before: "up", after: "down", color: "#39bd8b", dashed: false },
        { label: "前跌→后涨", key: "downUp", before: "down", after: "up", color: "#ef6573", dashed: true },
        { label: "前跌→后跌", key: "downDown", before: "down", after: "down", color: "#39bd8b", dashed: true }
      ];
      if (isRecords()) return [{ label: "新高（实线）", field: "counts", key: "high", color: "#ef6573" }, { label: "新低（虚线）", field: "counts", key: "low", color: "#39bd8b", dashed: true }];
      const metric = metricOf(config.view);
      if (isBins()) {
        const colors = binColors(metric, config[metric].bins);
        return binLabels(metric, config[metric].bins).map((label, i) => ({ label, field: "bins", key: i, color: colors[i], sign: 1 }));
      }
      if (config.view === "direction") return [{ label: "上涨", key: "up", color: "#ef6573", sign: 1 }, { label: "下跌", key: "down", color: "#39bd8b", sign: -1 }, { label: "平盘", key: "flat", color: "#9ca5b5", sign: 1 }].map(g => ({ ...g, field: "direction" }));
      return [{ label: `大于 ${config[metric].thresholds.greater}%`, key: "greater", color: "#ef6573", sign: 1 }, { label: `小于 ${config[metric].thresholds.less}%`, key: "less", color: "#39bd8b", sign: -1 }].map(g => ({ ...g, field: "thresholds" }));
    }
    const hidden = item => config.hiddenSeries[config.view].includes(String(item.key));
    const windowKey = row => row.window === null ? "fixed" : String(row.window);
    const windowLabel = row => row.window === null ? "主图0轴" : row.window + (isRecords() ? "根" : "日");
    const seriesColor = (row, item) => config.view === "changeThreshold" ? colorOf(windowKey(row)) : item.color;
    const rateOf = (row, item) => isRecords() ? row.rates[item.key] : row.rates[item.field][item.key];
    const windowTitle = row => `${windowLabel(row)}${windowHidden(windowKey(row)) ? "（已隐藏）" : ""}`;
    const reasons = row => Object.entries(row.reasons || {}).map(([reason, count]) => `${esc(reason)} ${count}项`).join(" · ");
    const readingState = () => pinned ? "已固定" : cursor === null ? "最新读数" : "光标读数";
    const shortLabel = item => item.label.replace(/（.*?）/g, "");
    function changeOf(point, row, item) {
      const previous = result?.previousByAt.get(point.at);
      const previousRow = isTransition() ? previous?.groups?.[item.before]
        : previous?.windows.find(other => other.window === row.window);
      const value = current => current && ({ eligible: current.eligible,
        value: isTransition() ? current.rates[item.after] : rateOf(current, item),
        count: isTransition() ? current.counts[item.after] : current[item.field][item.key] });
      return periodChange(value(row), value(previousRow), previous?.at);
    }
    function countConflictAt(point) {
      if (!point || isTransition() || (!isRecords() && config.comparisonMode === "fixed")) return [];
      const previous = result?.previousByAt.get(point.at);
      const rows = point.windows.filter(row => typeof row.window === "number" && !windowHidden(windowKey(row)));
      if (!previous || rows.length < 2) return [];
      const ordered = [...rows].sort((a, b) => a.window - b.window), short = ordered[0], long = ordered.at(-1);
      const previousFor = row => previous.windows.find(other => other.window === row.window);
      const countFor = (row, item) => row?.[item.field]?.[item.key];
      return groups().filter(item => !hidden(item)).flatMap(item => {
        const shortBefore = countFor(previousFor(short), item), shortNow = countFor(short, item);
        const longBefore = countFor(previousFor(long), item), longNow = countFor(long, item);
        if (![shortBefore, shortNow, longBefore, longNow].every(Number.isInteger)) return [];
        const shortDelta = shortNow - shortBefore, longDelta = longNow - longBefore;
        if (!(shortDelta > 0 && longDelta < 0 || shortDelta < 0 && longDelta > 0)) return [];
        return [{ item, short, long, shortDelta, longDelta }];
      });
    }
    function visibleValuesAt(point) {
      if (!point) return [];
      if (isTransition()) return groups().filter(item => !hidden(item))
        .map(item => point.groups?.[item.before]?.rates?.[item.after]).filter(Number.isFinite);
      return point.windows.filter(row => !windowHidden(windowKey(row))).flatMap(row =>
        groups().filter(item => !hidden(item)).map(item => rateOf(row, item))).filter(Number.isFinite);
    }
    function visibleExtrema() {
      const timeline = source.context?.timeline || [], columnValues = new Map();
      let highest = -Infinity, lowest = Infinity;
      for (const at of timeline) {
        const values = visibleValuesAt(result?.byAt.get(at));
        if (!values.length) continue;
        const high = Math.max(...values), low = Math.min(...values);
        highest = Math.max(highest, high); lowest = Math.min(lowest, low);
        columnValues.set(at, { high, low });
      }
      if (!columnValues.size || !Number.isFinite(highest) || !Number.isFinite(lowest) || Math.abs(highest - lowest) < 1e-9) return [];
      return timeline.flatMap(at => {
        const values = columnValues.get(at);
        if (!values) return [];
        return [{ at, high: Math.abs(values.high - highest) < 1e-9, low: Math.abs(values.low - lowest) < 1e-9 }];
      }).filter(item => item.high || item.low);
    }
    function updateCountConflictReadout() {
      const node = el("count-conflict");
      if (!node) return;
      const at = source.context?.timeline?.[cursor ?? source.context?.timeline?.length - 1];
      const current = at ? countConflictByAt.get(at) || [] : [];
      node.hidden = !countConflictByAt.size;
      if (!countConflictByAt.size) { node.textContent = ""; return; }
      if (!current.length) {
        node.textContent = `金色背景：当前图有 ${countConflictByAt.size} 个时点出现短周期与长周期命中数环比方向相反；将光标移到金色时段查看明细。`;
        return;
      }
      const short = current[0].short.window, long = current[0].long.window;
      const details = current.map(conflict => `${shortLabel(conflict.item)}（短${signed(conflict.shortDelta, 0)} / 长${signed(conflict.longDelta, 0)}）`);
      node.textContent = `金色背景 · ${at} · 短${short}${isRecords() ? "根" : "日"}与长${long}${isRecords() ? "根" : "日"}命中数环比反向：${details.slice(0, 3).join("、")}${details.length > 3 ? `；另 ${details.length - 3} 项` : ""}`;
    }
    const largeChange = change => config.changeAlert.enabled && Number.isFinite(change.points) && Math.abs(change.points) >= config.changeAlert.points;
    function changeHtml(change, compact = false) {
      if (change.reason) return `<small class="comparison-stats-change is-unavailable" data-cstats-change>环比 —（${change.reason}）</small>`;
      const large = largeChange(change), coverage = change.eligible ? ` · 有效 ${signed(change.eligible, 0)}项` : "";
      if (compact) return `<small class="comparison-stats-change is-compact-change${large ? " is-large-change" : ""}" data-cstats-change data-change-points="${change.points}" title="${esc(`较 ${change.previousAt}${coverage}`)}">环比 ${esc(signed(change.points))} 个百分点 · 命中 ${signed(change.count, 0)}项${large ? ' <em class="comparison-stats-change-badge">大幅变化</em>' : ""}</small>`;
      return `<small class="comparison-stats-change${large ? " is-large-change" : ""}" data-cstats-change data-change-points="${change.points}" title="${esc(`较 ${change.previousAt}；占比差以百分点表示；命中 ${signed(change.count, 0)}项${coverage}`)}"><span>环比 ${esc(signed(change.points))} 个百分点</span><span>命中 ${signed(change.count, 0)}项${coverage}</span>${large ? '<em class="comparison-stats-change-badge">大幅变化</em>' : ""}</small>`;
    }
    function changeBaseline(point) {
      const previous = result?.previousByAt.get(point?.at);
      return previous ? `环比基准：${previous.at} · 占比差以百分点表示` : "环比：无上一时间点";
    }
    function changeNotice(point, rows) {
      const alerts = rows.flatMap(row => row.values.filter(item => largeChange(item.change)).map(item => ({
        points: item.change.points,
        label: `${row.label} · ${item.label}${item.off ? "（已隐藏）" : ""} ${signed(item.change.points)} 个百分点`
      }))).sort((a, b) => Math.abs(b.points) - Math.abs(a.points));
      const notice = el("change-alert-summary");
      notice.hidden = !alerts.length;
      notice.textContent = alerts.length ? `大幅变化提醒 · ${point.at} · 较上一时间点绝对变化 ≥ ${config.changeAlert.points} 个百分点：${alerts.slice(0, 3).map(item => item.label).join("；")}${alerts.length > 3 ? `；另 ${alerts.length - 3} 项` : ""}` : "";
    }
    const binLabelHtml = item => `<i class="comparison-stats-bin-swatch" style="background:${item.color}" aria-hidden="true"></i><span>${esc(item.label)}${hidden(item) ? '<small class="comparison-stats-bin-hidden">（已隐藏）</small>' : ""}</span>`;
    function cursorRows(point) {
      if (!point) return [];
      if (isTransition()) return Object.entries(point.groups || {}).map(([side, row]) => ({
        key: side, label: side === "up" ? "前涨" : "前跌", color: side === "up" ? "#ef6573" : "#39bd8b",
        eligible: row.eligible, missing: row.missing,
        values: groups().filter(item => item.before === side).map(item => ({ ...item, label: item.after === "up" ? "后涨" : "后跌",
          value: row.rates[item.after], count: row.counts[item.after], off: hidden(item), change: changeOf(point, row, item) }))
      }));
      return point.windows.map(row => ({ key: windowKey(row), label: windowTitle(row), color: colorOf(windowKey(row)),
        eligible: row.eligible, missing: row.missing, off: windowHidden(windowKey(row)),
        values: groups().map(item => ({ ...item, color: seriesColor(row, item), label: shortLabel(item), value: rateOf(row, item), count: row[item.field][item.key], off: hidden(item), change: changeOf(point, row, item) }))
      }));
    }
    function cursorReadout() {
      const at = source.context?.timeline?.[cursor ?? source.context.timeline.length - 1], point = result?.byAt.get(at);
      const available = Boolean(source.active && !source.stale && config.enabled && point), floating = available && cursor !== null && geometry;
      const nextKey = [point, available, geometry, cursor, pinned, readingWindow, config.view, config.showTooltip, config.hiddenSeries[config.view], config.hiddenWindows[config.view], config.windowColors, config.changeAlert];
      if (nextKey.every((value, i) => value === cursorReadoutKey[i])) return;
      cursorReadoutKey = nextKey;
      el("current").hidden = !available;
      el("tooltip").hidden = !floating || !config.showTooltip;
      el("cursor-date").hidden = !floating;
      if (!available) { el("current").textContent = ""; el("tooltip").textContent = ""; el("change-alert-summary").hidden = true; el("change-alert-summary").textContent = ""; return; }
      const bins = isBins(), rows = cursorRows(point), selected = rows.find(row => row.key === readingWindow) || rows[0];
      changeNotice(point, rows);
      const valueHtml = (item, compact = false) => `<span class="comparison-stats-cursor-value${item.off ? " is-hidden" : ""}" style="--series-color:${item.color}"><span>${bins ? `<i class="comparison-stats-bin-swatch" style="background:${item.color}" aria-hidden="true"></i>` : ""}${esc(item.label)}${item.off ? "（已隐藏）" : ""}</span><b>${pct(item.value)}</b><small>${item.count}项</small>${changeHtml(item.change, compact)}</span>`;
      const currentValues = isTransition() ? rows.flatMap(row => row.values.map(item => ({ ...item, label: row.label + "→" + item.label }))) : selected?.values || [];
      el("current").innerHTML = `<span class="comparison-stats-current-heading"><b>${esc(at.slice(5))}</b>${!isTransition() && selected ? `<span style="color:${selected.color}">${esc(selected.label)}</span>` : ""}${bins ? `<span class="section-note">${readingState()}</span>` : ""}</span>${bins ? "" : `<div class="comparison-stats-current-values">${currentValues.length ? currentValues.map(item => valueHtml(item)).join("") : '<span class="section-note">0轴及之前不统计后期概率</span>'}</div>`}`;
      if (!floating) return;
      const x = geometry.x(cursor);
      el("cursor-date").textContent = at;
      const dateWidth = el("cursor-date").getBoundingClientRect().width || 124;
      el("cursor-date").style.left = `${Math.max(0, Math.min(geometry.width - dateWidth, x - dateWidth / 2))}px`;
      el("cursor-date").style.top = `${geometry.bottom + 1}px`;
      if (!config.showTooltip) { el("tooltip").textContent = ""; return; }
      const shown = bins ? rows.filter(row => row === selected) : rows;
      el("tooltip").classList.toggle("has-many-windows", !bins && shown.length > 4);
      el("tooltip").classList.toggle("is-bins", bins);
      el("tooltip").classList.toggle("has-many-bins", bins && (selected?.values.length || 0) > 8);
      el("tooltip").innerHTML = `<div class="comparison-stats-tooltip-heading"><b>${esc(at)}</b><span>${readingState()}</span></div><p class="comparison-stats-period-base">${esc(changeBaseline(point))}</p><div class="comparison-stats-tooltip-rows">${shown.map(row => `<div class="comparison-stats-tooltip-row${row.off ? " is-hidden" : ""}"><div class="comparison-stats-tooltip-window" style="color:${row.color}"><b>${esc(row.label)}</b><small>有效 ${row.eligible} · 缺失 ${row.missing}</small></div><div class="comparison-stats-tooltip-values">${row.values.map(item => valueHtml(item, true)).join("")}</div></div>`).join("") || '<p class="section-note">0轴及之前不统计后期概率。</p>'}</div>`;
      const boxWidth = el("tooltip").getBoundingClientRect().width || Math.min(bins ? selected?.values.length > 8 ? 540 : 330 : shown.length > 4 ? 520 : 308, geometry.width - 16);
      const farRight = Math.max(8, geometry.width - boxWidth - 8);
      el("tooltip").style.left = `${x <= geometry.width / 2 ? farRight : 8}px`;
    }
    function transitionReadings() {
      el("reading").hidden = !result;
      if (!result) { el("reasons").textContent = ""; return; }
      const at = source.context?.timeline?.[cursor ?? source.context.timeline.length - 1], point = result.byAt.get(at);
      const groupLabel = side => side === "up" ? "前涨" : "前跌";
      const cells = (row, side, comparing) => ["up", "down", "flat"].map((key, i) => {
        const off = groups().some(item => item.before === side && item.after === key && hidden(item));
        return `<span class="comparison-stats-value${off ? " is-hidden" : ""}" style="color:${["#ef6573", "#39bd8b", "#9ca5b5"][i]}"><span>${["后涨", "后跌", "后平盘"][i]}${off ? "（已隐藏）" : ""}</span><b>${pct(row.rates[key])}</b><small>${row.counts[key]}项</small>${comparing ? changeHtml(changeOf(point, row, { before: side, after: key })) : ""}</span>`;
      }).join("");
      const detail = (groups, comparing = false) => ["up", "down"].map(side => {
        const row = groups[side];
        return `<div class="comparison-transition-group"><b>${groupLabel(side)}条件组 · ${row.cohortTotal}项</b><div class="comparison-transition-values">${cells(row, side, comparing)}</div><p>有效 ${row.eligible} · 缺失 ${row.missing}</p>${reasons(row) ? `<p class="section-note">${reasons(row)}</p>` : ""}</div>`;
      }).join("");
      const before = result.beforeGroups;
      el("transition-cursor").innerHTML = `<div class="comparison-stats-reading-heading"><b>光标读数 · ${esc(at || "—")}</b><span class="${pinned ? "comparison-stats-pin" : "section-note"}">${readingState()}</span></div><div class="comparison-transition-context">实际0轴 ${esc(result.baselineAt)} · 前${result.beforeDays}日端点 ${esc(result.beforeAt || "历史不足")}<br>前涨 ${before.up} · 前跌 ${before.down} · 前平盘 ${before.flat} · 前期缺失 ${before.missing}${reasons(before) ? `<p>${reasons(before)}</p>` : ""}</div>${point?.groups ? `<p class="comparison-stats-period-base">${esc(changeBaseline(point))}</p><div class="comparison-transition-groups">${detail(point.groups, true)}</div>` : '<p class="comparison-transition-context">0轴及之前不统计后期概率；请将光标移至0轴之后。</p>'}`;
      el("reading-at").innerHTML = `<b>固定窗口读数</b><span class="section-note">共同交易日15:00收盘 · 与光标独立</span>`;
      const windowsKey = "transition:" + result.afterWindows.join(",");
      if (windowsKey !== readingWindowsKey) {
        readingWindowsKey = windowsKey;
        el("reading-windows").innerHTML = result.horizons.map(row => `<button type="button" class="btn" style="border-color:${colorOf(row.days)};color:${colorOf(row.days)}" data-cstats-reading-window="${row.days}">后${row.days}日</button>`).join("");
      }
      if (!result.afterWindows.includes(Number(readingWindow))) readingWindow = String(result.afterWindows[0]);
      root.querySelectorAll("[data-cstats-reading-window]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.cstatsReadingWindow === readingWindow)));
      const selected = result.horizons.find(row => row.days === Number(readingWindow));
      const endpoint = row => row.at || "未到期";
      el("reading-detail").style.borderColor = colorOf(selected.days);
      el("reading-detail").innerHTML = `<div class="comparison-stats-baseline" style="color:${colorOf(selected.days)}"><span>后${selected.days}日实际端点</span><b>${esc(endpoint(selected))}</b></div>${detail(selected.groups)}`;
      el("table").innerHTML = `<caption class="sr-only">固定窗口条件概率、命中数量及有效分母</caption><thead><tr><th scope="col">窗口／实际端点</th><th scope="col">前期条件</th><th scope="col">后涨</th><th scope="col">后跌</th><th scope="col">后平盘</th><th scope="col">有效／缺失</th></tr></thead><tbody>${result.horizons.map(row => ["up", "down"].map(side => {
        const group = row.groups[side];
        return `<tr><th scope="row" style="color:${colorOf(row.days)}">后${row.days}日<br>${esc(endpoint(row))}</th><td>${groupLabel(side)} ${group.cohortTotal}项</td>${["up", "down", "flat"].map(key => `<td><span class="comparison-stats-value"><b>${pct(group.rates[key])}</b><small>${group.counts[key]}项</small></span></td>`).join("")}<td>有效 ${group.eligible} / 缺失 ${group.missing}${reasons(group) ? `<small>${reasons(group)}</small>` : ""}</td></tr>`;
      }).join("")).join("")}</tbody>`;
      el("reading-note").classList.remove("has-warning");
      el("reading-note").textContent = "概率＝命中数÷该前期组内后期价格有效数；后平盘计入分母，三种方向合计100%。前平盘不进入条件组。未到期窗口不使用部分行情。图例隐藏仅影响绘图。";
      el("reading-summary").textContent = "固定窗口 · 与光标独立";
      el("reasons").innerHTML = `<p class="section-note">前期缺失 ${before.missing} · 前平盘 ${before.flat}${reasons(before) ? " · " + reasons(before) : ""}</p>`;
    }
    function binReadings(point, selected, items, at) {
      const focusedWindow = el("table").contains(root.ownerDocument.activeElement) ? root.ownerDocument.activeElement.dataset.cstatsReadingWindow : null;
      el("reading-detail").innerHTML = `<div class="comparison-stats-baseline"><span>实际基准</span><b>${esc(selected.baselineAt || "—")}</b></div><div class="comparison-stats-bin-list">${items.map(item => {
        const value = rateOf(selected, item);
        return `<div class="comparison-stats-bin-row${hidden(item) ? " is-hidden" : ""}" data-cstats-bin-row="${item.key}"><span class="comparison-stats-bin-label">${binLabelHtml(item)}</span><span class="comparison-stats-bin-track" aria-hidden="true"><i style="width:${Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0}%;background:${item.color}"></i></span><span class="comparison-stats-bin-value"><b>${pct(value)}</b><small>${selected.bins[item.key]}项</small></span>${changeHtml(changeOf(point, selected, item))}</div>`;
      }).join("")}</div>${reasons(selected) ? `<p class="section-note">${reasons(selected)}</p>` : ""}`;
      const selectedClass = row => windowKey(row) === readingWindow ? ' class="is-selected"' : "";
      el("table").style.setProperty("--selected-window-color", colorOf(windowKey(selected)));
      el("table").innerHTML = `<caption class="sr-only">${esc(at)} ${esc(views[config.view])}，按档位与窗口显示占比及命中数量</caption><thead><tr><th scope="col">档位</th>${point.windows.map(row => `<th scope="col"${selectedClass(row)}><button type="button" class="btn comparison-stats-table-window" style="color:${colorOf(windowKey(row))}" data-cstats-reading-window="${windowKey(row)}" aria-pressed="${windowKey(row) === readingWindow}">${esc(windowTitle(row))}</button></th>`).join("")}</tr></thead><tbody>${items.map(item => `<tr${hidden(item) ? ' class="is-hidden"' : ""} data-cstats-bin="${item.key}"><th scope="row"><span class="comparison-stats-bin-label">${binLabelHtml(item)}</span></th>${point.windows.map(row => `<td${selectedClass(row)} data-cstats-bin-window="${windowKey(row)}"><span class="comparison-stats-value"><b>${pct(rateOf(row, item))}</b><small>${row.bins[item.key]}项</small>${changeHtml(changeOf(point, row, item))}</span></td>`).join("")}</tr>`).join("")}</tbody><tfoot><tr><th scope="row">实际基准</th>${point.windows.map(row => `<td${selectedClass(row)}>${esc(row.baselineAt || "—")}</td>`).join("")}</tr><tr><th scope="row">有效／缺失</th>${point.windows.map(row => `<td${selectedClass(row)}>有效 ${row.eligible} / 缺失 ${row.missing}${reasons(row) ? `<small>${reasons(row)}</small>` : ""}</td>`).join("")}</tr></tfoot>`;
      if (focusedWindow != null) [...el("table").querySelectorAll("[data-cstats-reading-window]")].find(button => button.dataset.cstatsReadingWindow === focusedWindow)?.focus({ preventScroll: true });
    }
    function readings() {
      el("transition-cursor").hidden = !isTransition() || !result;
      if (isTransition()) { transitionReadings(); cursorReadout(); sideReadings(); return; }
      const at = source.context?.timeline?.[cursor ?? source.context.timeline.length - 1], point = result?.byAt.get(at), items = groups();
      el("reading").hidden = !point;
      if (!point) { el("reasons").textContent = ""; cursorReadout(); sideReadings(); return; }
      if (!point.windows.some(row => windowKey(row) === readingWindow)) readingWindow = windowKey((isBins() && point.windows.find(row => row.window === 5)) || point.windows[0]);
      el("reading-at").innerHTML = `<b>${esc(at)}</b><span class="${pinned ? "comparison-stats-pin" : "section-note"}">${readingState()}</span>`;
      const windowsKey = JSON.stringify([isRecords(), point.windows.map(windowKey), config.windowColors]);
      if (windowsKey !== readingWindowsKey) {
        readingWindowsKey = windowsKey;
        el("reading-windows").innerHTML = point.windows.map(row => `<button type="button" class="btn" style="border-color:${colorOf(windowKey(row))};color:${colorOf(windowKey(row))}" data-cstats-reading-window="${windowKey(row)}">${windowLabel(row)}</button>`).join("");
      }
      root.querySelectorAll("[data-cstats-reading-window]").forEach(button => button.setAttribute("aria-pressed", String(button.dataset.cstatsReadingWindow === readingWindow)));
      const cell = (row, item) => `<span class="comparison-stats-value" style="color:${seriesColor(row, item)}"><b>${pct(rateOf(row, item))}</b><small>${row[item.field][item.key]}项</small>${changeHtml(changeOf(point, row, item))}</span>`;
      const selected = point.windows.find(row => windowKey(row) === readingWindow);
      el("reading-detail").style.borderColor = colorOf(windowKey(selected));
      if (isBins()) binReadings(point, selected, items, at);
      else {
        el("reading-detail").innerHTML = `${isRecords() ? "" : `<div class="comparison-stats-baseline"><span>实际基准</span><b>${esc(selected.baselineAt || "—")}</b></div>`}<div class="comparison-stats-detail-series">${items.map(item => `<div><span>${esc(shortLabel(item))}${hidden(item) ? "（已隐藏）" : ""}</span>${cell(selected, item)}</div>`).join("")}</div>${reasons(selected) ? `<p class="section-note">${reasons(selected)}</p>` : ""}`;
        el("table").innerHTML = `<caption class="sr-only">${esc(at)} ${esc(views[config.view])}，占比与命中数量</caption><thead><tr><th scope="col">窗口</th>${isRecords() ? "" : '<th scope="col">实际基准</th>'}${items.map(item => `<th scope="col" style="color:${item.color}">${esc(item.label)}${hidden(item) ? "（已隐藏）" : ""}</th>`).join("")}<th scope="col">有效／缺失</th></tr></thead><tbody>${point.windows.map(row => `<tr><th scope="row" style="color:${colorOf(windowKey(row))};border-left:2px solid ${colorOf(windowKey(row))}">${windowTitle(row)}</th>${isRecords() ? "" : `<td><span class="sr-only">实际基准 </span>${esc(row.baselineAt || "—")}${reasons(row) ? `<small>${reasons(row)}</small>` : ""}</td>`}${items.map(item => `<td>${cell(row, item)}</td>`).join("")}<td>有效 ${row.eligible} / 缺失 ${row.missing}${isRecords() && reasons(row) ? `<small>${reasons(row)}</small>` : ""}</td></tr>`).join("")}</tbody>`;
      }
      el("reading-summary").textContent = `有效 ${selected.eligible} · 缺失 ${selected.missing}${isRecords() || isBins() ? "" : " · 平盘 " + selected.flat}`;
      const anyHidden = items.some(hidden) || activeWindows().some(windowHidden);
      el("reading-note").textContent = [point.windows.some(row => row.baselineAt > at) ? "固定基准回看，包含未来基准／区间" : "", anyHidden ? "已隐藏系列仅在图中隐藏，命中数、占比及有效分母不变。" : "占比 · 命中数量，分母为各窗口有效对象数。", changeBaseline(point)].filter(Boolean).join(" · ");
      el("reading-note").classList.toggle("has-warning", point.windows.some(row => row.baselineAt > at));
      el("reasons").innerHTML = point.windows.map(row => `<p class="section-note">${windowLabel(row)} · 有效 ${row.eligible} · 缺失 ${row.missing}${reasons(row) ? " · " + reasons(row) : row.missing ? " · 缺失原因未返回" : " · 无缺失"}</p>`).join("");
      cursorReadout();
      sideReadings();
    }
    function sideReadings() {
      if (!readoutRoot) return;
      readoutRoot.hidden = !config.enabled || !source.active || !(source.stocks || []).length;
      side("view").textContent = views[config.view];
      const at = source.context?.timeline?.[cursor ?? source.context.timeline.length - 1], point = result?.byAt.get(at);
      const available = config.enabled && source.active && !source.stale && result && point;
      side("status").textContent = available ? "" : !config.enabled ? "统计副图已关闭" : source.stale ? "名单或行情更新中，暂停统计…" : message;
      side("status").hidden = Boolean(available);
      side("picker").hidden = !available;
      side("window").disabled = !available;
      side("at").textContent = available ? `${at} · ${readingState()}` : "";
      side("change-alert").hidden = !available || el("change-alert-summary").hidden;
      side("change-alert").textContent = available ? el("change-alert-summary").textContent : "";
      if (!available) {
        for (const name of ["cursor", "detail", "summary", "note"]) side(name).textContent = "";
        return;
      }
      const options = isTransition() ? result.horizons.map(row => ({ key: String(row.days), label: `后${row.days}日` }))
        : point.windows.map(row => ({ key: windowKey(row), label: windowTitle(row) }));
      const html = options.map(row => `<option value="${row.key}">${esc(row.label)}</option>`).join("");
      if (side("window").innerHTML !== html) side("window").innerHTML = html;
      side("window").value = readingWindow;
      if (isTransition()) {
        const context = el("transition-cursor").querySelector(".comparison-transition-context");
        side("cursor").innerHTML = `<h4>当前光标的条件关系</h4>${context?.outerHTML || ""}${point.groups ? `<p class="comparison-stats-period-base">${esc(changeBaseline(point))}</p>` : ""}` + (point.groups
          ? groups().map(item => {
            const row = point.groups[item.before];
            return `<div class="comparison-stats-side-relation${hidden(item) ? " is-hidden" : ""}"><b style="color:${item.color}">${item.label}${hidden(item) ? "（已隐藏）" : ""}</b><span>${pct(row.rates[item.after])} · ${row.counts[item.after]}项</span>${changeHtml(changeOf(point, row, item))}<small>有效 ${row.eligible} · 缺失 ${row.missing}${reasons(row) ? " · " + reasons(row) : ""}</small></div>`;
          }).join("") : '<p class="section-note">0轴及之前不统计后期概率。</p>');
      } else side("cursor").textContent = "";
      side("detail").style.borderColor = el("reading-detail").style.borderColor;
      side("detail").innerHTML = (isTransition() ? '<h4>固定窗口读数</h4><p class="section-note">共同交易日15:00收盘 · 与光标独立</p>' : "") + el("reading-detail").innerHTML;
      side("summary").textContent = el("reading-summary").textContent;
      side("note").textContent = el("reading-note").textContent;
    }
    function selectReadingWindow(key) { readingWindow = key; readings(); drawCursor(); }
    function draw() {
      if (root.hidden || !source.active) return;
      const width = Math.max(280, canvas.getBoundingClientRect().width || 800);
      const height = Math.max(minStatsHeight, Math.round(statsHeight ?? (statsPlot.getBoundingClientRect().height || 220)));
      const ratio = window.devicePixelRatio || 1;
      baseCanvas.width = Math.round(width * ratio); baseCanvas.height = Math.round(height * ratio);
      let drawing; try { drawing = baseCanvas.getContext("2d"); } catch { return; } if (!drawing) return;
      drawing.setTransform(ratio, 0, 0, ratio, 0, 0); drawing.clearRect(0, 0, width, height);
      const timeline = source.context?.timeline || [], stacked = config.view.endsWith("Bins"), items = groups(), positiveAxis = stacked || isTransition() || isRecords();
      if (!timeline.length || !(source.stocks || []).length) {
        geometry = null;
        backgroundSvg.replaceChildren();
        let cursorDrawing; try { cursorDrawing = canvas.getContext("2d"); } catch { cursorDrawing = null; }
        canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
        if (cursorDrawing) {
          cursorDrawing.setTransform(ratio, 0, 0, ratio, 0, 0);
          cursorDrawing.clearRect(0, 0, width, height);
        }
        return;
      }
      const gainDashed = config.changeThresholdDeltaStyle === "gain-dashed";
      let maximum = 0;
      if (isRecords() && result) for (const point of result.series) for (const row of point.windows) for (const value of Object.values(row.rates)) if (Number.isFinite(value)) maximum = Math.max(maximum, value);
      const upper = isRecords() ? Math.min(100, Math.max(10, Math.ceil(maximum / 10) * 10)) : 100;
      const zero = 108 + (height - 220) / 2;
      const geo = geometry = { ...timeGeometry(width, timeline.length), height, top: 22, bottom: height - 34,
        rateScale: (height - 68) / 100, y: n => positiveAxis ? height - 36 - n / upper * (height - 68) : zero - n * (height - 68) / 200 };
      drawCursor();
      drawing.font = "11px sans-serif";
      for (const n of stacked ? [0, 25, 50, 75, 100] : positiveAxis ? [0, upper / 2, upper] : [-100, -50, 0, 50, 100]) {
        drawing.strokeStyle = "#2b3b50"; drawing.beginPath(); drawing.moveTo(geo.left, geo.y(n)); drawing.lineTo(geo.right, geo.y(n)); drawing.stroke();
        drawing.fillStyle = "#9baec6"; drawing.textAlign = "right"; drawing.fillText(Math.abs(n) + "%", 58, geo.y(n) + 4);
      }
      if (!timeline.length || !result) { backgroundSvg.replaceChildren(); return; }
      const count = activeWindows().length, slot = (geo.right - geo.left) / Math.max(1, timeline.length), stride = Math.max(1, Math.ceil(timeline.length / (geo.right - geo.left)));
      const sampleCount = Math.ceil(timeline.length / stride);
      const samples = Array.from({ length: sampleCount }, (_, i) => Math.round(i * (timeline.length - 1) / Math.max(1, sampleCount - 1)));
      countConflictByAt = new Map();
      for (const i of samples) {
        const conflicts = countConflictAt(result.byAt.get(timeline[i]));
        if (conflicts.length) countConflictByAt.set(timeline[i], conflicts);
      }
      const extrema = visibleExtrema();
      statisticalBackgroundByAt = new Map();
      for (const item of extrema) statisticalBackgroundByAt.set(item.at, item);
      backgroundSvg.replaceChildren();
      backgroundSvg.setAttribute("viewBox", `0 0 ${geo.width} ${geo.height}`);
      if (extrema.length) {
        const width = Math.max(2, slot * .72);
        const namespace = "http://www.w3.org/2000/svg";
        for (const kind of ["low", "high"]) for (const item of extrema.filter(current => current[kind])) {
          const i = timeline.indexOf(item.at);
          if (i < 0) continue;
          const rect = document.createElementNS(namespace, "rect");
          rect.setAttribute("x", String(geo.x(i) - width / 2));
          rect.setAttribute("y", String(geo.top));
          rect.setAttribute("width", String(width));
          rect.setAttribute("height", String(geo.bottom - geo.top));
          rect.setAttribute("fill", kind === "high" ? "#ef6573" : "#39bd8b");
          rect.setAttribute("fill-opacity", ".14");
          rect.dataset.cstatsExtremaBackground = kind;
          backgroundSvg.append(rect);
        }
      }
      drawing.save(); drawing.beginPath(); drawing.rect(geo.left, geo.top, geo.right - geo.left, geo.bottom - geo.top); drawing.clip();
      if (countConflictByAt.size) {
        drawing.fillStyle = "#e6b34d24";
        const halfSlot = Math.max(1, slot * stride) / 2;
        for (const i of samples) {
          if (!countConflictByAt.has(timeline[i])) continue;
          const left = Math.max(geo.left, geo.x(i) - halfSlot), right = Math.min(geo.right, geo.x(i) + halfSlot);
          drawing.beginPath(); drawing.rect(left, geo.top, Math.max(1, right - left), geo.bottom - geo.top); drawing.fill();
        }
      }
      if (isRecords()) {
        for (const n of config.records.windows.filter(n => !windowHidden(n))) for (const item of items.filter(item => !hidden(item))) {
          drawing.strokeStyle = colorOf(n); drawing.lineWidth = 1.8; drawing.setLineDash(item.dashed ? [6, 4] : []);
          drawing.beginPath(); let connected = false;
          timeline.forEach((at, i) => {
            const value = result.byAt.get(at)?.windows.find(row => row.window === n)?.rates[item.key];
            if (!Number.isFinite(value)) { connected = false; return; }
            if (connected) drawing.lineTo(geo.x(i), geo.y(value)); else drawing.moveTo(geo.x(i), geo.y(value));
            connected = true;
          });
          drawing.stroke();
        }
        drawing.setLineDash([]); drawing.lineWidth = 1;
      } else if (isTransition()) {
        for (const item of items.filter(item => !hidden(item))) {
          drawing.strokeStyle = item.color; drawing.lineWidth = 1.8; drawing.setLineDash(item.dashed ? [6, 4] : []);
          drawing.beginPath(); let connected = false;
          timeline.forEach((at, i) => {
            const value = result.byAt.get(at)?.groups?.[item.before]?.rates[item.after];
            if (!Number.isFinite(value)) { connected = false; return; }
            if (connected) drawing.lineTo(geo.x(i), geo.y(value)); else drawing.moveTo(geo.x(i), geo.y(value));
            connected = true;
          });
          drawing.stroke();
        }
        drawing.setLineDash([]); drawing.lineWidth = 1;
      } else if (isThresholdOverlay() && count > 1) {
        const rectangle = (x, y, w, h) => { drawing.beginPath(); drawing.rect(x, y, w, h); drawing.fill(); };
        for (const i of samples) {
          const point = result.byAt.get(timeline[i]); if (!point) continue;
          const previousPoint = result.previousByAt.get(point.at);
          const bw = Math.max(.4, slot * stride * .85) * .8, bx = geo.x(i) - bw / 2, bars = [];
          for (const row of [...point.windows].sort((a, b) => (b.window ?? 0) - (a.window ?? 0))) {
            if (windowHidden(windowKey(row))) continue;
            const previousRow = previousPoint?.windows.find(previous => previous.window === row.window);
            for (const item of items) {
              const value = row.rates.thresholds[item.key]; if (hidden(item) || !Number.isFinite(value)) continue;
              const previous = previousRow?.rates.thresholds[item.key];
              bars.push({ item, value, previous, color: colorOf(windowKey(row)), y: geo.y(item.sign * value),
                previousY: Number.isFinite(previous) ? geo.y(item.sign * previous) : null });
            }
          }
          // Tint the union once; overlapping periods keep the same background opacity.
          for (const item of items) {
            const maximum = Math.max(0, ...bars.filter(bar => bar.item.key === item.key).map(bar => bar.value));
            if (!maximum) continue;
            const y = geo.y(item.sign * maximum); drawing.fillStyle = item.color + "26";
            rectangle(bx, Math.min(geo.y(0), y), bw, Math.abs(y - geo.y(0)));
          }
          for (const bar of bars) if (bar.previousY !== null && (gainDashed ? bar.previous > bar.value : bar.value > bar.previous)) {
            drawing.fillStyle = bar.color;
            rectangle(bx, Math.min(bar.y, bar.previousY), bw, Math.abs(bar.previousY - bar.y));
          }
          // Paint every period's endpoint after all fills so other periods cannot cover it.
          drawing.lineWidth = 1;
          for (const bar of bars) {
            const gain = bar.previousY !== null && bar.value > bar.previous, loss = bar.previousY !== null && bar.previous > bar.value;
            const bodyY = gainDashed && gain ? bar.previousY : bar.y, bodyValue = gainDashed && gain ? bar.previous : bar.value;
            drawing.strokeStyle = bar.color; drawing.setLineDash([]);
            if (bodyValue > 0) {
              drawing.beginPath(); drawing.rect(bx, Math.min(geo.y(0), bodyY), bw, Math.abs(bodyY - geo.y(0))); drawing.stroke();
            }
            if (loss || gainDashed && gain) {
              drawing.setLineDash((gainDashed ? gain : loss) ? [3, 3] : []);
              drawing.beginPath(); drawing.rect(bx, Math.min(bar.y, bar.previousY), bw, Math.abs(bar.previousY - bar.y)); drawing.stroke();
            }
          }
          drawing.setLineDash([]);
        }
      } else {
        const rectangle = (x, y, w, h) => { drawing.beginPath(); drawing.rect(x, y, w, h); drawing.fill(); };
        for (const i of samples) {
          const point = result.byAt.get(timeline[i]); if (!point) continue;
          const previousPoint = config.view === "changeThreshold" ? result.previousByAt.get(point.at) : null;
          point.windows.forEach((row, w) => {
            if (windowHidden(windowKey(row))) return;
            const previousRow = previousPoint?.windows.find(previous => previous.window === row.window);
            const step = Math.max(.4, slot * stride * .85) / count, x = geo.x(i) + (w - (count - 1) / 2) * step;
            let bottom = 0;
            for (const [g, item] of items.entries()) {
              const value = row.rates[item.field][item.key]; if (hidden(item) || value === null || item.key === "flat") continue;
              drawing.fillStyle = stacked ? item.color : colorOf(windowKey(row));
              if (stacked) { rectangle(x - step * .42, geo.y(bottom + value), step * .84, value * geo.rateScale); bottom += value; }
              else {
                const bw = step * (config.view === "changeThreshold" ? .8 : .4);
                const bx = config.view === "changeThreshold" ? x - bw / 2 : x + (g ? 0 : -bw), y = geo.y(item.sign * value);
                if (config.view === "changeThreshold") {
                  const previous = previousRow?.rates.thresholds[item.key], previousY = Number.isFinite(previous) ? geo.y(item.sign * previous) : null;
                  const gain = previousY !== null && value > previous, loss = previousY !== null && previous > value;
                  const bodyY = gainDashed && gain ? previousY : y, bodyValue = gainDashed && gain ? previous : value;
                  drawing.save(); drawing.strokeStyle = colorOf(windowKey(row)); drawing.lineWidth = 1; drawing.setLineDash([]);
                  if (value > 0) {
                    drawing.fillStyle = item.color + "26";
                    rectangle(bx, Math.min(geo.y(0), y), bw, Math.abs(y - geo.y(0)));
                    drawing.fillStyle = colorOf(windowKey(row));
                  }
                  if (gainDashed ? loss : gain) rectangle(bx, Math.min(y, previousY), bw, Math.abs(previousY - y));
                  if (bodyValue > 0) {
                    drawing.beginPath(); drawing.rect(bx, Math.min(geo.y(0), bodyY), bw, Math.abs(bodyY - geo.y(0))); drawing.stroke();
                  }
                  if (loss || gainDashed && gain) {
                    drawing.setLineDash((gainDashed ? gain : loss) ? [3, 3] : []);
                    drawing.beginPath(); drawing.rect(bx, Math.min(y, previousY), bw, Math.abs(previousY - y)); drawing.stroke();
                  }
                  drawing.setLineDash([]); drawing.restore();
                } else rectangle(bx, Math.min(geo.y(0), y), bw, Math.abs(y - geo.y(0)));
              }
            }
            if (stacked && bottom > 0) {
              drawing.strokeStyle = colorOf(windowKey(row)); drawing.lineWidth = .6;
              drawing.globalAlpha = .4;
              drawing.beginPath(); drawing.rect(x - step * .42, geo.y(bottom), step * .84, bottom * geo.rateScale); drawing.stroke(); drawing.globalAlpha = 1;
            }
          });
        }
        if (config.view === "direction" && !config.hiddenSeries.direction.includes("flat")) for (let w = 0; w < count; w++) {
          if (windowHidden(activeWindows()[w])) continue;
          drawing.strokeStyle = colorOf(activeWindows()[w]); drawing.setLineDash([3, 3]); drawing.beginPath(); let connected = false;
          timeline.forEach((at, i) => { const value = result.byAt.get(at)?.windows[w]?.rates.direction.flat;
            if (!Number.isFinite(value)) { connected = false; return; }
            const x = geo.x(i), y = geo.y(value); if (connected) drawing.lineTo(x, y); else drawing.moveTo(x, y); connected = true;
          }); drawing.stroke(); drawing.setLineDash([]);
        }
      }
      drawing.restore(); drawing.fillStyle = "#9baec6"; drawing.textAlign = "left"; drawing.fillText(timeline[0].slice(0, width < 500 ? 10 : 16), geo.left, height - 4);
      drawing.textAlign = "right"; drawing.fillText(timeline.at(-1).slice(0, width < 500 ? 10 : 16), geo.right, height - 4);
      updateCountConflictReadout();
    }
    function drawCursor() {
      if (root.hidden || !source.active || !geometry) return;
      const ratio = window.devicePixelRatio || 1, width = geometry.width;
      canvas.width = Math.round(width * ratio); canvas.height = Math.round(geometry.height * ratio);
      let drawing; try { drawing = canvas.getContext("2d"); } catch { return; } if (!drawing) return;
      drawing.setTransform(ratio, 0, 0, ratio, 0, 0); drawing.clearRect(0, 0, width, geometry.height);
      if (cursor !== null && source.context?.timeline?.[cursor]) {
        drawing.strokeStyle = "#e4edf9"; drawing.setLineDash([3, 3]); drawing.beginPath(); drawing.moveTo(geometry.x(cursor), 24); drawing.lineTo(geometry.x(cursor), geometry.bottom); drawing.stroke(); drawing.setLineDash([]);
        if (Number.isFinite(cursorY)) {
          drawing.strokeStyle = "#b8c9dc"; drawing.globalAlpha = .68; drawing.setLineDash([2, 4]);
          drawing.beginPath(); drawing.moveTo(geometry.left, cursorY); drawing.lineTo(geometry.right, cursorY); drawing.stroke();
          drawing.setLineDash([]); drawing.globalAlpha = 1;
        }
        const point = result?.byAt.get(source.context.timeline[cursor]);
        if (isBins() && point) {
          const w = point.windows.findIndex(row => windowKey(row) === readingWindow), row = point.windows[w];
          if (row && !windowHidden(windowKey(row))) {
            const slot = (geometry.right - geometry.left) / Math.max(1, source.context.timeline.length);
            const stride = Math.max(1, Math.ceil(source.context.timeline.length / (geometry.right - geometry.left)));
            const step = Math.max(.4, slot * stride * .85) / activeWindows().length;
            const x = geometry.x(cursor) + (w - (activeWindows().length - 1) / 2) * step;
            const total = groups().filter(item => !hidden(item)).reduce((sum, item) => sum + (row.rates.bins[item.key] || 0), 0);
            if (total > 0) {
              drawing.save(); drawing.beginPath(); drawing.rect(geometry.left, geometry.top, geometry.right - geometry.left, geometry.bottom - geometry.top); drawing.clip();
              drawing.strokeStyle = "#edf2f7"; drawing.lineWidth = 1.4;
              drawing.beginPath(); drawing.rect(x - step * .42, geometry.y(total), step * .84, total * geometry.rateScale); drawing.stroke(); drawing.restore();
            }
          }
        }
        const dot = (value, color) => {
          if (!Number.isFinite(value)) return;
          drawing.beginPath(); drawing.arc(geometry.x(cursor), geometry.y(value), 3.2, 0, Math.PI * 2);
          drawing.fillStyle = color; drawing.fill(); drawing.strokeStyle = "#e4edf9"; drawing.lineWidth = 1; drawing.stroke();
        };
        if (isRecords()) for (const row of point?.windows || []) {
          if (!windowHidden(windowKey(row))) for (const item of groups().filter(item => !hidden(item))) dot(row.rates[item.key], colorOf(row.window));
        }
        else if (isTransition()) for (const item of groups().filter(item => !hidden(item))) dot(point?.groups?.[item.before]?.rates[item.after], item.color);
        else if (config.view === "direction" && !config.hiddenSeries.direction.includes("flat")) for (const row of point?.windows || []) {
          if (!windowHidden(windowKey(row))) dot(row.rates.direction.flat, colorOf(windowKey(row)));
        }
      }
      cursorReadout();
      updateCountConflictReadout();
    }
    function render() {
      const busy = Boolean(config.enabled && source.active && loading);
      const empty = Boolean(config.enabled && source.active && !(source.stocks || []).length);
      root.setAttribute("aria-busy", String(busy)); root.classList.toggle("is-loading", busy);
      root.classList.toggle("is-empty", empty); el("empty").hidden = !empty;
      statsPlot.hidden = empty; statsHeightHandle.hidden = empty;
      if (empty) {
        el("current").hidden = true; el("current").replaceChildren();
        el("reading").hidden = true; el("transition-cursor").hidden = true; el("table").replaceChildren();
        if (readoutRoot) readoutRoot.hidden = true;
      }
      loadingIndicator(busy, { title: job?.status === "complete" ? "正在载入统计结果…" : "正在载入统计数据…",
        detail: job?.phase || message, processed: job?.status === "complete" ? undefined : job?.processed, total: job?.status === "complete" ? undefined : job?.total });
      el("status").textContent = message;
      el("scope").textContent = `全部分页 · ${new Set((source.stocks || []).map(stock => stock.key)).size.toLocaleString("zh-CN")}项`;
      const context = source.context, timeline = context?.timeline || [];
      el("context").textContent = context ? `${({ day: "日线", week: "周线", month: "月线", cycle: "涨跌段" })[context.period] || context.period + "分钟"} · ${({ none: "不复权", qfq: "前复权", hfq: "后复权" })[context.adjust] || "当前复权"}` : "完整行情";
      el("range").textContent = timeline.length ? `${timeline[0].slice(0, 10)} — ${timeline.at(-1).slice(0, 10)}` : "";
      el("plot-title").textContent = `${views[config.view]}${isRecords() ? "（按窗口统计占比）" : ""}`;
      root.classList.toggle("is-records", isRecords());
      root.classList.toggle("is-bins", isBins());
      root.classList.toggle("is-threshold", isThreshold());
      el("type-label").textContent = isBins() ? "档位" : "类型";
      el("legend").setAttribute("aria-label", isBins() ? "档位显隐" : "类型显隐");
      const items = groups(), key = JSON.stringify([config.view, items]);
      const windowKey = JSON.stringify([config.view, activeWindows(), config.windowColors]);
      if (windowKey !== windowLegendKey) {
        windowLegendKey = windowKey;
        el("window-legend").hidden = isTransition();
        el("window-group").hidden = isTransition();
        el("window-legend").innerHTML = isTransition() ? "" : activeWindows().map(n => `<button type="button" class="btn" style="border-color:${colorOf(n)}" data-cstats-window-series="${n}"><i style="background:${colorOf(n)}"></i><span>${n === "fixed" ? "主图0轴" : n + (isRecords() ? "根" : "日")}</span><small></small></button>`).join("");
      }
      root.querySelectorAll("[data-cstats-window-series]").forEach(button => {
        const off = windowHidden(button.dataset.cstatsWindowSeries);
        button.setAttribute("aria-pressed", String(!off));
        button.setAttribute("aria-label", `${button.querySelector("span").textContent}，${off ? "已隐藏，点击显示" : "已显示，点击隐藏"}`);
        button.querySelector("small").textContent = off ? "已隐藏" : "";
      });
      if (key !== legendKey) {
        legendKey = key;
        el("legend").innerHTML = items.map(item => { const color = isRecords() ? "#bdcbe0" : item.color; return `<button type="button" class="btn" data-cstats-series="${item.key}"><i class="${isTransition() || isRecords() ? "is-line" : ""}${item.dashed ? " is-dashed" : ""}" style="background:${color};color:${color}"></i><span>${esc(item.label)}</span><small></small></button>`; }).join("");
      }
      root.querySelectorAll("[data-cstats-series]").forEach((button, i) => {
        const off = hidden(items[i]);
        button.setAttribute("aria-pressed", String(!off));
        button.setAttribute("aria-label", `${items[i].label}，${off ? "已隐藏，点击显示" : "已显示，点击隐藏"}`);
        button.querySelector("small").textContent = off ? "已隐藏" : "";
      });
      el("order").textContent = isTransition() ? "前涨条件：实线 · 前跌条件：虚线 · 0轴及之前留空 · 纵轴0—100%"
        : isRecords() ? "同窗口同色 · 新高实线／新低虚线 · 纵轴从0起，按全部原始占比定标"
        : isThresholdOverlay() ? "周期叠放 · 同中心等宽 · 各周期按真实占比绘制 · 窗口颜色区分周期"
        : config.comparisonMode === "relative" ? `每组从左到右：${config.windows.map(n => n + "日").join("、")}` : "";
      draw(); readings();
    }
    function apply(next, openInformation = true) {
      const wasEnabled = config.enabled;
      config = validate(next); parameters(); controls(); onChange?.(copy(config)); sync();
      if (openInformation && !wasEnabled && config.enabled && !config.showTooltip && source.active) onOpenInformation?.();
    }
    function applyChangeAlert(event) {
      if (source.stale) return;
      const toggling = event.currentTarget === el("change-alert"), raw = el("change-points").value;
      const points = toggling ? config.changeAlert.points : raw.trim() ? Number(raw) : NaN;
      try {
        const next = validate({ ...config, changeAlert: { enabled: el("change-alert").checked, points } });
        config.changeAlert = next.changeAlert;
        if (toggling) el("change-points").value = points;
        el("change-points").disabled = !config.changeAlert.enabled;
        el("change-error").textContent = "";
        onChange?.(copy(config)); render();
      } catch (error) { el("change-error").textContent = error.message; }
    }
    el("change-alert").addEventListener("change", applyChangeAlert);
    el("change-points").addEventListener("change", applyChangeAlert);
    function showSeries(keys) {
      config.hiddenSeries[config.view] = keys;
      onChange?.(copy(config)); render();
    }
    toggle.addEventListener("click", () => { if (!source.stale) apply({ ...config, enabled: !config.enabled }); });
    el("show-tooltip").addEventListener("change", () => {
      config.showTooltip = el("show-tooltip").checked;
      tooltipControls(); onChange?.(copy(config)); cursorReadout();
      if (!config.showTooltip) onOpenInformation?.();
    });
    el("open-readout").addEventListener("click", () => onOpenInformation?.());
    el("delta-style").addEventListener("change", () => {
      if (source.stale || config.view !== "changeThreshold") return;
      config.changeThresholdDeltaStyle = el("delta-style").value;
      controls(); onChange?.(copy(config)); render();
    });
    const sideWindow = side("window");
    const changeSideWindow = () => selectReadingWindow(sideWindow.value);
    sideWindow?.addEventListener("change", changeSideWindow);
    el("mode").addEventListener("change", () => {
      if (source.stale || isTransition() || isRecords()) return;
      const off = el("mode").value === "fixed";
      el("window-fields").hidden = off;
      el("window-fields").querySelectorAll("input, button").forEach(input => input.disabled = off);
      el("fixed-color-field").hidden = !off; el("fixed-color").disabled = !off;
    });
    function changeWindowColor(event) {
      if (source.stale || event.target.disabled || !event.target.matches("[data-cstats-window-color], [data-cstats-fixed-color]")) return;
      const input = event.target, key = input.dataset.cstatsWindowColor || "fixed";
      draftColors[key] = input.value;
      const remove = input.closest(".comparison-stats-window-setting")?.querySelector("[data-cstats-remove]");
      if (remove) { remove.style.borderColor = input.value; remove.style.color = input.value; }
      const preset = root.querySelector(`[data-cstats-window="${key}"]`);
      if (preset) preset.style.borderColor = input.value;
    }
    el("form").addEventListener("input", changeWindowColor);
    el("form").addEventListener("change", changeWindowColor);
    el("parameters").addEventListener("click", () => { if (source.stale) return; const form = el("form"); form.hidden = !form.hidden; el("parameters").setAttribute("aria-expanded", String(!form.hidden)); });
    el("show-all").addEventListener("click", () => { if (!source.stale) { config.hiddenWindows[config.view] = []; showSeries([]); } });
    el("all-readings").addEventListener("click", () => {
      if (source.stale) return;
      const expanded = el("all-readings").getAttribute("aria-expanded") !== "true";
      el("all-readings").setAttribute("aria-expanded", String(expanded));
      el("all-readings").textContent = expanded ? "收起全部窗口读数" : "全部窗口读数";
      el("reading").classList.toggle("show-all-readings", expanded);
    });
    root.addEventListener("click", event => {
      if (source.stale) return;
      const layout = event.target.closest("[data-cstats-threshold-layout]");
      if (layout) {
        if (config.view !== "changeThreshold" || layout.dataset.cstatsThresholdLayout === config.changeThresholdLayout) return;
        config.changeThresholdLayout = layout.dataset.cstatsThresholdLayout;
        controls(); onChange?.(copy(config)); render(); return;
      }
      const view = event.target.closest("[data-cstats-view]"), series = event.target.closest("[data-cstats-series]"), reading = event.target.closest("[data-cstats-reading-window]");
      if (view) {
        if (view.dataset.cstatsView !== config.view) apply({ ...config, view: view.dataset.cstatsView });
        if (isThreshold()) { el("form").hidden = false; el("parameters").setAttribute("aria-expanded", "true"); }
        return;
      }
      const windowSeries = event.target.closest("[data-cstats-window-series]");
      if (windowSeries) {
        const key = windowSeries.dataset.cstatsWindowSeries, keys = config.hiddenWindows[config.view];
        config.hiddenWindows[config.view] = keys.includes(key) ? keys.filter(item => item !== key) : [...keys, key];
        onChange?.(copy(config)); render(); return;
      }
      if (series) {
        const key = series.dataset.cstatsSeries, keys = config.hiddenSeries[config.view];
        showSeries(keys.includes(key) ? keys.filter(item => item !== key) : [...keys, key]); return;
      }
      if (reading) { selectReadingWindow(reading.dataset.cstatsReadingWindow); return; }
      const remove = event.target.closest("[data-cstats-remove]"), preset = event.target.closest("[data-cstats-window]");
      if (remove) { draftWindows = draftWindows.filter(n => n !== Number(remove.dataset.cstatsRemove)); windows(); }
      if (preset || event.target.closest("[data-cstats-add]")) {
        const raw = preset ? preset.dataset.cstatsWindow : el("custom").value, n = raw.trim() ? Number(raw) : NaN;
        if (!Number.isInteger(n) || n < 1 || n > 3840 || draftWindows.length >= 8 && !draftWindows.includes(n)) { el("error").textContent = `${isRecords() ? "K线根数" : "交易日"}须为1—3840整数，最多8个窗口。`; return; }
        draftWindows = [...new Set([...draftWindows, n])].sort((a, b) => a - b); windows(); el("error").textContent = "";
        if (!preset) el("custom").value = "";
      }
    });
    el("form").addEventListener("submit", event => {
      event.preventDefault(); if (source.stale) return;
      if (isRecords()) {
        try { apply({ ...config, records: { windows: [...draftWindows] }, windowColors: { ...draftColors } }); } catch (error) { el("error").textContent = error.message; }
        return;
      }
      if (isTransition()) {
        const raw = el("before-days").value;
        const transition = { beforeDays: raw.trim() ? Number(raw) : NaN,
          afterWindows: el("after-windows").value.trim().split(/[,，、\s]+/).map(raw => raw.trim() ? Number(raw) : NaN) };
        try { apply({ ...config, transition }); } catch (error) { el("error").textContent = error.message; }
        return;
      }
      const next = copy(config); next.comparisonMode = el("mode").value;
      if (next.comparisonMode === "relative") next.windows = [...draftWindows];
      next.windowColors = { ...draftColors };
      if (!el("algorithm").disabled) next.amplitudeAlgorithm = el("algorithm").value;
      for (const metric of ["change", "amplitude"]) {
        for (const side of ["greater", "less"]) { const input = el(`${metric}-${side}`); if (!input.disabled) { const raw = input.value; next[metric].thresholds[side] = raw.trim() ? Number(raw) : NaN; } }
        if (!el(`${metric}-bins`).disabled) next[metric].bins = el(`${metric}-bins`).value.trim().split(/[,，、\s]+/).map(raw => raw.trim() ? Number(raw) : NaN);
      }
      // Only an explicit parameter submission resets changed bin views; scheme restore keeps its saved choices.
      for (const metric of ["change", "amplitude"]) {
        if (JSON.stringify(next[metric].bins) !== JSON.stringify(config[metric].bins)) next.hiddenSeries[metric + "Bins"] = [];
      }
      try { apply(next); } catch (error) { el("error").textContent = error.message; }
    });
    function pointerPosition(event) {
      if (!geometry) return { index: null, y: null };
      const bounds = canvas.getBoundingClientRect();
      const x = (event.clientX - bounds.left) * geometry.width / (bounds.width || geometry.width);
      const y = (event.clientY - bounds.top) * geometry.height / (bounds.height || geometry.height);
      return { index: geometry.indexAt(x), y: Math.max(geometry.top, Math.min(geometry.bottom, y)) };
    }
    canvas.addEventListener("pointermove", event => {
      if (source.stale) return;
      if (drag) { drag.dx = event.clientX - drag.x; if (Math.abs(drag.dx) > 6) { drag.moved = true; event.preventDefault(); } }
      if (!drag?.moved && !pinned) {
        const point = pointerPosition(event); cursorY = point.y; onCursor(point.index, false);
      }
    });
    canvas.addEventListener("pointerleave", () => { if (!source.stale && !pinned) { cursorY = null; onCursor(null, false); } });
    canvas.addEventListener("click", event => {
      if (suppressClick) { suppressClick = false; return; }
      if (!source.stale) { const point = pointerPosition(event); cursorY = point.y; canvas.focus({ preventScroll: true }); onCursor(point.index, true); }
    });
    canvas.addEventListener("keydown", event => { if (!source.stale) onKey?.(event); });
    canvas.addEventListener("wheel", event => { if (!source.stale) onWheel?.(event); }, { passive: false });
    canvas.addEventListener("pointerdown", event => { if (event.button !== 0 || source.stale) return; drag = { x: event.clientX, dx: 0, moved: false }; try { canvas.setPointerCapture?.(event.pointerId); } catch { } });
    canvas.addEventListener("pointerup", () => { const previous = drag; drag = null; if (!source.stale && previous?.moved && geometry) { suppressClick = true; onPan?.(previous.dx / Math.max(1, geometry.right - geometry.left)); } });
    canvas.addEventListener("pointercancel", () => { drag = null; });
    canvas.addEventListener("dblclick", event => { if (!source.stale) onPointer?.(event); });
    function syncStatsHeightHandle() {
      const current = Math.round(statsHeight ?? (statsPlot.getBoundingClientRect().height || 220));
      statsHeightHandle.setAttribute("aria-valuemin", String(minStatsHeight));
      statsHeightHandle.setAttribute("aria-valuemax", String(maxStatsHeight));
      statsHeightHandle.setAttribute("aria-valuenow", String(current));
      statsHeightHandle.setAttribute("aria-valuetext", (statsHeight === null ? "默认，" : "") + current + "像素");
    }
    function saveStatsHeight() {
      try {
        if (statsHeight === null) window.localStorage.removeItem(statsHeightKey);
        else window.localStorage.setItem(statsHeightKey, String(statsHeight));
      } catch { }
    }
    function applyStatsHeight(value, persist = true) {
      statsHeight = value === null ? null : Math.min(maxStatsHeight, Math.max(minStatsHeight, Math.round(value)));
      if (statsHeight === null) statsPlot.style.removeProperty("--comparison-stats-height");
      else statsPlot.style.setProperty("--comparison-stats-height", statsHeight + "px");
      statsPlot.dataset.plotHeight = statsHeight === null ? "default" : String(statsHeight);
      syncStatsHeightHandle();
      if (persist) saveStatsHeight();
      if (source.active && !root.hidden) draw();
    }
    function finishStatsHeightResize(event) {
      if (!statsHeightDrag || event && (event.pointerId ?? 0) !== statsHeightDrag.id) return;
      const previous = statsHeightDrag; statsHeightDrag = null;
      if (statsHeightHandle.hasPointerCapture?.(previous.id)) {
        try { statsHeightHandle.releasePointerCapture(previous.id); } catch { }
      }
      statsHeightHandle.classList.remove("resizing");
      window.document.documentElement.classList.remove("resizing-comparison-stats-height");
      if (previous.moved) saveStatsHeight();
    }
    function moveStatsHeightResize(event) {
      if (!statsHeightDrag || (event.pointerId ?? 0) !== statsHeightDrag.id) return;
      const dy = event.clientY - statsHeightDrag.y;
      if (!statsHeightDrag.moved && Math.abs(dy) < 3) return;
      statsHeightDrag.moved = true; event.preventDefault();
      applyStatsHeight(statsHeightDrag.height + dy, false);
    }
    statsHeightHandle.addEventListener("pointerdown", event => {
      if (event.button !== 0 || event.isPrimary === false || root.hidden) return;
      event.preventDefault(); event.stopPropagation(); statsHeightHandle.focus({ preventScroll: true });
      statsHeightDrag = { id: event.pointerId ?? 0, y: event.clientY,
        height: Math.round(statsHeight ?? (statsPlot.getBoundingClientRect().height || 220)), moved: false };
      if (Number.isInteger(event.pointerId)) {
        try { statsHeightHandle.setPointerCapture?.(event.pointerId); } catch { }
      }
      statsHeightHandle.classList.add("resizing");
      window.document.documentElement.classList.add("resizing-comparison-stats-height");
    });
    statsHeightHandle.addEventListener("lostpointercapture", finishStatsHeightResize);
    statsHeightHandle.addEventListener("dblclick", event => {
      if (event.button !== 0) return;
      event.preventDefault(); event.stopPropagation(); finishStatsHeightResize(); applyStatsHeight(null);
    });
    statsHeightHandle.addEventListener("keydown", event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (["ArrowUp", "ArrowDown", "Escape"].includes(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey) {
        event.preventDefault(); event.stopPropagation();
        applyStatsHeight(event.key === "Escape" ? null
          : (statsHeight ?? (statsPlot.getBoundingClientRect().height || 220)) + (event.key === "ArrowDown" ? 1 : -1) * (event.shiftKey ? 80 : 20));
      } else if (["ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " ", "Backspace"].includes(event.key)) {
        event.preventDefault(); event.stopPropagation();
      }
    });
    window.addEventListener("pointermove", moveStatsHeightResize, { passive: false });
    window.addEventListener("pointerup", finishStatsHeightResize);
    window.addEventListener("pointercancel", finishStatsHeightResize);
    function layout() { const width = root.getBoundingClientRect().width; root.classList.toggle("is-narrow", width > 0 && width <= 620); root.classList.toggle("is-compact", width > 0 && width <= 360); draw(); }
    const resize = new ResizeObserver(layout); resize.observe(root);
    let pageWasActive = false;
    function pageHide() { pageWasActive = Boolean(source.active); sync({ ...source, active: false }); }
    function pageShow() { if (pageWasActive) { pageWasActive = false; sync({ ...source, active: true }); } }
    window.addEventListener("pagehide", pageHide); window.addEventListener("pageshow", pageShow);
    applyStatsHeight(statsHeight, false); parameters(); controls(); render(); layout();
    return { sync, stop, capture: () => copy(config), restore(value, { openInformation = true } = {}) {
      const wasEnabled = config.enabled;
      apply(value || defaults(), openInformation);
      if (openInformation && wasEnabled && config.enabled && !config.showTooltip && source.active) onOpenInformation?.();
    },
      cursor(index, fixed) {
        if (index === null && !fixed) cursorY = null;
        if (cursor === index && pinned === fixed) return;
        cursor = index; pinned = fixed; drawCursor(); readings();
      },
      dispose() {
        stop(); sideWindow?.removeEventListener("change", changeSideWindow); resize.disconnect();
        window.removeEventListener("pagehide", pageHide); window.removeEventListener("pageshow", pageShow);
        window.removeEventListener("pointermove", moveStatsHeightResize);
        window.removeEventListener("pointerup", finishStatsHeightResize);
        window.removeEventListener("pointercancel", finishStatsHeightResize);
      } };
  }
  return { defaults, validate, create, metricOf, timeGeometry, createLoadingIndicator, periodChange };
})();
